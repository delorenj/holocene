import test from 'node:test'
import assert from 'node:assert/strict'
import { OperatorObserver } from './operator.ts'
import { PrivateSpeech } from './private-speech.ts'
import { CALL_TRUST_MS, noteCall } from './callhold.ts'

test('shared observer settles active-call boot before private text, with fail-open and exact presence/trust edges', async () => {
  let now = 1700000000000, resolve: (r: any) => void = () => {}
  const o = new OperatorObserver(true, (() => new Promise(r => {resolve=r})) as any, () => now, null)
  const read = o.refresh()
  const passed: string[] = [], admissions: any[] = []
  const host: any = { __hnDigestNonce:'fixture', HoloceneNative: { privateSpeechAdmission: (s: string) => admissions.push(JSON.parse(s)), speakPrivateUi: (_id: string, text: string) => passed.push(text), cancelPrivateUi() {} } }
  const speech = new PrivateSpeech(o, host)
  speech.request('private focus')
  assert.deepEqual(passed, [])
  resolve({ok:true,json:async()=>({on_call:true,gate:true})}); await read
  assert.deepEqual(passed, [])
  o.acceptState(noteCall(o.state, {onCall:false,call:null,since:null}, now))
  assert.deepEqual(passed, ['private focus'])
  o.acceptState(noteCall(o.state, {onCall:true,call:'active',since:1,carUntil:now+1000}, now))
  assert.deepEqual(o.admission().transitions, [{at:now+1000,allowed:false},{at:now+CALL_TRUST_MS,allowed:true}])
  now += 1000
  assert.equal(o.admission().allowed, false)
  speech.request('still private')
  assert.deepEqual(passed, ['private focus'])
  now += CALL_TRUST_MS
  assert.equal(o.admission().allowed, true, 'same existing stale-call fail-open rule')
  o.acceptState(o.state)
  assert.deepEqual(passed, ['private focus', 'still private'])
})

test('browser playback admission cuts and resumes exact request; periodic snapshots do not restart active speech', () => {
  let now=1700000000000
  const o=new OperatorObserver(false, fetch, ()=>now, null)
  const spoken: any[]=[]; let cuts=0
  const host:any={ SpeechSynthesisUtterance: class {text:string; constructor(t:string){this.text=t}}, speechSynthesis:{speak:(u:any)=>spoken.push(u),cancel:()=>cuts++} }
  const p=new PrivateSpeech(o,host)
  o.acceptState(noteCall(o.state,{onCall:false,call:null,since:null},now))
  const text='verbatim original and private mention. '.repeat(20)
  p.request(text); assert.equal(spoken.length,1)
  o.acceptState(o.state); assert.equal(spoken.length,1)
  o.acceptState(noteCall(o.state,{onCall:true,call:'active',since:1},now))
  const stopped=spoken.length; spoken.at(-1).onend(); assert.equal(spoken.length,stopped)
  assert.ok(cuts>0)
  o.acceptState(noteCall(o.state,{onCall:false,call:null,since:null},now))
  const start=spoken.length-1
  for(let i=0;i<100 && spoken.at(-1);i++){const u=spoken.at(-1); const before=spoken.length; u.onend(); if(spoken.length===before)break}
  assert.equal(spoken.slice(start).map(u=>u.text).join(''),text)
})

test('old native host never receives private fallback and incomplete native readback is not automatically marked complete/retried', () => {
  const o=new OperatorObserver(true,fetch,Date.now,null);o.acceptState(noteCall(o.state,{onCall:false,call:null,since:null},Date.now()))
  const unsafe:string[]=[]; const old:any={HoloceneNative:{speakUi:(t:string)=>unsafe.push(t)}}
  new PrivateSpeech(o,old).request('private');assert.deepEqual(unsafe,[])
  let n=0,id=''
  const host:any={__hnDigestNonce:'fixture',HoloceneNative:{privateSpeechAdmission(){},speakPrivateUi:(i:string)=>{id=i;n++},cancelPrivateUi(){}}}
  const texts:string[]=[]
  host.HoloceneNative.speakPrivateUi=(i:string,text:string)=>{id=i;n++;texts.push(text)}
  const p=new PrivateSpeech(o,host);p.request('whole original',true)
  host.__hnPrivateUi(id,'incomplete');o.acceptState(o.state);assert.equal(n,1)
  p.request('menu selection');assert.equal(n,2)
  p.retry();assert.equal(n,3,'explicit retry, not false completion or skipped suffix')
  assert.equal(texts.at(-1),'whole original','navigation cannot overwrite the failed readback suffix')
})

