// Built assets, throwaway Chromium profile, loopback fixtures; never attach to the operator's browser.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright-core')
const dist = process.env.PAD_TEST_DIST || fileURLToPath(new URL('../dist/', import.meta.url))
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
const errors = [], forbidden = []
async function fixture(scenario = 'active', prefs) {
  const context = await browser.newContext({ viewport: { width: 1024, height: 600 } })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const u = new URL(route.request().url())
    if (u.pathname === '/upload/operator') return route.fulfill({ contentType: 'application/json', body: '{"on_call":false,"gate":true}' })
    if (u.pathname === '/upload/events') return route.fulfill({ status: 503, body: '{}' })
    if (u.origin !== base || u.pathname.startsWith('/api/')) { forbidden.push(u.pathname); return route.fulfill({ status: 401, body: '{}' }) }
    return route.continue()
  })
  // The seed is native SharedPreferences in this fixture, not WebView localStorage.
  await page.addInitScript(({ scenario, prefs }) => {
    const id = '11111111-1111-4111-8111-111111111111'
    window.__calls = []; window.__focusEvents = []; window.__hnDigestNonce = 'fixture-nonce'
    window.__prefs = prefs ?? (scenario === 'active' ? { 'wingman.session_id': id } : {})
    window.__revision = 3; window.__down = false; window.__mode = scenario; window.__created = scenario === 'pending-exists' ? JSON.parse(prefs['wingman.pending_create_draft']) : null; window.__hold = false
    const interval = window.setInterval
    window.setInterval = (fn, ms, ...rest) => {
      if (ms === 15000) { window.__refreshFocus = fn; return 99999 }
      if (ms === 1000) { window.__expireFocus = fn; return 99998 }
      return interval(fn, ms, ...rest)
    }
    const stamp = new Date(Date.now() - 1000).toISOString()
    const projects = [{ mention: 'B', project_id: 'b', status: 'resolved' }, { mention: 'unclear', project_id: null, status: 'ambiguous' }, { mention: 'A', project_id: 'a', status: 'resolved' }]
    const documentFor = (sessionId, body) => ({ session: {
      session_id: sessionId, revision: window.__revision, original_text: body?.text ?? 'original', guidance: body?.text ?? 'saved focus',
      projects: body?.projects?.map(p => ({ ...p, status: p.project_id ? 'resolved' : 'unresolved' })) ?? projects,
      history: [], intent: 'monitoring_only', action_authorized: false, ended_at: null,
    }, monitoring: { status: 'fresh', on_duty: true, as_of: stamp, max_age_seconds: 120,
      projects: [{ mention: 'B', project_id: 'b', resolution: 'resolved', status: 'fresh', observations: [
        { state: 'working', reason: 'changing', evidence: 'progress', freshness: 'fresh', observed_at: stamp, last_progress_at: 'progress-fixture', unchanged_since: 'unchanged-fixture' },
        { state: 'decision', reason: 'needs-choice', evidence: 'attention', freshness: 'fresh', observed_at: stamp },
      ] }],
    } })
    window.HoloceneNative = {
      padEvent: raw => window.__focusEvents.push(JSON.parse(raw)),
      hostState: () => JSON.stringify({ driving: false, noText: false, noVideo: false, noKeyboard: false, noSetup: false }),
      getPref: key => window.__prefs[key] ?? '', setPref: (key, value) => { window.__prefs[key] = value; return true },
      captureFocus: () => { window.__hnFocusCaptureState('Listening…'); window.__hnWingmanCapture('operator spoken correction') },
      focusRequest: (call, method, path, raw, etag, nonce) => {
        const body = raw ? JSON.parse(raw) : null
        window.__calls.push({ method, path, body, etag, nonce })
        let status = 200, answer = {}, outTag = null
        if (window.__hold) return
        if (window.__down) status = 503
        else if (path.endsWith('/projects')) answer = { projects: [{ project_id: 'a', name: 'A' }, { project_id: 'b', name: 'B' }, { project_id: 'c', name: 'C' }] }
        else if (method === 'PUT' || method === 'PATCH' || method === 'DELETE') status = 412
        else if (method === 'POST') {
          if (window.__mode === 'accept') { window.__created = body; status = 201; answer = documentFor(body.session_id, body); outTag = '"3"' }
          else { status = 503; if (window.__mode === 'lost-response') window.__created = body }
        } else if (path.endsWith('/sessions')) answer = { sessions: [] }
        else if (window.__mode === 'active') { answer = documentFor(id); outTag = '"' + window.__revision + '"' }
        else if (window.__mode === 'uncertain') status = 503
        else if (window.__mode === 'unauthorized') status = 401
        else if (window.__mode === 'router404') { status = 404; answer = { error: 'not_found' } }
        else if (window.__created) { answer = documentFor(window.__created.session_id, window.__created); outTag = '"3"' }
        else { status = 404; answer = { error: 'session not found' } }
        queueMicrotask(() => window.__hnFocusReply(call, { status, body: answer, etag: outTag }))
      },
    }
  }, { scenario, prefs })
  await page.goto(base + '/?surface=wingman')
  return { page, context }
}
try {
  const { page, context } = await fixture()
  await page.getByText('Your focus (verbatim):').waitFor()
  assert.match(await page.locator('body').innerText(), /Monitoring is current/)
  assert.match(await page.locator('body').innerText(), /wants your attention/)
  assert.match(await page.locator('body').innerText(), /progress-fixture.*unchanged-fixture/)
  assert.ok((await page.evaluate(() => window.__calls)).every(c => c.method === 'GET'))
  await page.getByRole('button', { name: 'replace', exact: true }).click()
  await page.getByRole('button', { name: 'C', exact: true }).waitFor()
  await page.getByRole('button', { name: 'C', exact: true }).click()
  await page.getByLabel('Focus text').focus()
  await page.keyboard.press('End')
  await page.keyboard.type('parked typing')
  assert.equal(await page.getByLabel('Focus text').inputValue(), 'saved focusparked typing')
  assert.ok((await page.evaluate(() => window.__focusEvents)).some(e => e.t === 'text_focus' && e.reason === 'on'))
  await page.getByRole('button', { name: 'Record', exact: true }).click()
  assert.equal(await page.getByLabel('Focus text').inputValue(), 'operator spoken correction')
  await page.evaluate(() => { window.__revision = 4; window.__refreshFocus() })
  await page.getByText('revision 4 ·', { exact: false }).waitFor()
  assert.match(await page.locator('body').innerText(), /Editing revision 3/)
  await page.getByRole('button', { name: 'Confirm replace' }).click()
  await page.getByText('Session changed.', { exact: false }).waitFor()
  const writes = (await page.evaluate(() => window.__calls)).filter(c => c.method !== 'GET')
  assert.equal(writes.length, 1); assert.equal(writes[0].etag, '"3"')
  assert.deepEqual(writes[0].body.projects, [{ mention: 'B', project_id: 'b' }, { mention: 'unclear' }, { mention: 'A', project_id: 'a' }, { mention: 'C', project_id: 'c' }])
  await page.evaluate(() => { window.__down = true; window.__refreshFocus() })
  await page.getByText('Monitoring is unavailable', { exact: true }).waitFor()
  const outage = await page.locator('body').innerText()
  assert.match(outage, /saved focus/); assert.match(outage, /historical/)
  assert.doesNotMatch(outage, /Monitoring is current|wants your attention|recent progress|· fresh/)
  await page.evaluate(() => { window.__down = false; window.__refreshFocus() })
  await page.getByText('Monitoring is current', { exact: true }).waitFor()
  // The producer snapshot cannot remain current while an in-flight refresh stalls forever.
  await page.evaluate(() => {
    window.__hold = true; window.__refreshFocus()
    const realNow = Date.now; Date.now = () => realNow() + 121000; window.__expireFocus()
  })
  await page.getByText('Observations are stale', { exact: true }).waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(), /Monitoring is current|wants your attention|recent progress|· fresh/)
  await context.close()
  console.log('PASS active: frozen editor/412, priority order, capture; failed refresh historical; producer timestamp/max_age expiry during stalled refresh')

  const initial = await fixture('create-fails')
  await initial.page.getByRole('button', { name: 'Save focus', exact: true }).waitFor()
  await initial.page.getByLabel('Focus text').fill('verbatim  private fixture guidance')
  await initial.page.getByRole('button', { name: 'B', exact: true }).click()
  await initial.page.getByRole('button', { name: 'A', exact: true }).click()
  await initial.page.getByLabel('Unresolved project mention').fill('unclear')
  await initial.page.getByRole('button', { name: 'Add unresolved mention' }).click()
  await initial.page.getByRole('button', { name: 'Save focus', exact: true }).click()
  await initial.page.getByRole('button', { name: 'Retry reconnect' }).waitFor()
  const prefs = await initial.page.evaluate(() => window.__prefs)
  assert.ok(prefs['wingman.pending_create_id']); assert.ok(prefs['wingman.pending_create_draft'])
  assert.ok(!prefs['wingman.session_id'], 'pending identity must not overwrite confirmed identity')
  const firstPost = (await initial.page.evaluate(() => window.__calls)).filter(c => c.method === 'POST')
  assert.equal(firstPost.length, 1)
  await initial.context.close()
  for (const mode of ['uncertain', 'unauthorized', 'router404']) {
    const cold = await fixture(mode, prefs) // fresh context = native prefs retained, LS entirely empty
    await cold.page.getByRole('button', { name: 'Retry reconnect' }).waitFor()
    assert.equal(await cold.page.getByRole('button', { name: 'Reconfirm create with same UUID' }).count(), 0)
    assert.ok((await cold.page.evaluate(() => window.__calls)).every(c => c.method === 'GET'))
    await cold.context.close()
  }
  const recovered = await fixture('pending-exists', prefs)
  await recovered.page.getByText('Your focus (verbatim):').waitFor()
  assert.ok((await recovered.page.evaluate(() => window.__calls)).every(c => c.method === 'GET'), 'accepted create cold read never replays POST')
  assert.equal(await recovered.page.evaluate(() => window.__prefs['wingman.pending_create_id']), '')
  await recovered.context.close()
  const uncertainConfirm = await fixture('create-fails', prefs)
  await uncertainConfirm.page.getByRole('button', { name: 'Reconfirm create with same UUID' }).waitFor()
  await uncertainConfirm.page.evaluate(() => { window.__mode = 'uncertain' })
  await uncertainConfirm.page.getByRole('button', { name: 'Reconfirm create with same UUID' }).click()
  await uncertainConfirm.page.getByRole('button', { name: 'Retry reconnect' }).waitFor()
  assert.ok((await uncertainConfirm.page.evaluate(() => window.__calls)).every(c => c.method === 'GET'), 'outage during reconfirm cannot replay create')
  await uncertainConfirm.context.close()
  const cold = await fixture('create-fails', prefs)
  await cold.page.getByRole('button', { name: 'Reconfirm create with same UUID' }).waitFor()
  assert.equal(await cold.page.getByLabel('Focus text').inputValue(), firstPost[0].body.text)
  assert.match(await cold.page.locator('body').innerText(), /unclear/)
  assert.ok((await cold.page.evaluate(() => window.__calls)).every(c => c.method === 'GET'), 'definitive 404 never auto-creates')
  await cold.page.evaluate(() => { window.__mode = 'accept' })
  await cold.page.getByRole('button', { name: 'Reconfirm create with same UUID' }).click()
  await cold.page.getByText('Your focus (verbatim):').waitFor()
  const calls = await cold.page.evaluate(() => window.__calls)
  const secondPost = calls.filter(c => c.method === 'POST')
  assert.equal(secondPost.length, 1); assert.deepEqual(secondPost[0].body, firstPost[0].body)
  assert.equal(calls[calls.indexOf(secondPost[0]) - 1].method, 'GET', 'reconfirm rechecks resource before POST')
  const settled = await cold.page.evaluate(() => window.__prefs)
  assert.equal(settled['wingman.session_id'], prefs['wingman.pending_create_id'])
  assert.equal(settled['wingman.pending_create_id'], ''); assert.equal(settled['wingman.pending_create_draft'], '')
  await cold.context.close()
  const lost = await fixture('lost-response')
  await lost.page.getByRole('button', { name: 'Save focus', exact: true }).waitFor()
  await lost.page.getByLabel('Focus text').fill('accepted but response lost')
  await lost.page.getByRole('button', { name: 'Save focus', exact: true }).click()
  await lost.page.getByText('Your focus (verbatim):').waitFor()
  assert.equal((await lost.page.evaluate(() => window.__calls)).filter(c => c.method === 'POST').length, 1)
  assert.equal(await lost.page.evaluate(() => window.__prefs['wingman.pending_create_id']), '')
  await lost.context.close()
  assert.deepEqual(forbidden, []); assert.deepEqual(errors, [])
  console.log('PASS pending create: separate native prefs, cold 404 explicit same-UUID draft/order reconfirm, 503/401/router404 GET-only, re-read before POST, lost-response readback without replay, pending cleanup')
} finally { await browser.close(); await new Promise(done => server.close(done)) }
