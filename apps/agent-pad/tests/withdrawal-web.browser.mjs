// HOLOC-119 web Agent Pad, end to end against the REAL HOLOC-120 producer (services/inbox-watcher: Authority +
// Coordinator + Adapter + RegistryAuthorizer + withdrawal_http), the real src/main.tsx Pad, a real Chromium <audio>
// element playing real WAV bytes, and the real IndexedDB store. Nothing here touches a live service: the producer is a
// loopback fixture with synthetic credentials, and the two cross-origin hosts (authority.test, s3.delo.sh) are answered
// by Playwright from the producer. Run with the vars below; see HOLOC-119-web-checkpoint.md.
//
//   PLAYWRIGHT_MODULE=<playwright-core/index.mjs> CHROMIUM_PATH=<chrome> PAD_TEST_DIST=<vite outDir>
//   PAD_SERVICES=<abs services/inbox-watcher> node tests/withdrawal-web.browser.mjs [scenario-name-filter]
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { resolve, extname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { startProducer, ProducerError } from './producer-harness.mjs'

const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
const dist = resolve(process.env.PAD_TEST_DIST)
const services = resolve(process.env.PAD_SERVICES)
const filter = process.argv[2] || ''
const AUTHORITY = 'https://authority.test'
const DATABASE = 'wd-web-test'
const sleep = ms => new Promise(r => setTimeout(r, ms))

// ---- same-origin server: the built Pad, the roster, the upload proxy's claim + push stream ------------------------
const streams = new Set()
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://fixture')
  try {
    if (url.pathname === '/roster/roster.json') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ agents: [{ id: 'alpha', name: 'Alpha', color: '#4f8cff' }] }))
    if (url.pathname === '/upload/claim') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
    if (url.pathname === '/upload/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.write('event: hello\ndata: {"nats":true}\n\n')
      streams.add(res); res.on('close', () => streams.delete(res)); return
    }
    if (url.pathname.startsWith('/upload') || url.pathname.startsWith('/api')) return res.writeHead(503).end('{}')
    const path = resolve(dist, '.' + url.pathname)
    if (!path.startsWith(dist + '/')) return res.writeHead(403).end()
    const body = await readFile(path) // read first: a missing file must not answer after the 200 head was sent
    res.writeHead(200, { 'content-type': extname(path) === '.js' ? 'text/javascript' : extname(path) === '.css' ? 'text/css' : 'text/html' }).end(body)
  } catch { res.writeHead(404).end() }
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${server.address().port}`
const pushOffered = key => { for (const s of streams) s.write(`event: memo\ndata: ${JSON.stringify({ fact: 'offered', memo_id: randomUUID(), agent: 'alpha', reply_s3_key: key })}\n\n`) }

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
})

// ---- helpers --------------------------------------------------------------------------------------------------------
function newKey() {
  const d = new Date(), p = n => String(n).padStart(2, '0')
  return `replies/${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}/${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z-alpha-${randomUUID()}.ogg`
}
const gate = () => { let open; const promise = new Promise(r => { open = r }); return { promise, open } }
async function until(fn, message, timeout = 10000) {
  const end = Date.now() + timeout
  for (;;) {
    let v; try { v = await fn() } catch (e) { v = false }
    if (v) return v
    if (Date.now() > end) assert.fail(`timed out: ${message}`)
    await sleep(40)
  }
}
const receiptBody = (producer, w, enrollment = producer.enrollment) => ({
  version: 'earshot-withdrawal.v1', route_id: producer.route, enrollment_id: enrollment, request_id: w.request_id,
  channel: w.channel, key: w.key, generation: w.generation, result: 'withdrawn',
})

// Page-side init: real media element calls go THROUGH (recorded); __failStop makes pause()/load() do nothing, which is
// what a broken media pipeline looks like: the element keeps playing and the Pad can read that back. 'load' ignores
// only load(): pause works, but the element still holds its media, which the read-back must also catch.
function pageInit({ secret, route, enrollment, configure, native }) {
  if (!localStorage.getItem('agentpad.lastDoneReply')) localStorage.setItem('agentpad.lastDoneReply', 'replies/2020/01/01/000000Z-alpha-old.ogg')
  localStorage.setItem('agentpad.replies', 'all')
  window.__bearer = secret
  window.__webConfig = { route, enrollment, endpoint: 'https://authority.test/v1/withdrawal', origin: 'https://authority.test', database: 'wd-web-test', configure }
  window.__media = []; window.__native = []; window.__failStop = false
  const proto = HTMLMediaElement.prototype, play = proto.play, pause = proto.pause, load = proto.load
  proto.play = function () { window.__media.push(['play', this.src.startsWith('blob:') ? 'blob' : this.src.slice(0, 5)]); return play.apply(this, arguments) }
  proto.pause = function () { const ignored = window.__failStop === true; window.__media.push(['pause', ignored ? 'ignored' : 'ok']); if (ignored) return; return pause.apply(this, arguments) }
  proto.load = function () { window.__media.push(['load', window.__failStop ? 'ignored' : 'ok']); if (window.__failStop) return; return load.apply(this, arguments) }
  if (native) window.HoloceneNative = {
    hostState: () => JSON.stringify({ driving: false }), getPref: k => localStorage.getItem(k) || '', setPref: (k, v) => { localStorage.setItem(k, v); return true }, padEvent: () => {},
    playReply: (...a) => window.__native.push(['playReply', a]), stopReply: () => {}, speechEcho: () => {}, speechProgress: () => {}, speechMemoFinal: () => {},
    setWithdrawalSnapshot: () => window.__native.push(['setWithdrawalSnapshot']), invalidateWithdrawalAuthority: () => {}, revokeGenerations: () => {},
  }
}

async function scenario(name, fn, { configure = true, native = false, wavSeconds = 20 } = {}) {
  if (filter && !name.includes(filter)) return
  const producer = await startProducer({ services })
  const { secret } = await producer.credential()
  const net = { authority: [], objects: [], lists: 0, snapshot: 'pass', receipt: 'pass', object: null }
  const context = await browser.newContext()
  const errors = [], logs = []
  const h = { producer, secret, net, context, errors, base, wavSeconds }
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS' }
  await context.route(`${AUTHORITY}/**`, async route => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const kind = req.method() === 'GET' ? 'snapshot' : 'receipt'
    const entry = { kind, authorization: req.headers().authorization, body: req.postDataBuffer(), held: false, outcome: 'pending' }
    net.authority.push(entry)
    const mode = net[kind]
    try {
      if (mode === 'offline') { entry.outcome = 'offline'; return await route.abort('internetdisconnected') }
      if (mode?.hold) { entry.held = true; await mode.hold.promise; entry.held = false }
      const forwarded = await fetch(`${producer.authorityUrl}/v1/withdrawal`, { method: req.method(), headers: { authorization: entry.authorization }, body: entry.body ?? undefined })
      let body = Buffer.from(await forwarded.arrayBuffer())
      if (mode?.mutate) body = Buffer.from(mode.mutate(body.toString('utf8')))
      entry.outcome = forwarded.status
      await route.fulfill({ status: forwarded.status, headers: { ...cors, 'content-type': 'application/json' }, body })
    } catch { entry.outcome = entry.outcome === 'pending' ? 'aborted' : entry.outcome }
  })
  await context.route('https://s3.delo.sh/**', async route => {
    const url = new URL(route.request().url())
    try {
      if (url.searchParams.has('list-type')) {
        net.lists++
        return await route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/xml' }, body: await producer.listXml(url.searchParams.get('prefix') || '') })
      }
      const key = decodeURIComponent(url.pathname.replace(/^\/holocene-auto\//, ''))
      const entry = { key, held: false }
      net.objects.push(entry)
      if (net.object) { entry.held = true; await net.object.promise; entry.held = false }
      await route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'audio/wav' }, body: await producer.objectBytes(key) })
    } catch { /* aborted by the page, or the producer refused */ }
  })
  h.open = async (extra = {}) => {
    const page = await context.newPage()
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => logs.push(`${m.type()}: ${m.text()}`.slice(0, 300)))
    await page.addInitScript(pageInit, { secret, route: producer.route, enrollment: producer.enrollment, configure, native, ...extra })
    await page.goto(`${base}/tests/withdrawal-web-fixture.html`)
    await h.ready(page)
    return page
  }
  // The trusted composition can only run after the Pad mounted, and installing the authority fences (and so pauses) the
  // quiet autoplay unlock the Pad started at mount. A person then taps "Enable reply sound": a real click does the same.
  h.ready = async page => {
    await page.waitForFunction(() => window.fixtureReady, null, { timeout: 15000 })
    await page.waitForSelector('.tile', { timeout: 15000 })
    const unlock = page.locator('button.unlock')
    if (await unlock.count()) { await unlock.click(); await until(async () => (await unlock.count()) === 0, 'sound unlocked by the tap', 8000) }
  }
  h.page = await h.open()
  h.publish = async (key = newKey(), opts = {}) => (h.lastKey = key, { key, ...(await producer.publish({ key, wavSeconds, lastModified: new Date().toISOString(), ...opts })) })
  h.refresh = () => h.page.evaluate(() => window.fixtureRefresh())
  h.peek = () => h.page.evaluate(() => window.fixturePeek())
  h.media = () => h.page.evaluate(() => window.__media)
  h.audio = () => h.page.evaluate(() => { const a = document.querySelector('audio'); return a && { paused: a.paused, ended: a.ended, src: a.getAttribute('src'), readyState: a.readyState, networkState: a.networkState, currentTime: a.currentTime } })
  h.receiptPosts = () => net.authority.filter(e => e.kind === 'receipt')
  h.state = () => producer.state()
  try {
    await fn(h)
    assert.deepEqual(errors, [], 'no page errors')
    console.log(`PASS ${name}`)
  } catch (error) {
    console.error(`FAIL ${name}\n--- producer stderr ---\n${producer.stderr()}`)
    const summary = { authority: net.authority.map(e => [e.kind, e.outcome, e.held]), objects: net.objects, lists: net.lists, logs: logs.filter(l => !l.includes('503')).slice(-40) }
    try { summary.media = await h.media(); summary.audio = await h.audio(); summary.peek = await h.peek(); summary.peek.ledger = summary.peek.ledger && { revision: summary.peek.ledger.revision, active: Object.keys(summary.peek.ledger.active), observed: summary.peek.ledger.observed, retired: summary.peek.ledger.retired }; summary.grant = await h.page.evaluate(k => ({ allows: window.fixtureAllows(k), events: window.fixtureEvents.length, err: window.fixtureConfigureError, stored: { last: localStorage.getItem('agentpad.lastDoneReply'), all: localStorage.getItem('agentpad.replies') } }), h.lastKey); summary.audio.src = String(summary.audio.src).slice(0, 40) } catch (e) { summary.dbgError = String(e) }
    console.error(JSON.stringify(summary, null, 1).slice(0, 4000))
    throw error
  } finally {
    await context.close().catch(() => {})
    await producer.stop()
  }
}

