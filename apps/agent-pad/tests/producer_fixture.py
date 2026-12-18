#!/usr/bin/env python3
"""Real-producer fixture for Agent Pad browser tests (HOLOC-119 / HOLOC-120).

Runs the ACTUAL services/inbox-watcher withdrawal producer (Authority, Coordinator,
Adapter, RegistryAuthorizer, device_registry, withdrawal_http.server) over a private
temp directory, a synthetic in-memory transport and synthetic credentials, and
exposes it on loopback so a test never has to hand-write withdrawal JSON.

    python3 producer_fixture.py --services <abs services/inbox-watcher>

Prints ONE JSON line when ready, then serves until stdin closes or SIGTERM/SIGINT:

    {"authority":"http://127.0.0.1:P1","control":"http://127.0.0.1:P2","route":"car","enrollment":"epoch1"}

AUTHORITY (the unmodified producer wire, `withdrawal_http.server(adapter)`):
    GET|POST /v1/withdrawal   Authorization: Bearer <synthetic secret>

CONTROL (JSON, test-only, loopback, CORS open):
    POST /publish            {channel,key,wav_seconds?|b64?,tone_hz?,last_modified?,fault?}
                             -> {generation,sha256,size,published_at,route,channel,key}
    POST /withdraw           {channel,key,generation} -> {request_id}
    GET  /object?key=        raw stored bytes (withdrawn bytes stay: the producer never deletes)
    GET  /list?prefix=       S3 ListBucketResult XML (list-type=2, start-after, max-keys,
                             continuation-token honoured; LastModified == recorded published_at)
    GET  /state              ledger read straight from sqlite (read-only) + Authority.publications
    POST /revoke             {device?} revoke the currently served registry device (default)
    POST /replace-enrollment {revoke_old?} registry-vN + epochN bound, adapter swapped atomically
    POST /inventory-complete {complete?=true}
    GET  /credential         {enrollment,secret,route,...} synthetic, test-only
    GET  /health

Producer errors come back as JSON {"error": "<Class>:<message>"}: 409 for ValueError/KeyError/
IntegrityError, 503 for UnresolvedPublication/RuntimeError/OSError/sqlite errors, 400 for a bad
control request, 500 for anything else. The server never crashes on a producer error.

`fault` on /publish (test-only, injected into the fake transport, not the producer):
    put-throw       store the bytes, then raise (ambiguous upload)  -> intent 'failed'
    list-mismatch   LIST reports the wrong size                     -> intent 'failed'
    announce-throw  fail inside Coordinator's announcing callback   -> retired + unresolved
Each leaves the route permanently unresolved (snapshot -> 503); restart the producer to recover.
"""
import argparse
import array
import base64
import datetime
import hashlib
import json
import math
import os
import re
import secrets as _secrets
import signal
import sqlite3
import struct
import sys
import tempfile
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from xml.sax.saxutils import escape

ROUTE = 'car'
STABLE = 'stable-install'
MAX_CONTROL_BODY = 96 * 1024 * 1024
MAX_WAV_SECONDS = 300

# Bound by load(): the producer modules live in --services, not on the default path.
device_registry = Authority = UnresolvedPublication = VERSION = Coordinator = None
Adapter = RegistryAuthorizer = credential_identity = withdrawal_http = None


def load(services):
    global device_registry, Authority, UnresolvedPublication, VERSION, Coordinator
    global Adapter, RegistryAuthorizer, credential_identity, withdrawal_http
    sys.dont_write_bytecode = True  # the services tree is read-only to this fixture
    sys.path.insert(0, services)
    import device_registry as _registry
    import withdrawal_http as _http
    from withdrawal_adapter import Adapter as _Adapter, RegistryAuthorizer as _Authorizer, credential_identity as _identity
    from withdrawal_authority import Authority as _Authority, UnresolvedPublication as _Unresolved, VERSION as _VERSION
    from withdrawal_coordinator import Coordinator as _Coordinator
    device_registry, withdrawal_http = _registry, _http
    Authority, UnresolvedPublication, VERSION, Coordinator = _Authority, _Unresolved, _VERSION, _Coordinator
    Adapter, RegistryAuthorizer, credential_identity = _Adapter, _Authorizer, _identity