test('F-Q8: a readback the native side silently dropped is sent again when admission returns, once, under a new id', () => {
  const now = 1700000000000
  const o = new OperatorObserver(false, fetch, () => now, null)
  o.acceptState(noteCall(o.state, { onCall: false, call: null, since: null }, now))
  const sent: { id: string; text: string }[] = [], cancelled: string[] = []
  let drop = true
  const host: any = { __hnDigestNonce: 'fixture', HoloceneNative: {
    privateSpeechAdmission() {},
    // The native gate was closed at the instant of the call: it returns with no phase callback at all.
    speakPrivateUi: (id: string, text: string) => { if (!drop) sent.push({ id, text }); else sent.push({ id: 'dropped:' + id, text }) },
    cancelPrivateUi: (id: string) => cancelled.push(id),
  } }
  const p = new PrivateSpeech(o, host)
  p.request('only readback', true)
  assert.equal(sent.length, 1)
  const first = sent[0].id.replace('dropped:', '')
  // No admission change: nothing is guessed, the request stays owned by native (no duplicate speech).
  o.acceptState(o.state)
  assert.equal(sent.length, 1)
  // A call starts, then ends: admission returns. The silent drop is retried; the old id is cancelled first.
  o.acceptState(noteCall(o.state, { onCall: true, call: 'active', since: 1 }, now))
  drop = false
  o.acceptState(noteCall(o.state, { onCall: false, call: null, since: null }, now))
  assert.equal(sent.length, 2, 'the lost readback is not left dead')
  assert.equal(sent[1].text, 'only readback')
  assert.deepEqual(cancelled, [first], 'the old native id is cancelled before the resend, so it cannot also speak')
  assert.notEqual(sent[1].id, first)
  // A late phase of the old id changes nothing; the new id ends cleanly.
  host.__hnPrivateUi(first, 'ended'); o.acceptState(o.state); assert.equal(sent.length, 2)
  host.__hnPrivateUi(sent[1].id, 'ended'); o.acceptState(o.state); assert.equal(sent.length, 2, 'finished readback is not repeated')
})

test('F-Q8: a request native reports as held is resumed by native, never resent by the page', () => {
  const now = 1700000000000
  const o = new OperatorObserver(false, fetch, () => now, null)
  o.acceptState(noteCall(o.state, { onCall: false, call: null, since: null }, now))
  const sent: string[] = [], cancelled: string[] = []
  let id = ''
  const host: any = { __hnDigestNonce: 'fixture', HoloceneNative: {
    privateSpeechAdmission() {}, speakPrivateUi: (i: string, text: string) => { id = i; sent.push(text) }, cancelPrivateUi: (i: string) => cancelled.push(i) } }
  const p = new PrivateSpeech(o, host)
  p.request('held readback', true)
  o.acceptState(noteCall(o.state, { onCall: true, call: 'active', since: 1 }, now))
  host.__hnPrivateUi(id, 'held') // the real host's halt('privacy_hold')
  o.acceptState(noteCall(o.state, { onCall: false, call: null, since: null }, now))
  assert.deepEqual(sent, ['held readback'], 'one send: the held request resumes natively')
  assert.deepEqual(cancelled, [])
  host.__hnPrivateUi(id, 'ended')
  p.request('next', false)
  assert.deepEqual(sent, ['held readback', 'next'])
})

