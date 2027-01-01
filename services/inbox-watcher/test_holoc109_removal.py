"""HOLOC-109: the physical removal path behind the generation-bound withdrawal authority.

Real Watcher entrypoints (step_speak, step_mirror, _publish_chunk, retract_reply, cancel_memo, _audio_attempt, tick,
shutdown, restart) drive a real Authority + Coordinator over an in-memory transport. Synthetic receipts stand in for
enrolled consumers; nothing here attests a real inventory, enrolls a device or touches a bucket.

The AC1 regression is written so it also runs on baseline 60d25ce (which predates the ledger): there it must fail
because `retract_reply` ran `mc rm` while holding Watcher.mu. See HOLOC-109-removal-worker.md for the recorded failure.
"""
import json
import subprocess
import threading
import time
import unittest
from unittest.mock import Mock, patch

import test_assigned_voices as fixtures
from test_inbox_watcher import iw

try:
    from withdrawal_authority import Authority, UnresolvedPublication, VERSION
    from withdrawal_coordinator import Coordinator
except ImportError:  # baseline 60d25ce: only the AC1 regression below is meaningful there
    Authority = Coordinator = UnresolvedPublication = VERSION = None

STAMP = '2026-11-22T01:00:00Z'


class Crash(BaseException):
    """A process death at an exact boundary: escapes every `except Exception` in the watcher."""


class Store:
    """In-memory transport mirroring McTransport: put/list/get/remove + canonical_namespace.

    remove() returns whether the object was present; absent counts as removed (idempotent)."""
    def __init__(self):
        self.objects = {}
        self.puts = []
        self.remove_calls = []
        self.on_put = None
        self.on_remove = None

    def canonical_namespace(self, route):
        return 'https://private.invalid/' + route

    def put(self, route, key, raw):
        self.puts.append((route, key))
        if self.on_put is not None:
            self.on_put(route, key)
        self.objects[(route, key)] = raw

    def list(self, route, key):
        raw = self.objects.get((route, key))
        return [] if raw is None else [dict(key=key, size=len(raw), last_modified='2026-12-18T01:02:03.456Z')]

    def get(self, route, key):
        return self.objects[(route, key)]

    def remove(self, route, key):
        self.remove_calls.append((route, key))
        if self.on_remove is not None:
            self.on_remove(route, key)
        return self.objects.pop((route, key), None) is not None


class RemovalBase(unittest.TestCase):
    config = fixtures.AssignedVoices.config
    fake_synth = fixtures.AssignedVoices.fake_synth
    memo = fixtures.AssignedVoices.memo

    def setUp(self):
        fixtures.AssignedVoices.setUp(self)
        # The bus subprocess is never used by these tests.
        p = patch.object(iw, 'run', side_effect=AssertionError('bus subprocess forbidden'))
        p.start()
        self.addCleanup(p.stop)
        self.enrollments = [('epoch', 'device')]
        start = self.w._start_removal

        def start_and_settle(reason='drain'):  # one pass per call, finished before the test goes on
            start(reason)
            self.settle(self.w)
        self.w._start_removal = start_and_settle

    # -- fixtures ------------------------------------------------------------------------------------------------

    def make(self, enrollments=(('epoch', 'device'),), durable=False):
        if durable:
            self.w.s = iw.State(self.root / 'state')
        a = Authority.initialize(self.root / 'authority.sqlite')
        a.add_route('car', kind='car')
        for enrollment, device in enrollments:
            a.add_enrollment('car', enrollment, device)
        self.enrollments = list(enrollments)
        store = Store()
        self.w.withdrawal_coordinator = Coordinator(a, self.root, store)
        self.w.withdrawal_route = 'car'
        self.w._recover_authority()
        self.w.fact_fast = Mock()
        self.a, self.store = a, store
        return a, store

    def new_memo(self, **kw):
        return self.memo(reply_stamp=STAMP, reply_text='fixture', received_ts=time.time(), status='active',
                         stage='speak', **kw)

    def job(self, m, i=1, n=2, text='hello'):
        owner = {}
        audio, engine = self.w._synth(m, text, self.root, publication=owner)
        stamp = iw.mc_.parse_iso(m['reply_stamp'])
        return dict(i=i, n=n, text=text, audio=audio, ckey=iw.chunk_key_for(stamp, m['agent'], m['memo_id'], i, n),
                    rkey=iw.reply_key_for(stamp, m['agent'], m['memo_id']), owner=owner, tts_s=.1, engine=engine,
                    t_speak=time.time())

    def published_chunk(self, m):
        job = self.job(m)
        self.w._publish_chunk(m, job)
        self.assertIn(('car', job['ckey']), self.store.objects)
        return job

    def speak(self, m):
        with patch.object(iw, 'synthesize', side_effect=self.fake_synth), \
             patch.object(iw, 'split_for_speech', return_value=['hello']):
            self.w.step_speak(m)

    def receipt(self, a, row, enrollment, device, route='car'):
        a.receipt(device, dict(version=VERSION, route_id=route, enrollment_id=enrollment, request_id=row['request'],
                               channel=row['channel'], key=row['key'], generation=row['generation'],
                               result='withdrawn'))

    def withdrawn(self, a, route='car'):
        return [row for row in a.publications(route) if row['request']]

    def active(self, a, route='car'):
        return [row['generation'] for row in a.publications(route) if row['state'] == 'active']

    def complete_quorum(self, a, route='car', enrollments=None):
        if a.inventory_status(route) != 'complete':
            a.set_inventory_complete(route, True)
        for row in self.withdrawn(a, route):
            for enrollment, device in (enrollments or self.enrollments):
                self.receipt(a, row, enrollment, device, route)

    def drain(self, watcher=None):
        (watcher or self.w)._drain_withdrawn_audio()

    def settle(self, watcher):
        """Wait for the removal thread, when there is one (containment has none)."""
        thread = getattr(watcher, '_removal_thread', None)
        if thread is not None:
            thread.join(10)
            self.assertFalse(thread.is_alive())

    def reopen(self, store=None):
        """A new process: fresh State over the same state.json, fresh Authority over the same ledger."""
        state = iw.State(self.w.s.dir)
        watcher = iw.Watcher(state, status_writer=iw.StatusWriter(upload=lambda key, body: (True, '')),
                             withdrawal_coordinator=Coordinator(Authority(self.a.path), self.root, store or self.store),
                             withdrawal_route='car')
        for pool in watcher.pools.values():
            self.addCleanup(pool.shutdown, wait=True)
        self.settle(watcher)  # the startup drain
        watcher.desk = self.w.desk
        watcher.fact = Mock()
        watcher.fact_fast = Mock()
        return watcher, state

    def persisted_intents(self, m):
        return json.loads(self.w.s.path.read_text())['memos'][m['key']].get('audio_withdrawals') or {}