class BadRequest(Exception):
    pass


def wav_bytes(seconds, rate=16000, tone_hz=440.0, amplitude=1200):
    """Valid 16 kHz mono 16-bit PCM RIFF/WAVE: a low-amplitude sine tone."""
    if isinstance(seconds, bool) or not isinstance(seconds, (int, float)) or not 0 <= seconds <= MAX_WAV_SECONDS:
        raise BadRequest('wav_seconds must be a number in [0, %d]' % MAX_WAV_SECONDS)
    if isinstance(tone_hz, bool) or not isinstance(tone_hz, (int, float)) or not 20 <= tone_hz <= 7000:
        raise BadRequest('tone_hz must be a number in [20, 7000]')
    count = int(round(seconds * rate))
    samples = array.array('h', (int(amplitude * math.sin(2 * math.pi * tone_hz * i / rate)) for i in range(count)))
    if sys.byteorder == 'big':
        samples.byteswap()
    pcm = samples.tobytes()
    header = (b'RIFF' + struct.pack('<I', 36 + len(pcm)) + b'WAVEfmt ' +
              struct.pack('<IHHIIHH', 16, 1, 1, rate, rate * 2, 2, 16) + b'data' + struct.pack('<I', len(pcm)))
    return header + pcm


def format_ms(ms):
    stamp = datetime.datetime.fromtimestamp(ms / 1000, datetime.timezone.utc)
    return stamp.isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def normalize_stamp(value):
    """Same normalisation Coordinator applies to the LIST LastModified (UTC, ms, Z)."""
    if isinstance(value, bool):
        raise BadRequest('last_modified invalid')
    if isinstance(value, (int, float)):
        return format_ms(int(value))  # epoch milliseconds
    if not isinstance(value, str):
        raise BadRequest('last_modified invalid')
    try:
        parsed = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        raise BadRequest('last_modified must be an ISO instant with a zone')
    if parsed.tzinfo is None:
        raise BadRequest('last_modified must carry a zone')
    return parsed.astimezone(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


class Store:
    """The test's fake transport (canonical_namespace/put/get/list), plus a settable clock.

    `now` is the LastModified the next put will carry; LIST reports it for that key, so the
    Coordinator records exactly the instant /list serves. Nothing ever deletes an object.
    """
    def __init__(self):
        self.objects = {}
        self.stamps = {}
        self.now = None
        self.fault = None
        self.mu = threading.Lock()

    def canonical_namespace(self, route):
        return 'https://private.invalid/' + route

    def put(self, route, key, raw):
        with self.mu:
            self.objects[route, key] = raw
            self.stamps[route, key] = self.now
        if self.fault == 'put-throw':
            raise RuntimeError('injected fault: bytes stored, then the PUT raised')

    def get(self, route, key):
        with self.mu:
            return self.objects[route, key]

    def list(self, route, key):
        with self.mu:
            raw, stamp = self.objects[route, key], self.stamps[route, key]
        size = len(raw) + 1 if self.fault == 'list-mismatch' else len(raw)
        return [dict(key=key, size=size, last_modified=stamp)]

    def items(self, route):
        with self.mu:
            return sorted((key, len(raw), self.stamps[r, key], raw) for (r, key), raw in self.objects.items() if r == route)


class Switch:
    """Atomic indirection so /replace-enrollment can swap the served Adapter."""
    def __init__(self, adapter):
        self.adapter = adapter

    def handle(self, method, header, body=b''):
        return self.adapter.handle(method, header, body)


class Producer:
    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='holoc-producer-fixture-')
        root = Path(self.tmp.name)
        self.db, self.registry, locks = root / 'journal.db', root / 'devices.json', root / 'locks'
        locks.mkdir()
        self.mu = threading.RLock()
        self.last_ms = 0
        self.store = Store()
        self.authority = Authority.initialize(self.db)
        self.authority.add_route(ROUTE, kind='car')
        self.coordinator = Coordinator(self.authority, locks, self.store)
        self.secrets = {}
        self.reader = self.secrets.__getitem__
        self.epochs = []
        self.switch = None
        first = self._epoch(1)
        device_registry.put_device(self.registry, first['registry'], first['reference'], self.reader)
        self.authority.add_enrollment(ROUTE, first['enrollment'], STABLE, credential=first['credential'])
        self.epochs.append(first)
        self.switch = Switch(self._adapter(first))
        self.revoked = set()

    def _epoch(self, n):
        reference = 'op://DeLoSecrets/synthetic-web-epoch-%d/credential' % n
        self.secrets[reference] = 'synthetic-' + _secrets.token_hex(20)
        return dict(enrollment='epoch%d' % n, registry='registry-v%d' % n, reference=reference,
                    secret=self.secrets[reference], credential=credential_identity(reference))

    def _adapter(self, epoch):
        return Adapter(self.authority, self.registry, ROUTE, epoch['enrollment'], reader=self.reader,
                       authorizer=RegistryAuthorizer(epoch['registry'], epoch['reference'], installation=STABLE))

    @property
    def current(self):
        return self.epochs[-1]

    def close(self):
        self.tmp.cleanup()

    # --- ledger reads (read-only sqlite, no Authority mutation path) -------------------------
    def _ro(self):
        conn = sqlite3.connect(self.db.resolve().as_uri() + '?mode=ro', uri=True, timeout=5, isolation_level=None)
        conn.execute('PRAGMA query_only=ON')
        return conn

    def state(self):
        conn = self._ro()
        try:
            conn.execute('BEGIN')
            revision, inventory = conn.execute('SELECT revision,inventory_complete FROM routes WHERE id=?', (ROUTE,)).fetchone()
            generations = [dict(generation=g, channel=c, key=k, sha256=s, size=n, published_at=p, active=bool(a))
                           for g, c, k, s, n, p, a in conn.execute(
                               'SELECT generation,channel,key,sha,size,published_at,active FROM generations WHERE route=? ORDER BY rowid', (ROUTE,))]
            withdrawals = [dict(request_id=r, generation=g, channel=c, key=k)
                           for r, g, c, k in conn.execute(
                               'SELECT w.request,g.generation,g.channel,g.key FROM withdrawals w JOIN generations g '
                               'ON g.generation=w.generation WHERE g.route=? ORDER BY w.rowid', (ROUTE,))]
            receipts = [dict(route=r, enrollment=e, request=q)
                        for r, e, q in conn.execute('SELECT route,enrollment,request FROM receipts WHERE route=? ORDER BY rowid', (ROUTE,))]
            enrollments = [dict(enrollment=e, device=d, credential=c, current=bool(cur))
                           for e, d, c, cur in conn.execute(
                               'SELECT enrollment,device,credential,current FROM enrollments WHERE route=? ORDER BY rowid', (ROUTE,))]
            conn.execute('COMMIT')
        finally:
            conn.close()
        return dict(route=ROUTE, revision=revision, inventory_complete=bool(inventory), generations=generations,
                    withdrawals=withdrawals, receipts=receipts, enrollments=enrollments,
                    publications=self.authority.publications(ROUTE))

    def published(self, generation):
        conn = self._ro()
        try:
            return conn.execute('SELECT published_at,sha,size FROM generations WHERE generation=?', (generation,)).fetchone()
        finally:
            conn.close()

    # --- control operations ------------------------------------------------------------------
    def next_stamp(self):
        ms = int(datetime.datetime.now(datetime.timezone.utc).timestamp() * 1000)
        self.last_ms = ms = max(ms, self.last_ms + 1)
        return format_ms(ms)

    def publish(self, body):
        channel, key = body.get('channel'), body.get('key')
        if not isinstance(channel, str) or not isinstance(key, str):
            raise BadRequest('channel and key are required strings')
        if 'b64' in body and 'wav_seconds' in body:
            raise BadRequest('b64 and wav_seconds are exclusive')
        if 'b64' in body:
            try:
                raw = base64.b64decode(body['b64'], validate=True)
            except (ValueError, TypeError):
                raise BadRequest('b64 invalid')
        else:
            raw = wav_bytes(body.get('wav_seconds', 1), tone_hz=body.get('tone_hz', 440))
        fault = body.get('fault')
        if fault not in (None, 'put-throw', 'list-mismatch', 'announce-throw'):
            raise BadRequest('unknown fault')
        stamp = normalize_stamp(body['last_modified']) if body.get('last_modified') is not None else None
        options = {}
        if fault == 'announce-throw':
            def announcing(_generation):
                raise RuntimeError('injected fault: announcement failed')
            options['announcing'] = announcing
        with self.mu:
            self.store.now = stamp or self.next_stamp()
            self.store.fault = fault if fault in ('put-throw', 'list-mismatch') else None
            try:
                generation = self.coordinator.publish(ROUTE, channel, key, raw, **options)
            finally:
                self.store.fault = None
            published_at, sha, size = self.published(generation)
        return dict(generation=generation, sha256=sha, size=size, published_at=published_at, route=ROUTE, channel=channel, key=key)

    def withdraw(self, body):
        channel, key, generation = body.get('channel'), body.get('key'), body.get('generation')
        if not all(isinstance(v, str) for v in (channel, key, generation)):
            raise BadRequest('channel, key and generation are required strings')
        with self.mu:
            return dict(request_id=self.authority.withdraw(ROUTE, channel, key, generation))

    def revoke(self, body):
        with self.mu:
            device = body.get('device', self.current['registry'])
            if not isinstance(device, str):
                raise BadRequest('device must be a string')
            device_registry.revoke_device(self.registry, device)
            self.revoked.add(device)
            return dict(revoked=device)

    def replace_enrollment(self, body):
        with self.mu:
            old = self.current
            n = len(self.epochs) + 1
            reference = 'op://DeLoSecrets/synthetic-web-epoch-%d/credential' % n
            if reference not in self.secrets:
                new = self._epoch(n)
            else:  # an earlier attempt registered the device but the ledger refused the swap
                new = dict(enrollment='epoch%d' % n, registry='registry-v%d' % n, reference=reference,
                           secret=self.secrets[reference], credential=credential_identity(reference))
            if new['registry'] not in device_registry.read_registry(self.registry)['devices']:
                device_registry.put_device(self.registry, new['registry'], new['reference'], self.reader)
            self.authority.replace_enrollment(ROUTE, old['enrollment'], new['enrollment'], STABLE, credential=new['credential'])
            self.epochs.append(new)
            self.switch.adapter = self._adapter(new)  # one attribute store: atomic for in-flight requests
            if body.get('revoke_old') and old['registry'] not in self.revoked:
                device_registry.revoke_device(self.registry, old['registry'])
                self.revoked.add(old['registry'])
            return dict(enrollment=new['enrollment'], secret=new['secret'], registry=new['registry'])

    def inventory_complete(self, body):
        complete = body.get('complete', True)
        if type(complete) is not bool:
            raise BadRequest('complete must be a boolean')
        with self.mu:
            self.authority.set_inventory_complete(ROUTE, complete)
            return dict(inventory='complete' if complete else 'unknown')

    def credential(self):
        current = self.current
        return dict(enrollment=current['enrollment'], secret=current['secret'], route=ROUTE, installation=STABLE,
                    registry=current['registry'], reference=current['reference'],
                    epochs=[dict(enrollment=e['enrollment'], secret=e['secret'], registry=e['registry'],
                                 current=e is current, revoked=e['registry'] in self.revoked) for e in self.epochs])

    def list_xml(self, query):
        prefix = query.get('prefix', [''])[0]
        start_after = query.get('continuation-token', [None])[0] or query.get('start-after', [''])[0]
        try:
            max_keys = int(query.get('max-keys', ['1000'])[0])
        except ValueError:
            raise BadRequest('max-keys invalid')
        if not 0 <= max_keys <= 1000:
            raise BadRequest('max-keys invalid')
        entries = [e for e in self.store.items(ROUTE) if e[0].startswith(prefix) and e[0] > start_after]
        page, truncated = entries[:max_keys], len(entries) > max_keys
        out = ['<?xml version="1.0" encoding="UTF-8"?>',
               '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>harness</Name>',
               '<Prefix>%s</Prefix><KeyCount>%d</KeyCount><MaxKeys>%d</MaxKeys>' % (escape(prefix), len(page), max_keys),
               '<IsTruncated>%s</IsTruncated>' % ('true' if truncated else 'false')]
        if truncated and page:
            out.append('<NextContinuationToken>%s</NextContinuationToken>' % escape(page[-1][0]))
        for key, size, stamp, raw in page:
            out.append('<Contents><Key>%s</Key><LastModified>%s</LastModified><ETag>&quot;%s&quot;</ETag><Size>%d</Size>'
                       '<StorageClass>STANDARD</StorageClass></Contents>' % (escape(key), stamp, hashlib.md5(raw).hexdigest(), size))
        out.append('</ListBucketResult>')
        return ''.join(out).encode()


