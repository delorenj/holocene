// Adversarial built-source boundary tests. Native microphone/TTS are explicit fixtures, not Honda proof.
import assert from 'node:assert/strict'
import { rig, command, choose, browser, server, errors, base } from './driving-fixture.mjs'
const pause = page => page.waitForTimeout(50)
try {
  for (const held of [false, true]) {
    const r = await rig('pad', 'driving', { operator: { on_call: held, gate: true } })
    await r.page.waitForSelector('.tile'); await r.page.waitForTimeout(80)
    assert.equal(await r.page.evaluate(() => window.__events.filter(e => e.t === 'sound').length), 0, 'automatic native ready/mount is silent')
    await choose(r.page, 'Enable reply sound')
    assert.deepEqual(await r.page.evaluate(() => window.__events.filter(e => e.t === 'sound').map(e => e.reason)), [held ? 'held' : 'native_ready'])
    assert.equal(r.uploads.length, 0)
    await r.context.close()
    console.log(`PASS explicit native reply-sound ${held ? 'held call' : 'ready without browser autoplay'} outcome via host event/single-arbiter protocol; mount silent (native fixture)`)
  }
  {
    const r = await rig('pad', 'driving')
    await r.page.waitForSelector('.tile')
    await r.page.evaluate(() => {
      window.HoloceneNative.beginCapture = (id, name) => {
        window.HoloceneNative.speakUi('Microphone not granted. The host forbids permission setup now. Acquire permission explicitly before this restriction, then retry recording. Nothing recorded.')
        window.__hnCaptureStarted(id, false, 'permission_needed_announced')
      }
    })
    await command(r.page, 'select_next'); await command(r.page, 'toggle_record')
    assert.equal(await r.page.evaluate(() => window.__spoken.filter(x => x.startsWith('Microphone not granted.')).length), 1)
    assert.ok(await r.page.evaluate(() => window.__events.some(e => e.t === 'failed' && e.reason === 'permission_needed_announced')))
    assert.equal(await r.page.evaluate(() => !!window.__nativeMic), false); assert.equal(r.uploads.length, 0)
    await r.context.close()
    console.log('PASS one authoritative blocked-native-mic cue plus page failed state, no mic/upload (native fixture; compiled Activity asserts no second failure cue)')
  }
  for (const captureProtocol of ['legacy', 'unsupported', 'incomplete-v2']) {
    const r = await rig('pad', 'driving', { captureProtocol })
    await r.page.waitForSelector('.tile')
    await command(r.page, 'select_next'); await command(r.page, 'toggle_record')
    assert.equal(await r.page.evaluate(() => !!window.__nativeMic), false, 'unsupported host must never acquire mic')
    assert.equal(await r.page.evaluate(() => window.__calls.filter(x => x.op === 'record' || x.op === 'legacy-record').length), 0, 'no unsafe legacy fallback')
    assert.ok(await r.page.evaluate(() => window.__events.some(x => x.t === 'failed' && x.reason === 'native_capture_protocol')), 'truthful native protocol refusal')
    await command(r.page, 'cancel'); await command(r.page, 'toggle_record')
    assert.equal(r.uploads.length, 0)
    assert.equal(await r.page.evaluate(() => !!window.__nativeMic), false)
    await r.context.close()
    console.log(`PASS built page refuses ${captureProtocol} native capture: explicit failed protocol, no legacy start, mic acquisition or upload; paired native/page delivery still required`)
  }
  {
    const r = await rig('pad', 'driving')
    await r.page.waitForSelector('.tile'); await command(r.page, 'select_next'); await command(r.page, 'toggle_record')
    const attempt = await r.page.evaluate(() => window.__attempt)
    await r.page.evaluate(id => {
      window.__nativeMic = false
      window.__hnCaptureStopped(id, btoa('bounded-duration-audio'), 'audio/ogg', { peak_dbfs: -10, rms_dbfs: -20, samples: 100 })
    }, attempt)
    await r.page.waitForFunction(() => window.__events.some(x => x.t === 'stopped'))
    await r.page.waitForTimeout(100)
    assert.equal(r.uploads.length, 1, 'duration completion uses the corresponding normal result handler')
    assert.match(r.uploads[0].key, /beta/)
    assert.equal(await r.page.evaluate(() => !!window.__nativeMic), false)
    await r.page.evaluate(id => window.__hnCaptureStopped(id, btoa('duplicate'), 'audio/ogg'), attempt)
    assert.equal(r.uploads.length, 1, 'duplicate old completion cannot redeliver')
    await r.context.close()
    console.log('PASS matching bounded-native-duration completion closes page state and sends one identity-bound memo; duplicate completion ignored (host callback fixture)')
  }
  for (const phase of ['permission', 'arming', 'live-before-js-ack']) {
    const { page, context, uploads } = await rig('pad', 'driving')
    await page.waitForSelector('.tile')
    await command(page, 'select_next')
    await page.evaluate(phase => {
      window.__realCancel = window.HoloceneNative.cancelCapture
      window.HoloceneNative.beginCapture = (id, name) => { window.__attempt = id; window.__nativeMic = phase === 'live-before-js-ack'; window.__calls.push({ op: 'record', id, name }) }
      window.HoloceneNative.cancelCapture = id => { if (id === window.__attempt) window.__nativeMic = false; window.__cancelAck = () => window.__hnCaptureCancelled(id) }
    }, phase)
    await command(page, 'toggle_record')
    const old = await page.evaluate(() => window.__attempt)
    await command(page, 'cancel')
    assert.equal(await page.evaluate(() => window.__nativeMic), false)
    const count = await page.evaluate(() => window.__calls.filter(c => c.op === 'record').length)
    await command(page, 'toggle_record')
    assert.equal(await page.evaluate(() => window.__calls.filter(c => c.op === 'record').length), count, 'cannot forget unacknowledged discard and start another mic')
    await page.evaluate(old => window.__hnCaptureStarted(old, true, ''), old)
    await page.evaluate(() => window.__cancelAck())
    await page.waitForFunction(() => !document.querySelector('.rec').textContent.includes('Starting'))
    assert.equal(uploads.length, 0)
    await page.evaluate(() => {
      window.HoloceneNative.cancelCapture = window.__realCancel
      window.HoloceneNative.beginCapture = (id, name) => { window.__attempt = id; window.__nativeMic = true; window.__hnCaptureStarted(id, true, '') }
    })
    await command(page, 'toggle_record')
    const current = await page.evaluate(() => window.__attempt)
    assert.notEqual(current, old)
    await page.evaluate(old => { window.HoloceneNative.cancelCapture(old); window.__hnCaptureStarted(old, true, ''); window.__hnCaptureStopped(old, btoa('cancelled'), 'audio/ogg') }, old)
    assert.equal(await page.evaluate(() => window.__nativeMic), true, 'stale cancel/completion cannot affect newer attempt')
    await command(page, 'cancel')
    assert.equal(await page.evaluate(() => window.__nativeMic), false)
    assert.equal(uploads.length, 0)
    await context.close()
    console.log(`PASS correlated cancellation ${phase}: keep lock until discard ack, mic closed, delayed success ignored, stale cancel cannot touch new capture, no uploads`)
  }
  {
    const { page, context } = await rig('wingman', 'driving')
    await page.evaluate(() => window.__hnHost({ driving:true,noText:true,noKeyboard:true,noSetup:true,noVideo:true,maxItems:1,maxLabel:0 }))
    const secret='SECRET dictated sensitive account project'
    await choose(page,'Record unresolved project mention')
    await page.evaluate(secret=>{window.__captureText=secret},secret)
    await command(page,'toggle_record')
    await choose(page,'Add recorded unresolved mention')
    await command(page,'menu')
    for(let i=0;i<45;i++) {
      const visible=await page.locator('body').innerText()
      assert.doesNotMatch(visible,/SECRET|sensitive account|Alpha project|Beta project/)
      assert.deepEqual(await page.locator('[title],[aria-label],[aria-description],textarea,input,blockquote').evaluateAll(nodes=>nodes.filter(n=>n.getClientRects().length).map(n=>n.outerHTML)),[])
      await command(page,'select_next')
    }
    assert.ok((await page.evaluate(()=>window.__privateCalls)).some(x=>x.text.includes(secret)), 'full label still has its audible counterpart')
    await choose(page,'Read focus and priorities back')
    const failed = await page.evaluate(()=>window.__private.text)
    await page.evaluate(()=>window.__hnPrivateUi(window.__private.id,'incomplete'))
    await choose(page,'Retry incomplete readback')
    assert.equal(await page.evaluate(()=>window.__private.text), failed, 'retry keeps the exact failed readback, not an intervening spoken selection label')
    await page.evaluate(()=>window.__hnHost({driving:false,noText:false,noKeyboard:false,noSetup:false,noVideo:false,maxItems:0,maxLabel:0}))
    await page.getByLabel('Focus text').fill('parked editor retained')
    assert.match(await page.locator('body').innerText(),/SECRET dictated sensitive account project/)
    await context.close()
    console.log('PASS NO_TEXT maxLabel=0: dictated mention never enters visible action text/title/aria; private speech label and parked editor retained')
  }
  {
    const {page,context,operator}=await rig('wingman','driving',{holdBoot:true,operator:{on_call:true,call:'active',gate:true}})
    // No spoken private labels are available on a call. Exercise explicit controls by their known first choices.
    await command(page,'menu');await command(page,'select_next');await command(page,'toggle_record')
    await page.evaluate(()=>{window.__captureText='PRIVATE boot acquisition plan'})
    await command(page,'toggle_record')
    await command(page,'menu');await command(page,'select_prev');await command(page,'toggle_record')
    assert.equal((await page.evaluate(()=>window.__privateCalls)).length,0,'boot read is pending, not an inferred no-call')
    operator.release();await pause(page)
    assert.equal((await page.evaluate(()=>window.__privateCalls)).length,0,'active-call boot submits no private text')
    await page.waitForFunction(()=>window.__streams.length>0)
    await page.evaluate(()=>window.__emitCall({on_call:false,gate:true}))
    await page.waitForFunction(()=>window.__privateCalls.some(c=>c.text.includes('PRIVATE boot')))
    await page.evaluate(()=>window.__emitCall({on_call:true,call:'active',gate:true}))
    assert.equal(await page.evaluate(()=>window.__nativeSpeaking),false)
    const calls=await page.evaluate(()=>window.__privateCalls.length)
    const since=new Date(Date.now()-1000).toISOString().replace(/\.\d{3}Z$/,'Z')
    await page.evaluate(since=>window.__emitCall({on_call:true,gate:true,in_car:true,car_device:'fixture-device-123',car_since:since,car_expires_at:(Date.now()+350)/1000}),since)
    assert.equal(await page.evaluate(()=>window.__nativeSpeaking),true)
    await page.waitForTimeout(450)
    assert.equal(await page.evaluate(()=>window.__nativeSpeaking),false,'exact exemption expiry cuts readback, not next user input')
    assert.equal(await page.evaluate(()=>window.__privateCalls.length),calls,'native held request is not resubmitted with duplicate private text')
    await page.evaluate(()=>window.__emitCall({on_call:false,gate:true}))
    assert.equal(await page.evaluate(()=>window.__nativeSpeaking),true)
    assert.ok(await page.evaluate(()=>window.__cuts>=2))
    await context.close()
    console.log('PASS shared call observer: active-call boot before private text, mid-read hold, valid car exemption, exact expiry cut, hangup native-admission resume (native playback fixture)')
  }
  {
    const body={on_call:true,call:'active',gate:true}
    const r=await rig('pad','driving',{operator:body})
    await r.page.goto(base+'/?surface=wingman')
    await r.page.waitForFunction(()=>typeof window.__hnControl==='function')
    await command(r.page,'menu');await command(r.page,'toggle_record')
    await pause(r.page)
    assert.ok(r.operator.reads>=2,'Wingman boot re-observes after the old document is gone')
    assert.deepEqual(await r.page.evaluate(()=>window.__privateCalls),[])
    await r.context.close()
    console.log('PASS Pad -> Wingman document switch retains shared call policy, boot observation and private gate')
  }
  {
    const r=await rig('wingman','driving',{browser:true,operator:{on_call:true,call:'active',gate:true}})
    await r.page.waitForFunction(()=>window.__streams.length>0)
    await command(r.page,'menu');await command(r.page,'toggle_record')
    assert.deepEqual(await r.page.evaluate(()=>window.__privateCalls),[])
    await r.page.evaluate(()=>window.__emitCall({on_call:false,gate:true}))
    await r.page.waitForFunction(()=>window.__privateCalls.some(c=>c.text.includes('private focus plan')))
    await r.page.evaluate(()=>window.__emitCall({on_call:true,call:'active',gate:true}))
    assert.equal(await r.page.evaluate(()=>window.__nativeSpeaking),false)
    await r.page.evaluate(()=>window.__emitCall({on_call:false,gate:true}))
    assert.equal(await r.page.evaluate(()=>window.__nativeSpeaking),true)
    assert.ok(await r.page.evaluate(()=>window.__cuts>=1))
    await r.context.close()
    console.log('PASS built browser speech admission: active boot blocked, hangup plays, new call cuts and holds exact request, hangup resumes')
  }
  assert.deepEqual(errors,[])
} finally {await browser.close();await new Promise(done=>server.close(done))}
