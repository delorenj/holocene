// Built-App pointer and recording regression: all traffic is intercepted on loopback.
// PLAYWRIGHT_MODULE=/absolute/path/to/playwright-core/index.mjs CHROMIUM_PATH=/usr/bin/google-chrome node tests/tile-stability.browser.mjs
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright-core')
const dist = process.env.PAD_TEST_DIST || fileURLToPath(new URL('../dist/', import.meta.url))
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost')
    const path = resolve(dist, `.${url.pathname === '/' ? '/index.html' : url.pathname}`)
    if (!path.startsWith(`${resolve(dist)}/`)) { res.writeHead(403).end(); return }
    res.writeHead(200, { 'content-type': extname(path) === '.js' ? 'text/javascript' : 'text/html' }).end(await readFile(path))
  } catch { res.writeHead(404).end() }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const agents = Array.from({ length: 40 }, (_, i) => ({ id: `a${String(i).padStart(2, '0')}`, name: `Agent ${i}`, color: '#4f8cff' }))
async function rig({ native = false, touch = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: touch })
  const page = await context.newPage()
  const state = { members: agents, working: ['a00'], uploads: [], errors: [] }
  page.on('pageerror', (e) => state.errors.push(e.message))
  await page.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url())
    if (url.pathname === '/roster/roster.json') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ generated_at: new Date().toISOString(), agents: state.members }) })
    if (url.pathname === '/api/pad/activity') return route.fulfill({ contentType: 'application/json', headers: { date: new Date().toUTCString() },
      body: JSON.stringify({ generatedAt: new Date().toISOString(), sources: [{ name: 'events', ageSeconds: 0, maxSeconds: 120 }, { name: 'asm' }, { name: 'agents registry' }, { name: 'pjangler' }],
        agents: state.working.map((id) => ({ id, signal: 'working', lastWorkAt: new Date().toISOString() })) }) })
    if (url.pathname.startsWith('/upload')) {
      if (req.method() === 'PUT') state.uploads.push({ path: url.pathname, bytes: req.postDataBuffer()?.length })
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    }
    if (url.origin !== base) return route.fulfill({ contentType: 'application/xml', body: '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>' })
    return route.continue()
  })
  await page.addInitScript(({ agents, native }) => {
    localStorage.setItem('agentpad.roster', JSON.stringify({ agents }))
    localStorage.setItem('agentpad.agent', 'a39')
    window.__events = []
    for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'click', 'scroll']) document.addEventListener(type, (e) => window.__events.push({ type, id: e.target?.closest?.('[data-agent]')?.dataset.agent, trusted: e.isTrusted }), true)
    if (native) {
      window.__stub = { starts: [], stops: 0, events: [] }
      window.HoloceneNative = {
        hostState: () => JSON.stringify({ driving: false, noVideo: true, noText: false, maxItems: 0 }),
        padEvent: (json) => window.__stub.events.push(JSON.parse(json)),
        captureVersion: () => 2,
        beginCapture: (id, name) => { window.__attempt = id; window.__stub.starts.push(name); setTimeout(() => window.__hnCaptureStarted(id, true, ''), 0) },
        cancelCapture: id => window.__hnCaptureCancelled(id),
        stopCapture: id => { window.__stub.stops++; window.__hnCaptureStopped(id, 'T0dH', 'audio/ogg', { peak_dbfs: -20, rms_dbfs: -30 }) },
      }
    }
  }, { agents, native })
  await page.goto(base)
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 40)
  const ids = () => page.locator('.tile').evaluateAll((els) => els.map((el) => el.dataset.agent))
  const center = async (id) => { const b = await page.locator(`.tile[data-agent="${id}"]`).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
  const rank = async (id) => {
    state.working = [id]
    const response = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/pad/activity')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    const fetched = await response
    assert.deepEqual((await fetched.json()).agents.map((a) => a.id), [id])
    await page.waitForTimeout(75)
  }
  const roster = async (members) => {
    state.members = members
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.waitForFunction((n) => JSON.parse(localStorage.getItem('agentpad.roster')).agents.length === n, members.length)
    await page.waitForFunction((n) => document.querySelectorAll('.tile').length === n, members.length)
  }
  return { context, page, state, ids, center, rank, roster }
}
const run = async (name, fn, options) => {
  const r = await rig(options)
  try { await fn(r); assert.deepEqual(r.state.errors, []); console.log(`PASS ${name}`) }
  finally { await r.context.close() }
}
try {
  await run('genuine host cap tightens under held touch, including no-text/no-video', async ({ context, page, ids, center, rank }) => {
    const cd = await context.newCDPSession(page), a = await center('a00')
    await cd.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 0, ...a }] })
    await rank('a10')
    await page.evaluate(() => window.__hnHost({ driving: true, noVideo: true, noText: true, maxItems: 3, maxLabel: 8 }))
    await page.waitForFunction(() => document.querySelectorAll('.tile').length === 3)
    assert.equal((await ids()).length, 3)
    assert.ok(await page.locator('.pad').evaluate((el) => el.classList.contains('still') && el.classList.contains('no-text')))
    await page.waitForTimeout(850)
    assert.equal((await ids()).length, 3)
    await cd.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForFunction(() => document.querySelector('.tile')?.dataset.agent === 'a10')
  }, { touch: true })

  await run('genuine cap cancels excluded pressed identity and recording cannot bypass cap', async ({ page, ids, center }) => {
    const d = await center('a39')
    await page.mouse.move(d.x, d.y); await page.mouse.down()
    await page.evaluate(() => window.__hnHost({ driving: true, noVideo: true, noText: true, maxItems: 3 }))
    await page.waitForFunction(() => document.querySelectorAll('.tile').length === 3)
    assert.equal((await ids()).length, 3)
    await page.mouse.up()
    assert.equal(await page.locator('.focus').count(), 0)
  })

  await run('host cap tightens during recording and remains an unconditional bound', async ({ page, ids }) => {
    await page.locator('.rec').click()
    await page.waitForFunction(() => document.querySelector('.rec')?.textContent?.includes('Stop'))
    await page.evaluate(() => window.__hnHost({ driving: true, noVideo: true, noText: true, maxItems: 3 }))
    await page.waitForFunction(() => document.querySelectorAll('.tile').length === 3)
    assert.equal((await ids()).length, 3)
    assert.equal(await page.locator('.tile[aria-checked=true]').getAttribute('data-agent'), 'a39')
    assert.ok(await page.locator('.pad').evaluate((el) => el.classList.contains('no-text') && el.classList.contains('still')))
    await page.locator('.rec').click()
    await page.waitForFunction(() => document.querySelector('.status')?.textContent?.includes('sent'))
  }, { native: true })

  await run('release on other tile or outside has no click and automatically resumes ranking', async ({ page, ids, center, rank }) => {
    const a = await center('a00'), b = await center('a01')
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await rank('a10')
    await page.mouse.move(b.x, b.y); await page.mouse.up()
    assert.equal(await page.locator('.focus').count(), 0)
    await page.waitForFunction(() => document.querySelector('.tile')?.dataset.agent === 'a10', null, { timeout: 1800 })
    assert.equal((await ids())[0], 'a10')
    await page.mouse.move(0, 0)
    await page.locator('.tile[data-agent="a00"]').dispatchEvent('click', { detail: 1 })
    assert.equal(await page.locator('.focus').count(), 0)
  })

  await run('release on empty page also ends pointer lock without a click', async ({ page, center, rank }) => {
    const a = await center('a00')
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await rank('a10')
    await page.mouse.move(0, 0); await page.mouse.up()
    assert.equal(await page.locator('.focus').count(), 0)
    await page.waitForFunction(() => document.querySelector('.tile')?.dataset.agent === 'a10', null, { timeout: 1800 })
  })

  await run('removed touched tile releases on replacement without selection or infinite freeze', async ({ page, center, roster, rank }) => {
    const a = await center('a00')
    await page.mouse.move(a.x, a.y); await page.mouse.down()
    await roster(agents.slice(1)); await rank('a10')
    await page.mouse.up()
    assert.equal(await page.locator('.focus').count(), 0)
    await page.waitForFunction(() => document.querySelector('.tile')?.dataset.agent === 'a10', null, { timeout: 1800 })
  })

  await run('wheel while mouse button remains down cannot thaw tile placement', async ({ page, ids, center, rank }) => {
    const a = await center('a00')
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await rank('a10')
    await page.mouse.wheel(0, 160)
    await page.waitForFunction(() => window.__events.some((e) => e.type === 'scroll'))
    await page.waitForTimeout(950)
    assert.equal((await ids())[0], 'a00')
    await page.mouse.move(0, 0); await page.mouse.up()
    assert.equal(await page.locator('.focus').count(), 0)
    await page.waitForFunction(() => document.querySelector('.tile')?.dataset.agent === 'a10', null, { timeout: 1800 })
  })

  await run('selection sends no upload; explicit Record after B activity sends exactly one memo to A', async ({ page, state, rank }) => {
    await page.locator('.tile[data-agent="a00"]').click()
    await page.waitForFunction(() => document.querySelector('.focus')?.getAttribute('aria-label') === 'Agent 0 focus')
    assert.equal(state.uploads.length, 0)
    await rank('a10')
    assert.equal(await page.locator('.focus').getAttribute('aria-label'), 'Agent 0 focus')
    assert.equal(state.uploads.length, 0)
    await page.locator('.rec').click()
    await page.waitForFunction(() => document.querySelector('.rec')?.textContent?.includes('Stop'))
    assert.deepEqual(await page.evaluate(() => window.__stub.starts), ['Agent 0'])
    assert.equal(state.uploads.length, 0)
    await page.locator('.rec').click()
    await page.waitForFunction(() => document.querySelector('.status')?.textContent?.includes('sent'))
    assert.equal(state.uploads.length, 1)
    assert.match(state.uploads[0].path, /^\/upload\/inbox\/a00\//)
    assert.equal(await page.evaluate(() => window.__stub.stops), 1)
  }, { native: true })
} finally {
  await browser.close()
  await new Promise((done) => server.close(done))
}
