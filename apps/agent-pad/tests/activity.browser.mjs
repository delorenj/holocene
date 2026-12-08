// Optional browser regression for the built pad. No production calls or running services are used.
// PLAYWRIGHT_MODULE=/absolute/path/to/playwright-core/index.mjs CHROMIUM_PATH=/path/to/non-snap/chromium node apps/agent-pad/tests/activity.browser.mjs
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright-core')
const dist = process.env.PAD_TEST_DIST || fileURLToPath(new URL('../dist/', import.meta.url))
const server = createServer(async (req, res) => {
  try {
    const path = resolve(dist, `.${new URL(req.url, 'http://localhost').pathname === '/' ? '/index.html' : req.url}`)
    if (!path.startsWith(dist)) { res.writeHead(403).end(); return }
    const body = await readFile(path)
    res.writeHead(200, { 'content-type': extname(path) === '.js' ? 'text/javascript' : 'text/html' }).end(body)
  } catch { res.writeHead(404).end() }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/snap/bin/chromium', headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
const agents = Array.from({ length: 40 }, (_, i) => ({ id: `a${String(i).padStart(2, '0')}`, name: `Agent ${i}`, color: '#4f8cff' }))
const roster = { generated_at: new Date().toISOString(), agents }
let working = []
let available = false
const errors = []
const page = await context.newPage()
page.on('pageerror', (error) => errors.push(error.message))
await page.route('**/*', async (route) => {
  const url = new URL(route.request().url())
  if (url.pathname === '/api/pad/activity') {
    if (!available) { await route.fulfill({ status: 503, body: '{}' }); return }
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { date: new Date().toUTCString(), 'cache-control': 'no-store' },
      body: JSON.stringify({ generatedAt: new Date().toISOString(),
        sources: [{ name: 'events', ageSeconds: 0, maxSeconds: 120 }, { name: 'asm' }, { name: 'agents registry' }, { name: 'pjangler' }],
        agents: working.map((id, i) => ({ id, signal: 'working', lastWorkAt: new Date(Date.now() - i).toISOString() })) }) })
  } else if (url.pathname === '/roster/roster.json') {
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(roster) })
  } else if (url.pathname.startsWith('/upload')) {
    await route.fulfill({ status: 503, body: '{}' })
  } else if (url.origin !== base) {
    // The real app has S3 reply polling. An empty test listing prevents any remote request or playback.
    await route.fulfill({ contentType: 'application/xml', body: '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>' })
  } else await route.continue()
})
await page.addInitScript((roster) => {
  localStorage.setItem('agentpad.roster', JSON.stringify(roster))
  localStorage.setItem('agentpad.agent', 'a39')
  window.__scrollCalls = 0
  const original = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = function (...args) { window.__scrollCalls++; return original.apply(this, args) }
}, roster)
const refresh = async () => {
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
}
const status = async (text) => page.waitForFunction((text) => document.querySelector('.fleet-status')?.textContent === text, text)
const scroll = async (bottom) => page.evaluate((bottom) => {
  const root = document.querySelector('.tiles')
  root.scrollTop = bottom ? root.scrollHeight : 0
  root.dispatchEvent(new Event('scroll'))
}, bottom)
const cues = async () => page.locator('.thinking-label').evaluateAll((labels) => labels.map((label) => {
  const bounds = label.getBoundingClientRect(), viewport = label.closest('.tiles').getBoundingClientRect()
  return { animation: getComputedStyle(label).animationName, label: label.textContent,
    visible: bounds.top >= viewport.top && bounds.bottom <= viewport.bottom && bounds.top >= 0 && bounds.bottom <= innerHeight }
}))
try {
  await page.goto(base)
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 40)
  assert.equal(await page.locator('.tile[aria-checked=true]').getAttribute('data-agent'), 'a39')
  assert.equal(await page.evaluate(() => document.querySelector('.tiles').scrollTop), 0)
  assert.ok(await page.locator('.tiles').evaluate((el) => el.clientHeight <= 424), '400 px max-height plus tile padding')

  available = true; working = ['a12', 'a13', 'a14']; await refresh()
  await status('3 thinking')
  assert.deepEqual(await page.locator('.tile').evaluateAll((tiles) => tiles.slice(0, 3).map((el) => el.dataset.agent)), working)
  assert.equal(await page.locator('.tile[aria-checked=true]').getAttribute('data-agent'), 'a39')
  assert.equal(await page.evaluate(() => window.__scrollCalls), 0, 'saved selection and activity must never scroll')
  assert.deepEqual(await cues(), Array.from({ length: 3 }, () => ({ animation: 'thinking-pulse', label: 'Thinking', visible: true })))
  console.log('PASS saved far-down selection + 3 leading visible parked pulses, no automatic scroll')

  await scroll(true); await status('3 thinking · 3 off-screen')
  await scroll(false); await status('3 thinking')
  await page.evaluate(() => window.__hnControl({ action: 'select_prev' }))
  await page.waitForFunction(() => document.querySelector('.focus'))
  assert.equal(await page.locator('.tile').count(), 0, 'explicit wheel choice enters focus')
  await page.locator('.back').click()
  assert.equal(await page.locator('.tile[aria-checked=true]').getAttribute('data-agent'), 'a38')
  await scroll(false)
  working = ['a08', 'a09', 'a10']; await refresh(); await status('3 thinking')
  await page.waitForFunction(() => document.querySelector('.tile').dataset.agent === 'a08')
  assert.equal(await page.evaluate(() => window.__scrollCalls), 0, 'focus/back and activity reorder must not scroll the grid')
  assert.equal(await page.evaluate(() => document.querySelector('.tiles').scrollTop), 0)
  console.log('PASS manual scroll gives truthful hidden count; only explicit selection scrolls')

  await page.setViewportSize({ width: 1280, height: 720 })
  if (await page.locator('.unlock').count()) {
    await page.locator('.unlock').click()
    await page.waitForFunction(() => !document.querySelector('.unlock'))
  }
  const layout = async () => page.evaluate(() => {
    const rect = (selector) => {
      const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect()
      return { x, y, width, height }
    }
    const grid = document.querySelector('.tiles')
    const first = document.querySelector('.tile')
    return {
      ids: [...document.querySelectorAll('.tile')].map((tile) => tile.dataset.agent),
      columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
      grid: rect('.tiles'), tile: rect('.tile'), record: rect('.rec'),
      firstRowCount: [...document.querySelectorAll('.tile')].filter((tile) => tile.offsetTop === first.offsetTop).length,
      heroCount: document.querySelectorAll('.hero').length,
      target: document.querySelector('.tile[aria-checked=true]')?.dataset.agent,
    }
  })
  const parked = await layout()
  await page.evaluate(() => window.__hnHost({ driving: true, noVideo: true, noText: false, maxItems: 0 }))
  await status('3 thinking')
  const driving = await layout()
  assert.equal(driving.heroCount, 0, 'driving adds no oversized header')
  assert.deepEqual(driving.ids, parked.ids, 'driving without a host cap shows every agent in active-first order')
  assert.equal(driving.target, parked.target)
  assert.equal(driving.columns, parked.columns)
  assert.equal(driving.firstRowCount, parked.firstRowCount)
  for (const key of ['grid', 'tile', 'record']) {
    for (const axis of ['x', 'y', 'width', 'height']) {
      assert.ok(Math.abs(driving[key][axis] - parked[key][axis]) <= 1,
        `${key}.${axis} differs: parked=${parked[key][axis]}, driving=${driving[key][axis]}`)
    }
  }
  console.log('PASS same-viewport parked/driving grid density, tile/header/record geometry and full roster', JSON.stringify({ parked, driving }))
  const statusDisplay = () => page.locator('.status').evaluate((el) => getComputedStyle(el).display)
  assert.notEqual(await statusDisplay(), 'none', 'driving without NO_TEXT keeps permitted status visible')
  await page.evaluate(() => window.__hnHost({ driving: true, noVideo: true, noText: true, maxItems: 0, maxLabel: 0 }))
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.status')).display === 'none')
  assert.equal(await statusDisplay(), 'none', 'NO_TEXT hides idle, diagnostic and memo/reply status text')
  assert.match(await page.locator('.status').textContent(), /\S/, 'hidden status contains text, not an empty-state false positive')
  await page.evaluate(() => window.__hnHost({ driving: true, noVideo: true, noText: false, maxItems: 0, maxLabel: 0 }))
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.status')).display !== 'none')
  console.log('PASS driving status visible without NO_TEXT, hidden with NO_TEXT, restored when cleared')
  // Driving keeps thinking cues STATIC (NO_VIDEO, and the memory "pad stays still while driving"): the visible "Thinking"
  // label stays, nothing pulses. HOLOC-94 (8ddc454) inverted this expectation from the earlier 'thinking-pulse' driving
  // exception (aee0fe4); it is a deliberate behaviour change, not an inherited assertion preserved (HOLOC-95 R1, and the
  // correction note in evidence/holoc-94/REVIEW-REPAIRS.md). Do not restore the pulse under .drive.still.
  assert.deepEqual(await cues(), Array.from({ length: 3 }, () => ({ animation: 'none', label: 'Thinking', visible: true })))
  assert.equal(await page.evaluate(() => {
    const pad = document.querySelector('.pad.drive.still')
    if (!pad) return 'driving pad is not in the still state'
    const moving = [pad, ...pad.querySelectorAll('*')].filter((el) => ['', 'none'].indexOf(getComputedStyle(el).animationName) < 0 ||
      ['::before', '::after'].some((pe) => !['', 'none'].includes(getComputedStyle(el, pe).animationName)))
    return moving.map((el) => `${el.tagName}.${el.className}`).join(',')
  }), '', 'no element of the driving pad animates, thinking cues included')
  // Exercise the real cascade without playing audio or beginning a recording.
  const otherAnimations = await page.evaluate(() => {
    const tile = document.querySelector('.tile'); tile.classList.add('speaking')
    const dot = document.createElement('span'); dot.className = 'dot'; document.querySelector('.rec').append(dot)
    return [getComputedStyle(tile).animationName, getComputedStyle(tile.querySelector('.swatch')).animationName, getComputedStyle(dot).animationName]
  })
  assert.deepEqual(otherAnimations, ['none', 'none', 'none'])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.ok((await cues()).every((cue) => cue.animation === 'none' && cue.label === 'Thinking' && cue.visible))
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  console.log('PASS NO_VIDEO keeps all 3 driving thinking cues and reply/record static; reduced-motion labels remain static')

  working = ['a08', 'a10']; await refresh(); await status('2 thinking')
  assert.equal(await page.locator('.tile.thinking').count(), 2)
  assert.ok((await cues()).every((cue) => cue.animation === 'none'))
  working = []; await refresh(); await status('0 thinking')
  assert.equal(await page.locator('.thinking-label').count(), 0, 'all settled removes all thinking cues')
  working = agents.slice(0, 7).map((a) => a.id); await refresh()
  await page.evaluate(() => window.__hnHost({ driving: true, maxItems: 3 }))
  await status('7 thinking · 5 off-screen')
  assert.equal(await page.locator('.tile').count(), 3)
  assert.equal(await page.locator('.tile[aria-checked=true]').getAttribute('data-agent'), 'a38')
  assert.equal((await cues()).filter((cue) => cue.visible).length, 2)
  console.log('PASS independent settle and strict host cap with selected slot + truthful 5 hidden workers')

  await page.evaluate(() => window.__hnHost({ driving: false, noVideo: true, maxItems: 0 }))
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 40)
  assert.equal(await page.locator('.tile').count(), agents.length, 'removing host cap restores full parked roster')
  await page.evaluate(() => window.__hnHost({ driving: false, noVideo: true, maxItems: 4 }))
  assert.equal(await page.locator('.tile').count(), 4, 'genuine host maxItems applies regardless of layout mode')
  assert.equal(await page.locator('.tile[aria-checked=true]').getAttribute('data-agent'), 'a38')
  await page.evaluate(() => window.__hnHost({ driving: false, noVideo: true, maxItems: 0 }))
  assert.ok((await cues()).every((cue) => cue.animation === 'none'), 'non-driving noVideo still bans all motion')
  // Hold the rendered a00 tile across an activity response; it must not turn into another identity.
  const heldId = await page.locator('.tile').first().getAttribute('data-agent')
  await page.locator('.tile').first().dispatchEvent('pointerdown', { pointerId: 17, pointerType: 'touch' })
  working = ['a30']; await refresh(); await page.waitForFunction(() => document.querySelectorAll('.tile.thinking').length === 1)
  assert.equal(await page.locator('.tile').first().getAttribute('data-agent'), heldId)
  await page.locator(`.tile[data-agent="${heldId}"]`).dispatchEvent('pointerup', { pointerId: 17, pointerType: 'touch' })
  await page.locator(`.tile[data-agent="${heldId}"]`).dispatchEvent('click', { detail: 1 })
  await page.waitForFunction(() => document.querySelector('.focus'))
  assert.match(await page.locator('.focus').getAttribute('aria-label'), new RegExp(`Agent ${Number(heldId.slice(1))} focus`))
  assert.equal(await page.locator('.rec').textContent(), `Record for Agent ${Number(heldId.slice(1))}`)
  await page.locator('.back').click()
  await page.waitForFunction(() => document.querySelector('.tile')?.dataset.agent === 'a30')
  await page.locator('.tile').first().click()
  await page.waitForFunction(() => document.querySelector('.focus'))
  assert.equal(await page.locator('.rec').textContent(), 'Record for Agent 30')
  await page.locator('.back').click()
  console.log('PASS held-touch identity and immediate post-reorder tap, parked grid')
  await page.evaluate(() => window.__hnHost({ driving: true, noVideo: true, noText: false, maxItems: 3 }))
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 3)
  const driveHeld = await page.locator('.tile').first().getAttribute('data-agent')
  await page.locator('.tile').first().dispatchEvent('pointerdown', { pointerId: 18, pointerType: 'touch' })
  working = ['a07']; await refresh()
  await page.waitForFunction(() => document.querySelector('.fleet-status')?.textContent?.startsWith('1 thinking'))
  assert.equal(await page.locator('.tile').first().getAttribute('data-agent'), driveHeld)
  await page.locator(`.tile[data-agent="${driveHeld}"]`).dispatchEvent('pointerup', { pointerId: 18, pointerType: 'touch' })
  await page.locator(`.tile[data-agent="${driveHeld}"]`).dispatchEvent('click', { detail: 1 })
  await page.waitForFunction(() => document.querySelector('.focus'))
  assert.equal(await page.locator('.rec').textContent(), `Record for Agent ${Number(driveHeld.slice(1))}`)
  await page.locator('.back').click()
  await page.waitForFunction(() => document.querySelector('.tile')?.dataset.agent === 'a07')
  await page.locator('.tile').first().click()
  await page.waitForFunction(() => document.querySelector('.focus'))
  assert.equal(await page.locator('.rec').textContent(), 'Record for Agent 7')
  await page.locator('.back').click()
  console.log('PASS held-touch identity, latest ranking and immediate tap with driving host cap')
  await page.evaluate(() => window.__hnHost({ driving: false, noVideo: true, noText: false, maxItems: 0 }))
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 40)
  const beforeCancel = await page.locator('.tile').first().getAttribute('data-agent')
  await page.locator('.tile').first().dispatchEvent('pointerdown', { pointerId: 19, pointerType: 'touch' })
  working = ['a19']; await refresh()
  await page.waitForFunction(() => document.querySelector('.fleet-status')?.textContent?.startsWith('1 thinking'))
  await page.locator(`.tile[data-agent="${beforeCancel}"]`).dispatchEvent('pointercancel', { pointerId: 19, pointerType: 'touch' })
  await page.locator(`.tile[data-agent="${beforeCancel}"]`).dispatchEvent('click', { detail: 1 })
  assert.equal(await page.locator('.focus').count(), 0, 'cancelled pointer must not select')
  await page.waitForFunction(() => document.querySelector('.tile')?.dataset.agent === 'a19')
  console.log('PASS cancelled gesture suppresses selection, latest activity resumes')
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await status('Thinking status unknown')
  assert.equal(await page.locator('.thinking-label').count(), 0)
  assert.equal(await page.locator('.tile[aria-checked=true]').getAttribute('data-agent'), 'a07')
  assert.deepEqual(errors, [])
  console.log('PASS non-driving noVideo ban preserved; offline clears every pulse and preserves target')
} finally {
  await browser.close()
  await new Promise((done) => server.close(done))
}
