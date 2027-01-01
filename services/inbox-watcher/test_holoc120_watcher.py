"""Private synthetic regressions for the source-only generation journal."""
import contextlib
import json
import os
import sqlite3
import threading
import time
import unittest
from typing import Any
from pathlib import Path
from unittest.mock import Mock, patch

import test_assigned_voices as fixtures
from test_inbox_watcher import iw
from withdrawal_authority import Authority, UnresolvedPublication, VERSION
from withdrawal_coordinator import Coordinator


class ChunkIntegration(unittest.TestCase):
    w: Any
    root: Path
    def setUp(self):
        fixtures.AssignedVoices.setUp(self)
        # Managed effects use run/Popen, not subprocess.run; keep the shared
        # baseline's fake bus untouched unless an individual test opts in.
        p = patch.object(iw, 'run', side_effect=AssertionError('bus subprocess forbidden'))
        p.start()
        self.addCleanup(p.stop)
    config = fixtures.AssignedVoices.config
    fake_synth = fixtures.AssignedVoices.fake_synth
    memo = fixtures.AssignedVoices.memo

    def make(self, block=False, fail=False):
        authority = Authority.initialize(self.root / 'authority.sqlite')
        authority.add_route('car', kind='car')
        authority.add_enrollment('car', 'epoch', 'device')
        entered, release = threading.Event(), threading.Event()
        class Transport:
            def __init__(self):
                self.objects = {}
            def canonical_namespace(self, route):
                return 'https://private.invalid/' + route
            def put(self, route, key, raw):
                self.raw = raw
                self.objects[(route, key)] = raw
                entered.set()
                if block and not release.wait(5):
                    raise RuntimeError('test timed out')
                if fail:
                    raise RuntimeError('injected put failure')
            def list(self, route, key):
                return [dict(key=key, size=len(self.objects[(route, key)]), last_modified='2026-12-17T12:34:56.123456Z')]
            def get(self, route, key):
                return self.objects[(route, key)]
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
            self.w.mu.release()
            self.w.cancel_memo(m)
        finally:
            release.set()
            thread.join(6)
        self.assertFalse(thread.is_alive())
        self.assertTrue(errors)
        with self.assertRaises(UnresolvedPublication):
            a.snapshot('car', 'epoch', 'device')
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
        with self.assertRaises(UnresolvedPublication):
            a.snapshot('car', 'epoch', 'device')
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
        self.w._start_removal = Mock()  # its pass would release the fence this test looks at
        try:
            self.assertTrue(entered.wait(5))
            self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
            self.assertEqual(a.publications('car')[0]['state'], 'cancelled')
            self.assertEqual(self.w.withdrawal_coordinator.reconcile('car'), [])  # the publisher is still working
        finally:
            release.set(); t.join(6)
        self.assertFalse(t.is_alive())
        with self.assertRaises(UnresolvedPublication):
            a.snapshot('car', 'epoch', 'device')
        self.w._remove_withdrawn_audio(budget_s=5)
        released = json.loads(a.snapshot('car', 'epoch', 'device'))
        self.assertEqual((released['active'], [row['key'] for row in released['withdrawals']]), ([], [job['ckey']]))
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
        with self.assertRaisesRegex(ValueError, 'quorum'):
            self.w._publish_chunk(m, job)
        request = a.publications('car')[0]['request']
        a.set_inventory_complete('car', True)  # synthetic nonempty private inventory ONLY
        a.receipt('device', dict(version=VERSION, route_id='car', enrollment_id='epoch',
            request_id=request, channel='replies', key=job['ckey'], generation=first, result='withdrawn'))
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
        state.memos[m['key']]['authority_cursors'] = dict.fromkeys(m['authority_cursors'], 'newer-generation')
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
        original = a.finish_publication
        entered, release = threading.Event(), threading.Event()
        def finish(*args, **kwargs):
            result = original(*args, **kwargs)
            entered.set()
            self.assertTrue(release.wait(5))
            return result
        a.finish_publication = finish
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
            self.w.cancel_memo(m)
            self.assertEqual(a.publications('car')[0]['state'], 'withdrawn')
        finally:
            release.set(); t.join(6)
        self.assertFalse(t.is_alive())
        self.assertEqual(len(errors), 1)
        self.w.fact_fast.assert_not_called()
        self.assertFalse(m.get('voiced_keys'))
        with self.assertRaises(UnresolvedPublication):
            a.snapshot('car', 'epoch', 'device')

    def test_cancel_commit_failure_does_not_report_success(self):
        a, m, job, _, _ = self.make()
        self.w._publish_chunk(m, job)
        with contextlib.closing(sqlite3.connect(a.path)) as c, c:
            c.execute("CREATE TRIGGER fail_withdraw BEFORE INSERT ON withdrawals BEGIN SELECT RAISE(ABORT, 'failed'); END")
        with self.assertRaises(sqlite3.IntegrityError):
            self.w.cancel_memo(m)
        self.assertEqual(Authority(a.path).publications('car')[0]['state'], 'active')
        self.assertEqual(m['status'], iw.CANCELLED)  # local admission fence survives a failed durable drain
        self.assertTrue(self.w.s.data['authority_cancellations'])
        with contextlib.closing(sqlite3.connect(a.path)) as c, c:
            c.execute('DROP TRIGGER fail_withdraw')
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
 def canonical_namespace(self, route): return 'https://private.invalid/' + route
 def put(self, route, key, raw):
  Path(os.environ['LANDED']).write_bytes(raw)
  os._exit(37)
