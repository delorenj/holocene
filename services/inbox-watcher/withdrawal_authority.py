"""Source-only, durable withdrawal ledger; not wired to any live publisher or server.

Callers must serialize actual object publication with this ledger and prove LIST
metadata before recording it. No operation here deletes objects. Physical removal
(HOLOC-109) is only *permitted* for an obligation that `removal_eligible` accepts,
under the Coordinator's per-key lock; see HOLOC-109-removal-worker.md.
"""
import contextlib
import datetime as dt
import hashlib
import json
import os
import re
import sqlite3
import time
import uuid
from pathlib import Path

VERSION = "earshot-withdrawal.v1"
_ID = re.compile(r"[A-Za-z0-9_-]{1,128}\Z")
_CHANNEL = re.compile(r"[a-z0-9][a-z0-9_-]{0,31}\Z")
_SHA = re.compile(r"[0-9a-f]{64}\Z")
_MAX = 50 * 1024 * 1024
# JSON revisions must be exactly representable by every v1 consumer. Keep the
# ledger's wider counter so withdrawal can still commit at the wire boundary.
_MAX_WIRE_REVISION = 9007199254740991
# One V2 page of withdrawals the install has not acknowledged yet. 256 entries of the largest
# legal size are about 220 KB, so the reply stays bounded however many clips came before.
_UNACKNOWLEDGED_PAGE = 256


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


# published_at of a retired generation whose upload nobody verified. Such a key is never uploaded to again.
UNVERIFIED = 'unverified'


class UnresolvedPublication(RuntimeError):
    """Possible external bytes or an unannounced publication need reconciliation."""


