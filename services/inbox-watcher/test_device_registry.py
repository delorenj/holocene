import hashlib
import json
import os
import tempfile
import time
import threading
import unittest
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
import importlib.util
import urllib.request
import urllib.error

import device_registry as registry
import pad_digest

A = 'fixture-a-' + 'a' * 40
B = 'fixture-b-' + 'b' * 40
UP = 'fixture-up-' + 'u' * 40
RA = 'op://DeLoSecrets/aaaaaaaaaaaaaaaaaaaaaaaaaa/credential'
RB = 'op://DeLoSecrets/bbbbbbbbbbbbbbbbbbbbbbbbbb/credential'
RU = 'op://DeLoSecrets/uuuuuuuuuuuuuuuuuuuuuuuuuu/credential'


class SourceFixture:
    def __init__(self, root):
        self.values = {RA: A, RB: B, RU: UP}
        self.registry = root / 'devices.json'
        registry.put_device(self.registry, 'install-a', RA, self.read)
        registry.put_device(self.registry, 'install-b', RB, self.read)

    def read(self, ref):
        return self.values[ref]


class RegistryTests(unittest.TestCase):
    def test_expected_digest_and_conditional_revoke_contract(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); f = SourceFixture(root)
            before = f.registry.read_bytes()
            digest = hashlib.sha256(UP.encode('ascii')).hexdigest()
            for expected in (hashlib.sha256(B.encode('ascii')).hexdigest(), '', digest.upper()):
                with self.assertRaises(ValueError):
                    registry.put_device(f.registry, 'install-c', RU, f.read, expected_digest=expected)
                self.assertEqual(f.registry.read_bytes(), before)
            self.assertIsNone(registry.put_device(f.registry, 'install-c', RU, f.read, expected_digest=digest))
            saved = f.registry.read_bytes()
            for device, ref in [('install-a', RB), ('missing', RA), ('install-c', RU.upper())]:
                self.assertFalse(registry.revoke_matching(f.registry, device, ref))
                self.assertEqual(f.registry.read_bytes(), saved)
            with self.assertRaises(ValueError): registry.revoke_matching(f.registry, 'install-a', 'invalid')
            with self.assertRaises(FileNotFoundError): registry.revoke_matching(root / 'absent', 'install-a', RA)
            self.assertTrue(registry.revoke_matching(f.registry, 'install-a', RA))
            revoked = f.registry.read_bytes()
            self.assertTrue(registry.revoke_matching(f.registry, 'install-a', RA))
            self.assertEqual(f.registry.read_bytes(), revoked)
            self.assertIsNone(registry.authorize(f.registry, A, f.read))
            self.assertEqual(registry.authorize(f.registry, B, f.read), 'install-b')
            self.assertEqual(registry.authorize(f.registry, UP, f.read), 'install-c')
            with patch.object(registry.os, 'fsync', side_effect=OSError('fixture sync failure')):
                with self.assertRaises(OSError): registry.revoke_matching(f.registry, 'install-a', RA)
            self.assertTrue(registry.revoke_matching(f.registry, 'install-a', RA))
            f.registry.write_text('{}')
            with self.assertRaises(ValueError): registry.revoke_matching(f.registry, 'install-a', RA)

    def test_revoke_retry_confirms_durability_after_replace_sync_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            f = SourceFixture(Path(tmp)); original = registry.os.fsync; calls = [0]
            def fail_directory_once(fd):
                calls[0] += 1
                if calls[0] == 2: raise OSError('fixture directory sync failure')
                return original(fd)
            with patch.object(registry.os, 'fsync', side_effect=fail_directory_once):
                with self.assertRaises(OSError): registry.revoke_matching(f.registry, 'install-a', RA)
            self.assertEqual(registry.read_registry(f.registry)['devices']['install-a']['status'], 'revoked')
            self.assertTrue(registry.revoke_matching(f.registry, 'install-a', RA))
            self.assertEqual(registry.authorize(f.registry, B, f.read), 'install-b')

    def test_publication_and_conditional_revocation_serialize(self):
        from concurrent.futures import ThreadPoolExecutor
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'devices.json'
            entered = threading.Event(); release = threading.Event(); revoker_started = threading.Event()
            digest = hashlib.sha256(A.encode('ascii')).hexdigest()
            def reader(ref):
                entered.set()
                if not release.wait(3): raise TimeoutError('fixture')
                return A
            def revoke():
                revoker_started.set()
                return registry.revoke_matching(path, 'install-a', RA)
            with ThreadPoolExecutor(max_workers=2) as pool:
                put = pool.submit(registry.put_device, path, 'install-a', RA, reader, expected_digest=digest)
                self.assertTrue(entered.wait(3))
                revoke_future = pool.submit(revoke)
                self.assertTrue(revoker_started.wait(3))
                self.assertFalse(revoke_future.done())
                release.set()
                self.assertIsNone(put.result(timeout=3))
                self.assertTrue(revoke_future.result(timeout=3))
            self.assertEqual(registry.read_registry(path)['devices']['install-a']['status'], 'revoked')
            with ThreadPoolExecutor(max_workers=4) as pool:
                self.assertEqual([v.result(timeout=3) for v in [pool.submit(registry.revoke_matching, path, 'install-a', RA) for _ in range(4)]], [True] * 4)

    def test_mismatched_publication_cannot_revoke_neighbor(self):
        from concurrent.futures import ThreadPoolExecutor
        with tempfile.TemporaryDirectory() as tmp:
            f = SourceFixture(Path(tmp)); before = f.registry.read_bytes()
            entered = threading.Event(); release = threading.Event()
            expected = hashlib.sha256(UP.encode('ascii')).hexdigest()
            def changed_source(ref):
                entered.set()
                if not release.wait(3): raise TimeoutError('fixture')
                return B
            with ThreadPoolExecutor(max_workers=2) as pool:
                put = pool.submit(registry.put_device, f.registry, 'install-c', RU, changed_source, expected_digest=expected)
                self.assertTrue(entered.wait(3))
                revoke = pool.submit(registry.revoke_matching, f.registry, 'install-c', RB)
                release.set()
                with self.assertRaises(ValueError): put.result(timeout=3)
                self.assertFalse(revoke.result(timeout=3))
            self.assertEqual(f.registry.read_bytes(), before)
            self.assertEqual(registry.authorize(f.registry, B, f.read), 'install-b')

    def test_durable_reference_only_revocation_and_failures(self):
        with tempfile.TemporaryDirectory() as tmp:
            f = SourceFixture(Path(tmp))
            self.assertEqual(registry.authorize(f.registry, A, f.read), 'install-a')
            self.assertEqual(registry.authorize(f.registry, B, f.read), 'install-b')
            self.assertNotIn(A, f.registry.read_text())
            self.assertNotIn(B, f.registry.read_text())
            self.assertIsNone(registry.authorize(f.registry, 'unknown-' + 'x' * 40, f.read))
            f.values[RB] = A
            self.assertEqual(registry.authorize(f.registry, A, f.read), 'install-a')
            self.assertIsNone(registry.authorize(f.registry, B, f.read))
            f.values[RB] = B
            registry.revoke_device(f.registry, 'install-a')
            self.assertIsNone(registry.authorize(f.registry, A, f.read))
            self.assertEqual(registry.authorize(f.registry, B, f.read), 'install-b')
            del f.values[RA]
            self.assertEqual(registry.authorize(f.registry, B, f.read), 'install-b')
            reuse = 'op://DeLoSecrets/reused/credential'
            f.values[reuse] = A
            with self.assertRaises(ValueError):
                registry.put_device(f.registry, 'reused', reuse, f.read)
            f.registry.unlink()
            self.assertIsNone(registry.authorize(f.registry, B, f.read))

    def test_race_and_invalid_registry_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            f = SourceFixture(Path(tmp))
            def racing(ref):
                registry.revoke_device(f.registry, 'install-a')
                return f.read(ref)
            self.assertIsNone(registry.authorize(f.registry, A, racing))
            for invalid in ('{}', '{"version":1,"version":1,"devices":{}}',
                            '{"version":1,"devices":{"a":{"status":"enrolled","credential_ref":"plaintext"}}}'):
                f.registry.write_text(invalid)
                self.assertIsNone(registry.authorize(f.registry, B, f.read))

    def test_actual_router_sole_openbao_fixture_and_failure(self):
        class Bao(BaseHTTPRequestHandler):
            def do_GET(self):
                item = self.path.rsplit('/', 1)[-1]
                secret = {'a' * 26: A, 'b' * 26: B}.get(item)
                if secret is None:
                    self.send_response(404); self.end_headers(); return
                body = json.dumps({'data': {'data': {'origin': 'native', 'item': {'id': item, 'fields': [{'id': 'credential', 'label': 'credential', 'value': secret}]}}, 'metadata': {'version': 1}}}).encode()
                self.send_response(200); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
            def log_message(self, format, *args): pass
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); srv = ThreadingHTTPServer(('127.0.0.1', 0), Bao)
            threading.Thread(target=srv.serve_forever, daemon=True).start()
            token = root / 'token'; token.write_text('synthetic')
            cfg = root / 'router.json'; cfg.write_text(json.dumps({'mode': 'primary', 'bao_addr': f'http://127.0.0.1:{srv.server_port}', 'token_file': str(token)}))
            with patch.dict(os.environ, {'OP_ROUTER_CONFIG': str(cfg), 'XDG_STATE_HOME': str(root / 'state')}):
                try:
                    self.assertEqual(registry.read_reference(RA), A)
                    with self.assertRaises(Exception): registry.read_reference(RU)
                finally:
                    srv.shutdown(); srv.server_close()
                with self.assertRaises(Exception): registry.read_reference(RA)

    def test_revocation_during_source_or_render_never_releases_digest_or_audio(self):
        class Desk:
            def voice_choice(self, *args, **kwargs): return {'effective_voice': 'fixture', 'source': 'profile'}
        with tempfile.TemporaryDirectory() as tmp:
            f = SourceFixture(Path(tmp))
            now = datetime.now(timezone.utc).isoformat()
            source = dict(agentId='alpha-pm', sourceSessionId='session-1', sourceThreadId='thread-1', sourceEventIds=['event-1'], sourceAt=now, generatedAt=now, asOf=now, status='available', text='Fixture.')
            consumer = pad_digest.Consumer({}, Desk(), lambda *args: b'audio', fetch=lambda *args: source, route=lambda _: {'ok': True}, registry_path=f.registry, upstream_ref=RU, reference_reader=f.read)
            path = '/v1/pad-digest?agentId=alpha-pm'; auth = 'Bearer ' + A
            digest_id = consumer.read(path, auth)[1]['digestId']
            summary = '/v1/pad-summary?agentId=alpha-pm&sourceSessionId=session-1&digestId=' + digest_id
            def render(*args):
                registry.revoke_device(f.registry, 'install-a')
                return b'audio'
            consumer.render = render
            self.assertEqual(consumer.read(summary, auth), (401, {'error': 'unauthorized'}))
            self.assertEqual(consumer.read(path, 'Bearer ' + B)[0], 200)

    def test_delayed_real_router_digest_succeeds_within_native_deadline(self):
        bao_times = []
        router_times = []
        real_run = registry.subprocess.run
        def traced_run(args, *pos, **kw):
            if not isinstance(args, (list, tuple)) or not any(str(v).endswith('/op-router') for v in args):
                return real_run(args, *pos, **kw)
            started = time.monotonic()
            try:
                result = real_run(args, *pos, **kw)
                router_times.append((round(time.monotonic() - started, 3), 'ok', result.returncode, round(kw.get('timeout', 0), 3)))
                return result
            except Exception as exc:
                router_times.append((round(time.monotonic() - started, 3), type(exc).__name__, getattr(exc, 'returncode', None), round(kw.get('timeout', 0), 3)))
                raise
        class Bao(BaseHTTPRequestHandler):
            def do_GET(self):
                started = time.monotonic()
                time.sleep(1.05)
                bao_times.append((self.path.rsplit('/', 1)[-1], time.monotonic() - started))
                item = self.path.rsplit('/', 1)[-1]
                value = {'a' * 26: A, 'b' * 26: B, 'u' * 26: UP}.get(item)
                if not value:
                    self.send_response(404); self.end_headers(); return
                body = json.dumps({'data': {'data': {'origin': 'native', 'item': {'id': item, 'fields': [{'id': 'credential', 'label': 'credential', 'value': value}]}}, 'metadata': {'version': 1}}}).encode()
                try:
                    self.send_response(200); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError): pass
            def log_message(self, format, *args): pass
        class Jev(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.headers.get('Authorization') != 'Bearer ' + UP:
                    self.send_response(401); self.end_headers(); return
                now = datetime.now(timezone.utc).isoformat()
                body = json.dumps(dict(agentId='alpha-pm', sourceSessionId='session-1', sourceThreadId='thread-1', sourceEventIds=['event-1'], sourceAt=now, generatedAt=now, asOf=now, status='available', text='Fixture.')).encode()
                self.send_response(200); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
            def log_message(self, format, *args): pass
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); f = SourceFixture(root)
            for i in range(8):
                ref = f'op://DeLoSecrets/extra{i}/credential'; value = f'extra-{i}-' + 'q' * 40
                registry.put_device(f.registry, f'extra-{i}', ref, lambda _: value)
            bao = ThreadingHTTPServer(('127.0.0.1', 0), Bao); jev = ThreadingHTTPServer(('127.0.0.1', 0), Jev)
            for srv in (bao, jev): threading.Thread(target=srv.serve_forever, daemon=True).start()
            token = root / 'token'; token.write_text('synthetic')
            cfg = root / 'router.json'; cfg.write_text(json.dumps({'mode': 'primary', 'bao_addr': f'http://127.0.0.1:{bao.server_port}', 'token_file': str(token)}))
            with patch.dict(os.environ, {'OP_ROUTER_CONFIG': str(cfg), 'XDG_STATE_HOME': str(root / 'state')}), \
                 patch.object(registry.subprocess, 'run', side_effect=traced_run):
                consumer = pad_digest.Consumer({}, None, lambda *a: b'', jev_url=f'http://127.0.0.1:{jev.server_port}', route=lambda _: {'ok': True}, registry_path=f.registry, upstream_ref=RU)
                relay = pad_digest.server(consumer, 0); threading.Thread(target=relay.serve_forever, daemon=True).start()
                try:
                    start = time.monotonic()
                    url = f'http://127.0.0.1:{relay.server_port}/v1/pad-digest?agentId=alpha-pm'
                    with urllib.request.urlopen(urllib.request.Request(url, headers={'Authorization': 'Bearer ' + B}), timeout=5) as response:
                        self.assertEqual(response.status, 200); self.assertEqual(json.load(response)['status'], 'available')
                    self.assertLess(time.monotonic() - start, 4.2)
                finally:
                    print('synthetic Bao timing:', bao_times, 'router boundary:', router_times, flush=True)
                    for srv in (relay, bao, jev): srv.shutdown(); srv.server_close()

    def test_real_http_admission_bounds_and_upstream_refresh(self):
        from concurrent.futures import ThreadPoolExecutor
        counts = {'device': 0, 'upstream': 0, 'jev': 0, 'active': 0, 'peak': 0}
        lock = threading.Lock(); gate = threading.Event(); entered = threading.Event()
        blocking = [False]; upstream_value: list[str | None] = [UP]
        class Bao(BaseHTTPRequestHandler):
            def do_GET(self):
                item = self.path.rsplit('/', 1)[-1]
                with lock:
                    if item == 'u' * 26:
                        counts['upstream'] += 1
                    else:
                        counts['device'] += 1
                    counts['active'] += 1
                    counts['peak'] = max(counts['peak'], counts['active'])
                    if blocking[0] and counts['active'] == 2: entered.set()
                try:
                    if blocking[0]: gate.wait(1.0)
                    value = {'a' * 26: A, 'b' * 26: B, 'u' * 26: upstream_value[0]}.get(item)
                    if value is None:
                        self.send_response(404); self.end_headers(); return
                    body = json.dumps({'data': {'data': {'origin': 'native', 'item': {'id': item, 'fields': [{'id': 'credential', 'label': 'credential', 'value': value}]}}, 'metadata': {'version': 1}}}).encode()
                    self.send_response(200); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError): pass
                finally:
                    with lock: counts['active'] -= 1
            def log_message(self, format, *args): pass
        now = datetime.now(timezone.utc).isoformat()
        source = dict(agentId='alpha-pm', sourceSessionId='session-1', sourceThreadId='thread-1', sourceEventIds=['event-1'], sourceAt=now, generatedAt=now, asOf=now, status='available', text='Fixture.')
        class Jev(BaseHTTPRequestHandler):
            def do_GET(self):
                with lock: counts['jev'] += 1
                body = json.dumps(source).encode()
                self.send_response(200); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
            def log_message(self, format, *args): pass
        class Desk:
            def voice_choice(self, *args, **kwargs): return {'effective_voice': 'fixture', 'source': 'profile'}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); f = SourceFixture(root)
            registry.revoke_device(f.registry, 'install-a')
            bao = ThreadingHTTPServer(('127.0.0.1', 0), Bao); jev = ThreadingHTTPServer(('127.0.0.1', 0), Jev)
            for srv in (bao, jev): threading.Thread(target=srv.serve_forever, daemon=True).start()
            token = root / 'token'; token.write_text('synthetic')
            cfg = root / 'router.json'; cfg.write_text(json.dumps({'mode': 'primary', 'bao_addr': f'http://127.0.0.1:{bao.server_port}', 'token_file': str(token)}))
            with patch.dict(os.environ, {'OP_ROUTER_CONFIG': str(cfg), 'XDG_STATE_HOME': str(root / 'state')}):
                consumer = pad_digest.Consumer({}, Desk(), lambda *args: b'audio', jev_url=f'http://127.0.0.1:{jev.server_port}', route=lambda _: {'ok': True}, registry_path=f.registry, upstream_ref=RU)
                relay = pad_digest.server(consumer, 0); threading.Thread(target=relay.serve_forever, daemon=True).start()
                base = f'http://127.0.0.1:{relay.server_port}'
                path = '/v1/pad-digest?agentId=alpha-pm'
                def request(header=None, target=path):
                    req = urllib.request.Request(base + target, headers={'Authorization': header} if header else {})
                    try:
                        with urllib.request.urlopen(req, timeout=5) as response: return response.status, json.load(response)
                    except urllib.error.HTTPError as error:
                        with error: return error.code, json.load(error)
                try:
                    with ThreadPoolExecutor(max_workers=6) as pool:
                        self.assertEqual(list(pool.map(lambda _: request()[0], range(6))), [401] * 6)
                    self.assertEqual(request('Bearer bad')[0], 401)
                    self.assertEqual(request('Bearer ' + ('x' * 40))[0], 401)
                    self.assertEqual(request('Bearer ' + A)[0], 401)
                    self.assertEqual(request('Bearer ' + B, '/invalid')[0], 400)
                    self.assertEqual((counts['device'], counts['upstream'], counts['jev']), (0, 0, 0))
                    blocking[0] = True
                    with ThreadPoolExecutor(max_workers=2) as pool:
                        first = [pool.submit(request, 'Bearer ' + B) for _ in range(2)]
                        self.assertTrue(entered.wait(3))
                        self.assertEqual(request('Bearer ' + B)[0], 503)
                        self.assertEqual(counts['upstream'], 0)
                        gate.set()
                        self.assertEqual([future.result()[0] for future in first], [200, 200])
                    blocking[0] = False
                    self.assertLessEqual(counts['peak'], 2)
                    digest = request('Bearer ' + B)[1]
                    summary = '/v1/pad-summary?agentId=alpha-pm&sourceSessionId=session-1&digestId=' + digest['digestId']
                    for replacement in (None, 'rotated-' + 'r' * 40):
                        upstream_value[0] = UP
                        def render(*args):
                            upstream_value[0] = replacement
                            return b'audio'
                        consumer.render = render
                        before = (counts['upstream'], counts['jev'])
                        self.assertEqual(request('Bearer ' + B, summary)[0], 503)
                        self.assertEqual(counts['upstream'] - before[0], 2)
                        self.assertEqual(counts['jev'] - before[1], 1)
                    upstream_value[0] = UP; consumer.render = lambda *args: b'audio'
                    self.assertEqual(request('Bearer ' + B, summary)[0], 200)
                finally:
                    gate.set()
                    for srv in (relay, bao, jev): srv.shutdown(); srv.server_close()

    def test_many_revoked_identities_do_not_exhaust_active_capacity(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'devices.json'
            for i in range(40):
                ref = f'op://DeLoSecrets/item{i}/credential'
                secret = f'fixture-{i}-' + 's' * 40
                registry.put_device(path, f'install-{i}', ref, lambda _: secret)
                registry.revoke_device(path, f'install-{i}')
            registry.put_device(path, 'new', 'op://DeLoSecrets/new/credential', lambda _: B)
            self.assertEqual(registry.authorize(path, B, lambda _: B), 'new')
            self.assertEqual(len(registry.read_registry(path)['devices']), 41)

    def test_history_capacity_reserves_revocation_and_preserves_identity(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(registry, 'MAX_HISTORY', 2):
            path = Path(tmp) / 'devices.json'
            registry.put_device(path, 'a', RA, lambda _: A)
            registry.put_device(path, 'b', RB, lambda _: B)
            with self.assertRaises(ValueError):
                registry.put_device(path, 'c', RU, lambda _: UP)
            registry.revoke_device(path, 'a')
            registry.revoke_device(path, 'b')
            self.assertEqual([item['status'] for item in registry.read_registry(path)['devices'].values()], ['revoked', 'revoked'])
            with self.assertRaises(ValueError):
                registry.put_device(path, 'c', RU, lambda _: UP)

    def test_final_auth_rechecks_expiry_on_digest_and_summary(self):
        class Desk:
            def voice_choice(self, *args, **kwargs): return {'effective_voice': 'fixture', 'source': 'profile'}
        with tempfile.TemporaryDirectory() as tmp:
            f = SourceFixture(Path(tmp)); now = time.time(); clock = [now]; calls = [0]; jump_at = [0]
            stamp = datetime.fromtimestamp(now - 7199, timezone.utc).isoformat()
            source = dict(agentId='alpha-pm', sourceSessionId='session-1', sourceThreadId='thread-1', sourceEventIds=['event-1'], sourceAt=stamp, generatedAt=stamp, asOf=stamp, status='available', text='Fixture.')
            def read(ref):
                if ref == RA:
                    calls[0] += 1
                    if calls[0] == jump_at[0]: clock[0] += 2
                return f.read(ref)
            consumer = pad_digest.Consumer({}, Desk(), lambda *args: b'audio', fetch=lambda *args: source, clock=lambda: clock[0], route=lambda _: {'ok': True}, registry_path=f.registry, upstream_ref=RU, reference_reader=read)
            path = '/v1/pad-digest?agentId=alpha-pm'; auth = 'Bearer ' + A
            digest_id = consumer.read(path, auth)[1]['digestId']
            summary = '/v1/pad-summary?agentId=alpha-pm&sourceSessionId=session-1&digestId=' + digest_id
            calls[0] = 0; jump_at[0] = 4
            self.assertEqual(consumer.read(summary, auth), (409, {'error': 'digest_changed'}))
            clock[0] = now; calls[0] = 0; jump_at[0] = 2
            self.assertEqual(consumer.read(path, auth)[1]['status'], 'stale')

    def test_real_jev_delegation_and_revocation(self):
        source = Path.home() / '.agents/tools/jev-clairic/bin/jev_session_digest.py'
        spec = importlib.util.spec_from_file_location('jev_fixture_104', source)
        assert spec is not None and spec.loader is not None
        jev = importlib.util.module_from_spec(spec); spec.loader.exec_module(jev)
        now = datetime.now(timezone.utc)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); f = SourceFixture(root)
            roster, state = root / 'roster.yaml', root / jev.STATE_NAME
            roster.write_text('agents:\n  alpha-pm:\n    type: hermes\n    profile_name: alpha-pm\n')
            done = dict(id='source-1', type=jev.COMPLETED, time=now.isoformat(), producer='hermes-agent:alpha-pm', correlationid='session-1', data={'thread_id': 'thread-1', 'reply_text': 'Not exported.'})
            ann = dict(id='annotation-1', type=jev.ANNOTATED, time=now.isoformat(), producer='turn-enricher', correlationid='session-1', data={'thread_id': 'thread-1', 'target_event_id': 'source-1', 'action': 'Checked fixture', 'artifacts': [], 'blocker': 'none'})
            jev.project([ann], [done], state, roster, now)
            srv = jev.serve(state, roster, {'legacy': UP}, port=0)
            threading.Thread(target=srv.serve_forever, daemon=True).start()
            class Desk:
                def voice_choice(self, *a, **k): return {'effective_voice': 'fixture', 'source': 'profile'}
            try:
                consumer = pad_digest.Consumer({'legacy': UP}, Desk(), lambda *a: b'audio', jev_url=f'http://127.0.0.1:{srv.server_port}', route=lambda _: {'ok': True}, registry_path=f.registry, upstream_ref=RU, reference_reader=f.read)
                path = '/v1/pad-digest?agentId=alpha-pm'
                auth = lambda secret: 'Bearer ' + secret
                for token in (A, B): self.assertEqual(consumer.read(path, auth(token))[0], 200)
                self.assertEqual(consumer.read(path, auth(UP))[0], 401)
                body = consumer.read(path, auth(A))[1]
                summary = '/v1/pad-summary?agentId=alpha-pm&sourceSessionId=session-1&digestId=' + body['digestId']
                self.assertEqual(consumer.read(summary, auth(A))[0], 200)
                relay = pad_digest.server(consumer, 0)
                threading.Thread(target=relay.serve_forever, daemon=True).start()
                try:
                    url = f'http://127.0.0.1:{relay.server_port}' + path
                    with urllib.request.urlopen(urllib.request.Request(url, headers={'Authorization': auth(B)})) as response:
                        self.assertEqual(response.status, 200)
                        self.assertNotIn(B, response.read().decode())
                    registry.revoke_device(f.registry, 'install-a')
                    del f.values[RA]
                    with urllib.request.urlopen(urllib.request.Request(url, headers={'Authorization': auth(B)})) as response:
                        self.assertEqual(response.status, 200)
                    with self.assertRaises(urllib.error.HTTPError) as denied:
                        urllib.request.urlopen(urllib.request.Request(url, headers={'Authorization': auth(A)}))
                    self.assertEqual(denied.exception.code, 401)
                    payload = denied.exception.read().decode()
                    self.assertNotIn(A, payload); self.assertNotIn(RA, payload)
                    denied.exception.close()
                finally:
                    relay.shutdown(); relay.server_close()
                self.assertEqual(consumer.read(path, auth(A))[0], 401)
                self.assertEqual(consumer.read(summary, auth(A))[0], 401)
                self.assertEqual(consumer.read(path, auth(B))[0], 200)
                del f.values[RB]
                self.assertEqual(consumer.read(path, auth(B))[0], 401)
                f.values[RB] = B
                del f.values[RU]
                self.assertEqual(consumer.read(path, auth(B))[0], 503)
                consumer.upstream_ref = None
                self.assertEqual(consumer.read(path, auth(B))[0], 503)
            finally:
                srv.shutdown(); srv.server_close()


if __name__ == '__main__': unittest.main()