c=Coordinator(Authority(os.environ['DB']), Path(os.environ['LOCKS']), T())
c.publish('car','replies','replies/crash.ogg',b'landed',memo_key='memo',owner={'identity':['cmd','agent'],'stamp':'stamp','tile_agent':'agent','lock_id':'lock'})
'''
        env = {'PATH': '/usr/bin:/bin', 'PYTHONPATH': '/repo/services/inbox-watcher',
               'DB': str(db), 'LOCKS': str(self.root), 'LANDED': str(self.root / 'landed')}
        # Popen is not patched by the fixture; bwrap contains the child as well.
        proc = subprocess.Popen(['/usr/bin/python3', '-B', '-c', script], env=env, cwd=os.path.dirname(os.path.abspath(__file__)))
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

    def test_restart_retires_active_generation_without_cursor(self):
        a, m, job, _, _ = self.make()
        self.w._publish_chunk(m, job)
        generation = a.publications('car')[0]['generation']
        state = iw.State(self.root / 'missing-cursor')
        state.memos[m['key']] = {**m, 'voiced_keys': {}}
        watcher = iw.Watcher(state, withdrawal_coordinator=self.w.withdrawal_coordinator, withdrawal_route='car')
        self.addCleanup(lambda: [p.shutdown(wait=True) for p in watcher.pools.values()])
        row = a.publications('car')[0]
        self.assertEqual((row['generation'], row['state']), (generation, 'withdrawn'))
        snapshot = json.loads(a.snapshot('car', 'epoch', 'device'))
        self.assertFalse(snapshot['active'])
        self.assertEqual(snapshot['withdrawals'][0]['generation'], generation)

    def test_active_commit_save_failure_retires_exact_generation(self):
        a, m, job, _, _ = self.make()
        save = self.w.s.save
        def save_or_fail():
            if any(x.get('state') == 'active' for x in m.get('authority_publications', {}).values()):
                raise OSError('injected save failure')
            return save()
        with patch.object(self.w.s, 'save', side_effect=save_or_fail):
            with self.assertRaisesRegex(OSError, 'injected save failure'):
                self.w._publish_chunk(m, job)
        row = a.publications('car')[0]
        self.assertEqual(row['state'], 'withdrawn')
        with self.assertRaises(UnresolvedPublication):
            a.snapshot('car', 'epoch', 'device')

    def enable_phone(self, authority):
        authority.add_route('phone')
        authority.add_enrollment('phone', 'phone-epoch', 'phone-device')
        self.w.withdrawal_routes = {iw.mc_.BUCKET: 'car', iw.EARSHOT_BUCKET: 'phone'}

    def speak(self, memo):
        with patch.object(iw, 'split_for_speech', return_value=['hello']):
            self.w.step_speak(memo)

    def test_real_mirror_text_audio_routes_raw_bytes_and_cancel_all_owners(self):
        a, m, _, _, _ = self.make()
        self.enable_phone(a)
        self.speak(m)
        with patch.object(iw, 'EARSHOT_CHANNEL', 'desk'), patch.object(iw, 'on_call', return_value=False), \
             patch.object(iw, 'phone_copy_decision', return_value=(None, 'no_car')), \
             patch.object(iw, 'earshot_exists', side_effect=AssertionError('bare-key adoption forbidden')):
            self.w.step_mirror(m)
        rows = a.publications('phone')
        self.assertEqual([r['state'] for r in rows], ['active', 'active'])
        self.assertEqual([Path(r['key']).suffix for r in rows], ['.txt', '.ogg'])
        self.assertEqual({r['channel'] for r in rows}, {'desk'})
        snapshot = json.loads(a.snapshot('phone', 'phone-epoch', 'phone-device'))
        import hashlib
        for entry in snapshot['active']:
            raw = self.w.withdrawal_coordinator.transport.objects[('phone', entry['key'])]
            self.assertEqual((entry['sha256'], entry['size']), (hashlib.sha256(raw).hexdigest(), len(raw)))
            self.assertEqual(entry['published_at'], '2026-12-17T12:34:56.123Z')
        self.w.cancel_memo(m)
        self.assertTrue(all(row['state'] == 'withdrawn' for route in ('car', 'phone') for row in a.publications(route)))
        self.assertFalse(m.get('earshot_key'))
        self.assertFalse(m.get('earshot_text_key'))
        self.assertEqual(len(self.w.withdrawal_coordinator.transport.objects), 3)  # no physical deletion

    def test_actual_phone_retry_keeps_captured_owner_and_uses_both_journals(self):
        a, m, _, _, _ = self.make()
        self.enable_phone(a)
        self.speak(m)
        with self.w.mu:
            self.w.start_phone_retry(m, m['reply_key'], 1)
        r = m['phone_retry']
        with patch.object(iw, 'EARSHOT_CHANNEL', 'desk'), patch.object(iw, 'on_call', return_value=False), \
             patch.object(iw, 'claim_call', return_value={'ok': True}), \
             patch.object(iw, 'earshot_exists', side_effect=AssertionError('bare-key adoption forbidden')):
            self.w.phone_retry_step(m)
        self.assertEqual(r['state'], 'done')
        self.assertEqual(len(a.publications('phone')), 2)
        self.assertEqual({tuple(row['owner']['identity']) for row in a.publications('phone')}, {('cmd', 'tile-a')})
        self.assertEqual(r['voice_owner']['lock_id'], a.publications('phone')[0]['owner']['lock_id'])
        self.assertTrue(self.w.s.data['audio_upload_intents'])

    def test_real_narration_and_predispatch_hold_have_complete_cue_owners(self):
        for kind in ('narration', 'hold'):
            with self.subTest(kind=kind):
                # Separate fixture ledger/key for each real publisher.
                if kind == 'narration':
                    a, m, _, _, _ = self.make()
                else:
                    m = self.memo(command_id=None, stage='converse', status='active')
                with patch.object(iw, 'on_call', return_value=False), \
                     patch.object(iw.mc_, 'probe_audio', return_value={'duration': .2}):
                    if kind == 'narration':
                        m.update(stage='await_agent', dispatched_ts=time.time() - 5)
                        self.w._narrate(dict(key=m['key'], mid=m['memo_id'], cid=m['command_id'], agent=m['agent'],
                            n=1, seq=1, spoken='Working on it', line='Working on it'))
                    else:
                        self.w._hold_run(m, 2, 'One moment', 'hold', lambda mm: None, time.time(), None)
                row = a.publications('car')[-1]
                self.assertEqual((row['state'], row['channel']), ('active', 'progress'))
                self.assertTrue(all(row['owner'][field] for field in ('identity', 'stamp', 'tile_agent', 'lock_id')))
                self.assertEqual(row['key'], m['narr_key'])
                self.w.cancel_memo(m)
                self.assertEqual(a.publications('car')[-1]['state'], 'withdrawn')
                self.assertFalse(m.get('narr_key'))

    def test_missing_physical_phone_route_refuses_before_either_sibling_upload(self):
        a, m, _, _, _ = self.make()
        self.speak(m)
        with patch.object(iw, 'EARSHOT_CHANNEL', 'desk'), patch.object(iw, 'on_call', return_value=False), \
             patch.object(iw, 'phone_copy_decision', return_value=(None, 'no_car')):
            with self.assertRaisesRegex(ValueError, 'physical bucket route'):
                self.w.step_mirror(m)
        self.assertEqual(len(self.w.withdrawal_coordinator.transport.objects), 1)
        self.assertEqual(len(a.publications('car')), 1)

    def test_real_cancel_retract_and_tick_sqlite_wait_never_own_mu(self):
        for entry in ('cancel', 'retract', 'tick'):
            with self.subTest(entry=entry):
                # Each subcase gets a fresh key/owner in the same ledger.
                if entry == 'cancel':
                    a, m, job, _, _ = self.make()
                else:
                    m = self.memo(command_id='cmd-' + entry, reply_stamp='2026-11-22T01:00:00Z', status='active', stage='speak')
                    owner = {}
                    audio, engine = self.w._synth(m, 'test', self.root, publication=owner)
                    job = dict(i=1, n=2, text='test', audio=audio, ckey='replies/' + entry + '-c01.ogg',
                        rkey='replies/' + entry + '.ogg', owner=owner, tts_s=.1, engine=engine, t_speak=time.time())
                self.w._publish_chunk(m, job)
                entered = threading.Event()
                original = a.cancel_owner
                def blocked(*args, **kwargs):
                    entered.set()
                    return original(*args, **kwargs)
                errors = []
                def run():
                    try:
                        if entry == 'retract':
                            self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
                        elif entry == 'cancel':
                            self.w.cancel_memo(m)
                        else:
                            self.w.tick(discover=False)
                    except BaseException as exc:
                        errors.append(exc)
                controls = self.root / 'control'
                controls.mkdir(exist_ok=True)
                if entry == 'tick':
                    state = iw.State(self.root / 'tick-state')
                    state.memos[m['key']] = m
                    watcher = iw.Watcher(state, status_writer=self.w.status_writer,
                        withdrawal_coordinator=self.w.withdrawal_coordinator, withdrawal_route='car')
                    self.addCleanup(lambda: [p.shutdown(wait=True) for p in watcher.pools.values()])
                    watcher.desk = self.w.desk
                    watcher.fact = Mock()
                    watcher.fact_fast = Mock()
                    watcher.flush_outbox = Mock()
                    self.w = watcher
                    (controls / ('cancel-' + m['memo_id'])).touch()
                with contextlib.closing(sqlite3.connect(a.path)) as db, \
                     patch.object(a, 'cancel_owner', side_effect=blocked), patch.object(iw, 'STATE_DIR', self.root):
                    db.execute('BEGIN IMMEDIATE')
                    thread = threading.Thread(target=run); thread.start()
                    try:
                        self.assertTrue(entered.wait(3))
                        self.assertTrue(thread.is_alive())
                        self.assertTrue(self.w.mu.acquire(timeout=.5), 'authority wait held Watcher.mu')
                        self.w.mu.release()
                    finally:
                        db.rollback(); thread.join(5)
                self.assertFalse(thread.is_alive())
                self.assertEqual(errors, [])
                self.assertEqual(a.publications('car')[-1]['state'], 'withdrawn')

    def test_blocked_list_get_finish_and_mark_never_hold_mu(self):
        a, m, job, _, _ = self.make()
        for phase in ('list', 'get', 'finish_publication', 'mark_announced'):
            with self.subTest(phase=phase):
                job['ckey'] = 'replies/' + phase + '.ogg'
                target = self.w.withdrawal_coordinator.transport if phase in ('list', 'get') else a
                real = getattr(target, phase)
                entered, release = threading.Event(), threading.Event()
                def pause(*args, **kwargs):
                    entered.set()
                    if not release.wait(4):
                        raise RuntimeError('test timeout')
                    return real(*args, **kwargs)
                errors = []
                def run():
                    try: self.w._publish_chunk(m, job)
                    except BaseException as exc: errors.append(exc)
                with patch.object(target, phase, side_effect=pause):
                    thread = threading.Thread(target=run); thread.start()
                    try:
                        self.assertTrue(entered.wait(3))
                        self.assertTrue(self.w.mu.acquire(timeout=.5), phase)
                        self.w.mu.release()
                    finally:
                        release.set(); thread.join(5)
                self.assertFalse(thread.is_alive())
                self.assertEqual(errors, [])
                self.assertEqual(a.publications('car')[-1]['state'], 'active')

    def test_mark_failure_and_post_coordinator_save_failure_retire_exact_generations(self):
        a, m, job, _, _ = self.make()
        with patch.object(a, 'mark_announced', side_effect=OSError('mark fsync')):
            with self.assertRaisesRegex(OSError, 'mark fsync'):
                self.w._publish_chunk(m, job)
        self.assertEqual(a.publications('car')[0]['state'], 'withdrawn')
        self.assertFalse(m.get('voiced_keys'))
        job['ckey'] = 'replies/after-return.ogg'
        publish = self.w._coordinated_reply_upload
        def after(*args, **kwargs):
            publish(*args, **kwargs)
            raise OSError('final cursor save after return')
        with patch.object(self.w, '_coordinated_reply_upload', side_effect=after):
            with self.assertRaisesRegex(OSError, 'after return'):
                self.w._publish_chunk(m, job)
        self.assertTrue(all(r['state'] == 'withdrawn' for r in a.publications('car')))
        self.assertFalse(m.get('voiced_keys'))
        self.assertEqual(len(a.removal_inventory('car')), 2)

    def test_real_chunk_process_exit_at_each_announcement_boundary(self):
        import os
        import subprocess
        script = r'''
