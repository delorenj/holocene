"""HOLOC-78: explicit live car presence changes only car call policy, never reply ownership."""
import json
import socket
import threading
import time
import unittest
from unittest import mock

from test_upload_proxy import up, PUSH_MEMO, KEY

DEV = "00000000-0000-5000-8000-000000000078"
OTHER = "11111111-0000-5000-8000-000000000078"
RKEY = f"replies/2026/11/28/101500Z-holocene-pm-{PUSH_MEMO}.ogg"


class CarCallPolicy(unittest.TestCase):
    def setUp(self):
        self.p = up.Presence(grace_s=30)
        self.events = []
        self.presence = lambda now: up.car_presence(now, self.p)
        self.oc = up.OperatorCall(fresh_s=1000, now=100, presence=self.presence, notify=self.events.append)
        self.c = up.ReplyClaims(boot_at=0, quiet=self.oc.refuses, in_car=self.presence)
        self.oc.heartbeat("phone", "in_call", now=100)

    def test_invalid_provider_fields_never_exempt_claims_during_a_known_call(self):
        cases = [{"in_car": True}, {"in_car": "true"}, {"in_car": True, "car_device": "bad"},
                 {"in_car": True, "car_device": DEV, "car_since": "yesterday", "car_expires_at": 9999},
                 {"in_car": True, "car_device": DEV, "car_since": "1970-01-01T00:01:41Z", "car_expires_at": 101},
                 {"in_car": True, "car_device": DEV, "car_since": "1970-01-01T00:01:41Z", "car_expires_at": float("inf")},
                 {"in_car": True, "car_device": DEV, "car_since": "1970-01-01T00:01:41Z", "car_expires_at": True}]
        for ix, info in enumerate(cases):
            with self.subTest(info=info):
                claims = up.ReplyClaims(boot_at=0, quiet=self.oc.refuses, in_car=lambda now: info)
                self.assertTrue(claims.car(PUSH_MEMO, "hold", DEV, now=101 + ix)["on_call"])

    def test_only_a_validated_car_push_registration_counts(self):
        self.p.sent(PUSH_MEMO, DEV, "car")
        self.assertFalse(self.presence(101)["in_car"], "upload history is not presence")
        for device, host in [(DEV, "browser"), (OTHER, "phone"), ("bad", "car"),
                             (None, "car"), (DEV, None), (DEV + "\n", "car"), ([], "car"), (DEV, {})]:
            with self.subTest(device=device, host=host):
                self.p.opened(device, host, now=101)
                self.assertFalse(self.presence(102)["in_car"])
        self.p.opened(OTHER, "car", now=103)
        self.p.opened(DEV, "car", now=104)
        view = self.oc.check(105)
        self.assertEqual((view["in_car"], view["car_device"]), (True, DEV), "stable lexicographic car choice")
        self.assertEqual((view["on_call"], view["device"], view["since"]), (True, "phone", 100))
        self.assertEqual(view["car_since"], "1970-01-01T00:01:44Z")
        self.assertEqual(view["car_expires_at"], 104 + up.PUSH_MAX_AGE_S + 30)

    def test_car_hold_start_allowed_phone_take_held_and_arbiter_still_final(self):
        self.assertTrue(self.c.car(PUSH_MEMO, "hold", DEV, now=101)["on_call"])
        token = self.p.opened(DEV, "car", now=102)
        self.assertTrue(self.c.car(PUSH_MEMO, "hold", DEV, now=103)["ok"])
        self.assertTrue(self.c.car(PUSH_MEMO, "start", DEV, now=104)["ok"])
        self.assertTrue(self.c.take(PUSH_MEMO, now=105)["on_call"], "car never exempts phone")
        self.oc.heartbeat("phone", None, now=106)
        self.assertFalse(self.c.take(PUSH_MEMO, now=107)["ok"], "car start still owns reply after hang-up")
        # A different reply already taken by the phone stays final when the car is connected and the call starts.
        self.c.take(OTHER, now=108)
        self.oc.heartbeat("phone", "in_call", now=109)
        self.assertEqual(self.c.car(OTHER, "start", DEV, now=110)["owner"], "phone")
        self.assertFalse(self.c.car(OTHER, "start", DEV, now=111)["ok"])
        self.p.closed(DEV, now=112, stream=token)
        self.assertTrue(self.c.car(PUSH_MEMO, "hold", DEV, now=141.99)["ok"], "grace")
        self.assertTrue(self.c.car(PUSH_MEMO, "start", DEV, now=142)["on_call"], "at deadline holds again")

    def test_presence_only_transitions_reconnect_grace_and_max_stale_age(self):
        token = self.p.opened(DEV, "car", now=101)
        self.oc.check(101)
        self.p.closed(DEV, now=110, stream=token)
        self.oc.check(110)
        token = self.p.opened(DEV, "car", now=120)
        view = self.oc.check(120)
        self.assertEqual(view["car_since"], "1970-01-01T00:01:41Z", "reconnect within grace keeps since")
        # Even if a handler never closes (edge holds a dead connection), the helper stops on the original deadline.
        end = 120 + up.PUSH_MAX_AGE_S + 30
        self.assertTrue(self.oc.check(end)["in_car"])
        self.assertFalse(self.oc.check(end + .01)["in_car"])
        self.p.closed(DEV, now=end + 100, stream=token)
        view = self.oc.check(end + 100)
        self.assertEqual((view["in_car"], view["car_device"], view["car_since"], view["car_expires_at"]),
                         (False, None, None, None), "late close must not extend grace")
        self.assertTrue(view["on_call"], "same call throughout")
        self.p.opened(DEV, "car", now=end + 101)
        self.assertTrue(self.oc.check(end + 101)["in_car"])
        self.assertEqual([e["in_car"] for e in self.events], [False, True, True, True, False, True])
        self.assertTrue(all(e["on_call"] for e in self.events))

    def test_gate_off_and_stale_call_still_fail_open_without_car_presence(self):
        self.oc.gate = False
        self.assertTrue(self.c.car(PUSH_MEMO, "hold", DEV, now=101)["ok"])
        self.assertTrue(self.c.take(OTHER, now=102)["ok"])
        self.assertTrue(self.oc.check(103)["on_call"])
        self.oc.gate = True
        self.assertTrue(self.c.take(OTHER, now=1101)["ok"], "unknown/stale call remains fail-open")


