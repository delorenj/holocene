// Compatibility negative control: a host without the strict navigation bridge must not silently confirm.
// This demonstrates a rollout blocker, NOT a compatible old-host path.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, chromiumSandbox: true })
try {
  const page = await browser.newPage()
  await page.route('**/*', async r => {
    const u = new URL(r.request().url()), p = u.pathname === '/' ? '/index.html' : u.pathname
    if (u.origin !== 'http://fixture.invalid' || (p !== '/index.html' && !/^\/assets\/[-\w.]+$/.test(p))) return r.abort()
    return r.fulfill({ body: await readFile(resolve(process.env.PAD_TEST_DIST, '.' + p)), contentType: p.endsWith('.js') ? 'text/javascript' : 'text/html' })
  })
  await page.addInitScript(() => {
    window.__calls = []; window.__spoken = []; window.__captures = []; window.__hnDigestNonce = 'old-host-page'
    window.HoloceneNative = {
      hostState: () => JSON.stringify({ driving: true, noText: true }), padEvent: () => {}, speakUi: t => window.__spoken.push(t),
      beginCapture: (...args) => window.__captures.push(args),
      focusRequest: (id, method, path, raw) => {
        window.__calls.push({ method, path, body: raw ? JSON.parse(raw) : null })
        const body = path.endsWith('/panes') ? { panes: [{ key: 'pane-a', pmName: 'Alpha', tabName: 'One' }] } : { ok: true, text: '' }
        queueMicrotask(() => window.__hnFocusReply(id, { status: 200, body }))
      },
    }
  })
  await page.goto('http://fixture.invalid/?surface=wingman')
  await page.waitForFunction(() => typeof window.__hnControl === 'function' && window.__calls.some(c => c.path.endsWith('/panes')))
  await page.evaluate(() => { window.__hnControl({ action: 'menu' }); window.__hnControl({ action: 'toggle_record' }) })
  const result = await page.evaluate(() => ({ calls: window.__calls, spoken: window.__spoken, captures: window.__captures }))
  assert.equal(result.calls.filter(c => c.path === '/api/wingman/summary').length, 0)
  assert.deepEqual(result.captures, [])
  assert.ok(result.spoken.some(s => s.includes('Update the app') && !s.includes('Reopen Navigation')))
  console.log('PASS old-host fail-closed negative control; menu compatibility remains blocked and rollout must not replace old page')
} finally { await browser.close() }