class RemovalNeverHoldsMu(RemovalBase):
    """AC1: a blocked removal never holds Watcher.mu (no SQLite, mc or transport I/O under the state lock)."""

    def announced_reply_without_ledger(self, m):
        # Baseline 60d25ce has no ledger: an announced reply is just its memo cursors.
        stamp = iw.mc_.parse_iso(m['reply_stamp'])
        rkey = iw.reply_key_for(stamp, m['agent'], m['memo_id'])
        m.update(stage='mirror', reply_key=rkey, voiced_one=rkey,
                 reply_up={'rkey': rkey, 'chunks': 1, 'late': False, 'escalated': False, 'up_ts': time.time()})

    def test_ac1_blocked_rm_never_holds_watcher_mu(self):
        """memo:cancel lands during the phone-copy decision -> retract_reply; the removal blocks; another thread must
        still take mu. On 60d25ce this fails: retract_reply ran `mc rm` inside step_mirror's mu section."""
        entered, release = threading.Event(), threading.Event()
        seen = []

        def block(where, target):
            seen.append((where, target))
            entered.set()
            if not release.wait(10):
                raise RuntimeError('test timed out')

        def legacy_mc(*args, timeout=60):
            if args and args[0] == 'rm':
                block('mc rm', args[-1])
                return subprocess.CompletedProcess(args, 0, '', '')
            raise AssertionError(f'unexpected mc call {args}')

        if Authority is not None:
            a, store = self.make()
            store.on_remove = lambda route, key: block('transport.remove', key)
            m = self.new_memo()
            self.speak(m)  # the real authority publication of the full reply
        else:
            m = self.new_memo()
            self.announced_reply_without_ledger(m)
        rkey = m['reply_up']['rkey']

        def phone(*args, **kwargs):
            with self.w.mu:
                m['status'] = iw.CANCELLED
            return None

        errors = []

        def work():
            try:
                self.w.step_mirror(m)
                if Authority is not None:
                    # Removal waits for every consumer's receipt; then the ordinary drain removes it.
                    self.complete_quorum(a)
                    self.drain()
            except BaseException as exc:  # noqa: BLE001 - surfaced below
                errors.append(exc)

        with patch.object(iw.mc_, 'mc', side_effect=legacy_mc), patch.object(self.w, '_phone_copy', side_effect=phone):
            thread = threading.Thread(target=work, daemon=True)
            thread.start()
            try:
                self.assertTrue(entered.wait(10), f'removal never started: {errors}')
                got = self.w.mu.acquire(timeout=1)
                if got:
                    self.w.mu.release()
                self.assertTrue(got, f'removal held Watcher.mu while blocked in {seen[0][0]}')
            finally:
                release.set()
                thread.join(10)
        self.assertFalse(thread.is_alive())
        self.assertEqual(errors, [])
        self.assertEqual(seen, [('transport.remove', rkey)])
        self.assertNotIn(('car', rkey), store.objects)
        self.assertEqual(a.removal_inventory('car'), [])
        self.assertNotIn(rkey, m.get('audio_withdrawals') or {})
        self.assertFalse(self.w._withdrawn_audio.get(m['key']))

    def entry_removal_never_holds_mu(self, entry):
        a, store = self.make(durable=True)
        m = self.new_memo()
        job = self.published_chunk(m)
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        with self.w.mu:
            m['next_at'] = time.time() + 3600  # the tick must not advance this memo
            self.w.s.save()
        watcher, state = self.reopen()
        watcher.flush_outbox = Mock()
        self.assertEqual(store.remove_calls, [])  # constructor drain ran: quorum still incomplete
        self.complete_quorum(a)
        entered, release = threading.Event(), threading.Event()

        def blocked(route, key):
            entered.set()
            if not release.wait(10):
                raise RuntimeError('test timed out')
        store.on_remove = blocked
        (self.root / 'control').mkdir(exist_ok=True)
        try:
            with patch.object(iw, 'STATE_DIR', self.root), patch.object(iw, 'REMOVAL_SHUTDOWN_WAIT_S', 0.05):
                watcher.tick(discover=False)  # returns while the object store still hangs (M1)
                self.assertTrue(entered.wait(10), 'the tick never started a removal')
                self.assertTrue(watcher._removal_thread.is_alive())
                watcher.tick(discover=False)  # a second tick neither waits nor starts a second remover
                if entry == 'shutdown':
                    watcher.shutdown(wait=True)
            self.assertTrue(watcher.mu.acquire(timeout=1), f'removal held Watcher.mu across {entry}')
            watcher.mu.release()
        finally:
            release.set()
        self.settle(watcher)
        self.assertEqual(store.remove_calls, [('car', job['ckey'])])
        self.assertEqual(Authority(a.path).removal_inventory('car'), [])
        saved = json.loads(state.path.read_text())['memos'][m['key']].get('audio_withdrawals') or {}
        self.assertNotIn(job['ckey'], saved)
        # The full reply key was queued too but never published: no generation, so it stays retained.
        self.assertIn(job['rkey'], saved)

    def test_ac1_tick_removal_never_holds_mu(self):
        self.entry_removal_never_holds_mu('tick')

    def test_ac1_shutdown_removal_never_holds_mu(self):
        self.entry_removal_never_holds_mu('shutdown')


