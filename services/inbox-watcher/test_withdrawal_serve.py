"""Loopback tests for the per-installation withdrawal service."""
import base64
import contextlib
import fcntl
import io
import os
import shlex
import signal
import subprocess
import sys
import http.client
import json
import socket
import sqlite3
import tempfile
import threading
import time
import unittest
from pathlib import Path

import device_registry
import summary_bridge
import summary_bridge_fixture as fx
import withdrawal_setup
from withdrawal_adapter import DeviceAdapter, credential_identity
from withdrawal_authority import Authority
from withdrawal_http import server
from withdrawal_serve import configured_server


class ServeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.authority = Authority.initialize(self.root / 'authority.db')
        self.authority.add_route('car', 'car')
        self.registry = self.root / 'registry.json'
        self.refs = ['op://DeLoSecrets/fixture-one/credential', 'op://DeLoSecrets/fixture-two/credential', 'op://DeLoSecrets/fixture-three/credential']
        self.secrets = ['a' * 40, 'b' * 40, 'c' * 40]
        self.reader = lambda ref: self.secrets[self.refs.index(ref)]
        for i, ref in enumerate(self.refs):
            device_registry.put_device(self.registry, f'phone-{i}', ref, self.reader)
            if i < 2:
                self.authority.add_enrollment('car', f'phone-{i}', f'phone-{i}', credential=credential_identity(ref))
        self.http = server(DeviceAdapter(self.authority, self.registry, 'car', self.reader))
        self.thread = threading.Thread(target=self.http.serve_forever)
        self.thread.start()
        self.addCleanup(self.close_server)

    def close_server(self):
        self.http.shutdown()
        self.thread.join()
        self.http.server_close()

    def request(self, method='GET', secret=None, body=None, path='/v2/withdrawal'):
        conn = http.client.HTTPConnection('127.0.0.1', self.http.server_port, timeout=5)
        conn.request(method, path, body=body, headers={'Authorization': 'Bearer ' + (secret or self.secrets[0])})
        response = conn.getresponse()
        status, raw = response.status, response.read()
        conn.close()
        return status, json.loads(raw) if raw else None

    def test_no_or_partial_configuration(self):
        self.assertIsNone(configured_server({}))
        self.assertIsNone(configured_server({'HOLOCENE_DEVICE_REGISTRY': str(self.registry)}))
        env = dict(HOLOC_WATCHER_AUTHORITY_DB=str(self.authority.path), HOLOC_WATCHER_CAR_ROUTE='car',
                   HOLOCENE_DEVICE_REGISTRY=str(self.registry), HOLOC_WITHDRAWAL_BIND='127.0.0.1', HOLOC_WITHDRAWAL_PORT='12345')
        for key in env:
            partial = dict(env); del partial[key]
            with self.subTest(key=key), self.assertRaises(ValueError):
                configured_server(partial)
        for key in ('HOLOC_WATCHER_AUTHORITY_DB', 'HOLOC_WATCHER_CAR_ROUTE', 'HOLOC_WITHDRAWAL_BIND', 'HOLOC_WITHDRAWAL_PORT'):
            with self.subTest(empty=key), self.assertRaises(ValueError):
                configured_server({key: ''})
        for value in ('0', '-1', '65536', 'abc'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                configured_server(dict(env, HOLOC_WITHDRAWAL_PORT=value))

    def test_binding_rules(self):
        for host in ('0.0.0.0', '::', '8.8.8.8', '169.254.1.1'):
            with self.subTest(host=host), self.assertRaises(ValueError):
                server(None, host)

    def test_scopes_revocation_and_unenrolled(self):
        for i in range(2):
            status, snapshot = self.request(secret=self.secrets[i])
            self.assertEqual(status, 200)
            self.assertEqual((snapshot['version'], snapshot['enrollment_id'], snapshot['installation_id']),
                             ('earshot-withdrawal.v2', f'phone-{i}', f'phone-{i}'))
        self.assertEqual(self.request(secret=self.secrets[2])[0], 409)
        self.assertEqual(self.request(secret='z' * 40)[0], 401)
        device_registry.revoke_device(self.registry, 'phone-0')
        self.assertEqual(self.request()[0], 401)
        self.assertEqual(self.request(secret=self.secrets[1])[0], 200)

    def test_receipt_cannot_cross_installations(self):
        self.authority.bind_namespace('car', 'https://fixture.invalid/bucket')
        generation = self.authority.begin_publication('car', 'replies', 'replies/a.ogg', 'a' * 64, 1)
        self.authority.admit_transport(generation)
        self.authority.finish_publication(generation, 1, '2026-12-17T00:00:00.000Z')
        self.authority.mark_announced(generation)
        self.authority.withdraw('car', 'replies', 'replies/a.ogg', generation)
        status, snapshot = self.request()
        self.assertEqual(status, 200)
        self.assertEqual(snapshot['active'], [])
        withdrawal, = snapshot['withdrawals']
        receipt = dict(version='earshot-withdrawal.v1', route_id='car', enrollment_id='phone-0', result='withdrawn', **withdrawal)
        body = json.dumps(receipt)
        self.assertEqual(self.request('POST', self.secrets[1], body, '/v1/withdrawal')[0], 409)
        self.assertEqual(self.request('POST', self.secrets[0], body, '/v1/withdrawal'), (200, receipt))

    def test_stalled_headers_are_closed(self):
        with socket.create_connection(('127.0.0.1', self.http.server_port), timeout=6) as sock:
            sock.settimeout(6)
            sock.sendall(b'GET /v2/withdrawal HTTP/1.1\r\nAuthorization: Bearer ')
            self.assertEqual(sock.recv(1024), b'')
        self.assertEqual(self.request()[0], 200)

    def test_setup_dry_apply_repeat_and_refusals(self):
        db = self.root / 'state' / 'authority.db'
        base = ['--db', str(db), '--route', 'car', '--registry', str(self.registry)]
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            self.assertEqual(withdrawal_setup.main(base + ['enroll', 'phone-0']), 0)
        self.assertNotIn('phone-0', output.getvalue())
        self.assertNotIn(self.refs[0], output.getvalue())
        self.assertFalse(db.exists())
        self.assertEqual(withdrawal_setup.main(base + ['enroll', 'phone-0', '--apply']), 0)
        before = db.read_bytes()
        self.assertEqual(withdrawal_setup.main(base + ['enroll', 'phone-0', '--apply']), 0)
        self.assertEqual(before, db.read_bytes())
        self.assertEqual(withdrawal_setup.main(base + ['status']), 0)
        self.assertEqual(withdrawal_setup.main(base + ['enroll', 'unknown', '--apply']), 1)
        device_registry.revoke_device(self.registry, 'phone-1')
        self.assertEqual(withdrawal_setup.main(base + ['enroll', 'phone-1', '--apply']), 1)
        with sqlite3.connect(db) as conn:
            conn.execute('PRAGMA user_version=3')
        self.assertEqual(withdrawal_setup.main(base + ['enroll', 'phone-0', '--apply']), 1)
        corrupt = self.root / 'corrupt.db'; corrupt.write_bytes(b'not sqlite')
        bad = ['--db', str(corrupt), '--route', 'car', '--registry', str(self.registry)]
        self.assertEqual(withdrawal_setup.main(bad + ['enroll', 'phone-0', '--apply']), 1)
        other = self.root / 'other.db'
        Authority.initialize(other).add_route('car', kind='earshot')
        bad = ['--db', str(other), '--route', 'car', '--registry', str(self.registry)]
        self.assertEqual(withdrawal_setup.main(bad + ['enroll', 'phone-0', '--apply']), 1)
        conflict = self.root / 'conflict.db'
        a = Authority.initialize(conflict); a.add_route('car', kind='car')
        a.add_enrollment('car', 'different', 'phone-0', credential=credential_identity(self.refs[0]))
        bad = ['--db', str(conflict), '--route', 'car', '--registry', str(self.registry)]
        self.assertEqual(withdrawal_setup.main(bad + ['enroll', 'phone-0', '--apply']), 1)

        def refused_unchanged(path):
            before = path.read_bytes()
            output, errors = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
                result = withdrawal_setup.main(['--db', str(path), '--route', 'car', '--registry', str(self.registry),
                                                'enroll', 'phone-0', '--apply'])
            self.assertEqual(result, 1)
            self.assertEqual(path.read_bytes(), before)
            self.assertNotIn('phone-0', output.getvalue() + errors.getvalue())
            self.assertNotIn(self.refs[0], output.getvalue() + errors.getvalue())
        for path in (corrupt, other, conflict):
            with self.subTest(path=path.name):
                refused_unchanged(path)

    def test_incomplete_journal_is_refused_unchanged(self):
        for name, damage in {'removals': 'DROP TABLE removal_obligations', 'cancellations': 'DROP TABLE owner_cancellations',
                             'index': 'DROP INDEX active_key', 'column': 'ALTER TABLE removal_obligations DROP COLUMN error'}.items():
            with self.subTest(name=name):
                path = self.root / (name + '.db')
                Authority.initialize(path).add_route('car', kind='car')
                with contextlib.closing(sqlite3.connect(path)) as db:
                    db.execute(damage); db.commit()
                before = path.read_bytes()
                base = ['--db', str(path), '--route', 'car', '--registry', str(self.registry)]
                with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                    self.assertEqual(withdrawal_setup.main(base + ['enroll', 'phone-0', '--apply']), 1)
                    self.assertEqual(withdrawal_setup.main(base + ['status']), 1)
                self.assertEqual(path.read_bytes(), before)

    def test_held_registry_lock_refuses_and_frees_every_handler(self):
        with open(self.registry.with_name(self.registry.name + '.lock'), 'a+b') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            before, start = threading.active_count(), time.monotonic()
            answers = []
            def ask():
                conn = http.client.HTTPConnection('127.0.0.1', self.http.server_port, timeout=6)
                conn.request('GET', '/v2/withdrawal', headers={'Authorization': 'Bearer ' + self.secrets[0]})
                answers.append(conn.getresponse().status)
                conn.close()
            clients = [threading.Thread(target=ask) for _ in range(4)]
            for client in clients: client.start()
            for client in clients: client.join(6)
            self.assertEqual(answers, [503] * 4)
            self.assertLess(time.monotonic() - start, 3.5)
            while threading.active_count() > before and time.monotonic() - start < 5:
                time.sleep(0.05)
            self.assertLessEqual(threading.active_count(), before)
        self.assertEqual(self.request()[0], 200)

    def test_connection_close_all_replies_and_keepalive_client(self):
        conn = http.client.HTTPConnection('127.0.0.1', self.http.server_port, timeout=6)
        for index in range(2):
            conn.request('GET', '/v2/withdrawal', headers={'Authorization': 'Bearer ' + self.secrets[0], 'Connection': 'keep-alive'})
            response = conn.getresponse()
            self.assertEqual(response.status, 200)
            self.assertEqual(response.getheader('Connection'), 'close')
            response.read()
            self.assertTrue(response.isclosed())
            if not index:
                time.sleep(3)
        conn.close()
        for request in (b'GET /v2/withdrawal HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ' + self.secrets[0].encode() + b'\r\nConnection: keep-alive\r\n\r\n',
                        b'GET /missing HTTP/1.1\r\nHost: localhost\r\n\r\n',
                        b'PUT / HTTP/1.1\r\nHost: localhost\r\n\r\n',
                        b'GET / HTTP/1.1\r\nBad Header\r\n\r\n'):
            with self.subTest(request=request), socket.create_connection(('127.0.0.1', self.http.server_port), timeout=6) as sock:
                sock.sendall(request)
                response = b''
                while True:
                    chunk = sock.recv(65536)
                    if not chunk:
                        break
                    response += chunk
                self.assertIn(b'Connection: close\r\n', response)
                expected = rb'HTTP/1\.[01] 200' if b'Authorization:' in request else rb'HTTP/1\.[01] [45]'
                self.assertRegex(response.split(b'\r\n', 1)[0], expected)

    def test_trickled_body_deadline_does_not_block_other_client(self):
        with socket.create_connection(('127.0.0.1', self.http.server_port), timeout=6) as sock:
            sock.settimeout(6)
            sock.sendall(b'POST /v1/withdrawal HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ' +
                         self.secrets[0].encode() + b'\r\nContent-Length: 100\r\n\r\nx')
            start = time.monotonic()
            for _ in range(3):
                time.sleep(0.7)
                sock.sendall(b'x')
                self.assertEqual(self.request()[0], 200)
            self.assertEqual(sock.recv(1024), b'')
            self.assertLess(time.monotonic() - start, 5.5)

    def test_withdrawal_moves_active_to_withdrawals(self):
        self.authority.bind_namespace('car', 'https://fixture.invalid/bucket')
        generation = self.authority.begin_publication('car', 'replies', 'replies/a.ogg', 'a' * 64, 1)
        self.authority.admit_transport(generation)
        self.authority.finish_publication(generation, 1, '2026-12-17T00:00:00.000Z')
        self.authority.mark_announced(generation)
        before = self.request()[1]
        self.assertEqual(len(before['active']), 1)
        self.assertEqual(before['withdrawals'], [])
        self.authority.withdraw('car', 'replies', 'replies/a.ogg', generation)
        after = self.request()[1]
        self.assertEqual(after['active'], [])
        self.assertEqual(len(after['withdrawals']), 1)
        self.assertEqual(after['withdrawals'][0]['generation'], generation)

    def test_real_process_lifecycle(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith(('HOLOC_', 'HOLOCENE_'))}
        script = str(Path(__file__).with_name('withdrawal_serve.py'))
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', 0))
            port = probe.getsockname()[1]
        def run(extra):
            return subprocess.run([sys.executable, '-B', script], env=dict(env, **extra), capture_output=True, timeout=10)
        self.assertEqual(run({}).returncode, 0)
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', port))
        self.assertNotEqual(run({'HOLOC_WITHDRAWAL_PORT': str(port)}).returncode, 0)
        settings = dict(HOLOC_WATCHER_AUTHORITY_DB=str(self.authority.path), HOLOC_WATCHER_CAR_ROUTE='car',
                        HOLOCENE_DEVICE_REGISTRY=str(self.registry), HOLOC_WITHDRAWAL_BIND='127.0.0.1',
                        HOLOC_WITHDRAWAL_PORT=str(port))
        child = subprocess.Popen([sys.executable, '-B', script], env=dict(env, **settings), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            deadline = time.monotonic() + 5
            while True:
                try:
                    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=1)
                    conn.request('GET', '/v2/withdrawal')
                    response = conn.getresponse()
                    self.assertEqual(response.status, 400)
                    response.read(); conn.close()
                    break
                except ConnectionRefusedError:
                    if time.monotonic() >= deadline or child.poll() is not None:
                        raise
                    time.sleep(0.05)
            child.send_signal(signal.SIGTERM)
            self.assertEqual(child.wait(timeout=5), 0)
        finally:
            if child.poll() is None:
                child.kill()
            child.communicate(timeout=5)

    def test_systemd_dropin_passes_bridge_configuration(self):
        dropin = Path(__file__).resolve().parents[2] / 'deploy/systemd/holocene-api.service.d/70-summary-audio.conf'
        env = {}
        for line in dropin.read_text().splitlines():
            if line.startswith('Environment='):
                for assignment in shlex.split(line.partition('=')[2]):
                    key, value = assignment.split('=', 1)
                    env[key] = value.replace('%h', str(self.root))
        for key, path in (('HOLOC_WATCHER_AUTHORITY_DB', self.authority.path),
                          ('HOLOC_WATCHER_LOCK_DIR', self.root / 'locks'),
                          ('HOLOC_WATCHER_SCRATCH_DIR', self.root / 'scratch'),
                          ('HOLOCENE_DEVICE_REGISTRY', self.registry)):
            env[key] = str(path)
        (self.root / 'locks').mkdir(); (self.root / 'scratch').mkdir()
        producer, lifetime = summary_bridge._compose(env, fx.FakeMc(self.root), 'holocene-auto')
        self.assertEqual(producer.route, 'car')
        self.assertEqual(lifetime, 600)

    def test_bridge_generation_and_expiry(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            authority = fx.init(root)
            # The existing fixture predates the equal-ID contract; adapt its disposable journal.
            with sqlite3.connect(authority.path) as db:
                db.execute("UPDATE enrollments SET enrollment='car-phone' WHERE enrollment='epoch-1'")
            srv = server(DeviceAdapter(authority, root / 'devices.json', 'car', fx.reader))
            thread = threading.Thread(target=srv.serve_forever); thread.start()
            try:
                env, mc = fx.environment(root), fx.FakeMc(root)
                def bridge(op, **fields):
                    results = []
                    summary_bridge.handle(dict(op=op, **fields), env, mc=mc, bucket=fx.BUCKET, deliver=results.append, reader=fx.reader)
                    return results[0]
                context = bridge('capture', pane=fx.PANE, source_revision='source-1', bearer=fx.BEARER)['context']
                result = bridge('publish', pane=fx.PANE, context=context, bearer=fx.BEARER, text='Fixture.',
                                audio_b64=base64.b64encode(b'OggS fixture').decode(), attempt='a' * 32)
                self.assertTrue(result['ok'])
                def get():
                    conn = http.client.HTTPConnection('127.0.0.1', srv.server_port, timeout=5)
                    conn.request('GET', '/v2/withdrawal', headers={'Authorization': 'Bearer ' + fx.BEARER})
                    response = conn.getresponse(); payload = json.loads(response.read()); conn.close()
                    self.assertEqual(response.status, 200)
                    return payload
                active, = get()['active']
                self.assertEqual(active['generation'], result['generation']['generation_id'])
                authority.clock = lambda: time.time() + 601
                self.assertEqual(get()['active'], [])
            finally:
                srv.shutdown(); thread.join(); srv.server_close()


if __name__ == '__main__':
    unittest.main()
