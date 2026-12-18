// Private browser proof for the unavailable-authority containment only; no real audio or network.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { pathToFileURL } from 'node:url'
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
const dist = resolve(process.env.PAD_TEST_DIST)
const server = createServer(async (req, res) => {
  try {
    const path = resolve(dist, '.' + new URL(req.url, 'http://fixture').pathname.replace(/^\/$/, '/index.html'))
    if (!path.startsWith(dist + '/')) return res.writeHead(403).end()
    const body = await readFile(path) // read first: a missing file must not answer after the 200 head was sent
    res.writeHead(200, { 'content-type': extname(path) === '.js' ? 'text/javascript' : 'text/html' }).end(body)
  } catch { res.writeHead(404).end() }
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
try {
  for (const native of [false, true]) {
    const context = await browser.newContext(), page = await context.newPage()
    const stamp = new Date().toISOString(), day = stamp.slice(0, 10).replaceAll('-', '/'), time = stamp.slice(11, 19).replaceAll(':', '')
    const key = `replies/${day}/${time}Z-alpha-f753985b-d3fb-5836-9db4-f9fb8e7dbe6b.ogg`
    let lists = 0, downloads = 0
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.route('**/*', route => {
      const u = new URL(route.request().url())
      if (u.pathname === '/roster/roster.json') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ agents: [{ id: 'alpha', name: 'Alpha', color: '#4f8cff' }] }) })
      if (u.pathname.startsWith('/upload') || u.pathname.startsWith('/api')) return route.fulfill({ status: 503, body: '{}' })
      if (u.origin !== base) {
        if (u.searchParams.has('list-type')) { lists++; return route.fulfill({ contentType: 'application/xml', body: `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>${key}</Key></Contents></ListBucketResult>` }) }
        downloads++; return route.fulfill({ body: 'synthetic bytes' })
      }
      return route.continue()
    })
    await page.addInitScript(native => {
      localStorage.setItem('agentpad.lastDoneReply', 'replies/2020/01/01/000000Z-alpha-old.ogg')
      localStorage.setItem('agentpad.replies', 'all')
      window.__offers = []
      if (native) window.HoloceneNative = {
        hostState: () => JSON.stringify({ driving: true, noVideo: true, noText: true, noKeyboard: true, noSetup: true }),
        getPref: key => localStorage.getItem(key) || '', setPref: (key, value) => { localStorage.setItem(key, value); return true },
        padEvent: () => {}, playReply: (...args) => window.__offers.push(args), stopReply: () => {}
      }
    }, native)
    await page.goto(base + '/?driving=1')
    await page.waitForSelector('.tile')
    await page.waitForTimeout(1500)
    assert.ok(lists > 0, 'real discovery must run')
    assert.equal(downloads, 0, 'no denied audio downloaded')
    assert.deepEqual(await page.evaluate(() => window.__offers), [])
    assert.deepEqual(errors, [])
    await context.close()
    console.log(`PASS ${native ? 'native bridge' : 'browser'}: discovered synthetic reply, no download or native offer under unavailable authority`)
  }
} finally { await browser.close(); await new Promise(done => server.close(done)) }