// Publish -> the page's snapshot refresh -> producer push -> the Pad's list/ingest/queue/pump -> real <audio> playing.
async function playOnPage(h, key = newKey()) {
  const published = await h.publish(key)
  await h.refresh()
  pushOffered(key)
  await until(async () => (await h.peek()).tokens.length === 1, 'a browser output token is held while playing', 15000)
  await until(async () => { const a = await h.audio(); return a && !a.paused && !a.ended && a.currentTime > 0 }, 'real audio is actually advancing')
  return published
}
const installNative = h => h.page.evaluate(() => { window.HoloceneNative = { hostState: () => '{}', getPref: () => '', setPref: () => true, padEvent: () => {}, playReply: (...a) => window.__native.push(['playReply', a]), stopReply: () => {}, setWithdrawalSnapshot: () => window.__native.push(['setWithdrawalSnapshot']), invalidateWithdrawalAuthority: () => {}, revokeGenerations: () => {} } })
const withdrawAndSettle = async (h, published) => {
  const w = await h.producer.withdraw({ key: published.key, generation: published.generation })
  return { request_id: w.request_id, channel: published.key.split('/')[0], key: published.key, generation: published.generation }
}

// =====================================================================================================================
await scenario('positive: producer -> list/push/queue/play -> withdraw -> confirmed stop -> exact receipt accepted by the Adapter', async h => {
  const published = await playOnPage(h)
  const peeked = await h.peek()
  assert.equal(peeked.tokens[0].generation, published.generation)
  assert.deepEqual(peeked.receipts, [], 'nothing is reserved while playing')
  assert.equal(h.receiptPosts().length, 0)
  const w = await withdrawAndSettle(h, published)
  await h.refresh()
  await until(async () => { const p = await h.peek(); return p.receipts.length === 1 && p.receipts[0].state === 'acked' }, 'receipt acknowledged')
  const after = await h.peek()
  assert.deepEqual(after.tokens, [], 'token released only after confirmed stop')
  const audio = await h.audio()
  assert.equal(audio.paused, true); assert.equal(audio.src, null); assert.equal(audio.readyState, 0, 'element holds no media'); assert.ok([0, 3].includes(audio.networkState), 'and no resource selected')
  const posts = h.receiptPosts()
  assert.equal(posts.length, 1, 'exactly one receipt POST')
  const expected = receiptBody(h.producer, w)
  assert.equal(posts[0].body.toString('utf8'), JSON.stringify(expected), 'exact receipt wire, key order and all')
  assert.equal(posts[0].authorization, `Bearer ${h.secret}`)
  assert.equal(posts[0].outcome, 200)
  const state = await h.state()
  assert.ok(JSON.stringify(state.receipts).includes(w.request_id), 'the actual Adapter recorded the receipt')
  assert.deepEqual(after.receipts, [{ receipt: expected, state: 'acked' }])
  await h.refresh(); await sleep(200)
  assert.equal(h.receiptPosts().length, 1, 'an acked receipt is never resent')
})

