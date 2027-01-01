// One joined Activity -> actual showView/loadUrl -> built hosted page -> fake pane-bound Summary request.
// No hand-authored __hnControl dispatch. Every control script below comes verbatim from the actual native host.
// Framework TTS completions are fake; this is NOT an installed app, Honda input, or audible delivery proof.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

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
  page.on('pageerror', e => pageErrors.push(String(e)))
  await page.route('**/*', async route => {
    const u = new URL(route.request().url())
    if (u.origin !== 'http://fixture.invalid') { blocked.push(u.href); return route.abort() }
    if (u.pathname === '/fixture/consume-legacy') {
      // Model Android's synchronous JavascriptInterface by consulting the ACTUAL native bridge.
      // The page's synchronous XHR is fulfilled here; no renderer/native grant is fabricated.
      const answer = await rpc('consumeLegacy', u.searchParams.get('nonce'), u.searchParams.get('token'))
      assert.equal(answer.records.length, 1)
      return route.fulfill({ body: answer.records[0].split('\t')[1], contentType: 'text/plain' })
    }
    if (u.pathname === '/upload/operator') return route.fulfill({ json: {} })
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
    if (u.searchParams.get('surface') !== 'wingman') return
    assert.equal(u.origin, 'https://agent-pad.delo.sh')
    const snapshot = (await rpc('snapshot')).records.find(s => s.startsWith('snapshot\t')).split('\t')
    await page.addInitScript(({ nonce, host }) => {
      window.__hnDigestNonce = nonce
      window.EventSource = undefined
      window.__bridgeOut = []; window.__effects = { requests: [], forbidden: [] }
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
        speakUi: text => out('speech', text),
        beginCapture: forbidden('capture'), start: forbidden('start'), startFor: forbidden('startFor'),
        stopCapture: forbidden('stopCapture'), stop: forbidden('stop'), playReply: forbidden('audio'),
        playSummary: forbidden('summary-audio'), captureFocus: forbidden('captureFocus'),
        focusRequest: (id, method, path, raw) => {
          const body = raw ? JSON.parse(raw) : null
          window.__effects.requests.push({ method, path, body })
          const panes = [{ key: 'pane-a', pmName: 'Alpha', tabName: 'One' },
            { key: 'pane-b', pmName: 'Beta', tabName: 'Two' }]
          const data = path === '/api/wingman/panes' ? { panes }
            : path === '/api/wingman/summary' ? { ok: true, text: '' } : { ok: false }
          if (path.includes('/crank/')) window.__effects.forbidden.push({ kind: 'crank', path })
          queueMicrotask(() => window.__hnFocusReply(id, { status: 200, body: data }))
        },
      }
      // Accidentally introducing a second player or invoking browser synthesis fails without making sound.
      window.speechSynthesis.speak = forbidden('browser-speech')
      window.Audio = function () { window.__effects.forbidden.push({ kind: 'browser-audio' }) }
    }, { nonce: snapshot[1], host: snapshot[2] })
    assert.equal(u.searchParams.get('nav'), legacyLoad && !strictRollback ? null : '1')
    await page.goto('http://fixture.invalid/' + u.search)
    await page.waitForFunction(() => typeof window.__hnControl === 'function' &&
      window.__effects.requests.some(r => r.path === '/api/wingman/panes'))
    loaded = true
  }
  async function apply(records) {
    for (const record of records) {
      const index = record.indexOf('\t'), kind = record.slice(0, index), body = record.slice(index + 1)
      if (kind === 'load' && body !== 'about:blank') await load(body)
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
  await context.close()
} finally {
  native.stdin.end()
  native.kill()
  await browser.close()
}
