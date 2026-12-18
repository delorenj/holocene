"""HOLOC-119 producer review repairs: the staged late `replied` obligation (private, synthetic).

Real step_speak / step_mirror / _exec / outbox drain / Authority / Coordinator; only the bus subprocess, the phone
decision and the object transport are fixtures. Nothing here reaches a live service, bucket or credential.

1. A managed quick-answer / delegation follow-up changes the memo's owner before the staged `replied` drains: the
   captured round's obligation must survive to an acknowledged emission, while stale and withdrawn owners stay fenced.
2. One transient save failure after staging must not strand the obligation (or the rest of the outbox) in memory.
"""
import copy
import json
import time
import unittest
import uuid
from unittest.mock import patch

import test_holoc120_watcher as fixture
from test_inbox_watcher import iw


class LateReplied(unittest.TestCase):
    setUp = fixture.ChunkIntegration.setUp
    config = fixture.ChunkIntegration.config
    fake_synth = fixture.ChunkIntegration.fake_synth
    memo = fixture.ChunkIntegration.memo
    make = fixture.ChunkIntegration.make
    speak = fixture.ChunkIntegration.speak

    DELEGATE = dict(prompt='Write the brief.', command_id=str(uuid.uuid5(uuid.NAMESPACE_URL, 'holoc119-brief')),
                    target='tile-b', target_name='Tile B', title='The brief', brief_id='brief-1',
                    brief_sha256='0' * 64, conv_id='conv-1', perm=None)

    def acked_bus(self, sent, *, down=lambda: False):
        def send(rec):
            if down():
                raise OSError('bus down')
            sent.append(copy.deepcopy(rec))
            return {'id': rec['event_id'], 'stream': 'private', 'seq': len(sent)}
        return send

    def mirror(self, m, send, step='step_mirror'):
        with patch.object(iw, 'phone_copy_decision', return_value=('car_spoke', 'car_started')), \
             patch.object(iw, 'on_call', return_value=False), patch.object(self.w, '_emit_raw', side_effect=send):
            if step == 'step_mirror':
                self.w.step_mirror(m)
            else:
                self.w._exec(m, 'mirror')

    def flush(self, send):
        self.w.outbox_blocked_at = 0
        with patch.object(self.w, '_emit_raw', side_effect=send):
            self.w.flush_outbox()

    def staged_behind_a_down_bus(self, kind):
        """Real speak + mirror with the bus down: voiced/replied stay staged, then the follow-up advances ownership."""
        a, m, _, _, _ = self.make()
        if kind == 'delegation':
            m['delegate'] = dict(self.DELEGATE)
        else:
            m['background_plan'] = 'Do the long thing.'
        self.speak(m)
        key, old = m['reply_key'], dict(command=m['command_id'], owner=copy.deepcopy(m['reply_up']['voice_owner']))
        self.mirror(m, self.acked_bus([], down=lambda: True))
        generation = a.publications('car')[0]['generation']
        self.assertEqual([r['action'] for r in self.w.s.data['outbox']], ['voiced', 'replied'])
        self.assertEqual((m['status'], m['stage']), ('active', 'dispatch'))
        self.assertNotEqual(m['command_id'], old['command'])  # ownership really advanced
        self.assertFalse(m.get('reply_up') or m.get('reply_key') or m.get('voice_lock'))
        return a, m, key, generation, old

    def positive(self, kind):
        a, m, _, _, _ = self.make()
        if kind == 'delegation':
            m['delegate'] = dict(self.DELEGATE)
        else:
            m['background_plan'] = 'Do the long thing.'
        self.speak(m)
        key, old_command = m['reply_key'], m['command_id']
        sent = []
        self.mirror(m, self.acked_bus(sent))
        generation = a.publications('car')[0]['generation']
        self.assertEqual((m['status'], m['stage']), ('active', 'dispatch'))
        self.assertEqual(len(m['followups']), 1)
        self.assertNotEqual(m['command_id'], old_command)
        self.assertEqual([r['action'] for r in sent], ['voiced', 'replied'])
        self.assertEqual(self.w.s.data['outbox'], [])
        replied = sent[-1]
        self.assertEqual(replied['event_id'], str(uuid.uuid5(uuid.NAMESPACE_URL, f'holocene:publication:{generation}:replied')))
        self.assertEqual(replied['data']['audio_generations'], {'reply_s3_key': generation})
        self.assertEqual(replied['data']['reply_s3_key'], key)
        self.assertEqual(replied['data']['background'], kind != 'delegation')
        self.assertEqual(replied['publication']['generation'], generation)
        self.assertEqual(m['authority_publications'][generation]['effects_acked'],
                         [r['event_id'] for r in sent if r['publication']['generation'] == generation])
        return a, m, sent

    # -- finding 1: the follow-up advances ownership before the staged fact drains --

    def test_background_followup_emits_the_captured_replied_once(self):
        a, m, sent = self.positive('background')
        self.assertEqual(m['followups'][0].get('kind'), None)
        self.assertEqual(sent[-1]['data']['background_plan'], 'Do the long thing.')

    def test_delegation_followup_emits_the_captured_replied_once(self):
        a, m, sent = self.positive('delegation')
        self.assertEqual(m['followups'][0]['kind'], 'delegation')
        self.assertFalse(m.get('delegate'))

    def test_followup_with_the_bus_down_keeps_the_obligation_until_acknowledged(self):
        for kind in ('background', 'delegation'):
            with self.subTest(kind=kind):
                if kind == 'delegation':
                    self.setUp()  # a fresh ledger and watcher for the second shape
                a, m, key, generation, _ = self.staged_behind_a_down_bus(kind)
                self.assertTrue(m['authority_publications'][generation]['round_closed']['owner'])
                sent = []
                self.flush(self.acked_bus(sent))
                self.assertEqual([r['action'] for r in sent], ['voiced', 'replied'])
                self.assertEqual(sent[-1]['data']['audio_generations'], {'reply_s3_key': generation})
                self.assertEqual(self.w.s.data['outbox'], [])
                again = []
                self.flush(self.acked_bus(again))
                self.assertEqual(again, [])  # acknowledged once: never a second time

    def test_restart_after_the_followup_advance_still_emits_the_captured_replied(self):
        a, m, key, generation, _ = self.staged_behind_a_down_bus('background')
        state = iw.State(self.root / 'restart-state')
        state.data['outbox'] = json.loads(json.dumps(self.w.s.data['outbox']))
        state.memos[m['key']] = json.loads(json.dumps(m))
        watcher = iw.Watcher(state, withdrawal_coordinator=self.w.withdrawal_coordinator, withdrawal_route='car')
        self.addCleanup(lambda: [p.shutdown(wait=True) for p in watcher.pools.values()])
        self.assertTrue(a.is_active(generation))  # the closed round is not withdrawn merely because it was closed
        sent = []
        watcher.outbox_blocked_at = 0
        with patch.object(watcher, '_emit_raw', side_effect=self.acked_bus(sent)):
            watcher.flush_outbox()
        self.assertEqual([r['action'] for r in sent], ['voiced', 'replied'])
        self.assertEqual(state.data['outbox'], [])

    # -- stale and withdrawn owners stay fenced --

    def assert_fenced(self, key_events=()):
        sent = []
        self.flush(self.acked_bus(sent))
        self.assertEqual(sent, [])
        self.assertEqual(self.w.s.data['outbox'], [])  # the stale obligation is retired, not left to block

    def test_stale_owner_without_a_followup_is_still_dropped(self):
        a, m, _, _, _ = self.make()
        self.speak(m)
        self.mirror(m, self.acked_bus([], down=lambda: True))
        self.assertEqual([r['action'] for r in self.w.s.data['outbox']], ['voiced', 'replied'])
        with self.w.mu:  # a real round change that is NOT this memo's follow-up
            m['command_id'] = 'someone-elses-command'
            m['voice_lock'] = {**m['voice_lock'], 'lock_id': 'newer-lock'}
        self.assertNotIn('round_closed', json.dumps(m['authority_publications']))
        self.assert_fenced()
        self.assertTrue(a.is_active(a.publications('car')[0]['generation']))  # not retired by the control

    def test_cancel_after_the_followup_advance_fences_the_captured_replied(self):
        a, m, key, generation, _ = self.staged_behind_a_down_bus('background')
        self.w.cancel_memo(m)
        self.assert_fenced()
        self.assertFalse(a.is_active(generation))

    def test_withdrawn_generation_after_the_followup_advance_is_not_emitted(self):
        a, m, key, generation, _ = self.staged_behind_a_down_bus('background')
        a.withdraw('car', 'replies', key, generation)
        self.assert_fenced()

    def test_a_seal_never_covers_another_owners_record(self):
        a, m, key, generation, old = self.staged_behind_a_down_bus('background')
        with self.w.mu:
            m['authority_publications'][generation]['round_closed']['owner']['lock_id'] = 'someone-else'
        self.assert_fenced()

    # -- finding 2: one transient save failure after staging --

    def save_failing_once(self):
        real, state = self.w.s.save, {'failed': 0}
        def save():
            if state['failed'] == 0 and any(r.get('action') == 'replied' for r in self.w.s.data.get('outbox', [])):
                state['failed'] = 1
                raise OSError('injected single save failure')
            return real()
        return save, state

    def exec_memo(self):
        a, m, _, _, _ = self.make()
        self.speak(m)
        m.update(attempts={}, stage='mirror')
        self.w.running = {m['key']}  # the fixture watcher is bare: give _exec what the real worker pool has
        return a, m

    def test_exec_with_one_save_failure_then_healthy_retry_drains_everything(self):
        a, m = self.exec_memo()
        later = {'action': 'received', 'memo_id': m['memo_id'], 'event_id': str(uuid.uuid4()),
                 'data': {'memo_id': m['memo_id'], 's3_key': m['key'], 'target_agent_id': m['agent']}}
        save, state = self.save_failing_once()
        sent = []
        with patch.object(self.w.s, 'save', side_effect=save):
            self.mirror(m, self.acked_bus(sent), step='exec')
        self.assertEqual(state['failed'], 1)
        self.assertEqual((m['status'], m['stage']), ('done', 'done'))
        self.assertNotIn('replied', [r['action'] for r in sent])  # the unpersisted effect did not escape the failure
        self.w.s.data['outbox'].append(later)  # a record behind it must progress too
        self.flush(self.acked_bus(sent))
        replied = [r for r in sent if r['action'] == 'replied']
        self.assertEqual(len(replied), 1)
        self.assertEqual([r['action'] for r in sent if r['action'] in ('voiced', 'replied', 'received')],
                         ['voiced', 'replied', 'received'])
        self.assertEqual(self.w.s.data['outbox'], [])
        self.assertFalse(self.w._late_facts_pending)

    def test_drain_retries_the_save_itself_when_nobody_saved_since(self):
        a, m = self.exec_memo()
        save, state = self.save_failing_once()
        sent = []
        with patch.object(self.w.s, 'save', side_effect=save):
            with self.assertRaisesRegex(OSError, 'injected single save failure'):
                self.mirror(m, self.acked_bus(sent))  # step_mirror raises: _exec is not involved, no settle save
            self.assertEqual(sent, [])
            self.flush(self.acked_bus(sent))  # the drain itself retries the durable snapshot, then releases
        self.assertEqual([r['action'] for r in sent], ['voiced', 'replied'])
        self.assertEqual(self.w.s.data['outbox'], [])

    def test_a_persistently_failing_save_never_lets_the_effect_escape(self):
        a, m = self.exec_memo()
        sent, calls = [], []
        def broken():
            if any(r.get('action') == 'replied' for r in self.w.s.data.get('outbox', [])):
                calls.append(1)
                raise OSError('disk gone')
        with patch.object(self.w.s, 'save', side_effect=broken):
            with self.assertRaisesRegex(OSError, 'disk gone'):
                self.mirror(m, self.acked_bus(sent), step='exec')  # even the settle save fails
            self.flush(self.acked_bus(sent))
            self.flush(self.acked_bus(sent))
        # the earlier `voiced` fact may retry under the same event ID (its ack cannot be saved); the unpersisted
        # `replied` never leaves, and is still owed
        self.assertNotIn('replied', [r['action'] for r in sent])
        self.assertEqual([r['action'] for r in self.w.s.data['outbox']][-1], 'replied')
        self.assertGreaterEqual(len(calls), 3)
        self.flush(self.acked_bus(sent))  # the disk is back: now it is released, once
        self.assertEqual([r['action'] for r in sent if r['action'] == 'replied'], ['replied'])
        self.assertEqual(self.w.s.data['outbox'], [])
        self.assertEqual(len({r['event_id'] for r in sent if r['action'] == 'voiced'}), 1)

    def test_crash_with_the_staged_fact_unpersisted_restages_it_exactly_once(self):
        a, m = self.exec_memo()
        state = iw.State(self.root / 'crash-state')
        state.data.update(self.w.s.data)
        state.memos[m['key']] = m
        self.w.s = state
        state.save()  # the durable truth before the mirror step: stage 'mirror', no replied
        real, sent = state.save, []
        def broken():
            if any(r.get('action') == 'replied' for r in state.data['outbox']):
                raise OSError('disk gone')
            return real()
        with patch.object(state, 'save', side_effect=broken):
            with self.assertRaises(OSError):
                self.mirror(m, self.acked_bus(sent), step='exec')
            self.flush(self.acked_bus(sent))
        self.assertEqual([r['action'] for r in sent if r['action'] == 'replied'], [])
        disk = iw.State(state.dir)  # the process died: only what reached the disk exists
        self.assertEqual([r['action'] for r in disk.data['outbox'] if r['action'] == 'replied'], [])
        restored = disk.memos[m['key']]
        self.assertEqual(restored['stage'], 'mirror')
        watcher = iw.Watcher(disk, withdrawal_coordinator=self.w.withdrawal_coordinator, withdrawal_route='car')
        self.addCleanup(lambda: [p.shutdown(wait=True) for p in watcher.pools.values()])
        watcher.fact_fast = self.w.fact_fast
        restored.update(attempts={})
        watcher.running.add(restored['key'])
        after = []
        with patch.object(iw, 'phone_copy_decision', return_value=('car_spoke', 'car_started')), \
             patch.object(iw, 'on_call', return_value=False), \
             patch.object(watcher, '_emit_raw', side_effect=self.acked_bus(after)):
            watcher._exec(restored, 'mirror')
            watcher.outbox_blocked_at = 0
            watcher.flush_outbox()
        self.assertEqual([r['action'] for r in after if r['action'] == 'replied'], ['replied'])
        self.assertEqual(restored['status'], 'done')


if __name__ == '__main__':
    unittest.main()