class Raw:
    def __init__(self, status, body, content_type, headers=None):
        self.status, self.body, self.content_type, self.headers = status, body, content_type, headers or {}


def object_response(producer, query, range_header):
    key = query.get('key', [None])[0]
    if not key:
        raise BadRequest('key required')
    with producer.store.mu:
        raw = producer.store.objects.get((ROUTE, key))
    if raw is None:
        return Raw(404, json.dumps(dict(error='NotFound:' + key), separators=(',', ':')).encode(), 'application/json')
    kind = 'audio/wav' if raw[:4] == b'RIFF' and raw[8:12] == b'WAVE' else 'application/octet-stream'
    headers = {'Accept-Ranges': 'bytes'}
    if range_header:
        match = re.fullmatch(r'bytes=(\d*)-(\d*)', range_header.strip())
        if not match or not (match[1] or match[2]):
            return Raw(416, b'', kind, {'Content-Range': 'bytes */%d' % len(raw)})
        if match[1]:
            start = int(match[1])
            end = min(int(match[2]), len(raw) - 1) if match[2] else len(raw) - 1
        else:
            start, end = max(len(raw) - int(match[2]), 0), len(raw) - 1
        if start >= len(raw) or start > end:
            return Raw(416, b'', kind, {'Content-Range': 'bytes */%d' % len(raw)})
        headers['Content-Range'] = 'bytes %d-%d/%d' % (start, end, len(raw))
        return Raw(206, raw[start:end + 1], kind, headers)
    return Raw(200, raw, kind, headers)


