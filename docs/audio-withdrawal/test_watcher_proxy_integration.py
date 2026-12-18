"""Private source composition: actual watcher facts to proxy + authority HTTP."""
import copy
import io
import json
import os
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'services/inbox-watcher'), str(ROOT / 'services/upload-proxy')]
import test_holoc120_watcher as watcher_fixture
from test_inbox_watcher import iw
from withdrawal_adapter import Adapter, Principal, RegistryAuthorizer, credential_identity
from withdrawal_authority import VERSION
from withdrawal_http import server
from withdrawal_admission import Admission
import device_registry
import upload_proxy as proxy

MEMO = '12345678-1234-1234-1234-123456789012'


class WatcherProxy(unittest.TestCase):
    def setUp(self):
        self.fixture = watcher_fixture.ChunkIntegration('test_full_reply_public_speak_uses_authority')
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.authority, self.memo, self.job, _, _ = self.fixture.make()
        self.memo['memo_id'] = MEMO
        path = self.fixture.root / 'proxy.db'
        Admission.initialize(path, 'car', 'epoch')
        self.adapter = Adapter(self.authority, self.fixture.root / 'registry', 'car', 'epoch',
                               authorizer=lambda *_: Principal('device', 'device'))
        def source():
            code, raw = self.adapter.handle('GET', 'Bearer synthetic')
            if code != 200: raise ValueError('unavailable')
            return raw
        self.gate = Admission('car', 'epoch', source, path)
        self.hub = proxy.PushHub()
        proxy._HINTED.clear()

    def emit(self, ev):
        handler = object.__new__(proxy.Handler); handler.wfile = io.BytesIO()
        with patch.object(proxy, 'AUDIO_ADMISSION', self.gate):
            handler._emit_event(ev, 'id')
        return handler.wfile.getvalue().decode()

    def test_chunk_fact_hint_nats_withdrawal_reuse_and_dedup(self):
        w = self.fixture.w
        w._publish_chunk(self.memo, self.job)
        rec = copy.deepcopy(w.s.data['outbox'][0])
        row = self.authority.publications('car')[0]
        generation = row['generation']
        self.assertEqual(rec['data']['audio_generations'], {'chunk_s3_key': generation})
        self.assertEqual(rec['data']['reply_s3_key'], self.job['rkey'])
        hooks = os.environ.get('HOLOC_BLOODBANK_HOOKS')
        if hooks:
            sys.path.insert(0, hooks)
            from core.envelope import build_envelope
            from core.validate import validate_envelope
            env = build_envelope(ce_type='bloodbank.audio.memo.voiced', source='urn:33god:service:inbox-watcher',
                producer='inbox-watcher', service='inbox-watcher', actor={'type': 'service', 'agent_id': 'inbox-watcher'},
                data=rec['data'], correlation_id=MEMO, causation_id=MEMO, ordering_key='memo:' + MEMO,
                event_id=rec['event_id'], validate=False)
            validate_envelope(env)
        event = proxy.push_event({'type': 'bloodbank.audio.memo.voiced', 'data': rec['data']})
        self.assertNotIn('reply_s3_key', event)
        self.assertIn('chunk_s3_key', self.emit(event))
        # The real outbox drain sends identical bindings to the bus and hint.
        sent, hints = [], []
        def bus(item):
            sent.append(copy.deepcopy(item))
            return {'id': item['event_id'], 'stream': 'fixture', 'seq': 1}
        w.outbox_blocked_at = 0
        with patch.object(w, '_emit_raw', side_effect=bus), patch.object(iw, 'PUSH_HINT_URL', 'private'), \
             patch.object(iw, 'push_hint', side_effect=lambda *args: hints.append(copy.deepcopy(args))):
            w.flush_outbox()
        self.assertEqual(sent[0]['data']['audio_generations'], rec['data']['audio_generations'])
        self.assertEqual(hints[0][2]['audio_generations'], rec['data']['audio_generations'])
        hint = proxy.hint_push({'action': hints[0][0], 'memo_id': MEMO, 'data': hints[0][2]}, self.hub)
        self.assertIn('chunk_s3_key', self.emit(hint))
        nats = {'type': 'bloodbank.audio.memo.voiced', 'data': sent[0]['data']}
        self.assertIsNone(proxy.handle_nats_msg('private', json.dumps(nats).encode(), self.hub))
        # New generation at same key must not be deduped by an old hint.
        self.authority.withdraw('car', 'replies', self.job['ckey'], generation)
        self.assertNotIn('chunk_s3_key', self.emit(event))
        self.authority.set_inventory_complete('car', True)
        req = self.authority.publications('car')[0]['request']
        self.authority.receipt('device', dict(version=VERSION, route_id='car', enrollment_id='epoch',
            request_id=req, channel='replies', key=self.job['ckey'], generation=generation, result='withdrawn'))
        # This private receipt is synthetic: it does not prove consumer quiescence.
        newer = self.fixture.w.withdrawal_coordinator.publish('car', 'replies', self.job['ckey'], b'new')
        self.assertNotIn('chunk_s3_key', self.emit(event))
        newdata = {**rec['data'], 'audio_generations': {'chunk_s3_key': newer}}
        proxy.hint_push({'action': 'voiced', 'memo_id': MEMO, 'data': rec['data']}, self.hub)
        newer_event = proxy.handle_nats_msg('private', json.dumps({'type': 'bloodbank.audio.memo.voiced', 'data': newdata}).encode(), self.hub)
        self.assertIsNotNone(newer_event)
        self.assertIn('chunk_s3_key', self.emit(newer_event))
        self.assertNotIn('chunk_s3_key', self.emit(event))

    def test_real_mirror_replied_generation_retry_and_withdrawal(self):
        w = self.fixture.w
        with patch.object(iw, 'split_for_speech', return_value=['hello']):
            w.step_speak(self.memo)
        generation = self.authority.publications('car')[0]['generation']
        # Preserve the managed fact, force a real outbox retry, and run the
        # actual mirror with no phone drop.
        w.outbox_blocked_at = time.time()
        with patch.object(iw, 'phone_copy_decision', return_value=('car_spoke', 'car_started')), \
             patch.object(iw, 'on_call', return_value=False):
            w.step_mirror(self.memo)
        records = [r for r in w.s.data['outbox'] if r['action'] == 'replied']
        self.assertEqual(len(records), 1)
        rec = copy.deepcopy(records[0])
        self.assertEqual(rec['data']['audio_generations'], {'reply_s3_key': generation})
        sent = []
        def send(item):
            sent.append(copy.deepcopy(item))
            if len(sent) == 1: raise OSError('injected retry')
            return {'id': item['event_id'], 'stream': 'private', 'seq': 1}
        # Skip earlier voiced fact to isolate the later real replied obligation.
        w.s.data['outbox'][:] = [r for r in w.s.data['outbox'] if r['action'] == 'replied']
        w.outbox_blocked_at = 0
        with patch.object(w, '_emit_raw', side_effect=send):
            w.flush_outbox()
            w.outbox_blocked_at = 0
            w.flush_outbox()
        self.assertEqual(sent, [rec, rec])
        self.assertFalse(w.s.data['outbox'])
        ev = proxy.push_event({'type': 'bloodbank.audio.memo.replied', 'data': rec['data']})
        self.assertIn('reply_s3_key', self.emit(ev))
        hooks = os.environ.get('HOLOC_BLOODBANK_HOOKS')
        if hooks:
            sys.path.insert(0, hooks)
            from core.envelope import build_envelope
            from core.validate import validate_envelope
            env = build_envelope(ce_type='bloodbank.audio.memo.replied', source='urn:33god:service:inbox-watcher',
                producer='inbox-watcher', service='inbox-watcher', actor={'type': 'service', 'agent_id': 'inbox-watcher'},
                data=rec['data'], correlation_id=MEMO, causation_id=MEMO, ordering_key='memo:' + MEMO,
                event_id=rec['event_id'], validate=False)
            validate_envelope(env)
        self.authority.withdraw('car', 'replies', rec['data']['reply_s3_key'], generation)
        self.assertNotIn('reply_s3_key', self.emit(ev))
        sent = []
        w.outbox_blocked_at = 0
        with patch.object(w, '_emit_raw', side_effect=lambda item: sent.append(item)):
            w.flush_outbox()
        self.assertFalse(any(item['event_id'] == rec['event_id'] for item in sent))

    def bus(self, sent):
        def send(item):
            sent.append(copy.deepcopy(item))
            return {'id': item['event_id'], 'stream': 'private', 'seq': len(sent)}
        return send

    def validated(self, rec):
        hooks = os.environ.get('HOLOC_BLOODBANK_HOOKS')
        if not hooks:
            return
        sys.path.insert(0, hooks)
        from core.envelope import build_envelope
        from core.validate import validate_envelope
        validate_envelope(build_envelope(ce_type='bloodbank.audio.memo.' + rec['action'],
            source='urn:33god:service:inbox-watcher', producer='inbox-watcher', service='inbox-watcher',
            actor={'type': 'service', 'agent_id': 'inbox-watcher'}, data=rec['data'], correlation_id=MEMO,
            causation_id=MEMO, ordering_key='memo:' + MEMO, event_id=rec['event_id'], validate=False))

    def mirror(self, step, sent):
        with patch.object(iw, 'phone_copy_decision', return_value=('car_spoke', 'car_started')), \
             patch.object(iw, 'on_call', return_value=False), patch.object(self.fixture.w, '_emit_raw', side_effect=self.bus(sent)):
            getattr(self.fixture.w, step)(self.memo, *(['mirror'] if step == '_exec' else []))

    def test_followup_replied_keeps_its_generation_through_the_ownership_advance(self):
        w = self.fixture.w
        with patch.object(iw, 'split_for_speech', return_value=['hello']):
            w.step_speak(self.memo)
        generation = self.authority.publications('car')[0]['generation']
        self.memo['background_plan'] = 'Do the long thing.'
        before = self.memo['command_id']
        sent = []
        self.mirror('step_mirror', sent)
        # Real follow-up: the memo's owner/voice identity moved on before the staged fact drained.
        self.assertEqual((self.memo['status'], self.memo['stage']), ('active', 'dispatch'))
        self.assertNotEqual(self.memo['command_id'], before)
        self.assertEqual([r['action'] for r in sent], ['voiced', 'replied'])
        self.assertFalse(w.s.data['outbox'])
        rec = sent[-1]
        self.assertEqual(rec['data']['audio_generations'], {'reply_s3_key': generation})
        self.assertTrue(rec['data']['background'])
        for item in sent:
            self.validated(item)
        ev = proxy.push_event({'type': 'bloodbank.audio.memo.replied', 'data': rec['data']})
        self.assertIn('reply_s3_key', self.emit(ev))
        self.authority.withdraw('car', 'replies', rec['data']['reply_s3_key'], generation)
        self.assertNotIn('reply_s3_key', self.emit(ev))

    def test_exec_save_failure_then_healthy_retry_releases_the_replied_generation(self):
        w = self.fixture.w
        with patch.object(iw, 'split_for_speech', return_value=['hello']):
            w.step_speak(self.memo)
        generation = self.authority.publications('car')[0]['generation']
        self.memo.update(attempts={}, stage='mirror')
        w.running = {self.memo['key']}
        real, failed, sent = w.s.save, [], []
        def save():
            if not failed and any(r.get('action') == 'replied' for r in w.s.data.get('outbox', [])):
                failed.append(1)
                raise OSError('injected single save failure')
            return real()
        with patch.object(w.s, 'save', side_effect=save):
            self.mirror('_exec', sent)
        self.assertEqual(failed, [1])
        self.assertNotIn('replied', [r['action'] for r in sent])  # no unpersisted effect escaped
        w.outbox_blocked_at = 0
        with patch.object(w, '_emit_raw', side_effect=self.bus(sent)):
            w.flush_outbox()
        replied = [r for r in sent if r['action'] == 'replied']
        self.assertEqual(len(replied), 1)
        self.assertEqual(replied[0]['data']['audio_generations'], {'reply_s3_key': generation})
        self.assertFalse(w.s.data['outbox'])
        self.validated(replied[0])
        self.assertIn('reply_s3_key', self.emit(proxy.push_event({'type': 'bloodbank.audio.memo.replied', 'data': replied[0]['data']})))

    def test_replied_save_and_transport_wait_outside_watcher_mutex(self):
        w = self.fixture.w
        with patch.object(iw, 'split_for_speech', return_value=['hello']):
            w.step_speak(self.memo)
        w.s.data['outbox'].clear()
        entered, release = threading.Event(), threading.Event()
        original = w.s.save
        def blocked_save():
            if any(r.get('action') == 'replied' for r in w.s.data['outbox']):
                entered.set()
                if not release.wait(4): raise TimeoutError('fixture')
            return original()
        errors = []
        def run():
            try:
                with patch.object(iw, 'phone_copy_decision', return_value=('car_spoke', 'car_started')), \
                     patch.object(iw, 'on_call', return_value=False):
                    w.step_mirror(self.memo)
            except Exception as exc:
                errors.append(exc)
        with patch.object(w.s, 'save', side_effect=blocked_save):
            t = threading.Thread(target=run); t.start()
            try:
                self.assertTrue(entered.wait(4))
                self.assertTrue(w.mu.acquire(timeout=1))
                w.mu.release()
            finally:
                release.set(); t.join(5)
        self.assertFalse(t.is_alive())
        self.assertFalse(errors, errors)

    def test_replied_never_relabels_newer_same_key_owner(self):
        w = self.fixture.w
        with patch.object(iw, 'split_for_speech', return_value=['hello']):
            w.step_speak(self.memo)
        row = self.authority.publications('car')[0]
        owner = copy.deepcopy(self.memo['reply_up']['voice_owner'])
        record = self.memo['authority_publications'][row['generation']]
        record['owner'] = {**record['owner'], 'lock_id': 'newer'}
        with self.assertRaisesRegex(ValueError, 'no unique replied publication'):
            w._stage_replied_fact(self.memo, {'reply_s3_key': row['key']}, owner)
        self.assertFalse(any(r['action'] == 'replied' for r in w.s.data['outbox']))

    def test_real_narration_positive_and_retirement(self):
        self.memo.update(stage='await_agent', dispatched_ts=time.time() - 5)
        w = self.fixture.w
        with patch.object(iw, 'on_call', return_value=False), patch.object(iw.mc_, 'probe_audio', return_value={'duration': .2}):
            w._narrate(dict(key=self.memo['key'], mid=MEMO, cid=self.memo['command_id'], agent=self.memo['agent'],
                n=1, seq=1, spoken='Working on it', line='Working on it'))
        rec = next(r for r in w.s.data['outbox'] if r['action'] == 'narrated')
        row = self.authority.publications('car')[-1]
        self.assertEqual(rec['data']['audio_generations'], {'progress_s3_key': row['generation']})
        ev = proxy.push_event({'type': 'bloodbank.audio.memo.narrated', 'data': rec['data']})
        self.assertIn('progress_s3_key', self.emit(ev))
        self.authority.withdraw('car', 'progress', row['key'], row['generation'])
        self.assertNotIn('progress_s3_key', self.emit(ev))

    def test_single_file_binds_both_names(self):
        w = self.fixture.w
        with patch.object(iw, 'split_for_speech', return_value=['hello']):
            w.step_speak(self.memo)
        rec = w.s.data['outbox'][0]
        gen = self.authority.publications('car')[0]['generation']
        self.assertEqual(rec['data']['audio_generations'], {'reply_s3_key': gen, 'chunk_s3_key': gen})
        event = proxy.push_event({'type': 'bloodbank.audio.memo.voiced', 'data': rec['data']})
        self.assertIn('reply_s3_key', self.emit(event))
        self.assertIn('chunk_s3_key', self.emit(event))