await scenario('unseen: withdrawn before the page ever saw it active -> no receipt, producer keeps blocking same-key reuse', async h => {
  const published = await h.publish()
  await h.producer.withdraw({ key: published.key, generation: published.generation })
  await h.refresh(); await sleep(300)
  assert.equal(h.receiptPosts().length, 0, 'no receipt for a generation this page never observed')
  assert.deepEqual((await h.peek()).receipts, [])
  const state = await h.state()
  assert.deepEqual(state.receipts, [])
  await h.producer.inventoryComplete({})
  await assert.rejects(h.producer.publish({ key: published.key, wavSeconds: 1 }), e => e instanceof ProducerError && e.status === 409, 'same-key reuse stays refused without a receipt')
})

await scenario('absent config denies: no authority, no audio, no request', async h => {
  const published = await h.publish()
  pushOffered(published.key)
  await sleep(1500)
  assert.equal(await h.page.evaluate(() => window.fixtureConfigureError === undefined ? 'unconfigured' : window.fixtureConfigureError), 'unconfigured')
  assert.equal((await h.media()).filter(m => m[0] === 'play' && m[1] === 'blob').length, 0)
  assert.equal(h.net.authority.length, 0)
  assert.equal(await h.page.evaluate(k => window.fixtureAllows(k), published.key), false)
}, { configure: false })

