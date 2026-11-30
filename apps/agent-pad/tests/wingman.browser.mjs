// Built-asset HOLOC-36 repair regression. Isolated browser profile; only loopback + labelled fixtures.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright-core')
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const server = createServer(async (req, res) => {
  try {
    const path = resolve(dist, '.' + new URL(req.url, 'http://fixture').pathname.replace(/^\/$/, '/index.html'))
    if (!path.startsWith(dist)) return res.writeHead(403).end()
    res.writeHead(200, { 'content-type': extname(path) === '.js' ? 'text/javascript' : 'text/html' }).end(await readFile(path))
  } catch { res.writeHead(404).end() }
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const page = await browser.newPage({ viewport: { width: 1024, height: 600 } })
const errors = [], forbidden = []
page.on('pageerror', e => errors.push(e.message))
await page.route('**/*', route => {
  const u = new URL(route.request().url())
  if (u.origin !== base || u.pathname.startsWith('/api/')) { forbidden.push(u.pathname); return route.fulfill({ status: 401, body: '{}' }) }
  return route.continue()
})
await page.addInitScript(() => {
  const id = '11111111-1111-4111-8111-111111111111'
  window.__calls = []; window.__hnDigestNonce = 'fixture-nonce'; window.__down = false
  window.__prefs = { 'wingman.session_id': id }
  window.__revision = 3
  const interval = window.setInterval
  window.setInterval = (fn, ms, ...rest) => { if (ms === 15000) { window.__refreshFocus = fn; return 99999 } return interval(fn, ms, ...rest) }
  window.HoloceneNative = {
    getPref: key => window.__prefs[key] ?? '', setPref: (key, value) => { window.__prefs[key] = value; return true },
    captureFocus: () => { window.__hnFocusCaptureState('Listening…'); window.__hnWingmanCapture('operator spoken correction') },
    focusRequest: (call, method, path, body, etag, nonce) => {
      window.__calls.push({ method, path, body: body ? JSON.parse(body) : null, etag, nonce })
      let status = 200, answer = {}, outTag = null
      const projects = [{ mention: 'B', project_id: 'b', status: 'resolved' }, { mention: 'unclear', project_id: null, status: 'ambiguous' }, { mention: 'A', project_id: 'a', status: 'resolved' }]
      if (window.__down) status = 503
      else if (path.endsWith('/projects')) answer = { projects: [{ project_id: 'a', name: 'A' }, { project_id: 'b', name: 'B' }, { project_id: 'c', name: 'C' }] }
      else if (method === 'PUT' || method === 'PATCH' || method === 'DELETE') status = 412
      else if (path.endsWith('/sessions/' + id)) {
        outTag = '"' + window.__revision + '"'
        answer = { session: { session_id: id, revision: window.__revision, original_text: 'original', guidance: 'saved focus', projects, history: [], intent: 'monitoring_only', action_authorized: false, ended_at: null },
          monitoring: { status: 'fresh', on_duty: true, as_of: 'fixture-as-of', projects: [{ mention: 'B', project_id: 'b', resolution: 'resolved', status: 'fresh', observations: [
            { state: 'working', reason: 'changing', evidence: 'progress', freshness: 'fresh', observed_at: 'observed-fixture', last_progress_at: 'progress-fixture', unchanged_since: 'unchanged-fixture' },
            { state: 'decision', reason: 'needs-choice', evidence: 'attention', freshness: 'fresh' },
          ] }] } }
      }
      queueMicrotask(() => window.__hnFocusReply(call, { status, body: answer, etag: outTag }))
    },
  }
})
try {
  await page.goto(base + '/?surface=wingman')
  await page.getByText('Your focus (verbatim):').waitFor()
  assert.match(await page.locator('body').innerText(), /wants your attention/)
  assert.match(await page.locator('body').innerText(), /needs-choice/)
  assert.match(await page.locator('body').innerText(), /progress-fixture.*unchanged-fixture/)
  assert.ok((await page.evaluate(() => window.__calls)).every(c => c.method === 'GET'), 'opening sends nothing')
  await page.getByRole('button', { name: 'replace', exact: true }).click()
  await page.getByRole('button', { name: 'C', exact: true }).waitFor()
  assert.equal((await page.evaluate(() => window.__calls)).filter(c => c.path.endsWith('/projects')).length, 1)
  await page.getByRole('button', { name: 'C', exact: true }).click()
  await page.getByRole('button', { name: 'Record', exact: true }).click()
  assert.equal(await page.getByLabel('Focus text').inputValue(), 'operator spoken correction')
  await page.evaluate(() => { window.__revision = 4; window.__refreshFocus() })
  await page.getByText('revision 4 ·', { exact: false }).waitFor()
  assert.match(await page.locator('body').innerText(), /Editing revision 3/)
  await page.getByRole('button', { name: 'Confirm replace' }).click()
  await page.getByText('Session changed.', { exact: false }).waitFor()
  const writes = (await page.evaluate(() => window.__calls)).filter(c => c.method !== 'GET')
  assert.equal(writes.length, 1, '412 must not blindly retry')
  assert.equal(writes[0].etag, '"3"', 'editor-open revision survives background refresh')
  assert.deepEqual(writes[0].body.projects, [{ mention: 'B', project_id: 'b' }, { mention: 'unclear' }, { mention: 'A', project_id: 'a' }, { mention: 'C', project_id: 'c' }])
  await page.getByRole('button', { name: 'amend', exact: true }).click()
  assert.match(await page.locator('body').innerText(), /Editing revision 4/)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  assert.equal((await page.evaluate(() => window.__calls)).filter(c => c.method !== 'GET').length, 1)
  // Simulate cold-start reconnect outage: no create controls or anonymous fetch fallback.
  await page.reload(); await page.getByText('Your focus (verbatim):').waitFor()
  await page.evaluate(() => { window.__down = true })
  // SPA remount through navigation preserving the fixture's down flag is unnecessary: deliver boot
  // outage by changing the native handler, then reload with a URL-specific init flag.
  await page.addInitScript(() => { window.__down = true })
  await page.reload()
  await page.getByRole('button', { name: 'Retry reconnect' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Save focus' }).count(), 0)
  assert.ok((await page.evaluate(() => window.__calls)).every(c => c.method === 'GET'))
  assert.deepEqual(forbidden, []); assert.deepEqual(errors, [])
  console.log('PASS built Wingman: native-only envelope; opening silent; registry on editor; priority/ambiguous retention; spoken correction; frozen revision + 412 reconfirm; attention/stall fields; cold reconnect outage')
} finally { await browser.close(); await new Promise(done => server.close(done)) }
