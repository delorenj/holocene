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
const browser = await chromium.launch({ env: Object.fromEntries(['PATH','HOME','USER','LANG','TMPDIR'].filter(k => process.env[k]).map(k => [k,process.env[k]])), executablePath: process.env.CHROMIUM_PATH, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const errors = [], external = []
const tick = page => page.waitForTimeout(25)
async function rig(surface, mode = 'driving', options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  page.on('pageerror', e => errors.push(e.message))
  const uploads = []
  const operator = { body: options.operator ?? { on_call: false, gate: true }, reads: 0, release: () => {} }
  let boot = options.holdBoot ? new Promise(resolve => { operator.release = resolve }) : Promise.resolve()
  await page.route('**/*', async route => {
    const u = new URL(route.request().url())
    if (u.pathname === '/upload/operator') { operator.reads++; await boot; return route.fulfill({ contentType: 'application/json', body: JSON.stringify(operator.body) }) }
    if (options.browser && u.pathname.startsWith('/api/session-focus')) {
      const session = { session_id: '11111111-1111-4111-8111-111111111111', revision: 1, original_text: 'private original', guidance: 'private focus plan', projects: [], history: [], ended_at: null, intent: 'monitoring_only', action_authorized: false }
      const body = u.pathname.endsWith('/projects') ? { projects: [] } : { session, monitoring: { status: 'off_duty', on_duty: false, as_of: new Date().toISOString(), max_age_seconds: 120, projects: [] } }
      return route.fulfill({ contentType: 'application/json', headers: { etag: '\"1\"' }, body: JSON.stringify(body) })
    }
    if (u.pathname === '/roster/roster.json') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ generated_at: new Date().toISOString(), agents: ['alpha', 'beta', 'gamma'].map(id => ({ id, name: id.toUpperCase(), color: '#4f8cff' })) }) })
    if (u.pathname === '/api/pad/activity') return route.fulfill({ status: 503, body: '{}' })
    if (u.pathname.startsWith('/upload')) {
      if (route.request().method() === 'PUT') { uploads.push({ key: u.pathname, capture: route.request().headers()['x-holocene-capture'] }); return route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: 'silent_audio' }) }) }
      return route.fulfill({ status: 503, body: '{}' })
    }
    if (u.origin !== base) { external.push(u.origin); return route.fulfill({ contentType: 'application/xml', body: '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>' }) }
    return route.continue()
  })
  await page.addInitScript(({ mode, surface, options }) => {
    window.__streams = []; window.__privateCalls = []; window.__cuts = 0
    window.EventSource = class {
      readyState = 1; listeners = {}
      constructor() { window.__streams.push(this) }
      addEventListener(type, fn) { this.listeners[type] = fn }
      close() { this.readyState = 2 }
    }
    window.__emitCall = body => { for (const s of window.__streams) if (s.readyState === 1) s.listeners.call?.({ data: JSON.stringify(body) }) }

    window.__spoken = []; window.__calls = []; window.__events = []; window.__prefs = {}; window.__hnDigestNonce = 'fixture'
    window.__host = mode === 'parked' ? { driving: false, noText: false, noVideo: false, noKeyboard: false, noSetup: false, maxItems: 0, maxLabel: 0 }
      : { driving: true, noText: true, noVideo: true, noKeyboard: true, noSetup: true, maxItems: 1, maxLabel: 8 }
    window.__doc = null; window.__down = false; window.__captureState = 'idle'; window.__captureText = 'spoken focus'
    localStorage.setItem('agentpad.agent', 'alpha')
    window.HoloceneNative = {
      hostState: () => mode === 'unknown' ? '{broken' : JSON.stringify(window.__host),
      speakUi: text => window.__spoken.push(text),
      privateSpeechAdmission: raw => {
        window.__admission = JSON.parse(raw)
        let allowed = window.__admission.allowed
        for (const edge of window.__admission.transitions) if (edge.at <= Date.now()) allowed = edge.allowed
        if (!allowed && window.__nativeSpeaking) { window.__nativeSpeaking = false; window.__cuts++; window.__hnPrivateUi?.(window.__private.id, 'held') } // the real host reports phase 'held' and resumes the request itself
        if (allowed && window.__private) window.__nativeSpeaking = true
      },
      speakPrivateUi: (id, text) => {
        if (!window.__admission?.ready || !window.__admission.allowed) throw new Error('Private text crossed a held gate')
        window.__spoken.push(text); window.__private = { id, text }; window.__privateCalls.push({ id, text }); window.__nativeSpeaking = true
      },
      cancelPrivateUi: () => {},
      getPref: key => window.__prefs[key] ?? '', setPref: (key, value) => { window.__prefs[key] = value; return true },
      captureFocus: () => { window.__captureState = 'listening'; window.__hnFocusCaptureState('Listening…') },
      stopFocus: () => { window.__captureState = 'idle'; window.__hnWingmanCapture(window.__captureText) },
      cancelFocus: () => { window.__captureState = 'idle'; window.__hnFocusCaptureState('Capture cancelled; nothing delivered.') },
      captureVersion: () => 2,
      beginCapture: (id, name) => { window.__attempt = id; window.__nativeMic = true; window.__calls.push({ op: 'record', name, id }); if (!window.__deferStart) window.__hnCaptureStarted(id, true, '') },
      cancelCapture: id => { window.__calls.push({ op: 'cancel-start', id }); if (id === window.__attempt) window.__nativeMic = false; queueMicrotask(() => window.__hnCaptureCancelled(id)) },
      stopCapture: id => { if (id !== window.__attempt) return; window.__nativeMic = false; window.__hnCaptureStopped(id, btoa('fixture-audio'), 'audio/ogg', { peak_dbfs: -80, rms_dbfs: -90, samples: 50 }) },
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
    if (options.captureProtocol) {
      window.HoloceneNative.start = window.HoloceneNative.startFor = () => { window.__nativeMic = true; window.__calls.push({ op: 'legacy-record' }) }
      if (options.captureProtocol === 'legacy') delete window.HoloceneNative.captureVersion
      if (options.captureProtocol === 'unsupported') window.HoloceneNative.captureVersion = () => 1
      if (options.captureProtocol === 'incomplete-v2') delete window.HoloceneNative.stopCapture
    }
    if (options.browser) {
      delete window.HoloceneNative
      localStorage.setItem('wingman.session_id', '11111111-1111-4111-8111-111111111111')
      window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
      window.speechSynthesis.speak = u => { window.__browserCurrent = u; window.__nativeSpeaking = true; window.__privateCalls.push({ text: u.text }); window.__spoken.push(u.text) }
      window.speechSynthesis.cancel = () => { if (window.__nativeSpeaking) window.__cuts++; window.__nativeSpeaking = false }
    }
  }, { mode, surface, options })
  await page.goto(base + (surface === 'wingman' ? '/?surface=wingman' + (options.browser ? '&driving=1' : '') : '/'))
  await page.waitForFunction(() => typeof window.__hnControl === 'function')
  await tick(page)
  return { page, context, uploads, operator }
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

export { rig, command, choose, browser, server, errors, base };