await scenario('native host present: configure refuses, no authority request, nothing delegated', async h => {
  const published = await h.publish()
  pushOffered(published.key)
  await sleep(1200)
  assert.match(await h.page.evaluate(() => window.fixtureConfigureError), /native requires a separate enrolled authority/)
  assert.equal(h.net.authority.length, 0)
  assert.equal((await h.media()).filter(m => m[0] === 'play' && m[1] === 'blob').length, 0)
  assert.equal((await h.page.evaluate(() => window.__native)).filter(n => n[0] === 'playReply').length, 0, 'a web grant is never handed to native')
}, { native: true })

await scenario('offline receipt: pending identity survives, identical bytes retried on the explicit refresh path', async h => {
  const published = await playOnPage(h)
  h.net.receipt = 'offline'
  const w = await withdrawAndSettle(h, published)
  await h.refresh()
  await until(async () => (await h.peek()).receipts.length === 1, 'pending receipt reserved')
  await until(() => h.receiptPosts().length >= 1, 'a send was attempted')
  const mid = await h.peek()
  assert.equal(mid.receipts[0].state, 'pending'); assert.deepEqual(mid.tokens, [])
  assert.deepEqual((await h.state()).receipts, [], 'producer has no receipt yet')
  const first = h.receiptPosts()[0].body.toString('utf8')
  h.net.receipt = 'pass'
  await h.refresh()
  await until(async () => (await h.peek()).receipts[0].state === 'acked', 'retry acked')
  const bodies = h.receiptPosts().map(e => e.body.toString('utf8'))
  assert.ok(bodies.length >= 2 && bodies.every(b => b === first), 'every retry carries the identical receipt bytes')
  assert.equal(bodies[0], JSON.stringify(receiptBody(h.producer, w)))
})

await scenario('bad echo: every non-matching echo keeps the identity pending; only the exact echo acks', async h => {
  const published = await playOnPage(h)
  const w = await withdrawAndSettle(h, published)
  const echoes = [
    t => t.replace('"withdrawn"', '"pending"'),
    t => t.replace(w.generation, w.generation + 'x'),
    t => t.replace(w.request_id, 'other'),
    t => t.slice(0, -1) + ',"extra":"x"}',
    t => t.slice(0, -1),
    t => t + t,
    () => '',
    () => '[]',
    t => t.replace(w.key, w.key + 'x'),
  ]
  for (const mutate of echoes) {
    h.net.receipt = { mutate }
    const before = h.receiptPosts().length
    await h.refresh()
    await until(() => h.receiptPosts().length > before, 'send attempted')
    await sleep(120)
    const p = await h.peek()
    assert.equal(p.receipts.length, 1); assert.equal(p.receipts[0].state, 'pending', `bad echo must not ack: ${mutate.toString().slice(0, 40)}`)
  }
  h.net.receipt = { mutate: t => ' ' + t.replace(/,/g, ' , ') + '\n' } // semantically identical JSON, different bytes: accepted
  await h.refresh()
  await until(async () => (await h.peek()).receipts[0].state === 'acked', 'semantic echo accepted')
  assert.equal(new Set(h.receiptPosts().map(e => e.body.toString('utf8'))).size, 1, 'one identity, resent byte-identical')
})

