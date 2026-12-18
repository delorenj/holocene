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
    let wrongEndpoint = false, emptyCredential = false, failed = false
    try { bearerRequest('https://other.invalid/v1/withdrawal', 'https://authority.invalid', async () => 'x') } catch { wrongEndpoint = true }
    try { await bearerRequest('https://authority.invalid/v1/withdrawal', 'https://authority.invalid', async () => '')('GET') } catch { emptyCredential = true }
    try { await new Transport(async () => new Response('', { status: 503 })).snapshot() } catch { failed = true }
    return { staleRejected, conflictRejected, first, second, sent, response: new TextDecoder().decode(response), wrongEndpoint, emptyCredential, failed }
  })
  assert.equal(result.staleRejected, true); assert.equal(result.conflictRejected, true)
  assert.equal(result.first.revision, 2); assert.equal(result.second.wire, 'other')
  assert.deepEqual(result.sent, { url: 'https://authority.invalid/v1/withdrawal', method: 'GET', headers: { Authorization: 'Bearer synthetic' }, credentials: 'omit', redirect: 'error' })
  assert.equal(result.response, '{"ok":true}'); assert.equal(result.wrongEndpoint, true); assert.equal(result.emptyCredential, true); assert.equal(result.failed, true)
  console.log('PASS IndexedDB scope, committed restart, stale/conflicting writes; opt-in authenticated request and refusal')
  await context.close()
} finally { await browser.close(); await new Promise(done => server.close(done)) }
