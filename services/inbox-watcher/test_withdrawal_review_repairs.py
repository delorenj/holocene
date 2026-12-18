"""Positive regressions for the seven independent HOLOC-120 review findings.

Every identity, receipt and object store here is private/synthetic. A producer
accepting receipt bytes is not evidence of a real consumer's observed-active or
quiescence. The separately compiled Earshot fence tests that eligibility rule.
"""
import contextlib
import hashlib
import json
import sqlite3
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import device_registry
import test_holoc120_watcher as fixture
from withdrawal_adapter import Adapter, Principal, RegistryAuthorizer, credential_identity
from withdrawal_authority import Authority, UnresolvedPublication, VERSION
from withdrawal_coordinator import Coordinator

iw = fixture.iw


class Store:
    def __init__(self): self.objects = {}
    def canonical_namespace(self, route): return 'https://private.invalid/' + route
    def put(self, route, key, raw): self.objects[route, key] = raw
    def get(self, route, key): return self.objects[route, key]
    def list(self, route, key):
        return [dict(key=key, size=len(self.get(route, key)), last_modified='2026-12-17T00:00:00.123Z')]


class AuthorityReviewRepairs(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='authority-review-repair-')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.key = 'desk/reuse.ogg'

    def ledger(self, name):
        root = self.root / name; root.mkdir()
        a = Authority.initialize(root / 'journal.db')
        a.add_route('route'); a.add_enrollment('route', 'e1', 'd1')
        store = Store()
        return a, store, Coordinator(a, root, store)

    def receipt(self, gen, request, epoch='e1'):
        return dict(version=VERSION, route_id='route', enrollment_id=epoch, request_id=request,
                    channel='desk', key=self.key, generation=gen, result='withdrawn')

    def old(self, a, c, *, receipt=True):
        gen = c.publish('route', 'desk', self.key, b'old')
        request = a.withdraw('route', 'desk', self.key, gen)
        if receipt: a.receipt('d1', self.receipt(gen, request))
        a.set_inventory_complete('route', True)
        return gen, request

    def mutations(self, a):
        return [lambda: a.add_enrollment('route', 'e2', 'd2'),
                lambda: a.replace_enrollment('route', 'e1', 'e2', 'd1', credential='new-credential'),
                lambda: a.set_inventory_complete('route', False)]

    def test_reuse_freezes_all_quorum_mutations_before_and_during_put_and_restart(self):
        a, store, c = self.ledger('freeze')
        self.old(a, c)
        entered, release = threading.Event(), threading.Event()
        real = store.put
        def put(*args):
            entered.set()
            if not release.wait(4): raise RuntimeError('test timeout')
            real(*args)
        store.put = put
        errors = []
        def reserved(_):
            for mutate in self.mutations(a):
                with self.assertRaisesRegex(ValueError, 'quorum frozen'): mutate()
        def publish():
            try: c.publish('route', 'desk', self.key, b'new', reserved=reserved)
            except BaseException as error: errors.append(error)
        thread = threading.Thread(target=publish); thread.start()
        try:
            self.assertTrue(entered.wait(3))
            for authority in (a, Authority(a.path)):
                for mutate in self.mutations(authority):
                    with self.assertRaisesRegex(ValueError, 'quorum frozen'): mutate()
            self.assertEqual(store.objects['route', self.key], b'old')
            self.assertEqual(a.inventory_status('route'), 'complete')
        finally:
            release.set(); thread.join(5)
        self.assertFalse(thread.is_alive()); self.assertEqual(errors, [])
        self.assertEqual(store.objects['route', self.key], b'new')
        # Quorum may change again only after the overwrite/mark is complete.
        Authority(a.path).add_enrollment('route', 'later', 'later-device')
        self.assertEqual(a.inventory_status('route'), 'unknown')

    def test_unstarted_reuse_abort_releases_freeze_but_ambiguous_reuse_never_does(self):
        a, store, c = self.ledger('abort')
        self.old(a, c)
        with self.assertRaisesRegex(ValueError, 'quorum frozen'):
            c.publish('route', 'desk', self.key, b'new', reserved=lambda _: a.add_enrollment('route', 'e2', 'd2'))
        row = a.publications('route')[-1]
        self.assertEqual((row['state'], row['transport_started']), ('aborted', False))
        self.assertEqual(store.objects['route', self.key], b'old')
        Authority(a.path).set_inventory_complete('route', False)
        a.set_inventory_complete('route', True)
        # A crashed reservation is only clearable at serialized startup when its
        # durable admission bit proves transport was never entered.
        gen = a.begin_publication('route', 'desk', self.key, hashlib.sha256(b'new').hexdigest(), 3)
        with self.assertRaisesRegex(ValueError, 'quorum frozen'):
            Authority(a.path).set_inventory_complete('route', False)
        Authority(a.path).recover_unannounced('route')
        self.assertEqual(a.publications('route')[-1]['state'], 'aborted')
        a.set_inventory_complete('route', True)
        original = store.put
        def fail(*args): original(*args); raise RuntimeError('stored then response lost')
        store.put = fail
        with self.assertRaisesRegex(RuntimeError, 'response lost'): c.publish('route', 'desk', self.key, b'new')
        for mutate in self.mutations(Authority(a.path)):
            with self.assertRaisesRegex(ValueError, 'quorum frozen'): mutate()
        a.recover_unannounced('route')
        self.assertEqual(a.publications('route')[-1]['state'], 'failed')
        with self.assertRaises(UnresolvedPublication): a.snapshot('route', 'e1', 'd1')
        # Fresh-key ambiguity is still unresolved, but cannot freeze enrollment.
        b, fresh, co = self.ledger('fresh')
        def fail_fresh(*args): fresh.objects[args[0], args[1]] = args[2]; raise RuntimeError('ambiguous')
        fresh.put = fail_fresh
        with self.assertRaises(RuntimeError): co.publish('route', 'desk', 'desk/fresh.ogg', b'bytes')
        b.add_enrollment('route', 'fresh-epoch', 'fresh-device')
        b.set_inventory_complete('route', False)

    def test_withheld_historical_epoch_blocks_even_with_current_receipt(self):
        a, store, c = self.ledger('historical-missing')
        old = c.publish('route', 'desk', self.key, b'old')
        a.snapshot('route', 'e1', 'd1')  # server availability, not actual observation
        a.replace_enrollment('route', 'e1', 'e2', 'd1', credential='d2')
        a.snapshot('route', 'e2', 'd2')
        request = a.withdraw('route', 'desk', self.key, old)
        a.receipt('d2', self.receipt(old, request, 'e2'))
        a.set_inventory_complete('route', True)
        for authority in (a, Authority(a.path)):
            c.authority = authority
            with self.assertRaisesRegex(ValueError, 'quorum'): c.publish('route', 'desk', self.key, b'new')
            with self.assertRaises(ValueError): authority.receipt('d1', self.receipt(old, request))
        self.assertEqual(store.objects['route', self.key], b'old')

    def test_fresh_pending_upload_does_not_freeze_quorum_and_schema_two_is_not_migrated(self):
        a, store, c = self.ledger('fresh-pending')
        entered, release = threading.Event(), threading.Event()
        original = store.put
        def blocked(*args):
            entered.set()
            if not release.wait(4): raise RuntimeError('test timeout')
            original(*args)
        store.put = blocked
        errors = []
        def run():
            try: c.publish('route', 'desk', self.key, b'first ever bytes')
            except BaseException as error: errors.append(error)
        worker = threading.Thread(target=run); worker.start()
        try:
            self.assertTrue(entered.wait(3))
            a.add_enrollment('route', 'e2', 'd2')
            a.replace_enrollment('route', 'e1', 'e3', 'd1', credential='d3')
            a.set_inventory_complete('route', False)
        finally: release.set(); worker.join(5)
        self.assertFalse(worker.is_alive()); self.assertEqual(errors, [])
        old = self.root / 'schema-two.db'
        with contextlib.closing(sqlite3.connect(old)) as db:
            db.execute('PRAGMA user_version=2'); db.commit()
        raw = old.read_bytes()
        with self.assertRaisesRegex(RuntimeError, 'schema'): Authority(old).inventory_status('route')
        self.assertEqual(old.read_bytes(), raw)

    def test_previously_confirmed_historical_receipt_is_retained_not_reassigned(self):
        a, store, c = self.ledger('historical-positive')
        old, request = self.old(a, c)
        a.replace_enrollment('route', 'e1', 'e2', 'd1', credential='d2')
        a.set_inventory_complete('route', True)
        with self.assertRaises(ValueError): c.publish('route', 'desk', self.key, b'new')
        # Producer-side proof-binding positive ONLY. e2 did not observe this old
        # generation in this fixture; a real Earshot e2 may not mint this receipt.
        a.receipt('d2', self.receipt(old, request, 'e2'))
        c.authority = Authority(a.path)
        new = c.publish('route', 'desk', self.key, b'new')
        self.assertNotEqual(old, new)
        self.assertEqual(store.objects['route', self.key], b'new')
        with contextlib.closing(sqlite3.connect(a.path)) as db:
            self.assertEqual(db.execute('SELECT enrollment FROM receipts ORDER BY enrollment').fetchall(), [('e1',), ('e2',)])

    def test_removal_failure_is_fenced_by_every_newer_intent_not_only_final_generations(self):
        for outcome in ('active', 'failed', 'cancelled'):
            with self.subTest(outcome=outcome):
                a, store, c = self.ledger('stale-' + outcome)
                old, _ = self.old(a, c)
                a.record_removal_failure('route', old, error='current failure', retry_at=100)
                def stale(authority=a):
                    with self.assertRaisesRegex(ValueError, 'stale'):
                        authority.record_removal_failure('route', old, error='delayed old error', retry_at=999)
                generation = []
                def reserved(gen): generation.append(gen); stale()
                put = store.put
                def put_and_old_result(*args):
                    put(*args); stale()  # replacement bytes landed; no finish yet
                    if outcome == 'failed': raise RuntimeError('stored then throw')
                    if outcome == 'cancelled': a.cancel_publication(generation[0])
                store.put = put_and_old_result
                if outcome == 'active': c.publish('route', 'desk', self.key, b'new', reserved=reserved)
                else:
                    with self.assertRaises((RuntimeError, ValueError)):
                        c.publish('route', 'desk', self.key, b'new', reserved=reserved)
                stale(Authority(a.path))
                self.assertEqual(a.publications('route')[-1]['state'], outcome)
                obligation = Authority(a.path).removal_inventory('route')[0]
                self.assertEqual((obligation['error'], obligation['attempts'], obligation['retry_at']), ('current failure', 1, 100))

    def test_actual_registry_adapter_epoch_binding_revocation_and_receipt_replay(self):
        a, store, c = self.ledger('registry')
        a.add_route('bound')
        registry = self.root / 'devices.json'
        ref1, ref2 = 'op://DeLoSecrets/synthetic-epoch-1/credential', 'op://DeLoSecrets/synthetic-epoch-2/credential'
        secrets = {ref1: 'synthetic-' + 'a' * 40, ref2: 'synthetic-' + 'b' * 40}
        reader = secrets.__getitem__
        device_registry.put_device(registry, 'registry-v1', ref1, reader)
        a.add_enrollment('bound', 'epoch1', 'stable-install', credential=credential_identity(ref1))
        adapter1 = Adapter(a, registry, 'bound', 'epoch1', reader=reader,
                           authorizer=RegistryAuthorizer('registry-v1', ref1, installation='stable-install'))
        header1 = 'Bearer ' + secrets[ref1]
        self.assertEqual(adapter1.handle('GET', header1)[0], 200)
        gen = c.publish('bound', 'desk', self.key, b'old')
        request = a.withdraw('bound', 'desk', self.key, gen)
        receipt1 = {**self.receipt(gen, request, 'epoch1'), 'route_id': 'bound'}
        for _ in range(2):
            code, raw = adapter1.handle('POST', header1, json.dumps(receipt1).encode())
            self.assertEqual((code, json.loads(raw)), (200, receipt1))
        device_registry.revoke_device(registry, 'registry-v1')
        device_registry.put_device(registry, 'registry-v2', ref2, reader)
        a.replace_enrollment('bound', 'epoch1', 'epoch2', 'stable-install', credential=credential_identity(ref2))
        adapter2 = Adapter(a, registry, 'bound', 'epoch2', reader=reader,
                           authorizer=RegistryAuthorizer('registry-v2', ref2, installation='stable-install'))
        header2 = 'Bearer ' + secrets[ref2]
        self.assertEqual(adapter1.handle('GET', header1)[0], 401)
        self.assertEqual(adapter1.handle('POST', header1, json.dumps(receipt1).encode())[0], 401)
        self.assertEqual(adapter2.handle('GET', header2)[0], 200)
        self.assertEqual(adapter2.handle('GET', header1)[0], 401)
        self.assertEqual(adapter2.handle('POST', header2, json.dumps(receipt1).encode())[0], 409)
        # Binding is both installation and immutable reference, not stable ID.
        wrong = Adapter(a, registry, 'bound', 'epoch2', reader=reader,
                        authorizer=RegistryAuthorizer('registry-v2', ref2, installation='wrong-install'))
        self.assertEqual(wrong.handle('GET', header2)[0], 409)
        receipt2 = {**receipt1, 'enrollment_id': 'epoch2'}  # synthetic authority binding, not consumer proof
        entered, release, revoked = threading.Event(), threading.Event(), threading.Event()
        real = a.receipt
        def commit(*args, **kwargs):
            entered.set()
            if not release.wait(4): raise RuntimeError('test timeout')
            return real(*args, **kwargs)
        responses = []
        with patch.object(a, 'receipt', side_effect=commit):
            post = threading.Thread(target=lambda: responses.append(adapter2.handle('POST', header2, json.dumps(receipt2).encode())))
            post.start(); self.assertTrue(entered.wait(3))
            def revoke(): device_registry.revoke_device(registry, 'registry-v2'); revoked.set()
            revoker = threading.Thread(target=revoke); revoker.start()
            try: self.assertFalse(revoked.wait(.1), 'revocation bypassed receipt registry lock')
            finally: release.set(); post.join(5); revoker.join(5)
        self.assertEqual(responses[0][0], 200)
        self.assertTrue(revoked.is_set())
        self.assertEqual(adapter2.handle('POST', header2, json.dumps(receipt2).encode())[0], 401)
        self.assertEqual(adapter2.handle('GET', header2)[0], 401)
        with self.assertRaises(TypeError): Adapter(a, registry, 'bound', 'epoch2')