import os, time
from pathlib import Path
from unittest.mock import Mock
from test_holoc120_watcher import ChunkIntegration
from test_inbox_watcher import iw
from withdrawal_authority import Authority
from withdrawal_coordinator import Coordinator
case = ChunkIntegration('runTest')
case.setUp()
w = case.w
state = iw.State(Path(os.environ['STATE']))
w.s = state
m = case.memo(reply_stamp='2026-11-22T01:00:00Z', reply_text='fixture', status='active', stage='speak')
w.fact_fast = Mock()
a = Authority(os.environ['DB'])
phase = os.environ['PHASE']
class T:
 def canonical_namespace(self, route): return 'https://private.invalid/' + route
 def put(self, route, key, raw):
  self.raw = raw
  Path(os.environ['LANDED']).write_bytes(raw)
  if phase == 'put': os._exit(37)
 def list(self, route, key): return [dict(key=key, size=len(self.raw), last_modified='2026-12-17T00:00:00.123Z')]
 def get(self, route, key): return self.raw
w.withdrawal_coordinator = Coordinator(a, Path(os.environ['LOCKS']), T())
w.withdrawal_route = 'car'
real_finish = a.finish_publication
real_mark = a.mark_announced
def finish(*args):
 real_finish(*args)
 if phase == 'finish': os._exit(37)