await scenario('restart: pending receipt survives a page reload and is sent from the persisted identity', async h => {
  const published = await playOnPage(h)
  h.net.receipt = 'offline'
  const w = await withdrawAndSettle(h, published)
  await h.refresh()
  await until(async () => (await h.peek()).receipts.length === 1 && h.receiptPosts().length >= 1, 'pending reserved and attempted')
  h.net.receipt = 'pass'
  await h.page.reload()
  await h.ready(h.page)
  await until(async () => (await h.peek()).receipts[0]?.state === 'acked', 'receipt completed after restart')
  const last = h.receiptPosts().at(-1)
  assert.equal(last.body.toString('utf8'), JSON.stringify(receiptBody(h.producer, w)))
  assert.ok(JSON.stringify((await h.state()).receipts).includes(w.request_id))
})

await scenario('restart with a live output token (crashed tab): the receipt stays blocked, conservatively', async h => {
  const published = await playOnPage(h)
  await h.page.reload() // the old tab never released its token
  await h.ready(h.page)
  await h.producer.withdraw({ key: published.key, generation: published.generation })
  await h.refresh(); await sleep(600)
  assert.equal(h.receiptPosts().length, 0, 'an unreleased token means the output may still exist: no receipt')
  assert.equal((await h.peek()).tokens.length, 1)
  assert.deepEqual((await h.state()).receipts, [])
})

await scenario('failed stop: token retained and no receipt until a retried stop positively confirms', async h => {
  const published = await playOnPage(h)
  await h.page.evaluate(() => { window.__failStop = true })
  await withdrawAndSettle(h, published)
  await h.refresh()
  await until(async () => (await h.media()).some(m => m[0] === 'pause' && m[1] === 'ignored'), 'stop attempted against a pipeline that ignores pause/load')
  await sleep(500)
  assert.equal((await h.peek()).tokens.length, 1, 'token retained: teardown was not confirmed')
  assert.equal(h.receiptPosts().length, 0, 'no receipt while the output may still be sounding')
  assert.deepEqual((await h.peek()).receipts, [])
  const stillPlaying = await h.audio()
  assert.equal(stillPlaying.paused, false)
  await h.page.evaluate(() => { window.__failStop = false }) // the pipeline recovers; the clip then ends on its own and the Pad stops again
  await h.page.evaluate(() => { document.querySelector('audio').dispatchEvent(new Event('ended')) }) // the Pad's catch-all stop
  await until(async () => (await h.peek()).receipts[0]?.state === 'acked', 'retried stop confirmed, token released, receipt acked by the release-triggered drain', 4000)
  assert.deepEqual((await h.peek()).tokens, [])
})

await scenario('failed detach: pause works but the element keeps its media -> token retained until a retried stop confirms', async h => {
  const published = await playOnPage(h)
  await h.page.evaluate(() => { window.__failStop = 'load' })
  await withdrawAndSettle(h, published)
  await h.refresh()
  await until(async () => (await h.media()).some(m => m[0] === 'load' && m[1] === 'ignored'), 'detach attempted against a pipeline that ignores load()')
  await sleep(500)
  const audio = await h.audio()
  assert.equal(audio.paused, true); assert.equal(audio.readyState, 4, 'media still loaded: the read-back sees it')
  assert.equal((await h.peek()).tokens.length, 1, 'token retained: the element was not positively unloaded')
  assert.equal(h.receiptPosts().length, 0); assert.deepEqual((await h.peek()).receipts, [])
  await h.page.evaluate(() => { window.__failStop = false; document.querySelector('audio').dispatchEvent(new Event('ended')) }) // the Pad's catch-all stop retries
  await until(async () => (await h.peek()).receipts[0]?.state === 'acked', 'retried stop confirmed the unload, token released, receipt acked by the release-triggered drain', 4000)
  assert.deepEqual((await h.peek()).tokens, [])
})

await scenario('stale preparation: withdrawn during a gated download -> no token, no play, receipt still exact', async h => {
  h.net.object = gate()
  const published = await h.publish()
  await h.refresh()
  pushOffered(published.key)
  await until(() => h.net.objects.some(o => o.held), 'download reached the gate')
  const w = await withdrawAndSettle(h, published)
  await h.refresh()
  h.net.object.open()
  await sleep(1200)
  assert.equal((await h.media()).filter(m => m[0] === 'play' && m[1] === 'blob').length, 0, 'a late download never plays')
  assert.deepEqual((await h.peek()).tokens, [], 'and never takes a token')
  assert.equal(await h.page.evaluate(k => window.fixtureAllows(k), published.key), false)
  await until(async () => (await h.peek()).receipts[0]?.state === 'acked', 'receipt for the observed-then-withdrawn generation')
  assert.equal(h.receiptPosts()[0].body.toString('utf8'), JSON.stringify(receiptBody(h.producer, w)))
})

