"""Positive public-boundary regressions for the final HOLOC-120 review.

All object/bus sinks are private fakes. Consumer selection executes the pinned
unchanged pollFlight block and type-erased status.ts helpers from 7b0550b; the
upstream application was subsequently retired.
"""
import copy
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import test_holoc120_watcher as fixture
from withdrawal_authority import Authority, UnresolvedPublication, VERSION
from withdrawal_coordinator import Coordinator

iw = fixture.iw


class Store:
    def __init__(self): self.raw = {}
    def canonical_namespace(self, route): return 'https://private.invalid/' + route
    def put(self, route, key, raw): self.raw[route, key] = raw
    def list(self, route, key): return [dict(key=key, size=len(self.raw[route, key]), last_modified='2026-12-17T00:00:00Z')]
    def get(self, route, key): return self.raw[route, key]


class CallbackCleanup(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(); self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.a = Authority.initialize(self.root / 'journal.db')
        self.a.add_route('route'); self.a.add_enrollment('route', 'epoch', 'device')
        self.store = Store(); self.c = Coordinator(self.a, self.root, self.store)

    def test_both_callbacks_raise_but_exact_generation_is_durably_retired(self):
        def published(_): raise ValueError('published failed')
        def retiring(_): raise OSError('cleanup failed')
        with self.assertRaisesRegex(OSError, 'cleanup failed') as error:
            self.c.publish('route', 'desk', 'desk/a.ogg', b'bytes', published=published, retiring=retiring)
        self.assertIsInstance(error.exception.__context__, ValueError)
        row = Authority(self.a.path).publications('route')[0]
        self.assertEqual((row['state'], row['announced']), ('withdrawn', True))
        self.assertEqual(Authority(self.a.path).removal_inventory('route')[0]['generation'], row['generation'])
        with self.assertRaises(UnresolvedPublication): self.a.snapshot('route', 'epoch', 'device')
        with self.assertRaises(ValueError): self.c.publish('route', 'desk', 'desk/a.ogg', b'new')
        self.assertEqual(self.store.raw['route', 'desk/a.ogg'], b'bytes')

    def test_cleanup_joins_admitted_sender_before_retiring_and_old_cleanup_cannot_touch_new_nonce(self):
        gate = iw.PublicationGate(); entered, release, closing = threading.Event(), threading.Event(), threading.Event()
        generation, failures, senders = [], [], []
        def published(gen):
            generation.append(gen); gate.admit()
            def send():
                with gate.io:
                    entered.set()
                    if not release.wait(5): raise RuntimeError('test timeout')
            sender = threading.Thread(target=send); senders.append(sender); sender.start()
            if not entered.wait(3): raise RuntimeError('sender did not enter')
            raise RuntimeError('publish callback failed')
        def retire(_): closing.set(); gate.retire()
        def publish():
            try: self.c.publish('route', 'desk', 'desk/a.ogg', b'old', published=published, retiring=retire)
            except BaseException as error: failures.append(error)
        worker = threading.Thread(target=publish); worker.start()
        try:
            self.assertTrue(closing.wait(3))
            self.assertTrue(self.a.is_active(generation[0]))
            self.assertTrue(worker.is_alive())
        finally:
            release.set(); worker.join(5)
            for sender in senders: sender.join(5)
        self.assertEqual(len(failures), 1)
        self.assertFalse(gate.active())
        self.assertEqual(self.a.publications('route')[0]['state'], 'withdrawn')
        # Separate normal same-key replacement control: a delayed old cleanup
        # result must not touch the replacement nonce/bytes.
        old = self.c.publish('route', 'desk', 'desk/normal.ogg', b'old')
        request = self.a.withdraw('route', 'desk', 'desk/normal.ogg', old)
        self.a.receipt('device', dict(version=VERSION, route_id='route', enrollment_id='epoch', request_id=request,
                                    channel='desk', key='desk/normal.ogg', generation=old, result='withdrawn'))
        self.a.set_inventory_complete('route', True)
        new = self.c.publish('route', 'desk', 'desk/normal.ogg', b'new')
        self.a.fail_publication(old)
        self.assertTrue(self.a.is_active(new))
        self.assertEqual(self.store.raw['route', 'desk/normal.ogg'], b'new')


class Announcement(unittest.TestCase):
    setUp = fixture.ChunkIntegration.setUp
    config = fixture.ChunkIntegration.config
    fake_synth = fixture.ChunkIntegration.fake_synth
    memo = fixture.ChunkIntegration.memo
    make = fixture.ChunkIntegration.make
    speak = fixture.ChunkIntegration.speak

    def select(self, documents, keys, memo, played=0):
        # Exact pollFlight selection body and mechanically type-erased helpers
        # pinned from Agent Pad at 7b0550b (retired upstream in HOLOC-124).
        # Keep this fixture independent of the presence of that retired app.
        block = '''    const announced = st.spoken_seq
    if (typeof announced !== 'number' || announced <= f.progressSeq || Date.now() - f.listedAt < PROGRESS_LIST_MS) return
    f.listedAt = Date.now()
    try {
      const keys = (await listPage(progressPrefix(f.day, f.memoId), '', null)).keys
      const announcedKeys = keys.filter((key) => {
        const clip = newestProgress([key], f.day, f.memoId, f.progressSeq)
        return clip !== null && clip.seq <= announced
      })
      const pick = newestProgress(announcedKeys, f.day, f.memoId, f.progressSeq)
      if (pick) await sayProgress(f, pick)
    } catch { /* next poll */ }'''
        script = f'''
const progressPrefix = (day, memoId) => `progress/${{day}}/${{memoId}}-`;
function newestProgress(keys, day, memoId, playedSeq) {{
  const prefix = progressPrefix(day, memoId)
  let best = null
  for (const k of keys) {{
    if (!k.startsWith(prefix)) continue
    const m = /^(\\d{{1,6}})(h?)\\.(ogg|opus|mp3|m4a|webm|wav)$/.exec(k.slice(prefix.length))
    if (!m) continue
    const seq = Number(m[1])
    if (seq > playedSeq && (!best || seq > best.seq)) best = m[2] ? {{ key: k, seq, hold: true }} : {{ key: k, seq }}
  }}
  return best
}}
let wire=''; for await (const part of process.stdin) wire+=part;
const data=JSON.parse(wire); const results=[]; const PROGRESS_LIST_MS=0;
for (const st of data.documents) {{
 const f={{progressSeq:data.played, listedAt:0, day:data.day, memoId:data.memoId}};
 const listPage=async()=>({{keys:data.keys}}); let chosen=null;
 const sayProgress=async(_,pick)=>{{chosen=pick}};
 await (async()=>{{{block}\n}})(); results.push(chosen);
}}
console.log(JSON.stringify(results));
'''
        wire = json.dumps(dict(documents=documents, keys=keys, played=played, day='2026/12/17', memoId=memo['memo_id']))
        child = subprocess.Popen(['/usr/bin/node', '--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', script],
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        out, error = child.communicate(wire, timeout=7)
        self.assertEqual(child.returncode, 0, error)
        return json.loads(out)

    def cue(self, memo, n, text, *, hold=True):
        if hold:
            self.w._hold_run(memo, n, text, 'hold', lambda _: None, time.time(), None)
        else:
            memo['stage'] = 'await_agent'
            self.w._narrate(dict(key=memo['key'], mid=memo['memo_id'], cid=memo['command_id'], agent=memo['agent'],
                                 n=n, seq=n, spoken=text, line=text))

    def test_staged_and_failed_hold_has_no_sequence_or_narration_in_actual_serialized_selection(self):
        a, m, _, _, _ = self.make()
        m.update(stage='converse', command_id=None, reply_stamp=None)
        documents = []
        self.w.status_writer = iw.StatusWriter(upload=lambda key, raw: (documents.append(json.loads(raw)) or (True, '')))
        entered, release = threading.Event(), threading.Event()
        failures = []
        def mark(_):
            entered.set()
            if not release.wait(4): raise RuntimeError('test timeout')
            raise OSError('mark failed')
        def run():
            try: self.cue(m, 1, 'unannounced text')
            except BaseException as error: failures.append(error)
        with patch.object(a, 'mark_announced', side_effect=mark), patch.object(iw, 'on_call', return_value=False), \
             patch.object(iw.mc_, 'probe_audio', return_value={'duration': .1}):
            worker = threading.Thread(target=run); worker.start()
            try:
                self.assertTrue(entered.wait(3))
                with self.w.mu: self.w.status(m)
                writer = threading.Thread(target=self.w.status_writer.drain); writer.start(); writer.join(4)
                self.assertFalse(writer.is_alive())
            finally: release.set(); worker.join(5)
        self.assertEqual(len(failures), 1)
        self.w.status_writer.drain()
        self.assertTrue(documents)
        for doc in documents:
            self.assertIsNone(doc['spoken_seq'])
            self.assertIsNone(doc['spoken_key'])
            self.assertIsNone(doc['narration'])
        keys = ['progress/2026/12/17/test-1h.ogg']
        self.assertTrue(all(pick is None for pick in self.select(documents, keys, m)))
        self.assertEqual(a.publications('car')[0]['state'], 'withdrawn')
        self.assertFalse(self.w.s.data.get('outbox'))

    def test_previous_success_survives_new_progress_mark_failure_save_failure_and_restart(self):
        a, m, _, _, _ = self.make()
        m.update(key='inbox/tile-a/2026/12/17/memo.ogg', stage='await_agent')
        self.w.s.memos = {m['key']: m}
        documents = []
        self.w.status_writer = iw.StatusWriter(upload=lambda key, raw: (documents.append(json.loads(raw)) or (True, '')))
        with patch.object(iw, 'on_call', return_value=False), patch.object(iw.mc_, 'probe_audio', return_value={'duration': .1}):
            self.cue(m, 1, 'published prior', hold=False)
            self.w.status_writer.drain()
            prior = copy.deepcopy(documents[-1]['narration'])
            entered, release = threading.Event(), threading.Event()
            failures = []
            def mark(_):
                entered.set()
                if not release.wait(4): raise RuntimeError('test timeout')
                raise OSError('mark failed')
            def run():
                try: self.cue(m, 2, 'never advertise this', hold=False)
                except BaseException as error: failures.append(error)
            with patch.object(a, 'mark_announced', side_effect=mark):
                worker = threading.Thread(target=run); worker.start()
                try:
                    self.assertTrue(entered.wait(3))
                    with self.w.mu: self.w.status(m)
                    self.w.status_writer.drain()
                finally: release.set(); worker.join(5)
            self.assertEqual(len(failures), 1)
            self.w.status_writer.drain()
            for doc in documents:
                self.assertEqual(doc['spoken_seq'], 1)
                self.assertEqual(doc['narration'], prior)
            self.assertTrue(all(pick['seq'] == 1 for pick in self.select(documents,
                ['progress/2026/12/17/test-1.ogg', 'progress/2026/12/17/test-2.ogg'], m)))
            # Staged save failure likewise cannot replace the successful frame.
            save = self.w.s.save
            def fail():
                if m.get('narr_count') == 3: raise OSError('state failed')
                return save()
            with patch.object(self.w.s, 'save', side_effect=fail):
                with self.assertRaises(OSError): self.cue(m, 3, 'save failed', hold=False)
            self.w.status(m); self.w.status_writer.drain()
            self.assertEqual(documents[-1]['narration'], prior)
        state = iw.State(self.root / 'progress-restart')
        state.data.update(self.w.s.data); state.data['memos'] = {m['key']: m}; state.save()
        replayed = []
        watcher = iw.Watcher(iw.State(state.dir), status_writer=iw.StatusWriter(upload=lambda k, raw: (replayed.append(json.loads(raw)) or (True, ''))),
                             withdrawal_coordinator=self.w.withdrawal_coordinator, withdrawal_route='car')
        self.addCleanup(lambda: [pool.shutdown(wait=True) for pool in watcher.pools.values()])
        watcher.status(watcher.s.memos[m['key']]); watcher.status_writer.drain()
        self.assertEqual(replayed[-1]['narration'], prior)
        self.assertEqual(a.publications('car')[0]['state'], 'active')
        watcher.cancel_memo(watcher.s.memos[m['key']]); watcher.status_writer.drain()
        self.assertIsNone(replayed[-1]['spoken_seq']); self.assertIsNone(replayed[-1]['narration'])

    def test_queued_complete_frame_falls_back_on_retirement_and_never_relabels_new_owner(self):
        a, m, _, _, _ = self.make()
        m.update(stage='converse', command_id=None, reply_stamp=None)
        docs = []
        self.w.status_writer = iw.StatusWriter(upload=lambda k, raw: (docs.append(json.loads(raw)) or (True, '')))
        with patch.object(iw, 'on_call', return_value=False), patch.object(iw.mc_, 'probe_audio', return_value={'duration': .1}):
            self.cue(m, 1, 'old valid')
            self.cue(m, 2, 'new valid')
        rows = a.publications('car')
        new = rows[-1]
        self.w._publication_gate(new['generation']).retire()
        a.withdraw('car', new['channel'], new['key'], new['generation'])
        m['authority_publications'][new['generation']]['state'] = 'retired'
        self.w.status_writer.drain()
        self.assertTrue(all(doc['spoken_seq'] == 1 and doc['narration']['text'] == 'old valid' for doc in docs))
        self.w.status(m)  # queue a valid old-owner frame before ownership changes
        m['command_id'] = 'new-command'
        # The already queued document must also be scrubbed at actual send,
        # without depending on a later status() to replace it.
        count = len(docs)
        self.w.status_writer.drain()
        self.assertEqual(len(docs), count)  # stale whole-command document suppressed
        self.w.status(m); self.w.status_writer.drain()
        self.assertIsNone(docs[-1]['spoken_seq']); self.assertIsNone(docs[-1]['narration'])


# A real process runs actual step_speak, State.save, Coordinator, Authority and
# _emit_raw/outbox. Only the object transport and CLI/bus sink are synthetic.
CRASH_CHILD = r'''
import json, os, subprocess, time
from pathlib import Path
from test_holoc120_watcher import ChunkIntegration
from test_inbox_watcher import iw
from withdrawal_authority import Authority
from withdrawal_coordinator import Coordinator
case=ChunkIntegration('runTest'); case.setUp(); w=case.w
root=Path(os.environ['CASE']); phase=os.environ['PHASE']; sink=root/'sink.json'
w.s=iw.State(root/'state'); iw.PUSH_HINT_URL=''
m=case.memo(reply_stamp='2026-11-22T01:00:00Z',reply_text='fixture reply',status='active',stage='speak',received_ts=time.time())
a=Authority(root/'journal.db')
class T:
 def canonical_namespace(self,route): return 'https://private.invalid/'+route
 def put(self,route,key,raw):
  self.raw=raw; (root/'landed').write_bytes(raw)
  p=root/'puts'; p.write_text(str(int(p.read_text())+1) if p.exists() else '1')
 def list(self,route,key): return [dict(key=key,size=len(self.raw),last_modified='2026-12-17T00:00:00.123Z')]
 def get(self,route,key): return self.raw
w.withdrawal_coordinator=Coordinator(a,root,T()); w.withdrawal_route='car'
def send(argv,timeout,stdin=None):
 assert '--id' in argv and '--ack' in argv
 event_id=argv[argv.index('--id')+1]
 state=json.loads(sink.read_text()) if sink.exists() else dict(attempts=[],accepted={})
 state['attempts'].append(event_id)
 if phase=='before_send': sink.write_text(json.dumps(state)); os._exit(37)
 duplicate=event_id in state['accepted']; payload=json.loads(stdin)
 if duplicate: assert state['accepted'][event_id]['data']==payload
 else: state['accepted'][event_id]=dict(data=payload,argv=argv)
 sink.write_text(json.dumps(state))
 if phase=='after_send': os._exit(37)
 return subprocess.CompletedProcess(argv,0,json.dumps(dict(id=event_id,stream='PRIVATE_EVENTS',seq=1,duplicate=duplicate)),'')
iw.run=send
mark=a.mark_announced
def mark_hook(gen):
 if phase=='before_mark': os._exit(37)
 mark(gen)
 if phase=='after_mark': os._exit(37)
a.mark_announced=mark_hook
if phase=='before_outbox_save':
 fact=w._publication_fact
 def staged(*args,**kw):
  fact(*args,**kw); os._exit(37)
 w._publication_fact=staged
save=w.s.save; failed=False
def save_hook():
 global failed
 records=m.get('authority_publications',{}).values()
 acked=any(r.get('effects_acked') for r in records)
 if phase=='ack_save_failure' and acked and not failed:
  failed=True; os._exit(37)  # death while committing ack; persisted outbox remains pending
 save()
 if phase=='after_ready_save' and any(r.get('visible') for r in records): os._exit(37)
 if phase=='after_ack_save' and acked: os._exit(37)
w.s.save=save_hook
iw.split_for_speech=lambda *args,**kw:['Fixture reply.']
w.step_speak(m)
if phase=='ack_save_failure': assert failed
os._exit(0 if phase=='normal' else 37 if phase=='ack_save_failure' else 99)
'''


class ReplyStatusAdmission(unittest.TestCase):
    setUp = fixture.ChunkIntegration.setUp
    config = fixture.ChunkIntegration.config
    fake_synth = fixture.ChunkIntegration.fake_synth
    memo = fixture.ChunkIntegration.memo
    make = fixture.ChunkIntegration.make
    speak = fixture.ChunkIntegration.speak
    enable_phone = fixture.ChunkIntegration.enable_phone

    def taken(self, gate):
        gate.io.acquire()
        writer = self.w.status_writer
        initial = writer.pending()
        self.assertGreater(initial, 0)
        thread = threading.Thread(target=writer._once)
        thread.start()
        deadline = time.monotonic() + 3
        while writer.pending() == initial and time.monotonic() < deadline:
            time.sleep(.005)
        self.assertEqual(writer.pending(), initial - 1)
        self.assertTrue(thread.is_alive())
        return thread

    def test_taken_quick_reply_dropped_after_actual_followup_without_retiring_audio(self):
        a, m, _, _, _ = self.make()
        sent = []
        self.w.status_writer = iw.StatusWriter(upload=lambda k, raw: (sent.append((k, json.loads(raw))) or (True, '')))
        self.speak(m)
        old_key, old_command = m['reply_key'], m['command_id']
        row = a.publications('car')[0]; gate = self.w._publication_gate(row['generation'])
        m['background_plan'] = 'continue work'
        writer = self.taken(gate)
        try:
            with self.w.mu: self.w.start_followup(m)
            self.assertNotEqual(m['command_id'], old_command)
            self.assertTrue(a.is_active(row['generation']))
        finally:
            gate.io.release(); writer.join(5)
        self.assertFalse(writer.is_alive())
        self.w.status_writer.drain()
        self.assertTrue(sent)
        self.assertTrue(all(doc['command_id'] == m['command_id'] and doc['reply_key'] != old_key for _, doc in sent))
        self.assertTrue(a.is_active(row['generation']))
        self.assertIn(('car', old_key), self.w.withdrawal_coordinator.transport.objects)

    def test_same_owner_control_and_stale_same_command_fields_at_actual_send(self):
        a, m, _, _, _ = self.make()
        sent = []
        self.w.status_writer = iw.StatusWriter(upload=lambda k, raw: (sent.append(json.loads(raw)) or (True, '')))
        self.speak(m)
        key = m['reply_key']; row = a.publications('car')[0]; gate = self.w._publication_gate(row['generation'])
        m['conv'] = {'reply_key': key, 'action': 'direct'}
        m['followups'] = [{'reply_key': key, 'command_id': m['command_id'], 'state': 'spoken'}]
        with self.w.mu: self.w.status(m)
        self.w.status_writer.drain()
        self.assertTrue(sent)
        self.assertTrue(all(doc['reply_key'] == key and doc['conv']['reply_key'] == key
                            and doc['followup']['reply_key'] == key for doc in sent))
        sent.clear()
        with self.w.mu: self.w.status(m)
        thread = self.taken(gate)
        try:
            with self.w.mu: m['voice_lock']['lock_id'] = 'replacement-lock'
        finally:
            gate.io.release(); thread.join(5)
        self.assertFalse(thread.is_alive())
        self.w.status_writer.drain()
        self.assertTrue(sent)
        self.assertTrue(all(doc['reply_key'] is None and doc['conv']['reply_key'] is None
                            and doc['followup']['reply_key'] is None for doc in sent))
        self.assertTrue(a.is_active(row['generation']))

    def test_followup_after_transport_admission_does_not_recall_inflight_status(self):
        a, m, _, _, _ = self.make()
        entered, release = threading.Event(), threading.Event()
        sent = []
        def upload(key, raw):
            doc = json.loads(raw)
            if not entered.is_set():
                entered.set()
                if not release.wait(5): raise RuntimeError('test timeout')
            sent.append(doc)
            return True, ''
        self.w.status_writer = iw.StatusWriter(upload=upload)
        self.speak(m)
        old_key, old_command = m['reply_key'], m['command_id']
        writer = threading.Thread(target=self.w.status_writer._once); writer.start()
        try:
            self.assertTrue(entered.wait(3))
            m['background_plan'] = 'continue'
            with self.w.mu: self.w.start_followup(m)
            self.assertTrue(writer.is_alive())
            self.assertTrue(a.is_active(a.publications('car')[0]['generation']))
        finally:
            release.set(); writer.join(5)
        self.assertFalse(writer.is_alive())
        self.w.status_writer.drain()
        self.assertEqual((sent[0]['command_id'], sent[0]['reply_key']), (old_command, old_key))
        self.assertTrue(all(doc['command_id'] == m['command_id'] for doc in sent[1:]))

    def test_actual_phone_retry_still_publishes_old_owner_after_followup(self):
        a, m, _, _, _ = self.make(); self.enable_phone(a)
        self.speak(m)
        old_key = m['reply_key']
        with self.w.mu:
            self.w.start_phone_retry(m, old_key, 1)
            retry = m['phone_retry']
            old_owner = copy.deepcopy(retry['voice_owner'])
            m['background_plan'] = 'continue'
            self.w.start_followup(m)
        sent = []
        self.w.status_writer = iw.StatusWriter(upload=lambda k, raw: (sent.append(json.loads(raw)) or (True, '')))
        with patch.object(iw, 'EARSHOT_CHANNEL', 'desk'), patch.object(iw, 'on_call', return_value=False), \
             patch.object(iw, 'claim_call', return_value={'ok': True}):
            self.w.phone_retry_step(m)
        self.w.status_writer.drain()
        rows = a.publications('phone')
        self.assertEqual(len(rows), 2)
        self.assertTrue(all(row['state'] == 'active' and row['owner'] == self.w._owner_binding(old_owner) for row in rows))
        self.assertEqual(retry['state'], 'done')
        self.assertTrue(retry.get('earshot_key'))
        self.assertFalse(m.get('earshot_key'))
        self.assertTrue(a.is_active(a.publications('car')[0]['generation']))
        self.assertTrue(all(doc.get('reply_key') != old_key and not doc.get('earshot_key') for doc in sent))

    def test_retained_phone_retry_owner_is_independent_of_followup_round(self):
        a, m, _, _, _ = self.make(); self.enable_phone(a)
        self.speak(m)
        with self.w.mu:
            self.w.start_phone_retry(m, m['reply_key'], 1)
            retry = m['phone_retry']
            m['background_plan'] = 'continue'
            self.w.start_followup(m)
        owner = copy.deepcopy(retry['voice_owner'])
        self.assertNotEqual(m['command_id'], owner['identity'][0])
        key = 'phone/independent.ogg'
        def announce(_): retry['earshot_key'] = key
        with patch.object(iw, 'on_call', return_value=False):
            gen = self.w._coordinated_reply_upload(m, key, b'phone', owner, bucket=iw.EARSHOT_BUCKET,
                cursor={'kind': 'earshot_key', 'rkey': retry['rkey']}, announce=announce,
                valid=lambda: self.w._retry_for(m, retry['rkey']) is retry)
        # A status field bearing that exact retry generation remains valid;
        # the normal retry path itself stores the key on the retry, not the
        # follow-up memo, and therefore does not mislabel the new round.
        m['earshot_key'] = key
        sent = []
        self.w.status_writer = iw.StatusWriter(upload=lambda k, raw: (sent.append(json.loads(raw)) or (True, '')))
        self.w.status(m); self.w.status_writer.drain()
        self.assertTrue(sent); self.assertTrue(all(doc['earshot_key'] == key for doc in sent))
        self.assertTrue(a.is_active(gen))
        retry['voice_owner']['lock_id'] = 'other-owner'
        sent.clear(); self.w.status(m); self.w.status_writer.drain()
        self.assertTrue(sent); self.assertTrue(all(doc['earshot_key'] is None for doc in sent))
        self.assertTrue(a.is_active(gen))


class EffectRecovery(unittest.TestCase):
    setUp = Announcement.setUp
    config = Announcement.config
    fake_synth = Announcement.fake_synth
    memo = Announcement.memo
    make = Announcement.make
    speak = Announcement.speak

    def process(self, phase):
        root = self.root / phase; root.mkdir()
        a = Authority.initialize(root / 'journal.db')
        a.add_route('car', kind='car'); a.add_enrollment('car', 'epoch', 'device')
        env = dict(PATH='/usr/bin:/bin', HOME=str(root), TMPDIR=os.environ['TMPDIR'], CASE=str(root), PHASE=phase,
                   HOLOC_TEST_NO_NETWORK='1', PYTHONPATH=str(Path(__file__).resolve().parent))
        child = subprocess.Popen(['/usr/bin/python3', '-B', '-c', CRASH_CHILD], env=env,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        out, error = child.communicate(timeout=10)
        self.assertEqual(child.returncode, 0 if phase == 'normal' else 37, (out, error))
        return root, a

    @staticmethod
    def sink(root):
        path = root / 'sink.json'
        def send(argv, timeout, stdin=None):
            if '--id' not in argv or '--ack' not in argv:
                raise AssertionError('managed event lacks stable id and stream ack request')
            event_id = argv[argv.index('--id') + 1]
            data = json.loads(path.read_text()) if path.exists() else dict(attempts=[], accepted={})
            data['attempts'].append(event_id)
            payload = json.loads(stdin)
            duplicate = event_id in data['accepted']
            if duplicate:
                if data['accepted'][event_id]['data'] != payload:
                    raise AssertionError('retry changed immutable event payload')
            else:
                data['accepted'][event_id] = dict(data=payload, argv=argv)
            path.write_text(json.dumps(data))
            return subprocess.CompletedProcess(argv, 0, json.dumps(dict(id=event_id, stream='PRIVATE_EVENTS', seq=1, duplicate=duplicate)), '')
        return send

    def recovered(self, root, authority):
        watcher = iw.Watcher(iw.State(root / 'state'), status_writer=iw.StatusWriter(upload=lambda *_: (True, '')),
                             withdrawal_coordinator=Coordinator(authority, root, object()), withdrawal_route='car')
        self.addCleanup(lambda: [pool.shutdown(wait=True) for pool in watcher.pools.values()])
        return watcher, next(iter(watcher.s.memos.values()))

    def test_real_process_death_before_mark_never_replays_unannounced_event(self):
        for phase in ('before_outbox_save', 'before_mark'):
            with self.subTest(phase=phase):
                root, a = self.process(phase)
                disk = iw.State(root / 'state')
                self.assertEqual(len(disk.data['outbox']), int(phase == 'before_mark'))
                watcher, memo = self.recovered(root, a)
                with patch.object(iw, 'run', side_effect=self.sink(root)):
                    watcher.flush_outbox()
                self.assertFalse(watcher.s.data['outbox'])
                self.assertFalse((root / 'sink.json').exists())
                self.assertEqual(a.publications('car')[0]['state'], 'withdrawn')
                self.assertFalse(a.publications('car')[0]['announced'])

    def test_real_process_death_after_mark_send_and_ack_recovers_one_stable_event(self):
        phases = ('after_mark', 'after_ready_save', 'before_send', 'after_send', 'after_ack_save', 'ack_save_failure', 'normal')
        for phase in phases:
            with self.subTest(phase=phase):
                root, a = self.process(phase)
                disk = iw.State(root / 'state')
                pending = copy.deepcopy(disk.data['outbox'])
                self.assertEqual(len(pending), 0 if phase in ('after_ack_save', 'normal') else 1)
                if pending:
                    self.assertEqual(pending[0]['action'], 'voiced')
                    self.assertEqual(pending[0]['publication']['generation'], a.publications('car')[0]['generation'])
                watcher, memo = self.recovered(root, a)
                with patch.object(iw, 'run', side_effect=self.sink(root)):
                    watcher.step_speak(memo)
                    watcher.flush_outbox()
                sink = json.loads((root / 'sink.json').read_text())
                self.assertEqual(len(sink['accepted']), 1)
                self.assertEqual(len(set(sink['attempts'])), 1)
                event_id = next(iter(sink['accepted']))
                if pending: self.assertEqual(pending[0]['event_id'], event_id)
                self.assertEqual(sink['accepted'][event_id]['data']['chunk'], 1)
                self.assertEqual(memo['stage'], 'mirror')
                self.assertEqual((root / 'puts').read_text(), '1')  # no re-PUT or bare-key overwrite on resume
                self.assertFalse(watcher.s.data['outbox'])
                row = a.publications('car')[0]
                self.assertEqual((row['state'], row['announced']), ('active', True))
                self.assertEqual(memo['authority_publications'][row['generation']]['effects_acked'], [event_id])
                self.assertFalse(iw.State(root / 'state').data['outbox'])
                expected_attempts = 2 if phase in ('before_send', 'after_send', 'ack_save_failure') else 1
                self.assertEqual(len(sink['attempts']), expected_attempts)

    def test_cancel_after_mark_drops_exact_pending_obligation_without_emitting(self):
        root, a = self.process('after_mark')
        watcher, memo = self.recovered(root, a)
        with patch.object(iw, 'run', side_effect=self.sink(root)):
            watcher.cancel_memo(memo)
            watcher.flush_outbox()
        self.assertFalse((root / 'sink.json').exists())
        self.assertFalse(any(rec.get('publication') for rec in watcher.s.data['outbox']))
        self.assertEqual(a.publications('car')[0]['state'], 'withdrawn')
        self.assertFalse(any(rec.get('publication') for rec in iw.State(root / 'state').data['outbox']))

    def test_admitted_effect_send_is_joined_before_retirement_without_holding_mu(self):
        a, memo, _, _, _ = self.make()
        entered, release = threading.Event(), threading.Event()
        failures, sent = [], []
        def send(rec):
            sent.append(rec['event_id']); entered.set()
            if not release.wait(5): raise RuntimeError('send timeout')
            return dict(id=rec['event_id'], stream='PRIVATE_EVENTS', seq=1)
        def speak():
            try: self.speak(memo)
            except BaseException as error: failures.append(error)
        def cancel():
            try: self.w.cancel_memo(memo)
            except BaseException as error: failures.append(error)
        with patch.object(self.w, '_emit_raw', side_effect=send):
            publisher = threading.Thread(target=speak); publisher.start()
            try:
                self.assertTrue(entered.wait(3))
                row = a.publications('car')[0]
                retire = threading.Thread(target=cancel); retire.start()
                deadline = time.monotonic() + 3
                while self.w._publication_gate(row['generation']).active() and time.monotonic() < deadline:
                    time.sleep(.01)
                self.assertFalse(self.w._publication_gate(row['generation']).active())
                self.assertTrue(retire.is_alive())
                self.assertTrue(self.w.mu.acquire(timeout=1))
                self.w.mu.release()
                self.assertTrue(a.is_active(row['generation']))
            finally:
                release.set(); publisher.join(5)
                if 'retire' in locals(): retire.join(5)
        self.assertFalse(publisher.is_alive()); self.assertFalse(retire.is_alive())
        self.assertFalse(failures)
        self.assertEqual(len(sent), 1)
        self.assertEqual(a.publications('car')[0]['state'], 'withdrawn')

    def test_replaced_current_owner_cannot_replay_pending_generation(self):
        root, a = self.process('after_mark')
        watcher, memo = self.recovered(root, a)
        memo['voice_lock']['lock_id'] = 'different-owner'
        watcher.s.save()
        with patch.object(iw, 'run', side_effect=self.sink(root)):
            watcher.flush_outbox()
        self.assertFalse((root / 'sink.json').exists())
        self.assertFalse(watcher.s.data['outbox'])
        self.assertTrue(a.is_active(a.publications('car')[0]['generation']))

    def test_wrong_ack_does_not_drop_obligation_and_stale_old_nonce_cannot_emit_after_replacement(self):
        a, memo, _, _, _ = self.make()
        state = iw.State(self.root / 'real-outbox')
        state.memos[memo['key']] = memo; self.w.s = state
        sink = self.sink(self.root)
        def wrong(*args, **kwargs):
            receipt = sink(*args, **kwargs)
            data = json.loads(receipt.stdout); data['id'] = 'wrong-id'
            return subprocess.CompletedProcess(args[0], 0, json.dumps(data), '')
        with patch.object(iw, 'run', side_effect=wrong): self.speak(memo)
        self.assertEqual(len(state.data['outbox']), 1)
        pending = copy.deepcopy(state.data['outbox'][0])
        first = a.publications('car')[0]
        self.assertFalse(memo['authority_publications'][first['generation']].get('effects_acked'))
        owner = copy.deepcopy(memo['reply_up']['voice_owner']); key = memo['reply_key']
        self.w.retract_reply(memo, key, None, owner=owner)
        self.assertFalse(state.data['outbox'])
        self.w.outbox_blocked_at = 0
        a.set_inventory_complete('car', True)
        request = a.publications('car')[0]['request']
        a.receipt('device', dict(version=VERSION, route_id='car', enrollment_id='epoch', request_id=request,
                                 channel=first['channel'], key=key, generation=first['generation'], result='withdrawn'))
        memo['voice_lock']['lock_id'] = 'new-exact-lock'
        with patch.object(iw, 'run', side_effect=sink): self.speak(memo)
        new = a.publications('car')[-1]
        self.assertNotEqual(new['generation'], first['generation'])
        self.assertEqual(new['key'], key)
        state.data['outbox'].append(pending); state.save()  # stale disk replay fixture
        with patch.object(iw, 'run', side_effect=sink): self.w.flush_outbox()
        self.assertFalse(state.data['outbox'])
        result = json.loads((self.root / 'sink.json').read_text())
        self.assertEqual(len(result['accepted']), 2)  # old accepted before retirement + one distinct new event
        old_attempts = result['attempts'].count(pending['event_id'])
        self.assertEqual(old_attempts, 2)  # immediate replay after bad ack, never after retirement
        self.assertTrue(a.is_active(new['generation']))
