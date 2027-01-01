"""A spoken answer from the car (HOLOC-97) through the real watcher: words in the local spool, never an object in the
bucket. Every external hop is the fake of test_inbox_watcher; anything that asks the bucket about the answer fails."""
import contextlib
import io
import json
import os
import time
import unittest
import unittest.mock
import uuid
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

from test_converse import decision
from test_converse_pipeline import ConverseHarness, DEVICE
from test_inbox_watcher import hermes_session, iw, journal, mc_

import auto_reply_bridge as bridge  # noqa: E402
import memo_trace as mt  # noqa: E402

AGENT = "holocene-pm"
SCHEMAS = Path.home() / "code/33GOD/bloodbank/schemas/bloodbank/audio"


class TextMemos(ConverseHarness, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.flag(mode="off", agents=AGENT, routes=self.routes)
        real = mc_.s3_stat

        def no_object(name):
            def refuse(key, *a, **k):
                raise AssertionError(f"{name} asked the bucket about a spoken answer: {key}")
            return refuse
        for name in ("s3_sender",):
            p = unittest.mock.patch.object(mc_, name, side_effect=no_object(name))
            p.start()
            self.addCleanup(p.stop)
        p = unittest.mock.patch.object(mc_, "s3_stat", side_effect=lambda key, *a, **k:
                                       no_object("s3_stat")(key) if key.startswith("inbox/") else real(key, *a, **k))
        p.start()
        self.addCleanup(p.stop)
        p = unittest.mock.patch.object(iw.Watcher, "_transcribe_work", side_effect=AssertionError("Whisper ran on words"))
        p.start()
        self.addCleanup(p.stop)

    def answer(self, text="Yes, ship option two", age_s=0.0):
        """An admitted answer to a reply this watcher spoke. Returns (the request, the admission's body)."""
        now = time.time()
        mid = str(uuid.uuid4())
        reply = f"replies/{datetime.fromtimestamp(now, timezone.utc):%Y/%m/%d/%H%M%S}Z-{AGENT}-{mid}.ogg"
        old = f"inbox/{AGENT}/2026/10/19/asked-{mid}.ogg"
        self.state.memos[old] = {"memo_id": mid, "key": old, "agent": AGENT, "status": "done", "stage": "done", "attempts": {},
                                 "next_at": 0.0, "reply_key": reply, "reply_text": "Option one, or option two?", "reply_chunks": 1}
        self.state.save()
        request = {"v": 1, "request_id": str(uuid.uuid4()), "memo_id": mid, "reply_key": reply, "device": DEVICE,
                   "text": text, "spoken_at": int(now * 1000)}
        status, body = bridge.admit(request, self.state.dir)
        self.assertEqual((status, body["status"]), (202, "accepted"))
        if age_s:
            path = self.state.dir / "text-memos" / (request["request_id"] + ".json")
            record = json.loads(path.read_text())
            record["request"]["spoken_at"] -= int(age_s * 1000)
            path.write_text(json.dumps(record))
        return request, body

    def test_one_answer_is_one_command_even_across_repeats_and_a_restart(self):
        request, body = self.answer()
        self.assertEqual(bridge.admit(request, self.state.dir)[1]["status"], "duplicate")
        self.w.discover_text_memos()
        self.state.save()
        self.state = iw.State(self.state.dir)  # the watcher restarts between intake and dispatch
        self.w = iw.Watcher(self.state)
        m = self.state.memos[body["key"]]
        self.w.discover_text_memos()
        self.tick_until(lambda: m["stage"] == "await_agent")
        (_, cmd), = self.cmds(body["key"])
        prompt = json.dumps(cmd["data"])
        self.assertIn("Yes, ship option two", prompt)
        self.assertIn("Option one, or option two?", prompt)
        self.assertEqual(cmd["data"]["target_agent_id"], AGENT)
        journal(m["command_id"], AGENT)
        hermes_session(AGENT, m["memo_id"], "Shipping option two.", prompt=m["prompt"], ts=time.time())
        self.tick_until(lambda: m["status"] in ("done", "failed"))
        self.assertEqual(m["status"], "done")
        self.w.discover_text_memos()
        self.ticks()
        self.assertEqual(len(self.cmds(body["key"])), 1)

    def test_the_words_stay_out_of_the_service_log(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            _, body = self.answer("the gate code is 4417")
            self.w.discover_text_memos()
            m = self.state.memos[body["key"]]
            self.tick_until(lambda: m["stage"] == "await_agent")
        self.assertIn("transcribed", out.getvalue())
        self.assertNotIn("4417", out.getvalue())

    def test_the_fast_desk_takes_it_like_any_car_memo(self):
        self.flag(mode="on", agents=AGENT, routes=self.routes)
        self.hyper.decision = decision(say="Option two it is.")
        _, body = self.answer()
        self.w.discover_text_memos()
        m = self.state.memos[body["key"]]
        self.tick_until(lambda: m["status"] in ("done", "failed"))
        self.assertEqual((m["status"], self.cmds(body["key"])), ("done", []))
        self.assertEqual(self.of_type("routed", body["key"])[0]["heard_text"], "Yes, ship option two")
        self.assertEqual(self.sess()["device"], DEVICE)

    def test_an_answer_found_a_day_late_is_skipped_not_sent(self):
        _, body = self.answer(age_s=25 * 3600)
        self.w.discover_text_memos()
        self.ticks()
        m = self.state.memos[body["key"]]
        self.assertEqual((m["status"], m["failed_code"]), ("skipped", "too_old"))
        self.assertEqual(self.cmds(body["key"]), [])
        self.assertEqual([f["error_code"] for f in self.of_type("failed", body["key"])], ["too_old"])

    def test_words_that_are_gone_fail_once(self):
        request, body = self.answer()
        self.w.discover_text_memos()
        os.unlink(self.state.dir / "text-memos" / (request["request_id"] + ".json"))
        m = self.state.memos[body["key"]]
        self.tick_until(lambda: m["status"] == "failed")
        self.assertEqual(m["failed_code"], "text_spool_unavailable")
        self.assertEqual([f["retryable"] for f in self.of_type("failed", body["key"])], [False])
        self.assertEqual(self.cmds(body["key"]), [])

    def test_a_recording_keeps_its_prompt_and_gets_no_answer_note(self):
        key = self.upload("plain-recording")
        m = self.transcribed(key, "Yes, ship option two")
        self.assertEqual(m["prompt"], iw.build_prompt("Yes, ship option two"))

    def test_the_trace_tools_know_an_answer_has_no_recording(self):
        _, body = self.answer()
        self.w.discover_text_memos()
        self.state.save()
        with unittest.mock.patch.object(mc_, "STATE_DIR", self.state.dir), \
                unittest.mock.patch.object(mc_, "s3_list_inbox", return_value=[]), \
                unittest.mock.patch.object(mc_, "candystore_events", return_value=[]), \
                unittest.mock.patch.object(mt, "upload_log_line", side_effect=AssertionError("looked for an upload")):
            for name in (body["key"], body["memo_id"], body["memo_id"][:8], "latest"):
                self.assertEqual(mt.resolve_key(name), body["key"])
            hops, ctx = mt.build(body["key"])
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                mt.cmd_list(SimpleNamespace(n=5))
        names = {h.name: h for h in hops}
        self.assertEqual(names["spoken_answer"].status, mt.OK)
        self.assertNotIn("s3_object", names)
        self.assertNotIn("upload_proxy_log", names)
        self.assertNotIn("STOPPED AT s3_object", mt.verdict(hops, ctx)[0])
        self.assertIn(body["memo_id"][:8], out.getvalue())

    def test_its_facts_match_the_bus_contract(self):
        try:
            import jsonschema
        except ImportError:
            self.skipTest("no jsonschema")
        if not SCHEMAS.is_dir():
            self.skipTest("no bloodbank checkout")
        _, body = self.answer()
        self.w.discover_text_memos()
        m = self.state.memos[body["key"]]
        self.tick_until(lambda: m["stage"] == "await_agent")
        for action in ("received", "transcribed", "dispatched"):
            data, = self.of_type(action, body["key"])
            schema = json.loads((SCHEMAS / f"memo.{action}.json").read_text())["properties"]["data"]
            jsonschema.validate(data, schema)


if __name__ == "__main__":
    unittest.main()