class QuorumDefersRemoval(RemovalBase):
    """AC2: no removal while any consumer, the inventory or a fence is unresolved; removal follows the FIRST complete
    quorum, and not before."""

    def test_ac2_removal_follows_first_complete_quorum_only(self):
        a, store = self.make(enrollments=(('epoch-a', 'device-a'), ('epoch-b', 'device-b')))
        m = self.new_memo()
        job = self.published_chunk(m)
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        [row] = self.withdrawn(a)
        self.assertEqual(a.removal_inventory('car')[0]['state'], 'pending')

        def none_yet(fence):
            self.drain()
            self.assertEqual(store.remove_calls, [])
            self.assertIn(('car', job['ckey']), store.objects)
            self.assertEqual(a.eligible_removals('car'), [])
            self.assertEqual(a.removal_fence('car'), fence)
            self.assertIn(job['ckey'], m['audio_withdrawals'])

        none_yet('inventory unknown')                      # unknown inventory never forms a quorum
        a.set_inventory_complete('car', True)
        none_yet(None)                                     # no receipt at all
        self.receipt(a, row, 'epoch-a', 'device-a')
        none_yet(None)                                     # one of two consumers still advertises it
        # A replacement epoch: the old epoch's receipt is kept, the new epoch must ALSO prove it.
        a.replace_enrollment('car', 'epoch-a', 'epoch-a2', 'device-a', credential='device-a2')
        none_yet('inventory unknown')
        self.receipt(a, row, 'epoch-b', 'device-b')
        a.set_inventory_complete('car', True)
        none_yet(None)                                     # epoch-a2 has not receipted
        # A new consumer appears before the last receipt: the inventory is unknown again.
        a.add_enrollment('car', 'epoch-c', 'device-c')
        self.receipt(a, row, 'epoch-a2', 'device-a2')
        none_yet('inventory unknown')
        self.receipt(a, row, 'epoch-c', 'device-c')
        none_yet('inventory unknown')
        a.set_inventory_complete('car', True)              # the first complete quorum
        self.drain()
        self.assertEqual(store.remove_calls, [('car', job['ckey'])])
        self.assertNotIn(('car', job['ckey']), store.objects)
        self.assertEqual(a.removal_inventory('car'), [])
        self.assertNotIn(job['ckey'], m.get('audio_withdrawals') or {})
        self.drain()
        self.assertEqual(store.remove_calls, [('car', job['ckey'])])  # once

    def test_ac2_revoked_epoch_without_receipt_blocks_forever(self):
        a, store = self.make(enrollments=(('epoch-a', 'device-a'), ('epoch-b', 'device-b')))
        m = self.new_memo()
        job = self.published_chunk(m)
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        a.replace_enrollment('car', 'epoch-a', 'epoch-a2', 'device-a', credential='device-a2')
        self.complete_quorum(a, enrollments=[('epoch-a2', 'device-a2'), ('epoch-b', 'device-b')])
        with self.assertRaises(ValueError):  # the revoked epoch can never mint its missing proof
            self.receipt(a, self.withdrawn(a)[0], 'epoch-a', 'device-a')
        with patch.object(iw, 'removal_now', return_value=2 ** 40):  # no TTL/age shortcut
            self.drain()
        self.assertEqual(store.remove_calls, [])
        self.assertEqual(a.removal_inventory('car')[0]['state'], 'pending')

    def test_ac2_delayed_publication_on_route_defers_removal(self):
        a, store = self.make()
        m = self.new_memo()
        job = self.published_chunk(m)
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.complete_quorum(a)
        entered, release = threading.Event(), threading.Event()

        def slow_put(route, key):
            if key == 'replies/other.ogg':
                entered.set()
                if not release.wait(10):
                    raise RuntimeError('test timed out')
        store.on_put = slow_put
        publisher = threading.Thread(target=lambda: self.w.withdrawal_coordinator.publish(
            'car', 'replies', 'replies/other.ogg', b'unrelated bytes'), daemon=True)
        publisher.start()
        try:
            self.assertTrue(entered.wait(10))
            self.drain()  # an in-flight (possibly landing) publication fences the whole route
            self.assertEqual(store.remove_calls, [])
            self.assertEqual(a.removal_fence('car'), 'unresolved publication')
        finally:
            release.set()
            publisher.join(10)
        self.assertFalse(publisher.is_alive())
        self.drain()
        self.assertEqual(store.remove_calls, [('car', job['ckey'])])
        self.assertIn(('car', 'replies/other.ogg'), store.objects)

    def test_ac2_failed_publication_is_withdrawn_and_stops_fencing(self):
        a, store = self.make()
        m = self.new_memo()
        job = self.published_chunk(m)
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.complete_quorum(a)

        def failing(route, key):
            raise RuntimeError('ambiguous upload')
        store.on_put = failing
        with self.assertRaisesRegex(RuntimeError, 'ambiguous'):
            self.w.withdrawal_coordinator.publish('car', 'replies', 'replies/other.ogg', b'maybe landed')
        self.assertEqual(a.removal_fence('car'), 'unresolved publication')
        store.on_put = None
        self.drain()
        # The receipted clip goes. The unverified one is withdrawn, and still needs its own receipts.
        self.assertEqual(store.remove_calls, [('car', job['ckey'])])
        self.assertIsNone(a.removal_fence('car'))
        self.assertEqual([row['key'] for row in a.removal_inventory('car')], ['replies/other.ogg'])
        [released] = [kw for event, kw in self.logs if event == 'audio_fence_released']
        self.assertEqual((released['key'], released['state']), ('replies/other.ogg', 'failed'))

    def test_ac2_unresolved_generation_needs_its_own_receipts(self):
        """A generation retired before announcement (cancel between finish and mark) carries an unresolved fence."""
        a, store = self.make()
        m = self.new_memo()
        job = self.job(m)
        real = a.mark_announced

        def cancel_then_mark(generation):
            self.w.cancel_memo(m)
            return real(generation)
        with patch.object(a, 'mark_announced', side_effect=cancel_then_mark):
            try:
                self.w._publish_chunk(m, job)
            except Exception:  # noqa: BLE001 - the retired generation refuses its announcement
                pass
        self.assertTrue(a.removal_inventory('car'))
        self.assertEqual(a.removal_fence('car'), 'unresolved generation')
        a.set_inventory_complete('car', True)
        self.drain()
        self.assertIsNone(a.removal_fence('car'))       # released ...
        self.assertEqual(store.remove_calls, [])         # ... but never removed without the receipts


