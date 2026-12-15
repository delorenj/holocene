"""HOLOC-23 profile voice regressions. Isolated state; network/subprocess/synthesis boundaries mocked.

Load the existing fake environment before importing the watcher, including when discovery runs this file first.
"""
import contextlib
import io
import json
import os
import tempfile
import threading
import time
import unittest
import urllib.error
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from test_converse import cv
from test_inbox_watcher import iw, MemoHarness, RecordingWriter
import memo_trace as cli

REAL_SYNTHESIZE = iw.synthesize


class AssignedVoices(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="assigned-voice-test-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.registry = self.root / "registry.yaml"
        self.profiles = self.root / "profiles"
        self.registry.write_text("agents:\n  tile-a: {profile_name: holocene-pm}\n"
                                 "  tile-b: {profile_name: infra-pm}\n")
        self.config("holocene-pm", "tts: {voice: carlin, vox: {voice: carlin}}\n")
        self.config("infra-pm", "tts: {voice: brule, vox: {voice: carlin}}\n")
        self.cards = cv.CardCache(self.registry, self.profiles, self.root / "roster.json", recall=None)
        self.catalog = cv.VoiceCatalog(fetch=lambda timeout: [{"name": v} for v in ("carlin", "brule", "rick", "walken")])
        self.catalog.get()  # deterministic known availability; never contacts a real endpoint
        self.desk = cv.Desk(self.root, env={"MEMO_VOX_VOICE": "rick"}, cards=self.cards, voices=self.catalog,
                            tools=cv.ToolBox(self.root / "no-tools"), log=lambda *a, **kw: None)
        self.w = object.__new__(iw.Watcher)
        self.w.mu = threading.RLock()
        self.w.desk = self.desk
        self.w.s = SimpleNamespace(memos={}, data={}, save=Mock())
        self.w.phrases = iw.PhraseBank(self.root / "phrases")
        self.w.phrases.enabled = True
        self.w.hold_long = set()
        self.w.narrating = set()
        self.w._withdrawn_audio = {}
        self.w._withdrawal_barriers = {}
        self.w._audio_attempts = {}
        self.w._audio_claimed = {}
        self.w._drain_mu = threading.Lock()
        self.w.fact = Mock()
        self.w.status_writer = iw.StatusWriter(upload=lambda key, body: (True, ""))
        self.w.status = Mock(wraps=lambda m: iw.Watcher.status(self.w, m))
        self.renders = []
        self.logs = []
        for p in (
            patch.object(iw, "synthesize", side_effect=self.fake_synth),
            patch.object(iw, "VOICE", "rick"),
            patch.object(iw, "log", side_effect=lambda event, *a, **kw: self.logs.append((event, kw))),
            patch.object(iw.mc_, "s3_sender", return_value={"ok": False, "host": None}),
            patch("urllib.request.urlopen", side_effect=AssertionError("network forbidden")),
            patch("subprocess.run", side_effect=AssertionError("subprocess forbidden")),
            patch.dict(os.environ, {"MEMO_PROGRESS_VOICE": "", "VOX_VOICE": "watcher-is-not-an-agent"}),
        ):
            p.start()
            self.addCleanup(p.stop)

    def config(self, profile, text):
        path = self.profiles / profile / "config.yaml"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        return path

    def fake_synth(self, text, tmp, **kw):
        self.renders.append((text, kw.get("voice") or iw.VOICE, kw.get("steps")))
        path = tmp / "mock.ogg"
        path.write_bytes(b"test fixture, not audio" * 20)
        return path, "voxcpm"

    def memo(self, agent="tile-a", **kw):
        memo = {"agent": agent, "key": agent + ".ogg", "memo_id": "test", "command_id": "cmd",
                "sender": {"ok": True, "host": "car"}, **kw}
        self.w.s.memos[memo["key"]] = memo
        return memo

    def choice(self, agent="tile-a", **kw):
        return self.desk.voice_choice(agent, "rick", **kw)

    def test_distinct_assignments_top_level_precedence_and_alias(self):
        self.assertEqual(self.choice()["voice"], "carlin")
        self.assertEqual(self.choice("tile-b")["voice"], "brule")
        self.assertEqual(self.choice()["profile"], "holocene-pm")
        self.assertEqual(self.choice()["source"], "inherited")
        self.assertIsNone(self.choice()["fallback"])

    def test_nested_fallback_blank_and_non_string_top_voice(self):
        for value in ('""', "null", "[]", "42", "false", '"  "'):
            with self.subTest(value=value):
                self.config("infra-pm", f"tts: {{voice: {value}, vox: {{voice: brule}}}}\n")
                self.assertEqual(self.choice("tile-b")["voice"], "brule")

    def test_missing_blank_nonstring_malformed_and_unreadable_config(self):
        for text in ("", "[]", "null", "tts: []", "tts: {voice: []}", "tts: {voice: false}",
                     "tts: {vox: {voice: ''}}", "tts: ["):
            with self.subTest(text=text):
                self.config("infra-pm", text)
                result = self.choice("tile-b")
                self.assertEqual((result["voice"], result["source"]), ("rick", "emergency_fallback"))
                self.assertTrue(result["fallback"])
        self.config("infra-pm", "tts: {voice: brule}").unlink()
        self.assertEqual(self.choice("tile-b")["fallback"], "profile_unreadable")
        with patch.object(self.cards, "profile_config", side_effect=PermissionError("do not leak config")):
            self.assertEqual(self.choice("tile-b")["fallback"], "profile_unreadable")

    def test_identifiers_and_symlink_escape_fail_closed(self):
        self.assertEqual(self.choice(profile="../infra-pm")["voice"], "carlin")
        for name in ("../infra-pm", "/tmp/infra-pm", ".", "", ["infra-pm"], " infra-pm "):
            with self.subTest(name=name):
                self.registry.write_text("agents: {tile-a: {profile_name: " + json.dumps(name) + "}}")
                self.assertEqual(self.choice()["source"], "emergency_fallback")
        self.registry.write_text("agents: {tile-a: {profile_name: holocene-pm}}")
        for agent in ("../tile-a", "/tile-a", "", None, ["tile-a"]):
            with self.subTest(agent=agent):
                self.assertEqual(self.choice(agent)["fallback"], "invalid_agent")
                self.assertEqual(self.choice(agent, car=True)["fallback"], "invalid_agent")
        outside = self.root / "outside"
        outside.mkdir()
        (outside / "config.yaml").write_text("tts: {voice: walken}")
        (self.profiles / "escape").symlink_to(outside)
        self.registry.write_text("agents: {tile-a: {profile_name: escape}}")
        self.assertEqual(self.choice()["fallback"], "invalid_profile_path")

    def test_heartbeat_parses_each_unchanged_profile_once(self):
        # 2026-11-21: the per-tick heartbeat re-parsed every profile's config.yaml and held a core for days.
        import yaml
        real = yaml.load
        with patch.object(yaml, "load", side_effect=real) as load:
            for _ in range(20):
                self.desk.heartbeat(default_voice="rick")
                self.choice()
        self.assertEqual(load.call_count, 3)  # the registry + holocene-pm + infra-pm, once each
        self.config("infra-pm", "tts: {voice: walken}\n")  # an edit is seen at once
        self.assertEqual(self.choice("tile-b")["voice"], "walken")
        self.config("infra-pm", "tts: [")
        for _ in range(3):  # a malformed file is cached as malformed, not re-parsed
            self.assertEqual(self.choice("tile-b")["fallback"], "profile_malformed")
        self.config("infra-pm", "tts: {voice: brule}\n")
        self.assertEqual(self.choice("tile-b")["voice"], "brule")

    def test_missing_and_malformed_registry_are_emergency_not_guessed_profiles(self):
        for text in ("agents: []", "[", "agents: {tile-a: {profile_name: '../escape'}}", "agents: {}"):
            self.registry.write_text(text)
            self.assertEqual(self.choice()["source"], "emergency_fallback")
        self.registry.unlink()
        self.assertEqual(self.choice()["fallback"], "profile_missing")

    def test_gateway_reported_profile_cannot_override_registry_assignment(self):
        m = self.memo(profile="infra-pm", reply_stamp="one")
        self.assertEqual(self.w._reply_voice(m), "carlin")
        self.assertEqual(m["voice_lock"]["profile"], "holocene-pm")

    def test_legacy_override_is_inert_for_every_transport(self):
        self.desk.flag.path.write_text(json.dumps({"tiles": {"tile-a": {"voice": "rick"}}}))
        for sender in ({"ok": True, "host": "browser"}, {"ok": True, "host": "car"},
                       {"ok": True, "host": "telegram"}, {}):
            m = self.memo(sender=sender, reply_stamp="one")
            self.assertEqual(self.w._reply_voice(m), "carlin")
            self.assertEqual(m["voice_lock"]["source"], "inherited")

    def test_config_registry_and_override_changes_apply_next_stamp_not_current_reply(self):
        m = self.memo(reply_stamp="one")
        self.assertEqual(self.w._reply_voice(m), "carlin")
        self.config("holocene-pm", "tts: {voice: walken}")
        self.assertEqual(self.w._reply_voice(m), "carlin")
        # Simulate durable resume: all lock fields survive JSON serialization.
        m = json.loads(json.dumps(m))
        self.assertEqual(self.w._reply_voice(m), "carlin")
        m["reply_stamp"] = "two"
        self.assertEqual(self.w._reply_voice(m), "walken")
        self.registry.write_text("agents: {tile-a: {profile_name: infra-pm}}")
        self.assertEqual(self.w._reply_voice(m), "walken")
        m["reply_stamp"] = "three"
        self.assertEqual(self.w._reply_voice(m), "brule")
        self.desk.flag.path.write_text(json.dumps({"tiles": {"tile-a": {"voice": "rick"}}}))
        self.assertEqual(self.w._reply_voice(m), "brule")
        m["reply_stamp"] = "four"
        self.assertEqual(self.w._reply_voice(m), "brule")
        self.desk.flag.path.write_text(json.dumps({"tiles": {}}))
        m["reply_stamp"] = "five"
        self.assertEqual(self.w._reply_voice(m), "brule")

    def test_start_cross_agent_followup_drops_old_profile_and_round_locks(self):
        self.w.drop_command = iw.Watcher.drop_command
        m = self.memo(profile="holocene-pm", reply_stamp="one", voice_lock={"stamp": "one", "voice": "carlin"},
                      cue_voice_lock={"voice": "carlin"},
                      delegate={"prompt": "Do the work.", "command_id": "next", "target": "tile-b",
                                "brief_id": "brief", "brief_sha256": "hash"})
        self.w.start_followup(m, "delegation")
        self.assertNotIn("profile", m)
        self.assertNotIn("voice_lock", m)
        self.assertEqual(self.w._reply_voice(m), "brule")
        # Retried completed followups still identify the target, not the original tile.
        m["followups"][-1]["state"] = "done"
        m["reply_stamp"] = "two"
        self.assertEqual(self.w._reply_voice(m), "brule")

    def test_gateway_change_invalidates_pending_cue_but_not_rendering_reply(self):
        m = self.memo()
        self.assertEqual(self.w._cue_voice(m)["voice"], "carlin")
        m.update(profile="infra-pm", reply_stamp="one")
        self.assertEqual(self.w._reply_voice(m), "carlin")
        m["profile"] = "holocene-pm"
        self.assertEqual(self.w._reply_voice(m), "carlin")

    def test_cue_lock_reselects_on_next_stamp_and_changed_responder(self):
        m = self.memo(reply_stamp="one")
        self.assertEqual(self.w._cue_voice(m)["voice"], "carlin")
        old = dict(m["cue_voice_lock"])
        self.config("holocene-pm", "tts: {voice: walken}")
        m["reply_stamp"] = "two"
        self.assertEqual(self.w._cue_voice(m)["voice"], "walken")
        self.assertNotEqual(m["cue_voice_lock"]["lock_id"], old["lock_id"])
        self.assertIsNone(self.w._missing_voice(m, {**old, "cue_stamp": "one",
                                                   "cue_identity": old["identity"]}, cue=True))
        m["agent"] = "tile-b"
        self.assertEqual(self.w._cue_voice(m)["voice"], "brule")
        self.assertEqual(self.w._reply_voice(m), "brule")

    def test_gateway_confirmation_of_same_profile_and_registry_edits_do_not_mix_round(self):
        m = self.memo(command_id=None)
        self.assertEqual(self.w._cue_voice(m)["voice"], "carlin")
        self.config("holocene-pm", "tts: {voice: walken}")
        self.registry.write_text("agents: {tile-a: {profile_name: infra-pm}}")
        m.update(command_id="cmd", profile="holocene-pm", reply_stamp="one")
        self.assertEqual(self.w._reply_voice(m), "carlin")
        m.pop("profile")
        m["reply_stamp"] = "two"
        self.assertEqual(self.w._reply_voice(m), "brule")

    def test_registry_and_tile_replacement_with_preserved_mtime_invalidates_cache(self):
        self.assertEqual(self.choice()["voice"], "carlin")
        before = self.registry.stat()
        self.registry.write_text("agents: {tile-a: {profile_name: infra-pm}}")
        os.utime(self.registry, ns=(before.st_atime_ns, before.st_mtime_ns))
        self.assertEqual(self.choice()["voice"], "brule")
        self.desk.flag.path.write_text(json.dumps({"tiles": {"tile-a": {"voice": "rick"}}}))
        self.assertEqual(self.choice(car=True)["voice"], "brule")
        before = self.desk.flag.path.stat()
        self.desk.flag.path.write_text(json.dumps({"tiles": {"tile-a": {"voice": "walken"}}}))
        os.utime(self.desk.flag.path, ns=(before.st_atime_ns, before.st_mtime_ns))
        self.assertEqual(self.choice(car=True)["voice"], "brule")

    def test_cues_phrasebank_chunks_and_retries_share_assignment_until_next_round(self):
        m = self.memo()
        audio, engine, choice, banked = self.w._synth_cue(m, cv.HOLD_CUE_LINES[0], self.root, iw.CONVERSE_TTS_STEPS)
        self.assertEqual(choice["voice"], "carlin")
        self.config("holocene-pm", "tts: {voice: walken}")
        _, _, choice, banked = self.w._synth_cue(m, cv.HOLD_CUE_LINES[0], self.root, iw.CONVERSE_TTS_STEPS)
        self.assertTrue(banked)
        self.assertEqual(choice["voice"], "carlin")
        m["reply_stamp"] = "one"
        for chunk in ("chunk one", "chunk two", "joined reply", "retry"):
            self.w._synth(m, chunk, self.root)
        self.assertEqual({r[1] for r in self.renders}, {"carlin"})
        self.assertEqual(self.w._voice_fields(m), {"voice": "carlin"})
        m["reply_stamp"] = "two"
        self.assertEqual(self.w._reply_voice(m), "walken")

    def test_reply_lock_is_saved_before_render_and_rendered_flag_survives_resume(self):
        m = self.memo(reply_stamp="one")
        snapshots = []
        self.w.s.save.side_effect = lambda: snapshots.append(json.loads(json.dumps(m)))
        self.w._synth(m, "First.", self.root)
        self.assertEqual(snapshots[0]["voice_lock"]["voice"], "carlin")
        self.assertNotIn("rendered", snapshots[0]["voice_lock"])
        self.assertTrue(snapshots[-1]["voice_lock"]["rendered"])
        resumed = json.loads(json.dumps(snapshots[-1]))
        self.config("holocene-pm", "tts: {voice: brule}")
        self.assertEqual(self.w._reply_voice(resumed), "carlin")

    def test_progress_pin_is_ignored_for_assignment(self):
        m = self.memo()
        with patch.dict(os.environ, {"MEMO_PROGRESS_VOICE": "walken"}):
            _, _, choice, _ = self.w._synth_cue(m, "Working.", self.root, iw.PROGRESS_TTS_STEPS, progress=True)
        self.assertEqual((choice["voice"], choice["source"]), ("carlin", "inherited"))
        m["reply_stamp"] = "one"
        self.assertEqual(self.w._reply_voice(m), "carlin")

    def test_actual_narration_hold_prime_hold_run_and_final_use_responder_profile(self):
        self.registry.write_text("agents: {tile-a: {profile_name: infra-pm}, tile-b: {profile_name: infra-pm}}")
        m = self.memo(stage="await_agent", status="active", dispatched_ts=time.time() - 60)
        self.w.s.memos[m["key"]] = m
        self.w.fact_fast = Mock()
        job = {"key": m["key"], "mid": m["memo_id"], "agent": "tile-a", "cid": "cmd",
               "seq": 1, "n": 1, "spoken": "Working.", "line": "Working."}
        with patch.object(iw.mc_, "mc", return_value=SimpleNamespace(returncode=0)), \
                patch.object(iw.mc_, "probe_audio", return_value={"duration": 0.2}):
            self.w._narrate(job)
            self.w._hold_prime(m, cv.HOLD_CUE_LINES[0])
            self.w._hold_run(m, 2, cv.HOLD_CUE_LINES[0], "hold_cue", lambda mm: None, time.time(), "cmd")
        self.assertEqual(self.w.fact.call_args.args[2]["voice"], "brule")
        self.assertEqual(self.w.fact_fast.call_args.args[2]["voice"], "brule")
        self.assertIsNotNone(self.w.phrases.get(cv.HOLD_CUE_LINES[0], "brule", iw.CONVERSE_TTS_STEPS))
        m["reply_stamp"] = "one"
        self.w._synth(m, "Final.", self.root)
        self.assertEqual({r[1] for r in self.renders}, {"brule"})
        self.assertEqual(m["voice_lock"]["source"], "inherited")

    def test_missing_cue_voice_fallback_is_recorded_and_promoted_to_final(self):
        self.config("holocene-pm", "tts: {voice: ghost}")
        m = self.memo()
        _, _, choice, _ = self.w._synth_cue(m, "Working.", self.root, iw.PROGRESS_TTS_STEPS, progress=True)
        self.assertEqual((choice["voice"], choice["requested"], choice["source"]),
                         ("rick", "ghost", "emergency_fallback"))
        self.assertTrue(any(event == "voice_resolved" and data.get("fallback") == "voice_not_found"
                            for event, data in self.logs))
        m["reply_stamp"] = "one"
        self.assertEqual(self.w._reply_voice(m), "rick")
        self.assertEqual(m["voice_lock"]["requested"], "ghost")

    def test_unknown_progress_pin_does_not_affect_assignment(self):
        m = self.memo()
        with patch.dict(os.environ, {"MEMO_PROGRESS_VOICE": "ghost"}):
            _, _, choice, _ = self.w._synth_cue(m, "Working.", self.root, iw.PROGRESS_TTS_STEPS, progress=True)
        self.assertEqual((choice["voice"], choice["requested"], choice["fallback"]), ("carlin", "carlin", None))
        m["reply_stamp"] = "one"
        self.assertEqual(self.w._reply_voice(m), "carlin")

    def test_catalog_missing_voice_falls_back_before_any_synthesis(self):
        self.config("holocene-pm", "tts: {voice: ghost}")
        m = self.memo(reply_stamp="one")
        self.w._synth(m, "Final.", self.root)
        self.assertEqual(self.renders[0][1], "rick")
        self.assertEqual(self.w._voice_fields(m), {"voice": "rick", "voice_requested": "ghost",
                                                 "voice_fallback": "voice_not_found"})
        self.assertEqual(m["voice_lock"]["source"], "emergency_fallback")

    def test_synth_404_fallback_is_immediate_and_retained_without_catalog(self):
        self.catalog._list = []
        self.catalog._fetch = lambda timeout: []
        def missing(text, tmp, **kw):
            if kw.get("voice") == "carlin":
                raise iw.VoiceNotFound("tts", "voice_not_found", "not found", retryable=False)
            return self.fake_synth(text, tmp, **kw)
        m = self.memo(reply_stamp="one")
        with patch.object(iw, "synthesize", side_effect=missing) as synth:
            self.w._synth(m, "Final.", self.root)
            self.w._synth(m, "Retry.", self.root)
        self.assertEqual(synth.call_count, 3)
        self.assertEqual(m["voice_lock"]["requested"], "carlin")
        self.assertEqual(m["voice_lock"]["voice"], "rick")

    def test_voice_disappearing_after_first_chunk_never_mixes_rendered_identity(self):
        m = self.memo(reply_stamp="one")
        self.w._synth(m, "First.", self.root)
        with patch.object(iw, "synthesize", side_effect=iw.VoiceNotFound("tts", "voice_not_found", "gone",
                                                                      retryable=False)):
            with self.assertRaises(iw.VoiceNotFound):
                self.w._synth(m, "Second.", self.root)
            # A pre-upgrade, persisted partial reply has chunk history but no new `rendered` marker.
            m["voice_lock"].pop("rendered")
            m["voiced_n"] = 1
            with self.assertRaises(iw.VoiceNotFound):
                self.w._synth(m, "Legacy resume.", self.root)
        self.assertEqual(m["voice_lock"]["voice"], "carlin")

    def test_slow_lookup_rechecks_responder_stamp_and_generation(self):
        for cue in (False, True):
            for change in ("responder", "round", "generation"):
                with self.subTest(cue=cue, change=change):
                    self.config("holocene-pm", "tts: {voice: carlin}")
                    m = self.memo(reply_stamp="one")
                    entered, release = threading.Event(), threading.Event()
                    real, results, errors = self.w._voice_choice, [], []
                    def lookup(snapshot):
                        choice = real(snapshot)
                        if not entered.is_set():
                            entered.set()
                            self.assertTrue(release.wait(3))
                        return choice
                    def work():
                        try:
                            results.append(self.w._cue_voice(m)["voice"] if cue else self.w._reply_voice(m))
                        except BaseException as exc:
                            errors.append(exc)
                    with patch.object(self.w, "_voice_choice", side_effect=lookup):
                        thread = threading.Thread(target=work)
                        thread.start()
                        self.assertTrue(entered.wait(3))
                        # The mutex must remain available while profile/catalog I/O is blocked.
                        with self.w.mu:
                            if change == "responder":
                                m.update(agent="tile-b", command_id="cmd-b")
                                expected = "brule"
                            elif change == "round":
                                self.config("holocene-pm", "tts: {voice: walken}")
                                m["reply_stamp"] = "two"
                                expected = "walken"
                            else:
                                self.config("holocene-pm", "tts: {voice: walken}")
                                self.w._reply_voice(m)
                                expected = "walken"
                        release.set()
                        thread.join(4)
                    self.assertFalse(thread.is_alive())
                    self.assertEqual(errors, [])
                    self.assertEqual(results, [expected])
                    lock = m.get("voice_lock") or m["cue_voice_lock"]
                    self.assertEqual(lock["identity"], self.w._voice_identity(m))
                    self.assertEqual(lock["stamp"], m["reply_stamp"])
                    self.assertEqual(lock["voice"], expected)
                    if change == "generation":
                        self.assertNotIn("cue_voice_lock", m)

    def test_holoc66_responder_flip_at_every_seam_never_attaches_previous_voice(self):
        """HOLOC-66: tile-a/carlin -> tile-b/brule between the identity read and voice resolution (any seam, cue
        or reply). The committed lock must carry the responder identity/agent/voice captured under mu together."""
        def flip(m):
            with self.w.mu:
                m.update(agent="tile-b", command_id="cmd-b")

        for cue in (False, True):
            for seam in ("after_snapshot", "before_resolve", "after_resolve"):
                with self.subTest(cue=cue, seam=seam):
                    m = self.memo(reply_stamp="one")
                    real_snapshot, real_choice = self.w._voice_snapshot, self.w._voice_choice
                    asked, state = [], {"snap": 0, "flipped": False}

                    def snapshot(mm):
                        out = real_snapshot(mm)
                        state["snap"] += 1
                        if seam == "after_snapshot" and state["snap"] == 1:
                            flip(mm)  # memo mutates right after the identity read, before any resolver call
                        return out

                    def choice(snap, *a, **kw):
                        asked.append(snap.get("agent"))
                        if seam == "before_resolve" and not state["flipped"]:
                            state["flipped"] = True
                            flip(m)
                        out = real_choice(snap, *a, **kw)
                        if seam == "after_resolve" and not state["flipped"]:
                            state["flipped"] = True
                            flip(m)
                        return out

                    with patch.object(self.w, "_voice_snapshot", side_effect=snapshot), \
                            patch.object(self.w, "_voice_choice", side_effect=choice):
                        got = self.w._cue_voice(m) if cue else self.w._select_voice_lock(m, cue=False)
                    # the first resolution was for the identity read under mu (tile-a), never a fresh memo read,
                    # and it was discarded because the snapshot no longer matched; the committed one is tile-b's
                    self.assertEqual(asked[0], "tile-a")
                    self.assertEqual(asked[-1], "tile-b")
                    self.assertEqual(got["voice"], "brule")
                    lock = m["cue_voice_lock"] if cue else m["voice_lock"]
                    self.assertEqual(lock["voice"], "brule")
                    self.assertEqual(lock["agent"], "tile-b")
                    self.assertEqual(lock["identity"], ["cmd-b", "tile-b"])
                    self.assertEqual(lock["identity"], self.w._voice_identity(m))
                    self.assertEqual(lock["stamp"], "one")

    def test_identityless_resume_reselects_unrendered_but_refuses_partial_audio(self):
        old = {"stamp": "one", "voice": "carlin", "profile": "holocene-pm"}
        m = self.memo(agent="tile-b", reply_stamp="one", voice_lock=dict(old))
        self.assertEqual(self.w._reply_voice(m), "brule")
        for partial in ({"voiced_n": 1}, {"reply_up": {"rkey": "old"}}, {}):
            lock = {**old, **({"rendered": True} if not partial else {})}
            m = self.memo(agent="tile-b", reply_stamp="one", voice_lock=lock, **partial)
            with self.assertRaises(iw.StageError) as error:
                self.w._reply_voice(m)
            self.assertEqual(error.exception.code, "voice_lock_unbound")
            self.assertEqual(m["voice_lock"], lock)

    def test_cue_fallback_after_final_wins_never_creates_pending_rick(self):
        m = self.memo(reply_stamp="one")
        entered, release = threading.Event(), threading.Event()
        errors, results = [], []
        real = self.w._voice_choice
        def slow(snapshot):
            choice = real(snapshot)
            entered.set()
            self.assertTrue(release.wait(3))
            return choice
        def cue():
            try:
                results.append(self.w._synth_cue(m, "Working.", self.root, iw.PROGRESS_TTS_STEPS))
            except BaseException as exc:
                errors.append(exc)
        def missing(*a, **kw):
            raise iw.VoiceNotFound("tts", "voice_not_found", "fixture", retryable=False)
        with patch.object(self.w, "_voice_choice", side_effect=slow):
            thread = threading.Thread(target=cue)
            thread.start()
            self.assertTrue(entered.wait(3))
            with patch.object(self.w, "_voice_choice", side_effect=real):
                self.w._synth(m, "Final.", self.root)
            with patch.object(iw, "synthesize", side_effect=missing):
                release.set()
                thread.join(4)
        self.assertFalse(thread.is_alive())
        self.assertEqual(errors, [])
        self.assertEqual(results, [None])
        self.assertNotIn("cue_voice_lock", m)
        self.assertEqual(m["voice_lock"]["voice"], "carlin")
        self.assertEqual([r[1] for r in self.renders], ["carlin"])

    def test_responder_change_during_final_render_blocks_upload_entrypoint(self):
        m = self.memo(reply_stamp="2026-11-22T01:00:00Z", reply_text="Old reply.", status="active")
        entered, release = threading.Event(), threading.Event()
        errors = []
        def render(text, tmp, **kw):
            entered.set()
            self.assertTrue(release.wait(3))
            return self.fake_synth(text, tmp, **kw)
        def speak():
            try:
                self.w.step_speak(m)
            except BaseException as exc:
                errors.append(exc)
        with patch.object(iw, "synthesize", side_effect=render), patch.object(iw.mc_, "mc") as upload:
            thread = threading.Thread(target=speak)
            thread.start()
            self.assertTrue(entered.wait(3))
            with self.w.mu:
                m.update(agent="tile-b", command_id="cmd-b")
            release.set()
            thread.join(4)
            upload.assert_not_called()
        self.assertFalse(thread.is_alive())
        self.assertEqual(len(errors), 1)
        self.assertIsInstance(errors[0], iw.StageError)
        self.assertEqual(errors[0].code, "voice_round_changed")
        self.assertNotIn("rendered", m["voice_lock"])

    def test_path_swap_at_profile_read_is_refused_even_with_cached_config(self):
        self.assertEqual(self.choice()["voice"], "carlin")
        outside = self.root / "outside.yaml"
        outside.write_text("tts: {voice: walken}\nsecret: DO_NOT_LEAK_FIXTURE\n")
        path = self.profiles / "holocene-pm" / "config.yaml"
        original = self.cards.profile_config
        def swap(p):
            path.unlink()
            path.symlink_to(outside)
            return original(p)
        with patch.object(self.cards, "profile_config", side_effect=swap):
            result = self.choice()
        self.assertEqual(result["fallback"], "invalid_profile_path")
        self.assertEqual(result["voice"], "rick")
        self.assertNotIn("DO_NOT_LEAK_FIXTURE", json.dumps(result))

    def test_profile_dir_swap_after_dirfd_open_cannot_redirect_file_read(self):
        outside = self.root / "outside"
        outside.mkdir()
        (outside / "config.yaml").write_text("tts: {voice: walken}")
        profile = self.profiles / "holocene-pm"
        real = os.open
        def swapped(name, flags, *args, **kw):
            fd = real(name, flags, *args, **kw)
            if name == "holocene-pm":
                profile.rename(self.profiles / "held-profile")
                profile.symlink_to(outside)
            return fd
        with patch.object(cv.os, "open", side_effect=swapped):
            self.assertEqual(self.choice()["voice"], "carlin")
        self.assertEqual(self.choice()["fallback"], "invalid_profile_path")

    def test_profile_nonregular_and_oversize_are_bounded_fallback(self):
        path = self.profiles / "holocene-pm" / "config.yaml"
        path.unlink()
        os.mkfifo(path)
        self.assertEqual(self.choice()["fallback"], "profile_unreadable")
        path.unlink()
        path.write_bytes(b" " * (1024 * 1024 + 1))
        self.assertEqual(self.choice()["fallback"], "profile_unreadable")

    def test_builtin_voice_refuses_and_preserves_file(self):
        result = self.desk._builtin_tool("tile-a", cv.TOOL_VOICE, {"voice": "Rick"}, "test")
        self.assertFalse(result["ok"])
        self.assertIn("Flume", result["error"])
        self.assertFalse(self.desk.flag.path.exists())
        self.assertFalse(self.desk._builtin_tool("tile-a", cv.TOOL_VOICE, {"voice": "default"}, "test")["ok"])
        self.assertFalse(self.desk.flag.path.exists())

    def cli(self, value=None, clear=False):
        args = SimpleNamespace(agent="tile-a", value=value, clear=clear, by="test", json=True)
        env = {"MEMO_HERMES_PROFILES": str(self.profiles), "MEMO_AGENT_REGISTRY": str(self.registry)}
        with patch.object(cli.c, "STATE_DIR", self.root), patch.object(cli, "desk_env", return_value=env), \
                patch.object(cli, "vox_catalog", return_value=self.catalog.get()), \
                contextlib.redirect_stdout(io.StringIO()) as stdout:
            rc = cli.cmd_voice(args)
        return rc, json.loads(stdout.getvalue())

    def test_cli_read_only_and_refuses_set_clear(self):
        for value, clear in (("Rick", False), ("default", False), (None, True)):
            rc, result = self.cli(value, clear)
            self.assertEqual(rc, 3)
            self.assertIn("Flume", result["message"])
            self.assertFalse(self.desk.flag.path.exists())
        rc, result = self.cli()
        self.assertEqual(rc, 0)
        self.assertEqual((result["voice"], result["source"]), ("carlin", "inherited"))

    def test_diagnostic_tiles_show_ignored_legacy_and_emergency(self):
        self.desk.flag.path.write_text(json.dumps({"tiles": {"tile-b": {"voice": "rick"}}}))
        hb = self.desk.heartbeat(default_voice="rick")
        self.assertEqual(hb["tiles"]["tile-a"]["source"], "inherited")
        self.assertEqual(hb["tiles"]["tile-b"]["source"], "inherited")
        self.assertTrue(hb["tiles"]["tile-b"]["legacy_voice_present"])
        self.config("holocene-pm", "tts: {}")
        hb = self.desk.heartbeat(default_voice="rick")
        self.assertEqual(hb["tiles"]["tile-a"]["fallback"], "profile_voice_missing")
        with contextlib.redirect_stdout(io.StringIO()) as output:
            cli.print_tiles(self.desk, self.desk.settings())
        self.assertIn("emergency_fallback", output.getvalue())
        self.assertNotIn("car_override", output.getvalue())

    def test_diagnostics_share_known_missing_catalog_fallback(self):
        self.config("holocene-pm", "tts: {voice: ghost}")
        hb = self.desk.heartbeat(default_voice="rick")["tiles"]["tile-a"]
        rc, diagnostic = self.cli()
        self.assertEqual(rc, 0)
        for result in (hb, diagnostic):
            self.assertEqual((result["configured_voice"], result["requested"]), ("ghost", "ghost"))
            self.assertEqual((result["voice"], result["effective_voice"]), ("rick", "rick"))
            self.assertEqual((result["availability"], result["source"], result["fallback"]),
                             ("unavailable", "emergency_fallback", "voice_not_found"))

    def test_heartbeat_unknown_availability_never_fetches_even_for_many_agents(self):
        self.registry.write_text("agents:\n" + "".join(f"  tile-{i}: {{profile_name: holocene-pm}}\n" for i in range(46)))
        self.catalog._list = []
        with patch.object(self.catalog, "_fetch", side_effect=AssertionError("heartbeat network forbidden")) as fetch:
            tiles = self.desk.heartbeat(default_voice="rick")["tiles"]
        self.assertEqual(len(tiles), 46)
        fetch.assert_not_called()
        for result in tiles.values():
            self.assertEqual((result["configured_voice"], result["effective_voice"], result["availability"]),
                             ("carlin", None, "unknown"))

    def test_warmup_has_no_inline_io_and_only_one_failed_fetch_for_many_profiles(self):
        self.registry.write_text("agents:\n" + "".join(f"  tile-{i}: {{profile_name: holocene-pm}}\n" for i in range(46)))
        self.catalog._list = []
        targets = []
        class NeverRunThread:
            def __init__(self, target, **kw):
                targets.append(target)
            def start(self):
                pass
        self.w.phrases.warm = Mock(return_value=0)  # never execute its render callback
        with patch.object(self.catalog, "_fetch", side_effect=TimeoutError("catalog offline")) as fetch, \
                patch.object(iw.threading, "Thread", NeverRunThread):
            self.w.warm_phrases()
            fetch.assert_not_called()
            self.assertEqual(len(targets), 1)
            targets[0]()  # only collection; phrase rendering remains mocked
            self.assertEqual(fetch.call_count, 1)
            for _ in range(92):
                self.assertEqual(self.catalog.get(), [])
            self.assertEqual(fetch.call_count, 1, "failed empty catalog has a negative-cache interval")
        self.assertEqual(self.renders, [])

    def test_serialized_real_tts_gate_stale_cue_cannot_mutate_rendered_final(self):
        m = self.memo(stage="await_agent", status="active", dispatched_ts=time.time() - 60)
        self.w.s.memos[m["key"]] = m
        job = {"key": m["key"], "mid": m["memo_id"], "agent": "tile-a", "cid": "cmd",
               "seq": 1, "n": 1, "spoken": "Working.", "line": "Working."}
        gate = iw.TtsGate()
        first_done = threading.Event()
        calls, errors = [], []
        def http(req, **kw):
            if isinstance(req, str):
                return io.BytesIO(b"INERT FIXTURE NOT AUDIO " * 20)
            body = json.loads(req.data)
            calls.append((body["text"], body["voice"]))
            if body["text"] == "Working.":
                self.assertTrue(first_done.wait(3))
                raise urllib.error.HTTPError(req.full_url, 500, "fixture", {},
                                             io.BytesIO(b"voice 'carlin' not found"))
            return io.BytesIO(json.dumps({"audio_url": "http://fixture.invalid/inert", "engine": "voxcpm"}).encode())
        def guarded(fn):
            try:
                fn()
            except BaseException as exc:
                errors.append(exc)
        def first():
            with self.w.mu:
                m.update(stage="speak", reply_stamp="one")
            self.w._synth(m, "First reply chunk.", self.root)
            first_done.set()
        def queued(n):
            deadline = time.monotonic() + 3
            while gate.waiting() < n:
                self.assertLess(time.monotonic(), deadline)
                time.sleep(.001)
        with patch.object(iw, "TTS_GATE", gate), patch.object(iw, "synthesize", REAL_SYNTHESIZE), \
                patch("urllib.request.urlopen", side_effect=http):
            with gate.hold(iw.TtsGate.REPLY):
                cue = threading.Thread(target=lambda: guarded(lambda: self.w._narrate(job)))
                cue.start()
                queued(1)
                reply = threading.Thread(target=lambda: guarded(first))
                reply.start()
                queued(2)
            reply.join(4)
            cue.join(4)
            self.assertFalse(reply.is_alive() or cue.is_alive())
            self.assertEqual(errors, [])
            self.w._synth(m, "Second reply chunk.", self.root)
        self.assertEqual(calls, [("First reply chunk.", "carlin"), ("Working.", "carlin"),
                                 ("Second reply chunk.", "carlin")])
        self.assertEqual((m["voice_lock"]["voice"], m["voice_lock"]["source"]), ("carlin", "inherited"))
        self.assertTrue(m["voice_lock"]["rendered"])
        self.w.fact.assert_not_called()

    def test_stale_cue_cannot_mutate_new_unrendered_stamp_or_command(self):
        for command, stamp in (("cmd", "new-stamp"), ("new-command", None)):
            with self.subTest(command=command, stamp=stamp):
                m = self.memo(stage="await_agent", status="active", dispatched_ts=time.time() - 60)
                self.w.s.memos[m["key"]] = m
                entered, release = threading.Event(), threading.Event()
                errors = []
                job = {"key": m["key"], "mid": m["memo_id"], "agent": "tile-a", "cid": "cmd",
                       "seq": 1, "n": 1, "spoken": "Working.", "line": "Working."}
                def render(text, tmp, **kw):
                    entered.set()
                    self.assertTrue(release.wait(3))
                    raise iw.VoiceNotFound("tts", "voice_not_found", "fixture", retryable=False)
                def narrate():
                    try:
                        self.w._narrate(job)
                    except BaseException as exc:
                        errors.append(exc)
                with patch.object(iw, "synthesize", side_effect=render):
                    thread = threading.Thread(target=narrate)
                    thread.start()
                    self.assertTrue(entered.wait(3))
                    with self.w.mu:
                        m.pop("cue_voice_lock", None)
                        m.update(command_id=command, reply_stamp=stamp)
                        self.w._reply_voice(m)
                        before = dict(m["voice_lock"])
                    release.set()
                    thread.join(4)
                self.assertFalse(thread.is_alive())
                self.assertEqual(errors, [])
                self.assertEqual(m["voice_lock"], before)

    def test_heard_transcript_status_is_text_only_for_every_origin(self):
        for sender in ({"ok": True, "host": "car"}, {"ok": True, "host": "browser"}, {"ok": False}):
            with self.subTest(sender=sender):
                m = self.memo(stage="await_agent", status="active", transcript="Private transcript.", sender=sender)
                doc = iw.status_doc(m)
                self.assertEqual((doc["heard"], doc["heard_delivery"]), ("Private transcript.", "text_only"))
                self.assertIsNone(doc["spoken_key"])
                self.assertNotIn("heard_ack", doc)
        self.assertEqual(self.renders, [])

    def test_warmup_optout_skips_all_proactive_work_but_preserves_cache_and_reply_rendering(self):
        text = cv.HOLD_CUE_LINES[0]
        fixture = self.root / "cached-fixture.ogg"
        fixture.write_bytes(b"inert test fixture, not audio" * 20)
        self.w.phrases.put(text, "carlin", iw.CONVERSE_TTS_STEPS, fixture, "voxcpm")
        with patch.dict(os.environ, {"MEMO_PHRASEBANK_WARM": "0"}):
            with patch.object(iw.threading, "Thread", side_effect=AssertionError("no warmup thread")) as thread, \
                    patch.object(self.catalog, "get", side_effect=AssertionError("no warmup catalog read")) as catalog, \
                    patch.object(iw, "synthesize", side_effect=AssertionError("no proactive synthesis")) as synth:
                self.w.warm_phrases()
                thread.assert_not_called()
                catalog.assert_not_called()
                synth.assert_not_called()
            self.assertTrue(self.w.phrases.enabled)
            self.assertIsNotNone(self.w.phrases.get(text, "carlin", iw.CONVERSE_TTS_STEPS))
            memo = self.memo(reply_stamp="one")
            _, engine = self.w._synth(memo, text, self.root, steps=iw.CONVERSE_TTS_STEPS)
            self.assertEqual(engine, "phrasebank")
            self.assertEqual(self.renders, [])
            self.w._synth(memo, "User-requested uncached reply.", self.root)
            self.assertEqual(self.renders, [("User-requested uncached reply.", "carlin", None)])

    def test_warmup_default_and_explicit_enable_still_start_worker_without_running_render(self):
        for setting in (None, "1"):
            with self.subTest(setting=setting), patch.dict(os.environ):
                if setting is None:
                    os.environ.pop("MEMO_PHRASEBANK_WARM", None)
                else:
                    os.environ["MEMO_PHRASEBANK_WARM"] = setting
                with patch.object(iw.threading, "Thread") as thread, \
                        patch.object(iw, "synthesize", side_effect=AssertionError("worker not executed")) as synth:
                    self.w.warm_phrases()
                    thread.assert_called_once()
                    thread.return_value.start.assert_called_once()
                    synth.assert_not_called()

    def test_warmup_uses_profiles_not_an_unconditional_rick(self):
        self.w.phrases.warm = Mock(return_value=0)
        # Execute the warming closure synchronously; render callback must never be called.
        class InlineThread:
            def __init__(self, target, **kw):
                self.target = target
            def start(self):
                self.target()
        with patch.object(iw.threading, "Thread", InlineThread):
            self.w.warm_phrases()
        voices = [call.args[0] for call in self.w.phrases.warm.call_args_list]
        self.assertEqual(voices, [["carlin"], ["brule"]])
        self.assertEqual(self.renders, [])


class TranscriptOnlyPipeline(MemoHarness, unittest.TestCase):
    """Real transcribed/direct dispatch path preserves text but never queues transcript speech."""

    def test_direct_dispatch_preserves_private_transcript_without_audio_for_any_origin(self):
        self.w.status_writer = RecordingWriter()
        self.w.desk.env = {"MEMO_CONVERSE": "off"}
        with patch.object(iw, "synthesize", side_effect=AssertionError("private transcript must not be read back")) as synth, \
                patch.object(self.w.pools["narrate"], "submit", side_effect=AssertionError("no heard job")) as submit:
            for i, sender in enumerate(({"ok": True, "host": "car"}, {"ok": True, "host": "browser"}, {"ok": False})):
                key = self.upload(f"text-only-{i}")
                memo = self.transcribed(key, "Private transcript.")
                memo["sender"] = sender
                self.tick_until(lambda: memo["stage"] == "await_agent")
                doc = self.w.status_writer.last(iw.mc_.status_key_for(key))
                self.assertEqual((doc["heard"], doc["heard_delivery"]), ("Private transcript.", "text_only"))
                self.assertIsNone(doc["spoken_key"])
                self.assertEqual(self.of_type("narrated", key), [])
                self.assertEqual(self.of_type("transcribed", key)[0]["transcript_text"], "Private transcript.")
            synth.assert_not_called()
            submit.assert_not_called()


if __name__ == "__main__":
    unittest.main()
