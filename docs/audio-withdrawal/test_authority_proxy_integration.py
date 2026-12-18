"""HOLOC-119: actual producer adapter -> actual proxy final handoff.

All authority state, object storage, principal and journal are private test data.
A synthetic receipt exercises producer binding only; it is not proxy quiescence.
"""
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'services/inbox-watcher'))
sys.path.insert(0, str(ROOT / 'services/upload-proxy'))
from withdrawal_adapter import Adapter, Principal
from withdrawal_authority import Authority
from withdrawal_coordinator import Coordinator
from withdrawal_admission import Admission
import upload_proxy

ROUTE, EPOCH, DEVICE, CREDENTIAL = 'car', 'proxy', 'installation', 'credential'
KEY = 'replies/synthetic.ogg'
HEADER = 'Bearer synthetic'


class Objects:
    def __init__(self):
        self.values = {}
        self.puts = 0

    def canonical_namespace(self, route):
        return 'https://private.invalid/synthetic'

    def put(self, route, key, data):
        self.puts += 1
        self.values[route, key] = data

    def get(self, route, key):
        return self.values[route, key]

    def list(self, route, key):
        return [{'key': key, 'size': len(self.get(route, key)),
                 'last_modified': '2026-12-17T05:00:00.123987654+02:00'}]


class AuthorityProxyIntegration(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='holoc119-private-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.authority = Authority.initialize(self.root / 'authority.db')
        self.authority.add_route(ROUTE, kind='car')
        self.authority.add_enrollment(ROUTE, EPOCH, DEVICE, credential=CREDENTIAL)
        self.adapter = Adapter(self.authority, self.root / 'registry', ROUTE, EPOCH,
                               authorizer=lambda _, bearer, __: Principal(DEVICE, CREDENTIAL) if bearer == 'synthetic' else None)
        self.objects = Objects()
        self.coordinator = Coordinator(self.authority, self.root, self.objects)
        self.journal = self.root / 'proxy.db'
        Admission.initialize(self.journal, ROUTE, EPOCH)
        self.source = self.read_adapter
        self.consumer = self.new_consumer()

    def new_consumer(self):
        return Admission(ROUTE, EPOCH, lambda: self.source(), self.journal)

    def read_adapter(self):
        code, body = self.adapter.handle('GET', HEADER)
        if code != 200:
            raise RuntimeError('adapter unavailable')
        return body

    def emit(self, generation):
        event = {'fact': 'voiced', 'memo_id': 'synthetic', 'chunk_s3_key': KEY,
                 'audio_generations': {'chunk_s3_key': generation}}
        handler = object.__new__(upload_proxy.Handler)
        handler.wfile = io.BytesIO()
        with mock.patch.object(upload_proxy, 'AUDIO_ADMISSION', self.consumer):
            handler._emit_event(event, 'synthetic-id')
        return handler.wfile.getvalue().decode()

    def test_exact_authority_wire_proxy_handoff_reconnect_restart_and_same_key(self):
        old = self.coordinator.publish(ROUTE, 'replies', KEY, b'old')
        old_wire = self.read_adapter()
        parsed = json.loads(old_wire)
        self.assertEqual(parsed['active'][0]['published_at'], '2026-12-17T03:00:00.123Z')
        self.assertEqual(parsed['active'][0]['size'], 3)
        self.assertIn('chunk_s3_key', self.emit(old))
        self.source = lambda: (_ for _ in ()).throw(OSError('offline'))
        self.assertNotIn('chunk_s3_key', self.emit(old))
        self.source = self.read_adapter
        self.assertIn('chunk_s3_key', self.emit(old))
        request = self.authority.withdraw(ROUTE, 'replies', KEY, old)
        withdrawn_wire = self.read_adapter()
        self.assertNotIn('chunk_s3_key', self.emit(old))
        self.authority.set_inventory_complete(ROUTE, True)
        with self.assertRaisesRegex(ValueError, 'quorum'):
            self.coordinator.publish(ROUTE, 'replies', KEY, b'new')
        self.assertEqual(self.objects.get(ROUTE, KEY), b'old')
        # Proxy has no receipt: the following is a synthetic authority-binding
        # probe, not proof of any consumer output settlement.
        receipt = dict(version='earshot-withdrawal.v1', route_id=ROUTE,
                       enrollment_id=EPOCH, request_id=request, channel='replies',
                       key=KEY, generation=old, result='withdrawn')
        raw = json.dumps(receipt).encode()
        for _ in range(2):
            status, echo = self.adapter.handle('POST', HEADER, raw)
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(echo), receipt)
        new = self.coordinator.publish(ROUTE, 'replies', KEY, b'new')
        self.assertNotEqual(old, new)
        self.consumer = self.new_consumer()
        self.assertNotIn('chunk_s3_key', self.emit(old))
        self.assertIn('chunk_s3_key', self.emit(new))
        self.source = lambda: old_wire
        self.assertNotIn('chunk_s3_key', self.emit(new))
        self.consumer = self.new_consumer()
        self.assertNotIn('chunk_s3_key', self.emit(old))
        self.source = self.read_adapter
        self.assertIn('chunk_s3_key', self.emit(new))
        self.assertEqual(self.adapter.handle('GET', 'Bearer invalid')[0], 401)
        self.assertEqual(self.objects.puts, 2)
        probe = ROOT / 'docs/audio-withdrawal/authority-pad-probe.mjs'
        payload = dict(old=old_wire.decode(), withdrawn=withdrawn_wire.decode(),
                       newer=self.read_adapter().decode(), key=KEY,
                       oldGeneration=old, newGeneration=new)
        completed = subprocess.run(['/node/bin/node', str(probe)], input=json.dumps(payload),
                                   text=True, capture_output=True, timeout=20)
        self.assertEqual(completed.returncode, 0, completed.stdout + completed.stderr)
        self.assertIn('PASS actual Pad authority', completed.stdout)
        print(completed.stdout.strip(), flush=True)


if __name__ == '__main__':
    unittest.main()
