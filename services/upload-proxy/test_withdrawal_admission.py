"""Private synthetic proxy admission tests; no network or audio devices."""
import hashlib
import json
import unittest
import io
from unittest import mock

import upload_proxy as up
from withdrawal_admission import Admission

KEY = 'replies/a.ogg'
RAW = b'synthetic audio'

def snapshot(revision=1, active=True, gen='g1'):
    item = {'channel': 'replies', 'key': KEY, 'generation': gen,
            'sha256': hashlib.sha256(RAW).hexdigest(), 'size': len(RAW),
            'published_at': '2026-12-17T12:00:00Z'}
    return json.dumps({'version': 'earshot-withdrawal.v1', 'route_id': 'car',
                       'enrollment_id': 'proxy', 'revision': revision,
                       'active': [item] if active else [],
                       'withdrawals': []}, separators=(',', ':')).encode()

class ProxyWithdrawal(unittest.TestCase):
    def setUp(self):
        self.raw = snapshot()
        self.admission = Admission('car', 'proxy', lambda: self.raw)
        self.event = {'fact': 'voiced', 'memo_id': 'm', 'chunk_s3_key': KEY,
                      'audio_generations': {'chunk_s3_key': 'g1'}}

    def test_default_and_legacy_fail_closed_but_status_survives(self):
        self.assertNotIn('chunk_s3_key', up.admitted_push_event(self.event))
        self.assertEqual(up.admitted_push_event({'fact': 'received'}), {'fact': 'received'})
        legacy = dict(self.event); legacy.pop('audio_generations')
        self.assertNotIn('chunk_s3_key', up.admitted_push_event(legacy, self.admission))

    def test_fresh_snapshot_withdrawal_and_key_replacement(self):
        self.assertEqual(up.admitted_push_event(self.event, self.admission), self.event)
        self.raw = snapshot(2, False)
        self.assertNotIn('chunk_s3_key', up.admitted_push_event(self.event, self.admission))
        self.raw = snapshot(3, True, 'g2')
        self.assertNotIn('chunk_s3_key', up.admitted_push_event(self.event, self.admission))
        fresh = dict(self.event, audio_generations={'chunk_s3_key': 'g2'})
        self.assertEqual(up.admitted_push_event(fresh, self.admission), fresh)
        self.raw = snapshot(1)
        self.assertNotIn('chunk_s3_key', up.admitted_push_event(fresh, self.admission))

    def test_indeterminate_and_bad_snapshots(self):
        for raw in (None, b'', b'{', b'{"version":1,"version":1}'):
            self.raw = raw
            self.assertNotIn('chunk_s3_key', up.admitted_push_event(self.event, self.admission))

    def test_handler_rechecks_replay_after_subscription(self):
        hub = up.PushHub()
        marker = hub.publish({'fact': 'received', 'memo_id': 'm'})
        hub.publish(self.event)
        real_subscribe = hub.subscribe
        def subscribe(last):
            answer = real_subscribe(last)
            self.raw = snapshot(2, False)
            return answer
        handler = object.__new__(up.Handler)
        handler.path = '/upload/events'
        handler.headers = {'Last-Event-ID': marker}
        handler.client_address = ('private', 0)
        handler.wfile = io.BytesIO()
        handler.send_response = lambda *_: None
        handler.send_header = lambda *_: None
        handler.end_headers = lambda: None
        with mock.patch.object(up, 'PUSH', hub), mock.patch.object(up, 'AUDIO_ADMISSION', self.admission), \
             mock.patch.object(hub, 'subscribe', side_effect=subscribe), mock.patch.object(up, 'PUSH_MAX_AGE_S', 0):
            handler._events()
        out = handler.wfile.getvalue().decode()
        self.assertIn('"fact":"voiced"', out)
        self.assertNotIn('chunk_s3_key', out)

    def test_wire_keeps_only_declared_bound_keys(self):
        env = {'type': 'bloodbank.audio.memo.voiced', 'data': {
            'memo_id': '12345678-1234-1234-1234-123456789012', 'chunk_s3_key': KEY,
            'audio_generations': {'chunk_s3_key': 'g1'}}}
        actual = up.push_event(env)
        self.assertEqual(actual['audio_generations'], {'chunk_s3_key': 'g1'})
        self.assertIn('chunk_s3_key', up.admitted_push_event(actual, self.admission))

if __name__ == '__main__':
    unittest.main()
