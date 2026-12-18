"""Private synthetic proxy admission tests; no network or audio devices."""
import hashlib
import json
import unittest
import io
import tempfile
import threading
import time
from pathlib import Path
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
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'admission.sqlite'
        Admission.initialize(self.path, 'car', 'proxy')
        self.admission = Admission('car', 'proxy', lambda: self.raw, self.path, timeout=0.1)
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

    def emit(self, event=None):
        handler = object.__new__(up.Handler)
        handler.wfile = io.BytesIO()
        with mock.patch.object(up, 'AUDIO_ADMISSION', self.admission):
            handler._emit_event(event or self.event, 'id')
        return handler.wfile.getvalue().decode()

    def test_actual_final_handoff_positive_and_failure_no_cached_allow(self):
        self.assertIn('chunk_s3_key', self.emit())
        self.raw = None
        self.assertNotIn('chunk_s3_key', self.emit())
        self.raw = snapshot()
        self.assertIn('chunk_s3_key', self.emit())

    def test_final_read_not_previous_positive(self):
        self.assertTrue(self.admission.permits([(KEY, 'g1')]))
        self.raw = snapshot(2, False)
        self.assertNotIn('chunk_s3_key', self.emit())

    def test_restart_rejects_rollback_resurrection_and_metadata_rebinding(self):
        self.assertIn('chunk_s3_key', self.emit())
        self.raw = snapshot(2, False)
        self.assertNotIn('chunk_s3_key', self.emit())
        self.admission = Admission('car', 'proxy', lambda: self.raw, self.path)
        for raw in (snapshot(1), snapshot(3), snapshot(2)):
            self.raw = raw
            self.assertNotIn('chunk_s3_key', self.emit())
        self.raw = snapshot(3, True, 'g2')
        fresh = dict(self.event, audio_generations={'chunk_s3_key': 'g2'})
        self.assertIn('chunk_s3_key', self.emit(fresh))
        changed = json.loads(snapshot(4, True, 'g2')); changed['active'][0]['size'] += 1
        self.raw = json.dumps(changed).encode()
        self.assertNotIn('chunk_s3_key', self.emit(fresh))

    def test_missing_corrupt_or_wrong_scope_ledger_denies(self):
        self.path.unlink()
        self.assertNotIn('chunk_s3_key', self.emit())
        self.path.write_bytes(b'not a journal')
        self.assertNotIn('chunk_s3_key', self.emit())
        self.path.unlink(); Admission.initialize(self.path, 'other', 'proxy')
        self.assertNotIn('chunk_s3_key', self.emit())

    def test_hung_read_is_bounded_and_late_allow_cannot_deliver(self):
        entered, release = threading.Event(), threading.Event()
        def hung():
            entered.set(); release.wait(3); return snapshot()
        self.admission.source = hung
        start = time.monotonic()
        self.assertNotIn('chunk_s3_key', self.emit())
        self.assertLess(time.monotonic() - start, 0.5)
        self.assertTrue(entered.is_set())
        self.assertNotIn('chunk_s3_key', self.emit())
        release.set(); self.admission.worker.join(2)
        self.raw = snapshot(2, False); self.admission.source = lambda: self.raw
        self.assertNotIn('chunk_s3_key', self.emit())

    def test_timeout_in_durable_commit_does_not_authorize_late(self):
        import sqlite3
        db = sqlite3.connect(self.path); db.execute('BEGIN IMMEDIATE')
        try:
            self.assertNotIn('chunk_s3_key', self.emit())
        finally:
            db.rollback(); db.close()
        self.admission.worker.join(2)
        self.raw = snapshot(2, False)
        self.assertNotIn('chunk_s3_key', self.emit())

    def test_publish_captures_immutable_binding(self):
        hub = up.PushHub(); marker = hub.publish({'fact': 'received'})
        hub.publish(self.event)
        self.event['audio_generations']['chunk_s3_key'] = 'replacement'
        _, backlog = hub.subscribe(marker)
        self.assertEqual(backlog[0][1]['audio_generations']['chunk_s3_key'], 'g1')

    def test_strict_wire_and_request_binding(self):
        good = json.loads(snapshot())
        bad = []
        for mutate in (
            lambda x: x.update(revision=True),
            lambda x: x.update(revision=1.0),
            lambda x: x.update(revision=9007199254740992),
            lambda x: x.update(route_id='other'),
            lambda x: x.update(extra=1),
            lambda x: x['active'].append(x['active'][0]),
            lambda x: x['active'][0].update(published_at='2026-02-30T12:00:00Z'),
            lambda x: x['active'][0].update(key='replies/../a.ogg'),
            lambda x: x['active'][0].update(size=True),
        ):
            x = json.loads(json.dumps(good)); mutate(x); bad.append(json.dumps(x).encode())
        for raw in bad + [b'{"version":1,"version":1}', b'\xff', b'x' * (1024 * 1024 + 1)]:
            self.raw = raw
            self.assertNotIn('chunk_s3_key', self.emit())
        w = {'request_id': 'w1', 'channel': 'replies', 'key': KEY, 'generation': 'g1'}
        x = json.loads(snapshot(2, False)); x['withdrawals'] = [w]; self.raw = json.dumps(x).encode()
        self.assertNotIn('chunk_s3_key', self.emit())
        x['revision'] = 3; w['key'] = 'replies/other.ogg'; self.raw = json.dumps(x).encode()
        self.assertFalse(self.admission.permits([(KEY, 'g1')]))

    def test_serialization_before_final_read_cannot_reuse_allow(self):
        real = up.sse_frame
        def frame(*args):
            result = real(*args)
            if 'chunk_s3_key' in args[1]: self.raw = snapshot(2, False)
            return result
        with mock.patch.object(up, 'sse_frame', side_effect=frame):
            self.assertNotIn('chunk_s3_key', self.emit())

if __name__ == '__main__':
    unittest.main()