await scenario('same key: g1 refused after withdrawal and receipt; g2 of the same key plays under its own token', async h => {
  h.net.object = gate()
  const g1 = await h.publish()
  await h.refresh()
  pushOffered(g1.key)
  await until(() => h.net.objects.some(o => o.held), 'g1 download gated')
  const oldGrant = await h.page.evaluate(k => window.fixtureGrant(k), g1.key)
  assert.equal(oldGrant.generation, g1.generation)
  const w = await withdrawAndSettle(h, g1)
  await h.refresh()
  await until(async () => (await h.peek()).receipts[0]?.state === 'acked', 'g1 receipt acked')
  h.net.object.open(); h.net.object = null
  assert.equal(await h.page.evaluate(k => window.fixtureAllows(k), g1.key), false, 'withdrawn key is refused')
  // A second tab can never take a token for the withdrawn generation (same IndexedDB domain as retirement).
  const other = await h.context.newPage()
  await other.goto(`${base}/tests/withdrawal-io-fixture.html`); await other.waitForFunction(() => window.fixtureReady)
  const refused = await other.evaluate(async ({ grant, route, enrollment }) => {
    const store = await window.IndexedDbWithdrawalStore.open(indexedDB, route, enrollment, 'wd-web-test')
    try { await store.acquire(grant); return false } catch { return true } finally { store.close() }
  }, { grant: oldGrant, route: h.producer.route, enrollment: h.producer.enrollment })
  assert.equal(refused, true, 'withdrawn generation can no longer take an output token')
  await other.close()
  await h.producer.inventoryComplete({})
  const g2 = await h.publish(g1.key)
  assert.notEqual(g2.generation, g1.generation)
  await h.refresh()
  pushOffered(g1.key)
  await until(async () => { const t = (await h.peek()).tokens; return t.length === 1 && t[0].generation === g2.generation }, 'g2 plays under its own token', 15000)
  assert.ok(!(await h.peek()).tokens.some(t => t.generation === g1.generation))
  assert.equal(h.receiptPosts().length, 1, 'only g1 owed a receipt')
  assert.equal(h.receiptPosts()[0].body.toString('utf8'), JSON.stringify(receiptBody(h.producer, w)))
})

await scenario('credential revoked mid-snapshot: the late snapshot is not accepted', async h => {
  const published = await h.publish()
  const before = (await h.peek()).ledger.revision
  const hold = gate(); h.net.snapshot = { hold }
  const refreshing = h.page.evaluate(() => window.fixtureRefresh().then(() => 'accepted', () => 'rejected'))
  await until(() => h.net.authority.some(e => e.kind === 'snapshot' && e.held), 'snapshot request in flight')
  await h.page.evaluate(() => window.fixtureCredential.revoke())
  hold.open()
  assert.equal(await refreshing, 'rejected')
  assert.equal((await h.peek()).ledger.revision, before, 'ledger not advanced by a late response')
  assert.equal(await h.page.evaluate(k => window.fixtureAllows(k), published.key), false)
  const sent = h.net.authority.length
  await assert.doesNotReject(h.page.evaluate(() => window.fixtureRefresh().catch(() => 'denied')))
  assert.equal(h.net.authority.length, sent, 'a revoked epoch sends no further request')
})

await scenario('credential revoked mid-receipt: the late echo is discarded, the identity stays pending', async h => {
  const published = await playOnPage(h)
  const hold = gate(); h.net.receipt = { hold }
  await withdrawAndSettle(h, published)
  await h.refresh()
  await until(() => h.net.authority.some(e => e.kind === 'receipt' && e.held), 'receipt in flight')
  await h.page.evaluate(() => window.fixtureCredential.revoke())
  hold.open(); await sleep(500)
  const p = await h.peek()
  assert.equal(p.receipts.length, 1); assert.equal(p.receipts[0].state, 'pending', 'no ack from a revoked epoch')
  await h.refresh().catch(() => {}); await sleep(200)
  assert.equal(h.receiptPosts().length, 1, 'no retry from a revoked epoch')
})

await scenario('credential revoked while playing: the epoch fence stops the audio at once, without waiting for a refresh', async h => {
  const published = await playOnPage(h)
  const sent = h.net.authority.length
  await h.page.evaluate(() => window.fixtureCredential.revoke())
  await until(async () => { const a = await h.audio(); return a?.paused === true && a.src === null }, 'revocation alone paused and detached the output (the 15 s refresh cannot explain this)', 3000)
  await until(async () => (await h.peek()).tokens.length === 0, 'token released after the confirmed teardown', 3000)
  assert.equal(await h.page.evaluate(k => window.fixtureAllows(k), published.key), false)
  assert.equal(h.net.authority.length, sent, 'a revoked epoch made no request while stopping')
})

