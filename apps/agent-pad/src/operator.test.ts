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
