"""Joined, private bridge tests: real producer, authority, coordinator and mc transport."""
import base64
import json
import os
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

import summary_bridge
import summary_bridge_fixture as fx
from device_registry import revoke_device

HERE = Path(__file__).resolve().parent
OGG = b'OggS private fixture'
NAME = 'a' * 32


class BridgeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.a = fx.init(self.root)
        self.env = fx.environment(self.root)
        self.mc = fx.FakeMc(self.root)
        self.stopped = lambda: False

    def call(self, op, deliver=None, **fields):
        results = []
        summary_bridge.handle({'op': op, **fields}, self.env, mc=self.mc, bucket=fx.BUCKET,
                              deliver=deliver or results.append, reader=fx.reader, stopped=lambda: self.stopped())
        return results[0] if results else None

    def capture(self, **changes):
        return self.call('capture', pane={**fx.PANE, **changes})

    def publish(self, context, **changes):
        return self.call('publish', **{**dict(pane=fx.PANE, context=context, bearer=fx.BEARER, text='All of it.',
                                              audio_b64=base64.b64encode(OGG).decode(), attempt=NAME), **changes})

    def ready(self):
        fx.owner(self.a, 1, 'source-1')
        return self.capture()['context']

    def attempts(self):
        with sqlite3.connect(self.a.path) as c:
            return [row[0] for row in c.execute('SELECT state FROM summary_attempts')]

    def refused(self, result, reason):
        self.assertEqual(result, {'ok': False, 'reason': reason})
        self.assertEqual(fx.snapshot(self.a)['active'], [])

    def test_publishes_the_exact_generation_the_consumer_snapshot_admits(self):
        result = self.publish(self.ready())
        generation = result['generation']
        self.assertEqual(set(generation), {'generation_id', 'key', 'sha256', 'size', 'route_id', 'enrollment_id', 'revision'})
        snap = fx.snapshot(self.a)
        active, = snap['active']
        self.assertEqual((active['generation'], active['key'], active['sha256'], active['size']),
                         tuple(generation[k] for k in ('generation_id', 'key', 'sha256', 'size')))
        self.assertEqual((generation['route_id'], generation['enrollment_id']), (snap['route_id'], snap['enrollment_id']))
        self.assertLessEqual(generation['revision'], snap['revision'])
        self.assertLessEqual(active['expires_at'], time.time() + 120)
        self.assertEqual((self.root / 'bucket' / generation['key']).read_bytes(), OGG)
        self.assertEqual(self.call('cancel', attempt=NAME), {'ok': True, 'state': 'cancelled'})
        self.assertEqual(fx.snapshot(self.a)['active'], [])

    def test_without_an_owner_context_it_refuses_and_creates_nothing(self):
        self.refused(self.capture(), 'context')
        self.refused(self.publish({'revision': 0, 'source_revision': 'invented'}), 'context')
        with sqlite3.connect(self.a.path) as c:
            self.assertEqual(c.execute('SELECT count(*) FROM summary_contexts').fetchone(), (0,))

    def test_every_pane_fact_must_match_the_owner(self):
        self.ready()
        for change in (dict(pid='101'), dict(process_start='4243'), dict(agent_session='other'),
                       dict(pane_id='1'), dict(pane_session='Other')):
            self.refused(self.capture(**change), 'context')
        for bad in (dict(process_start=''), dict(pid=100), dict(extra='x')):
            self.refused(self.capture(**bad), 'request')

    def test_owner_advance_between_capture_and_publish_refuses_before_upload(self):
        context = self.ready()
        fx.owner(self.a, 2, 'source-2')
        self.refused(self.publish(context), 'context')
        self.assertEqual(self.attempts(), [])
        self.assertEqual(list((self.root / 'bucket').iterdir()), [])

    def test_owner_advance_during_upload_never_leaves_it_active(self):
        context = self.ready()
        self.mc.hook = lambda: fx.owner(self.a, 2, 'source-2')
        self.assertEqual(self.publish(context), {'ok': False, 'reason': 'publication'})
        self.assertEqual(self.attempts(), ['stale'])

    def test_unknown_revoked_or_unenrolled_devices_refuse(self):
        context = self.ready()
        self.refused(self.publish(context, bearer='e' * 40), 'device')
        self.refused(self.publish(context, bearer=None), 'device')
        self.env.pop('HOLOCENE_DEVICE_REGISTRY')
        self.refused(self.publish(context), 'device')
        self.env = fx.environment(self.root)
        with sqlite3.connect(self.a.path) as c:
            c.execute("UPDATE enrollments SET credential='another'")
        self.assertEqual(self.publish(context), {'ok': False, 'reason': 'device'})
        with sqlite3.connect(self.a.path) as c:
            c.execute('UPDATE enrollments SET credential=?', (fx.credential_identity(fx.REFERENCE),))
        revoke_device(self.root / 'devices.json', 'car-phone')
        self.refused(self.publish(context), 'device')
        self.assertEqual(self.attempts(), [])

    def test_configuration_has_no_defaults(self):
        self.ready()
        good = dict(self.env)
        for name in good:
            if name == 'HOLOCENE_DEVICE_REGISTRY': continue
            self.env = {k: v for k, v in good.items() if k != name}
            self.refused(self.capture(), 'configuration')
        for value in ('0', '-1', '1.5', 'soon', '²'):
            self.env = {**good, 'HOLOC_SUMMARY_LIFETIME_SECONDS': value}
            self.refused(self.capture(), 'configuration')
        self.env = {}
        self.refused(self.capture(), 'configuration')

    def test_an_unmigrated_journal_refuses(self):
        self.ready()
        with sqlite3.connect(self.a.path) as c:
            c.execute('PRAGMA user_version=3')
        self.assertEqual(self.capture(), {'ok': False, 'reason': 'context'})

    def test_upload_failure_is_refused_and_stays_fenced(self):
        context = self.ready()
        def fail(): raise RuntimeError('private detail')
        self.mc.hook = fail
        self.assertEqual(self.publish(context), {'ok': False, 'reason': 'publication'})
        self.assertEqual(self.attempts(), ['failed'])

    def test_timeout_before_upload_uploads_nothing(self):
        context = self.ready()
        self.stopped = lambda: True
        self.refused(self.publish(context), 'timeout')
        self.assertEqual(list((self.root / 'bucket').iterdir()), [])

    def test_undelivered_result_is_withdrawn(self):
        context = self.ready()
        def gone(result): raise BrokenPipeError()
        with self.assertRaises(BrokenPipeError):
            self.call('publish', deliver=gone, pane=fx.PANE, context=context, bearer=fx.BEARER, text='All of it.',
                      audio_b64=base64.b64encode(OGG).decode(), attempt=NAME)
        self.assertEqual(self.attempts(), ['cancelled'])
        self.assertEqual(fx.snapshot(self.a)['active'], [])

    def test_a_failed_withdrawal_is_uncertain_and_a_second_cancel_retires_it(self):
        context = self.ready()
        cancel, calls = summary_bridge.SummaryProducer.cancel, []
        def locked(producer, attempt):
            calls.append(attempt)
            raise sqlite3.OperationalError('database is locked')
        summary_bridge.SummaryProducer.cancel = locked
        self.addCleanup(setattr, summary_bridge.SummaryProducer, 'cancel', cancel)
        self.stopped = lambda: bool(self.a.publications('car')) and self.a.publications('car')[0]['state'] == 'active'
        self.assertEqual(self.publish(context), {'ok': False, 'reason': 'uncertain'})
        self.assertEqual((calls, len(fx.snapshot(self.a)['active'])), ([NAME], 1))
        summary_bridge.SummaryProducer.cancel = cancel
        self.assertEqual(self.call('cancel', attempt=NAME), {'ok': True, 'state': 'cancelled'})
        self.assertEqual(fx.snapshot(self.a)['active'], [])

    def test_a_reused_attempt_name_cannot_withdraw_the_original(self):
        context = self.ready()
        first = self.publish(context)
        self.assertEqual(self.publish(context), {'ok': False, 'reason': 'publication'})
        self.assertEqual([row['generation'] for row in fx.snapshot(self.a)['active']], [first['generation']['generation_id']])

    def test_a_blocked_capture_dies_on_sigterm(self):
        self.ready()
        holder = sqlite3.connect(self.a.path, isolation_level=None)
        self.addCleanup(holder.close)
        holder.execute('PRAGMA locking_mode=EXCLUSIVE'); holder.execute('BEGIN EXCLUSIVE')
        child = subprocess.Popen([sys.executable, '-B', str(HERE / 'summary_bridge_fixture.py'), 'bridge', str(self.root)],
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        child.stdin.write(json.dumps(dict(op='capture', pane=fx.PANE)).encode()); child.stdin.close(); child.stdin = None
        with self.assertRaises(subprocess.TimeoutExpired):
            child.wait(1.5)  # blocked on the journal
        started = time.monotonic()
        child.terminate()
        self.assertEqual(child.communicate(timeout=20), (b'', b''))
        self.assertLess(time.monotonic() - started, 1)
        self.assertEqual(child.returncode, -signal.SIGTERM)

    def test_malformed_requests_refuse(self):
        context = self.ready()
        self.refused(self.publish(context, audio_b64='not base64!'), 'request')
        self.refused(self.publish(context, audio_b64=''), 'publication')
        self.refused(self.publish(context, text=None), 'publication')
        for name in (None, 'short', 'A' * 32):
            self.refused(self.publish(context, attempt=name), 'request')
        self.refused(self.call('other'), 'request')
        self.refused(self.call('cancel', attempt='0' * 32), 'uncertain')

    def test_real_process_finishes_a_terminated_upload_then_withdraws_it(self):
        context = self.ready()
        (self.root / 'stall').write_text('1')
        request = json.dumps(dict(op='publish', pane=fx.PANE, context=context, bearer=fx.BEARER, text='Private words.',
                                  attempt=NAME, audio_b64=base64.b64encode(OGG).decode())).encode()
        child = subprocess.Popen([sys.executable, '-B', str(HERE / 'summary_bridge_fixture.py'), 'bridge', str(self.root)],
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        child.stdin.write(request); child.stdin.close(); child.stdin = None
        until = time.monotonic() + 20
        while not (self.root / 'uploading').exists() and time.monotonic() < until: time.sleep(.01)
        os.kill(child.pid, signal.SIGTERM)
        out, err = child.communicate(timeout=20)
        self.assertEqual((json.loads(out), err, child.returncode), ({'ok': False, 'reason': 'timeout'}, b'', 0))
        self.assertEqual(self.attempts(), ['cancelled'])
        snap = fx.snapshot(self.a)  # not fenced: every byte is accounted for
        self.assertEqual((snap['active'], len(snap['withdrawals'])), ([], 1))

    def test_real_process_rejects_garbage_without_echoing_it(self):
        for raw in (b'', b'{"bearer":"private', b'[]', b'\xff'):
            done = subprocess.run([sys.executable, '-B', str(HERE / 'summary_bridge_fixture.py'), 'bridge', str(self.root)],
                                  input=raw, capture_output=True, timeout=20)
            self.assertEqual((json.loads(done.stdout), done.stderr), ({'ok': False, 'reason': 'request'}, b''))


if __name__ == '__main__':
    unittest.main()