await scenario('rotation: the old secret is refused by the producer and fences the old page; nothing is accepted', async h => {
  const published = await playOnPage(h)
  const before = (await h.peek()).ledger.revision, accepted = h.net.authority.filter(e => e.outcome === 200).length
  await h.producer.replaceEnrollment({ revoke_old: true })
  await h.refresh().catch(() => {})
  await until(async () => (await h.audio())?.paused === true || (await h.audio())?.src === null, 'old epoch fenced and output stopped')
  await until(async () => (await h.peek()).tokens.length === 0, 'the fenced output released its token after a confirmed teardown')
  assert.equal(await h.page.evaluate(k => window.fixtureAllows(k), published.key), false)
  assert.ok(h.net.authority.some(e => e.kind === 'snapshot' && e.outcome === 401), 'the producer refused the rotated-out secret')
  assert.equal(h.net.authority.filter(e => e.outcome === 200).length, accepted, 'no request of the rotated-out epoch was accepted after rotation')
  assert.equal((await h.peek()).ledger.revision, before, 'the ledger did not advance on anything the old secret fetched')
  assert.equal(h.receiptPosts().length, 0); assert.deepEqual((await h.peek()).receipts, [], 'no receipt identity from a fenced epoch')
})

await scenario('native appears after configure: a reply offered afterwards is neither delegated nor snapshotted to the native host', async h => {
  await installNative(h)
  await playOnPage(h) // published and pushed AFTER the native bridge appeared: the web page plays it under its own token
  const native = await h.page.evaluate(() => window.__native)
  assert.deepEqual(native, [], 'no playReply, no web snapshot or grant ever reaches a native host')
  assert.equal((await h.peek()).tokens.length, 1)
})

await scenario('native appears after configure: web never delegates, and sends no receipt for native', async h => {
  const published = await playOnPage(h)
  await installNative(h)
  await withdrawAndSettle(h, published)
  await h.refresh()
  await until(async () => (await h.peek()).tokens.length === 0, 'web output stopped and released')
  const report = await h.page.evaluate(() => window.fixtureDrain())
  assert.deepEqual(report.acked, []); assert.match(report.denied, /native/, 'drain refuses while a native bridge exists')
  assert.deepEqual((await h.peek()).receipts, [], 'nothing was even reserved')
  await sleep(300)
  assert.equal(h.receiptPosts().length, 0, 'a web page never answers for a native bridge')
  assert.equal((await h.page.evaluate(() => window.__native)).filter(n => n[0] === 'playReply').length, 0, 'and never hands it a web grant')
})

for (const variant of ['deleted ledger', 'wrong scope', 'malformed ledger']) {
  await scenario(`IDB corruption (${variant}): deny, no receipt, no reset, no false ack`, async h => {
    const published = await playOnPage(h)
    h.net.receipt = 'offline'
    await withdrawAndSettle(h, published)
    await h.refresh()
    await until(async () => (await h.peek()).receipts.length === 1 && h.receiptPosts().length >= 1, 'pending reserved')
    const posts = h.receiptPosts().length
    h.net.receipt = 'pass'
    await h.page.evaluate(variant => new Promise((resolve, reject) => {
      const open = indexedDB.open('wd-web-test', 1)
      open.onsuccess = () => {
        const db = open.result, tx = db.transaction('ledgers', 'readwrite'), store = tx.objectStore('ledgers'), cur = store.openCursor()
        cur.onsuccess = () => {
          const c = cur.result; if (!c) return
          const v = c.value
          if (v?.ledger) {
            if (variant === 'deleted ledger') c.delete()
            else if (variant === 'wrong scope') c.update({ ...v, enrollment: 'someone-else' })
            else c.update({ ...v, ledger: { ...v.ledger, requests: 'bad' } })
          }
          c.continue()
        }
        tx.oncomplete = () => { db.close(); resolve() }; tx.onerror = () => reject(tx.error)
      }
    }), variant)
    const report = await h.page.evaluate(() => window.fixtureDrain().then(r => r, e => ({ error: String(e) })))
    await h.refresh().catch(() => {})
    await sleep(400)
    assert.equal(h.receiptPosts().length, posts, 'no receipt sent from a corrupt store')
    assert.ok(report.error || typeof report.denied === 'string', 'drain reported a denial, not success')
    assert.deepEqual(report.acked ?? [], [])
    const after = await h.page.evaluate(() => window.fixturePeek().then(r => r, e => ({ error: String(e) })))
    if (!after.error) {
      assert.ok(after.receipts.every(r => r.state === 'pending'), 'never a false ack')
      if (variant === 'deleted ledger') assert.equal(after.ledger, null, 'the ledger was not silently reset')
    }
    assert.deepEqual((await h.state()).receipts, [])
  })
}