class FailedRemovalRetries(RemovalBase):
    """AC3: a failed removal is retried with backoff and never forgotten; a crash is drained on restart."""

    def test_ac3_failed_rm_is_retried_with_doubling_backoff(self):
        a, store = self.make()
        m = self.new_memo()
        job = self.published_chunk(m)
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.complete_quorum(a)
        clock = [1_000_000]
        failures = [RuntimeError('minio unavailable'), OSError('connection reset')]

        def flaky(route, key):
            if failures:
                raise failures.pop(0)
        store.on_remove = flaky
        with patch.object(iw, 'removal_now', side_effect=lambda: clock[0]):
            self.drain()
            [row] = a.removal_inventory('car')
            self.assertEqual((row['state'], row['attempts'], row['retry_at']), ('failed', 1, clock[0] + 30))
            self.assertIn('minio unavailable', row['error'])
            self.assertIn(job['ckey'], m['audio_withdrawals'])          # never dropped on failure
            self.assertIn(('car', job['ckey']), store.objects)
            self.drain()
            clock[0] += 29
            self.drain()
            self.assertEqual(len(store.remove_calls), 1)                 # backoff honoured
            clock[0] += 1
            self.drain()
            [row] = a.removal_inventory('car')
            self.assertEqual((row['state'], row['attempts'], row['retry_at']), ('failed', 2, clock[0] + 60))
            clock[0] += 59
            self.drain()
            self.assertEqual(len(store.remove_calls), 2)
            clock[0] += 1
            self.drain()
        self.assertEqual(len(store.remove_calls), 3)
        self.assertEqual(a.removal_inventory('car'), [])
        self.assertNotIn(('car', job['ckey']), store.objects)
        self.assertNotIn(job['ckey'], m.get('audio_withdrawals') or {})

    def test_backoff_doubles_and_caps(self):
        self.assertEqual([iw.removal_backoff(n) for n in (1, 2, 3, 4, 5, 6, 99)], [30, 60, 120, 240, 480, 900, 900])

    def test_ac3_crash_between_enqueue_and_rm_is_drained_on_restart(self):
        a, store = self.make(durable=True)
        m = self.new_memo()
        job = self.published_chunk(m)
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.complete_quorum(a)
        self.assertIn(job['ckey'], self.persisted_intents(m))
        # Crash: this process never drains again. A new process over the same state.json and ledger:
        watcher, state = self.reopen()
        self.assertEqual(store.remove_calls, [('car', job['ckey'])])     # the startup drain
        self.assertNotIn(('car', job['ckey']), store.objects)
        self.assertEqual(Authority(a.path).removal_inventory('car'), [])
        saved = json.loads(state.path.read_text())['memos'][m['key']].get('audio_withdrawals') or {}
        self.assertNotIn(job['ckey'], saved)
        self.assertNotIn(job['ckey'], watcher._withdrawn_audio.get(m['key'], set()))

    def test_ac3_crash_after_rm_before_record_is_idempotent_on_restart(self):
        a, store = self.make(durable=True)
        m = self.new_memo()
        job = self.published_chunk(m)
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.complete_quorum(a)
        with patch.object(a, 'record_removal_success', side_effect=Crash('process died after rm')):
            with self.assertRaises(Crash):
                self.w._remove_withdrawn_audio(budget_s=10)
        self.assertNotIn(('car', job['ckey']), store.objects)            # the object is gone ...
        self.assertEqual(a.removal_inventory('car')[0]['state'], 'pending')  # ... but not yet recorded
        self.assertIn(job['ckey'], self.persisted_intents(m))
        watcher, state = self.reopen()
        self.assertEqual(store.remove_calls, [('car', job['ckey'])] * 2)  # absent on retry = removed
        self.assertEqual(Authority(a.path).removal_inventory('car'), [])
        saved = json.loads(state.path.read_text())['memos'][m['key']].get('audio_withdrawals') or {}
        self.assertNotIn(job['ckey'], saved)


