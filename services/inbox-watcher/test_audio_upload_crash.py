"""Private process-death probes for the write-ahead audio inventory."""
import json
import os
import socket
import subprocess
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

# The gate provides an OS network namespace. Keep the shared loopback Vox fixture
# real: replacing HTTPServer during discovery poisoned the module for every later
# test that imports it. Each crash test below still forbids socket connect locally.
import test_voice_publication as fixtures
from test_inbox_watcher import iw


class StandaloneIsolation(unittest.TestCase):
    def test_no_socket_operations_from_before_crash_module_import(self):
        code = '''
import os, socket, unittest
os.environ["HOLOC_TEST_NO_NETWORK"] = "1"
os.environ.pop("HOLOC_PRIVATE_LOOPBACK", None)
def forbidden(*args, **kwargs):
    raise AssertionError("socket operation forbidden")
for method in ("connect", "connect_ex", "bind", "listen"):
    setattr(socket.socket, method, forbidden)
import test_audio_upload_crash
suite = unittest.defaultTestLoader.loadTestsFromTestCase(test_audio_upload_crash.AudioUploadCrash)
result = unittest.TextTestRunner().run(suite)
if not result.wasSuccessful():
    raise SystemExit(1)
'''
        result = subprocess.run([sys.executable, "-B", "-c", code], capture_output=True, text=True, timeout=90)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Ran 8 tests", result.stderr)


