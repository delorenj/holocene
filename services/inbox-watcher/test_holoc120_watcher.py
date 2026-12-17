"""Private, synthetic integration checks for the still incomplete source seam."""
import contextlib
import json
import sqlite3
import threading
import time
import unittest
from typing import Any
from pathlib import Path
from unittest.mock import Mock, patch

import test_assigned_voices as fixtures
from test_inbox_watcher import iw
from withdrawal_authority import Authority
from withdrawal_coordinator import Coordinator


class ChunkIntegration(unittest.TestCase):
    w: Any
    root: Path
    setUp = fixtures.AssignedVoices.setUp
    config = fixtures.AssignedVoices.config
    fake_synth = fixtures.AssignedVoices.fake_synth
    memo = fixtures.AssignedVoices.memo

    def make(self, block=False, fail=False):
        authority = Authority.initialize(self.root / 'authority.sqlite')
        authority.add_route('car', kind='car')
        authority.add_enrollment('car', 'epoch', 'device')
        entered, release = threading.Event(), threading.Event()
        class Transport:
            def put(self, route, key, raw):
                self.raw = raw
                entered.set()
                if block and not release.wait(5):
                    raise RuntimeError('test timed out')
                if fail:
                    raise RuntimeError('injected put failure')
            def list(self, route, key):
                return [dict(key=key, size=len(self.raw), last_modified='2026-12-17T12:34:56.123456Z')]
            def get(self, route, key):
                return self.raw
        self.w.withdrawal_coordinator = Coordinator(authority, self.root, Transport())
        self.w.withdrawal_route = 'car'
        self.w._recover_authority()
        self.w.fact_fast = Mock()
        m = self.memo(reply_stamp='2026-11-22T01:00:00Z', reply_text='fixture',
                      received_ts=time.time(), status='active', stage='speak')
        owner = {}
        audio, engine = self.w._synth(m, 'hello', self.root, publication=owner)
        job = dict(i=1, n=2, text='hello', audio=audio, ckey='replies/example-c01.ogg',
                   rkey='replies/example.ogg', owner=owner, tts_s=.1, engine=engine, t_speak=time.time())
        return authority, m, job, entered, release

    def test_full_reply_public_speak_uses_authority(self):
        a, m, _, _, _ = self.make()
        with patch.object(iw, 'synthesize', side_effect=self.fake_synth), \
             patch.object(iw, 'split_for_speech', return_value=['hello']):
            self.w.step_speak(m)
        rows = a.publications('car')
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['state'], 'active')
        self.assertEqual(rows[0]['key'], m['reply_key'])
        self.assertEqual(rows[0]['owner']['lock_id'], m['reply_up']['voice_owner']['lock_id'])

    def test_public_cancel_during_blocked_full_reply(self):
        a, m, _, entered, release = self.make(block=True)
        errors = []
        def run():
            try:
                self.w.step_speak(m)
            except Exception as exc:
                errors.append(exc)
        with patch.object(iw, 'synthesize', side_effect=self.fake_synth), \
             patch.object(iw, 'split_for_speech', return_value=['hello']):
            thread = threading.Thread(target=run)
            thread.start()
            try:
                self.assertTrue(entered.wait(5))
                self.w.cancel_memo(m)
            finally:
                release.set()
                thread.join(6)
        self.assertFalse(thread.is_alive())
        self.assertEqual(a.publications('car')[0]['state'], 'cancelled')
        self.assertFalse(m.get('reply_up'))
        self.w.fact_fast.assert_not_called()

    def test_actual_chunk_records_raw_and_list(self):
        a, m, job, _, _ = self.make()
        self.w._publish_chunk(m, job)
        active = json.loads(a.snapshot('car', 'epoch', 'device'))['active']
        self.assertEqual(len(active), 1)
        self.assertEqual(active[0]['published_at'], '2026-12-17T12:34:56.123Z')
        self.assertEqual(m['voiced_keys']['1'], job['ckey'])
        self.assertIn(active[0]['generation'], m['authority_publications'])

    def test_blocked_put_does_not_hold_mu_and_cancel_never_announces(self):
        a, m, job, entered, release = self.make(block=True)
        errors = []
        def work():
            try:
                self.w._publish_chunk(m, job)
            except Exception as exc:
                errors.append(exc)
        thread = threading.Thread(target=work)
        thread.start()
        try:
            self.assertTrue(entered.wait(5))
            self.assertTrue(self.w.mu.acquire(timeout=2))
            try:
                m['status'] = iw.CANCELLED
            finally:
                self.w.mu.release()
        finally:
            release.set()
            thread.join(6)
        self.assertFalse(thread.is_alive())
        self.assertTrue(errors)
        self.assertEqual(json.loads(a.snapshot('car', 'epoch', 'device'))['active'], [])
        self.w.fact_fast.assert_not_called()
        with contextlib.closing(sqlite3.connect(a.path)) as c, c:
            self.assertEqual(c.execute('SELECT state FROM publication_intents').fetchone()[0], 'cancelled')

    def test_failed_put_is_retained_after_reopen(self):
        a, m, job, _, _ = self.make(fail=True)
        with self.assertRaisesRegex(RuntimeError, 'injected'):
            self.w._publish_chunk(m, job)
        with contextlib.closing(sqlite3.connect(Authority(a.path).path)) as c, c:
            self.assertEqual(c.execute('SELECT state FROM publication_intents').fetchone()[0], 'failed')
        with self.assertRaises(ValueError):
            self.w._publish_chunk(m, job)

    def test_public_cancel_during_blocked_put_and_restart(self):
        a, m, job, entered, release = self.make(block=True)
        errors = []
        def run():
            try:
                self.w._publish_chunk(m, job)
            except Exception as e:
                errors.append(e)
        t = threading.Thread(target=run)
        t.start()
        try:
            self.assertTrue(entered.wait(5))
            self.w.cancel_memo(m)
            rows = Authority(a.path).publications('car')
            self.assertEqual(rows[0]['state'], 'cancelled')
            self.assertEqual(rows[0]['owner']['lock_id'], job['owner']['lock_id'])
        finally:
            release.set(); t.join(6)
        self.assertFalse(t.is_alive())
        self.assertFalse(json.loads(a.snapshot('car', 'epoch', 'device'))['active'])
        self.w.fact_fast.assert_not_called()
        self.assertEqual(Authority(a.path).publications('car')[0]['state'], 'cancelled')

    def test_public_retract_blocked_put_and_stale_owner_preserves_newer(self):
        a, m, job, entered, release = self.make(block=True)
        errors = []
        def run():
            try:
                self.w._publish_chunk(m, job)
            except Exception as e:
                errors.append(e)
        t = threading.Thread(target=run); t.start()
        try:
            self.assertTrue(entered.wait(5))
            self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
            self.assertEqual(a.publications('car')[0]['state'], 'cancelled')
        finally:
            release.set(); t.join(6)
        self.assertFalse(t.is_alive())
        self.assertEqual(json.loads(a.snapshot('car', 'epoch', 'device'))['active'], [])
        self.w.fact_fast.assert_not_called()

    def test_bare_key_never_withdraws_or_clears_current_generation(self):
        a, m, job, _, _ = self.make()
        self.w._publish_chunk(m, job)
        generation = a.publications('car')[0]['generation']
        with self.w.mu:
            self.w._queue_audio_withdrawal(m, [job['ckey']])
        self.assertEqual(a.publications('car')[0]['state'], 'active')
        self.assertEqual(m['voiced_keys']['1'], job['ckey'])
        self.assertEqual(json.loads(a.snapshot('car', 'epoch', 'device'))['active'][0]['generation'], generation)
        with self.assertRaises(ValueError):
            self.w.retract_reply(m, job['rkey'], None)

    def test_active_retraction_old_owner_cannot_touch_replacement(self):
        a, m, job, _, _ = self.make()
        self.w._publish_chunk(m, job)
        first = a.publications('car')[0]['generation']
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.assertEqual(a.publications('car')[0]['state'], 'withdrawn')
        m['voice_lock'] = {**m['voice_lock'], 'lock_id': 'next-lock'}
        owner = self.w._reply_owner(m)
        job['owner'] = owner
        self.w._publish_chunk(m, job)
        rows = a.publications('car')
        self.assertEqual([r['state'] for r in rows], ['withdrawn', 'active'])
        self.w.retract_reply(m, job['rkey'], None, owner={**owner, 'lock_id': rows[0]['owner']['lock_id']})
        self.assertEqual(m['voiced_keys']['1'], job['ckey'])
        snapshot = json.loads(a.snapshot('car', 'epoch', 'device'))
        self.assertEqual(snapshot['active'][0]['generation'], rows[1]['generation'])
        self.assertEqual(snapshot['withdrawals'][0]['generation'], first)

    def test_constructor_recovers_orphan_and_failed_intent(self):
        a, m, job, _, _ = self.make(fail=True)
        with self.assertRaises(RuntimeError):
            self.w._publish_chunk(m, job)
        state = iw.State(self.root / 'restart-state')
        state.memos[m['key']] = dict(m)
        watcher = iw.Watcher(state, withdrawal_coordinator=self.w.withdrawal_coordinator, withdrawal_route='car')
        self.addCleanup(lambda: [p.shutdown(wait=True) for p in watcher.pools.values()])
        self.assertEqual(watcher.authority_recovery[0]['state'], 'failed')
        self.assertEqual(watcher.authority_recovery[0]['memo_key'], m['key'])
        self.assertTrue(watcher._audio_draining(state.memos[m['key']]))

    def test_restart_reconciles_db_withdrawal_before_state_save(self):
        a, m, job, _, _ = self.make()
        self.w._publish_chunk(m, job)
        state = iw.State(self.root / 'restart-before-save')
        state.memos[m['key']] = dict(m)
        state.memos[m['key']]['voiced_keys'] = dict(m['voiced_keys'])
        a.cancel_owner('car', m['key'], job['owner'])
        watcher = iw.Watcher(state, withdrawal_coordinator=self.w.withdrawal_coordinator, withdrawal_route='car')
        self.addCleanup(lambda: [p.shutdown(wait=True) for p in watcher.pools.values()])
        self.assertFalse(state.memos[m['key']].get('voiced_keys'))
        self.assertEqual(watcher.authority_recovery[0]['state'], 'withdrawn')
        self.assertTrue(watcher._audio_draining(state.memos[m['key']]))

    def test_restart_stale_withdrawal_does_not_clear_new_owner_cursor(self):
        a, m, job, _, _ = self.make()
        self.w._publish_chunk(m, job)
        a.cancel_owner('car', m['key'], job['owner'])
        state = iw.State(self.root / 'restart-newer')
        state.memos[m['key']] = dict(m)
        state.memos[m['key']]['voice_lock'] = {**m['voice_lock'], 'lock_id': 'newer'}
        state.memos[m['key']]['voiced_keys'] = dict(m['voiced_keys'])
        watcher = iw.Watcher(state, withdrawal_coordinator=self.w.withdrawal_coordinator, withdrawal_route='car')
        self.addCleanup(lambda: [p.shutdown(wait=True) for p in watcher.pools.values()])
        self.assertEqual(state.memos[m['key']]['voiced_keys']['1'], job['ckey'])
        self.assertEqual(watcher.authority_recovery[0]['state'], 'withdrawn')

    def test_recovery_cancels_active_for_persisted_cancelled_owner(self):
        a, m, job, _, _ = self.make()
        self.w._publish_chunk(m, job)
        state = iw.State(self.root / 'cancelled-restart')
        state.memos[m['key']] = {**m, 'status': iw.CANCELLED}
        watcher = iw.Watcher(state, withdrawal_coordinator=self.w.withdrawal_coordinator, withdrawal_route='car')
        self.addCleanup(lambda: [p.shutdown(wait=True) for p in watcher.pools.values()])
        self.assertEqual(watcher.authority_recovery[0]['state'], 'withdrawn')
        self.assertEqual(len(json.loads(a.snapshot('car', 'epoch', 'device'))['withdrawals']), 1)

    def test_cancel_after_finish_before_announcement_suppresses_cursor(self):
        a, m, job, _, _ = self.make()
        coordinator = self.w.withdrawal_coordinator
        original = coordinator.publish
        entered, release = threading.Event(), threading.Event()
        def publish(*args, **kwargs):
            result = original(*args, **kwargs)
            entered.set()
            self.assertTrue(release.wait(5))
            return result
        coordinator.publish = publish
        errors = []
        def run():
            try:
                self.w._publish_chunk(m, job)
            except Exception as exc:
                errors.append(exc)
        t = threading.Thread(target=run); t.start()
        try:
            self.assertTrue(entered.wait(5))
            self.assertEqual(a.publications('car')[0]['state'], 'active')
            with self.w.mu:
                self.w.cancel_memo(m)
            self.assertEqual(a.publications('car')[0]['state'], 'withdrawn')
        finally:
            release.set(); t.join(6)
        self.assertFalse(t.is_alive())
        self.assertFalse(errors)
        self.w.fact_fast.assert_not_called()
        self.assertFalse(m.get('voiced_keys'))
        self.assertEqual(len(json.loads(a.snapshot('car', 'epoch', 'device'))['withdrawals']), 1)

    def test_cancel_commit_failure_does_not_report_success(self):
        a, m, job, _, _ = self.make()
        self.w._publish_chunk(m, job)
        with contextlib.closing(sqlite3.connect(a.path)) as c, c:
            c.execute("CREATE TRIGGER fail_withdraw BEFORE INSERT ON withdrawals BEGIN SELECT RAISE(ABORT, 'failed'); END")
        with self.w.mu:
            with self.assertRaises(sqlite3.IntegrityError):
                self.w.cancel_memo(m)
        self.assertEqual(Authority(a.path).publications('car')[0]['state'], 'active')
        self.assertEqual(m['status'], 'active')
        with contextlib.closing(sqlite3.connect(a.path)) as c, c:
            c.execute('DROP TRIGGER fail_withdraw')
        with self.w.mu:
            self.w.cancel_memo(m)
        self.assertEqual(Authority(a.path).publications('car')[0]['state'], 'withdrawn')

    def test_public_retract_before_reservation_fences_late_begin(self):
        a, m, job, _, _ = self.make()
        real = a.begin_publication
        entered, release = threading.Event(), threading.Event()
        def begin(*args, **kwargs):
            entered.set()
            self.assertTrue(release.wait(5))
            return real(*args, **kwargs)
        a.begin_publication = begin
        errors = []
        def run():
            try:
                self.w._publish_chunk(m, job)
            except Exception as exc:
                errors.append(exc)
        t = threading.Thread(target=run); t.start()
        try:
            self.assertTrue(entered.wait(5))
            self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        finally:
            release.set(); t.join(6)
        self.assertFalse(t.is_alive())
        self.assertEqual(len(errors), 1)
        self.assertEqual(a.publications('car'), [])
        self.w.fact_fast.assert_not_called()

    def test_process_death_after_landed_put_recovers_pending(self):
        import subprocess
        state = self.root / 'crash-state'
        state.mkdir()
        db = self.root / 'crash.db'
        authority = Authority.initialize(db)
        authority.add_route('car', kind='car')
        script = '''
import os
from pathlib import Path
from withdrawal_authority import Authority
from withdrawal_coordinator import Coordinator
class T:
 def put(self, route, key, raw):
  Path(os.environ['LANDED']).write_bytes(raw)
  os._exit(37)
c=Coordinator(Authority(os.environ['DB']), Path(os.environ['LOCKS']), T())
c.publish('car','replies','replies/crash.ogg',b'landed',memo_key='memo',owner={'identity':['cmd','agent'],'stamp':'stamp','tile_agent':'agent','lock_id':'lock'})
'''
        env = {'PATH': '/usr/bin:/bin', 'PYTHONPATH': '/repo/services/inbox-watcher',
               'DB': str(db), 'LOCKS': str(self.root), 'LANDED': str(self.root / 'landed')}
        # Popen is not patched by the fixture; bwrap contains the child as well.
        proc = subprocess.Popen(['/usr/bin/python3', '-B', '-c', script], env=env)
        self.assertEqual(proc.wait(timeout=5), 37)
        self.assertEqual((self.root / 'landed').read_bytes(), b'landed')
        recovered = Authority(db).publications('car')
        self.assertEqual((recovered[0]['state'], recovered[0]['memo_key']), ('pending', 'memo'))
        watcher = iw.Watcher(iw.State(state), withdrawal_coordinator=Coordinator(Authority(db), self.root, object()), withdrawal_route='car')
        self.addCleanup(lambda: [p.shutdown(wait=True) for p in watcher.pools.values()])
        self.assertEqual(watcher.authority_recovery[0]['generation'], recovered[0]['generation'])

    def test_other_publisher_fails_closed_when_configured(self):
        self.make()
        with self.assertRaisesRegex(RuntimeError, 'uncoordinated'):
            self.w._journal_audio_upload(['replies/other.ogg'])
