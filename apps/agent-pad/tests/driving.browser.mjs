// HOLOC-94 candidate only: isolated Chromium, built assets, every network/native operation a fixture.
// This is NOT Honda, moving-OS, permission-dialog, audible-speaker or Play-trust proof.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright-core')
const dist = process.env.PAD_TEST_DIST || fileURLToPath(new URL('../dist/', import.meta.url))
const server = createServer(async (req, res) => {
  try {
    const path = resolve(dist, '.' + new URL(req.url, 'http://fixture').pathname.replace(/^\/$/, '/index.html'))
    if (!path.startsWith(resolve(dist) + '/')) return res.writeHead(403).end()
    res.writeHead(200, { 'content-type': extname(path) === '.js' ? 'text/javascript' : 'text/html' }).end(await readFile(path))
  } catch { res.writeHead(404).end() }
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const errors = [], external = []
const tick = page => page.waitForTimeout(25)
async function rig(surface, mode = 'driving') {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  page.on('pageerror', e => errors.push(e.message))
  const uploads = []
  await page.route('**/*', async route => {
    const u = new URL(route.request().url())
    if (u.pathname === '/roster/roster.json') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ generated_at: new Date().toISOString(), agents: ['alpha', 'beta', 'gamma'].map(id => ({ id, name: id.toUpperCase(), color: '#4f8cff' })) }) })
    if (u.pathname === '/api/pad/activity') return route.fulfill({ status: 503, body: '{}' })
    if (u.pathname.startsWith('/upload')) {
      if (route.request().method() === 'PUT') { uploads.push({ key: u.pathname, capture: route.request().headers()['x-holocene-capture'] }); return route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: 'silent_audio' }) }) }
      return route.fulfill({ status: 503, body: '{}' })
    }
    if (u.origin !== base) { external.push(u.origin); return route.fulfill({ contentType: 'application/xml', body: '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>' }) }
    return route.continue()
  })
  await page.addInitScript(({ mode, surface }) => {
    window.__spoken = []; window.__calls = []; window.__events = []; window.__prefs = {}; window.__hnDigestNonce = 'fixture'
    window.__host = mode === 'parked' ? { driving: false, noText: false, noVideo: false, noKeyboard: false, noSetup: false, maxItems: 0, maxLabel: 0 }
      : { driving: true, noText: true, noVideo: true, noKeyboard: true, noSetup: true, maxItems: 1, maxLabel: 8 }
    window.__doc = null; window.__down = false; window.__captureState = 'idle'; window.__captureText = 'spoken focus'
    localStorage.setItem('agentpad.agent', 'alpha')
    window.HoloceneNative = {
      hostState: () => mode === 'unknown' ? '{broken' : JSON.stringify(window.__host),
      speakUi: text => window.__spoken.push(text),
      getPref: key => window.__prefs[key] ?? '', setPref: (key, value) => { window.__prefs[key] = value; return true },
      captureFocus: () => { window.__captureState = 'listening'; window.__hnFocusCaptureState('Listening…') },
      stopFocus: () => { window.__captureState = 'idle'; window.__hnWingmanCapture(window.__captureText) },
      cancelFocus: () => { window.__captureState = 'idle'; window.__hnFocusCaptureState('Capture cancelled; nothing delivered.') },
      startFor: name => { window.__calls.push({ op: 'record', name }); if (!window.__deferStart) window.__hnStarted(true, '') },
      cancelStart: () => window.__calls.push({ op: 'cancel-start' }),
      stop: () => window.__hnStopped(btoa('fixture-audio'), 'audio/ogg', { peak_dbfs: -80, rms_dbfs: -90, samples: 50 }),
      padEvent: event => window.__events.push(JSON.parse(event)),
      playReply: (id, bytes, ext) => { window.__calls.push({ op: 'play', id }); window.__hnPlayback?.(id, 'started', ''); window.__hnPlayback?.(id, 'ended', '1') },
      stopReply: () => {},
      selectDigest: () => {}, interruptSummary: () => {}, clearDigest: () => {},
      playSummary: (...args) => window.__calls.push({ op: 'summary', args }),
      focusRequest: (id, method, path, raw, etag, nonce) => {
        const body = raw ? JSON.parse(raw) : null
        window.__calls.push({ method, path, body, etag, nonce })
        let status = 200, answer = {}, tag = null
        if (window.__down) status = 503
        else if (path.endsWith('/projects')) answer = { projects: [{ project_id: 'a', name: 'Alpha project' }, { project_id: 'b', name: 'Beta project' }] }
        else if (method === 'GET' && path.endsWith('/sessions')) answer = { sessions: [] }
        else {
          if (method !== 'GET') {
            const stamp = new Date(Date.now() - 1000).toISOString()
            const old = window.__doc?.session
            if (method !== 'POST' && etag !== `"${old?.revision}"`) status = 412
            else window.__doc = { session: {
              session_id: old?.session_id ?? body.session_id, revision: (old?.revision ?? 0) + 1,
              original_text: old?.original_text ?? body.text, guidance: method === 'PATCH' ? old.guidance + '\n' + body.text : body?.text ?? old.guidance,
              projects: body?.projects?.map(p => ({ ...p, status: p.project_id ? 'resolved' : 'unresolved' })) ?? old?.projects ?? [],
              intent: 'monitoring_only', action_authorized: false, history: [], ended_at: method === 'DELETE' ? stamp : null,
            }, monitoring: { status: method === 'DELETE' ? 'ended' : 'off_duty', on_duty: false, as_of: stamp, max_age_seconds: 120, projects: [] } }
          }
          if (window.__doc) { answer = window.__doc; tag = `"${answer.session.revision}"` }
          else { status = 404; answer = { error: 'session not found' } }
        }
        queueMicrotask(() => window.__hnFocusReply(id, { status, body: answer, etag: tag }))
      },
    }
  }, { mode, surface })
  await page.goto(base + (surface === 'wingman' ? '/?surface=wingman' : '/'))
  await page.waitForFunction(() => typeof window.__hnControl === 'function')
  await tick(page)
  return { page, context, uploads }
}
const command = async (page, action) => { await page.evaluate(action => window.__hnControl({ action, via: 'wheel-fixture' }), action); await tick(page) }
async function choose(page, label) {
  await command(page, 'menu')
  for (let i = 0; i < 65; i++) {
    if (await page.evaluate(label => window.__spoken.at(-1) === label || window.__spoken.at(-1)?.startsWith(label + '. Previous'), label)) {
      await command(page, 'toggle_record'); return
    }
    await command(page, 'select_next')
  }
  throw new Error(`No driving counterpart: ${label}. Last: ${await page.evaluate(() => window.__spoken.at(-1))}`)
}
try {
  for (const mode of ['driving', 'unknown']) {
    const { page, context } = await rig('wingman', mode)
    await page.waitForFunction(() => window.__calls.some(c => c.path?.endsWith('/projects')))
    assert.equal(await page.locator('textarea,input,blockquote').count(), 0)
    assert.equal(await page.locator('button').count(), 1)
    if (mode === 'driving') assert.ok((await page.locator('button').innerText()).length <= 8)
    assert.ok((await page.evaluate(() => window.__calls)).every(c => c.method === 'GET'))
    await choose(page, 'Record focus draft')
    assert.equal(await page.evaluate(() => window.__captureState), 'listening')
    // Modality changes cannot retarget/drop the spoken draft.
    await page.evaluate(() => window.__hnHost({ driving: false, noText: false, noKeyboard: false, noSetup: false, noVideo: true }))
    await page.evaluate(() => window.__hnHost(window.__host))
    await command(page, 'toggle_record')
    await choose(page, 'Read focus and priorities back')
    assert.match(await page.evaluate(() => window.__spoken.at(-1)), /spoken focus/)
    await choose(page, 'Add project Beta project')
    await choose(page, 'Add project Alpha project')
    await choose(page, 'Record unresolved project mention')
    await page.evaluate(() => { window.__captureText = 'ambiguous project' })
    await command(page, 'toggle_record')
    await choose(page, 'Read unresolved project mention')
    assert.equal(await page.evaluate(() => window.__spoken.at(-1)), 'ambiguous project')
    await choose(page, 'Add recorded unresolved mention')
    await choose(page, 'Remove priority 2: Alpha project')
    await choose(page, 'Add project Alpha project')
    await choose(page, 'Save focus')
    const created = await page.evaluate(() => window.__doc)
    assert.equal(created.session.guidance, 'spoken focus')
    assert.deepEqual(created.session.projects.map(p => p.mention), ['Beta project', 'ambiguous project', 'Alpha project'])
    assert.match(await page.evaluate(() => window.__spoken.at(-1)), /saved|off duty/i)
    await choose(page, 'amend saved focus')
    await choose(page, 'Record focus draft')
    await command(page, 'cancel')
    await page.evaluate(() => window.__hnWingmanCapture('late cancelled text'))
    await choose(page, 'Read focus and priorities back')
    assert.doesNotMatch(await page.evaluate(() => window.__spoken.at(-1)), /late cancelled text/)
    await choose(page, 'Record focus draft')
    await page.evaluate(() => { window.__captureText = 'amendment' })
    await command(page, 'toggle_record')
    await choose(page, 'Confirm amend')
    assert.match(await page.evaluate(() => window.__doc.session.guidance), /amendment/)
    await choose(page, 'Read focus and priorities back')
    assert.match(await page.evaluate(() => window.__spoken.at(-1)), /Original capture: spoken focus/)
    await choose(page, 'replace saved focus')
    await choose(page, 'Cancel edit')
    assert.match(await page.evaluate(() => window.__doc.session.guidance), /amendment/)
    await choose(page, 'replace saved focus')
    await choose(page, 'Record focus draft')
    await page.evaluate(() => { window.__captureText = 'replacement' })
    await command(page, 'toggle_record')
    await choose(page, 'Confirm replace')
    assert.equal(await page.evaluate(() => window.__doc.session.guidance), 'replacement')
    await choose(page, 'Read monitoring observations')
    await choose(page, 'Refresh saved focus and registry')
    await choose(page, 'end saved focus')
    await choose(page, 'Confirm end')
    assert.ok(await page.evaluate(() => window.__doc.session.ended_at))
    await choose(page, 'Start a new focus')
    await choose(page, 'Record focus draft')
    // Cancel chosen through the same menu, not only the dedicated cancel key.
    await command(page, 'select_next'); await command(page, 'select_next')
    await command(page, 'cancel')
    await page.evaluate(() => { window.__down = true })
    await choose(page, 'Refresh saved focus and registry')
    await context.close()
    console.log(`PASS Wingman ${mode}: restricted editor/readback, explicit priority order/mentions, capture stop/cancel, stale capture, create/amend/replace/end/new, monitoring and refresh`)
  }
  const { page, context, uploads } = await rig('pad', 'parked')
  await page.waitForSelector('[data-agent=alpha]')
  await page.locator('[data-agent=alpha]').click()
  await page.evaluate(() => { window.__deferStart = true })
  await command(page, 'toggle_record')
  await page.evaluate(() => window.__hnHost({ driving: true, noText: true, noVideo: true, noKeyboard: true, noSetup: true, maxItems: 1, maxLabel: 8 }))
  await command(page, 'select_next')
  assert.equal(await page.locator('.focus-head strong').innerText(), 'ALPHA')
  await command(page, 'cancel')
  assert.ok((await page.evaluate(() => window.__calls)).some(c => c.op === 'cancel-start'))
  await page.evaluate(() => { window.__deferStart = false })
  await command(page, 'toggle_record')
  await command(page, 'cancel')
  assert.equal(uploads.length, 0, 'cancelled capture uploads nothing')
  await page.evaluate(() => window.__hnHost({ driving: false, noText: false, noVideo: false, noKeyboard: false, noSetup: false }))
  await command(page, 'toggle_record'); await command(page, 'toggle_record')
  await page.getByText('No sound reached the microphone — nothing to send').waitFor()
  assert.equal(uploads.length, 0, 'parked silent note retained')
  await page.evaluate(() => window.__hnHost({ driving: true, noText: true, noVideo: true, noKeyboard: true, noSetup: true, maxItems: 1, maxLabel: 8 }))
  await choose(page, 'Send held silent note to ALPHA anyway')
  assert.equal(uploads.length, 1)
  assert.ok(uploads[0].key.includes('/alpha/'), 'held note target retained across mode switch')
  assert.equal(JSON.parse(uploads[0].capture).sent_anyway, true)
  await choose(page, 'Read selected agent and delivery state')
  await choose(page, 'Enable reply sound')
  await choose(page, 'Set future reply scope to all')
  assert.equal(await page.evaluate(() => localStorage.getItem('agentpad.replies')), 'all')
  await choose(page, 'Set future reply scope to mine')
  assert.equal(await page.evaluate(() => localStorage.getItem('agentpad.replies')), 'mine')
  await choose(page, 'Replay selected session summary')
  await choose(page, 'All agents')
  await page.waitForSelector('.tile')
  assert.equal(await page.locator('.tile').count(), 1)
  await command(page, 'select_next')
  assert.equal(await page.locator('.focus-head strong').innerText(), 'BETA')
  assert.ok((await page.evaluate(() => window.__events)).some(e => e.t === 'selected' && e.id === 'beta'))
  await context.close()
  console.log('PASS Pad: arming cancellation, capture target/mode lock, cancelled capture no upload, held-silent send with original target, all agents via capped roster, summary/sound/state actions')
  assert.deepEqual(errors, [])
} finally { await browser.close(); await new Promise(done => server.close(done)) }