await scenario('other tab retired it first: this tab adopts the committed retirement, stops its audio, and the receipt goes out', async h => {
  const published = await playOnPage(h)
  const w = await withdrawAndSettle(h, published)
  const other = await h.context.newPage()
  await other.goto(`${base}/tests/withdrawal-io-fixture.html`); await other.waitForFunction(() => window.fixtureReady)
  await other.evaluate(async ({ route, enrollment, secret }) => {
    const store = await window.IndexedDbWithdrawalStore.open(indexedDB, route, enrollment, 'wd-web-test')
    const epoch = new window.CredentialEpoch('tab2', async () => secret)
    const transport = new window.AuthenticatedWithdrawalTransport(window.withdrawalBearerRequest('https://authority.test/v1/withdrawal', 'https://authority.test', epoch))
    await new window.WithdrawalAuthority(route, enrollment, transport, store).refresh() // tab 2 commits the retirement first
    store.close()
  }, { route: h.producer.route, enrollment: h.producer.enrollment, secret: h.secret })
  assert.equal((await h.audio()).paused, false, 'tab 1 has not heard about it yet and is still sounding')
  assert.equal((await h.peek()).ledger.retired.includes(published.generation), true, 'the retirement is committed')
  await h.refresh()
  await until(async () => (await h.peek()).receipts[0]?.state === 'acked', 'tab 1 fenced, stopped, released and sent', 15000)
  const audio = await h.audio()
  assert.equal(audio.paused, true); assert.equal(audio.readyState, 0)
  assert.deepEqual((await h.peek()).tokens, [])
  assert.equal(h.receiptPosts().length, 1)
  assert.equal(h.receiptPosts()[0].body.toString('utf8'), JSON.stringify(receiptBody(h.producer, w)))
})

await scenario('IDB corruption (deleted ledger, then restart): the page stays denied, nothing is reset, nothing is sent', async h => {
  const published = await playOnPage(h)
  h.net.receipt = 'offline'
  await withdrawAndSettle(h, published)
  await h.refresh()
  await until(async () => (await h.peek()).receipts.length === 1 && h.receiptPosts().length >= 1, 'pending reserved')
  const posts = h.receiptPosts().length
  h.net.receipt = 'pass'
  await h.page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('wd-web-test', 1)
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('ledgers', 'readwrite'), cur = tx.objectStore('ledgers').openCursor()
      cur.onsuccess = () => { const c = cur.result; if (!c) return; if (c.value?.ledger) c.delete(); c.continue() }
      tx.oncomplete = () => { db.close(); resolve() }; tx.onerror = () => reject(tx.error)
    }
  }))
  await h.page.reload()
  await h.ready(h.page)
  const report = await h.page.evaluate(() => window.fixtureDrain().then(r => r, e => ({ error: String(e) })))
  await sleep(600)
  assert.ok(report.error || typeof report.denied === 'string', 'drain denies')
  assert.equal(h.receiptPosts().length, posts, 'nothing sent from a store that lost its ledger')
  assert.equal(await h.page.evaluate(k => window.fixtureAllows(k), published.key), false, 'no generation is admitted')
  const after = await h.peek()
  assert.equal(after.ledger, null, 'the ledger was not recreated from the snapshot'); assert.deepEqual(after.receipts.map(r => r.state), ['pending'])
  assert.deepEqual((await h.state()).receipts, [])
})

await scenario('cross-tab: another tab holding an output token blocks the receipt until it releases', async h => {
  h.net.object = gate()
  const published = await h.publish()
  await h.refresh()
  pushOffered(published.key)
  await until(() => h.net.objects.some(o => o.held), 'download gated so this tab never plays')
  const grant = await h.page.evaluate(k => window.fixtureGrant(k), published.key)
  const other = await h.context.newPage()
  await other.goto(`${base}/tests/withdrawal-io-fixture.html`); await other.waitForFunction(() => window.fixtureReady)
  await other.evaluate(async ({ grant, route, enrollment }) => {
    window.__store = await window.IndexedDbWithdrawalStore.open(indexedDB, route, enrollment, 'wd-web-test')
    window.__token = await window.__store.acquire(grant)
  }, { grant, route: h.producer.route, enrollment: h.producer.enrollment })
  await withdrawAndSettle(h, published)
  await h.refresh(); await sleep(500)
  assert.equal(h.receiptPosts().length, 0, "another tab's live token blocks this tab's receipt")
  assert.deepEqual((await h.peek()).receipts, [])
  await other.evaluate(async ({ generation }) => { await window.__store.release(window.__token, generation); window.__store.close() }, { generation: published.generation })
  h.net.object.open(); h.net.object = null
  await h.refresh()
  await until(async () => (await h.peek()).receipts[0]?.state === 'acked', 'receipt accepted once the other tab released')
  assert.equal(h.receiptPosts().length, 1)
})

console.log('web receipt browser scenarios complete')
await browser.close(); server.close()
setTimeout(() => process.exit(0), 100)
