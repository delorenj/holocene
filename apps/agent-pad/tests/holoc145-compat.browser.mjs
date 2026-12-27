// Old supported host protocol against the built root. Every transport/audio effect is fake.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, chromiumSandbox: true })
try {
  const page = await browser.newPage(), denied = [], errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.route('**/*', async route => {
    const u = new URL(route.request().url())
    if (u.origin === 'http://fixture.invalid' && u.pathname === '/upload/operator') return route.fulfill({ json: {} })
    const p = u.pathname === '/' ? '/index.html' : u.pathname
    if (u.origin !== 'http://fixture.invalid' || (p !== '/index.html' && !/^\/assets\/[-\w.]+$/.test(p))) { denied.push(u.href); return route.abort() }
    return route.fulfill({ body: await readFile(resolve(process.env.PAD_TEST_DIST, '.' + p)), contentType: p.endsWith('.js') ? 'text/javascript' : 'text/html' })
  })
  await page.addInitScript(() => {
    window.EventSource = undefined
    window.__calls = []; window.__spoken = []; window.__captures = []; window.__hnDigestNonce = 'legacy'
    window.HoloceneNative = {
      hostState: () => JSON.stringify({ driving: true, noText: true }), padEvent: () => {}, speakUi: s => window.__spoken.push(s),
      beginCapture: (...args) => window.__captures.push(args), stopReply: () => {},
      focusRequest: (id, method, path, raw) => {
        window.__calls.push({ method, path, body: raw ? JSON.parse(raw) : null })
        const body = path.endsWith('/panes') ? { panes: [{ key: 'pane-a', pmName: 'Alpha', tabName: 'One' }, { key: 'pane-b', pmName: 'Beta', tabName: 'Two' }] } : { ok: true, text: '' }
        queueMicrotask(() => window.__hnFocusReply(id, { status: 200, body }))
      },
    }
  })
  await page.goto('http://fixture.invalid/?surface=wingman')
  await page.waitForFunction(() => window.__hnControl && window.__calls.some(c => c.path.endsWith('/panes')))
  await page.evaluate(() => { window.__hnControl({ action: 'select_next' }); window.__hnControl({ action: 'menu' }) })
  await page.waitForFunction(() => window.__spoken.some(s => s.includes('Summary for Beta')))
  await page.evaluate(() => window.__hnControl({ action: 'toggle_record' }))
  await page.waitForFunction(() => window.__calls.some(c => c.path.endsWith('/summary')))
  assert.deepEqual(await page.evaluate(() => window.__calls.filter(c => c.path.endsWith('/summary')).map(c => c.body)), [{ key: 'pane-b' }])
  assert.deepEqual(await page.evaluate(() => window.__captures), [])
  assert.deepEqual(denied, []); assert.deepEqual(errors, [])
  console.log('PASS legacy host bridge protocol + compatible root: menu selects pane-b and sends exactly one fake Summary, no capture')
} finally { await browser.close() }