class HttpComposition(unittest.TestCase):
    def test_real_registry_adapter_http_and_proxy_config(self):
        import tempfile
        from withdrawal_authority import Authority
        from withdrawal_coordinator import Coordinator
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            ref = 'op://DeLoSecrets/test-fixture/credential'
            secret = 'synthetic-' + 'a' * 40
            reader = lambda _: secret
            registry = root / 'devices.json'
            device_registry.put_device(registry, 'proxy', ref, reader)
            authority = Authority.initialize(root / 'authority.db')
            authority.add_route('car', kind='car')
            authority.add_enrollment('car', 'epoch', 'proxy', credential=credential_identity(ref))
            class Objects:
                def canonical_namespace(self, route): return 'https://private.invalid/bucket'
                def put(self, route, key, raw): self.raw = raw
                def get(self, route, key): return self.raw
                def list(self, route, key): return [dict(key=key, size=len(self.raw), last_modified='2026-12-17T00:00:00Z')]
            generation = Coordinator(authority, root, Objects()).publish('car', 'replies', 'replies/a.ogg', b'bytes')
            adapter = Adapter(authority, registry, 'car', 'epoch', reader=reader,
                              authorizer=RegistryAuthorizer('proxy', ref))
            srv = server(adapter)
            thread = threading.Thread(target=srv.serve_forever, daemon=True); thread.start()
            try:
                journal = root / 'client.db'; Admission.initialize(journal, 'car', 'epoch')
                from withdrawal_client import bind_journal
                bind_journal(journal, 'car', 'epoch', ref)
                env = dict(HOLOC_WITHDRAWAL_URL='http://127.0.0.1:%s/v1/withdrawal' % srv.server_port,
                           HOLOC_WITHDRAWAL_ROUTE='car', HOLOC_WITHDRAWAL_ENROLLMENT='epoch',
                           HOLOC_WITHDRAWAL_CREDENTIAL_REF=ref, HOLOC_WITHDRAWAL_JOURNAL=str(journal))
                gate = proxy.install_configured_audio_admission(env, reader)
                self.assertTrue(gate.permits([('replies/a.ogg', generation)]))
                with self.assertRaises(ValueError):
                    proxy.install_configured_audio_admission({**env, 'HOLOC_WITHDRAWAL_CREDENTIAL_REF': 'op://DeLoSecrets/other/credential'}, reader)
                self.assertIsNone(proxy.AUDIO_ADMISSION)
                gate = proxy.install_configured_audio_admission(env, reader)
                device_registry.revoke_device(registry, 'proxy')
                self.assertFalse(gate.permits([('replies/a.ogg', generation)]))
                with self.assertRaises(ValueError): proxy.install_configured_audio_admission({'HOLOC_WITHDRAWAL_URL': env['HOLOC_WITHDRAWAL_URL']}, reader)
                self.assertIsNone(proxy.AUDIO_ADMISSION)
                self.assertIsNone(proxy.install_configured_audio_admission({}, reader))
            finally:
                proxy.AUDIO_ADMISSION = None
                srv.shutdown(); srv.server_close(); thread.join(5)


if __name__ == '__main__':
    unittest.main()
