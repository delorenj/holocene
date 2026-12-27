// Actual built Wingman page, fake native bridge and manually triggered real poll callbacks.
// No network, capture or speech: verify frozen menu target cannot survive known replacement/removal.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, chromiumSandbox: true })
try {
  const page = await browser.newPage()
  const blocked = [], errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.route('**/*', async route => {
    const u = new URL(route.request().url())
    const p = u.pathname === '/' ? '/index.html' : u.pathname
    if (u.origin === 'http://fixture.invalid' && p === '/upload/operator') return route.fulfill({ json: {} })
    if (u.origin !== 'http://fixture.invalid' || (p !== '/index.html' && !/^\/assets\/[-\w.]+$/.test(p))) {
      blocked.push(u.href); return route.abort()
    }
    return route.fulfill({ body: await readFile(resolve(process.env.PAD_TEST_DIST, '.' + p)),
      contentType: p.endsWith('.js') ? 'text/javascript' : 'text/html' })
  })
  await page.addInitScript(() => {
    window.EventSource = undefined
    window.__calls = []; window.__cues = []; window.__captures = []; window.__events = []
    window.__panes = [{ key: 'pane-a', pmName: 'Alpha', tabName: 'One' }, { key: 'pane-b', pmName: 'Beta', tabName: 'Two', pmId: 'owner', project: 'one' }]
    window.__hnDigestNonce = 'fixture-page'
    const interval = window.setInterval.bind(window)
    window.setInterval = (fn, delay, ...args) => { if (delay === 5000) { window.__poll = fn; return 12345 } return interval(fn, delay, ...args) }
    window.HoloceneNative = {
      hostState: () => JSON.stringify({ driving: true, noText: true }), padEvent: s => window.__events.push(JSON.parse(s)),
      speakUi: () => {}, navigationCue: (nonce, token, text) => window.__cues.push({ nonce, token, text }), cancelNavigation: () => {},
      beginCapture: (...args) => window.__captures.push(args), stopReply: () => {},
      focusRequest: (id, method, path, raw) => {
        window.__calls.push({ method, path, body: raw ? JSON.parse(raw) : null })
        const body = path.endsWith('/panes') ? { panes: window.__panes } : { ok: true, text: '' }
        queueMicrotask(() => window.__hnFocusReply(id, { status: 200, body }))
      },
    }
  })
  async function start() {
    await page.goto('http://fixture.invalid/?nav=1&surface=wingman')
    await page.waitForFunction(() => typeof window.__hnControl === 'function' && typeof window.__poll === 'function' && window.__calls.some(c => c.path === '/api/wingman/panes'))
    await page.evaluate(() => { window.__hnControl({ action: 'select_next' }); window.__hnControl({ action: 'menu' }) })
    await page.waitForFunction(() => window.__cues.length > 0)
  }
  async function poll(list) {
    const count = await page.evaluate(() => window.__calls.filter(c => c.path === '/api/wingman/panes').length)
    await page.evaluate(list => { window.__panes = list; window.__poll() }, list)
    await page.waitForFunction(count => window.__calls.filter(c => c.path === '/api/wingman/panes').length > count, count)
    await page.waitForTimeout(30)
  }
  async function confirm(cue) {
    await page.evaluate(c => { window.__hnNavigationState(c.token, 'heard'); window.__hnControl({ action: 'navigation_confirm', nonce: c.nonce, token: c.token }) }, cue)
    await page.waitForTimeout(40)
  }
  const a = { key: 'pane-a', pmName: 'Alpha', tabName: 'One' }
  const b = { key: 'pane-b', pmName: 'Beta', tabName: 'Two', pmId: 'owner', project: 'one' }
  for (const action of ['summary', 'crank']) for (const scenario of ['removed', 'replaced', 'return']) {
    await start()
    if (action === 'crank') await page.evaluate(() => window.__hnControl({ action: 'select_next' }))
    const cue = await page.evaluate(() => window.__cues.at(-1))
    await poll(scenario === 'replaced' ? [a, { ...b, pmId: 'different-owner' }] : [a])
    if (scenario === 'return') await poll([a, b])
    await confirm(cue)
    const effects = await page.evaluate(() => ({ summary: window.__calls.filter(c => c.path === '/api/wingman/summary'), captures: window.__captures }))
    assert.deepEqual(effects, { summary: [], captures: [] }, `${action}/${scenario}`)
  }
  // A nonidentity metadata change keeps the same target usable.
  await start(); const cue = await page.evaluate(() => window.__cues.at(-1)); await poll([a, { ...b, busy: true }]); await confirm(cue)
  assert.deepEqual(await page.evaluate(() => window.__calls.filter(c => c.path === '/api/wingman/summary').map(c => c.body)), [{ key: 'pane-b' }])
  assert.deepEqual(blocked, []); assert.deepEqual(errors, [])
  console.log('PASS frozen pane poll: Summary and Crank refuse removal, same-key replacement and return-after-removal; stable target remains usable; no private effects')
} finally { await browser.close() }
