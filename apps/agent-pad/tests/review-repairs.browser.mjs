// Adversarial built-source boundary tests. Native microphone/TTS are explicit fixtures, not Honda proof.
import assert from 'node:assert/strict'
import { rig, command, choose, browser, server, errors, base } from './driving-fixture.mjs'
const pause = page => page.waitForTimeout(50)
try {
  {
    const r = await rig('wingman', 'driving')
    const selectOnly = async label => {
      await command(r.page, 'menu')
      for (let i = 0; i < 65; i++) {
        if (await r.page.evaluate(label => window.__spoken.at(-1) === label, label)) return
        await command(r.page, 'select_next')
      }
      throw new Error(`Missing action ${label}`)
    }
    await choose(r.page, 'Record focus draft'); await command(r.page, 'toggle_record')
    await selectOnly('Save focus')
    await command(r.page, 'cancel')
    assert.equal(await r.page.evaluate(() => window.__spoken.at(-1)), 'Menu cancelled.')
    await command(r.page, 'toggle_record')
    assert.equal(await r.page.evaluate(() => window.__calls.filter(c => c.method === 'POST').length), 0, 'Cancel -> Confirm must not execute stale Save')
    assert.match(await r.page.evaluate(() => window.__spoken.at(-1)), /Choose an action before confirming/)
    await choose(r.page, 'Save focus')
    assert.equal(await r.page.evaluate(() => window.__calls.filter(c => c.method === 'POST').length), 1, 'reopened/reselected Save still works')
    for (const kind of ['amend', 'replace', 'end']) {
      await selectOnly(`${kind} saved focus`); await command(r.page, 'cancel'); await command(r.page, 'toggle_record')
      assert.doesNotMatch(await r.page.evaluate(() => window.__spoken.at(-1)), /Editing /, 'cancelled editor-opening action must not execute')
      await choose(r.page, `${kind} saved focus`)
      if (kind !== 'end') { await choose(r.page, 'Record focus draft'); await command(r.page, 'toggle_record') }
      await selectOnly(`Confirm ${kind}`)
      const writes = await r.page.evaluate(() => window.__calls.filter(c => ['PATCH','PUT','DELETE'].includes(c.method)).length)
      await command(r.page, 'cancel'); await command(r.page, 'toggle_record')
      assert.equal(await r.page.evaluate(() => window.__calls.filter(c => ['PATCH','PUT','DELETE'].includes(c.method)).length), writes, `cancelled ${kind} confirmation must not mutate`)
      // QR-4: the write count above also holds on the pre-R2-S2 navigator (Cancel closes the editor, so the Confirm action
      // is gone and apply() finds nothing), so on its own it proves little. The structural fact that protects the driver
      // is that Cancel really closed the confirmation: no Confirm action is offered anywhere in the spoken menu any more.
      await command(r.page, 'cancel')
      await command(r.page, 'menu')
      const offered = []
      for (let i = 0; i < 65; i++) {
        const label = await r.page.evaluate(() => window.__spoken.at(-1))
        if (offered.includes(label)) break
        offered.push(label); await command(r.page, 'select_next')
      }
      assert.ok(offered.length > 3, `walked the whole spoken menu (${offered.length} labels)`)
      assert.deepEqual(offered.filter(l => /^Confirm /.test(l)), [], `after Cancel no Confirm ${kind} action is reachable: ${offered.join(' | ')}`)
      await command(r.page, 'cancel')
    }
    await selectOnly('Refresh saved focus and registry')
    const reads = await r.page.evaluate(() => window.__calls.filter(c => c.method === 'GET').length)
    await command(r.page, 'cancel'); await command(r.page, 'toggle_record')
    assert.equal(await r.page.evaluate(() => window.__calls.filter(c => c.method === 'GET').length), reads, 'ordinary cancelled action must not execute either')
    assert.equal(r.uploads.length, 0)
    await r.context.close()
    console.log('PASS R2-S2 exact built Save -> Cancel -> Confirm sends no POST; explicit reselection works; amend/replace/end and ordinary actions cannot execute stale selection after Cancel')
  }
  for (const reason of ['permission_granted_retry', 'permission_denied']) {
    const r = await rig('pad', 'driving')
    await r.page.waitForSelector('.tile')
    await r.page.evaluate(() => {
      window.HoloceneNative.beginCapture = (id, name) => { window.__attempt = id; window.__calls.push({ op:'record',id,name }); window.__nativeMic = false }
    })
    await command(r.page, 'select_next'); await command(r.page, 'toggle_record')
    const original = await r.page.evaluate(() => window.__attempt)
    // Actual Activity pause ownership is verified by the compiled probe; this is its renderer result receipt.
    await r.page.evaluate(({ id, reason }) => window.__hnCaptureStarted(id, false, reason), { id:original, reason })
    assert.ok(await r.page.evaluate(reason => window.__events.some(e => reason === 'permission_granted_retry' ? e.t === 'ready' : e.t === 'failed' && e.reason === reason), reason))
    assert.equal(await r.page.evaluate(() => window.__nativeMic), false)
    assert.equal(await r.page.evaluate(() => window.__calls.filter(c => c.op === 'record').length), 1, 'consent result cannot implicitly retry recording')
    assert.equal(r.uploads.length, 0)
    await r.page.evaluate(() => { window.HoloceneNative.beginCapture = (id,name) => { window.__attempt = id; window.__nativeMic = true; window.__calls.push({op:'record',id,name}); window.__hnCaptureStarted(id,true,'') } })
    await command(r.page, 'toggle_record')
    assert.notEqual(await r.page.evaluate(() => window.__attempt), original)
    await r.page.evaluate(id => { window.__hnCaptureStarted(id,true,''); window.__hnCaptureStopped(id,btoa('stale'),'audio/ogg') }, original)
    assert.equal(await r.page.evaluate(() => window.__nativeMic), true, 'old result cannot alter explicit new recording')
    await command(r.page, 'cancel'); assert.equal(r.uploads.length, 0)
    await r.context.close()
    console.log(`PASS R2-S3 renderer ${reason}: original result releases page for explicit retry only; no implicit mic/upload and stale old result cannot affect new attempt (native fixture)`)
  }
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
  {
    // R3: an explicit state read on a call says it is held (public, content-free) instead of staying silent; nothing private is spoken.
    const r = await rig('pad', 'driving', { operator: { on_call: true, call: 'active', gate: true } })
    await r.page.waitForSelector('.tile'); await r.page.waitForTimeout(80)
    await choose(r.page, 'Read selected agent and delivery state')
    assert.equal(await r.page.evaluate(() => window.__spoken.at(-1)), 'On a call. Agent state held.')
    assert.deepEqual(await r.page.evaluate(() => window.__privateCalls), [], 'the held read withholds the private content')
    await r.context.close()
    console.log('PASS R3 Pad state read on a call speaks a held cue and withholds the private state')
  }
  {
    // N3: the parked screen and the spoken state never show a raw machine reason code; the code stays in an attribute.
    for (const code of ['permission_needed_announced', 'permission_denied']) {
      const r = await rig('pad', 'parked')
      await r.page.waitForSelector('.tile')
      await r.page.evaluate(() => { window.HoloceneNative.beginCapture = (id) => { window.__attempt = id } })
      await command(r.page, 'select_next'); await command(r.page, 'toggle_record')
      await r.page.evaluate(({ id, code }) => window.__hnCaptureStarted(id, false, code), { id: await r.page.evaluate(() => window.__attempt), code })
      await r.page.waitForFunction(() => /microphone/i.test(document.querySelector('.status')?.textContent || ''))
      const shown = await r.page.locator('.status').innerText()
      assert.ok(!shown.includes('_') && !shown.includes(code), `status shows words, not ${code}: ${shown}`)
      assert.equal(await r.page.locator('.status').getAttribute('data-status-code'), code, 'machine code stays available as an attribute')
      await r.context.close()
      const d = await rig('pad', 'driving')
      await d.page.waitForSelector('.tile')
      await d.page.evaluate(() => { window.HoloceneNative.beginCapture = (id) => { window.__attempt = id } })
      await command(d.page, 'select_next'); await command(d.page, 'toggle_record')
      await d.page.evaluate(({ id, code }) => window.__hnCaptureStarted(id, false, code), { id: await d.page.evaluate(() => window.__attempt), code })
      await choose(d.page, 'Read selected agent and delivery state')
      const said = await d.page.evaluate(() => window.__spoken.at(-1))
      assert.ok(!said.includes('_') && !said.includes(code) && /microphone/i.test(said), `spoken state has no raw code: ${said}`)
      await d.context.close()
    }
    console.log('PASS N3 raw mic reason codes are words on screen and in the spoken state, code kept in data-status-code')
  }
  {
    // N4: Replay for the still-selected agent after the page was reloaded (a tab round-trip restores the selection
    // silently, with no digest loaded) refreshes the digest and plays it, or says why not. It never claims "stale" for a
    // selection that simply was not re-armed.
    const deliver = `(agent) => setTimeout(() => window.__hnDigest(agent, { agentId: agent, status: 'available', text: 'alpha finished',
      sourceSessionId: 'session-1', digestId: 'a'.repeat(64), sourceAt: new Date().toISOString() }))`
    const r = await rig('pad', 'driving')
    await r.page.waitForSelector('.tile'); await r.page.waitForTimeout(80)
    await r.page.evaluate(`window.__selects = 0; window.HoloceneNative.selectDigest = (agent) => { window.__selects++; (${deliver})(agent) }`)
    await choose(r.page, 'Replay selected session summary')
    await r.page.waitForFunction(() => window.__calls.some(c => c.op === 'summary'))
    assert.equal(await r.page.evaluate(() => window.__calls.find(c => c.op === 'summary').args[0]), 'alpha')
    assert.equal(await r.page.evaluate(() => window.__selects), 1)
    assert.ok(!(await r.page.evaluate(() => window.__spoken)).some(x => /unavailable or stale/.test(x)), 'no false stale claim')
    // the digest is loaded now: a second Replay plays at once without another host read
    await choose(r.page, 'Replay selected session summary')
    assert.equal(await r.page.evaluate(() => window.__calls.filter(c => c.op === 'summary').length), 2)
    assert.equal(await r.page.evaluate(() => window.__selects), 1)
    await r.context.close()
    // a genuinely missing digest is said aloud, with nothing played
    const m = await rig('pad', 'driving')
    await m.page.waitForSelector('.tile'); await m.page.waitForTimeout(80)
    await m.page.evaluate(() => { window.HoloceneNative.selectDigest = (agent) => setTimeout(() => window.__hnDigest(agent, { agentId: agent, status: 'unavailable' })) })
    await choose(m.page, 'Replay selected session summary')
    await m.page.waitForFunction(() => window.__spoken.some(x => /No current session summary for ALPHA\. Nothing played\./.test(x)))
    assert.equal(await m.page.evaluate(() => window.__calls.filter(c => c.op === 'summary').length), 0)
    await m.context.close()
    // and on a call the replay stays held
    const c = await rig('pad', 'driving', { operator: { on_call: true, call: 'active', gate: true } })
    await c.page.waitForSelector('.tile'); await c.page.waitForTimeout(80)
    await choose(c.page, 'Replay selected session summary')
    assert.equal(await c.page.evaluate(() => window.__spoken.at(-1)), 'On a call. Summary held.')
    await c.context.close()
    // F2 (HOLOC-95 round 1): a Replay still waiting for its digest is cancelled by a new selection, so its 8 s cue never
    // speaks about the agent that is no longer in front. The host never delivers here, so only the timer can speak.
    const w = await rig('pad', 'driving')
    await w.page.waitForSelector('.tile'); await w.page.waitForTimeout(80)
    await w.page.evaluate(() => { window.HoloceneNative.selectDigest = () => {} })
    await choose(w.page, 'Replay selected session summary')
    await w.page.waitForFunction(() => window.__spoken.includes('Refreshing the summary.'))
    await command(w.page, 'select_next')
    const unavailable = () => w.page.evaluate(() => window.__spoken.filter(x => x === 'Summary voice unavailable. Nothing played.').length)
    await w.page.waitForTimeout(8600)
    assert.equal(await unavailable(), 0, 'a stale Replay timer spoke about the previous agent after a new selection (F2)')
    // and a Replay that is still waiting when the driver goes back to the grid is cancelled too
    await w.page.evaluate(() => { window.__spoken.length = 0 })
    await choose(w.page, 'Replay selected session summary')
    await w.page.waitForFunction(() => window.__spoken.includes('Refreshing the summary.'))
    await command(w.page, 'back')
    await w.page.waitForTimeout(8600)
    assert.equal(await unavailable(), 0, 'a stale Replay timer spoke after leaving the agent (F2)')
    await w.context.close()
    console.log('PASS N4 Replay after a reload refreshes the restored selection digest and plays it; a missing one is spoken; a call holds it')
    console.log('PASS F2 a pending Replay is cancelled by a new selection and by leaving the agent: no stale "Summary voice unavailable"')
  }
  {
    // N6: the empty Wingman readback has no stray period.
    const r = await rig('wingman', 'driving')
    await choose(r.page, 'Read focus and priorities back')
    await r.page.waitForFunction(() => window.__privateCalls.length > 0)
    assert.equal(await r.page.evaluate(() => window.__privateCalls.at(-1).text), 'Focus empty. Not saved.')
    await r.context.close()
    console.log('PASS N6 empty Wingman readback speaks "Focus empty. Not saved."')
  }
  assert.deepEqual(errors,[])
} finally {await browser.close();await new Promise(done=>server.close(done))}
