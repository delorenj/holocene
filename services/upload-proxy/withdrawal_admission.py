"""Source-only earshot-withdrawal.v1 consumer. No production transport/enrollment.

One durable SQLite ledger per enrollment. Reads, decoding and durable commits share
one deadline. A timed-out worker can finish its conservative journal write, but
can never deliver audio; no second worker runs until it exits. No receipts here:
an SSE write is not proof of downstream playback quiescence.
"""
import json
import queue
import re
import sqlite3
import threading
from datetime import datetime

_ID = re.compile(r"[A-Za-z0-9_-]{1,128}\Z")
_CHANNEL = re.compile(r"[a-z0-9][a-z0-9_-]{0,31}\Z")
_SHA = re.compile(r"[a-f0-9]{64}\Z")


def _unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate name')
        result[key] = value
    return result


def _json(raw):
    return json.loads(raw, object_pairs_hook=_unique,
                      parse_constant=lambda _: (_ for _ in ()).throw(ValueError('constant')))


def _identity(item):
    channel, key, generation = item['channel'], item['key'], item['generation']
    if not (isinstance(channel, str) and _CHANNEL.fullmatch(channel)
            and isinstance(generation, str) and _ID.fullmatch(generation)
            and isinstance(key, str) and len(key) <= 512 and key.startswith(channel + '/')
            and all(33 <= ord(c) <= 126 for c in key)
            and all(part not in ('', '.', '..') for part in key.split('/'))):
        raise ValueError('identity')
    return channel, key, generation


def decode(raw, route, enrollment):
    if not isinstance(raw, bytes) or not 0 < len(raw) <= 1024 * 1024:
        raise ValueError('wire size')
    obj = _json(raw.decode('utf-8'))
    if not isinstance(obj, dict) or set(obj) != {'version', 'route_id', 'enrollment_id', 'revision', 'active', 'withdrawals'}:
        raise ValueError('fields')
    if (obj['version'] != 'earshot-withdrawal.v1' or obj['route_id'] != route or
            obj['enrollment_id'] != enrollment or type(obj['revision']) is not int or
            not 0 <= obj['revision'] <= 9007199254740991):
        raise ValueError('scope/revision')
    if not isinstance(obj['active'], list) or not isinstance(obj['withdrawals'], list) or max(len(obj['active']), len(obj['withdrawals'])) > 10000:
        raise ValueError('arrays')
    active, keys, requests, identities = {}, set(), set(), {}
    for item in obj['active']:
        if not isinstance(item, dict) or set(item) != {'channel', 'key', 'generation', 'sha256', 'size', 'published_at'}:
            raise ValueError('active')
        ch, key, gen = _identity(item)
        if type(item['size']) is not int or not 0 <= item['size'] <= 50 * 1024 * 1024 or not isinstance(item['sha256'], str) or not _SHA.fullmatch(item['sha256']):
            raise ValueError('content')
        published = item['published_at']
        if not isinstance(published, str) or not re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z', published):
            raise ValueError('published')
        datetime.fromisoformat(published.replace('Z', '+00:00'))
        if gen in active or (ch, key) in keys:
            raise ValueError('duplicate')
        active[gen] = item
        keys.add((ch, key))
    for item in obj['withdrawals']:
        if not isinstance(item, dict) or set(item) != {'request_id', 'channel', 'key', 'generation'}:
            raise ValueError('withdrawal')
        ch, key, gen = _identity(item)
        request = item['request_id']
        if not isinstance(request, str) or not _ID.fullmatch(request) or request in requests or gen in active or gen in identities and identities[gen] != (ch, key):
            raise ValueError('request')
        requests.add(request)
        identities[gen] = (ch, key)
    return obj


