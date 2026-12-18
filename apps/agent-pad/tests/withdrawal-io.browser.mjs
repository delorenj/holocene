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
    const { CredentialEpoch: Epoch } = window
    const epoch = new Epoch('io', async () => 'synthetic')
    const req = bearerRequest('https://authority.invalid/v1/withdrawal', 'https://authority.invalid', epoch, async (url, init) => {
      sent = { url, method: init.method, headers: init.headers, credentials: init.credentials, redirect: init.redirect, signal: init.signal instanceof AbortSignal }
      return new Response('{"ok":true}', { status: 200 })
    })
    const response = await new Transport(req).snapshot()
    let wrongEndpoint = false, emptyCredential = false, failed = false, oversize = false, bareCallback = false, noLease = false
    const lease = () => ({ signal: new AbortController().signal, current: () => true, release() {}, abort() {} })
    try {
      const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); controller.enqueue(new Uint8Array(1)); controller.close() } })
      await new Transport(async () => ({ response: new Response(body, { status: 200 }), lease: lease() })).snapshot()
    } catch { oversize = true }
    try { bearerRequest('https://other.invalid/v1/withdrawal', 'https://authority.invalid', epoch) } catch { wrongEndpoint = true }
    try { await bearerRequest('https://authority.invalid/v1/withdrawal', 'https://authority.invalid', new Epoch('empty', async () => ''))('GET') } catch { emptyCredential = true }
    try { bearerRequest('https://authority.invalid/v1/withdrawal', 'https://authority.invalid', async () => 'synthetic') } catch { bareCallback = true }
    try { await new Transport(async () => ({ response: new Response('{}', { status: 200 }) })).snapshot() } catch { noLease = true }
    try { await new Transport(async () => ({ response: new Response('', { status: 503 }), lease: lease() })).snapshot() } catch { failed = true }
    return { staleRejected, conflictRejected, first, second, sent, response: new TextDecoder().decode(response), wrongEndpoint, emptyCredential, failed, oversize, bareCallback, noLease }
  })
  assert.equal(result.staleRejected, true); assert.equal(result.conflictRejected, true)
  assert.equal(result.first.revision, 2); assert.equal(result.second.wire, 'other')
  assert.deepEqual(result.sent, { url: 'https://authority.invalid/v1/withdrawal', method: 'GET', headers: { Authorization: 'Bearer synthetic' }, credentials: 'omit', redirect: 'error', signal: true })
  assert.equal(result.response, '{"ok":true}'); assert.equal(result.wrongEndpoint, true); assert.equal(result.emptyCredential, true); assert.equal(result.failed, true); assert.equal(result.oversize, true)
  assert.equal(result.bareCallback, true, 'a bare credential callback is not a credential epoch'); assert.equal(result.noLease, true, 'a response without its lease is refused')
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
  const receiptProof = await page.evaluate(async () => {
    const { IndexedDbWithdrawalStore: Store, WithdrawalAuthority: Authority } = window
    const scope = 'receipt-test'
    const store = await Store.open(indexedDB, 'car', scope)
    const active = { channel: 'replies', key: 'replies/r.ogg', generation: 'g1', sha256: 'b'.repeat(64), size: 3, published_at: '2026-12-17T03:00:00.123Z' }
    const wire = { version: 'earshot-withdrawal.v1', route_id: 'car', enrollment_id: scope }
    let snapshot = { ...wire, revision: 1, active: [active], withdrawals: [] }
    const auth = new Authority('car', scope, { snapshot: async () => new TextEncoder().encode(JSON.stringify(snapshot)), receipt: async () => { throw Error('unused') } }, store)
    const request = { request_id: 'r1', channel: 'replies', key: active.key, generation: 'g1' }
    // withdrawn in the very first snapshot this enrollment reads: never observed active
    snapshot = { ...wire, revision: 1, active: [], withdrawals: [request] }
    await auth.refresh()
    const neverObserved = await store.reserveReceipt(request) === null
    snapshot = { ...wire, revision: 2, active: [{ ...active, generation: 'g2', key: 'replies/s.ogg' }], withdrawals: [request] }
    await auth.refresh()
    const request2 = { request_id: 'r2', channel: 'replies', key: 'replies/s.ogg', generation: 'g2' }
    const stillActive = await store.reserveReceipt(request2) === null
    snapshot = { ...wire, revision: 3, active: [], withdrawals: [request, request2] }
    await auth.refresh()
    const body = new TextDecoder().decode(await store.reserveReceipt(request2))
    const again = new TextDecoder().decode(await store.reserveReceipt(request2))
    const pending = (await store.receipts()).map(r => r.state)
    const receipt = JSON.parse(body)
    const refusals = []
    for (const echo of [{ ...receipt, result: 'pending' }, { ...receipt, extra: 'x' }, { ...receipt, generation: 'g9' }, null, 'x', []]) { try { await store.ackReceipt(receipt, echo); refusals.push(false) } catch { refusals.push(true) } }
    let unreserved = false
    try { await store.ackReceipt({ ...receipt, request_id: 'never' }, { ...receipt, request_id: 'never' }) } catch { unreserved = true }
    await store.ackReceipt(receipt, JSON.parse(body))
    await store.ackReceipt(receipt, JSON.parse(body))
    const acked = (await store.receipts()).map(r => r.state)
    const downgraded = await store.reserveReceipt(request2) === null
    const afterAck = (await store.receipts()).map(r => r.state)
    // a later same-name enrollment never sees this one
    const other = await Store.open(indexedDB, 'car', 'receipt-other')
    const otherReceipts = await other.receipts()
    store.close(); other.close()
    return { neverObserved, stillActive, body, again, pending, refusals, unreserved, acked, downgraded, afterAck, otherReceipts }
  })
  assert.equal(receiptProof.neverObserved, true, 'a generation never seen active gets no receipt'); assert.equal(receiptProof.stillActive, true, 'an active generation gets no receipt')
  assert.equal(receiptProof.body, JSON.stringify({ version: 'earshot-withdrawal.v1', route_id: 'car', enrollment_id: 'receipt-test', request_id: 'r2', channel: 'replies', key: 'replies/s.ogg', generation: 'g2', result: 'withdrawn' }))
  assert.equal(receiptProof.again, receiptProof.body, 'the reserved identity is resent byte-identically'); assert.deepEqual(receiptProof.pending, ['pending'])
  assert.deepEqual(receiptProof.refusals, [true, true, true, true, true, true], 'only the exact echo acknowledges'); assert.equal(receiptProof.unreserved, true)
  assert.deepEqual(receiptProof.acked, ['acked']); assert.equal(receiptProof.downgraded, true, 'an acked receipt is never reserved again'); assert.deepEqual(receiptProof.afterAck, ['acked']); assert.deepEqual(receiptProof.otherReceipts, [])
  console.log('PASS receipt reservation: observed+retired only, byte-identical identity, strict ack, never downgraded, scope isolated')
  const integrity = await page.evaluate(async () => {
    const { IndexedDbWithdrawalStore: Store } = window
    const led = (revision, wire, observed) => ({ revision, wire, active: {}, known: {}, retired: [], requests: {}, observed })
    // A committed ledger only grows: a write from an older base conflicts even at the same revision and wire.
    const a = await Store.open(indexedDB, 'car', 'mono'), b = await Store.open(indexedDB, 'car', 'mono')
    await a.save(led(3, 'w3', ['g1', 'g2']))
    let staleSame = false, staleNewer = false
    try { await b.save(led(3, 'w3', ['g1'])) } catch { staleSame = true }
    try { await b.save(led(4, 'w4', ['g1'])) } catch { staleNewer = true }
    await b.save(led(4, 'w4', ['g1', 'g2', 'g3']))
    const kept = (await a.load()).observed
    a.close(); b.close()
    // No ledger is a fresh enrollment only while nothing else was recorded for it.
    const fresh = await Store.open(indexedDB, 'car', 'fresh')
    const freshLoad = await fresh.load()
    await new Promise((resolve, reject) => {
      const open = indexedDB.open('holocene-withdrawal-v1', 1)
      open.onsuccess = () => {
        const tx = open.result.transaction('ledgers', 'readwrite')
        tx.objectStore('ledgers').put({ route: 'car', enrollment: 'fresh', receipt: { request_id: 'r1' }, state: 'pending' }, JSON.stringify(['receipt', 'car', 'fresh', 'r1']))
        tx.oncomplete = () => { open.result.close(); resolve() }; tx.onerror = () => reject(tx.error)
      }
    })
    let lostRejected = false
    try { await fresh.load() } catch { lostRejected = true }
    const neighbour = await Store.open(indexedDB, 'car', 'neighbour')
    const neighbourLoad = await neighbour.load()
    fresh.close(); neighbour.close()
    return { staleSame, staleNewer, kept, freshLoad, lostRejected, neighbourLoad }
  })
  assert.equal(integrity.staleSame, true, 'a same-revision write from a stale base is refused'); assert.equal(integrity.staleNewer, true, 'and so is a newer one that drops an observation')
  assert.deepEqual(integrity.kept.sort(), ['g1', 'g2', 'g3'])
  assert.equal(integrity.freshLoad, null); assert.equal(integrity.lostRejected, true, 'a receipt without its ledger is corruption, not a fresh start'); assert.equal(integrity.neighbourLoad, null)
  console.log('PASS ledger stays monotone across stale writers; a lost ledger with history denies, a fresh enrollment starts empty')
  await context.close()
} finally { await browser.close(); await new Promise(done => server.close(done)) }
