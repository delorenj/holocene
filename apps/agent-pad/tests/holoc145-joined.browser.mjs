// One joined Activity -> actual showView/loadUrl -> built hosted page -> fake pane-bound Summary request.
// No hand-authored __hnControl dispatch. Every control script below comes verbatim from the actual native host.
// Framework TTS completions are fake; this is NOT an installed app, Honda input, or audible delivery proof.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const lifecycle = !!process.env.HOLOC159_LIFECYCLE
const fixtureOrigin = lifecycle ? 'http://localhost' : 'http://fixture.invalid'
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
const native = spawn('java', ['-Djava.io.tmpdir=' + process.env.HOLOC145_NATIVE_WORK,
  '-cp', process.env.HOLOC145_NATIVE_CP, 'Holoc145JoinedProbe', ...(process.env.HOLOC145_OLD_HOST ? ['old'] : [])], { stdio: ['pipe', 'pipe', 'pipe'] })
let nativeError = ''
native.stderr.on('data', b => { nativeError += b.toString() })
const lines = createInterface({ input: native.stdout })[Symbol.asyncIterator]()
const ready = await lines.next()
assert.equal(ready.value, 'READY', nativeError)
const encode = value => Buffer.from(String(value)).toString('base64')
const decode = value => Buffer.from(value, 'base64').toString()
async function rpc(command, ...args) {
  native.stdin.write([command, ...args.map(encode)].join('\t') + '\n')
  const records = []
  for (;;) {
    const line = await lines.next()
    if (line.done) throw Error(`Native fixture stopped: ${nativeError}`)
    const [kind, body] = line.value.split('\t')
    if (kind === 'OUT') records.push(decode(body))
    else if (kind === 'DONE') return { records, state: decode(body).split('\t') }
    else throw Error(`Unexpected native fixture output: ${line.value}`)
  }
}

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH, headless: true, chromiumSandbox: true,
  args: ['--disable-dev-shm-usage'],
})
try {
  const context = await browser.newContext()
  const page = await context.newPage()
  const blocked = [], pageErrors = [], emitted = []
  let loaded = false, legacyLoad = false, strictRollback = false
  let playback
  page.on('pageerror', e => pageErrors.push(String(e)))
  await page.route('**/*', async route => {
    const u = new URL(route.request().url())
    if (lifecycle && u.pathname === '/roster/roster.json') return route.fulfill({ json: { agents: [{ id: 'alpha', name: 'Alpha', color: '#4f8cff' }] } })
    if (lifecycle && u.searchParams.has('list-type')) return route.fulfill({ contentType: 'application/xml', body: '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>' })
    if (u.origin !== fixtureOrigin) { blocked.push(u.href); return route.abort() }
    if (u.pathname === '/fixture/consume-legacy') {
      // Model Android's synchronous JavascriptInterface by consulting the ACTUAL native bridge.
      // The page's synchronous XHR is fulfilled here; no renderer/native grant is fabricated.
      const answer = await rpc('consumeLegacy', u.searchParams.get('nonce'), u.searchParams.get('token'))
      assert.equal(answer.records.length, 1)
      return route.fulfill({ body: answer.records[0].split('\t')[1], contentType: 'text/plain' })
    }
    if (u.pathname === '/upload/operator') return route.fulfill({ json: lifecycle ? { on_call: false, gate: true } : {} })
    if (lifecycle && (u.pathname.startsWith('/upload/') || u.pathname.startsWith('/api/'))) return route.fulfill({ status: 503, json: {} })
    const path = u.pathname === '/' ? '/index.html' : u.pathname
    if (path !== '/index.html' && !/^\/assets\/[-\w.]+$/.test(path)) {
      blocked.push(u.href); return route.abort()
    }
    const dist = legacyLoad && process.env.PAD_TEST_LEGACY_DIST ? process.env.PAD_TEST_LEGACY_DIST : process.env.PAD_TEST_DIST
    return route.fulfill({
      body: await readFile(resolve(dist, '.' + path)),
      contentType: path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html',
    })
  })
  async function load(actualUrl) {
    const u = new URL(actualUrl)
    if (!lifecycle && u.searchParams.get('surface') !== 'wingman') return
    assert.equal(u.origin, 'https://agent-pad.delo.sh')
    const snapshot = (await rpc('snapshot')).records.find(s => s.startsWith('snapshot\t')).split('\t')
    await page.addInitScript(({ nonce, host, lifecycle, playback }) => {
      window.__hnDigestNonce = nonce
      window.EventSource = undefined
      window.__bridgeOut = []; window.__effects = { requests: [], forbidden: [], speech: [] }
      if (lifecycle && location.origin === 'http://localhost') localStorage.setItem('agentpad.agent', 'alpha')
      const out = (...args) => window.__bridgeOut.push(args)
      const forbidden = kind => (...args) => window.__effects.forbidden.push({ kind, args })
      window.HoloceneNative = {
        hostState: () => host,
        isDigestPageCurrent: page => page === nonce,
        consumeLegacyMenuConfirmation: (page, token) => {
          const request = new XMLHttpRequest()
          request.open('GET', `/fixture/consume-legacy?nonce=${encodeURIComponent(page)}&token=${encodeURIComponent(token)}`, false)
          request.send()
          return request.status === 200 && request.responseText === 'true'
        },
        padEvent: raw => out('event', raw),
        navigationCue: (nonce, token, text) => out('cue', nonce, token, text),
        cancelNavigation: (nonce, token) => out('cancelCue', nonce, token),
        speakUi: text => { window.__effects.speech.push(text); out('speech', text) },
        beginCapture: forbidden('capture'), start: forbidden('start'), startFor: forbidden('startFor'),
        stopCapture: forbidden('stopCapture'), stop: forbidden('stop'), playReply: forbidden('audio'),
        playSummary: forbidden('summary-audio'), captureFocus: forbidden('captureFocus'),
        focusRequest: (id, method, path, raw) => {
          const body = raw ? JSON.parse(raw) : null
          window.__effects.requests.push({ method, path, body })
          const panes = [{ key: 'pane-a', pmName: 'Alpha', tabName: 'One' },
            { key: 'pane-b', pmName: 'Beta', tabName: 'Two' }]
          const data = path === '/api/wingman/panes' ? { panes }
            : path === '/api/wingman/summary' ? (lifecycle ? { ok: true, text: 'Fixture pane summary.', audio_b64: playback[2], ext: 'ogg', generation: JSON.parse(playback[3]) } : { ok: true, text: '' }) : { ok: false }
          if (path.includes('/crank/')) window.__effects.forbidden.push({ kind: 'crank', path })
          queueMicrotask(() => window.__hnFocusReply(id, { status: 200, body: data }))
        },
      }
      if (lifecycle) {
        const forward = name => (...args) => out('nativeCall', name, ...args)
        for (const name of ['privateSpeechAdmission', 'offerGovernedSummary', 'cancelGovernedSummary',
          'selectDigest', 'refreshDigest', 'interruptSummary', 'clearDigest', 'playSummary', 'playReply', 'stopReply'])
          window.HoloceneNative[name] = forward(name)
        window.__effects.admissions = []
        window.HoloceneNative.privateSpeechAdmission = (raw, nonce) => { window.__effects.admissions.push(raw); out('nativeCall', 'privateSpeechAdmission', raw, nonce) }
        window.HoloceneNative.governedSummaryVersion = () => 1
      }
      // Accidentally introducing a second player or invoking browser synthesis fails without making sound.
      window.speechSynthesis.speak = forbidden('browser-speech')
      window.Audio = function () { window.__effects.forbidden.push({ kind: 'browser-audio' }) }
    }, { nonce: snapshot[1], host: snapshot[2], lifecycle, playback })
    assert.equal(u.searchParams.get('nav'), legacyLoad && !strictRollback ? null : '1')
    await page.goto(fixtureOrigin + '/' + u.search)
    await page.waitForFunction(wingman => typeof window.__hnControl === 'function' &&
      (!wingman || window.__effects.requests.some(r => r.path === '/api/wingman/panes')), u.searchParams.get('surface') === 'wingman')
    loaded = true
  }
  async function apply(records) {
    for (const record of records) {
      const index = record.indexOf('\t'), kind = record.slice(0, index), body = record.slice(index + 1)
      if (kind === 'load' && body !== 'about:blank') await load(body)
      if (kind === 'load' && body === 'about:blank' && lifecycle) { loaded = false; await page.goto('about:blank') }
      if (kind === 'js') {
        emitted.push(body)
        if (loaded) await page.evaluate(script => (0, eval)(script), body)
      }
    }
  }
  async function flush() {
    if (!loaded) return
    for (let round = 0; round < 40; round++) {
      const calls = await page.evaluate(() => window.__bridgeOut.splice(0))
      if (!calls.length) return
      for (const [command, ...args] of calls) await apply((await rpc(command, ...args)).records)
    }
    throw Error('Bridge did not settle')
  }
  async function act(command, ...args) {
    const answer = await rpc(command, ...args)
    await apply(answer.records); await flush()
    assert.equal(answer.state[3], 'false', 'navigation armed the native recorder')
    assert.equal(answer.state[4], '0', 'navigation requested permission')
    return answer
  }
  async function openPageActions() {
    await act('tap'); await act('complete')
    for (let i = 0; i < 3; i++) { await act('next'); await act('complete') }
    await act('previous')
  }
  const summaries = async () => (await page.evaluate(() => window.__effects.requests))
    .filter(r => r.path === '/api/wingman/summary')

  async function lifecycleRegression() {
    const bootstrap = await rpc('audioSnapshot')
    playback = bootstrap.records.find(s => s.startsWith('audio\t')).split('\t')
    await apply(bootstrap.records); await flush(); await act('mode', 'driving')
    assert.equal(loaded, true, 'onCreate URL did not mount the real Pad renderer')
    await page.waitForSelector('[data-agent=alpha]')
    const speech = async () => JSON.parse((await rpc('speechSnapshot')).records.find(s => s.startsWith('spoken\t')).split('\t')[1])
    const audio = async () => (await rpc('audioSnapshot')).records
    const count = async () => Number((await audio()).find(s => s.startsWith('audio\t')).split('\t')[1])
    const quiet = async label => {
      await page.waitForTimeout(80); await flush(); await act('complete')
      assert.deepEqual(await speech(), [], label)
      assert.equal(await count(), 0, label + ' started private audio')
      if (loaded) {
        assert.deepEqual(await page.evaluate(() => window.__effects.speech), [], label + ' emitted page speech')
        assert.deepEqual(await page.evaluate(() => window.__effects.forbidden), [], label + ' caused private effects')
      }
    }
    await quiet('cold onCreate + Pad renderer mount')
    for (const surface of ['PAD', 'WINGMAN', 'DIAGNOSTICS']) {
      await act('surface', surface)
      assert.equal(loaded, surface !== 'DIAGNOSTICS', surface + ' renderer presence disagrees with actual URL')
      if (loaded) { await act('reload'); await quiet(surface + ' renderer reload') }
      for (const mode of ['parked', 'driving', 'unknown', 'driving']) {
        await act('mode', mode); await act('pause'); await act('resume')
        await quiet(surface + ' mode/resume')
      }
    }
    const callbacks = (await rpc('speechSnapshot')).records.find(s => s.startsWith('spoken\t')).split('\t')
    assert.ok(Number(callbacks[2]) >= 4 && callbacks[2] === callbacks[3], 'production page clients did not run')

    // A post-lifecycle, explicitly requested Summary. Choose cannot borrow an unheard or interrupted readback.
    await act('surface', 'WINGMAN'); await openPageActions()
    await act('previous'); assert.deepEqual(await summaries(), [])
    await act('interrupt'); await act('complete'); await act('previous'); assert.deepEqual(await summaries(), [])
    await act('stop'); await openPageActions(); await act('complete'); await act('previous')
    await page.waitForFunction(() => window.__effects.requests.some(r => r.path === '/api/wingman/summary'))
    await page.waitForTimeout(30); await flush(); await act('complete')
    assert.deepEqual(await summaries(), [{ method: 'POST', path: '/api/wingman/summary', body: { key: 'pane-a' } }])
    assert.equal(await count(), 1, 'requested Summary did not reach real native player')
    assert.ok((await audio()).includes('clip\t0\t1'), 'Summary clip never started')
    await page.waitForFunction(() => window.__effects.speech.includes('Reading summary.'))
    await act('audioComplete', '0')
    await page.waitForFunction(() => window.__effects.speech.includes('Summary read.'))
    const allowedGate = await page.evaluate(() => window.__effects.admissions.at(-1))
    console.log('PASS post-lifecycle requested Wingman Summary: exact completed menu admission; real bridge, native authority, arbiter and player started/ended; renderer received both phases')

    // Replay through the real Pad renderer -> production NativeBridge/PadDigestBridge/SpeechHost/ReplyPlayer.
    await act('surface', 'PAD'); await act('pause'); await act('resume')
    await page.waitForSelector('[data-agent=alpha]'); await flush()
    const beforeReplay = await count()
    await openPageActions(); await act('complete')
    // Pad actions start at Record. Next -> Cancel -> All agents -> Replay.
    for (let i=0;i<3;i++) { await act('next'); await act('complete') }
    const beforeChoose = await count()
    await act('previous'); await page.waitForTimeout(30); await flush(); await act('complete')
    assert.equal(beforeChoose, beforeReplay, 'Replay started before explicit completed choice')
    const replayCount = await count()
    const replayFailure = replayCount !== beforeReplay + 1
      ? `Pad Replay: expected ${beforeReplay + 1} prepared clips after completed choice, got ${replayCount}; native digest requests: ${(await audio()).find(s => s.startsWith('audio\t')).split('\t')[6]}` : null
    if (!replayFailure) {
      assert.ok((await audio()).includes(`clip\t${beforeReplay}\t1`), 'Replay clip never started')
      await act('audioComplete', String(beforeReplay))
    }
    assert.ok((await audio()).some(s => s.includes('/v1/pad-summary?agentId=alpha&sourceSessionId=session-159&digestId=')))
    console.log(replayFailure ? 'FAIL ' + replayFailure : 'PASS post-lifecycle Pad Replay started/ended')

    // A delivered reply enters through the same production NativeBridge as the page transport.
    // It may not play with stale or held private admission; no synthetic REPLY/Say or privateAllowed override.
    await act('pause'); await act('resume')
    const current = (await rpc('snapshot')).records.find(s => s.startsWith('snapshot\t')).split('\t')[1]
    const admission = JSON.stringify({ ready: true, allowed: false, transitions: [] })
    await act('nativeCall', 'privateSpeechAdmission', admission, current)
    const replyCount = await count()
    const phaseStart = emitted.length
    await act('nativeCall', 'offerGovernedReply', 'held-reply', playback[2], 'ogg', playback[4], current)
    assert.equal(await count(), replyCount, 'held private reply started')
    assert.ok(emitted.slice(phaseStart).some(s => s.includes('__hnGovernedReply') && s.includes('unavailable')), 'held owner did not refuse reply')
    assert.ok(allowedGate && JSON.parse(allowedGate).ready && JSON.parse(allowedGate).allowed, 'real page observer did not supply allowed admission')
    await act('nativeCall', 'privateSpeechAdmission', allowedGate, current)
    await act('nativeCall', 'offerGovernedReply', 'delivered-reply', playback[2], 'ogg', playback[4], current)
    await act('complete')
    assert.equal(await count(), replyCount + 1, 'delivered reply did not reach real native player')
    assert.ok((await audio()).includes(`clip\t${replyCount}\t1`), 'reply clip never started')
    assert.ok(emitted.some(s => s.includes('__hnGovernedReply') && s.includes('delivered-reply') && s.includes('started')))
    await act('audioComplete', String(replyCount))
    assert.ok(emitted.some(s => s.includes('__hnGovernedReply') && s.includes('delivered-reply') && s.includes('ended')))
    // An explicit replay of the delivered bytes, under a fresh attempt after another lifecycle transition.
    await act('pause'); await act('resume')
    await act('nativeCall', 'privateSpeechAdmission', allowedGate, current)
    await act('nativeCall', 'offerGovernedReply', 'reply-replay', playback[2], 'ogg', playback[4], current)
    await act('complete')
    assert.equal(await count(), replyCount + 2, 'reply replay did not reach real native player')
    assert.ok((await audio()).includes(`clip\t${replyCount+1}\t1`), 'replayed reply never started')
    await act('audioComplete', String(replyCount+1))
    assert.ok(emitted.some(s => s.includes('__hnGovernedReply') && s.includes('reply-replay') && s.includes('ended')))
    console.log('PASS post-lifecycle governed delivered reply + replay: actual NativeBridge/authority/arbiter/player started/ended; held privacy rejected. Synthetic delivery, not real Pad reply polling.')
    assert.deepEqual(await page.evaluate(() => window.__effects.forbidden), [])
    assert.deepEqual(blocked, []); assert.deepEqual(pageErrors, [])
    console.log('PASS HOLOC-159 actual onCreate/page clients + built Pad/Wingman mount/reload/mode/resume quiet; zero capture/send/Crank/permission effects; NOT device/audio proof')
    assert.equal(replayFailure, null, 'Required requested Pad Replay playback positive remains red')
  }

  async function legacyRegressions(open, choose, cancel, next) {
    await open()
    await act(choose)
    assert.deepEqual(await summaries(), [], 'legacy confirmation bypassed exact completed readback')
    await act('interrupt'); await act('complete'); await act(choose)
    assert.deepEqual(await summaries(), [], 'interrupted legacy readback admitted Choose')
    await act('speech', 'Unrelated interface status'); await act('complete'); await act(choose)
    assert.deepEqual(await summaries(), [], 'unrelated UI speech authorized legacy menu')
    await act(cancel); await open(); await act('complete')
    const delayed = await rpc(choose)
    assert.ok(delayed.records.some(s => s.includes('consumeLegacyMenuConfirmation') && s.includes("action:'toggle_record'")))
    await act(cancel); await apply(delayed.records); await flush()
    assert.deepEqual(await summaries(), [], 'delayed legacy Choose survived Cancel')
    assert.deepEqual(await page.evaluate(() => window.__effects.forbidden), [], 'cancelled legacy Choose became idle capture')
    await open(); await act('complete')
    await apply(delayed.records); await flush()
    assert.deepEqual(await summaries(), [], 'old legacy confirmation authorized reopened menu')
    const changed = await rpc(choose)
    await act(next); await act('complete') // Now Crank, never consent to it.
    await apply(changed.records); await flush()
    assert.deepEqual(await page.evaluate(() => window.__effects.forbidden), [], 'old legacy confirmation applied another selection')
    await act(cancel); await open(); await act('complete')
    const positive = await act(choose)
    const script = positive.records.find(s => s.includes('consumeLegacyMenuConfirmation')).slice(3)
    await page.waitForFunction(() => window.__effects.requests.some(r => r.path === '/api/wingman/summary'))
    await page.evaluate(script => (0, eval)(script), script); await flush()
    assert.deepEqual(await summaries(), [{ method: 'POST', path: '/api/wingman/summary', body: { key: 'pane-a' } }])
    assert.deepEqual(await page.evaluate(() => window.__effects.forbidden), [], 'legacy replay became idle capture/send')
  }

  if (lifecycle) {
    await lifecycleRegression()
  } else {
  // Compile this fixture against the real pre-v1 host classes when HOLOC145_OLD_HOST is set.
  if (process.env.HOLOC145_OLD_HOST) {
    legacyLoad = true
    await act('legacyPage')
    await act('oldOpen')
    const confirmation = await act('oldConfirm')
    assert.ok(confirmation.records.some(s => s.includes("action:'toggle_record'")))
    await page.waitForFunction(() => window.__effects.requests.some(r => r.path === '/api/wingman/summary'))
    assert.deepEqual(await summaries(), [{ method: 'POST', path: '/api/wingman/summary', body: { key: 'pane-a' } }])
    assert.deepEqual(await page.evaluate(() => window.__effects.forbidden), [])
    assert.deepEqual(blocked, []); assert.deepEqual(pageErrors, [])
    console.log('PASS compiled old Activity -> actual WebView scripts -> current compatible page: one fake pane-a Summary; no private effects')
  } else if (process.env.HOLOC158_UI_ONLY) {
    // Actual production control construction, no delivered MediaSession/Activity/rotary events.
    const openUiPage = async () => {
      await act('tap'); await act('complete')
      for (let i = 0; i < 3; i++) { await act('uiNext'); await act('complete') }
      await act('uiChoose')
    }
    await act('tap'); await act('uiChoose') // initial speech has not finished
    assert.equal((await rpc('snapshot')).state[0], 'PAD')
    await act('complete'); await act('uiNext'); await act('complete'); await act('uiChoose')
    assert.equal(loaded, true)
    await openUiPage()
    await act('uiChoose')
    assert.deepEqual(await summaries(), [], 'UI bypassed completed page readback')
    await act('interrupt'); await act('complete'); await act('uiChoose')
    assert.deepEqual(await summaries(), [], 'interrupted readback admitted UI Choose')
    await act('uiCancel'); await openUiPage(); await act('complete')
    const queued = await rpc('uiChoose')
    assert.ok(queued.records.some(s => s.includes("action:'navigation_confirm'")))
    await act('uiCancel'); await apply(queued.records); await flush()
    assert.deepEqual(await summaries(), [], 'cancelled UI page confirmation survived')
    await openUiPage(); await act('complete')
    await act('mode', 'unknown')
    const restricted = await act('uiChoose')
    assert.ok(!restricted.records.some(s => s.includes("action:'navigation_confirm'")))
    await act('mode', 'driving'); await act('uiCancel')
    await openUiPage(); await act('complete')
    const chosen = await act('uiChoose')
    const script = chosen.records.find(s => s.includes("action:'navigation_confirm'")).slice(3)
    await page.waitForFunction(() => window.__effects.requests.some(r => r.path === '/api/wingman/summary'))
    await page.evaluate(script => (0, eval)(script), script); await flush()
    await act('uiChoose') // hidden/stale native button cannot become generic Record/Send
    assert.deepEqual(await summaries(), [{ method: 'POST', path: '/api/wingman/summary', body: { key: 'pane-a' } }])
    legacyLoad = true
    await act('legacyPage')
    await legacyRegressions(openUiPage, 'uiChoose', 'uiCancel', 'uiNext')
    assert.deepEqual(await page.evaluate(() => window.__effects.forbidden), [])
    assert.deepEqual(blocked, []); assert.deepEqual(pageErrors, [])
    console.log('PASS production App menu controls -> Activity -> current/legacy page: no hardware events, exact speech, interruption, restricted host, cancel/reopen, one-use confirmation; zero capture/send/Crank/audio. Source only.')
  } else {
  // Known restricted driving layout permits bounded app controls in this fake host.
  await act('tap'); await act('previous') // early confirm is a no-op
  await act('complete'); await act('next')
  await act('play') // original mapped confirm must also wait
  assert.equal((await rpc('snapshot')).state[0], 'PAD')
  await act('complete'); await act('previous') // actual showView emits Wingman's URL; load() hosts that exact surface
  assert.equal(loaded, true)
  await act('next') // normal selection after leaving native navigation, not an offer selection
  await page.waitForFunction(() => document.body.textContent.includes('Beta'))
  await act('complete')

  await openPageActions()
  await act('play')
  assert.deepEqual(await summaries(), [], 'unheard page selection confirmed through original mapping')
  await act('speech', 'Unrelated interface status')
  await act('complete'); await act('play')
  assert.deepEqual(await summaries(), [], 'unrelated UI completion authorized page action')
  // Reselect within the actual page menu to obtain a new strict cue (Crank, then Summary). Never apply Crank.
  await act('next'); await act('complete'); await act('next'); await act('complete')
  const queued = await rpc('previous') // genuine native confirm emitted, intentionally not yet delivered to renderer
  assert.ok(queued.records.some(s => s.includes("action:'navigation_confirm'")))
  await act('stop') // deliver actual Cancel first
  await apply(queued.records); await flush()
  assert.deepEqual(await summaries(), [], 'stale menu-confirm survived Cancel')

  await openPageActions(); await act('complete')
  const final = await act('previous')
  await page.waitForFunction(() => window.__effects.requests.some(r => r.path === '/api/wingman/summary'))
  const actualConfirm = final.records.find(s => s.includes("action:'navigation_confirm'")).slice(3)
  await page.evaluate(script => (0, eval)(script), actualConfirm) // replay exact native output, not a substitute command
  await flush()
  assert.deepEqual(await summaries(), [{ method: 'POST', path: '/api/wingman/summary', body: { key: 'pane-b' } }])
  assert.deepEqual(await page.evaluate(() => window.__effects.forbidden), [])
  assert.deepEqual(pageErrors, [])
  assert.deepEqual(blocked, [])
  assert.ok(emitted.some(s => s.includes("action:'navigation_confirm'")))
  // Same actual Activity on an explicitly old URL: native menu routing remains compatible.
  legacyLoad = true
  await act('legacyPage')
  await page.evaluate(() => window.__effects.requests.splice(0))
  await legacyRegressions(openPageActions, 'previous', 'stop', 'next')
  assert.deepEqual(await page.evaluate(() => window.__effects.forbidden), [])
  assert.deepEqual(blocked, []); assert.deepEqual(pageErrors, [])
  console.log('PASS actual new Activity + explicit legacy page: native menu routes legacy confirm to exactly one fake Summary')
  if (process.env.PAD_TEST_LEGACY_DIST) {
    // A rollback to a pre-v1 document at the v1 URL must never silently downgrade confirmation.
    strictRollback = true
    await act('strictPage') // legacyLoad intentionally keeps serving old document/assets
    await page.evaluate(() => window.__effects.requests.splice(0))
    await openPageActions(); const refused = await act('previous')
    assert.ok(!refused.records.some(s => s.includes("action:'toggle_record'")))
    assert.deepEqual(await summaries(), [])
    assert.deepEqual(await page.evaluate(() => window.__effects.forbidden), [])
    console.log('PASS rollback negative: old document at strict v1 URL cannot turn menu confirm into Record/Send')
  }
  console.log('PASS joined actual Activity/WheelSession/showView scripts -> built Wingman handler -> exactly one fake Summary for pane-b; strict fake speech, original mapped confirm, unrelated speech, queued Cancel/replay; zero capture/memo/Crank/audio. NOT Honda/installed/audio acceptance.')
  }
  }
  await context.close()
} finally {
  native.stdin.end()
  native.kill()
  await browser.close()
}
