"""Private synthetic coordinator and registry transport tests."""
import hashlib
import http.client
import json
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path

import device_registry
from withdrawal_adapter import Adapter, RegistryAuthorizer, credential_identity
from withdrawal_authority import Authority
from withdrawal_coordinator import Coordinator
from withdrawal_http import server


class Tests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.a = Authority.initialize(self.root / 'journal.db')
        self.a.add_route('route1')
        self.a.add_enrollment('route1', 'epoch1', 'phone1')

    def test_actual_registry_and_loopback_http(self):
        secret = 'synthetic-' + 'a' * 40
        ref = 'op://DeLoSecrets/synthetic/credential'
        path = self.root / 'devices.json'
        device_registry.put_device(path, 'phone1', ref, lambda _: secret)
        self.a = Authority.initialize(self.root / 'registry-journal.db')
        self.a.add_route('route1')
        self.a.add_enrollment('route1', 'epoch1', 'phone1', credential=credential_identity(ref))
        adapter = Adapter(self.a, path, 'route1', 'epoch1', reader=lambda _: secret,
                          authorizer=RegistryAuthorizer('phone1', ref))
        srv = server(adapter)
        thread = threading.Thread(target=srv.serve_forever)
        thread.start()
        try:
            conn = http.client.HTTPConnection('127.0.0.1', srv.server_port, timeout=2)
            conn.request('GET', '/v1/withdrawal', headers={'Authorization': 'Bearer ' + secret})
            response = conn.getresponse()
            self.assertEqual(response.status, 200)
            self.assertEqual(json.loads(response.read())['enrollment_id'], 'epoch1')
            conn.close()
            conn = http.client.HTTPConnection('127.0.0.1', srv.server_port, timeout=2)
            conn.request('GET', '/v2/withdrawal', headers={'Authorization': 'Bearer ' + secret})
            response = conn.getresponse()
            self.assertEqual(response.status, 200)
            self.assertEqual(json.loads(response.read())['version'], 'earshot-withdrawal.v2')
            conn.close()
            conn = http.client.HTTPConnection('127.0.0.1', srv.server_port, timeout=2)
            conn.request('GET', '/v2/withdrawal', headers={'Authorization': 'Bearer wrong'})
            response = conn.getresponse(); self.assertEqual(response.status, 401); response.read(); conn.close()
            device_registry.revoke_device(path, 'phone1')
            conn = http.client.HTTPConnection('127.0.0.1', srv.server_port, timeout=2)
            conn.request('GET', '/v1/withdrawal', headers={'Authorization': 'Bearer ' + secret})
            response = conn.getresponse()
            self.assertEqual(response.status, 401)
            response.read(); conn.close()
        finally:
            srv.shutdown(); thread.join(); srv.server_close()

    def test_coordinator_uses_list_and_retains_failure(self):
        class Transport:
            def canonical_namespace(self, route): return 'https://private.invalid/' + route
            def put(self, route, key, raw):
                self.raw = raw
            def get(self, route, key):
                return self.raw
            def list(self, route, key):
                return [{'key': key, 'size': len(self.raw), 'last_modified': '2026-12-17T12:34:56.123987Z'}]
        transport = Transport()
        coordinator = Coordinator(self.a, self.root, transport)
        raw = b'synthetic bytes'
        gen = coordinator.publish('route1', 'desk', 'desk/a.ogg', raw)
        active = json.loads(self.a.snapshot('route1', 'epoch1', 'phone1'))['active'][0]
        self.assertEqual(active['generation'], gen)
        self.assertEqual(active['published_at'], '2026-12-17T12:34:56.123Z')
        self.assertEqual(active['sha256'], hashlib.sha256(raw).hexdigest())
        transport.list = lambda route, key: []
        with self.assertRaises(ValueError): coordinator.publish('route1', 'desk', 'desk/b.ogg', raw)
        with sqlite3.connect(self.root / 'journal.db') as db:
            self.assertEqual(db.execute("select state from publication_intents where key='desk/b.ogg'").fetchone()[0], 'failed')
        with self.assertRaises(sqlite3.IntegrityError): Coordinator(Authority(self.root / 'journal.db'), self.root, transport).publish('route1', 'desk', 'desk/b.ogg', raw)

    def test_ownerless_upload_lands_then_throws_is_in_restart_inventory(self):
        class StoreThenFail:
            def canonical_namespace(self, route): return 'https://private.invalid/' + route
            def __init__(self):
                self.objects = {}
            def put(self, route, key, raw):
                self.objects[(route, key)] = raw
                raise RuntimeError('response lost after put')
        transport = StoreThenFail()
        with self.assertRaisesRegex(RuntimeError, 'response lost'):
            Coordinator(self.a, self.root, transport).publish('route1', 'desk', 'desk/ambiguous.ogg', b'bytes')
        self.assertEqual(transport.objects[('route1', 'desk/ambiguous.ogg')], b'bytes')
        rows = Authority(self.root / 'journal.db').publications('route1')
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]['key'], rows[0]['state'], rows[0]['memo_key'], rows[0]['owner']),
                         ('desk/ambiguous.ogg', 'failed', None, None))
        with self.assertRaisesRegex(RuntimeError, 'possible external bytes'):
            Authority(self.a.path).snapshot('route1', 'epoch1', 'phone1')
        self.assertEqual(self.a.reconcile_unresolved(rows[0]['generation']), 'failed')
        with self.assertRaisesRegex(RuntimeError, 'possible external bytes'):
            self.a.snapshot('route1', 'epoch1', 'phone1')

    def test_unannounced_callback_failure_and_recovery(self):
        class Transport:
            def canonical_namespace(self, route): return 'https://private.invalid/' + route
            def put(self, route, key, raw): self.raw = raw
            def get(self, route, key): return self.raw
            def list(self, route, key):
                return [dict(key=key, size=len(self.raw), last_modified='2026-12-17T00:00:00Z')]
        coordinator = Coordinator(self.a, self.root, Transport())
        def finalize(gen, size, stamp):
            self.a.finish_publication(gen, size, stamp)
            raise RuntimeError('watcher save failed')
        with self.assertRaisesRegex(RuntimeError, 'watcher save'):
            coordinator.publish('route1', 'desk', 'desk/failed.ogg', b'a', finalize=finalize)
        row = Authority(self.a.path).publications('route1')[0]
        self.assertEqual(row['state'], 'withdrawn')
        self.assertFalse(self.a.is_active(row['generation']))
        with self.assertRaisesRegex(RuntimeError, 'possible external bytes'):
            self.a.snapshot('route1', 'epoch1', 'phone1')
        generation = self.a.begin_publication('route1', 'desk', 'desk/crashed.ogg', hashlib.sha256(b'x').hexdigest(), 1)
        self.a.admit_transport(generation)
        self.a.finish_publication(generation, 1, '2026-12-17T00:00:00.000Z')
        self.assertEqual(Authority(self.a.path).recover_unannounced('route1'), [generation])
        self.assertEqual(Authority(self.a.path).recover_unannounced('route1'), [])
        self.assertFalse(self.a.is_active(generation))

    def test_namespace_alias_refused(self):
        class Transport:
            def canonical_namespace(self, route): return 'https://private.invalid/shared'
            def put(self, route, key, raw): self.raw = raw
            def get(self, route, key): return self.raw
            def list(self, route, key): return [dict(key=key, size=len(self.raw), last_modified='2026-12-17T00:00:00Z')]
        self.a.add_route('route2')
        transport = Transport()
        coordinator = Coordinator(self.a, self.root, transport)
        coordinator.publish('route1', 'desk', 'desk/a.ogg', b'old')
        with self.assertRaises(sqlite3.IntegrityError):
            coordinator.publish('route2', 'desk', 'desk/a.ogg', b'new')
        self.assertEqual(transport.raw, b'old')

    def test_download_mismatch_and_direct_publish_fail_closed(self):
        class Transport:
            def canonical_namespace(self, route): return 'https://private.invalid/' + route
            def put(self, route, key, raw):
                pass
            def list(self, route, key):
                return [{'key': key, 'size': 3, 'last_modified': '2026-12-17T12:34:56.123Z'}]
            def get(self, route, key):
                return b'bad'
        with self.assertRaisesRegex(ValueError, 'downloaded object'):
            Coordinator(self.a, self.root, Transport()).publish('route1', 'desk', 'desk/c.ogg', b'abc')
        with sqlite3.connect(self.a.path) as c:
            self.assertEqual(c.execute("SELECT state FROM publication_intents WHERE key='desk/c.ogg'").fetchone()[0], 'failed')
        with self.assertRaisesRegex(RuntimeError, 'direct publication'):
            self.a.publish('route1', 'desk', 'desk/unsafe', '0' * 64, 1, '2026-12-17T00:00:00.000Z')

    def test_car_route_is_not_misrepresented_to_earshot(self):
        with self.assertRaises(ValueError):
            self.a.begin_publication('route1', 'replies', 'replies/example.ogg', hashlib.sha256(b'a').hexdigest(), 1)
        self.a.add_route('car1', kind='car')
        self.a.bind_namespace('car1', 'https://private.invalid/car1')
        self.a.add_enrollment('car1', 'epoch2', 'car-device')
        gen = self.a.begin_publication('car1', 'replies', 'replies/example.ogg', hashlib.sha256(b'a').hexdigest(), 1)
        self.a.admit_transport(gen)
        self.a.finish_publication(gen, 1, '2026-12-17T00:00:00.000Z')
        self.a.mark_announced(gen)
        self.assertEqual(json.loads(self.a.snapshot('car1', 'epoch2', 'car-device'))['active'][0]['channel'], 'replies')


if __name__ == '__main__': unittest.main()