class Authority:
    """Explicit initialization prevents a missing ledger from looking like an empty quorum."""
    def __init__(self, path, *, clock=None):
        self.path = Path(path)
        self.clock = clock or time.time

    @contextlib.contextmanager
    def _connect(self):
        conn = sqlite3.connect(self.path.resolve().as_uri() + "?mode=rw", uri=True, timeout=5, isolation_level=None)
        try:
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("PRAGMA synchronous=FULL")
            if conn.execute('PRAGMA user_version').fetchone()[0] not in (3, 4):
                raise RuntimeError('unsupported withdrawal ledger schema; explicit migration required')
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
            with contextlib.closing(sqlite3.connect(path, isolation_level=None)) as c:
                c.executescript("""
                BEGIN IMMEDIATE;
                CREATE TABLE routes (id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision >= 0),
                    kind TEXT NOT NULL CHECK(kind IN ('earshot','car')), namespace TEXT UNIQUE,
                    inventory_complete INTEGER NOT NULL DEFAULT 0);
                CREATE TABLE enrollments (route TEXT NOT NULL REFERENCES routes(id), enrollment TEXT NOT NULL,
                    device TEXT NOT NULL, credential TEXT NOT NULL, current INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(route,enrollment));
                CREATE UNIQUE INDEX current_device ON enrollments(device) WHERE current=1;
                CREATE UNIQUE INDEX immutable_credential ON enrollments(credential);
                CREATE TABLE generations (generation TEXT PRIMARY KEY, route TEXT NOT NULL REFERENCES routes(id),
                    channel TEXT NOT NULL, key TEXT NOT NULL, sha TEXT NOT NULL, size INTEGER NOT NULL,
                    published_at TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)));
                CREATE UNIQUE INDEX active_key ON generations(route,channel,key) WHERE active=1;
                CREATE TABLE withdrawals (request TEXT PRIMARY KEY, generation TEXT NOT NULL UNIQUE REFERENCES generations(generation));
                CREATE TABLE receipts (route TEXT NOT NULL, enrollment TEXT NOT NULL, request TEXT NOT NULL REFERENCES withdrawals(request),
                    PRIMARY KEY(route,enrollment,request), FOREIGN KEY(route,enrollment) REFERENCES enrollments(route,enrollment));
                CREATE TABLE publication_intents (generation TEXT PRIMARY KEY, route TEXT NOT NULL REFERENCES routes(id),
                    channel TEXT NOT NULL, key TEXT NOT NULL, sha TEXT NOT NULL, size INTEGER NOT NULL,
                    state TEXT NOT NULL CHECK(state IN ('pending','cancelled','failed','active','withdrawn','aborted')),
                    memo_key TEXT, owner TEXT, announced INTEGER NOT NULL DEFAULT 0,
                    transport_started INTEGER NOT NULL DEFAULT 0, reuse INTEGER NOT NULL DEFAULT 0);
                CREATE TABLE unresolved (generation TEXT PRIMARY KEY REFERENCES publication_intents(generation), reason TEXT NOT NULL);
                CREATE TABLE removal_obligations (generation TEXT PRIMARY KEY REFERENCES generations(generation),
                    state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
                    retry_at INTEGER, error TEXT);
                CREATE TABLE owner_cancellations (route TEXT NOT NULL REFERENCES routes(id), memo_key TEXT NOT NULL,
                    owner TEXT NOT NULL, PRIMARY KEY(route,memo_key,owner));
                CREATE UNIQUE INDEX pending_key ON publication_intents(route,channel,key)
                    WHERE state IN ('pending','cancelled','failed');
                CREATE TABLE summary_contexts (route TEXT NOT NULL REFERENCES routes(id), scope TEXT NOT NULL,
                    revision INTEGER NOT NULL, binding TEXT NOT NULL, PRIMARY KEY(route,scope));
                CREATE TABLE summary_attempts (attempt TEXT PRIMARY KEY, route TEXT NOT NULL REFERENCES routes(id),
                    scope TEXT NOT NULL, revision INTEGER NOT NULL, binding TEXT NOT NULL, text TEXT NOT NULL,
                    deadline INTEGER NOT NULL, channel TEXT NOT NULL, key TEXT NOT NULL, sha TEXT NOT NULL, size INTEGER NOT NULL,
                    state TEXT NOT NULL, generation TEXT UNIQUE REFERENCES publication_intents(generation));
                PRAGMA user_version=4;
                COMMIT;
                """)
        except BaseException:
            # Preserve failed initialization, so it cannot be mistaken for a new ledger.
            raise
        return self

    @classmethod
    def migrate_v3_to_v4(cls, path):
        """Explicit offline migration; never invoked by startup or publication."""
        self = cls(path)
        with self._connect() as c:
            c.execute('BEGIN EXCLUSIVE')
            if c.execute('PRAGMA user_version').fetchone()[0] != 3:
                raise ValueError('expected schema version 3')
            c.execute('''CREATE TABLE summary_contexts (route TEXT NOT NULL REFERENCES routes(id), scope TEXT NOT NULL,
                revision INTEGER NOT NULL, binding TEXT NOT NULL, PRIMARY KEY(route,scope))''')
            c.execute('''CREATE TABLE summary_attempts (attempt TEXT PRIMARY KEY, route TEXT NOT NULL REFERENCES routes(id),
                scope TEXT NOT NULL, revision INTEGER NOT NULL, binding TEXT NOT NULL, text TEXT NOT NULL,
                deadline INTEGER NOT NULL, channel TEXT NOT NULL, key TEXT NOT NULL, sha TEXT NOT NULL, size INTEGER NOT NULL,
                state TEXT NOT NULL, generation TEXT UNIQUE REFERENCES publication_intents(generation))''')
            c.execute('PRAGMA user_version=4')
            c.execute('COMMIT')
        return self

    @staticmethod
    def _summary_schema(c):
        if c.execute('PRAGMA user_version').fetchone()[0] != 4:
            raise RuntimeError('summary requires explicitly migrated authority schema')

    def _summary_require_current(self, c, attempt, route, *, expected):
        _identity(attempt)
        self._summary_schema(c)
        row = c.execute('''SELECT a.state,a.deadline,a.revision,a.binding,x.revision,x.binding
            FROM summary_attempts a LEFT JOIN summary_contexts x ON x.route=a.route AND x.scope=a.scope
            WHERE a.attempt=? AND a.route=?''', (attempt, route)).fetchone()
        if not row or row[0] != expected or self.clock() >= row[1] or row[2:4] != row[4:6]:
            raise ValueError('summary unavailable or stale')

    @staticmethod
    def _summary_binding(binding):
        fields = {'pane_session', 'pane_id', 'pid', 'process_start', 'agent_session', 'source_revision'}
        if not isinstance(binding, dict) or set(binding) != fields:
            raise ValueError('complete trusted binding required')
        if any(not isinstance(binding[k], str) or not binding[k] or len(binding[k]) > 512 or '\x00' in binding[k] for k in fields):
            raise ValueError('complete trusted binding required')
        return json.dumps(binding, sort_keys=True, separators=(',', ':'), ensure_ascii=True)

    def summary_context(self, route, scope):
        """Read the scope's current snapshot without creating or advancing it."""
        _identity(route); _identity(scope)
        with self._connect() as c:
            self._summary_schema(c)
            row = c.execute('SELECT revision,binding FROM summary_contexts WHERE route=? AND scope=?',
                            (route, scope)).fetchone()
        if row is None:
            return None
        binding = json.loads(row[1])
        self._summary_binding(binding)
        return {'revision': row[0], 'binding': binding}

    def current_enrollment(self, route, credential):
        """The one current enrollment for an immutable credential identity, else None."""
        _identity(route); _identity(credential)
        with self._connect() as c:
            rows = c.execute('SELECT enrollment FROM enrollments WHERE route=? AND credential=? AND current=1',
                             (route, credential)).fetchall()
        return rows[0][0] if len(rows) == 1 else None

    def summary_grant(self, route, attempt, credential):
        """Exact consumer generation for an announced, still-current attempt.

        Generation, enrollment and route revision come from one transaction, so
        the revision can never be newer than the state it describes.
        """
        _identity(route); _identity(attempt); _identity(credential)
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            self._summary_schema(c)
            self._summary_expire(c, route)
            try:
                self._summary_require_current(c, attempt, route, expected='active')
                row = c.execute('''SELECT g.generation,g.key,g.sha,g.size,r.revision FROM summary_attempts a
                    JOIN generations g ON g.generation=a.generation AND g.active=1
                    JOIN publication_intents i ON i.generation=g.generation AND i.announced=1
                    JOIN routes r ON r.id=a.route WHERE a.attempt=? AND a.route=?''', (attempt, route)).fetchone()
                enrolled = c.execute('SELECT enrollment FROM enrollments WHERE route=? AND credential=? AND current=1',
                                     (route, credential)).fetchall()
                if not row or len(enrolled) != 1 or row[4] > _MAX_WIRE_REVISION:
                    raise ValueError('summary grant unavailable')
            finally:
                c.execute('COMMIT')  # keep any expiry this call retired
        return dict(generation_id=row[0], key=row[1], sha256=row[2], size=row[3],
                    route_id=route, enrollment_id=enrolled[0][0], revision=row[4])

    def summary_snapshot(self, route, scope, binding):
        """Commit one button press as the scope's current Summary and return its revision.

        The binding is what was true, and what was read, at the press. Later writes to
        that source do not change a snapshot, so nothing here watches for them. The next
        press in the scope replaces it: earlier attempts stop in this transaction. The
        revision is allocated here, so no caller can reuse one or run it backwards.

        Stopping an attempt whose upload has started fences the route, because its bytes
        become unaccounted for. Callers must hold off a new press, and a cancellation,
        until that upload ends, and choose a deadline no upload can outlast.
        """
        _identity(route); _identity(scope)
        encoded = self._summary_binding(binding)
        with self._connect() as c:
            self._summary_schema(c); c.execute('BEGIN IMMEDIATE')
            self._summary_expire(c, route)
            previous = c.execute('SELECT revision FROM summary_contexts WHERE route=? AND scope=?', (route, scope)).fetchone()
            revision = previous[0] + 1 if previous else 1
            if revision > _MAX_WIRE_REVISION:
                raise ValueError('snapshot revision exhausted')
            c.execute('INSERT OR REPLACE INTO summary_contexts VALUES (?,?,?,?)', (route, scope, revision, encoded))
            rows = c.execute("SELECT attempt FROM summary_attempts WHERE route=? AND scope=? AND state IN ('ready','pending','active')", (route, scope)).fetchall()
            for (attempt,) in rows:
                self._summary_stop(c, attempt, 'stale')
            c.execute('COMMIT')
        return revision

    def summary_prepare(self, route, scope, revision, binding, text, deadline, channel, key, sha, size, *, attempt=None):
        _identity(route); _identity(scope); _object(channel, key)
        encoded = self._summary_binding(binding)
        if channel != 'summary':
            raise ValueError('dedicated summary channel required')
        if (type(revision) is not int or type(deadline) is not int or deadline <= self.clock()
                or not isinstance(text, str) or not text.strip() or len(text.encode('utf8')) > 100000
                or not isinstance(sha, str) or not _SHA.fullmatch(sha) or type(size) is not int or not 0 < size <= _MAX):
            raise ValueError('invalid summary capture')
        # A caller that must be able to cancel an answer it never read names the attempt.
        attempt = uuid.uuid4().hex if attempt is None else _identity(attempt)
        with self._connect() as c:
            self._summary_schema(c); c.execute('BEGIN IMMEDIATE')
            if deadline <= self.clock() or c.execute('SELECT revision,binding FROM summary_contexts WHERE route=? AND scope=?', (route, scope)).fetchone() != (revision, encoded):
                raise ValueError('summary context mismatch')
            c.execute('INSERT INTO summary_attempts VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL)',
                      (attempt, route, scope, revision, encoded, text, deadline, channel, key, sha, size, 'ready'))
            c.execute('COMMIT')
        return attempt

    def summary_match(self, route, attempt, text, channel, key, raw):
        _identity(route); _identity(attempt)
        if not isinstance(raw, bytes): raise ValueError('audio bytes required')
        with self._connect() as c:
            self._summary_require_current(c, attempt, route, expected='ready')
            row = c.execute('SELECT text,channel,key,sha,size FROM summary_attempts WHERE attempt=?', (attempt,)).fetchone()
            if row != (text, channel, key, hashlib.sha256(raw).hexdigest(), len(raw)):
                raise ValueError('summary capture mismatch')

    def _summary_stop(self, c, attempt, outcome):
        row = c.execute('SELECT state,generation,route FROM summary_attempts WHERE attempt=?', (attempt,)).fetchone()
        if not row or row[0] not in ('ready', 'pending', 'active'):
            return
        state, generation, route = row
        if state == 'pending':
            c.execute("UPDATE publication_intents SET state=CASE WHEN transport_started=1 THEN 'cancelled' ELSE 'aborted' END WHERE generation=? AND state='pending'", (generation,))
        elif state == 'active':
            announced = c.execute('SELECT announced FROM publication_intents WHERE generation=?', (generation,)).fetchone()[0]
            self._retire(c, generation, route)
            if not announced:
                c.execute("INSERT OR IGNORE INTO unresolved VALUES (?, 'summary retired before announcement')", (generation,))
        c.execute('UPDATE summary_attempts SET state=? WHERE attempt=?', (outcome, attempt))

    def summary_cancel(self, route, attempt):
        _identity(route); _identity(attempt)
        with self._connect() as c:
            self._summary_schema(c); c.execute('BEGIN IMMEDIATE')
            self._summary_expire(c, route)
            row = c.execute('SELECT state FROM summary_attempts WHERE route=? AND attempt=?', (route, attempt)).fetchone()
            if not row: raise ValueError('unknown summary')
            self._summary_stop(c, attempt, 'cancelled')
            result = c.execute('SELECT state FROM summary_attempts WHERE attempt=?', (attempt,)).fetchone()[0]
            c.execute('COMMIT')
        return result

    def _summary_expire(self, c, route):
        if c.execute('PRAGMA user_version').fetchone()[0] != 4:
            return
        rows = c.execute("SELECT attempt FROM summary_attempts WHERE route=? AND state IN ('ready','pending','active') AND deadline<=?", (route, self.clock())).fetchall()
        for (attempt,) in rows:
            self._summary_stop(c, attempt, 'expired')

    def summary_status(self, route, attempt):
        _identity(route); _identity(attempt)
        with self._connect() as c:
            self._summary_schema(c); c.execute('BEGIN IMMEDIATE')
            self._summary_expire(c, route)
            row = c.execute('SELECT state,generation,channel,key,scope FROM summary_attempts WHERE route=? AND attempt=?', (route, attempt)).fetchone()
            c.execute('COMMIT')
        if not row: raise ValueError('unknown summary')
        return dict(zip(('state', 'generation', 'channel', 'key', 'scope'), row))

    @staticmethod
    def _bump(c, route):
        if c.execute("UPDATE routes SET revision=revision+1 WHERE id=? AND revision<9223372036854775807", (route,)).rowcount != 1:
            raise ValueError("unknown route or revision exhausted")

    def add_route(self, route, kind='earshot'):
        _identity(route)
        if kind not in ('earshot', 'car'):
            raise ValueError('invalid route kind')
        with self._connect() as c:
            c.execute("INSERT INTO routes(id,revision,kind) VALUES (?,0,?)", (route, kind))

    def bind_namespace(self, route, namespace):
        _identity(route)
        if not isinstance(namespace, str) or not namespace or len(namespace) > 1024 or '\x00' in namespace:
            raise ValueError('canonical namespace required')
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            row = c.execute('SELECT namespace FROM routes WHERE id=?', (route,)).fetchone()
            if not row or (row[0] is not None and row[0] != namespace):
                raise ValueError('route namespace mismatch')
            c.execute('UPDATE routes SET namespace=? WHERE id=?', (namespace, route))
            c.execute('COMMIT')

    def set_inventory_complete(self, route, complete):
        """Source attestation only; callers must establish every consumer independently."""
        _identity(route)
        if type(complete) is not bool:
            raise ValueError('explicit inventory status required')
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            self._require_mutable_quorum(c, route)
            if c.execute('UPDATE routes SET inventory_complete=? WHERE id=?', (int(complete), route)).rowcount != 1:
                raise ValueError('unknown route')
            c.execute('COMMIT')

    @staticmethod
    def _require_mutable_quorum(c, route):
        """Same transaction as reserve/mutation: no check-then-write race.

        A possibly destructive upload keeps its quorum frozen across process
        death and ambiguous failure. A proved never-admitted abort releases it.
        Fresh-key intents do not freeze unrelated enrollment work.
        """
        if c.execute("""SELECT 1 FROM publication_intents i WHERE i.route=? AND i.reuse=1
            AND (i.state IN ('pending','cancelled','failed') OR (i.state='active' AND i.announced=0)
                 OR EXISTS (SELECT 1 FROM unresolved u WHERE u.generation=i.generation)) LIMIT 1""", (route,)).fetchone():
            raise ValueError('quorum frozen by unresolved reuse reservation')

    def inventory_status(self, route):
        with self._connect() as c:
            row = c.execute('SELECT inventory_complete FROM routes WHERE id=?', (route,)).fetchone()
            if row is None:
                raise ValueError('unknown route')
            return 'complete' if row[0] else 'unknown'

    def add_enrollment(self, route, enrollment, device, *, credential=None):
        credential = device if credential is None else credential
        _identity(route); _identity(enrollment); _identity(device); _identity(credential)
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            self._require_mutable_quorum(c, route)
            c.execute("INSERT INTO enrollments(route,enrollment,device,credential) VALUES (?,?,?,?)", (route, enrollment, device, credential))
            c.execute('UPDATE routes SET inventory_complete=0 WHERE id=?', (route,))
            c.execute('COMMIT')

    def replace_enrollment(self, route, old_epoch, new_epoch, device, *, credential):
        for value in (route, old_epoch, new_epoch, device, credential):
            _identity(value)
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            self._require_mutable_quorum(c, route)
            if c.execute('SELECT 1 FROM enrollments WHERE credential=?', (credential,)).fetchone():
                raise ValueError('new credential binding required')
            if c.execute('UPDATE enrollments SET current=0 WHERE route=? AND enrollment=? AND device=? AND current=1',
                         (route, old_epoch, device)).rowcount != 1:
                raise ValueError('current enrollment required')
            c.execute('INSERT INTO enrollments(route,enrollment,device,credential) VALUES (?,?,?,?)', (route, new_epoch, device, credential))
            c.execute('UPDATE routes SET inventory_complete=0 WHERE id=?', (route,))
            c.execute('COMMIT')

    def begin_publication(self, route, channel, key, sha256, size, *, memo_key=None, owner=None, summary_attempt=None):
        """Durably reserve an exact generation before any external upload."""
        _identity(route); _object(channel, key)
        if (channel == 'summary') != (summary_attempt is not None):
            raise ValueError('summary requires governed attempt and dedicated channel')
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
            self._summary_expire(c, route)
            if summary_attempt is not None:
                try:
                    self._summary_require_current(c, summary_attempt, route, expected='ready')
                except ValueError:
                    c.execute('COMMIT')
                    raise
                intended = c.execute('SELECT channel,key,sha,size FROM summary_attempts WHERE attempt=?', (summary_attempt,)).fetchone()
                if intended != (channel, key, sha256, size):
                    raise ValueError('summary object mismatch')
            if owner_json and c.execute('SELECT 1 FROM owner_cancellations WHERE route=? AND memo_key=? AND owner=?', (route, memo_key, owner_json)).fetchone():
                raise ValueError('owner cancelled')
            if owner_json and c.execute('SELECT 1 FROM publication_intents WHERE route=? AND memo_key=? AND owner=? AND channel=? AND key=?',
                                        (route, memo_key, owner_json, channel, key)).fetchone():
                raise ValueError('owner already used for this object')
            route_row = c.execute('SELECT kind,namespace,inventory_complete FROM routes WHERE id=?', (route,)).fetchone()
            if not route_row or not route_row[1] or (route_row[0] == 'earshot' and channel == 'replies'):
                raise ValueError('missing canonical namespace or incompatible channel')
            if c.execute('SELECT 1 FROM generations WHERE route=? AND key=? AND active=1', (route, key)).fetchone():
                c.execute('COMMIT')
                raise ValueError('active generation requires explicit withdrawal')
            if c.execute('SELECT 1 FROM unresolved u JOIN publication_intents i ON i.generation=u.generation WHERE i.route=? AND i.key=?', (route, key)).fetchone():
                c.execute('COMMIT')
                raise ValueError('unresolved generation blocks reuse')
            if c.execute('SELECT 1 FROM generations WHERE route=? AND key=? AND published_at=?', (route, key, UNVERIFIED)).fetchone():
                # That upload may still land, and would overwrite newer bytes.
                c.execute('COMMIT')
                raise ValueError('unverified upload blocks reuse')
            old = c.execute('SELECT w.request FROM generations g LEFT JOIN withdrawals w ON w.generation=g.generation WHERE g.route=? AND g.key=?', (route, key)).fetchall()
            if old:
                # Replacement/revocation never proves an old installation quiet.
                # Conservatively require every historical epoch. Missing proof
                # from a revoked epoch cannot be minted with its old credential.
                enrollments = c.execute('SELECT enrollment FROM enrollments WHERE route=?', (route,)).fetchall()
                current = c.execute('SELECT 1 FROM enrollments WHERE route=? AND current=1 LIMIT 1', (route,)).fetchone()
                if not route_row[2] or not enrollments or not current or any(not request or not c.execute(
                        'SELECT 1 FROM receipts WHERE route=? AND enrollment=? AND request=?', (route, e[0], request)).fetchone()
                        for (request,) in old for e in enrollments):
                    c.execute('COMMIT')
                    raise ValueError('same-key withdrawal quorum unresolved')
            c.execute('INSERT INTO publication_intents(generation,route,channel,key,sha,size,state,memo_key,owner,reuse) VALUES (?,?,?,?,?,?,?,?,?,?)', (generation, route, channel, key, sha256, size, 'pending', memo_key, owner_json, int(bool(old))))
            if summary_attempt is not None:
                c.execute("UPDATE summary_attempts SET generation=?,state='pending' WHERE attempt=?", (generation, summary_attempt))
            c.execute('COMMIT')
        return generation

    def admit_transport(self, generation):
        """Durable possible-PUT boundary. Must succeed BEFORE entering transport.

        Cancel and this transition are serialized by SQLite. Once committed,
        neither an exception nor a restart may assert that no bytes landed.
        """
        _identity(generation)
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            if c.execute('PRAGMA user_version').fetchone()[0] == 4:
                summary = c.execute('SELECT attempt,route FROM summary_attempts WHERE generation=?', (generation,)).fetchone()
                if summary:
                    self._summary_require_current(c, summary[0], summary[1], expected='pending')
            if c.execute("""UPDATE publication_intents SET transport_started=1
                    WHERE generation=? AND state='pending' AND transport_started=0""", (generation,)).rowcount != 1:
                raise ValueError('transport admission refused')
            c.execute('COMMIT')

    def finish_publication(self, generation, size, published_at):
        """Finalize generic publications; Summary requires the private verified path."""
        self._finish_publication(generation, size, published_at)

    def _finish_verified_summary(self, generation, route, key, raw, transport):
        """Coordinator-only process boundary: read back actual LIST and GET before commit.

        Coordinator holds the key lock and supplies its trusted sole-writer transport.
        Python private methods and transport implementations are trusted code, not
        an isolation boundary against malicious code in the same process.
        """
        self._finish_publication(generation, None, None, summary_transport=(route, key, raw, transport))

    def _finish_publication(self, generation, size, published_at, *, summary_transport=None):
        """Finalize Summary only after readback from the coordinator's trusted transport."""
        if summary_transport is not None:
            route, key, raw, transport = summary_transport
            entries = transport.list(route, key)
            matches = [entry for entry in entries if entry.get('key') == key]
            if len(matches) != 1 or type(matches[0].get('size')) is not int or matches[0]['size'] != len(raw):
                raise ValueError('LIST mismatch')
            stamp = matches[0]['last_modified']
            parsed = dt.datetime.fromisoformat(stamp.replace('Z', '+00:00'))
            if parsed.tzinfo is None:
                raise ValueError('LIST timestamp lacks zone')
            published_at = parsed.astimezone(dt.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
            observed = transport.get(route, key)
            if not isinstance(observed, bytes) or observed != raw:
                raise ValueError('downloaded object does not match publication')
            size = len(observed)
        _identity(generation)
        if not isinstance(published_at, str) or not re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z', published_at):
            raise ValueError('invalid LIST timestamp')
        dt.datetime.strptime(published_at, '%Y-%m-%dT%H:%M:%S.%fZ')
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            row = c.execute('SELECT route,channel,key,sha,size,state,transport_started FROM publication_intents WHERE generation=?', (generation,)).fetchone()
            if not row or row[5] != 'pending' or not row[6] or type(size) is not int or size != row[4]:
                raise ValueError('unresolved intent or LIST mismatch')
            if c.execute('PRAGMA user_version').fetchone()[0] == 4:
                summary = c.execute('SELECT attempt FROM summary_attempts WHERE generation=?', (generation,)).fetchone()
                if summary:
                    if summary_transport is None or (route, key, hashlib.sha256(observed).hexdigest(), size) != (row[0], row[2], row[3], row[4]):
                        raise ValueError('summary requires coordinator verification')
                    self._summary_require_current(c, summary[0], row[0], expected='pending')
                    c.execute("UPDATE summary_attempts SET state='active' WHERE attempt=?", (summary[0],))
            c.execute('INSERT INTO generations VALUES (?,?,?,?,?,?,?,1)', (generation, *row[:4], size, published_at))
            c.execute("UPDATE publication_intents SET state='active' WHERE generation=?", (generation,))
            self._bump(c, row[0])
            c.execute('COMMIT')

    def fail_publication(self, generation):
        _identity(generation)
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            row = c.execute('SELECT route,state FROM publication_intents WHERE generation=?', (generation,)).fetchone()
            if row:
                self._summary_expire(c, row[0])
                row = c.execute('SELECT route,state FROM publication_intents WHERE generation=?', (generation,)).fetchone()
            if row and row[1] == 'active':
                self._retire(c, generation, row[0])
                c.execute("INSERT OR IGNORE INTO unresolved VALUES (?, 'active publication not announced')", (generation,))
            elif row and row[1] == 'pending':
                c.execute("""UPDATE publication_intents SET state=CASE WHEN transport_started=1
                    THEN 'failed' ELSE 'aborted' END WHERE generation=?""", (generation,))
            if c.execute('PRAGMA user_version').fetchone()[0] == 4:
                c.execute("UPDATE summary_attempts SET state='failed' WHERE generation=? AND state IN ('pending','active')", (generation,))
            c.execute('COMMIT')

    @staticmethod
    def _retire(c, generation, route):
        c.execute('UPDATE generations SET active=0 WHERE generation=? AND active=1', (generation,))
        c.execute('INSERT OR IGNORE INTO withdrawals VALUES (?,?)', (uuid.uuid4().hex, generation))
        c.execute("UPDATE publication_intents SET state='withdrawn' WHERE generation=?", (generation,))
        if c.execute('PRAGMA user_version').fetchone()[0] == 4:
            c.execute("UPDATE summary_attempts SET state='withdrawn' WHERE generation=? AND state='active'", (generation,))
        c.execute('INSERT OR IGNORE INTO removal_obligations(generation) VALUES (?)', (generation,))
        Authority._bump(c, route)

    def mark_announced(self, generation):
        _identity(generation)
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            if c.execute('PRAGMA user_version').fetchone()[0] == 4:
                row = c.execute('SELECT attempt,route FROM summary_attempts WHERE generation=?', (generation,)).fetchone()
                if row:
                    self._summary_require_current(c, row[0], row[1], expected='active')
            if c.execute("UPDATE publication_intents SET announced=1 WHERE generation=? AND state='active'", (generation,)).rowcount != 1:
                raise ValueError('generation no longer active')
            c.execute('COMMIT')

    def recover_unannounced(self, route):
        """Retire exact unannounced active rows; possible external bytes remain unresolved."""
        _identity(route)
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            self._summary_expire(c, route)
            if c.execute('PRAGMA user_version').fetchone()[0] == 4:
                c.execute("""UPDATE summary_attempts SET state='aborted' WHERE state='pending' AND generation IN
                    (SELECT generation FROM publication_intents WHERE route=? AND state='pending' AND transport_started=0)""", (route,))
            c.execute("""UPDATE publication_intents SET state='aborted'
                WHERE route=? AND state='pending' AND transport_started=0""", (route,))
            rows = c.execute("SELECT generation FROM publication_intents WHERE route=? AND state='active' AND announced=0", (route,)).fetchall()
            for (generation,) in rows:
                self._retire(c, generation, route)
                c.execute("INSERT OR IGNORE INTO unresolved VALUES (?, 'recovered unannounced')", (generation,))
            c.execute('COMMIT')
        return [row[0] for row in rows]

    def reconcile_unresolved(self, generation):
        """Retire an exact known active generation or retain ambiguous bytes unresolved.

        This never asserts absence or releases a possible-upload fence. Releasing one
        needs the publication key lock: Coordinator.reconcile.
        """
        self.fail_publication(generation)
        with self._connect() as c:
            row = c.execute('SELECT state FROM publication_intents WHERE generation=?', (generation,)).fetchone()
            if not row:
                raise ValueError('unknown generation')
            return row[0]

    def fenced_publications(self, route):
        """Exact generations that make snapshot() and every removal on the route refuse, oldest first."""
        _identity(route)
        with self._connect() as c:
            rows = c.execute('''SELECT i.generation,i.key,i.state FROM publication_intents i WHERE i.route=?
                AND (i.state IN ('pending','failed','cancelled') OR (i.state='active' AND i.announced=0)
                     OR EXISTS (SELECT 1 FROM unresolved u WHERE u.generation=i.generation))
                ORDER BY i.rowid''', (route,)).fetchall()
        return [dict(zip(('generation', 'key', 'state'), row)) for row in rows]

    def retire_fenced(self, route, generation):
        """Release one fence by withdrawing its exact generation; Coordinator.reconcile only.

        The caller holds the publication key lock, so no publisher is still working on
        this generation. This never asserts that the bytes are absent. It records the
        generation as withdrawn, so the snapshot names it, no consumer may play it, and
        removal still needs the full receipt quorum. An upload nobody verified may even
        land later, so its key is marked UNVERIFIED and begin_publication never reuses it.

        Returns the state it released, or None when the generation fences nothing.
        """
        _identity(route); _identity(generation)
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            row = c.execute('''SELECT channel,key,sha,size,state,transport_started,announced FROM publication_intents
                WHERE route=? AND generation=?''', (route, generation)).fetchone()
            if row is None:
                raise ValueError('unknown generation')
            *metadata, state, started, announced = row
            cleared = c.execute('DELETE FROM unresolved WHERE generation=?', (generation,)).rowcount
            summaries = c.execute('PRAGMA user_version').fetchone()[0] == 4
            if state == 'pending' and not started:
                c.execute("UPDATE publication_intents SET state='aborted' WHERE generation=?", (generation,))
                if summaries:
                    c.execute("UPDATE summary_attempts SET state='aborted' WHERE generation=? AND state='pending'", (generation,))
            elif state in ('pending', 'failed', 'cancelled'):
                c.execute('INSERT INTO generations VALUES (?,?,?,?,?,?,?,0)', (generation, route, *metadata, UNVERIFIED))
                self._retire(c, generation, route)
                if summaries:
                    c.execute("UPDATE summary_attempts SET state='failed' WHERE generation=? AND state='pending'", (generation,))
            elif state == 'active' and not announced:
                self._retire(c, generation, route)
            elif not cleared:
                c.execute('COMMIT')
                return None
            c.execute('COMMIT')
        return state

    def cancel_publication(self, generation):
        _identity(generation)
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            row = c.execute('SELECT route,state,transport_started FROM publication_intents WHERE generation=?', (generation,)).fetchone()
            if row:
                self._summary_expire(c, row[0])
                if c.execute('PRAGMA user_version').fetchone()[0] == 4:
                    c.execute("""UPDATE summary_attempts SET state=CASE WHEN ?=1 THEN 'cancelled' ELSE 'aborted' END
                        WHERE generation=? AND state='pending' AND EXISTS
                        (SELECT 1 FROM publication_intents WHERE generation=? AND state='pending')""", (row[2], generation, generation))
                c.execute("""UPDATE publication_intents SET state=CASE WHEN transport_started=1
                    THEN 'cancelled' ELSE 'aborted' END WHERE generation=? AND state='pending'""", (generation,))
            c.execute('COMMIT')

    def cancel_owner(self, route, memo_key, owner):
        """Fence one captured owner and atomically cancel/withdraw its exact generations."""
        _identity(route)
        if not isinstance(memo_key, str) or not memo_key:
            raise ValueError('invalid memo key')
        owner_json = _owner(owner)
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            self._summary_expire(c, route)
            c.execute('INSERT OR IGNORE INTO owner_cancellations VALUES (?,?,?)', (route, memo_key, owner_json))
            rows = c.execute('SELECT generation,state FROM publication_intents WHERE route=? AND memo_key=? AND owner=?',
                             (route, memo_key, owner_json)).fetchall()
            for generation, state in rows:
                if state == 'pending':
                    if c.execute('PRAGMA user_version').fetchone()[0] == 4:
                        c.execute("""UPDATE summary_attempts SET state=CASE WHEN
                            (SELECT transport_started FROM publication_intents WHERE generation=?)=1
                            THEN 'cancelled' ELSE 'aborted' END WHERE generation=? AND state='pending'""", (generation, generation))
                    c.execute("""UPDATE publication_intents SET state=CASE WHEN transport_started=1
                        THEN 'cancelled' ELSE 'aborted' END WHERE generation=?""", (generation,))
                elif state == 'active':
                    announced = c.execute('SELECT announced FROM publication_intents WHERE generation=?', (generation,)).fetchone()[0]
                    self._retire(c, generation, route)
                    if not announced:
                        c.execute("INSERT OR IGNORE INTO unresolved VALUES (?, 'cancelled before announcement')", (generation,))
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
            c.execute('BEGIN IMMEDIATE')
            route = c.execute('SELECT route FROM publication_intents WHERE generation=?', (generation,)).fetchone()
            if route:
                self._summary_expire(c, route[0])
            row = c.execute('SELECT state FROM publication_intents WHERE generation=?', (generation,)).fetchone()
            c.execute('COMMIT')
            return bool(row and row[0] == 'active')

    def publications(self, route):
        """Return durable recovery facts, including ambiguous failed and pending uploads."""
        _identity(route)
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            if not c.execute('SELECT 1 FROM routes WHERE id=?', (route,)).fetchone():
                raise ValueError('unknown route')
            self._summary_expire(c, route)
            rows = c.execute('''SELECT i.generation,i.memo_key,i.owner,i.channel,i.key,i.state,w.request,i.announced,i.transport_started,i.reuse
                FROM publication_intents i LEFT JOIN withdrawals w ON w.generation=i.generation
                WHERE i.route=? ORDER BY i.rowid''', (route,)).fetchall()
            c.execute('COMMIT')
        return [dict(generation=g, memo_key=m, owner=json.loads(o) if o is not None else None,
                     channel=ch, key=k, state=s, request=request, announced=bool(announced),
                     transport_started=bool(started), reuse=bool(reuse))
                for g, m, o, ch, k, s, request, announced, started, reuse in rows]

    def publish(self, route, channel, key, sha256, size, published_at):
        raise RuntimeError('direct publication is disabled; use Coordinator')

    def withdraw(self, route, channel, key, generation):
        _identity(route); _identity(generation); _object(channel, key)
        with self._connect() as c:
            c.execute("BEGIN IMMEDIATE")
            self._summary_expire(c, route)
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
            announced = c.execute('SELECT announced FROM publication_intents WHERE generation=?', (generation,)).fetchone()
            if announced and not announced[0]:
                c.execute("INSERT OR IGNORE INTO unresolved VALUES (?, 'withdrawn before announcement')", (generation,))
            c.execute("UPDATE generations SET active=0 WHERE generation=?", (generation,))
            c.execute("UPDATE publication_intents SET state='withdrawn' WHERE generation=? AND state='active'", (generation,))
            if c.execute('PRAGMA user_version').fetchone()[0] == 4:
                c.execute("UPDATE summary_attempts SET state='withdrawn' WHERE generation=? AND state='active'", (generation,))
            c.execute('INSERT INTO withdrawals VALUES (?,?)', (request, generation))
            c.execute('INSERT INTO removal_obligations(generation) VALUES (?)', (generation,))
            self._bump(c, route)
            c.execute("COMMIT")
            return request

    def removal_inventory(self, route):
        _identity(route)
        with self._connect() as c:
            if not c.execute('SELECT 1 FROM routes WHERE id=?', (route,)).fetchone():
                raise ValueError('unknown route')
            rows = c.execute('''SELECT g.generation,g.channel,g.key,o.state,o.attempts,o.retry_at,o.error
                FROM removal_obligations o JOIN generations g ON g.generation=o.generation
                WHERE g.route=? ORDER BY g.rowid''', (route,)).fetchall()
        return [dict(zip(('generation','channel','key','state','attempts','retry_at','error'), row)) for row in rows]

    def record_removal_failure(self, route, generation, *, error, retry_at):
        _identity(route); _identity(generation)
        if not isinstance(error, str) or not error or len(error) > 1024 or type(retry_at) is not int or retry_at < 0:
            raise ValueError('bounded error and retry time required')
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            row = c.execute('''SELECT g.key,i.rowid FROM generations g JOIN publication_intents i
                ON i.generation=g.generation WHERE g.route=? AND g.generation=? AND g.active=0''', (route, generation)).fetchone()
            if not row or self._superseded(c, route, *row):
                raise ValueError('stale removal generation')
            if c.execute("UPDATE removal_obligations SET state='failed',attempts=attempts+1,retry_at=?,error=? WHERE generation=?", (retry_at, error, generation)).rowcount != 1:
                raise ValueError('unknown obligation')
            c.execute('COMMIT')

    # ---- HOLOC-109: removal eligibility and confirmed removal -----------------
    #
    # An obligation is physically removable only when every consumer that could
    # still advertise the generation has proved it stopped. Every rule below is
    # fail-closed: unknown inventory, a missing receipt from ANY enrollment epoch,
    # an unresolved/ambiguous publication anywhere on the route, or a newer
    # publication intent for the same key means "not yet", never "assume quiet".
    # There is no TTL or age shortcut.

    @staticmethod
    def _superseded(c, route, key, rowid):
        """A newer intent for this key may have put its own bytes there. An aborted one never started."""
        return c.execute("""SELECT 1 FROM publication_intents WHERE route=? AND key=? AND rowid>?
            AND state!='aborted' LIMIT 1""", (route, key, rowid)).fetchone() is not None

    @staticmethod
    def _removal_fence(c, route):
        """Route-level reason nothing on `route` may be removed now, or None.

        Mirrors snapshot()'s UnresolvedPublication/revision/channel fences and
        begin_publication()'s same-key quorum preconditions (complete, nonempty
        inventory with a current enrollment).
        """
        row = c.execute('SELECT kind,revision,inventory_complete,namespace FROM routes WHERE id=?', (route,)).fetchone()
        if row is None:
            raise ValueError('unknown route')
        kind, revision, complete, namespace = row
        if c.execute("""SELECT 1 FROM publication_intents WHERE route=? AND (state IN ('pending','failed','cancelled')
                OR (state='active' AND announced=0)) LIMIT 1""", (route,)).fetchone():
            return 'unresolved publication'
        if c.execute('SELECT 1 FROM unresolved u JOIN publication_intents i ON i.generation=u.generation WHERE i.route=? LIMIT 1',
                     (route,)).fetchone():
            return 'unresolved generation'
        if not complete:
            return 'inventory unknown'
        if not namespace:
            return 'namespace unbound'
        if revision > _MAX_WIRE_REVISION:
            return 'wire revision exhausted'
        if kind == 'earshot' and c.execute("SELECT 1 FROM generations WHERE route=? AND channel='replies' LIMIT 1", (route,)).fetchone():
            return 'invalid earshot channel'
        if (not c.execute('SELECT 1 FROM enrollments WHERE route=? LIMIT 1', (route,)).fetchone()
                or not c.execute('SELECT 1 FROM enrollments WHERE route=? AND current=1 LIMIT 1', (route,)).fetchone()):
            return 'no enrolled consumer'
        return None

    @staticmethod
    def _obligation_eligible(c, route, generation, now):
        row = c.execute('''SELECT g.key,g.active,w.request,i.rowid,i.state,o.state,o.retry_at
            FROM removal_obligations o JOIN generations g ON g.generation=o.generation
            JOIN publication_intents i ON i.generation=g.generation
            LEFT JOIN withdrawals w ON w.generation=g.generation
            WHERE g.route=? AND g.generation=?''', (route, generation)).fetchone()
        if row is None:
            return False
        key, active, request, rowid, intent_state, state, retry_at = row
        if active or not request or intent_state != 'withdrawn':
            return False
        if state == 'failed':
            if retry_at is None or retry_at > now:
                return False  # backoff honoured; a failed row without retry_at is never retried blindly
        elif state != 'pending':
            return False
        if c.execute('SELECT 1 FROM unresolved WHERE generation=?', (generation,)).fetchone():
            return False
        if Authority._superseded(c, route, key, rowid):
            return False
        # Every enrollment row, current AND historical epochs (as begin_publication).
        if c.execute('''SELECT 1 FROM enrollments e WHERE e.route=? AND NOT EXISTS (SELECT 1 FROM receipts r
                WHERE r.route=e.route AND r.enrollment=e.enrollment AND r.request=?) LIMIT 1''', (route, request)).fetchone():
            return False
        return True

    @staticmethod
    def _now(now):
        if now is None:
            return int(time.time())
        if type(now) is not int or now < 0:
            raise ValueError('integer epoch seconds required')
        return now

    def removal_fence(self, route):
        """Diagnostic: why nothing on the route is removable now (None when the route is open)."""
        _identity(route)
        with self._connect() as c:
            c.execute('BEGIN')
            reason = self._removal_fence(c, route)
            c.execute('COMMIT')
        return reason

    def eligible_removals(self, route, *, now=None):
        """Obligations whose generation may be physically removed now, oldest first.

        Read-only. The caller must re-check `removal_eligible` under the
        Coordinator key lock immediately before touching the object.
        """
        _identity(route)
        now = self._now(now)
        with self._connect() as c:
            c.execute('BEGIN')
            if self._removal_fence(c, route):
                c.execute('COMMIT')
                return []
            rows = c.execute('''SELECT g.generation,g.channel,g.key,o.state,o.attempts,o.retry_at,o.error,i.memo_key,i.owner
                FROM removal_obligations o JOIN generations g ON g.generation=o.generation
                JOIN publication_intents i ON i.generation=g.generation
                WHERE g.route=? ORDER BY g.rowid''', (route,)).fetchall()
            due = [row for row in rows if self._obligation_eligible(c, route, row[0], now)]
            c.execute('COMMIT')
        return [dict(generation=g, channel=ch, key=k, state=s, attempts=n, retry_at=r, error=e, memo_key=m,
                     owner=json.loads(o) if o is not None else None)
                for g, ch, k, s, n, r, e, m, o in due]

    def removal_eligible(self, route, generation, *, key, namespace, now=None):
        """Exact re-check for one obligation. `key` and `namespace` must match the
        generation's object and the route's bound canonical namespace, so a
        changed transport mapping can never redirect a removal to another bucket."""
        _identity(route); _identity(generation)
        now = self._now(now)
        with self._connect() as c:
            c.execute('BEGIN')
            row = c.execute('''SELECT g.key,r.namespace FROM generations g JOIN routes r ON r.id=g.route
                WHERE g.route=? AND g.generation=?''', (route, generation)).fetchone()
            ok = bool(row and row[0] == key and row[1] is not None and row[1] == namespace
                      and not self._removal_fence(c, route) and self._obligation_eligible(c, route, generation, now))
            c.execute('COMMIT')
        return ok

    def removed_publications(self, route):
        """Generations whose removal is confirmed, with no removal still owed for the same key."""
        _identity(route)
        with self._connect() as c:
            rows = c.execute('''SELECT g.generation,g.key,i.memo_key,i.owner FROM generations g
                JOIN publication_intents i ON i.generation=g.generation
                WHERE g.route=? AND g.active=0 AND i.owner IS NOT NULL AND NOT EXISTS (
                    SELECT 1 FROM removal_obligations o JOIN generations k ON k.generation=o.generation
                    WHERE k.route=g.route AND k.key=g.key) ORDER BY g.rowid''', (route,)).fetchall()
        return [dict(generation=g, key=k, memo_key=m, owner=json.loads(o)) for g, k, m, o in rows]

    def record_removal_success(self, route, generation, *, now=None):
        """Confirmed physical absence of exactly this retired generation's object.

        The obligation row is the queue entry and leaves ONLY here. The success
        fact is the obligation's absence for a retired generation: generations
        (active=0), withdrawals, receipts and the 'withdrawn' intent remain as
        history (every retirement path inserts an obligation, so "retired and
        no obligation" means "removal confirmed"). Refused atomically when any
        newer intent exists for the key: such a removal cannot be attributed. Also
        refused when a consumer enrolled meanwhile without a receipt: the object is
        gone, so a later pass records it once that consumer has proved it stopped.
        """
        _identity(route); _identity(generation)
        now = self._now(now)
        with self._connect() as c:
            c.execute('BEGIN IMMEDIATE')
            row = c.execute('''SELECT g.key,i.rowid FROM generations g JOIN publication_intents i
                ON i.generation=g.generation WHERE g.route=? AND g.generation=? AND g.active=0''', (route, generation)).fetchone()
            if not row or self._superseded(c, route, *row):
                raise ValueError('stale removal generation')
            if not c.execute('SELECT 1 FROM removal_obligations WHERE generation=?', (generation,)).fetchone():
                raise ValueError('unknown obligation')
            if not self._obligation_eligible(c, route, generation, now):
                raise ValueError('removal quorum changed')
            c.execute('DELETE FROM removal_obligations WHERE generation=?', (generation,))
            c.execute('COMMIT')

    def snapshot(self, route, enrollment, device, *, installation=None, version=VERSION):
        if version not in (VERSION, 'earshot-withdrawal.v2'):
            raise ValueError('unsupported snapshot version')
        _identity(route); _identity(enrollment); _identity(device)
        if installation is not None:
            _identity(installation)
        if version == 'earshot-withdrawal.v2' and installation is None:
            raise ValueError('v2 installation binding required')
        with self._connect() as c:
            c.execute("BEGIN IMMEDIATE")
            if not c.execute("SELECT 1 FROM enrollments WHERE route=? AND enrollment=? AND credential=? AND current=1", (route, enrollment, device)).fetchone():
                raise ValueError("unknown enrollment")
            if installation is not None and not c.execute(
                    'SELECT 1 FROM enrollments WHERE route=? AND enrollment=? AND device=?', (route, enrollment, installation)).fetchone():
                raise ValueError('installation binding conflict')
            issued_at = int(self.clock() * 1000) if version == 'earshot-withdrawal.v2' else None
            if issued_at is not None and not 0 <= issued_at <= _MAX_WIRE_REVISION - 5000:
                raise ValueError('invalid authority clock')
            self._summary_expire(c, route)
            if c.execute("SELECT 1 FROM publication_intents WHERE route=? AND (state IN ('pending','failed','cancelled') OR (state='active' AND announced=0)) LIMIT 1", (route,)).fetchone() or c.execute('SELECT 1 FROM unresolved u JOIN publication_intents i ON i.generation=u.generation WHERE i.route=? LIMIT 1', (route,)).fetchone():
                c.execute('COMMIT')
                raise UnresolvedPublication('possible external bytes require reconciliation')
            kind = c.execute("SELECT kind FROM routes WHERE id=?", (route,)).fetchone()[0]
            if kind == 'earshot' and c.execute("SELECT 1 FROM generations WHERE route=? AND channel='replies' LIMIT 1", (route,)).fetchone():
                raise ValueError('invalid Earshot channel')
            revision = c.execute("SELECT revision FROM routes WHERE id=?", (route,)).fetchone()[0]
            if revision > _MAX_WIRE_REVISION:
                # Do not freeze retirement or emit a rounded/unreadable snapshot.
                # All consumers must treat this as unavailable, not empty.
                raise UnresolvedPublication('wire revision exhausted; migration required')
            active = [dict(zip(("channel", "key", "generation", "sha256", "size", "published_at"), r)) for r in
                      c.execute("SELECT channel,key,generation,sha,size,published_at FROM generations WHERE route=? AND active=1 ORDER BY generation", (route,))]
            if version == 'earshot-withdrawal.v2':
                self._summary_schema(c)
                for row in active:
                    if row['channel'] != 'summary':
                        continue
                    matches = c.execute('''SELECT a.deadline FROM summary_attempts a
                        JOIN summary_contexts x ON x.route=a.route AND x.scope=a.scope
                        WHERE a.route=? AND a.generation=? AND a.state='active'
                          AND a.channel=? AND a.key=? AND a.sha=? AND a.size=?
                          AND a.revision=x.revision AND a.binding=x.binding''',
                        (route, row['generation'], row['channel'], row['key'], row['sha256'], row['size'])).fetchall()
                    if len(matches) != 1 or type(matches[0][0]) is not int or not 0 < matches[0][0] <= _MAX_WIRE_REVISION:
                        raise ValueError('summary deadline binding unavailable')
                    row['expires_at'] = matches[0][0]
            if version == 'earshot-withdrawal.v2':
                # Only `active` permits playback, so this list is an acknowledgement queue: oldest first,
                # one page, and an entry leaves it only through this enrollment's own receipt.
                rows = c.execute("""SELECT w.request,g.channel,g.key,g.generation FROM withdrawals w
                    JOIN generations g ON g.generation=w.generation WHERE g.route=? AND NOT EXISTS (
                        SELECT 1 FROM receipts r WHERE r.route=g.route AND r.enrollment=? AND r.request=w.request)
                    ORDER BY w.rowid LIMIT ?""", (route, enrollment, _UNACKNOWLEDGED_PAGE))
            else:
                rows = c.execute("SELECT w.request,g.channel,g.key,g.generation FROM withdrawals w JOIN generations g ON g.generation=w.generation WHERE g.route=? ORDER BY w.request", (route,))
            withdrawals = [dict(zip(("request_id", "channel", "key", "generation"), r)) for r in rows]
            c.execute("COMMIT")
        payload = dict(version=version, route_id=route, enrollment_id=enrollment, revision=revision,
                       active=active, withdrawals=withdrawals)
        if issued_at is not None:
            payload.update(installation_id=installation, issued_at=issued_at, current_until=issued_at + 5000)
        raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=True).encode()
        if len(raw) > 1024 * 1024 or len(active) > 10000 or len(withdrawals) > 10000:
            raise ValueError("snapshot exceeds consumer limits")
        return raw

    def receipt(self, device, receipt, *, installation=None):
        fields = {"version", "route_id", "enrollment_id", "request_id", "channel", "key", "generation", "result"}
        if not isinstance(receipt, dict) or set(receipt) != fields or receipt["version"] != VERSION or receipt["result"] != "withdrawn":
            raise ValueError("invalid receipt")
        for name in ("route_id", "enrollment_id", "request_id", "generation"):
            _identity(receipt[name])
        _identity(device); _object(receipt["channel"], receipt["key"])
        if installation is not None:
            _identity(installation)
        with self._connect() as c:
            c.execute("BEGIN IMMEDIATE")
            row = c.execute("""SELECT 1 FROM withdrawals w JOIN generations g ON w.generation=g.generation
                JOIN enrollments e ON e.route=g.route WHERE e.credential=? AND e.enrollment=? AND e.current=1 AND g.route=?
                AND w.request=? AND g.channel=? AND g.key=? AND g.generation=?""",
                (device, receipt["enrollment_id"], receipt["route_id"], receipt["request_id"], receipt["channel"], receipt["key"], receipt["generation"])).fetchone()
            if not row:
                raise ValueError("receipt scope or binding conflict")
            if installation is not None and not c.execute(
                    'SELECT 1 FROM enrollments WHERE route=? AND enrollment=? AND device=?',
                    (receipt['route_id'], receipt['enrollment_id'], installation)).fetchone():
                raise ValueError('installation binding conflict')
            if c.execute("INSERT OR IGNORE INTO receipts VALUES (?,?,?)", (receipt["route_id"], receipt["enrollment_id"], receipt["request_id"])).rowcount:
                # The receipt changes this install's V2 list, and content may only change with the revision.
                self._bump(c, receipt["route_id"])
            c.execute("COMMIT")
        return dict(receipt)
