import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { pathToFileURL } from 'node:url'
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
const dist = resolve(process.env.PAD_TEST_DIST)
const server = createServer(async (req, res) => {
  try {
    const path = resolve(dist, '.' + new URL(req.url, 'http://fixture').pathname)
    if (!path.startsWith(dist + '/')) return res.writeHead(403).end()
    const bytes = await readFile(path)
    res.writeHead(200, { 'content-type': extname(path) === '.js' ? 'text/javascript' : 'text/html' }).end(bytes)
  } catch { res.writeHead(404).end() }
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
try {
  const context = await browser.newContext(), page = await context.newPage()
  await page.goto(`http://127.0.0.1:${server.address().port}/tests/withdrawal-io-fixture.html`)
  await page.waitForFunction(() => window.fixtureReady)
  const result = await page.evaluate(async () => {
    const { IndexedDbWithdrawalStore: Store, AuthenticatedWithdrawalTransport: Transport, withdrawalBearerRequest: bearerRequest } = window
    const ledger = (revision, wire) => ({ revision, wire, active: {}, known: {}, retired: [], requests: {}, observed: [] })
    const a = await Store.open(indexedDB, 'car', 'one'), b = await Store.open(indexedDB, 'car', 'two')
    await a.save(ledger(2, 'two')); await b.save(ledger(1, 'other'))
    let staleRejected = false, conflictRejected = false
    try { await a.save(ledger(1, 'one')) } catch { staleRejected = true }
    try { await a.save(ledger(2, 'different')) } catch { conflictRejected = true }
    a.close(); b.close()
    const reopened = await Store.open(indexedDB, 'car', 'one'), other = await Store.open(indexedDB, 'car', 'two')
    const first = await reopened.load(), second = await other.load()
    reopened.close(); other.close()
    let sent
    const req = bearerRequest('https://authority.invalid/v1/withdrawal', 'https://authority.invalid', async () => 'synthetic', async (url, init) => {
      sent = { url, method: init.method, headers: init.headers, credentials: init.credentials, redirect: init.redirect }
      return new Response('{"ok":true}', { status: 200 })
    })
    const response = await new Transport(req).snapshot()
    let wrongEndpoint = false, emptyCredential = false, failed = false, oversize = false
    try {
      const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); controller.enqueue(new Uint8Array(1)); controller.close() } })
      await new Transport(async () => new Response(body, { status: 200 })).snapshot()
    } catch { oversize = true }
    try { bearerRequest('https://other.invalid/v1/withdrawal', 'https://authority.invalid', async () => 'x') } catch { wrongEndpoint = true }
    try { await bearerRequest('https://authority.invalid/v1/withdrawal', 'https://authority.invalid', async () => '')('GET') } catch { emptyCredential = true }
    try { await new Transport(async () => new Response('', { status: 503 })).snapshot() } catch { failed = true }
    return { staleRejected, conflictRejected, first, second, sent, response: new TextDecoder().decode(response), wrongEndpoint, emptyCredential, failed, oversize }
  })
  assert.equal(result.staleRejected, true); assert.equal(result.conflictRejected, true)
  assert.equal(result.first.revision, 2); assert.equal(result.second.wire, 'other')
  assert.deepEqual(result.sent, { url: 'https://authority.invalid/v1/withdrawal', method: 'GET', headers: { Authorization: 'Bearer synthetic' }, credentials: 'omit', redirect: 'error' })
  assert.equal(result.response, '{"ok":true}'); assert.equal(result.wrongEndpoint, true); assert.equal(result.emptyCredential, true); assert.equal(result.failed, true); assert.equal(result.oversize, true)
  console.log('PASS IndexedDB scope, committed restart, stale/conflicting writes; opt-in authenticated request and refusal')
  const leaseProof = await page.evaluate(async () => {
    const { IndexedDbWithdrawalStore: Store, WithdrawalAuthority: Authority } = window
    const a = await Store.open(indexedDB, 'car', 'lease-test'), b = await Store.open(indexedDB, 'car', 'lease-test')
    const active = { channel: 'replies', key: 'replies/test.ogg', generation: 'g1', sha256: 'a'.repeat(64), size: 3, published_at: '2026-12-17T03:00:00.123Z' }
    let snapshot = { version: 'earshot-withdrawal.v1', route_id: 'car', enrollment_id: 'lease-test', revision: 1, active: [active], withdrawals: [] }
    const auth = new Authority('car', 'lease-test', { snapshot: async () => new TextEncoder().encode(JSON.stringify(snapshot)), receipt: async () => { throw Error('unused') } }, a)
    await auth.refresh()
    const grant = auth.grant(active.key)
    const [one, two] = await Promise.all([a.acquire(grant), b.acquire(grant)])
    const request = { request_id: 'r1', channel: active.channel, key: active.key, generation: active.generation }
    snapshot = { ...snapshot, revision: 2, active: [], withdrawals: [request] }
    await auth.refresh()
    const blockedBoth = await a.reserveReceipt(request) === null
    await a.release(one, 'g1')
    const blockedOther = await a.reserveReceipt(request) === null
    let wrongRelease = false, staleAdmission = false
    try { await a.release(two, 'other') } catch { wrongRelease = true }
    try { await b.acquire(grant) } catch { staleAdmission = true }
    a.close(); b.close()
    const reopened = await Store.open(indexedDB, 'car', 'lease-test')
    const blockedOrphan = await reopened.reserveReceipt(request) === null
    await reopened.release(two, 'g1')
    const receipt = JSON.parse(new TextDecoder().decode(await reopened.reserveReceipt(request)))
    const unseen = await reopened.reserveReceipt({ ...request, request_id: 'unknown' }) === null
    reopened.close()
    return { blockedBoth, blockedOther, wrongRelease, staleAdmission, blockedOrphan, receipt, unseen }
  })
  assert.equal(leaseProof.blockedBoth, true); assert.equal(leaseProof.blockedOther, true)
  assert.equal(leaseProof.wrongRelease, true); assert.equal(leaseProof.staleAdmission, true); assert.equal(leaseProof.blockedOrphan, true)
  assert.equal(leaseProof.receipt.generation, 'g1'); assert.equal(leaseProof.receipt.request_id, 'r1'); assert.equal(leaseProof.unseen, true)
  console.log('PASS cross-connection exact token journal, durable orphan hold and retired observed receipt reservation')
  await context.close()
} finally { await browser.close(); await new Promise(done => server.close(done)) }