class AudioUploadCrash(unittest.TestCase):
    setUp = fixtures.PublicationRaces.setUp
    config = fixtures.PublicationRaces.config
    fake_synth = fixtures.PublicationRaces.fake_synth
    memo = fixtures.PublicationRaces.memo
    ready = fixtures.PublicationRaces.ready
    chunk_job = fixtures.PublicationRaces.chunk_job

    def setUp(self):
        fixtures.PublicationRaces.setUp(self)
        for method in ("connect", "connect_ex", "bind", "listen"):
            guard = patch.object(socket.socket, method, side_effect=AssertionError("network forbidden"))
            guard.start()
            self.addCleanup(guard.stop)
        self.w.s = iw.State(self.root / "state")
        self.m = self.ready()
        self.w.s.save()

    def child_upload(self, run, destination):
        landed = self.root / "landed"
        pid = os.fork()
        if pid == 0:
            def transport(action, *args, **kwargs):
                if action != "cp":
                    os._exit(51)
                if args[-1] != destination and args[-1].endswith(".txt"):
                    return SimpleNamespace(returncode=0, stderr="")
                if args[-1] != destination:
                    os._exit(52)
                landed.write_bytes(b"inert fixture")
                os._exit(0)
            try:
                with patch.object(iw.mc_, "mc", side_effect=transport):
                    run()
            except BaseException:
                os._exit(53)
            os._exit(54)
        _, status = os.waitpid(pid, 0)
        self.assertEqual(os.waitstatus_to_exitcode(status), 0)
        self.assertTrue(landed.exists())
        recovered = iw.State(self.w.s.dir)
        self.assertIn(destination.removeprefix(iw.mc_.s3_url("")), recovered.data.get("audio_upload_intents", {}),
                      "landed upload has no recovered write-ahead obligation")
        with patch.object(iw.cv, "Desk", return_value=self.w.desk):
            watcher = iw.Watcher(recovered, status_writer=iw.StatusWriter(upload=lambda *a: (True, "")))
        try:
            self.assertIn(destination.removeprefix(iw.mc_.s3_url("")), watcher.s.data["audio_upload_intents"])
        finally:
            for pool in watcher.pools.values():
                pool.shutdown(wait=True)

    def test_process_death_chunk(self):
        job = self.chunk_job(self.m)
        self.w.s.save()
        self.child_upload(lambda: self.w._publish_chunk(self.m, job), iw.mc_.s3_url(job["ckey"]))

    def test_process_death_full_reply(self):
        stamp = iw.mc_.parse_iso(self.m["reply_stamp"])
        dest = iw.mc_.s3_url(iw.reply_key_for(stamp, self.m["agent"], self.m["memo_id"]))
        self.child_upload(lambda: self.w.step_speak(self.m), dest)

    def test_process_death_hold_cue(self):
        key = iw.mc_.progress_key_for(self.m["key"], 1, self.m["memo_id"], hold=True)
        def run():
            with patch.object(iw.mc_, "probe_audio", return_value={"duration": .1}), patch.object(iw, "on_call", return_value=False):
                self.w._hold_run(self.m, 1, "fixture", "hold_cue", lambda m: None, time.time(), None)
        self.child_upload(run, iw.mc_.s3_url(key))

    def test_process_death_progress_narration(self):
        self.m.update(stage="await_agent", status="active")
        self.w.s.save()
        job = {"key": self.m["key"], "mid": self.m["memo_id"], "agent": self.m["agent"], "cid": "cmd",
               "seq": 1, "n": 1, "spoken": "fixture", "line": "fixture"}
        key = iw.mc_.progress_key_for(self.m["key"], 1, self.m["memo_id"])
        def run():
            with patch.object(iw, "on_call", return_value=False):
                self.w._narrate(job)
        self.child_upload(run, iw.mc_.s3_url(key))

    def test_process_death_phone_initial_and_retry(self):
        stamp = iw.mc_.parse_iso(self.m["reply_stamp"])
        self.assertIsNotNone(stamp)
        audio = self.root / "phone.ogg"
        audio.write_bytes(b"inert")
        want = iw.earshot_key_for(stamp, self.m["agent"], self.m["memo_id"], channel="test")
        dest = f"{iw.mc_.S3_ALIAS}/{iw.EARSHOT_BUCKET}/{want}"
        for retry in (False, True):
            with self.subTest(retry=retry):
                if retry:
                    self.m["reply_key"] = "replies/car.ogg"
                    self.m["phone_retry"] = {"rkey": "replies/car.ogg", "stamp": self.m["reply_stamp"],
                                               "deadline_ts": time.time() + 100, "rounds": 0, "decisions": [],
                                               "state": "pending", "since_ts": time.time()}
                    self.w.s.save()
                def run():
                    with patch.object(iw, "on_call", return_value=False), \
                         patch.object(iw, "EARSHOT_CHANNEL", "test"), \
                         patch.object(iw, "earshot_exists", return_value=False), \
                         patch.object(iw, "phone_copy_decision", return_value=(None, "fixture")), \
                         patch.object(iw, "claim_call", return_value={"ok": True}):
                        if retry:
                            real = iw.mc_.mc
                            def transport(action, *args, **kwargs):
                                if action == "cp" and args[-1].endswith("reply.ogg") and args[-2].startswith(iw.mc_.s3_url("")):
                                    Path(args[-1]).write_bytes(b"inert")
                                    return SimpleNamespace(returncode=0, stderr="")
                                return real(action, *args, **kwargs)
                            with patch.object(iw.mc_, "mc", side_effect=transport):
                                self.w.phone_retry_step(self.m)
                        else:
                            self.w._phone_copy(self.m, audio, stamp, "replies/car.ogg", False, time.time())
                self.child_upload(run, dest)

    def test_persistence_failure_prevents_phone_upload_and_retry(self):
        stamp = iw.mc_.parse_iso(self.m["reply_stamp"])
        audio = self.root / "phone.ogg"
        audio.write_bytes(b"inert")
        for retry in (False, True):
            with self.subTest(retry=retry):
                self.m["reply_key"] = "replies/car.ogg"
                self.m["phone_retry"] = {"rkey": "replies/car.ogg", "stamp": self.m["reply_stamp"],
                                           "deadline_ts": time.time() + 100, "rounds": 0, "decisions": [],
                                           "state": "pending", "since_ts": time.time()}
                def transport(action, *args, **kwargs):
                    if args[-1].endswith("reply.ogg"):
                        Path(args[-1]).write_bytes(b"inert")
                        return SimpleNamespace(returncode=0, stderr="")
                    raise AssertionError("upload must not start")
                with patch.object(iw, "on_call", return_value=False), \
                     patch.object(iw, "EARSHOT_CHANNEL", "test"), \
                     patch.object(iw, "earshot_exists", return_value=False), \
                     patch.object(iw, "phone_copy_decision", return_value=(None, "fixture")), \
                     patch.object(iw, "claim_call", return_value={"ok": True}), \
                     patch.object(self.w.s, "save", side_effect=OSError("fixture disk failure")), \
                     patch.object(iw.mc_, "mc", side_effect=transport) as mc:
                    with self.assertRaises(OSError):
                        if retry:
                            self.w.phone_retry_step(self.m)
                        else:
                            self.w._phone_copy(self.m, audio, stamp, "replies/car.ogg", False, time.time())
                    self.assertEqual(mc.call_count, 1 if retry else 0)

    def test_persistence_failure_prevents_chunk_transport(self):
        job = self.chunk_job(self.m)
        with patch.object(self.w.s, "save", side_effect=OSError("fixture disk failure")), patch.object(iw.mc_, "mc") as mc:
            with self.assertRaises(OSError):
                self.w._publish_chunk(self.m, job)
            mc.assert_not_called()

    def test_successful_chunk_is_recorded_and_inventory_survives_restart(self):
        job = self.chunk_job(self.m)
        with patch.object(iw.mc_, "mc", return_value=SimpleNamespace(returncode=0, stderr="")) as mc:
            self.w._publish_chunk(self.m, job)
        mc.assert_called_once()
        self.assertEqual(self.m["voiced_keys"]["1"], job["ckey"])
        recovered = iw.State(self.w.s.dir)
        self.assertIn(job["ckey"], recovered.data["audio_upload_intents"])
        self.assertEqual(recovered.memos[self.m["key"]]["voiced_keys"]["1"], job["ckey"])
