"""HOLOC-109: private synthetic state, no real clients, audio, sends or deletes.

Baseline behavioral probe (also runnable unchanged on 60d25ce):
  cd services/inbox-watcher
  python3 -B -m unittest test_durable_withdrawal.DurableWithdrawal.test_public_mirror_releases_mu_during_blocked_rm
The probe uses step_mirror, which existed before this change, not a new helper.
"""
import copy
import json
import threading
import time
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import test_assigned_voices as fixtures
from test_inbox_watcher import iw


class DurableWithdrawal(unittest.TestCase):
    setUp = fixtures.AssignedVoices.setUp
    config = fixtures.AssignedVoices.config
    fake_synth = fixtures.AssignedVoices.fake_synth
    memo = fixtures.AssignedVoices.memo

    def ready(self):
        self.w.s = iw.State(self.root / "private-state")
        m = self.memo(status="active", stage="mirror", reply_stamp="2026-11-22T01:00:00Z",
                      reply_text="Synthetic fixture only.", received_ts=time.time())
        stamp = iw.mc_.parse_iso(m["reply_stamp"])
        rkey = iw.reply_key_for(stamp, m["agent"], m["memo_id"])
        ekey = iw.earshot_key_for(stamp, m["agent"], m["memo_id"])
        chunk = iw.chunk_key_for(stamp, m["agent"], m["memo_id"], 1, 2)
        m.update(reply_key=rkey, voiced_one=rkey, voiced_keys={"1": chunk}, voiced_n=1,
                 voiced_first_s=.1, voiced_first_ts=time.time(), voiced_last_s=.2,
                 earshot_key=ekey, earshot_text_key=ekey.rsplit(".", 1)[0] + ".txt",
                 earshot_attempted=ekey,
                 reply_up={"rkey": rkey, "chunks": 2, "late": False, "escalated": False, "up_ts": time.time()})
        self.w.s.memos[m["key"]] = m
        self.w.s.save()
        self.w.status = lambda memo: iw.Watcher.status(self.w, memo)
        self.docs, self.removed, self.operations = {}, [], []
        self.w.status_writer = iw.StatusWriter(upload=self.upload)
        return m, rkey, ekey, chunk

    def upload(self, key, body):
        self.assertFalse(self.w.mu._is_owned(), "status I/O under mu")
        doc = json.loads(body)
        self.docs[key] = doc
        self.operations.append(("status", key, doc))
        return True, ""

    def remove(self, action, *args, **kwargs):
        self.assertEqual(action, "rm", "unexpected external operation")
        self.assertFalse(self.w.mu._is_owned(), "delete I/O under mu")
        self.assertEqual(len(self.docs), 2, "both destinations must confirm before ANY delete")
        self.removed.append(args[-1])
        self.operations.append(("rm", args[-1]))
        return SimpleNamespace(returncode=0, stderr="")

    def persisted(self, m):
        return json.loads(self.w.s.path.read_text())["memos"][m["key"]]

    def retry(self, m):
        with self.w.mu:
            for entry in m.get("audio_withdrawals", {}).values():
                entry["next_at"] = 0
        self.w._drain_withdrawn_audio()

    def start(self, fn):
        errors = []
        def run():
            try:
                fn()
            except BaseException as exc:
                errors.append(exc)
        thread = threading.Thread(target=run)
        thread.start()
        return thread, errors

    def finish(self, thread, errors):
        thread.join(5)
        self.assertFalse(thread.is_alive(), "fixture worker stuck")
        self.assertEqual(errors, [])

    def test_public_mirror_releases_mu_during_blocked_rm(self):
        """Behavioral baseline regression: the original step_mirror held mu through retract's mc rm."""
        m, rkey, ekey, chunk = self.ready()
        entered, release = threading.Event(), threading.Event()
        def phone(*args, **kwargs):
            with self.w.mu:
                m["status"] = iw.CANCELLED
            return ekey
        def blocked(*args, **kwargs):
            entered.set()
            self.assertTrue(release.wait(5))
            return SimpleNamespace(returncode=0, stderr="")
        with patch.object(self.w, "_phone_copy", side_effect=phone), patch.object(iw.mc_, "mc", side_effect=blocked):
            thread, errors = self.start(lambda: self.w.step_mirror(m))
            try:
                self.assertTrue(entered.wait(3), "public entrypoint did not reach rm")
                acquired = self.w.mu.acquire(timeout=.3)
                if acquired:
                    self.w.mu.release()
                self.assertTrue(acquired, "step_mirror holds mu during blocked rm")
            finally:
                release.set()
                self.finish(thread, errors)

    def test_retract_persists_and_confirms_absence_before_every_object(self):
        m, rkey, ekey, chunk = self.ready()
        def remove(*args, **kwargs):
            saved = self.persisted(m)
            self.assertNotIn("reply_key", saved)
            self.assertNotIn("voiced_keys", saved)
            self.assertEqual(len(saved["audio_withdrawals"]), 4)
            for doc in self.docs.values():
                for key in (rkey, ekey, chunk, ekey.rsplit(".", 1)[0] + ".txt"):
                    self.assertNotIn(key, json.dumps(doc))
            return self.remove(*args, **kwargs)
        with patch.object(iw.mc_, "mc", side_effect=remove):
            self.w.retract_reply(m, rkey, ekey)
        self.assertEqual(len(set(self.removed)), 4)
        self.assertNotIn("withdrawn_audio", self.persisted(m))
        self.assertNotIn("audio_withdrawals", m)

    def test_each_destination_delay_blocks_all_deletes_and_leaves_mu_available(self):
        for destination in ("car", "phone"):
            with self.subTest(destination=destination):
                m, rkey, ekey, chunk = self.ready()
                entered, release = threading.Event(), threading.Event()
                def upload(key, body):
                    if key.startswith(f"{iw.mc_.S3_ALIAS}/") == (destination == "phone"):
                        entered.set()
                        self.assertTrue(release.wait(5))
                    return self.upload(key, body)
                self.w.status_writer = iw.StatusWriter(upload=upload)
                with patch.object(iw.mc_, "mc", side_effect=self.remove):
                    thread, errors = self.start(lambda: self.w.retract_reply(m, rkey, ekey))
                    try:
                        self.assertTrue(entered.wait(3))
                        self.assertEqual(self.removed, [])
                        acquired = self.w.mu.acquire(timeout=.3)
                        self.assertTrue(acquired)
                        if acquired:
                            self.w.mu.release()
                        self.assertTrue(self.persisted(m)["audio_withdrawals"])
                    finally:
                        release.set()
                        self.finish(thread, errors)
                self.assertEqual(len(self.removed), 4)

    def test_each_destination_failure_and_exception_retains_intents_with_backoff_then_retries(self):
        for destination in ("car", "phone"):
            for exception in (False, True):
                with self.subTest(destination=destination, exception=exception):
                    m, rkey, ekey, chunk = self.ready()
                    failing = [True]
                    def upload(key, body):
                        if failing[0] and key.startswith(f"{iw.mc_.S3_ALIAS}/") == (destination == "phone"):
                            if exception:
                                raise OSError("synthetic status outage")
                            return False, "synthetic status failure"
                        return self.upload(key, body)
                    self.w.status_writer = iw.StatusWriter(upload=upload)
                    with patch.object(iw.mc_, "mc", side_effect=self.remove):
                        self.w.retract_reply(m, rkey, ekey)
                        self.assertEqual(self.removed, [])
                        entries = self.persisted(m)["audio_withdrawals"]
                        self.assertTrue(all(e["next_at"] > time.time() and e["attempts"] == 1 for e in entries.values()))
                        self.w._drain_withdrawn_audio()
                        self.assertEqual(entries, self.persisted(m)["audio_withdrawals"])
                        failing[0] = False
                        self.retry(m)
                    self.assertEqual(len(self.removed), 4)

    def test_delete_per_key_results_retain_only_failures_and_do_not_hot_loop(self):
        m, rkey, ekey, chunk = self.ready()
        bad = iw.mc_.s3_url(chunk)
        def remove(action, *args, **kwargs):
            self.remove(action, *args, **kwargs)
            if args[-1] == bad:
                return SimpleNamespace(returncode=1, stderr="synthetic permission denied")
            return SimpleNamespace(returncode=0, stderr="")
        with patch.object(iw.mc_, "mc", side_effect=remove):
            self.w.retract_reply(m, rkey, ekey)
            self.assertEqual(set(self.persisted(m)["audio_withdrawals"]), {chunk})
            self.w._drain_withdrawn_audio()
            self.assertEqual(len(self.removed), 4)
        with patch.object(iw.mc_, "mc", side_effect=self.remove):
            self.retry(m)
        self.assertEqual(self.removed.count(bad), 2)
        self.assertNotIn("withdrawn_audio", m)

    def test_idle_and_inflight_cancel_share_intents_and_wait_for_late_upload(self):
        for inflight in (False, True):
            with self.subTest(inflight=inflight):
                m, rkey, ekey, chunk = self.ready()
                def cancel():
                    with self.w.mu:
                        self.w.cancel_memo(m)
                    self.assertNotIn("voiced_keys", m)
                    self.assertNotIn("reply_up", m)
                    self.assertEqual(len(self.persisted(m)["audio_withdrawals"]), 4)
                    self.assertEqual(self.removed, [])
                with patch.object(iw.mc_, "mc", side_effect=self.remove):
                    if inflight:
                        with self.w._audio_attempt(m, self.w._reply_owner(m)) as pending:
                            pending.append(chunk)
                            cancel()
                            self.w._drain_withdrawn_audio()
                            self.assertEqual(self.removed, [], "an in-flight upload can still land")
                    else:
                        cancel()
                        self.w._drain_withdrawn_audio()
                self.assertEqual(len(self.removed), 4)

    def test_unannounced_attempt_cleanup_is_durable_on_delete_exception(self):
        m, rkey, ekey, chunk = self.ready()
        stale = "replies/synthetic-unannounced.opus"
        owner = self.w._reply_owner(m)
        with patch.object(iw.mc_, "mc", side_effect=OSError("synthetic delete timeout")):
            with self.w._audio_attempt(m, owner) as pending:
                pending.append(stale)
                m["command_id"] = "new-command"
        self.assertEqual(set(self.persisted(m)["audio_withdrawals"]), {stale})
        self.assertEqual(m["voiced_keys"], {"1": chunk}, "valid announced partial audio must survive")
        with patch.object(iw.mc_, "mc", side_effect=self.remove):
            self.retry(m)
        self.assertEqual(self.removed, [iw.mc_.s3_url(stale)])

    def test_delayed_old_upload_is_serialized_before_absence_and_cannot_readvertise_after_delete(self):
        m, rkey, ekey, chunk = self.ready()
        entered, release = threading.Event(), threading.Event()
        stale = iw.status_doc(m)
        def upload(key, body):
            if json.loads(body).get("reply_key") == rkey:
                entered.set()
                self.assertTrue(release.wait(5))
            return self.upload(key, body)
        self.w.status_writer = iw.StatusWriter(upload=upload)
        self.w.status(m)
        writer, writer_errors = self.start(self.w.status_writer.drain)
        try:
            self.assertTrue(entered.wait(3))
            with patch.object(iw.mc_, "mc", side_effect=self.remove):
                retract, errors = self.start(lambda: self.w.retract_reply(m, rkey, ekey))
                # Wait deterministically for the withdrawal's status enqueue, not a sleep.
                deadline = time.monotonic() + 3
                while time.monotonic() < deadline:
                    with self.w.mu:
                        if self.w._withdrawal_barriers.get(m["key"]):
                            break
                else:
                    self.fail("absence not queued")
                self.assertEqual(self.removed, [])
                release.set()
                self.finish(retract, errors)
        finally:
            release.set()
            self.finish(writer, writer_errors)
        self.assertEqual(len(self.removed), 4)
        for key in list(self.docs):
            self.w.status_writer.put(key, stale)  # even a stale snapshot queued AFTER delete is fenced
        self.w.status_writer.drain()
        for doc in self.docs.values():
            self.assertIsNone(doc["reply_key"])
            self.assertIsNone(doc["earshot_key"])
        first_delete = next(i for i, op in enumerate(self.operations) if op[0] == "rm")
        self.assertTrue(all(op[0] != "status" or not op[2]["reply_key"] for op in self.operations[first_delete:]))

    def restart(self):
        state = iw.State(self.w.s.dir)
        writer = iw.StatusWriter(upload=self.upload)
        with patch.object(iw.cv, "Desk", return_value=self.w.desk):
            w = iw.Watcher(state, status_writer=writer)
        for pool in w.pools.values():
            self.addCleanup(pool.shutdown, wait=True)
        self.w = w
        w.fact = Mock()
        return next(iter(w.s.memos.values()))

    def test_restart_reconfirms_both_destinations_and_already_absent_is_success(self):
        m, rkey, ekey, chunk = self.ready()
        with self.w.mu:
            self.w.cancel_memo(m)  # crash before ANY publication/deletion
        m = self.restart()
        self.docs.clear()
        def absent(action, *args, **kwargs):
            self.remove(action, *args, **kwargs)
            return SimpleNamespace(returncode=1, stderr="The specified key does not exist.")
        with patch.object(iw.mc_, "mc", side_effect=absent):
            self.w._drain_withdrawn_audio()
            self.w._drain_withdrawn_audio()
        self.assertEqual(len(self.removed), 4)
        self.assertNotIn("audio_withdrawals", self.persisted(m))

    def test_crash_after_rm_before_ack_repeats_exact_delete_on_restart(self):
        m, rkey, ekey, chunk = self.ready()
        with self.w.mu:
            self.w.cancel_memo(m)
        real_save = self.w.s.save
        def save():
            if self.removed:
                raise OSError("synthetic crash at acknowledgement")
            real_save()
        with patch.object(self.w.s, "save", side_effect=save), patch.object(iw.mc_, "mc", side_effect=self.remove):
            with self.assertRaises(OSError):
                self.w._drain_withdrawn_audio()
        self.assertEqual(len(self.persisted(m)["audio_withdrawals"]), 4)
        self.assertTrue(self.w._audio_draining(m), "failed acknowledgement must stay busy in this process too")
        m = self.restart()
        self.docs.clear()
        with patch.object(iw.mc_, "mc", side_effect=self.remove):
            self.w._drain_withdrawn_audio()
        self.assertEqual(len(self.removed), 8)
        self.assertNotIn("audio_withdrawals", m)

    def test_old_retract_and_attempt_do_not_erase_newer_round_or_other_memo(self):
        m, rkey, ekey, chunk = self.ready()
        old_owner = self.w._reply_owner(m)
        stamp = iw.mc_.parse_iso("2026-11-22T03:00:00Z")
        newer = iw.reply_key_for(stamp, m["agent"], m["memo_id"])
        new_chunk = iw.chunk_key_for(stamp, m["agent"], m["memo_id"], 1, 1)
        new_phone = iw.earshot_key_for(stamp, m["agent"], m["memo_id"])
        m.update(reply_stamp=iw.iso(stamp), reply_key=newer, voiced_one=newer,
                 reply_up={"rkey": newer}, voiced_keys={"1": new_chunk}, voiced_n=1,
                 earshot_key=new_phone, earshot_text_key=new_phone.rsplit(".", 1)[0] + ".txt",
                 earshot_attempted=new_phone)
        other = copy.deepcopy(m)
        other.update(key="other-memo.ogg", memo_id="other")
        self.w.s.memos[other["key"]] = other
        before, other_before = copy.deepcopy(m), copy.deepcopy(other)
        with patch.object(iw.mc_, "mc", side_effect=self.remove):
            self.w.retract_reply(m, rkey, ekey)
            with self.w._audio_attempt(m, old_owner) as pending:
                pending.extend([chunk, new_chunk])  # defensive: an announced foreign key is never reclaimed
        self.assertEqual(m, before)
        self.assertEqual(other, other_before)
        self.assertNotIn(iw.mc_.s3_url(newer), self.removed)
        self.assertNotIn(iw.mc_.s3_url(new_chunk), self.removed)
        self.assertFalse(any(new_phone in key for key in self.removed))

    def test_shutdown_drains_confirmed_intents_without_background_threads(self):
        m, rkey, ekey, chunk = self.ready()
        with self.w.mu:
            self.w.cancel_memo(m)
        self.w.facts, self.w.pools = Mock(), {}
        with patch.object(iw.mc_, "mc", side_effect=self.remove):
            self.w.shutdown(wait=True)
        self.assertEqual(len(self.removed), 4)
        self.assertNotIn("audio_withdrawals", self.persisted(m))


if __name__ == "__main__":
    unittest.main()