class CarOperatorHttp(unittest.TestCase):
    def setUp(self):
        self.patches = [mock.patch.object(up, "PRESENCE", up.Presence(grace_s=.05)),
                        mock.patch.object(up, "PUSH", up.PushHub()),
                        mock.patch.object(up, "PUSH_MAX_AGE_S", .35),
                        mock.patch.object(up, "PUSH_HEARTBEAT_S", .02)]
        for p in self.patches:
            p.start()
            self.addCleanup(p.stop)
        p = mock.patch.object(up, "OPERATOR_CALL", up.OperatorCall(notify=up._publish_call))
        p.start()
        self.addCleanup(p.stop)
        up.PRESENCE.notify = lambda: up.OPERATOR_CALL.check()
        p = mock.patch.object(up, "CLAIMS", up.ReplyClaims(boot_at=0, quiet=up.OPERATOR_CALL.refuses, in_car=up.car_presence))
        p.start()
        self.addCleanup(p.stop)
        self.srv = up.ThreadedServer(("127.0.0.1", 0), up.Handler)
        self.port = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.addCleanup(self.srv.server_close)
        self.addCleanup(self.srv.shutdown)
        up.OPERATOR_CALL.heartbeat("phone", "in_call")

    def get(self):
        import urllib.request
        with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/upload/operator", timeout=2) as r:
            return json.loads(r.read())

    def stream(self, query="", after=None, ua="HoloceneAuto/fixture"):
        s = socket.create_connection(("127.0.0.1", self.port), timeout=2)
        s.sendall(f"GET /upload/events{query} HTTP/1.1\r\nHost: fixture\r\nUser-Agent: {ua}\r\n\r\n".encode())
        out = b""
        while True:
            part = s.recv(65536)
            if not part:
                break
            out += part
            if after and b"event: call\n" in out:
                after()
                after = None
        s.close()
        return [json.loads(b.split("data: ", 1)[1]) for b in out.decode().split("\n\n") if b.startswith("event: call\n")]

    def test_real_http_car_registration_claims_and_expiry_without_call_change(self):
        def check():
            v = self.get()
            self.assertEqual((v["on_call"], v["in_car"], v["device"], v["car_device"]), (True, True, "phone", DEV))
            code, ans = up.claim_request({"by": "car", "action": "hold", "reply_key": RKEY, "device": DEV})
            self.assertEqual((code, ans["ok"]), (200, True))
            self.assertTrue(up.claim_request({"by": "watcher", "action": "take", "reply_key": RKEY})[1]["on_call"])
        evs = self.stream(f"?device={DEV}&host=car", check)
        self.assertTrue(evs[0]["in_car"])
        time.sleep(.07)
        self.assertFalse(self.get()["in_car"])
        self.assertTrue(self.get()["on_call"])
        # A browser observer receives presence-only changes, including expiry, during an unchanged call.
        def connect_and_close():
            t = up.PRESENCE.opened(OTHER, "car")
            up.PRESENCE.closed(OTHER, stream=t)
        evs = self.stream(f"?device={DEV}&host=browser", connect_and_close)
        self.assertEqual([e["in_car"] for e in evs], [False, True, True, False])
        self.assertTrue(all(e["on_call"] for e in evs))

    def test_user_agent_never_substitutes_for_missing_or_invalid_host_device(self):
        for query in ["", f"?device={DEV}", f"?device={DEV}&host=phone", "?device=bad&host=car"]:
            with self.subTest(query=query):
                evs = self.stream(query)
                self.assertTrue(all(e["in_car"] is False for e in evs))
                self.assertFalse(self.get()["in_car"])
