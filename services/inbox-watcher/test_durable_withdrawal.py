"""Containment tests: fake transports only; no consumer receipt or live object I/O."""
import copy
import json
import threading
import time
import unittest
from unittest.mock import Mock, patch

import test_assigned_voices as fixtures
from test_inbox_watcher import iw


class DurableWithdrawal(unittest.TestCase):
    setUp = fixtures.AssignedVoices.setUp
    config = fixtures.AssignedVoices.config
    fake_synth = fixtures.AssignedVoices.fake_synth
    memo = fixtures.AssignedVoices.memo

    def ready(self):
        self.w._withdrawn_audio.clear()
        self.w._withdrawal_barriers.clear()
        self.w.s = iw.State(self.root / f"private-state-{time.monotonic_ns()}")
        m = self.memo(status="active", stage="mirror", reply_stamp="2026-11-22T01:00:00Z",
                      reply_text="Synthetic fixture only.", received_ts=time.time())
        stamp = iw.mc_.parse_iso(m["reply_stamp"])
        rkey = iw.reply_key_for(stamp, m["agent"], m["memo_id"])
        ekey = iw.earshot_key_for(stamp, m["agent"], m["memo_id"])
        chunk = iw.chunk_key_for(stamp, m["agent"], m["memo_id"], 1, 2)
        m.update(reply_key=rkey, voiced_one=rkey, voiced_keys={"1": chunk}, voiced_n=1,
                 earshot_key=ekey, earshot_text_key=ekey.rsplit(".", 1)[0] + ".txt",
                 earshot_attempted=ekey, reply_up={"rkey": rkey, "chunks": 2})
        self.w.s.memos[m["key"]] = m
        self.w.s.save()
        self.w.status = lambda memo: iw.Watcher.status(self.w, memo)
        self.docs = {}
        self.w.status_writer = iw.StatusWriter(upload=self.upload)
        return m, rkey, ekey, chunk

    def upload(self, key, body):
        self.assertFalse(self.w.mu._is_owned())
        self.docs[key] = json.loads(body)
        return True, ""

    def persisted(self, m):
        return json.loads(self.w.s.path.read_text())["memos"][m["key"]]

    def restart(self):
        state = iw.State(self.w.s.dir)
        with patch.object(iw.cv, "Desk", return_value=self.w.desk):
            w = iw.Watcher(state, status_writer=iw.StatusWriter(upload=self.upload))
        for pool in w.pools.values():
            self.addCleanup(pool.shutdown, wait=True)
        self.w = w
        w.fact = Mock()
        return next(iter(w.s.memos.values()))

    def assert_retained(self, m, keys):
        self.assertTrue(set(keys) <= set(self.persisted(m)["audio_withdrawals"]))
        self.assertTrue(self.w._audio_draining(m))

    def test_retract_both_status_writes_are_not_receipts(self):
        m, rkey, ekey, chunk = self.ready()
        with patch.object(iw.mc_, "mc") as mc:
            self.w.retract_reply(m, rkey, ekey)
            self.assertEqual(self.w.status_writer.drain(), 2)
            self.w._drain_withdrawn_audio()
            mc.assert_not_called()
        self.assertEqual(len(self.docs), 2)
        self.assert_retained(m, [rkey, chunk, f"{iw.mc_.S3_ALIAS}/{iw.EARSHOT_BUCKET}/{ekey}"])
        self.assertNotIn("reply_key", self.persisted(m))

    def test_idle_and_inflight_cancel(self):
        for inflight in (False, True):
            with self.subTest(inflight=inflight):
                m, rkey, ekey, chunk = self.ready()
                with patch.object(iw.mc_, "mc") as mc:
                    if inflight:
                        with self.w._audio_attempt(m, self.w._reply_owner(m)) as pending:
                            pending.append(chunk)
                            with self.w.mu:
                                self.w.cancel_memo(m)
                    else:
                        with self.w.mu:
                            self.w.cancel_memo(m)
                    self.w.status_writer.drain()
                    self.w._drain_withdrawn_audio()
                    mc.assert_not_called()
                self.assert_retained(m, [rkey, chunk])

    def test_abandoned_attempt_durably_retains_ambiguous_upload(self):
        m, _, _, chunk = self.ready()
        stale = "replies/synthetic-unannounced.opus"
        owner = self.w._reply_owner(m)
        with patch.object(iw.mc_, "mc") as mc:
            with self.w._audio_attempt(m, owner) as pending:
                pending.append(stale)
                m["command_id"] = "new-command"
            self.w.status_writer.drain()
            mc.assert_not_called()
        self.assert_retained(m, [stale])
        self.assertEqual(m["voiced_keys"], {"1": chunk})

    def test_legacy_and_restart_shutdown_never_acknowledge(self):
        m, rkey, _, _ = self.ready()
        m["withdrawn_audio"] = [rkey]
        self.w.s.save()
        m = self.restart()
        with patch.object(iw.mc_, "mc") as mc:
            self.w.status_writer.drain()
            self.w._drain_withdrawn_audio()
            self.w.facts, self.w.pools = Mock(), {}
            self.w.shutdown(wait=True)
            mc.assert_not_called()
        self.assert_retained(m, [rkey])
        m = self.restart()
        self.assert_retained(m, [rkey])

    def test_status_success_stale_receipt_no_ack_and_no_hot_loop(self):
        m, rkey, _, _ = self.ready()
        self.w.retract_reply(m, rkey, None)
        self.w.status_writer.drain()
        before = copy.deepcopy(self.persisted(m)["audio_withdrawals"])
        with patch.object(iw.mc_, "mc") as mc:
            for _ in range(100):
                self.w._drain_withdrawn_audio()
            mc.assert_not_called()
        self.assertEqual(before, self.persisted(m)["audio_withdrawals"])

    def test_pending_refuses_new_attempt_and_revive_same_key(self):
        m, rkey, _, _ = self.ready()
        self.w.retract_reply(m, rkey, None)
        m["status"] = "failed"
        self.w.revive(m, "speak", "fixture")
        self.assertEqual(m["status"], "failed")
        with self.assertRaises(iw.StageError) as raised:
            with self.w._audio_attempt(m, self.w._reply_owner(m)):
                self.fail("pending key was reused")
        self.assertEqual(raised.exception.code, "withdrawal_pending")
        self.assert_retained(m, [rkey])

    def test_current_fence_is_not_permanent_after_real_resolution(self):
        writer = iw.StatusWriter(upload=lambda key, body: (True, ""))
        writer.forbid("status", {"same"})
        writer.put("status", {"reply_key": "same"})
        writer.forbid("status", set())
        writer.put("status", {"reply_key": "same"})
        _, body = writer._pending["status"]
        self.assertEqual(json.loads(body)["reply_key"], "same")

    def test_direct_removal_and_outer_lock_never_issue_object_io(self):
        m, rkey, _, _ = self.ready()
        acquired = threading.Event()
        with patch.object(iw.mc_, "mc") as mc:
            with self.w.mu:
                self.w.retract_reply(m, rkey, None)
                self.assertEqual(self.w._discard_audio([rkey]), {rkey: False})
            def take():
                with self.w.mu:
                    acquired.set()
            thread = threading.Thread(target=take)
            thread.start()
            thread.join(2)
            self.assertTrue(acquired.is_set())
            mc.assert_not_called()
        self.assert_retained(m, [rkey])

    def test_unknown_owner_cleanup_is_durable_and_blocks_new_attempt(self):
        m, _, _, _ = self.ready()
        with patch.object(iw.mc_, "mc") as mc:
            with self.w._audio_attempt() as pending:
                pending.append("replies/unknown.opus")
            mc.assert_not_called()
        self.assertIn("replies/unknown.opus", json.loads(self.w.s.path.read_text())["orphan_audio_withdrawals"])
        with self.assertRaises(iw.StageError):
            with self.w._audio_attempt(m, self.w._reply_owner(m)):
                pass


if __name__ == "__main__":
    unittest.main()