class IdempotentAndNewerRoundSafe(RemovalBase):
    """AC4: an already-removed object is success; a newer round's object is never removed."""

    def test_ac4_already_removed_object_is_success(self):
        a, store = self.make()
        m = self.new_memo()
        job = self.published_chunk(m)
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.complete_quorum(a)
        del store.objects[('car', job['ckey'])]                          # gone already (another remover, a crash)
        self.drain()
        self.assertEqual(store.remove_calls, [('car', job['ckey'])])
        self.assertEqual(a.removal_inventory('car'), [])
        self.assertNotIn(job['ckey'], m.get('audio_withdrawals') or {})
        self.assertFalse(any(event == 'audio_removal_failed' for event, _ in self.logs))
        self.drain()
        self.assertEqual(len(store.remove_calls), 1)

    def test_ac4_newer_round_object_is_never_removed(self):
        a, store = self.make()
        m = self.new_memo()
        job = self.published_chunk(m)
        old = a.publications('car')[0]['generation']
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.complete_quorum(a)                                            # gen 1 is removable ... until
        m['voice_lock'] = {**m['voice_lock'], 'lock_id': 'next-lock'}
        job['owner'] = self.w._reply_owner(m)
        self.w._publish_chunk(m, job)                                      # a newer round re-publishes the key
        new = a.publications('car')[-1]['generation']
        self.assertTrue(a.is_active(new))
        for _ in range(2):
            self.drain()
        self.assertEqual(store.remove_calls, [])
        self.assertIn(('car', job['ckey']), store.objects)
        self.assertEqual(a.eligible_removals('car'), [])
        ns = store.canonical_namespace('car')
        self.assertFalse(a.removal_eligible('car', old, key=job['ckey'], namespace=ns))
        with self.assertRaisesRegex(ValueError, 'stale'):
            a.record_removal_success('car', old)
        self.assertEqual(m['voiced_keys']['1'], job['ckey'])               # the newer cursor is untouched
        # The newer round is withdrawn and receipted in turn: only ITS generation is removed; the superseded
        # gen-1 obligation is retained unchanged (never retargeted, never removable).
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.complete_quorum(a)
        self.drain()
        self.assertEqual(store.remove_calls, [('car', job['ckey'])])
        self.assertEqual([row['generation'] for row in a.removal_inventory('car')], [old])

    def test_ac4_removal_and_newer_publish_of_same_key_serialize(self):
        """The remover holds the publication key lock: a newer PUT of the same key cannot interleave."""
        a, store = self.make()
        m = self.new_memo()
        job = self.published_chunk(m)
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.complete_quorum(a)
        removing, release, put_seen = threading.Event(), threading.Event(), threading.Event()

        def slow_remove(route, key):
            removing.set()
            if not release.wait(10):
                raise RuntimeError('test timed out')
        store.on_remove = slow_remove
        store.on_put = lambda route, key: put_seen.set()
        m['voice_lock'] = {**m['voice_lock'], 'lock_id': 'next-lock'}
        newer = dict(job, owner=self.w._reply_owner(m))
        errors = []

        def remover():
            try:
                self.drain()
            except BaseException as exc:  # noqa: BLE001
                errors.append(exc)

        def publisher():
            try:
                self.w._publish_chunk(m, newer)
            except BaseException as exc:  # noqa: BLE001
                errors.append(exc)
        threads = [threading.Thread(target=remover, daemon=True)]
        threads[0].start()
        try:
            self.assertTrue(removing.wait(10))
            threads.append(threading.Thread(target=publisher, daemon=True))
            threads[1].start()
            self.assertFalse(put_seen.wait(0.5), 'a newer PUT ran while the old generation was being removed')
        finally:
            release.set()
            for t in threads:
                t.join(10)
        self.assertEqual(errors, [])
        self.assertTrue(put_seen.is_set())
        self.assertIn(('car', job['ckey']), store.objects)                 # the newer bytes survive
        self.assertTrue(a.is_active(a.publications('car')[-1]['generation']))
        self.assertEqual(a.removal_inventory('car'), [])

    def test_confirmed_removal_keeps_an_intent_of_another_round(self):
        """Only the removed generation's own round is cleared from state.json; a legacy (roundless) or other-round
        intent for the same name stays queued (the ledger, not state.json, decides what is removed)."""
        for intent in ({'attempts': 0, 'next_at': 0}, {'attempts': 0, 'next_at': 0, 'round': 'another-round'}):
            with self.subTest(intent=intent):
                self.w.s = iw.State(self.root / f"state-{intent.get('round', 'legacy')}")
                a, store = self.make()
                m = self.new_memo()
                job = self.published_chunk(m)
                self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
                self.complete_quorum(a)
                with self.w.mu:
                    m['audio_withdrawals'][job['ckey']] = dict(intent)
                self.drain()
                self.assertEqual(store.remove_calls, [('car', job['ckey'])])
                self.assertEqual(a.removal_inventory('car'), [])
                self.assertEqual(m['audio_withdrawals'][job['ckey']], intent)
                self.assertIn(job['ckey'], self.w._withdrawn_audio[m['key']])
                (self.root / 'authority.sqlite').unlink()

    def test_publisher_holding_key_defers_removal_without_failure(self):
        a, store = self.make()
        m = self.new_memo()
        job = self.published_chunk(m)
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.complete_quorum(a)
        coordinator = self.w.withdrawal_coordinator
        with coordinator._key_lock(store.canonical_namespace('car'), job['ckey']):
            self.drain()
        self.assertEqual(store.remove_calls, [])
        self.assertEqual(a.removal_inventory('car')[0]['state'], 'pending')  # deferred, not a recorded failure
        self.drain()
        self.assertEqual(store.remove_calls, [('car', job['ckey'])])

    def test_changed_transport_namespace_refuses_removal(self):
        a, store = self.make()
        m = self.new_memo()
        job = self.published_chunk(m)
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.complete_quorum(a)
        store.canonical_namespace = lambda route: 'https://private.invalid/moved-' + route
        self.drain()
        self.assertEqual(store.remove_calls, [])
        self.assertIn(('car', job['ckey']), store.objects)
        self.assertEqual(a.removal_inventory('car')[0]['state'], 'pending')


class SingleWithdrawalPath(RemovalBase):
    """Every cancel/retract/attempt path feeds the one authority queue; nothing else deletes."""

    def test_idle_cancel_removes_after_quorum(self):
        a, store = self.make()
        m = self.new_memo()
        job = self.published_chunk(m)
        self.w.cancel_memo(m)
        self.drain()
        self.assertEqual(store.remove_calls, [])
        self.complete_quorum(a)
        self.drain()
        self.assertEqual(store.remove_calls, [('car', job['ckey'])])
        self.assertNotIn(job['ckey'], m.get('audio_withdrawals') or {})

    def test_inflight_cancel_during_put_is_ambiguous_and_retained(self):
        a, store = self.make()
        m = self.new_memo()
        job = self.job(m)
        entered, release = threading.Event(), threading.Event()

        def blocked(route, key):
            entered.set()
            if not release.wait(10):
                raise RuntimeError('test timed out')
        store.on_put = blocked
        errors = []
        thread = threading.Thread(target=lambda: self._run(errors, self.w._publish_chunk, m, job), daemon=True)
        thread.start()
        try:
            self.assertTrue(entered.wait(10))
            self.w.cancel_memo(m)
        finally:
            release.set()
            thread.join(10)
        self.assertTrue(errors)
        self.assertEqual(a.publications('car')[0]['state'], 'cancelled')
        a.set_inventory_complete('car', True)
        self.drain()
        self.assertEqual(store.remove_calls, [])                           # possible bytes: withdrawn, retained
        self.assertIsNone(a.removal_fence('car'))
        self.assertEqual(len(a.removal_inventory('car')), 1)

    def test_attempt_cleanup_after_announcement_removes_after_quorum(self):
        a, store = self.make()
        m = self.new_memo()
        job = self.job(m)
        with self.w._audio_attempt(m, job['owner']):
            self.w._publish_chunk(m, job)
            self.w.cancel_memo(m)                                          # lands while the attempt still runs
        self.drain()
        self.assertEqual(store.remove_calls, [])
        self.complete_quorum(a)
        self.drain()
        self.assertEqual(store.remove_calls, [('car', job['ckey'])])

    def test_unknown_owner_orphans_are_never_removed(self):
        a, store = self.make()
        m = self.new_memo()
        job = self.published_chunk(m)
        store.objects[('car', 'replies/orphan.ogg')] = b'unbound'
        self.assertEqual(self.w._discard_audio({'replies/orphan.ogg'}), {'replies/orphan.ogg': False})
        with self.w.mu:
            self.w._queue_audio_withdrawal(m, ['replies/bare-key.ogg'])  # no owner: unbound generation
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.complete_quorum(a)
        self.drain()
        self.assertEqual(store.remove_calls, [('car', job['ckey'])])
        self.assertIn(('car', 'replies/orphan.ogg'), store.objects)
        orphans = self.w.s.data['orphan_audio_withdrawals']
        self.assertEqual(orphans['replies/orphan.ogg'], {'reason': 'unknown_owner'})
        self.assertEqual(orphans['replies/bare-key.ogg'], {'reason': 'unbound_generation'})

    def test_drain_called_under_mu_refuses_removal(self):
        a, store = self.make()
        m = self.new_memo()
        job = self.published_chunk(m)
        self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.complete_quorum(a)
        with self.w.mu:
            self.w._remove_withdrawn_audio(budget_s=10)
        self.assertEqual(store.remove_calls, [])
        self.assertIn('audio_removal_under_mu_refused', [event for event, _ in self.logs])
        self.drain()
        self.assertEqual(store.remove_calls, [('car', job['ckey'])])

    @staticmethod
    def _run(errors, fn, *args):
        try:
            fn(*args)
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)


