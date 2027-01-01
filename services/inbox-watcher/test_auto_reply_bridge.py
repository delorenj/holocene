import concurrent.futures
import json
import tempfile
import time
import unittest
import uuid
from datetime import datetime, timezone
from pathlib import Path

import auto_reply_bridge as bridge
import inbox_watcher as watcher
from unittest.mock import Mock
import os


class AdmissionTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.now = int(time.time() * 1000)
        self.mid = str(uuid.uuid4())
        stamp = datetime.fromtimestamp(self.now / 1000, timezone.utc)
        self.reply = f'replies/{stamp:%Y/%m/%d/%H%M%S}Z-agent-{self.mid}.ogg'
        self.memo = {'memo_id': self.mid, 'agent': 'agent', 'reply_key': self.reply, 'reply_text': 'Choose option two', 'reply_chunks': 2}
        (self.root / 'state.json').write_text(json.dumps({'memos': {'x': self.memo}}))
        self.request = {'v': 1, 'request_id': str(uuid.uuid4()), 'memo_id': self.mid, 'reply_key': self.reply, 'device': 'test', 'text': 'yes', 'spoken_at': self.now}

    def admit(self, request, now=None):
        return bridge.admit(request, self.root, now=self.now if now is None else now, route=lambda _: {'ok': True})

    def test_duplicate_conflict_and_expiry(self):
        self.assertEqual(self.admit(self.request)[1]['status'], 'accepted')
        self.assertEqual(self.admit(self.request, self.now + 1_000_000)[1]['status'], 'duplicate')
        self.assertEqual(self.admit({**self.request, 'text': 'no'})[0], 409)
        self.assertEqual(self.admit({**self.request, 'request_id': str(uuid.uuid4())}, self.now + 1_000_000)[0], 410)

    def test_unknown_and_invalid(self):
        self.assertEqual(self.admit({**self.request, 'reply_key': self.reply.replace('agent-', 'other-')})[0], 404)
        self.assertEqual(self.admit({**self.request, 'text': ' '})[0], 400)
        self.assertEqual(self.admit({**self.request, 'text': 'a' * 2001})[0], 400)
        self.assertEqual(self.admit({**self.request, 'spoken_at': self.now + 60001})[0], 400)
        chunk = self.reply[:-4] + '-c01of02.opus'
        self.assertEqual(self.admit({**self.request, 'reply_key': chunk})[0], 202)

    def test_intake_restart_bad_file_and_prune(self):
        status, body = self.admit(self.request)
        self.assertEqual(status, 202)
        spool = self.root / 'text-memos'
        (spool / 'bad.json').write_text('{')
        state = watcher.State(self.root)
        w = watcher.Watcher.__new__(watcher.Watcher)
        w.s, w.status = state, Mock()
        w.discover_text_memos()
        self.assertEqual(len(state.memos), 2)  # answered memo plus new memo
        memo = state.memos[body['key']]
        self.assertEqual(memo['sender']['host'], 'car')
        w.s = watcher.State(self.root)
        w.discover_text_memos()
        self.assertEqual(len(w.s.memos), 2)
        w.s.memos[body['key']]['stage'] = 'dispatch'
        path = spool / (self.request['request_id'] + '.json')
        os.utime(path, (time.time() - 49 * 3600,) * 2)
        w.discover_text_memos()
        self.assertFalse(path.exists())

    def test_concurrent_conflicting_requests(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            statuses = list(pool.map(lambda text: self.admit({**self.request, 'text': text})[0], ['yes', 'no']))
        self.assertEqual(sorted(statuses), [202, 409])