class WatcherReviewRepairs(unittest.TestCase):
    setUp = fixture.ChunkIntegration.setUp
    config = fixture.ChunkIntegration.config
    fake_synth = fixture.ChunkIntegration.fake_synth
    memo = fixture.ChunkIntegration.memo
    make = fixture.ChunkIntegration.make
    speak = fixture.ChunkIntegration.speak

    def test_failed_mark_and_concurrent_actual_status_writer_never_publish_staged_key_or_fact(self):
        a, m, _, _, _ = self.make()
        sent = []
        self.w.status_writer = iw.StatusWriter(upload=lambda key, raw: (sent.append(json.loads(raw)) or (True, '')))
        entered, release = threading.Event(), threading.Event()
        def mark(_):
            entered.set()
            if not release.wait(4): raise RuntimeError('test timeout')
            raise OSError('mark failed')
        errors = []
        def run():
            try: self.speak(m)
            except BaseException as error: errors.append(error)
        with patch.object(a, 'mark_announced', side_effect=mark):
            worker = threading.Thread(target=run); worker.start()
            try:
                self.assertTrue(entered.wait(3))
                self.assertTrue(m.get('reply_key'))  # staged locally, not advertised
                with self.w.mu: self.w.status(m)  # a real competing tick/status
                writer = threading.Thread(target=self.w.status_writer.drain); writer.start(); writer.join(3)
                self.assertFalse(writer.is_alive())
                self.w.fact_fast.assert_not_called()
                self.assertTrue(sent)
                self.assertTrue(all(doc.get('reply_key') is None for doc in sent))
            finally: release.set(); worker.join(5)
        self.assertEqual(len(errors), 1); self.assertIsInstance(errors[0], OSError)
        self.w.status_writer.drain()
        self.w.fact_fast.assert_not_called()
        self.assertTrue(all(doc.get('reply_key') is None for doc in sent))
        row = a.publications('car')[0]
        self.assertEqual((row['state'], row['announced']), ('withdrawn', False))
        self.assertFalse(m.get('reply_key'))

    def test_status_generation_guard_scrubs_queued_docs_and_joins_inflight_without_mu(self):
        a, m, _, _, _ = self.make()
        sent = []
        entered, release = threading.Event(), threading.Event()
        def upload(key, raw):
            doc = json.loads(raw)
            if doc.get('reply_key'):
                entered.set()
                self.assertTrue(a.is_active(a.publications('car')[0]['generation']))
                if not release.wait(4): raise RuntimeError('test timeout')
            sent.append(doc)
            return True, ''
        self.w.status_writer = iw.StatusWriter(upload=upload)
        self.speak(m)
        # Managed announcements now enter the durable real outbox instead of a
        # mocked legacy fact_fast call. This fixture forbids the bus subprocess.
        self.assertEqual([rec['action'] for rec in self.w.s.data['outbox']], ['voiced'])
        self.assertEqual(self.w.s.data['outbox'][0]['publication']['generation'],
                         a.publications('car')[0]['generation'])
        self.assertTrue(a.publications('car')[0]['announced'])
        writer = threading.Thread(target=self.w.status_writer.drain); writer.start()
        self.assertTrue(entered.wait(3))
        errors = []
        def cancel():
            try: self.w.cancel_memo(m)
            except BaseException as error: errors.append(error)
        canceller = threading.Thread(target=cancel); canceller.start()
        try:
            # Closure happens without waiting for the writer's object I/O under mu.
            self.assertTrue(self.w.mu.acquire(timeout=.5)); self.w.mu.release()
            self.assertEqual(a.publications('car')[0]['state'], 'active')
        finally: release.set(); writer.join(5); canceller.join(5)
        self.assertFalse(writer.is_alive()); self.assertFalse(canceller.is_alive()); self.assertEqual(errors, [])
        self.assertEqual(a.publications('car')[0]['state'], 'withdrawn')
        after = len(sent)
        self.w.status_writer.drain()
        self.assertTrue(all(doc.get('reply_key') is None for doc in sent[after:]))
        # Queue an old byte document explicitly with the exact retired nonce's
        # guard: actual send must scrub it, without poisoning any newer nonce.
        gen = a.publications('car')[0]['generation']; key = a.publications('car')[0]['key']
        self.w.status_writer.put('status/stale.json', {'reply_key': key}, publications={key: self.w._publication_gate(gen)})
        self.w.status_writer.drain()
        self.assertIsNone(sent[-1]['reply_key'])
        fresh = iw.PublicationGate(); fresh.admit()
        self.w.status_writer.put('status/stale.json', {'reply_key': key}, publications={key: fresh})
        # Don't confuse this sender-only guard positive with authority reuse.
        self.w.status_writer._upload = lambda k, raw: (sent.append(json.loads(raw)) or (True, ''))
        self.w.status_writer.drain()
        self.assertEqual(sent[-1]['reply_key'], key)

    def test_pre_mark_state_save_failure_queues_no_playable_status_or_voiced_fact(self):
        a, m, job, _, _ = self.make()
        sent = []
        self.w.status_writer = iw.StatusWriter(upload=lambda key, raw: (sent.append(json.loads(raw)) or (True, '')))
        def save():
            if any(row['state'] == 'active' for row in m.get('authority_publications', {}).values()):
                raise OSError('staged cursor save failed')
        with patch.object(self.w.s, 'save', side_effect=save):
            with self.assertRaisesRegex(OSError, 'staged cursor save failed'):
                self.w._publish_chunk(m, job)
        self.w.status_writer.drain()
        self.w.fact_fast.assert_not_called()
        self.assertFalse(m.get('voiced_keys'))
        self.assertTrue(all(job['ckey'] not in json.dumps(doc) for doc in sent))
        self.assertEqual((a.publications('car')[0]['state'], a.publications('car')[0]['announced']),
                         ('withdrawn', False))

    def test_status_guards_do_not_alias_equal_full_keys_in_distinct_physical_buckets(self):
        sent = []
        writer = iw.StatusWriter(upload=lambda key, raw: (sent.append(json.loads(raw)) or (True, '')))
        car, phone = iw.PublicationGate(), iw.PublicationGate()
        car.admit(); phone.retire()
        key = 'progress/same-full-key.ogg'
        writer.put('status/fixture.json', {'spoken_key': key, 'earshot_key': key},
                   publications={(('spoken_key',), key): car, (('earshot_key',), key): phone})
        writer.drain()
        self.assertEqual(sent, [{'spoken_key': key, 'earshot_key': None}])

    def test_cancel_before_transport_admission_preserves_unrelated_active_across_watcher_restart(self):
        a, m, _, _, _ = self.make()
        state = iw.State(self.root / 'before-admission-state')
        state.memos[m['key']] = m
        self.w.s = state
        other = self.memo(agent='tile-b', reply_stamp='2026-11-22T01:00:00Z', reply_text='other',
                          status='active', stage='speak', received_ts=time.time(), command_id='other-command')
        self.speak(other)
        entered, release = threading.Event(), threading.Event()
        begin = a.begin_publication
        def paused(*args, **kwargs):
            gen = begin(*args, **kwargs); entered.set()
            if not release.wait(4): raise RuntimeError('test timeout')
            return gen
        errors = []
        def run():
            try: self.speak(m)
            except BaseException as error: errors.append(error)
        with patch.object(a, 'begin_publication', side_effect=paused):
            worker = threading.Thread(target=run); worker.start()
            try:
                self.assertTrue(entered.wait(3)); self.w.cancel_memo(m)
            finally: release.set(); worker.join(5)
        self.assertFalse(worker.is_alive()); self.assertEqual(len(errors), 1)
        self.assertEqual([r['state'] for r in a.publications('car')], ['active', 'aborted'])
        self.assertFalse(a.publications('car')[-1]['transport_started'])
        self.assertEqual(len(self.w.withdrawal_coordinator.transport.objects), 1)
        snapshot = json.loads(Authority(a.path).snapshot('car', 'epoch', 'device'))
        self.assertEqual([row['key'] for row in snapshot['active']], [other['reply_key']])
        watcher = iw.Watcher(iw.State(state.dir), withdrawal_coordinator=self.w.withdrawal_coordinator, withdrawal_route='car')
        self.addCleanup(lambda: [p.shutdown(wait=True) for p in watcher.pools.values()])
        self.assertFalse(watcher._audio_draining(watcher.s.memos[m['key']]))
        self.assertEqual(len(json.loads(a.snapshot('car', 'epoch', 'device'))['active']), 1)

    def test_real_hold_worker_refreshes_after_put_for_call_onset_end_and_car_exemption(self):
        original_root = self.root
        for scenario in ('no-call', 'call-onset', 'call-ended', 'car-exempt', 'car-expired'):
            with self.subTest(scenario=scenario):
                self.root = original_root / scenario; self.root.mkdir()
                a, m, _, entered, release = self.make(block=True)
                m.update(stage='converse', status='active', command_id=None, reply_stamp=None)
                self.w.hold_last = {}
                finished = threading.Event(); errors = []
                actual = self.w._hold_run
                def run(*args, **kwargs):
                    try: return actual(*args, **kwargs)
                    except BaseException as error: errors.append(error)
                    finally: finished.set()
                answer = {'on_call': False}
                thread_type = threading.Thread
                threads = []
                def spawn(*args, **kwargs):
                    thread = thread_type(*args, **kwargs); threads.append(thread); return thread
                with patch.object(iw, 'HOLD_CUE_S', .001), patch.object(iw, 'HOLD_CUE2_S', 0), \
                     patch.object(iw, 'HOLD_CUE3_S', 0), patch.object(iw, 'CALL_GATE', True), \
                     patch.object(iw, 'CALL_CACHE_S', 999), patch.dict(iw._CALL, {'at': None, 'state': {'on_call': False}}), \
                     patch.object(iw, 'fetch_operator', side_effect=lambda: dict(answer)) as fetch, \
                     patch.object(iw.mc_, 'probe_audio', return_value={'duration': .2}), \
                     patch.object(iw.threading, 'Thread', side_effect=spawn), patch.object(self.w, '_hold_run', side_effect=run):
                    stop = self.w.start_hold_cues(m)
                    try:
                        self.assertTrue(entered.wait(3))
                        if scenario == 'call-onset': answer['on_call'] = True
                        if scenario == 'call-ended': answer.update(on_call=True); answer.update(on_call=False)
                        if scenario in ('car-exempt', 'car-expired'):
                            answer.update(on_call=True, in_car=True, car_device='synthetic-car',
                                          car_since='2026-12-17T00:00:00Z',
                                          car_expires_at=time.time() + (100 if scenario == 'car-exempt' else -1))
                    finally: release.set()
                    self.assertTrue(finished.wait(5)); stop.set()
                    for thread in threads:
                        thread.join(3); self.assertFalse(thread.is_alive())
                    self.assertEqual(errors, [])
                    self.assertGreaterEqual(fetch.call_count, 2, 'post-PUT answer was served from pre-PUT cache')
                    if scenario in ('call-onset', 'car-expired'):
                        self.assertFalse(m.get('narr_key'))
                        self.w.fact_fast.assert_not_called()
                        self.assertFalse(a.is_active(a.publications('car')[0]['generation']))
                        with self.assertRaises(UnresolvedPublication): a.snapshot('car', 'epoch', 'device')
                    else:
                        self.assertTrue(m.get('narr_key'))
                        self.assertTrue(a.publications('car')[0]['announced'])
                        self.assertEqual(len(json.loads(a.snapshot('car', 'epoch', 'device'))['active']), 1)