class WorkerAndVisibility(RemovalBase):
    """HOLOC-127: one bad item never stops a pass, and nothing is skipped in silence."""

    def removable(self, a, *memo_ids):
        jobs = []
        for memo_id in memo_ids or ('one',):
            m = self.new_memo(key=f'inbox/{memo_id}.webm', memo_id=memo_id)
            job = self.published_chunk(m)
            self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
            jobs.append((m, job))
        self.complete_quorum(a)
        return jobs

    def events(self, name):
        return [kw for event, kw in self.logs if event == name]

    def test_one_failing_cancellation_stops_neither_the_others_nor_removal(self):
        a, store = self.make()
        [(_, job)] = self.removable(a)
        real = a.cancel_owner
        self.w.s.data['authority_cancellations'] = [
            dict(route='car', memo_key=key, owner=self.w._owner_binding(job['owner'])) for key in ('bad', 'good')]

        def cancel(route, memo_key, owner):
            if memo_key == 'bad':
                raise OSError('disk')
            return real(route, memo_key, owner)
        with patch.object(a, 'cancel_owner', side_effect=cancel):
            self.drain()
            self.assertEqual([t['memo_key'] for t in self.w.s.data['authority_cancellations']], ['bad'])
            self.assertEqual(store.remove_calls, [('car', job['ckey'])])
            self.assertEqual(len(self.events('authority_cancellation_failed')), 1)
            with self.assertRaises(OSError):  # a direct caller still learns of it
                self.w._flush_authority_cancellations()

    def test_a_skipped_removal_is_logged_once(self):
        a, store = self.make()
        [(_, job)] = self.removable(a)
        with self.w.withdrawal_coordinator._key_lock(store.canonical_namespace('car'), job['ckey']):
            self.drain()
            self.drain()
        self.assertEqual([row['key'] for row in self.events('audio_removal_skipped')], [job['ckey']])

    def test_a_spent_budget_defers_the_rest(self):
        a, store = self.make()
        self.removable(a, 'one', 'two')
        self.w._remove_withdrawn_audio(budget_s=0)
        self.assertEqual(store.remove_calls, [])
        self.assertEqual(len(self.events('audio_removal_deferred')), 1)
        self.drain()
        self.assertEqual(len(store.remove_calls), 2)

    def test_scan_failure_is_logged_with_its_reason_and_retried(self):
        a, store = self.make()
        self.removable(a)
        with patch.object(a, 'eligible_removals', side_effect=OSError('disk')):
            self.w._remove_withdrawn_audio(budget_s=5, reason='startup')
        self.assertEqual([(row['route'], row['reason']) for row in self.events('audio_removal_scan_failed')],
                         [('car', 'startup')])
        self.drain()
        self.assertEqual(len(store.remove_calls), 1)

    def test_no_removal_starts_once_the_watcher_stops(self):
        a, store = self.make()
        self.removable(a)
        self.w._removal_stopped = True
        self.drain()
        self.w._remove_withdrawn_audio(budget_s=5)
        self.assertEqual(store.remove_calls, [])
        self.assertEqual(len(a.removal_inventory('car')), 1)

    def test_a_crash_before_the_bookkeeping_is_finished_at_the_next_start(self):
        a, store = self.make(durable=True)
        [(m, job)] = self.removable(a)
        with patch.object(self.w, '_forget_removed_intent', side_effect=Crash('died')):
            with self.assertRaises(Crash):
                self.w._remove_withdrawn_audio(budget_s=5)
        self.assertEqual(a.removal_inventory('car'), [])
        self.assertIn(job['ckey'], self.persisted_intents(m))
        self.reopen()
        self.assertNotIn(job['ckey'], self.persisted_intents(m))

    def test_bookkeeping_that_fails_at_startup_is_still_owed_to_the_next_pass(self):
        a, store = self.make(durable=True)
        [(m, job)] = self.removable(a)
        with patch.object(self.w, '_forget_removed_intent', side_effect=Crash('died')):
            with self.assertRaises(Crash):
                self.w._remove_withdrawn_audio(budget_s=5)
        with patch.object(Authority, 'removed_publications', side_effect=OSError('disk')):
            watcher, _ = self.reopen()
        self.assertIn(job['ckey'], self.persisted_intents(m))
        self.drain(watcher)
        self.settle(watcher)
        self.assertNotIn(job['ckey'], self.persisted_intents(m))

    def test_retract_reports_a_cancellation_that_did_not_happen(self):
        a, store = self.make()
        m = self.new_memo()
        job = self.published_chunk(m)
        with patch.object(a, 'cancel_owner', side_effect=OSError('disk')):
            with self.assertRaises(OSError):
                self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.assertEqual(len(self.active(a)), 1)  # the clip really is still playable
        self.drain()
        self.assertEqual(self.active(a), [])

    def test_retract_is_not_failed_by_another_memos_cancellation(self):
        a, store = self.make()
        m = self.new_memo()
        job = self.published_chunk(m)
        real = a.cancel_owner
        self.w.s.data['authority_cancellations'] = [
            dict(route='car', memo_key='other', owner=self.w._owner_binding(job['owner']))]

        def cancel(route, memo_key, owner):
            if memo_key == 'other':
                raise OSError('disk')
            return real(route, memo_key, owner)
        with patch.object(a, 'cancel_owner', side_effect=cancel):
            self.w.retract_reply(m, job['rkey'], None, owner=job['owner'])
        self.assertEqual(self.active(a), [])

    def test_an_earshot_route_is_removed_from_its_own_bucket(self):
        a, store = self.make()
        a.add_route('phone')
        a.add_enrollment('phone', 'epoch-p', 'device-p')
        self.w.withdrawal_routes = {iw.mc_.BUCKET: 'car', iw.EARSHOT_BUCKET: 'phone'}
        generation = self.w.withdrawal_coordinator.publish('phone', 'desk', 'desk/a.ogg', b'clip')
        a.withdraw('phone', 'desk', 'desk/a.ogg', generation)
        self.drain()
        self.assertEqual(store.remove_calls, [])
        self.complete_quorum(a, 'phone', [('epoch-p', 'device-p')])
        self.drain()
        self.assertEqual(store.remove_calls, [('phone', 'desk/a.ogg')])


