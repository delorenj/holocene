"""Source-only, durable withdrawal ledger; not wired to any live publisher or server.

Callers must serialize actual object publication with this ledger and prove LIST
metadata before recording it. No operation here deletes objects or grants deletion.
"""
import contextlib
import datetime as dt
import json
import os
import re
import sqlite3
import uuid
from pathlib import Path

VERSION = "earshot-withdrawal.v1"
_ID = re.compile(r"[A-Za-z0-9_-]{1,128}\Z")
_CHANNEL = re.compile(r"[a-z0-9][a-z0-9_-]{0,31}\Z")
_SHA = re.compile(r"[0-9a-f]{64}\Z")
_MAX = 50 * 1024 * 1024


def _identity(value):
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise ValueError("invalid identity")
    return value


def _object(channel, key):
    if not isinstance(channel, str) or not _CHANNEL.fullmatch(channel):
        raise ValueError("invalid channel")
    if (not isinstance(key, str) or len(key) > 512 or not key.startswith(channel + "/")
            or any(ord(c) < 33 or ord(c) > 126 for c in key)
            or any(part in ("", ".", "..") for part in key.split("/"))):
        raise ValueError("invalid key")


def _owner(owner):
    if (not isinstance(owner, dict) or not all(isinstance(owner.get(k), str) and owner[k] for k in ('stamp', 'tile_agent', 'lock_id'))
            or not isinstance(owner.get('identity'), list) or len(owner['identity']) != 2
            or not all(isinstance(v, str) and v for v in owner['identity'])):
        raise ValueError('complete rendered owner required')
    return json.dumps({key: owner.get(key) for key in ('identity', 'stamp', 'tile_agent', 'lock_id')},
                      sort_keys=True, separators=(',', ':'), ensure_ascii=True)