def mark(*args):
 if phase == 'cursor': os._exit(37)
 real_mark(*args)
 if phase == 'mark': os._exit(37)
a.finish_publication = finish
a.mark_announced = mark
real_publish = w.withdrawal_coordinator.publish
def publish(*args, **kw):
 result = real_publish(*args, **kw)
 if phase == 'return': os._exit(37)
 return result
w.withdrawal_coordinator.publish = publish
owner = {}
audio, engine = w._synth(m, 'hello', case.root, publication=owner)
w._publish_chunk(m, dict(i=1,n=2,text='hello',audio=audio,ckey='replies/crash-c01.ogg',rkey='replies/crash.ogg',
 owner=owner,tts_s=.1,engine=engine,t_speak=time.time()))
os._exit(99)
'''
        for phase in ('put', 'finish', 'cursor', 'mark', 'return'):
            with self.subTest(phase=phase):
                root = self.root / phase
                root.mkdir()
                state_dir = root / 'state'
                a = Authority.initialize(root / 'journal.db')
                a.add_route('car', kind='car')
                a.add_enrollment('car', 'epoch', 'device')
                env = dict(PATH='/usr/bin:/bin', PYTHONPATH='/repo/services/inbox-watcher',
                    DB=str(a.path), LOCKS=str(root), STATE=str(state_dir), LANDED=str(root / 'landed'),
                    PHASE=phase, HOME=str(root), TMPDIR=os.environ['TMPDIR'], HOLOC_TEST_NO_NETWORK='1')
                proc = subprocess.Popen(['/usr/bin/python3', '-B', '-c', script], env=env, cwd=os.path.dirname(os.path.abspath(__file__)),
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                out, err = proc.communicate(timeout=8)
                self.assertEqual(proc.returncode, 37, (out, err))
                self.assertTrue((root / 'landed').is_file())
                state = iw.State(state_dir)
                watcher = iw.Watcher(state, withdrawal_coordinator=Coordinator(a, root, object()), withdrawal_route='car')
                self.addCleanup(lambda w=watcher: [p.shutdown(wait=True) for p in w.pools.values()])
                row = Authority(a.path).publications('car')[0]
                expected = {'put': 'pending', 'finish': 'withdrawn', 'cursor': 'withdrawn',
                            'mark': 'active', 'return': 'active'}[phase]
                self.assertEqual(row['state'], expected)
                if expected == 'active':
                    self.assertTrue(row['announced'])
                    self.assertEqual(json.loads(a.snapshot('car', 'epoch', 'device'))['active'][0]['generation'], row['generation'])
                else:
                    with self.assertRaises(UnresolvedPublication):
                        a.snapshot('car', 'epoch', 'device')

    def test_restart_uses_exact_cursor_for_phone_and_cue_not_only_car(self):
        a, m, _, _, _ = self.make()
        self.enable_phone(a)
        self.speak(m)
        with patch.object(iw, 'EARSHOT_CHANNEL', 'desk'), patch.object(iw, 'on_call', return_value=False), \
             patch.object(iw, 'phone_copy_decision', return_value=(None, 'no_car')):
            self.w.step_mirror(m)
            # Keep an active cue too, against its own captured lock.
            m.update(stage='await_agent', status='active')
            self.w._narrate(dict(key=m['key'], mid=m['memo_id'], cid=m['command_id'], agent=m['agent'],
                n=1, seq=1, spoken='working', line='working'))
        state = iw.State(self.root / 'all-publisher-restart')
        state.memos[m['key']] = json.loads(json.dumps(m))
        # Lose one phone cursor and the progress cursor. Only these exact
        # generations must retire; the car and sibling phone text stay active.
        state.memos[m['key']].pop('earshot_key')
        state.memos[m['key']].pop('narr_key')
        for record in state.memos[m['key']]['authority_publications'].values():
            if record['cursor']['kind'] == 'narr_key':
                record.pop('announcement')  # lose the durable whole-frame cursor, not just its local cache
        watcher = iw.Watcher(state, withdrawal_coordinator=self.w.withdrawal_coordinator,
            withdrawal_route='car', withdrawal_routes=self.w.withdrawal_routes)
        self.addCleanup(lambda: [p.shutdown(wait=True) for p in watcher.pools.values()])
        self.assertEqual([(Path(r['key']).suffix, r['state']) for r in a.publications('phone')],
                         [('.txt', 'active'), ('.ogg', 'withdrawn')])
        self.assertEqual([r['state'] for r in a.publications('car')], ['active', 'withdrawn'])

    def test_failed_cancel_task_is_saved_and_retried_after_restart(self):
        a, m, job, _, _ = self.make()
        self.w._publish_chunk(m, job)
        state = iw.State(self.root / 'durable-failed-cancel')
        state.data.update(self.w.s.data)
        state.memos[m['key']] = m
        self.w.s = state
        state.save()
        with patch.object(a, 'cancel_owner', side_effect=OSError('journal unavailable')):
            with self.assertRaisesRegex(OSError, 'journal unavailable'):
                self.w.cancel_memo(m)
        disk = iw.State(state.dir)
        self.assertEqual(disk.memos[m['key']]['status'], iw.CANCELLED)
        self.assertTrue(disk.data['authority_cancellations'])
        watcher = iw.Watcher(disk, withdrawal_coordinator=self.w.withdrawal_coordinator, withdrawal_route='car')
        self.addCleanup(lambda: [p.shutdown(wait=True) for p in watcher.pools.values()])
        self.assertEqual(a.publications('car')[0]['state'], 'withdrawn')
        self.assertFalse(iw.State(state.dir).data['authority_cancellations'])
        self.assertFalse(disk.memos[m['key']].get('voiced_keys'))

    def test_phone_store_then_throw_retains_ambiguity_not_bare_key_success(self):
        a, m, _, _, _ = self.make()
        self.enable_phone(a)
        self.speak(m)
        transport = self.w.withdrawal_coordinator.transport
        put = transport.put
        def store_then_throw(route, key, raw):
            put(route, key, raw)
            if route == 'phone' and key.endswith('.ogg'):
                raise RuntimeError('audio put response lost')
        with patch.object(transport, 'put', side_effect=store_then_throw), \
             patch.object(iw, 'EARSHOT_CHANNEL', 'desk'), patch.object(iw, 'on_call', return_value=False), \
             patch.object(iw, 'phone_copy_decision', return_value=(None, 'no_car')), \
             patch.object(iw, 'earshot_exists', side_effect=AssertionError('bare-key adoption forbidden')):
            with self.assertRaisesRegex(RuntimeError, 'response lost'):
                self.w.step_mirror(m)
        self.assertEqual([r['state'] for r in a.publications('phone')], ['withdrawn', 'failed'])
        self.assertEqual(len(transport.objects), 3)
        self.assertFalse(m.get('earshot_key'))
        with self.assertRaises(UnresolvedPublication):
            Authority(a.path).snapshot('phone', 'phone-epoch', 'phone-device')
        self.assertEqual(Authority(a.path).inventory_status('phone'), 'unknown')

    def test_real_mirror_decision_cannot_relabel_old_audio_with_new_owner(self):
        a, m, _, _, _ = self.make()
        self.enable_phone(a)
        self.speak(m)
        entered, release = threading.Event(), threading.Event()
        def decide(*args, **kwargs):
            entered.set()
            if not release.wait(4):
                raise RuntimeError('test timeout')
            return None, 'no_car'
        errors = []
        def run():
            try: self.w.step_mirror(m)
            except BaseException as error: errors.append(error)
        with patch.object(iw, 'EARSHOT_CHANNEL', 'desk'), patch.object(iw, 'on_call', return_value=False), \
             patch.object(iw, 'phone_copy_decision', side_effect=decide):
            thread = threading.Thread(target=run); thread.start()
            try:
                self.assertTrue(entered.wait(3))
                with self.w.mu:
                    m['command_id'] = 'next-command'
                    m['voice_lock'] = {**m['voice_lock'], 'lock_id': 'next-lock'}
                    m['earshot_key'] = 'desk/newer.ogg'
            finally:
                release.set(); thread.join(5)
        self.assertFalse(thread.is_alive())
        self.assertEqual(len(errors), 1)
        self.assertIsInstance(errors[0], iw.StageError)
        self.assertEqual(a.publications('phone'), [])
        self.assertEqual(m['earshot_key'], 'desk/newer.ogg')
        self.assertEqual(a.publications('car')[0]['state'], 'active')

    def test_real_mirror_return_gap_never_overwrites_newer_cursor(self):
        a, m, _, _, _ = self.make()
        self.enable_phone(a)
        self.speak(m)
        coordinator = self.w.withdrawal_coordinator
        publish = coordinator.publish
        def after(route, channel, key, raw, **kwargs):
            generation = publish(route, channel, key, raw, **kwargs)
            if route == 'phone' and key.endswith('.ogg'):
                with self.w.mu:
                    m['command_id'] = 'next-command'
                    m['voice_lock'] = {**m['voice_lock'], 'lock_id': 'next-lock'}
                    m['earshot_key'] = 'desk/newer.ogg'
            return generation
        with patch.object(iw, 'EARSHOT_CHANNEL', 'desk'), patch.object(iw, 'on_call', return_value=False), \
             patch.object(iw, 'phone_copy_decision', return_value=(None, 'no_car')), \
             patch.object(coordinator, 'publish', side_effect=after):
            with self.assertRaises(iw.StageError):
                self.w.step_mirror(m)
        self.assertEqual(m['earshot_key'], 'desk/newer.ogg')
        self.assertTrue(all(r['state'] == 'withdrawn' for r in a.publications('phone')))
        self.assertEqual(a.publications('car')[0]['state'], 'active')