class Admission:
    @staticmethod
    def initialize(path, route, enrollment):
        """Explicit private provisioning only; opening a missing ledger never creates one."""
        if not all(isinstance(x, str) and _ID.fullmatch(x) for x in (route, enrollment)):
            raise ValueError('scope')
        with sqlite3.connect(path) as db:
            db.executescript('''
                CREATE TABLE scope (route TEXT, enrollment TEXT, revision INTEGER, wire BLOB);
                CREATE TABLE known (generation TEXT PRIMARY KEY, channel TEXT, key TEXT, active TEXT);
                CREATE TABLE retired (generation TEXT PRIMARY KEY);
                CREATE TABLE requests (request TEXT PRIMARY KEY, wire TEXT);
            ''')
            db.execute('INSERT INTO scope VALUES (?,?,-1,NULL)', (route, enrollment))

    def __init__(self, route, enrollment, source, path, timeout=2.0):
        if not all(isinstance(x, str) and _ID.fullmatch(x) for x in (route, enrollment)) or not 0 < timeout <= 2:
            raise ValueError('scope/deadline')
        self.route, self.enrollment, self.source, self.path = route, enrollment, source, path
        self.timeout = timeout
        self.lock = threading.Lock()
        self.worker = None

    def _read_commit(self):
        raw = self.source()
        obj = decode(raw, self.route, self.enrollment)
        # mode=rw: missing/corrupt/schema-mismatched journals fail closed.
        from pathlib import Path
        with sqlite3.connect(Path(self.path).resolve().as_uri() + '?mode=rw', uri=True, timeout=self.timeout) as db:
            db.execute('PRAGMA synchronous=FULL')
            db.execute('BEGIN IMMEDIATE')
            rows = db.execute('SELECT route,enrollment,revision,wire FROM scope').fetchall()
            if len(rows) != 1:
                raise ValueError('journal')
            route, enrollment, revision, wire = rows[0]
            if (route, enrollment) != (self.route, self.enrollment) or obj['revision'] < revision or obj['revision'] == revision and raw != wire:
                raise ValueError('stale/rebound scope')
            previous = decode(wire, route, enrollment)['active'] if wire is not None else []
            active = {a['generation']: a for a in obj['active']}
            for item in previous:
                if item['generation'] not in active:
                    db.execute('INSERT OR IGNORE INTO retired VALUES (?)', (item['generation'],))
            for item in obj['withdrawals']:
                ch, key, gen = _identity(item)
                old = db.execute('SELECT channel,key FROM known WHERE generation=?', (gen,)).fetchone()
                request = db.execute('SELECT wire FROM requests WHERE request=?', (item['request_id'],)).fetchone()
                if old is not None and old != (ch, key) or request is not None and _json(request[0]) != item:
                    raise ValueError('withdrawal rebound')
                db.execute('INSERT OR IGNORE INTO known VALUES (?,?,?,NULL)', (gen, ch, key))
                db.execute('INSERT OR IGNORE INTO retired VALUES (?)', (gen,))
                db.execute('INSERT OR IGNORE INTO requests VALUES (?,?)', (item['request_id'], json.dumps(item)))
            for gen, item in active.items():
                old = db.execute('SELECT channel,key,active FROM known WHERE generation=?', (gen,)).fetchone()
                if db.execute('SELECT 1 FROM retired WHERE generation=?', (gen,)).fetchone() or old is not None and (old[:2] != (item['channel'], item['key']) or old[2] is None or _json(old[2]) != item):
                    raise ValueError('generation rebound/resurrection')
                db.execute('INSERT OR IGNORE INTO known VALUES (?,?,?,?)', (gen, item['channel'], item['key'], json.dumps(item)))
            db.execute('UPDATE scope SET revision=?,wire=?', (obj['revision'], raw))
        return active

    def _refresh(self):
        # Called under lock. Late completion only writes durable suppression, never
        # a cached positive decision. At most one abandoned operation per adapter.
        if self.worker is not None and self.worker.is_alive():
            return None
        result = queue.Queue(maxsize=1)
        def work():
            try:
                result.put(self._read_commit())
            except Exception:
                result.put(None)
        self.worker = threading.Thread(target=work, daemon=True, name='withdrawal-read')
        self.worker.start()
        try:
            return result.get(timeout=self.timeout)
        except queue.Empty:
            return None

    def deliver(self, bindings, emit):
        """Fresh final read + synchronous handoff, serialized with all other reads.

        emit must be a bounded write. Remote withdrawal after this snapshot still
        requires the receiving consumer's independent generation barrier.
        """
        if not self.lock.acquire(timeout=self.timeout):
            return False
        try:
            active = self._refresh()
            if not active or not bindings or not all(isinstance(gen, str) and gen in active and active[gen]['key'] == key for key, gen in bindings):
                return False
            emit()
            return True
        finally:
            self.lock.release()

    def permits(self, bindings):
        return self.deliver(bindings, lambda: None)
