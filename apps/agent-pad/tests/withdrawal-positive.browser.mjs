// Real bundled Pad, synthetic loopback transport; no live bucket or audio hardware.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
const dist = resolve(process.env.PAD_TEST_DIST)
const bytes = Buffer.alloc(44 + 16000 * 2 * 10)
bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34)
bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40)
const sha = createHash('sha256').update(bytes).digest('hex')
const stamp = new Date().toISOString(), day = stamp.slice(0, 10).replaceAll('-', '/'), time = stamp.slice(11, 19).replaceAll(':', '')
const key = `replies/${day}/${time}Z-alpha-f753985b-d3fb-5836-9db4-f9fb8e7dbe6b.ogg`
const memoInput = `inbox/alpha/${day}/${time}Z.ogg`
const namespace = Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex')
const uuid = createHash('sha1').update(namespace).update(`s3://holocene-auto/${memoInput}`).digest().subarray(0, 16)
uuid[6] = (uuid[6] & 15) | 0x50; uuid[8] = (uuid[8] & 63) | 0x80
const hex = uuid.toString('hex'), memo = `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`
const progressKey = `progress/${day}/${memo}-1.ogg`
const active = { channel: 'replies', key, generation: 'g1', sha256: sha, size: bytes.length, published_at: stamp }
let snapshot = { version: 'earshot-withdrawal.v1', route_id: 'car', enrollment_id: 'epoch1', revision: 1, active: [active], withdrawals: [] }
let delayDownload = false, pendingDownload, failSnapshot = false, delaySnapshot = false, pendingSnapshot
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://fixture').pathname
    if (pathname === '/fixture-snapshot') {
      const captured = JSON.stringify(snapshot)
      if (delaySnapshot) await new Promise(r => { pendingSnapshot = r })
      return res.writeHead(failSnapshot ? 503 : 200, { 'content-type': 'application/json' }).end(captured)
    }
    if (pathname === '/seed.html') return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>')
    const path = resolve(dist, '.' + pathname)
    if (!path.startsWith(dist + '/')) return res.writeHead(403).end()
    const body = await readFile(path)
    res.writeHead(200, { 'content-type': extname(path) === '.js' ? 'text/javascript' : 'text/html' }).end(body)
  } catch { res.writeHead(404).end() }
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
try {
  for (const mode of (process.env.PAD_TEST_MODE ? [process.env.PAD_TEST_MODE] : ['browser', 'native', 'bad-bytes', 'bad-list', 'inflight', 'chunks', 'progress', 'unrelated', 'failure', 'native-failure', 'progress-failure', 'hung-browser', 'hung-native', 'refresh-race', 'aged-chunk', 'gate-phone', 'gate-car', 'gate-call', 'gate-unavailable', 'gate-withdrawn', 'gate-pending'])) {
    const progress = mode === 'progress' || mode === 'progress-failure'
    const gateRace = mode.startsWith('gate-')
    const isChunk = mode === 'chunks' || gateRace
    const native = ['native', 'chunks', 'native-failure', 'hung-native'].includes(mode) || progress || gateRace
    const chunk = key.replace(/\.ogg$/, '-c01of02.opus')
    const currentKey = isChunk ? chunk : progress ? progressKey : key
    const currentActive = { ...active, key: currentKey, channel: progress ? 'progress' : 'replies' }
    delayDownload = mode === 'inflight' || mode === 'refresh-race' || gateRace; pendingDownload = undefined; failSnapshot = false; delaySnapshot = false; pendingSnapshot = undefined
    let pendingClaim
    const other = { ...active, key: `replies/${day}/${time}Z-alpha-other.ogg`, generation: 'g2' }
    snapshot = { ...snapshot, revision: 1, active: mode === 'unrelated' ? [currentActive, other] : mode === 'aged-chunk' ? [{ ...active, key: chunk }, { ...active, key: other.key, generation: 'g2' }] : [currentActive], withdrawals: [] }
    let showLater = false, listCount = 0
    const context = await browser.newContext(), page = await context.newPage()
    const errors = []; page.on('pageerror', e => errors.push(e.message))
    await page.route('**/*', async route => {
      const u = new URL(route.request().url())
      if (u.pathname === '/roster/roster.json') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ agents: [{ id: 'alpha', name: 'Alpha', color: '#4f8cff' }] }) })
      if (u.pathname === '/upload/claim') {
        if (gateRace) {
          await new Promise(r => { pendingClaim = r })
          if (mode === 'gate-unavailable') return route.fulfill({ status: 503, body: '{}' })
          const answer = mode === 'gate-phone' ? { ok: false, owner: 'phone' } : mode === 'gate-call' ? { ok: false, on_call: true } : { ok: true }
          return route.fulfill({ contentType: 'application/json', body: JSON.stringify(answer) })
        }
        return route.fulfill({ contentType: 'application/json', body: '{"ok":true}' })
      }
      if (progress && u.pathname === `/upload/${memoInput}`) return route.fulfill({ status: 200, body: '{}' })
      if (u.pathname.startsWith('/upload') || u.pathname.startsWith('/api')) return route.fulfill({ status: 503, body: '{}' })
      if (u.origin !== base) {
        if (u.searchParams.has('list-type')) {
          const show = !progress || (u.searchParams.get('prefix') || '').startsWith('progress/')
          listCount++
          const listed = mode === 'aged-chunk' ? (showLater ? [chunk, other.key] : [chunk]) : show ? [currentKey] : []
          return route.fulfill({ contentType: 'application/xml', body: `<ListBucketResult><IsTruncated>false</IsTruncated>${listed.map(k => `<Contents><Key>${k}</Key><Size>${bytes.length + (mode === 'bad-list' ? 1 : 0)}</Size><LastModified>${stamp}</LastModified></Contents>`).join('')}</ListBucketResult>` })
        }
        if (progress && u.pathname.includes('/status/')) return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ memo_id: memo, stage: 'working', spoken_seq: 1, progress_seq: 1 }) })
        if (delayDownload) await new Promise(r => { pendingDownload = r })
        return route.fulfill({ body: mode === 'bad-bytes' ? Buffer.alloc(bytes.length, 120) : bytes })
      }
      return route.continue()
    })
    await page.addInitScript(({ native, chunks }) => {
      window.__clockOffset = 0
      const now = Date.now; Date.now = () => now() + window.__clockOffset
      localStorage.setItem('agentpad.lastDoneReply', 'replies/2020/01/01/000000Z-alpha-old.ogg')
      localStorage.setItem('agentpad.replies', 'all')
      window.__audio = []; window.__offers = []; window.__native = []; window.__hostAudio = { active: null, queued: [] }
      HTMLMediaElement.prototype.play = function () { window.__audio.push(['play', this.src]); if (this.src.startsWith('data:')) setTimeout(() => this.dispatchEvent(new Event('ended')), 0); return Promise.resolve() }
      HTMLMediaElement.prototype.pause = function () { window.__audio.push(['pause', this.src]) }
      if (native) window.HoloceneNative = {
        hostState: () => JSON.stringify({ driving: false }), getPref: k => localStorage.getItem(k) || '', setPref: (k,v) => { localStorage.setItem(k,v); return true }, padEvent: () => {},
        playReply: (...args) => window.__offers.push(args), stopReply: () => window.__native.push('stop'),
        ...(chunks ? { playReplyChunk: (...args) => window.__offers.push(args) } : {}),
        speechEcho: () => {}, speechProgress: (...args) => { window.__offers.push(args); window.__hostAudio.active = JSON.parse(args[4]).generation_id }, speechMemoFinal: id => window.__native.push(['final', id]),
        invalidateWithdrawalAuthority: () => { window.__native.push('invalidate'); window.__hostAudio.active = null; window.__hostAudio.queued = [] },
        setWithdrawalSnapshot: raw => window.__native.push(['snapshot', JSON.parse(raw)]), revokeGenerations: raw => window.__native.push(['revoke', JSON.parse(raw)])
      }
    }, { native, chunks: isChunk })
    if (progress) {
      await page.goto(base + '/seed.html')
      await page.evaluate(memoInput => new Promise((resolve, reject) => {
        const req = indexedDB.open('agentpad', 1)
        req.onupgradeneeded = () => req.result.createObjectStore('uploads', { keyPath: 'key' })
        req.onerror = () => reject(req.error)
        req.onsuccess = () => {
          const tx = req.result.transaction('uploads', 'readwrite')
          tx.objectStore('uploads').put({ key: memoInput, agentName: 'Alpha', blob: new Blob(['synthetic recording']), attempts: 0, at: Date.now() })
          tx.oncomplete = () => { req.result.close(); resolve() }; tx.onerror = () => reject(tx.error)
        }
      }), memoInput)
    }
    await page.goto(base + '/tests/withdrawal-fixture.html')
    await page.waitForSelector('.tile')
    if (gateRace) {
      const deadline = Date.now() + 8000
      while ((!pendingDownload || !pendingClaim) && Date.now() < deadline) await new Promise(r => setTimeout(r, 20))
      assert.ok(pendingDownload && pendingClaim, 'chunk download and ownership request both blocked')
      delayDownload = false; pendingDownload(); await page.waitForTimeout(150)
      if (mode === 'gate-withdrawn') {
        snapshot = { ...snapshot, revision: 2, active: [], withdrawals: [{ request_id: 'r1', channel: 'replies', key: chunk, generation: 'g1' }] }
        await page.evaluate(() => window.fixtureRefresh())
        pendingClaim()
      } else {
        delaySnapshot = true
        await page.evaluate(() => { window.raceRefresh = window.fixtureRefresh() })
        while (!pendingSnapshot && Date.now() < deadline) await new Promise(r => setTimeout(r, 20))
        assert.ok(pendingSnapshot, 'unchanged refresh blocked')
        if (mode !== 'gate-pending') { pendingClaim(); await page.waitForTimeout(150) }
        assert.equal(await page.evaluate(() => window.__offers.length), 0, 'no offer during pending refresh')
        delaySnapshot = false; pendingSnapshot(); await page.evaluate(() => window.raceRefresh)
        if (mode === 'gate-pending') { await page.waitForTimeout(150); pendingClaim() }
      }
      if (mode === 'gate-car' || mode === 'gate-pending') {
        await page.waitForFunction(() => window.__offers.length === 1, null, { timeout: 5000 })
        const offer = (await page.evaluate(() => window.__offers))[0]
        assert.equal(JSON.parse(offer[5]).generation_id, 'g1')
      } else {
        await page.waitForTimeout(800)
        assert.equal(await page.evaluate(() => window.__offers.length), 0, `${mode} must not offer a chunk`)
      }
      assert.deepEqual(errors, []); await context.close(); console.log(`PASS ${mode} ownership/refresh race`); continue
    }
    if (mode === 'aged-chunk') {
      const until = Date.now() + 8000
      while (!listCount && Date.now() < until) await new Promise(r => setTimeout(r, 20))
      assert.ok(listCount); await page.waitForTimeout(300)
      assert.equal(await page.evaluate(() => window.__audio.filter(x => x[0] === 'play' && x[1].startsWith('blob:')).length), 0)
      await page.evaluate(() => { window.__clockOffset = 181000 })
      showLater = true
      await page.evaluate(() => window.fixtureRefresh())
      await page.waitForFunction(() => window.__audio.some(x => x[0] === 'play' && x[1].startsWith('blob:')), null, { timeout: 10000 })
      assert.deepEqual(errors, []); await context.close(); console.log('PASS aged chunk-only head does not block later full reply'); continue
    }
    if (mode === 'refresh-race') {
      const deadline = Date.now() + 10000
      while (!pendingDownload && Date.now() < deadline) await new Promise(r => setTimeout(r, 20))
      assert.ok(pendingDownload)
      delaySnapshot = true
      await page.evaluate(() => { window.raceRefresh = window.fixtureRefresh() })
      while (!pendingSnapshot && Date.now() < deadline) await new Promise(r => setTimeout(r, 20))
      assert.ok(pendingSnapshot)
      delayDownload = false; pendingDownload(); await page.waitForTimeout(300)
      assert.equal(await page.evaluate(() => window.__audio.filter(x => x[0] === 'play' && x[1].startsWith('blob:')).length), 0)
      delaySnapshot = false; pendingSnapshot(); await page.evaluate(() => window.raceRefresh)
      await page.waitForFunction(() => window.__audio.some(x => x[0] === 'play' && x[1].startsWith('blob:')), null, { timeout: 10000 })
      assert.deepEqual(errors, []); await context.close(); console.log('PASS unchanged refresh crossing download retries reply'); continue
    }
    if (mode === 'inflight') {
      const deadline = Date.now() + 10000
      while (!pendingDownload && Date.now() < deadline) await new Promise(r => setTimeout(r, 50))
      assert.ok(pendingDownload, 'download reached the blocked transport')
      snapshot = { ...snapshot, revision: 2, active: [], withdrawals: [{ request_id: 'r1', channel: 'replies', key, generation: 'g1' }] }
      await page.evaluate(() => window.fixtureRefresh())
      pendingDownload()
      await page.waitForTimeout(500)
      assert.equal(await page.evaluate(() => window.__audio.filter(x => x[0] === 'play' && x[1].startsWith('blob:')).length), 0)
      assert.deepEqual(errors, [])
      await context.close(); console.log('PASS withdrawal during download fences actual browser playback'); continue
    }
    if (mode === 'bad-list' || mode === 'bad-bytes') {
      await page.waitForTimeout(1200)
      assert.equal(await page.evaluate(() => window.__audio.filter(x => x[0] === 'play' && x[1].startsWith('blob:')).length), 0)
      assert.deepEqual(errors, [])
      await context.close(); console.log(`PASS ${mode} prevents actual browser playback`); continue
    }
    if (native) await page.waitForFunction(() => window.__offers.length === 1, null, { timeout: 10000 })
    else await page.waitForFunction(() => window.__audio.some(x => x[0] === 'play' && x[1].startsWith('blob:')), null, { timeout: 10000 })
    if (native) {
      const offer = (await page.evaluate(() => window.__offers))[0]
      const permit = JSON.parse(offer[mode === 'chunks' ? 5 : progress ? 4 : 3])
      const offeredBytes = Buffer.from(offer[mode === 'chunks' ? 3 : progress ? 2 : 1], 'base64')
      assert.equal(createHash('sha256').update(offeredBytes).digest('hex'), sha)
      assert.equal(offeredBytes.length, bytes.length)
      assert.deepEqual(permit, { generation_id: 'g1', key: currentKey, sha256: sha, size: bytes.length, route_id: 'car', enrollment_id: 'epoch1', revision: 1 })
    }
    if (mode === 'hung-browser' || mode === 'hung-native') {
      delaySnapshot = true
      await page.evaluate(() => { window.timeoutResult = window.fixtureRefresh().then(() => 'resolved', () => 'rejected') })
      const end = Date.now() + 1000
      while (!pendingSnapshot && Date.now() < end) await new Promise(r => setTimeout(r, 20))
      assert.ok(pendingSnapshot)
      assert.equal(await page.evaluate(() => window.timeoutResult), 'rejected')
      if (native) assert.ok((await page.evaluate(() => window.__native)).includes('invalidate'))
      else assert.ok((await page.evaluate(() => window.__audio)).some(x => x[0] === 'pause' && x[1].startsWith('blob:')))
      const offers = await page.evaluate(() => window.__offers.length)
      const plays = await page.evaluate(() => window.__audio.filter(x => x[0] === 'play' && x[1].startsWith('blob:')).length)
      delaySnapshot = false; pendingSnapshot(); await page.waitForTimeout(400)
      assert.equal(await page.evaluate(() => window.__offers.length), offers, 'late snapshot must not revive native audio')
      assert.equal(await page.evaluate(() => window.__audio.filter(x => x[0] === 'play' && x[1].startsWith('blob:')).length), plays, 'late snapshot must not revive browser audio')
      assert.equal(await page.evaluate(k => window.fixtureAllows(k), currentKey), false, 'late snapshot cannot grant admission')
      assert.deepEqual(errors, []); await context.close(); console.log(`PASS ${mode} timeout fences active audio and late response`); continue
    }
    if (mode === 'progress-failure') await page.evaluate(() => { window.__hostAudio.queued.push('other-progress') })
    const before = await page.evaluate(() => ({ audio: window.__audio.length, native: window.__native.length, offers: window.__offers.length, hostAudio: structuredClone(window.__hostAudio) }))
    await page.evaluate(async () => { await window.fixtureRefresh(); await window.fixtureRefresh() })
    const after = await page.evaluate(() => ({ audio: window.__audio.length, native: window.__native, offers: window.__offers.length, hostAudio: structuredClone(window.__hostAudio) }))
    assert.deepEqual(after.hostAudio, before.hostAudio, 'unchanged snapshots preserve active and queued host progress')
    assert.equal(after.audio, before.audio, 'identical snapshots must not pause or restart browser audio')
    assert.equal(after.offers, before.offers, 'identical snapshots must not reoffer audio')
    assert.equal(after.native.slice(before.native).filter(x => x === 'stop' || x === 'invalidate' || Array.isArray(x) && x[0] === 'revoke').length, 0)
    if (mode === 'failure' || mode === 'native-failure' || mode === 'progress-failure') {
      if (progress) assert.deepEqual(before.hostAudio, { active: 'g1', queued: ['other-progress'] })
      failSnapshot = true
      assert.equal(await page.evaluate(async () => { try { await window.fixtureRefresh(); return false } catch { return true } }), true)
      if (native) {
        const host = await page.evaluate(() => ({ calls: window.__native, audio: window.__hostAudio }))
        assert.ok(host.calls.includes('invalidate')); assert.ok(host.calls.includes('stop'))
        if (progress) assert.deepEqual(host.audio, { active: null, queued: [] })
      }
      else assert.ok((await page.evaluate(() => window.__audio)).some(x => x[0] === 'pause' && x[1].startsWith('blob:')))
      assert.deepEqual(errors, []); await context.close(); console.log(`PASS ${mode} authority failure interrupts playback`); continue
    }
    if (mode === 'unrelated') {
      snapshot = { ...snapshot, revision: 2, active: [currentActive], withdrawals: [{ request_id: 'r2', channel: 'replies', key: other.key, generation: 'g2' }] }
      await page.evaluate(() => window.fixtureRefresh())
      assert.equal(await page.evaluate(() => window.__audio.length), before.audio, 'unrelated withdrawal must not interrupt playback')
      assert.deepEqual(await page.evaluate(() => window.fixtureEvents.at(-1).generations), ['g2'])
    }
    snapshot = { ...snapshot, revision: mode === 'unrelated' ? 3 : 2, active: [], withdrawals: [{ request_id: 'r1', channel: currentActive.channel, key: currentKey, generation: 'g1' }] }
    await page.evaluate(() => window.fixtureRefresh())
    if (native) {
      const calls = await page.evaluate(() => window.__native)
      assert.ok(calls.some(x => Array.isArray(x) && x[0] === 'revoke' && x[1][0] === 'g1'))
      if (mode === 'progress') assert.ok(calls.some(x => Array.isArray(x) && x[0] === 'final' && x[1] === memo))
    } else {
      const events = await page.evaluate(() => window.__audio)
      assert.ok(events.some(x => x[0] === 'pause' && x[1].startsWith('blob:')), JSON.stringify({ events, errors, fences: await page.evaluate(() => window.fixtureEvents) }))
    }
    assert.deepEqual(errors, [])
    await context.close()
    console.log(`PASS ${mode}: allowed, identical refreshes preserved playback, withdrawal interrupted`)
  }
} finally { await browser.close(); await new Promise(done => server.close(done)) }