test('F-Q8 dropped phase: a readback native refused is sent once more under a new id, then reported incomplete', () => {
  const now = 1700000000000
  const o = new OperatorObserver(false, fetch, () => now, null)
  o.acceptState(noteCall(o.state, { onCall: false, call: null, since: null }, now))
  const sent: { id: string; text: string }[] = [], admissions: number[] = [], events: string[] = []
  const log: string[] = []
  const host: any = { __hnDigestNonce: 'fixture', CustomEvent: class { type: string; constructor(t: string) { this.type = t } },
    dispatchEvent: (e: any) => events.push(e.type),
    HoloceneNative: {
      privateSpeechAdmission() { log.push('admission'); admissions.push(1) },
      speakPrivateUi: (id: string, text: string) => { log.push('speak'); sent.push({ id, text }) },
      cancelPrivateUi() {} } }
  const p = new PrivateSpeech(o, host)
  p.request('keep me', true)
  assert.equal(sent.length, 1)
  // native drops it at its door and says so: the page sends the admission first, then the request again, once
  log.length = 0
  host.__hnPrivateUi(sent[0].id, 'dropped')
  assert.equal(sent.length, 2, 'one resend')
  assert.notEqual(sent[1].id, sent[0].id)
  assert.equal(sent[1].text, 'keep me')
  assert.deepEqual(log, ['admission', 'speak'], 'admission goes out before the resend so a stale native gate re-opens')
  // a late phase for the dropped id changes nothing
  host.__hnPrivateUi(sent[0].id, 'dropped'); assert.equal(sent.length, 2)
  assert.deepEqual(events, [])
  // the second drop is an honest outcome (the Retry action) and is not sent a third time
  host.__hnPrivateUi(sent[1].id, 'dropped')
  assert.equal(sent.length, 2, 'no loop')
  assert.deepEqual(events, ['hn-private-incomplete'])
  // the driver's explicit retry starts a fresh request with a fresh allowance
  p.retry()
  assert.equal(sent.length, 3)
  host.__hnPrivateUi(sent[2].id, 'dropped')
  assert.equal(sent.length, 4, 'a new request gets its own one resend')
  host.__hnPrivateUi(sent[3].id, 'ended')
})

test('F-Q8 dropped phase: an older native host never sends it and nothing changes', () => {
  const now = 1700000000000
  const o = new OperatorObserver(false, fetch, () => now, null)
  o.acceptState(noteCall(o.state, { onCall: false, call: null, since: null }, now))
  const sent: string[] = []
  const host: any = { __hnDigestNonce: 'fixture', HoloceneNative: { privateSpeechAdmission() {}, speakPrivateUi: (id: string) => sent.push(id), cancelPrivateUi() {} } }
  const p = new PrivateSpeech(o, host)
  p.request('quiet', true)
  o.acceptState(o.state)
  assert.equal(sent.length, 1, 'no phase, no guess')
})

test('HOLOC-95 R2Q: a queued readback native cancelled on pause is gone; the next admission edge does not resurrect it', () => {
  const now = 1700000000000
  const o = new OperatorObserver(false, fetch, () => now, null)
  o.acceptState(noteCall(o.state, { onCall: false, call: null, since: null }, now))
  const sent: { id: string; text: string }[] = [], cancelled: string[] = []
  const host: any = { __hnDigestNonce: 'fixture', HoloceneNative: {
    privateSpeechAdmission() {}, speakPrivateUi: (id: string, text: string) => sent.push({ id, text }), cancelPrivateUi: (id: string) => cancelled.push(id) } }
  const p = new PrivateSpeech(o, host)
  p.request('queued then paused', true)
  assert.equal(sent.length, 1)
  // The activity paused while the readback was queued: native removes it (SpeechHost.clearPrivate / dropFeedback) and says so.
  host.__hnPrivateUi(sent[0].id, 'cancelled')
  o.acceptState(noteCall(o.state, { onCall: true, call: 'active', since: 1 }, now))
  o.acceptState(noteCall(o.state, { onCall: false, call: null, since: null }, now))
  assert.equal(sent.length, 1, 'stale text was spoken again after a call ended')
  assert.deepEqual(cancelled, [])
  // A new request is untouched by the old one.
  p.request('fresh', true)
  assert.equal(sent.length, 2)
  assert.equal(sent[1].text, 'fresh')
})
