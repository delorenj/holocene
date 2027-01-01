"""Joined, private bridge tests: real producer, authority, coordinator and mc transport."""
import base64
import json
import os
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

import summary_bridge
import summary_bridge_fixture as fx
from device_registry import revoke_device
from withdrawal_authority import Authority, UnresolvedPublication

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

    def capture(self, source='source-1', **changes):
        return self.call('capture', **{**dict(pane=fx.PANE, source_revision=source, bearer=fx.BEARER), **changes})

    def publish(self, context, **changes):
        return self.call('publish', **{**dict(pane=fx.PANE, context=context, bearer=fx.BEARER, text='All of it.',
                                              audio_b64=base64.b64encode(OGG).decode(), attempt=NAME), **changes})

    def ready(self):
        return self.capture()['context']

    def contexts(self):
        with sqlite3.connect(self.a.path) as c:
            return c.execute('SELECT revision,binding FROM summary_contexts').fetchall()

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
        self.assertLessEqual(active['expires_at'], time.time() + 600)
        self.assertEqual((self.root / 'bucket' / generation['key']).read_bytes(), OGG)
        self.assertEqual(self.call('cancel', attempt=NAME), {'ok': True, 'state': 'cancelled'})
        self.assertEqual(fx.snapshot(self.a)['active'], [])

    def test_a_press_records_exactly_the_pane_and_the_bytes_read(self):
        self.assertEqual(self.capture(), {'ok': True, 'context': {'revision': 1, 'source_revision': 'source-1'}})
        (revision, binding), = self.contexts()
        self.assertEqual((revision, json.loads(binding)), (1, {**fx.PANE, 'source_revision': 'source-1'}))

    def test_publish_needs_this_press_and_invents_nothing(self):
        self.refused(self.publish({'revision': 1, 'source_revision': 'source-1'}), 'context')
        self.assertEqual(self.contexts(), [])
        context = self.ready()
        for change in (dict(revision=2), dict(source_revision='other'), dict(extra=1)):
            self.refused(self.publish({**context, **change}), 'context')
        for change in (dict(pid='101'), dict(process_start='4243'), dict(agent_session='other'),
                       dict(pane_id='1'), dict(pane_session='Other')):
            self.refused(self.publish(context, pane={**fx.PANE, **change}), 'context')
        self.assertEqual((self.attempts(), list((self.root / 'bucket').iterdir())), ([], []))

    def test_the_newest_press_wins_and_other_panes_are_untouched(self):
        other = {**fx.PANE, 'pane_id': '1'}
        kept = self.publish(self.capture(pane=other)['context'], pane=other, attempt='b' * 32)['generation']['generation_id']
        first = self.ready()
        replaced = self.publish(first)['generation']['generation_id']
        self.assertEqual({row['generation'] for row in fx.snapshot(self.a)['active']}, {kept, replaced})
        second = self.capture('source-2')['context']
        self.assertEqual(second['revision'], first['revision'] + 1)
        self.assertEqual([row['generation'] for row in fx.snapshot(self.a)['active']], [kept])
        self.assertEqual(self.publish(first, attempt='c' * 32), {'ok': False, 'reason': 'context'})
        self.assertTrue(self.publish(second, attempt='d' * 32)['ok'])

    def test_a_press_during_an_upload_waits_for_it_and_never_fences_the_route(self):
        first, second = self.ready(), []
        press = threading.Thread(target=lambda: second.append(self.capture('source-2')))
        def during_upload():
            press.start(); press.join(.3)
            self.assertTrue(press.is_alive())
            self.assertEqual([row[0] for row in self.contexts()], [1])
        self.mc.hook = during_upload
        self.assertTrue(self.publish(first)['ok'])
        press.join(10)
        self.assertEqual(second[0]['context'], {'revision': 2, 'source_revision': 'source-2'})
        snap = fx.snapshot(self.a)  # raises while any byte on the route is unaccounted for
        self.assertEqual((snap['active'], len(snap['withdrawals']), self.attempts()), ([], 1, ['stale']))

    def test_a_cancel_during_an_upload_waits_for_it_and_never_fences_the_route(self):
        context, answers = self.ready(), []
        cancel = threading.Thread(target=lambda: answers.append(self.call('cancel', attempt=NAME)))
        def during_upload():
            cancel.start(); cancel.join(.3)
            self.assertTrue(cancel.is_alive())
        self.mc.hook = during_upload
        self.assertTrue(self.publish(context)['ok'])
        cancel.join(10)
        self.assertEqual(answers, [{'ok': True, 'state': 'cancelled'}])
        snap = fx.snapshot(self.a)  # raises while any byte on the route is unaccounted for
        self.assertEqual((snap['active'], len(snap['withdrawals'])), ([], 1))

    def test_an_expired_clip_file_changes_nothing_in_the_journal(self):
        """HOLOC-155: the bucket deletes summary/ files after a day; ending a clip must not need its file."""
        for source, end in (('source-1', lambda: self.call('cancel', attempt=NAME)),
                            ('source-2', lambda: self.capture('source-3'))):
            with self.subTest(source):
                attempt = NAME if source == 'source-1' else 'b' * 32
                clip = self.publish(self.capture(source)['context'], attempt=attempt)['generation']
                (self.root / 'bucket' / clip['key']).unlink()
                self.assertTrue(end()['ok'])
                snap = fx.snapshot(self.a)
                withdrawal, = snap['withdrawals']
                self.assertEqual((snap['active'], withdrawal['generation']), ([], clip['generation_id']))
                self.a.receipt(fx.credential_identity(fx.REFERENCE),
                               dict(version='earshot-withdrawal.v1', route_id='car', enrollment_id='epoch-1',
                                    result='withdrawn', **withdrawal), installation='car-phone')
                self.assertEqual(fx.snapshot(self.a)['withdrawals'], [])
        self.assertTrue(self.publish(self.capture('source-4')['context'], attempt='c' * 32)['ok'])
        self.assertEqual(len(fx.snapshot(self.a)['active']), 1)

    def test_only_an_enrolled_device_can_replace_a_summary(self):
        self.publish(self.ready())
        self.assertEqual(self.capture('source-2', bearer='e' * 40), {'ok': False, 'reason': 'device'})
        self.assertEqual(self.capture('source-2', bearer=None), {'ok': False, 'reason': 'device'})
        self.assertEqual((len(fx.snapshot(self.a)['active']), [row[0] for row in self.contexts()]), (1, [1]))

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
        for value in ('0', '-1', '1.5', 'soon', '²', '299'):
            self.env = {**good, 'HOLOC_SUMMARY_LIFETIME_SECONDS': value}
            self.refused(self.capture(), 'configuration')
        self.env = {}
        self.refused(self.capture(), 'configuration')

    def test_an_unmigrated_journal_refuses(self):
        self.ready()
        with sqlite3.connect(self.a.path) as c:
            c.execute('PRAGMA user_version=3')
        self.assertEqual(self.capture(), {'ok': False, 'reason': 'context'})

    def test_a_failed_upload_is_refused_and_the_next_press_plays(self):
        other = {**fx.PANE, 'pane_id': '1'}
        playing = self.publish(self.capture(pane=other)['context'], pane=other, attempt='b' * 32)
        context = self.ready()
        def fail(): raise RuntimeError('private detail')
        self.mc.hook = fail
        self.assertEqual(self.publish(context), {'ok': False, 'reason': 'publication'})
        self.assertIn('failed', self.attempts())
        # The phone can still read the route: the other clip plays, and the lost one is withdrawn by name.
        snap = fx.snapshot(self.a)
        self.assertEqual([row['generation'] for row in snap['active']], [playing['generation']['generation_id']])
        self.assertEqual(len(snap['withdrawals']), 1)
        self.mc.hook = None
        again = self.publish(self.ready(), attempt='c' * 32)
        self.assertIn(again['generation']['generation_id'], [row['generation'] for row in fx.snapshot(self.a)['active']])

    def test_a_press_or_a_cancel_releases_what_a_killed_bridge_left(self):
        for heal in ('capture', 'cancel'):
            for started in (False, True):
                with self.subTest(heal=heal, started=started):
                    name = uuid.uuid4().hex
                    context = self.ready()
                    class Killed(BaseException): pass
                    def killed(*args, **kwargs): raise Killed()
                    # SIGKILL: no cleanup runs, and the kernel drops the locks.
                    with patch.object(summary_bridge.SummaryProducer, 'cancel', killed), \
                         patch.object(Authority, 'fail_publication', killed), \
                         patch.object(Authority, 'finish_publication' if started else 'admit_transport', killed):
                        self.mc.hook = killed  # only an admitted upload gets this far
                        with self.assertRaises(Killed):
                            self.publish(context, attempt=name)
                    self.mc.hook = None
                    with self.assertRaises(UnresolvedPublication):
                        fx.snapshot(self.a)
                    if heal == 'capture':
                        self.ready()
                    else:
                        self.assertTrue(self.call('cancel', attempt=name)['ok'])
                    self.assertEqual(fx.snapshot(self.a)['active'], [])

    def test_a_press_leaves_another_panes_running_upload_alone(self):
        other = {**fx.PANE, 'pane_id': '1'}
        theirs, mine = self.capture(pane=other)['context'], []
        self.mc.hook = lambda: mine.append(self.capture())  # presses while the other upload is in flight
        result = self.publish(theirs, pane=other)
        self.assertEqual((result['ok'], mine[0]['ok']), (True, True))
        self.assertEqual([row['generation'] for row in fx.snapshot(self.a)['active']], [result['generation']['generation_id']])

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
        child.stdin.write(json.dumps(dict(op='capture', pane=fx.PANE, source_revision='source-2', bearer=fx.BEARER)).encode()); child.stdin.close(); child.stdin = None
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
        for change in (dict(process_start=''), dict(pid=100), dict(extra='x')):
            self.refused(self.capture(pane={**fx.PANE, **change}), 'request')
        for source in (None, '', 7):
            self.refused(self.capture(source), 'request')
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
