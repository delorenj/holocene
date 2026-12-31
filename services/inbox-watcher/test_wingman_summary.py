import hashlib
import json
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path

from wingman_summary import SummaryCapture, SummaryProducer
from withdrawal_authority import Authority, UnresolvedPublication
from withdrawal_coordinator import Coordinator


class Transport:
    def __init__(self):
        self.objects = {}
        self.entered = threading.Event()
        self.resume = threading.Event()
        self.pause = False
        self.fail = False
    def canonical_namespace(self, route): return 'private:' + route
    def put(self, route, key, raw):
        self.objects[key] = raw
        if self.pause:
            self.entered.set()
            if not self.resume.wait(5): raise TimeoutError('test stalled')
        if self.fail: raise RuntimeError('ambiguous put')
    def get(self, route, key): return self.objects[key]
    def list(self, route, key):
        return [dict(key=key, size=len(self.objects[key]), last_modified='2026-12-23T00:00:00Z')]


class SummaryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.now = 100
        self.a = Authority.initialize(self.root / 'private.db')
        self.a.clock = lambda: self.now
        self.a.add_route('car', 'car')
        self.a.add_enrollment('car', 'enroll', 'device')
        self.transport = Transport()
        self.p = SummaryProducer(Coordinator(self.a, self.root, self.transport), 'car')
        self.capture = SummaryCapture('scope', 1, 'workspace', 'pane1', '123', 'start1', 'agent1', 'source1', 200)
        self.a.summary_snapshot('car', 'scope', self.capture.binding())
    def prepare(self):
        return self.p.prepare(self.capture, 'entire narration', 'entire narration', b'ogg bytes', channel='summary', key='summary/a.ogg')
    def publish(self, attempt):
        return self.p.publish(attempt, 'entire narration', b'ogg bytes', channel='summary', key='summary/a.ogg')
    def snapshot(self): return json.loads(self.a.snapshot('car', 'enroll', 'device'))
    def test_context_reads_the_current_snapshot(self):
        self.assertIsNone(self.a.summary_context('car', 'missing'))
        self.assertEqual(self.a.summary_context('car', 'scope'),
                         {'revision': 1, 'binding': self.capture.binding()})
        updated = {**self.capture.binding(), 'source_revision': 'source2'}
        self.a.summary_snapshot('car', 'scope', updated)
        self.assertEqual(self.a.summary_context('car', 'scope'),
                         {'revision': 2, 'binding': updated})
        with sqlite3.connect(self.a.path) as c:
            c.execute('PRAGMA user_version=3')
        with self.assertRaisesRegex(RuntimeError, 'explicitly migrated'):
            self.a.summary_context('car', 'scope')

    def test_each_press_gets_the_next_revision_and_scopes_do_not_interfere(self):
        kept = self.prepare(); generation = self.publish(kept)
        self.assertEqual(self.a.summary_snapshot('car', 'other', self.capture.binding()), 1)
        self.assertTrue(self.a.is_active(generation))
        # Even an identical press is a new one: it replaces the clip instead of sharing it.
        self.assertEqual(self.a.summary_snapshot('car', 'scope', self.capture.binding()), 2)
        self.assertEqual(self.p.status(kept)['state'], 'stale')
        with self.assertRaisesRegex(ValueError, 'context mismatch'): self.prepare()
        with self.assertRaisesRegex(ValueError, 'complete trusted binding'):
            self.a.summary_snapshot('car', 'scope', {**self.capture.binding(), 'process_start': ''})
        with sqlite3.connect(self.a.path) as c:
            c.execute('UPDATE summary_contexts SET revision=9007199254740991')
        with self.assertRaisesRegex(ValueError, 'exhausted'):
            self.a.summary_snapshot('car', 'scope', self.capture.binding())

    def test_publish_and_withdraw(self):
        a = self.prepare(); g = self.publish(a)
        row = self.snapshot()['active'][0]
        self.assertEqual((row['generation'], row['key'], row['size']), (g, 'summary/a.ogg', 9))
        self.assertEqual(self.p.status(a)['state'], 'active')
        receipt = self.p.withdraw(a)
        self.assertEqual(self.p.withdraw(a), receipt)
        snap = self.snapshot(); self.assertEqual(snap['active'], [])
        self.assertEqual(snap['withdrawals'][0]['generation'], g)
        self.assertEqual(self.p.cancel(a), 'withdrawn')
        with self.assertRaises(ValueError): self.publish(a)
    def test_opt_in_v2_snapshot_binds_expiry_without_changing_v1(self):
        attempt = self.prepare(); generation = self.publish(attempt)
        legacy = self.snapshot()
        self.assertEqual(legacy['version'], 'earshot-withdrawal.v1')
        self.assertNotIn('expires_at', legacy['active'][0])
        v2 = json.loads(self.a.snapshot('car', 'enroll', 'device', installation='device', version='earshot-withdrawal.v2'))
        self.assertEqual(v2['version'], 'earshot-withdrawal.v2')
        self.assertEqual((v2['installation_id'], v2['issued_at'], v2['current_until']), ('device', 100000, 105000))
        self.assertEqual(v2['active'][0]['generation'], generation)
        self.assertEqual(v2['active'][0]['expires_at'], self.capture.deadline)
        with self.assertRaises(ValueError):
            self.a.snapshot('car', 'enroll', 'device', version='earshot-withdrawal.v3')
        with self.assertRaises(ValueError):
            self.a.snapshot('car', 'enroll', 'wrong', version='earshot-withdrawal.v2')
        self.now = 200
        expired = json.loads(self.a.snapshot('car', 'enroll', 'device', installation='device', version='earshot-withdrawal.v2'))
        self.assertEqual(expired['active'], [])
        self.assertEqual(expired['withdrawals'][0]['generation'], generation)

    def test_v2_rejects_inconsistent_summary_binding(self):
        attempt = self.prepare(); self.publish(attempt)
        with sqlite3.connect(self.a.path) as c:
            c.execute("UPDATE summary_attempts SET sha=? WHERE attempt=?", ('0'*64, attempt))
        with self.assertRaisesRegex(ValueError, 'deadline binding unavailable'):
            self.a.snapshot('car', 'enroll', 'device', installation='device', version='earshot-withdrawal.v2')

    def test_mismatch_and_stale(self):
        with self.assertRaisesRegex(ValueError, 'text mismatch'):
            self.p.prepare(self.capture, 'entire narration', 'prefix', b'bytes', channel='summary', key='summary/a.ogg')
        a = self.prepare()
        for text, raw in [('other', b'ogg bytes'), ('entire narration', b'bad')]:
            with self.assertRaises(ValueError): self.p.publish(a, text, raw, channel='summary', key='summary/a.ogg')
        for field in ('pane_session', 'pane_id', 'pid', 'process_start', 'agent_session', 'source_revision'):
            d = self.capture.binding(); d[field] += 'x'
            with self.assertRaises(ValueError):
                self.a.summary_prepare('car', 'scope', 1, d, 'entire narration', 200, 'summary', 'summary/a.ogg', '0'*64, 1)
        self.a.summary_snapshot('car', 'scope', {**self.capture.binding(), 'source_revision':'source2'})
        self.assertEqual(self.p.status(a)['state'], 'stale')
        with self.assertRaises(ValueError): self.publish(a)
    def test_cancel_before_transport(self):
        a = self.prepare(); self.assertEqual(self.p.cancel(a), 'cancelled'); self.assertEqual(self.p.cancel(a), 'cancelled')
        with self.assertRaises(ValueError): self.publish(a)
        self.assertEqual(self.transport.objects, {})
    def race(self, action):
        a = self.prepare(); self.transport.pause = True; result = []
        def run():
            try: result.append(self.publish(a))
            except Exception as e: result.append(e)
        t = threading.Thread(target=run); t.start()
        self.assertTrue(self.transport.entered.wait(5))
        try: action(a)
        finally: self.transport.resume.set(); t.join(5)
        self.assertFalse(t.is_alive()); self.assertIsInstance(result[0], Exception)
        with self.assertRaises(UnresolvedPublication): self.snapshot()
        return a
    def test_cancel_during_put(self):
        a = self.race(lambda a: self.p.cancel(a))
        self.assertEqual(self.p.status(a)['state'], 'cancelled')
    def test_direct_new_press_during_put_fences(self):
        a = self.race(lambda a: self.a.summary_snapshot('car', 'scope', {**self.capture.binding(), 'source_revision':'source2'}))
        self.assertEqual(self.p.status(a)['state'], 'stale')
    def test_expire_during_put(self):
        a = self.race(lambda a: setattr(self, 'now', 200))
        self.assertEqual(self.p.status(a)['state'], 'expired')
    def test_expiry_snapshot_after_restart(self):
        a = self.prepare(); g = self.publish(a); revision = self.snapshot()['revision']
        self.now = 200
        self.a = Authority(self.root / 'private.db', clock=lambda: self.now)
        snap = self.snapshot()
        self.assertEqual(snap['active'], []); self.assertGreater(snap['revision'], revision)
        self.assertEqual(snap['withdrawals'][0]['generation'], g)
        self.assertEqual(self.a.summary_status('car', a)['state'], 'expired')
        self.assertEqual(self.snapshot(), snap)
    def test_cancel_at_reserved_boundary(self):
        a = self.prepare()
        original = self.a.admit_transport
        def cancel_then_admit(generation):
            self.p.cancel(a)
            original(generation)
        self.a.admit_transport = cancel_then_admit
        with self.assertRaises(ValueError): self.publish(a)
        self.assertEqual(self.transport.objects, {})
        self.assertEqual(self.p.status(a)['state'], 'cancelled')
        self.assertEqual(self.snapshot()['active'], [])

    def test_direct_new_press_before_finish_fences(self):
        a = self.prepare()
        original = self.transport.get
        def change_before_finish(route, key):
            raw = original(route, key)
            self.a.summary_snapshot('car', 'scope', {**self.capture.binding(), 'source_revision':'new'})
            return raw
        self.transport.get = change_before_finish
        with self.assertRaises(ValueError): self.publish(a)
        self.assertEqual(self.p.status(a)['state'], 'stale')
        with self.assertRaises(UnresolvedPublication): self.snapshot()

    def test_expired_before_reservation(self):
        a = self.prepare(); self.now = 200
        with self.assertRaises(ValueError): self.publish(a)
        self.assertEqual(self.p.status(a)['state'], 'expired')
        self.assertEqual(self.transport.objects, {})

    def test_invalid_deadline_and_missing_identity(self):
        with self.assertRaises(ValueError):
            self.p.prepare(SummaryCapture('scope',1,'workspace','pane','123','', 'session','revision',200), 'x','x',b'x',channel='summary',key='summary/x')
        with self.assertRaises(ValueError):
            self.p.prepare(SummaryCapture('scope',1,'workspace','pane','123','start', 'session','revision',100), 'x','x',b'x',channel='summary',key='summary/x')

    def test_summary_channel_cannot_use_ordinary_path(self):
        with self.assertRaisesRegex(ValueError, 'governed attempt'):
            self.p.coordinator.publish('car', 'summary', 'summary/bypass.ogg', b'x')
        self.assertEqual(self.transport.objects, {})
        with self.assertRaisesRegex(ValueError, 'dedicated summary'):
            self.p.prepare(self.capture, 'x', 'x', b'x', channel='replies', key='replies/x')

    def reserve(self, attempt):
        self.a.bind_namespace('car', self.transport.canonical_namespace('car'))
        return self.a.begin_publication('car', 'summary', 'summary/a.ogg', hashlib.sha256(b'ogg bytes').hexdigest(), 9, summary_attempt=attempt)

    def test_direct_authority_cannot_finish_summary(self):
        attempt = self.prepare(); generation = self.reserve(attempt)
        self.a.admit_transport(generation)
        with self.assertRaisesRegex(ValueError, 'coordinator verification'):
            self.a.finish_publication(generation, 9, '2026-12-23T00:00:00.000Z')
        with self.assertRaises(ValueError): self.a.mark_announced(generation)
        self.assertEqual(self.transport.objects, {})
        with self.assertRaises(UnresolvedPublication): self.snapshot()
        self.a.cancel_publication(generation)
        self.assertEqual(self.p.status(attempt)['state'], 'cancelled')
        with self.assertRaises(UnresolvedPublication): self.snapshot()

    def test_generic_cancel_and_recovery_synchronize_attempts(self):
        first = self.prepare(); g1 = self.reserve(first)
        self.a.cancel_publication(g1)
        self.assertEqual(self.p.status(first)['state'], 'aborted')
        self.assertEqual(self.p.cancel(first), 'aborted')
        second = self.prepare(); g2 = self.reserve(second)
        self.a.recover_unannounced('car')
        reopened = Authority(self.root / 'private.db', clock=lambda: self.now)
        self.assertEqual(reopened.summary_status('car', second)['state'], 'aborted')
        self.assertEqual(reopened.summary_cancel('car', second), 'aborted')
        self.assertEqual([x['state'] for x in reopened.publications('car') if x['generation'] in (g1, g2)], ['aborted', 'aborted'])
        self.assertEqual(self.snapshot()['active'], [])
        third = self.prepare(); g3 = self.reserve(third); self.a.admit_transport(g3)
        self.a.recover_unannounced('car')
        self.assertEqual(self.p.status(third)['state'], 'pending')
        self.a.cancel_publication(g3)
        self.assertEqual(self.p.cancel(third), 'cancelled')
        with self.assertRaises(UnresolvedPublication): self.snapshot()

    def test_expiry_arbitrates_cancel_withdraw_and_context(self):
        a = self.prepare(); b = self.prepare(); self.now = 200
        self.a = Authority(self.root / 'private.db', clock=lambda: self.now)
        self.assertEqual(self.a.summary_cancel('car', a), 'expired')
        self.assertEqual(self.a.summary_status('car', b)['state'], 'expired')
        self.assertEqual(self.a.summary_cancel('car', b), 'expired')
        self.now = 100
        c = self.prepare(); g = self.publish(c); self.now = 200
        req = self.a.withdraw('car', 'summary', 'summary/a.ogg', g)
        self.assertEqual(self.a.summary_status('car', c)['state'], 'expired')
        self.assertEqual(self.a.withdraw('car', 'summary', 'summary/a.ogg', g), req)
        self.now = 100
        d = self.prepare(); self.now = 200
        self.a.summary_snapshot('car', 'scope', {**self.capture.binding(), 'source_revision':'new'})
        self.assertEqual(self.a.summary_status('car', d)['state'], 'expired')

    def test_expiry_same_key_commits_before_quorum_refusal(self):
        self.a.set_inventory_complete('car', True)
        old = self.prepare(); g = self.publish(old); self.now = 200
        cap = SummaryCapture('scope', 1, 'workspace', 'pane1', '123', 'start1', 'agent1', 'source1', 300)
        fresh = self.p.prepare(cap, 'entire narration', 'entire narration', b'ogg bytes', channel='summary', key='summary/a.ogg')
        with self.assertRaisesRegex(ValueError, 'quorum unresolved'): self.publish(fresh)
        self.assertEqual(self.p.status(old)['state'], 'expired')
        snap = self.snapshot(); self.assertEqual(snap['active'], [])
        req = snap['withdrawals'][0]['request_id']
        self.a.receipt('device', dict(version='earshot-withdrawal.v1', route_id='car', enrollment_id='enroll', request_id=req, channel='summary', key='summary/a.ogg', generation=g, result='withdrawn'))
        newgen = self.publish(fresh)
        self.assertNotEqual(g, newgen)
        self.assertTrue(self.a.is_active(newgen))

    def test_explicit_schema_migration(self):
        path = self.root / 'old.db'
        Authority.initialize(path)
        with sqlite3.connect(path) as c:
            c.execute('DROP TABLE summary_attempts'); c.execute('DROP TABLE summary_contexts'); c.execute('PRAGMA user_version=3')
        old = Authority(path)
        old.add_route('old', 'car')
        with self.assertRaisesRegex(RuntimeError, 'migrated'):
            old.summary_snapshot('old', 'scope', self.capture.binding())
        migrated = Authority.migrate_v3_to_v4(path)
        migrated.summary_snapshot('old', 'scope', self.capture.binding())
        with self.assertRaises(ValueError): Authority.migrate_v3_to_v4(path)

    def test_invalidate_active_and_expired_read(self):
        a = self.prepare(); g = self.publish(a)
        self.a.summary_snapshot('car', 'scope', {**self.capture.binding(), 'agent_session':'other'})
        self.assertEqual(self.p.status(a)['state'], 'stale')
        self.assertFalse(self.a.is_active(g)); self.assertEqual(self.snapshot()['active'], [])

    def test_put_failure_stays_unresolved(self):
        a = self.prepare(); self.transport.fail = True
        with self.assertRaisesRegex(RuntimeError, 'ambiguous'): self.publish(a)
        self.assertEqual(self.p.status(a)['state'], 'failed')
        with self.assertRaises(UnresolvedPublication): self.snapshot()

if __name__ == '__main__': unittest.main()