class ContainmentWithoutAuthority(RemovalBase):
    """No authority (production today): zero object I/O, everything retained, one quiet log line."""

    def test_containment_drain_never_touches_objects(self):
        self.w.s = iw.State(self.root / 'containment-state')
        m = self.new_memo()
        stamp = iw.mc_.parse_iso(m['reply_stamp'])
        rkey = iw.reply_key_for(stamp, m['agent'], m['memo_id'])
        chunk = iw.chunk_key_for(stamp, m['agent'], m['memo_id'], 1, 2)
        m.update(stage='mirror', reply_key=rkey, voiced_keys={'1': chunk}, voiced_n=1,
                 reply_up={'rkey': rkey, 'chunks': 2, 'late': False, 'escalated': False, 'up_ts': time.time()})
        self.w.s.save()
        with patch.object(iw.mc_, 'mc') as mc:
            self.w.retract_reply(m, rkey, None)
            for _ in range(3):
                self.drain()
            self.w._remove_withdrawn_audio(budget_s=10)  # no coordinator: a no-op, never a fallback remover
            mc.assert_not_called()
        self.assertEqual(set(self.persisted_intents(m)), {rkey, chunk})
        self.assertEqual(self.w._withdrawn_audio[m['key']], {rkey, chunk})
        contained = [kw for event, kw in self.logs if event == 'audio_removal_contained']
        self.assertEqual(len(contained), 1)                                # rate limited
        self.assertEqual(contained[0]['memos'], 1)
        self.assertFalse(any(event.startswith('audio_removed') for event, _ in self.logs))