def error_status(error):
    if isinstance(error, BadRequest):
        return 400
    if isinstance(error, UnresolvedPublication):
        return 503
    if isinstance(error, (ValueError, KeyError, sqlite3.IntegrityError)):
        return 409
    if isinstance(error, (RuntimeError, OSError, sqlite3.Error)):
        return 503
    return 500


class Control(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, format, *args):
        pass

    def _send(self, status, body, content_type, headers=None):
        try:
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length')
            for name, value in (headers or {}).items():
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    def _json(self, status, payload):
        self._send(status, json.dumps(payload, separators=(',', ':')).encode(), 'application/json')

    def _body(self):
        lengths = self.headers.get_all('Content-Length', [])
        if len(lengths) > 1 or (lengths and not lengths[0].isdigit()):
            raise BadRequest('Content-Length invalid')
        n = int(lengths[0]) if lengths else 0
        if n > MAX_CONTROL_BODY:
            self.close_connection = True
            raise BadRequest('body too large')
        raw = self.rfile.read(n) if n else b''
        if len(raw) != n:
            self.close_connection = True
            raise BadRequest('short body')
        if not raw.strip():
            return {}
        try:
            body = json.loads(raw)
        except ValueError:
            raise BadRequest('body is not JSON')
        if not isinstance(body, dict):
            raise BadRequest('body must be a JSON object')
        return body

    def _dispatch(self, method):
        producer = self.server.producer
        try:
            url = urlparse(self.path)
            query = parse_qs(url.query, keep_blank_values=True)
            body = self._body() if method == 'POST' else None
            route = (method, url.path)
            if route == ('GET', '/health'):
                result = dict(ok=True)
            elif route == ('GET', '/state'):
                result = producer.state()
            elif route == ('GET', '/credential'):
                result = producer.credential()
            elif route == ('GET', '/object'):
                result = object_response(producer, query, self.headers.get('Range'))
            elif route == ('GET', '/list'):
                result = Raw(200, producer.list_xml(query), 'application/xml')
            elif route == ('POST', '/publish'):
                result = producer.publish(body)
            elif route == ('POST', '/withdraw'):
                result = producer.withdraw(body)
            elif route == ('POST', '/revoke'):
                result = producer.revoke(body)
            elif route == ('POST', '/replace-enrollment'):
                result = producer.replace_enrollment(body)
            elif route == ('POST', '/inventory-complete'):
                result = producer.inventory_complete(body)
            else:
                return self._json(404, dict(error='NotFound:%s %s' % (method, url.path)))
            if isinstance(result, Raw):
                return self._send(result.status, result.body, result.content_type, result.headers)
            self._json(200, result)
        except Exception as error:  # a producer error is an HTTP answer, never a crash
            if error_status(error) == 500:
                traceback.print_exc(file=sys.stderr)
            self._json(error_status(error), dict(error='%s:%s' % (type(error).__name__, error)))

    def do_GET(self):
        self._dispatch('GET')

    def do_POST(self):
        self._dispatch('POST')

    def do_OPTIONS(self):
        self._send(204, b'', 'text/plain', {'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
                                            'Access-Control-Allow-Headers': 'Content-Type, Range'})


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--services', required=True, help='absolute path of services/inbox-watcher')
    args = parser.parse_args()
    services = os.path.realpath(args.services)
    if not os.path.isfile(os.path.join(services, 'withdrawal_authority.py')):
        print('not a services/inbox-watcher directory: ' + services, file=sys.stderr)
        return 2
    load(services)

    stop = threading.Event()
    for name in ('SIGTERM', 'SIGINT', 'SIGHUP'):
        signal.signal(getattr(signal, name), lambda *_: stop.set())

    def watch_stdin():
        # Raw fd read, not sys.stdin.buffer: a daemon thread parked on the BufferedReader lock
        # aborts the interpreter at shutdown when SIGTERM (not stdin EOF) ends the run.
        try:
            while os.read(0, 4096):
                pass
        except OSError:
            pass
        finally:
            stop.set()

    producer = servers = None
    try:
        producer = Producer()
        authority = withdrawal_http.server(producer.switch)
        control = ThreadingHTTPServer(('127.0.0.1', 0), Control)
        control.producer = producer
        servers = (authority, control)
        for server in servers:
            threading.Thread(target=server.serve_forever, daemon=True).start()
        threading.Thread(target=watch_stdin, daemon=True).start()
        print(json.dumps(dict(authority='http://127.0.0.1:%d' % authority.server_address[1],
                              control='http://127.0.0.1:%d' % control.server_address[1],
                              route=ROUTE, enrollment=producer.current['enrollment'])), flush=True)
        while not stop.wait(0.5):
            pass
        return 0
    except BaseException:
        traceback.print_exc(file=sys.stderr)
        return 2
    finally:
        for server in servers or ():
            server.shutdown()
            server.server_close()
        if producer:
            producer.close()


if __name__ == '__main__':
    sys.exit(main())
