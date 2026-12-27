// Actual built page; all transport, speech and native effects are fakes. Never accesses private panes.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, chromiumSandbox: true })
const a = { key: 'pane-a', pmName: 'Alpha', tabName: 'One' }
const b = { key: 'pane-b', pmName: 'Beta', tabName: 'Two', pmId: 'owner', project: 'one' }
try {
  const page = await browser.newPage()
  const denied = [], errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.route('**/*', async route => {
    const u = new URL(route.request().url())
    if (u.origin === 'http://fixture.invalid' && u.pathname === '/upload/operator') return route.fulfill({ json: {} })
    const p = u.pathname === '/' ? '/index.html' : u.pathname
    if (u.origin !== 'http://fixture.invalid' || (p !== '/index.html' && !/^\/assets\/[-\w.]+$/.test(p))) {
      denied.push(u.href); return route.abort()
    }
    return route.fulfill({ body: await readFile(resolve(process.env.PAD_TEST_DIST, '.' + p)), contentType: p.endsWith('.js') ? 'text/javascript' : 'text/html' })
  })
  await page.addInitScript(({ a, b }) => {
    window.EventSource = undefined
    window.__calls = []; window.__cues = []; window.__captures = []; window.__plays = []; window.__spoken = []
    window.__panes = [a, b]; window.__hnDigestNonce = 'fixture-page'
    const interval = window.setInterval.bind(window)
    window.setInterval = (fn, ms, ...args) => ms === 5000 ? (window.__poll = fn, 12345) : interval(fn, ms, ...args)
    window.HoloceneNative = {
      hostState: () => JSON.stringify({ driving: true, noText: false }),
      padEvent: () => {}, speakUi: text => window.__spoken.push(text), cancelNavigation: () => {},
      navigationCue: (nonce, token, text) => window.__cues.push({ nonce, token, text }),
      beginCapture: (...args) => window.__captures.push(args),
      playReply: (...args) => window.__plays.push(args), stopReply: () => {},
      focusRequest: (id, method, path, raw) => {
        window.__calls.push({ id, method, path, body: raw ? JSON.parse(raw) : null })
        if (path.endsWith('/panes')) queueMicrotask(() => window.__hnFocusReply(id, { status: 200, body: { panes: window.__panes } }))
      },
    }
  }, { a, b })
  async function start() {
    await page.goto('http://fixture.invalid/?nav=1&surface=wingman')
    await page.waitForFunction(() => window.__poll && window.__hnControl && window.__calls.some(c => c.path.endsWith('/panes')))
    await page.evaluate(() => { window.__hnControl({ action: 'select_next' }); window.__hnControl({ action: 'menu' }) })
    await page.waitForFunction(() => window.__cues.length > 0)
    await confirm(await page.evaluate(() => window.__cues.at(-1)))
    await page.waitForFunction(() => window.__calls.filter(c => c.path.endsWith('/summary')).length === 1)
    // Summary request remains unresolved while the next navigation readback is pending.
    await page.evaluate(() => window.__hnControl({ action: 'menu' }))
    await page.waitForFunction(() => window.__cues.length > 1)
    return page.evaluate(() => ({ cue: window.__cues.at(-1), id: window.__calls.find(c => c.path.endsWith('/summary')).id }))
  }
  async function confirm(c) {
    await page.evaluate(cue => { window.__hnNavigationState(cue.token, 'heard'); window.__hnControl({ action: 'navigation_confirm', ...cue }) }, c)
  }
  async function poll(panes) {
    const count = await page.evaluate(() => window.__calls.filter(c => c.path.endsWith('/panes')).length)
    await page.evaluate(panes => { window.__panes = panes; window.__poll() }, panes)
    await page.waitForFunction(n => window.__calls.filter(c => c.path.endsWith('/panes')).length > n, count)
    await page.waitForTimeout(50)
  }
  async function reply(id, text) {
    await page.evaluate(({ id, text }) => window.__hnFocusReply(id, { status: 200, body: { ok: true, text } }), { id, text })
    await page.waitForTimeout(50)
  }
  for (const scenario of ['removed', 'return', 'cancel']) {
    const { cue, id } = await start()
    if (scenario === 'cancel') await page.evaluate(() => { window.__hnControl({ action: 'cancel' }); window.__hnControl({ action: 'cancel' }) })
    else { await poll([a]); if (scenario === 'return') await poll([a, b]) }
    await reply(id, 'STALE SUMMARY MUST NOT APPEAR')
    await confirm(cue)
    assert.equal((await page.evaluate(() => window.__spoken)).some(s => s.includes('Summary text is ready.')), false, `${scenario}: stale Summary callback`)
    assert.equal(await page.evaluate(() => window.__calls.filter(c => c.path.endsWith('/summary')).length), 1, scenario)
    assert.deepEqual(await page.evaluate(() => ({ captures: window.__captures, plays: window.__plays })), { captures: [], plays: [] }, scenario)
  }
  // Summary owner still considers a matching key present; navigation must independently
  // reject duplicate/replaced identities, even if the pending Summary finishes.
  for (const panes of [[a, b, b], [a, { ...b, pmId: 'replacement' }]]) {
    const { cue, id } = await start()
    await poll(panes)
    await reply(id, 'VALID BY SUMMARY KEY')
    await confirm(cue)
    assert.equal(await page.evaluate(() => window.__calls.filter(c => c.path.endsWith('/summary')).length), 1)
    assert.ok((await page.evaluate(() => window.__spoken)).some(s => s.includes('Summary text is ready.')))
    assert.deepEqual(await page.evaluate(() => ({ captures: window.__captures, plays: window.__plays })), { captures: [], plays: [] })
  }
  // Stable poll keeps both pending operations; response presents text and does not synthesize audio.
  const { cue, id } = await start()
  await poll([a, { ...b, busy: true }])
  await reply(id, 'STABLE SUMMARY')
  assert.ok((await page.evaluate(() => window.__spoken)).some(s => s.includes('Summary text is ready. Vox audio is unavailable.')))
  await confirm(cue)
  await page.waitForFunction(() => window.__calls.filter(c => c.path.endsWith('/summary')).length === 2)
  assert.deepEqual(await page.evaluate(() => window.__calls.filter(c => c.path.endsWith('/summary')).map(c => c.body)), [{ key: 'pane-b' }, { key: 'pane-b' }])
  assert.deepEqual(await page.evaluate(() => ({ captures: window.__captures, plays: window.__plays })), { captures: [], plays: [] })
  assert.deepEqual(denied, []); assert.deepEqual(errors, [])
  console.log('PASS combined pending Summary/navigation: removal, return, cancel, stale callbacks and stable success; fake effects only')
} finally { await browser.close() }
