// Cold reply playback from built assets. Fresh profiles; real browser autoplay gate, native transport is a fixture.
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
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=user-gesture-required'] })
const stamp = new Date().toISOString(), day = stamp.slice(0, 10).replaceAll('-', '/'), time = stamp.slice(11, 19).replaceAll(':', '')
const reply = `replies/${day}/${time}Z-alpha-f753985b-d3fb-5836-9db4-f9fb8e7dbe6b.ogg`
const wav = Buffer.alloc(44 + 16000 * 2)
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16)
wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28)
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(32000, 40)
for (let i = 0; i < 16000; i++) wav.writeInt16LE(Math.round(Math.sin(i / 16000 * 2 * Math.PI * 440) * 1000), 44 + 2 * i)
try {
  for (const native of [false, true]) {
    const context = await browser.newContext()
    const page = await context.newPage(), events = [], errors = []
    page.setDefaultTimeout(6000)
    page.on('pageerror', e => errors.push(e.message))
    await page.route('**/*', route => {
      const u = new URL(route.request().url())
      if (u.pathname === '/roster/roster.json') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ agents: [{ id: 'alpha', name: 'Alpha', color: '#4f8cff' }] }) })
      if (u.pathname === '/upload/played') { events.push(JSON.parse(route.request().postData())); return route.fulfill({ body: '{}' }) }
      if (u.pathname === '/upload/claim') return route.fulfill({ contentType: 'application/json', body: '{"ok":true}' })
      if (u.pathname.startsWith('/upload') || u.pathname.startsWith('/api')) return route.fulfill({ status: 503, body: '{}' })
      if (u.origin !== base) {
        if (u.searchParams.has('list-type')) return route.fulfill({ contentType: 'application/xml', body: `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>${reply}</Key></Contents></ListBucketResult>` })
        return route.fulfill({ contentType: 'audio/wav', body: wav })
      }
      return route.continue()
    })
    await page.addInitScript(native => {
      localStorage.setItem('agentpad.lastDoneReply', 'replies/2020/01/01/000000Z-alpha-old.ogg')
      localStorage.setItem('agentpad.replies', 'all')
      window.__played = []
      if (native) window.HoloceneNative = {
        hostState: () => JSON.stringify({ driving: true, noVideo: true, noText: true, noKeyboard: true, noSetup: true, maxItems: 1, maxLabel: 8 }),
        getPref: key => localStorage.getItem(key) || '', setPref: (key, value) => { localStorage.setItem(key, value); return true },
        padEvent: () => {},
        playReply: (id, bytes, ext) => {
          window.__played.push(id)
          queueMicrotask(() => { window.__hnPlayback(id, 'started', ''); window.__hnPlayback(id, 'ended', '1') })
        }, stopReply: () => {},
      }
    }, native)
    await page.goto(base + '/?driving=1')
    await page.waitForSelector('.tile')
    assert.equal(await page.locator('.unlock').count(), 0, 'no parked-only unlock control')
    if (!native) {
      await page.waitForTimeout(200)
      assert.equal(events.filter(e => e.phase === 'started').length, 0, 'cold browser is initially audio locked')
      // A real allowed input, not evaluate() inventing user activation. No parked view is involved.
      await page.keyboard.press('ArrowRight')
    }
    await page.waitForFunction(() => localStorage.getItem('agentpad.lastDoneReply')?.includes('f753985b'))
    assert.ok(events.some(e => e.phase === 'started'), JSON.stringify(events))
    assert.ok(events.some(e => e.phase === 'ended'), JSON.stringify(events))
    if (native) assert.deepEqual(await page.evaluate(() => window.__played), [reply])
    assert.deepEqual(errors, [])
    await context.close()
    console.log(`PASS cold ${native ? 'native-bridge fixture' : 'real browser autoplay'} driving reply: ${native ? 'no HTML audio unlock needed' : 'allowed keyboard input unlocks actual HTML audio playback'}, started/ended receipts; speakers/Honda UNPROVEN`)
  }
} finally { await browser.close(); await new Promise(done => server.close(done)) }
