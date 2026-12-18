"""Synthetic-only tests of the unfinished source ledger, not an integration gate."""
import hashlib
import json
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path

from withdrawal_authority import Authority, VERSION
from withdrawal_adapter import Adapter, Principal


class LedgerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'authority.db'
        self.a = Authority.initialize(self.path)
        self.a.add_route('route1')
        self.a.bind_namespace('route1', 'https://private.invalid/bucket')
        self.a.add_enrollment('route1', 'epoch1', 'phone1')
        self.digest = hashlib.sha256(b'synthetic audio').hexdigest()

    def publish(self):
        generation = self.a.begin_publication('route1', 'desk', 'desk/synthetic.ogg', self.digest, 15)
        self.a.admit_transport(generation)
        self.a.finish_publication(generation, 15, '2026-12-17T00:00:00.123Z')
        self.a.mark_announced(generation)
        return generation

    def receipt(self, request, generation):
        return dict(version=VERSION, route_id='route1', enrollment_id='epoch1', request_id=request,
                    channel='desk', key='desk/synthetic.ogg', generation=generation, result='withdrawn')

    def test_wire_revision_boundary_fails_closed_but_withdrawal_remains_durable(self):
        generation = self.publish()
        with sqlite3.connect(self.path) as c:
            c.execute('UPDATE routes SET revision=? WHERE id=?', (9007199254740991, 'route1'))
        raw = self.a.snapshot('route1', 'epoch1', 'phone1')
        self.assertEqual(json.loads(raw)['revision'], 9007199254740991)
        request = self.a.withdraw('route1', 'desk', 'desk/synthetic.ogg', generation)
        adapter = Adapter(self.a, self.path.parent / 'registry', 'route1', 'epoch1',
                          authorizer=lambda *_: Principal('phone1', 'phone1'))
        self.assertEqual(adapter.handle('GET', 'Bearer synthetic'), (503, b''))
        reopened = Authority(self.path)
        self.assertEqual(reopened.withdraw('route1', 'desk', 'desk/synthetic.ogg', generation), request)
        self.assertEqual(reopened.publications('route1')[0]['state'], 'withdrawn')
        with sqlite3.connect(self.path) as c:
            self.assertEqual(c.execute('SELECT revision FROM routes').fetchone()[0], 9007199254740992)

    def test_restart_same_key_and_idempotent_receipt(self):
        old = self.publish()
        first = self.a.snapshot('route1', 'epoch1', 'phone1')
        self.assertEqual(first, self.a.snapshot('route1', 'epoch1', 'phone1'))
        active = json.loads(first)['active'][0]
        self.assertEqual(active['sha256'], self.digest)
        request = self.a.withdraw('route1', 'desk', 'desk/synthetic.ogg', old)
        self.a = Authority(self.path)
        with self.assertRaisesRegex(ValueError, 'quorum'):
            self.publish()
        self.a.set_inventory_complete('route1', True)
        with self.assertRaisesRegex(ValueError, 'quorum'):
            self.publish()
        receipt = self.receipt(request, old)
        self.assertEqual(receipt, self.a.receipt('phone1', receipt))
        new = self.publish()
        self.assertNotEqual(old, new)
        self.assertEqual(request, self.a.withdraw('route1', 'desk', 'desk/synthetic.ogg', old))
        self.a = Authority(self.path)
        self.assertEqual(receipt, self.a.receipt('phone1', receipt))
        snap = json.loads(self.a.snapshot('route1', 'epoch1', 'phone1'))
        self.assertEqual(snap['active'][0]['generation'], new)
        self.assertEqual(snap['withdrawals'][0]['generation'], old)
        with sqlite3.connect(self.path) as c:
            self.assertEqual(c.execute('select count(*) from receipts').fetchone()[0], 1)

    def test_invalid_scopes_and_immutable_request(self):
        generation = self.publish()
        request = self.a.withdraw('route1', 'desk', 'desk/synthetic.ogg', generation)
        receipt = self.receipt(request, generation)
        for changes in ({'generation': 'other'}, {'key': 'desk/other'}, {'result': 'ok'}, {'route_id': 'wrong'}):
            with self.assertRaises(ValueError):
                self.a.receipt('phone1', {**receipt, **changes})
        with self.assertRaises(ValueError):
            self.a.receipt('wrong-device', receipt)
        with self.assertRaises(ValueError):
            self.a.snapshot('route1', 'unknown', 'phone1')
        with self.assertRaises(ValueError):
            self.a.withdraw('route1', 'desk', 'desk/synthetic.ogg', 'unknown')

    def test_concurrent_same_key_only_one_active(self):
        barrier = threading.Barrier(2)
        successes, failures = [], []
        def run():
            barrier.wait()
            try:
                successes.append(self.publish())
            except (sqlite3.IntegrityError, ValueError) as exc:
                failures.append(exc)
        threads = [threading.Thread(target=run) for _ in range(2)]
        for t in threads: t.start()
        for t in threads: t.join(5)
        self.assertEqual((len(successes), len(failures)), (1, 1))

    def test_failed_receipt_remains_actionable_after_restart(self):
        generation = self.publish()
        request = self.a.withdraw('route1', 'desk', 'desk/synthetic.ogg', generation)
        with sqlite3.connect(self.path) as c:
            c.execute("CREATE TRIGGER fail_receipt BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT, 'injected failure'); END")
        with self.assertRaises(sqlite3.IntegrityError):
            self.a.receipt('phone1', self.receipt(request, generation))
        self.a = Authority(self.path)
        self.assertEqual(json.loads(self.a.snapshot('route1', 'epoch1', 'phone1'))['withdrawals'][0]['request_id'], request)
        with sqlite3.connect(self.path) as c:
            self.assertEqual(c.execute('select count(*) from receipts').fetchone()[0], 0)
            c.execute('DROP TRIGGER fail_receipt')
        self.assertEqual(self.a.receipt('phone1', self.receipt(request, generation))['request_id'], request)

    def test_adapter_authentication_and_exact_echo(self):
        def auth(_registry, bearer, _reader):
            return Principal('phone1', 'phone1') if bearer == 'synthetic-token' else None
        adapter = Adapter(self.a, Path(self.tmp.name) / 'synthetic-registry', 'route1', 'epoch1', authorizer=auth)
        self.assertEqual(adapter.handle('GET', 'Bearer incorrect')[0], 401)
        generation = self.publish()
        self.assertEqual(adapter.handle('GET', 'Bearer synthetic-token')[0], 200)
        request = self.a.withdraw('route1', 'desk', 'desk/synthetic.ogg', generation)
        receipt = self.receipt(request, generation)
        code, raw = adapter.handle('POST', 'Bearer synthetic-token', json.dumps(receipt).encode())
        self.assertEqual((code, json.loads(raw)), (200, receipt))
        self.assertEqual(adapter.handle('POST', 'Bearer synthetic-token', b'{"version":1,"version":2}')[0], 409)
        self.assertEqual(adapter.handle('POST', 'Bearer synthetic-token', json.dumps({**receipt, 'enrollment_id': 'other'}).encode())[0], 409)

    def test_epoch_history_and_failed_removal(self):
        old = self.publish()
        request = self.a.withdraw('route1', 'desk', 'desk/synthetic.ogg', old)
        self.a.receipt('phone1', self.receipt(request, old))
        self.a.record_removal_failure('route1', old, error='offline', retry_at=1234)
        self.a.replace_enrollment('route1', 'epoch1', 'epoch2', 'phone1', credential='phone2')
        self.a = Authority(self.path)
        self.assertEqual(self.a.inventory_status('route1'), 'unknown')
        self.assertEqual(self.a.removal_inventory('route1')[0]['attempts'], 1)
        self.assertEqual(self.a.removal_inventory('route1')[0]['retry_at'], 1234)
        with self.assertRaises(ValueError): self.a.snapshot('route1', 'epoch1', 'phone1')
        with self.assertRaises(ValueError): self.a.receipt('phone1', self.receipt(request, old))
        self.a.set_inventory_complete('route1', True)
        with self.assertRaisesRegex(ValueError, 'quorum'): self.publish()
        new_receipt = {**self.receipt(request, old), 'enrollment_id': 'epoch2'}
        with self.assertRaises(ValueError): self.a.snapshot('route1', 'epoch2', 'phone1')
        self.assertEqual(json.loads(self.a.snapshot('route1', 'epoch2', 'phone2'))['enrollment_id'], 'epoch2')
        self.a.receipt('phone2', new_receipt)
        new = self.publish()
        with self.assertRaisesRegex(ValueError, 'stale'): self.a.record_removal_failure('route1', old, error='late', retry_at=2000)
        self.assertTrue(self.a.is_active(new))
        self.assertEqual(self.a.removal_inventory('route1')[0]['error'], 'offline')

    def test_old_schema_refused(self):
        path = Path(self.tmp.name) / 'old.db'
        with sqlite3.connect(path) as c: c.execute('CREATE TABLE routes (id TEXT)')
        with self.assertRaisesRegex(RuntimeError, 'schema'): Authority(path).inventory_status('route1')

    def test_missing_database_fails_closed(self):
        with self.assertRaises(sqlite3.OperationalError):
            Authority(Path(self.tmp.name) / 'missing').snapshot('route1', 'epoch1', 'phone1')


if __name__ == '__main__':
    unittest.main()
