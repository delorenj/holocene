"""HOLOC-78: car-only output uses proxy presence; phone retry remains on the ordinary call hold."""
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

import test_inbox_watcher as fixtures
from test_inbox_watcher import iw, progress_fact, BUCKET_DIR
from test_hold_cue import HoldHarness


def car_info(**overrides):
    return {"on_call": True, "gate": True, "in_car": True, "car_device": "car-device-0078",
            "car_since": "2026-01-01T00:00:00Z", "car_expires_at": time.time() + 200, **overrides}


class CarPresencePolicy(unittest.TestCase):
    def setUp(self):
        self.addCleanup(iw._CALL.update, at=None, state={"on_call": False}, err=None)
        iw._CALL.update(at=None, state={"on_call": False}, err=None)

    def test_car_only_exception_phone_still_holds_and_last_moment_drop_refuses(self):
        with mock.patch.object(iw, "call_state", return_value=car_info()):
            self.assertFalse(iw.on_call(car=True))
            self.assertTrue(iw.on_call(), "phone never takes the exception")
            with self.assertRaises(iw.OperatorOnCall), mock.patch.object(iw.mc_, "mc", side_effect=AssertionError("no phone copy")):
                iw.mirror_to_earshot(Path("/dev/null"), datetime.now(timezone.utc), "a", "m", "k")

    def test_missing_malformed_and_expired_presence_preserves_the_known_call(self):
        cases = [{}, {"in_car": "true"}, {"car_device": None}, {"car_device": "car-device-0078\n"},
                 {"car_since": "yesterday"}, {"car_since": "2026-01-01"}, {"car_expires_at": None},
                 {"car_expires_at": True}, {"car_expires_at": "9999999999"}, {"car_expires_at": float("inf")},
                 {"car_expires_at": time.time() - 1}]
        for extra in cases:
            ans = car_info(**extra) if extra else {"on_call": True}
            with self.subTest(extra=extra), mock.patch.object(iw, "call_state", return_value=ans):
                self.assertTrue(iw.on_call(car=True))

    def test_presence_only_changes_refresh_cached_state_and_both_gate_off_switches_work(self):
        with mock.patch.object(iw, "call_state", side_effect=[car_info(in_car=False), car_info(), car_info(in_car=False), car_info()]):
            self.assertTrue(iw.on_call(car=True))
            self.assertFalse(iw.on_call(car=True))
            self.assertTrue(iw.on_call(car=True))
            self.assertFalse(iw.on_call(car=True))
        iw._CALL.update(at=None)
        with mock.patch.object(iw, "CALL_GATE", True), mock.patch.object(iw, "fetch_operator", return_value=car_info()):
            self.assertFalse(iw.on_call(car=True))
            self.assertFalse(iw.on_call(car=True, cached=True))
        with mock.patch.object(iw, "call_state", return_value=car_info()):
            self.assertTrue(iw.on_call())
        for local, remote in [(False, True), (True, False)]:
            iw._CALL.update(at=None)
            with mock.patch.object(iw, "CALL_GATE", local), mock.patch.object(iw, "fetch_operator", return_value=car_info(gate=remote)):
                self.assertFalse(iw.on_call())
                self.assertFalse(iw.on_call(car=True))
        # A lock-held stale cache follows the existing call fail-open, not a new car guess.
        iw._CALL.update(at=time.monotonic() - iw.CALL_CACHED_MAX_S - 1, state=car_info())
        self.assertFalse(iw.on_call(cached=True, car=True))
        self.assertFalse(iw.on_call(cached=True))

    def test_phone_decision_defers_despite_live_car_presence(self):
        em = fixtures.EarshotMirror()
        with mock.patch.object(iw, "call_state", return_value=car_info()):
            result, seen, _ = em.decide(lambda b: {"car": None, "car_holds": False, "sender_host": "car"})
        self.assertEqual(result, ("on_call", "on_call"))
        self.assertFalse(any(b.get("action") == "take" for b in seen))