class AuthorityRemovalEligibility(unittest.TestCase):
    """The predicate itself, on a bare ledger (every fence, every epoch, backoff, exact success)."""

    def setUp(self):
        import tempfile
        from pathlib import Path
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / 'ledger.db'
        self.a = Authority.initialize(self.path)
        self.a.add_route('route1')
        self.ns = 'https://private.invalid/bucket'
        self.a.bind_namespace('route1', self.ns)
        self.a.add_enrollment('route1', 'epoch1', 'phone1')

    def publish(self, key='desk/synthetic.ogg'):
        generation = self.a.begin_publication('route1', 'desk', key, '0' * 64, 15)
        self.a.admit_transport(generation)
        self.a.finish_publication(generation, 15, '2026-12-18T00:00:00.123Z')
        self.a.mark_announced(generation)
        return generation

    def receipt(self, request, generation, enrollment='epoch1', device='phone1', key='desk/synthetic.ogg'):
        self.a.receipt(device, dict(version=VERSION, route_id='route1', enrollment_id=enrollment, request_id=request,
                                    channel='desk', key=key, generation=generation, result='withdrawn'))

    def eligible(self, generation, key='desk/synthetic.ogg', now=None):
        return self.a.removal_eligible('route1', generation, key=key, namespace=self.ns, now=now)

    def test_active_generation_is_never_eligible(self):
        generation = self.publish()
        self.a.set_inventory_complete('route1', True)
        self.assertFalse(self.eligible(generation))
        with self.assertRaisesRegex(ValueError, 'stale'):
            self.a.record_removal_success('route1', generation)

    def test_complete_quorum_then_exact_success(self):
        generation = self.publish()
        request = self.a.withdraw('route1', 'desk', 'desk/synthetic.ogg', generation)
        self.assertEqual(self.a.removal_fence('route1'), 'inventory unknown')
        self.a.set_inventory_complete('route1', True)
        self.assertFalse(self.eligible(generation))
        self.receipt(request, generation)
        self.assertIsNone(self.a.removal_fence('route1'))
        self.assertTrue(self.eligible(generation))
        self.assertEqual([r['generation'] for r in self.a.eligible_removals('route1')], [generation])
        self.assertFalse(self.eligible(generation, key='desk/other.ogg'))
        self.assertFalse(self.a.removal_eligible('route1', generation, key='desk/synthetic.ogg',
                                                 namespace='https://private.invalid/elsewhere'))
        self.a.record_removal_success('route1', generation)
        self.assertEqual(self.a.removal_inventory('route1'), [])
        self.assertEqual(self.a.publications('route1')[0]['state'], 'withdrawn')  # history kept
        with self.assertRaisesRegex(ValueError, 'unknown obligation'):
            self.a.record_removal_success('route1', generation)
        # Same-key replacement keeps working after a confirmed removal.
        self.assertTrue(self.a.is_active(self.publish()))

    def test_no_enrollment_is_never_an_empty_quorum(self):
        self.a.add_route('route2')
        self.a.bind_namespace('route2', 'https://private.invalid/other')
        self.a.set_inventory_complete('route2', True)
        self.assertEqual(self.a.removal_fence('route2'), 'no enrolled consumer')

    def test_failed_obligation_honours_retry_at(self):
        generation = self.publish()
        request = self.a.withdraw('route1', 'desk', 'desk/synthetic.ogg', generation)
        self.a.set_inventory_complete('route1', True)
        self.receipt(request, generation)
        self.a.record_removal_failure('route1', generation, error='offline', retry_at=1000)
        self.assertFalse(self.eligible(generation, now=999))
        self.assertTrue(self.eligible(generation, now=1000))
        self.assertEqual(self.a.eligible_removals('route1', now=999), [])
        self.assertEqual(self.a.eligible_removals('route1', now=1000)[0]['attempts'], 1)

    def test_unresolved_anywhere_on_route_fences_every_obligation(self):
        generation = self.publish()
        request = self.a.withdraw('route1', 'desk', 'desk/synthetic.ogg', generation)
        self.a.set_inventory_complete('route1', True)
        self.receipt(request, generation)
        other = self.a.begin_publication('route1', 'desk', 'desk/other.ogg', '1' * 64, 15)
        self.a.admit_transport(other)
        self.a.finish_publication(other, 15, '2026-12-18T00:00:01.000Z')  # active, never announced
        self.assertFalse(self.eligible(generation))
        self.assertEqual(self.a.removal_fence('route1'), 'unresolved publication')
        self.a.recover_unannounced('route1')
        self.assertEqual(self.a.removal_fence('route1'), 'unresolved generation')
        self.assertFalse(self.eligible(generation))

    def test_newer_started_intent_blocks_old_generation_but_an_aborted_one_does_not(self):
        generation = self.publish()
        request = self.a.withdraw('route1', 'desk', 'desk/synthetic.ogg', generation)
        self.a.set_inventory_complete('route1', True)
        self.receipt(request, generation)
        newer = self.a.begin_publication('route1', 'desk', 'desk/synthetic.ogg', '2' * 64, 15)
        self.a.cancel_publication(newer)  # never admitted: it put no bytes there
        self.assertTrue(self.eligible(generation))
        started = self.a.begin_publication('route1', 'desk', 'desk/synthetic.ogg', '2' * 64, 15)
        self.a.admit_transport(started)
        self.a.cancel_publication(started)
        self.a.retire_fenced('route1', started)
        self.assertIsNone(self.a.removal_fence('route1'))
        self.assertFalse(self.eligible(generation))
        with self.assertRaisesRegex(ValueError, 'stale'):
            self.a.record_removal_success('route1', generation)
        self.assertEqual(self.a.removal_inventory('route1')[0]['generation'], generation)

    def test_success_rechecks_the_receipts(self):
        generation = self.publish()
        request = self.a.withdraw('route1', 'desk', 'desk/synthetic.ogg', generation)
        self.a.set_inventory_complete('route1', True)
        self.receipt(request, generation)
        self.assertTrue(self.eligible(generation))
        self.a.add_enrollment('route1', 'late', 'late-device')  # lands while the object is being removed
        with self.assertRaisesRegex(ValueError, 'quorum changed'):
            self.a.record_removal_success('route1', generation)
        self.assertEqual(self.a.removal_inventory('route1')[0]['generation'], generation)

    def test_an_unverified_upload_is_withdrawn_and_its_key_is_never_uploaded_to_again(self):
        self.a.set_inventory_complete('route1', True)
        lost = self.a.begin_publication('route1', 'desk', 'desk/synthetic.ogg', '0' * 64, 15)
        self.a.admit_transport(lost)
        self.a.fail_publication(lost)
        with self.assertRaises(UnresolvedPublication):
            self.a.snapshot('route1', 'epoch1', 'phone1')
        self.assertEqual(self.a.retire_fenced('route1', lost), 'failed')
        self.assertIsNone(self.a.retire_fenced('route1', lost))  # once
        snap = json.loads(self.a.snapshot('route1', 'epoch1', 'phone1'))
        self.assertEqual(snap['active'], [])
        [row] = snap['withdrawals']
        self.assertEqual((row['generation'], row['key']), (lost, 'desk/synthetic.ogg'))
        self.assertFalse(self.eligible(lost))
        self.receipt(row['request_id'], lost)
        self.assertTrue(self.eligible(lost))
        self.a.record_removal_success('route1', lost)
        # The dead upload may still land, so not even a full quorum and a confirmed removal free the key.
        with self.assertRaisesRegex(ValueError, 'unverified upload'):
            self.publish()
        self.assertTrue(self.a.is_active(self.publish('desk/other.ogg')))

    def test_releasing_a_reused_key_unfreezes_enrollment_and_an_announced_clip_is_left_alone(self):
        old = self.publish()
        request = self.a.withdraw('route1', 'desk', 'desk/synthetic.ogg', old)
        self.a.set_inventory_complete('route1', True)
        self.receipt(request, old)
        reused = self.a.begin_publication('route1', 'desk', 'desk/synthetic.ogg', '0' * 64, 15)
        self.a.admit_transport(reused)
        self.a.fail_publication(reused)
        with self.assertRaisesRegex(ValueError, 'quorum frozen'):
            self.a.add_enrollment('route1', 'epoch2', 'phone2')
        self.assertEqual(self.a.retire_fenced('route1', reused), 'failed')
        self.a.add_enrollment('route1', 'epoch2', 'phone2')
        snap = json.loads(self.a.snapshot('route1', 'epoch2', 'phone2'))
        self.assertEqual({row['generation'] for row in snap['withdrawals']}, {old, reused})
        playing = self.publish('desk/other.ogg')
        self.assertIsNone(self.a.retire_fenced('route1', playing))
        self.assertTrue(self.a.is_active(playing))

    def test_now_must_be_epoch_seconds(self):
        with self.assertRaises(ValueError):
            self.a.eligible_removals('route1', now=1.5)


if __name__ == '__main__':
    unittest.main()
