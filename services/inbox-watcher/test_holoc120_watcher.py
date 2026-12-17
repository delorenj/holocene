"""Private, synthetic integration checks for the still incomplete source seam."""
import json
import sqlite3
import threading
import time
import unittest
from unittest.mock import Mock

import test_assigned_voices as fixtures
from test_inbox_watcher import iw
from withdrawal_authority import Authority
from withdrawal_coordinator import Coordinator


class ChunkIntegration(unittest.TestCase):
    setUp = fixtures.AssignedVoices.setUp
    config = fixtures.AssignedVoices.config
    fake_synth = fixtures.AssignedVoices.fake_synth
    memo = fixtures.AssignedVoices.memo

    def make(self, block=False, fail=False):
        authority = Authority.initialize(self.root / 'authority.sqlite')
        authority.add_route('car', kind='car')
        authority.add_enrollment('car', 'epoch', 'device')
        entered, release = threading.Event(), threading.Event()
        class Transport:
            def put(self, route, key, raw):
                self.raw = raw
                entered.set()
                if block and not release.wait(5):
                    raise RuntimeError('test timed out')
                if fail:
                    raise RuntimeError('injected put failure')
            def list(self, route, key):
                return [dict(key=key, size=len(self.raw), last_modified='2026-12-17T12:34:56.123456Z')]
            def get(self, route, key):
                return self.raw
        self.w.withdrawal_coordinator = Coordinator(authority, self.root, Transport())
        self.w.withdrawal_route = 'car'
        self.w.fact_fast = Mock()
        m = self.memo(reply_stamp='2026-11-22T01:00:00Z', reply_text='fixture',
                      received_ts=time.time(), status='active', stage='speak')
        owner = {}
        audio, engine = self.w._synth(m, 'hello', self.root, publication=owner)
        job = dict(i=1, n=2, text='hello', audio=audio, ckey='replies/example-c01.ogg',
                   rkey='replies/example.ogg', owner=owner, tts_s=.1, engine=engine, t_speak=time.time())
        return authority, m, job, entered, release

    def test_actual_chunk_records_raw_and_list(self):
        a, m, job, _, _ = self.make()
        self.w._publish_chunk(m, job)
        active = json.loads(a.snapshot('car', 'epoch', 'device'))['active']
        self.assertEqual(len(active), 1)
        self.assertEqual(active[0]['published_at'], '2026-12-17T12:34:56.123Z')
        self.assertEqual(m['voiced_keys']['1'], job['ckey'])
        self.assertIn(active[0]['generation'], m['authority_publications'])

    def test_blocked_put_does_not_hold_mu_and_cancel_never_announces(self):
        a, m, job, entered, release = self.make(block=True)
        errors = []
        def work():
            try:
                self.w._publish_chunk(m, job)
            except Exception as exc:
                errors.append(exc)
        thread = threading.Thread(target=work)
        thread.start()
        try:
            self.assertTrue(entered.wait(5))
            self.assertTrue(self.w.mu.acquire(timeout=2))
            try:
                m['status'] = iw.CANCELLED
            finally:
                self.w.mu.release()
        finally:
            release.set()
            thread.join(6)
        self.assertFalse(thread.is_alive())
        self.assertTrue(errors)
        self.assertEqual(json.loads(a.snapshot('car', 'epoch', 'device'))['active'], [])
        self.w.fact_fast.assert_not_called()
        with sqlite3.connect(a.path) as c:
            self.assertEqual(c.execute('SELECT state FROM publication_intents').fetchone()[0], 'cancelled')

    def test_failed_put_is_retained_after_reopen(self):
        a, m, job, _, _ = self.make(fail=True)
        with self.assertRaisesRegex(RuntimeError, 'injected'):
            self.w._publish_chunk(m, job)
        with sqlite3.connect(Authority(a.path).path) as c:
            self.assertEqual(c.execute('SELECT state FROM publication_intents').fetchone()[0], 'failed')
        with self.assertRaises(sqlite3.IntegrityError):
            self.w._publish_chunk(m, job)

    def test_other_publisher_fails_closed_when_configured(self):
        self.make()
        with self.assertRaisesRegex(RuntimeError, 'uncoordinated'):
            self.w._journal_audio_upload(['replies/other.ogg'])