class Authority:
    """Explicit initialization prevents a missing ledger from looking like an empty quorum."""
    def __init__(self, path):
        self.path = Path(path)

    @contextlib.contextmanager
    def _connect(self):
        conn = sqlite3.connect(self.path.resolve().as_uri() + "?mode=rw", uri=True, timeout=5, isolation_level=None)
        try:
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("PRAGMA synchronous=FULL")
            yield conn
        finally:
            conn.close()

    @classmethod
    def initialize(cls, path):
        path = Path(path)
        # Exclusive create: never overwrite a journal or silently recreate one at startup.
        with path.open("xb") as created:
            created.flush()
            os.fsync(created.fileno())
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
        self = cls(path)
        try:
            with self._connect() as c:
                c.executescript("""
                BEGIN IMMEDIATE;
                CREATE TABLE routes (id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision >= 0),
                    kind TEXT NOT NULL CHECK(kind IN ('earshot','car')));
                CREATE TABLE enrollments (route TEXT NOT NULL REFERENCES routes(id), enrollment TEXT NOT NULL,
                    device TEXT NOT NULL, PRIMARY KEY(route,enrollment), UNIQUE(device));
                CREATE TABLE generations (generation TEXT PRIMARY KEY, route TEXT NOT NULL REFERENCES routes(id),
                    channel TEXT NOT NULL, key TEXT NOT NULL, sha TEXT NOT NULL, size INTEGER NOT NULL,
                    published_at TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)));
                CREATE UNIQUE INDEX active_key ON generations(route,channel,key) WHERE active=1;
                CREATE TABLE withdrawals (request TEXT PRIMARY KEY, generation TEXT NOT NULL UNIQUE REFERENCES generations(generation));
                CREATE TABLE receipts (route TEXT NOT NULL, enrollment TEXT NOT NULL, request TEXT NOT NULL REFERENCES withdrawals(request),
                    PRIMARY KEY(route,enrollment,request), FOREIGN KEY(route,enrollment) REFERENCES enrollments(route,enrollment));
                CREATE TABLE publication_intents (generation TEXT PRIMARY KEY, route TEXT NOT NULL REFERENCES routes(id),
                    channel TEXT NOT NULL, key TEXT NOT NULL, sha TEXT NOT NULL, size INTEGER NOT NULL,
                    state TEXT NOT NULL CHECK(state IN ('pending','cancelled','failed','active','withdrawn')),
                    memo_key TEXT, owner TEXT);
                CREATE TABLE owner_cancellations (route TEXT NOT NULL REFERENCES routes(id), memo_key TEXT NOT NULL,
                    owner TEXT NOT NULL, PRIMARY KEY(route,memo_key,owner));
                CREATE UNIQUE INDEX pending_key ON publication_intents(route,channel,key)
                    WHERE state IN ('pending','cancelled','failed');
                COMMIT;
                """)
        except BaseException:
            # Preserve failed initialization, so it cannot be mistaken for a new ledger.
            raise
        return self

    @staticmethod
    def _bump(c, route):
        if c.execute("UPDATE routes SET revision=revision+1 WHERE id=? AND revision<9223372036854775807", (route,)).rowcount != 1:
            raise ValueError("unknown route or revision exhausted")

    def add_route(self, route, kind='earshot'):
        _identity(route)
        if kind not in ('earshot', 'car'):
            raise ValueError('invalid route kind')
        with self._connect() as c:
            c.execute("INSERT INTO routes VALUES (?,0,?)", (route, kind))

    def add_enrollment(self, route, enrollment, device):
        _identity(route); _identity(enrollment); _identity(device)
        with self._connect() as c:
            c.execute("INSERT INTO enrollments VALUES (?,?,?)", (route, enrollment, device))

    def begin_publication(self, route, channel, key, sha256, size, *, memo_key=None, owner=None):
        """Durably reserve an exact generation before any external upload."""
        _identity(route); _object(channel, key)
        if not isinstance(sha256, str) or not _SHA.fullmatch(sha256) or type(size) is not int or not 0 <= size <= _MAX:
            raise ValueError('invalid bytes metadata')
        if (memo_key is None) != (owner is None):
            raise ValueError('memo and owner required together')
        if memo_key is not None and (not isinstance(memo_key, str) or not memo_key):
            raise ValueError('invalid memo key')
        owner_json = _owner(owner) if owner is not None else None
        generation = uuid.uuid4().hex
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            if owner_json and c.execute('SELECT 1 FROM owner_cancellations WHERE route=? AND memo_key=? AND owner=?', (route, memo_key, owner_json)).fetchone():
                raise ValueError('owner cancelled')
            if owner_json and c.execute('SELECT 1 FROM publication_intents WHERE route=? AND memo_key=? AND owner=? AND channel=? AND key=?',
                                        (route, memo_key, owner_json, channel, key)).fetchone():
                raise ValueError('owner already used for this object')
            kind = c.execute('SELECT kind FROM routes WHERE id=?', (route,)).fetchone()
            if not kind or (kind[0] == 'earshot' and channel == 'replies'):
                raise ValueError('channel incompatible with route')
            if c.execute('SELECT 1 FROM generations WHERE route=? AND channel=? AND key=? AND active=1', (route, channel, key)).fetchone():
                raise ValueError('active generation requires explicit withdrawal')
            c.execute('INSERT INTO publication_intents VALUES (?,?,?,?,?,?,?,?,?)', (generation, route, channel, key, sha256, size, 'pending', memo_key, owner_json))
            c.execute('COMMIT')
        return generation

    def finish_publication(self, generation, size, published_at):
        """Finalize only the exact reserved generation using the transport's LIST result."""
        _identity(generation)
        if not isinstance(published_at, str) or not re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z', published_at):
            raise ValueError('invalid LIST timestamp')
        dt.datetime.strptime(published_at, '%Y-%m-%dT%H:%M:%S.%fZ')
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            row = c.execute('SELECT route,channel,key,sha,size,state FROM publication_intents WHERE generation=?', (generation,)).fetchone()
            if not row or row[5] != 'pending' or type(size) is not int or size != row[4]:
                raise ValueError('unresolved intent or LIST mismatch')
            c.execute('INSERT INTO generations VALUES (?,?,?,?,?,?,?,1)', (generation, *row[:4], size, published_at))
            c.execute("UPDATE publication_intents SET state='active' WHERE generation=?", (generation,))
            self._bump(c, row[0])
            c.execute('COMMIT')

    def fail_publication(self, generation):
        _identity(generation)
        with self._connect() as c:
            c.execute("UPDATE publication_intents SET state='failed' WHERE generation=? AND state='pending'", (generation,))

    def cancel_publication(self, generation):
        _identity(generation)
        with self._connect() as c:
            c.execute("UPDATE publication_intents SET state='cancelled' WHERE generation=? AND state='pending'", (generation,))

    def cancel_owner(self, route, memo_key, owner):
        """Fence one captured owner and atomically cancel/withdraw its exact generations."""
        _identity(route)
        if not isinstance(memo_key, str) or not memo_key:
            raise ValueError('invalid memo key')
        owner_json = _owner(owner)
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            c.execute('INSERT OR IGNORE INTO owner_cancellations VALUES (?,?,?)', (route, memo_key, owner_json))
            rows = c.execute('SELECT generation,state FROM publication_intents WHERE route=? AND memo_key=? AND owner=?',
                             (route, memo_key, owner_json)).fetchall()
            for generation, state in rows:
                if state == 'pending':
                    c.execute("UPDATE publication_intents SET state='cancelled' WHERE generation=?", (generation,))
                elif state == 'active':
                    c.execute('UPDATE generations SET active=0 WHERE generation=? AND active=1', (generation,))
                    c.execute('INSERT INTO withdrawals VALUES (?,?)', (uuid.uuid4().hex, generation))
                    c.execute("UPDATE publication_intents SET state='withdrawn' WHERE generation=?", (generation,))
                    self._bump(c, route)
            c.execute('COMMIT')
        return [generation for generation, _ in rows]

    def is_pending(self, generation):
        _identity(generation)
        with self._connect() as c:
            row = c.execute('SELECT state FROM publication_intents WHERE generation=?', (generation,)).fetchone()
            return bool(row and row[0] == 'pending')

    def is_active(self, generation):
        _identity(generation)
        with self._connect() as c:
            row = c.execute('SELECT state FROM publication_intents WHERE generation=?', (generation,)).fetchone()
            return bool(row and row[0] == 'active')

    def publications(self, route):
        """Return durable recovery facts, including ambiguous failed and pending uploads."""
        _identity(route)
        with self._connect() as c:
            c.execute('BEGIN')
            if not c.execute('SELECT 1 FROM routes WHERE id=?', (route,)).fetchone():
                raise ValueError('unknown route')
            rows = c.execute('''SELECT i.generation,i.memo_key,i.owner,i.channel,i.key,i.state,w.request
                FROM publication_intents i LEFT JOIN withdrawals w ON w.generation=i.generation
                WHERE i.route=? ORDER BY i.rowid''', (route,)).fetchall()
            c.execute('COMMIT')
        return [dict(generation=g, memo_key=m, owner=json.loads(o) if o is not None else None,
                     channel=ch, key=k, state=s, request=request)
                for g, m, o, ch, k, s, request in rows]

    def publish(self, route, channel, key, sha256, size, published_at):
        raise RuntimeError('direct publication is disabled; use Coordinator')

    def withdraw(self, route, channel, key, generation):
        _identity(route); _identity(generation); _object(channel, key)
        with self._connect() as c:
            c.execute("BEGIN IMMEDIATE")
            row = c.execute("SELECT active FROM generations WHERE route=? AND channel=? AND key=? AND generation=?",
                            (route, channel, key, generation)).fetchone()
            if row is None:
                raise ValueError("unknown generation")
            existing = c.execute("SELECT request FROM withdrawals WHERE generation=?", (generation,)).fetchone()
            if existing:
                c.execute("COMMIT")
                return existing[0]
            if not row[0]:
                raise ValueError("generation already retired")
            request = uuid.uuid4().hex
            c.execute("UPDATE generations SET active=0 WHERE generation=?", (generation,))
            c.execute("UPDATE publication_intents SET state='withdrawn' WHERE generation=? AND state='active'", (generation,))
            c.execute("INSERT INTO withdrawals VALUES (?,?)", (request, generation))
            self._bump(c, route)
            c.execute("COMMIT")
            return request

    def snapshot(self, route, enrollment, device):
        _identity(route); _identity(enrollment); _identity(device)
        with self._connect() as c:
            c.execute("BEGIN")
            if not c.execute("SELECT 1 FROM enrollments WHERE route=? AND enrollment=? AND device=?", (route, enrollment, device)).fetchone():
                raise ValueError("unknown enrollment")
            kind = c.execute("SELECT kind FROM routes WHERE id=?", (route,)).fetchone()[0]
            if kind == 'earshot' and c.execute("SELECT 1 FROM generations WHERE route=? AND channel='replies' LIMIT 1", (route,)).fetchone():
                raise ValueError('invalid Earshot channel')
            revision = c.execute("SELECT revision FROM routes WHERE id=?", (route,)).fetchone()[0]
            active = [dict(zip(("channel", "key", "generation", "sha256", "size", "published_at"), r)) for r in
                      c.execute("SELECT channel,key,generation,sha,size,published_at FROM generations WHERE route=? AND active=1 ORDER BY generation", (route,))]
            withdrawals = [dict(zip(("request_id", "channel", "key", "generation"), r)) for r in
                           c.execute("SELECT w.request,g.channel,g.key,g.generation FROM withdrawals w JOIN generations g ON g.generation=w.generation WHERE g.route=? ORDER BY w.request", (route,))]
            c.execute("COMMIT")
        raw = json.dumps(dict(version=VERSION, route_id=route, enrollment_id=enrollment, revision=revision,
                              active=active, withdrawals=withdrawals), separators=(",", ":"), ensure_ascii=True).encode()
        if len(raw) > 1024 * 1024 or len(active) > 10000 or len(withdrawals) > 10000:
            raise ValueError("snapshot exceeds consumer limits")
        return raw

    def receipt(self, device, receipt):
        fields = {"version", "route_id", "enrollment_id", "request_id", "channel", "key", "generation", "result"}
        if not isinstance(receipt, dict) or set(receipt) != fields or receipt["version"] != VERSION or receipt["result"] != "withdrawn":
            raise ValueError("invalid receipt")
        for name in ("route_id", "enrollment_id", "request_id", "generation"):
            _identity(receipt[name])
        _identity(device); _object(receipt["channel"], receipt["key"])
        with self._connect() as c:
            c.execute("BEGIN IMMEDIATE")
            row = c.execute("""SELECT 1 FROM withdrawals w JOIN generations g ON w.generation=g.generation
                JOIN enrollments e ON e.route=g.route WHERE e.device=? AND e.enrollment=? AND g.route=?
                AND w.request=? AND g.channel=? AND g.key=? AND g.generation=?""",
                (device, receipt["enrollment_id"], receipt["route_id"], receipt["request_id"], receipt["channel"], receipt["key"], receipt["generation"])).fetchone()
            if not row:
                raise ValueError("receipt scope or binding conflict")
            c.execute("INSERT OR IGNORE INTO receipts VALUES (?,?,?)", (receipt["route_id"], receipt["enrollment_id"], receipt["request_id"]))
            c.execute("COMMIT")
        return dict(receipt)