class CarNarration(fixtures.MemoHarness, unittest.TestCase):
    working = fixtures.CarStatus.working
    wait_narration = fixtures.CarStatus.wait_narration

    def setUp(self):
        super().setUp()
        self.w.status_writer = fixtures.RecordingWriter()
        self.events = []
        p = mock.patch.object(fixtures.mc_, "progress_events", side_effect=lambda mid, limit=200: list(self.events))
        p.start()
        self.addCleanup(p.stop)

    def test_live_car_progress_and_oneoff_narration_survive_call_then_expiry_drops_next_line(self):
        key, m = self.working("holoc78-progress")
        state = car_info()
        with mock.patch.object(iw, "call_state", side_effect=lambda cached=False: dict(state)):
            self.events = [progress_fact(m["command_id"], 1, "Car is still working.")]
            self.w.poll_progress()
            self.wait_narration()
            self.assertEqual(len(self.of_type("narrated", key)), 1)
            m["narr_last_ts"] = 0
            with self.w.mu:
                self.w.narrate_line(m, "Still working.", "detached")
            self.wait_narration()
            self.assertEqual(len(self.of_type("narrated", key)), 2)
            state["car_expires_at"] = time.time() - 1
            m["narr_last_ts"] = 0
            self.events.append(progress_fact(m["command_id"], 2, "No longer in car."))
            self.w.poll_progress()
            self.wait_narration()
            self.assertEqual(len(self.of_type("narrated", key)), 2, "expiry during same call drops narration")
        for d in self.of_type("narrated", key):
            (BUCKET_DIR / d["progress_s3_key"]).unlink(missing_ok=True)


class CarCues(HoldHarness, unittest.TestCase):
    def test_live_car_keeps_slow_desk_cues_and_keepalive_then_presence_loss_drops(self):
        state = car_info()
        with mock.patch.object(iw, "call_state", side_effect=lambda cached=False: dict(state)):
            self.fall_through()
            key, m = self.say("What's Holocene working on?")
            self.wait_for(lambda: len(self.holds(key)) >= 2, "car cues during call")
            before = len(self.holds(key))
            self.assertEqual(self.dropped(), [])
            m["dispatched_ts"] = time.time() - iw.HOLD_FALL_FIRST_S - 1
            self.w.poll_progress()
            self.wait_for(lambda: len(self.holds(key)) == before + 1, "keepalive during call")
            state["in_car"] = False
            m["hold_ka"]["last"] = time.time() - iw.HOLD_FALL_GAP_S - 1
            self.w.poll_progress()
            self.assertEqual(len(self.holds(key)), before + 1)
            # The queued next cue cannot claim a render slot once presence is gone.
            self.assertIsNone(self.w._hold_claim(m, lambda mm: None))


class CarPhoneRetry(fixtures.MemoHarness, unittest.TestCase):
    memo_name = "holoc78-phone"
    reply_ready = fixtures.PhoneRetryOnCall.reply_ready
    deferred = fixtures.PhoneRetryOnCall.deferred
    settle = fixtures.PhoneRetryOnCall.settle
    ekey = fixtures.PhoneRetryOnCall.ekey

    def tearDown(self):
        # Own only the patches created by deferred(); nested per-test overrides must exit first.
        for p in reversed(getattr(self, "patches", [])):
            p.stop()
        self.patches = []
        super().tearDown()

    def test_phone_retry_waits_without_take_or_budget_spend_even_when_car_is_live(self):
        world = {}
        key, m = self.deferred(self.memo_name, world)
        with mock.patch.object(iw, "call_state", side_effect=lambda cached=False: car_info(on_call=world["call"])):
            r = m["phone_retry"]
            before = r["deadline_ts"]
            self.ticks(3)
            self.assertNotIn("take", self.world["calls"])
            self.assertEqual(r["rounds"], 0)
            self.assertGreaterEqual(r["deadline_ts"], before)
            self.assertFalse((BUCKET_DIR / self.ekey(m)).exists())
            self.world["call"] = False
            self.settle(m, key)
            self.assertEqual(r["outcome"], "phone_dropped")
            self.keys.append(m["earshot_key"])


class CarRetryLifecycle(unittest.TestCase):
    def test_car_retry_restores_call_helpers_before_the_original_cache_tests(self):
        names = ("call_state", "claim_call", "on_call")
        originals = {name: getattr(iw, name) for name in names}
        for name, original in originals.items():
            self.assertNotIsInstance(original, mock.Mock, f"{name} was already patched before the lifecycle check")
        retry = CarPhoneRetry("test_phone_retry_waits_without_take_or_budget_spend_even_when_car_is_live")
        retry.memo_name = "holoc78-phone-lifecycle"
        suite = unittest.TestSuite([
            retry,
            fixtures.OperatorCallState("test_a_call_is_read_cached_and_a_lock_held_read_never_fetches"),
            fixtures.OperatorCallState("test_a_proxy_that_cannot_be_asked_is_not_a_call_and_is_asked_once_per_cache_window"),
        ])
        result = unittest.TestResult()
        suite.run(result)
        for name, original in originals.items():
            self.assertIs(getattr(iw, name), original, f"{name} leaked out of the car retry fixture")
        self.assertEqual(result.testsRun, 3)
        self.assertEqual(result.failures + result.errors, [])
