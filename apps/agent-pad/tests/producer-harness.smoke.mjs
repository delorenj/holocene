// No-browser smoke for the real-producer harness. Drives the ACTUAL HOLOC-120 producer
// (services/inbox-watcher) through its wire and asserts the contract the Agent Pad consumes.
//
//   node apps/agent-pad/tests/producer-harness.smoke.mjs <abs services/inbox-watcher path>
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ProducerError, replyKey, startProducer, wavBytes } from './producer-harness.mjs'

const services = resolve(process.argv[2] ?? fileURLToPath(new URL('../../../services/inbox-watcher', import.meta.url)))
const VERSION = 'earshot-withdrawal.v1'
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const pass = (message) => console.log(`PASS ${message}`)
const producers = []
const watchdog = setTimeout(() => { console.error('FAIL smoke exceeded 90 s'); process.exit(1) }, 90_000)

async function start() {
  const producer = await startProducer({ services })
  producers.push(producer)
  return producer
}

async function wire(producer, method, secret, body) {
  const headers = secret === null ? {} : { authorization: 'Bearer ' + secret }
  const response = await fetch(producer.authorityUrl + '/v1/withdrawal', { method, headers, body })
  const raw = Buffer.from(await response.arrayBuffer())
  return { status: response.status, raw, headers: response.headers, json: () => JSON.parse(raw.toString('utf8')) }
}

const snapshot = async (producer, secret) => {
  const result = await wire(producer, 'GET', secret)
  assert.equal(result.status, 200, 'snapshot status')
  const snap = result.json()
  assertStrict(snap)
  return snap
}

function assertStrict(snap) {
  assert.deepEqual(Object.keys(snap), ['version', 'route_id', 'enrollment_id', 'revision', 'active', 'withdrawals'])
  assert.equal(snap.version, VERSION)
  assert.ok(Number.isSafeInteger(snap.revision) && snap.revision >= 0)
  for (const entry of snap.active) {
    assert.deepEqual(Object.keys(entry), ['channel', 'key', 'generation', 'sha256', 'size', 'published_at'])
    assert.match(entry.sha256, /^[0-9a-f]{64}$/)
    assert.match(entry.published_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
    assert.ok(Number.isSafeInteger(entry.size))
  }
  for (const entry of snap.withdrawals) assert.deepEqual(Object.keys(entry), ['request_id', 'channel', 'key', 'generation'])
}

function listEntries(xml) {
  return [...xml.matchAll(/<Contents><Key>([^<]*)<\/Key><LastModified>([^<]*)<\/LastModified>.*?<Size>(\d+)<\/Size>/g)]
    .map(([, key, lastModified, size]) => ({ key, lastModified, size: Number(size) }))
}

const receiptFor = (producer, withdrawal, enrollment = producer.enrollment) => ({
  version: VERSION, route_id: producer.route, enrollment_id: enrollment, request_id: withdrawal.request_id,
  channel: withdrawal.channel, key: withdrawal.key, generation: withdrawal.generation, result: 'withdrawn',
})
const post = (producer, secret, receipt) => wire(producer, 'POST', secret, JSON.stringify(receipt))

async function refused(promise, status, pattern) {
  try { await promise } catch (error) {
    assert.ok(error instanceof ProducerError, `expected ProducerError, got ${error}`)
    assert.equal(error.status, status, `status ${error.status} ${error.error}`)
    if (pattern) assert.match(error.error, pattern)
    return error
  }
  assert.fail(`expected a ${status} refusal`)
}

try {
  // ---- A: snapshot, publish, withdraw, receipt, same-key gate, wrong credential, revoke --------------------------
  const p = await start()
  assert.equal(p.route, 'car'); assert.equal(p.enrollment, 'epoch1')
  const { secret } = await p.credential()
  assert.match(secret, /^synthetic-[0-9a-f]{40}$/)
  pass('fixture ready: loopback authority + control, route car, enrollment epoch1, synthetic secret')

  const empty = await wire(p, 'GET', secret)
  assert.equal(empty.status, 200)
  assert.match(empty.headers.get('content-type'), /^application\/json/)
  assert.equal(empty.headers.get('cache-control'), 'no-store')
  assert.equal(empty.raw.toString(), JSON.stringify({ version: VERSION, route_id: 'car', enrollment_id: 'epoch1', revision: 0, active: [], withdrawals: [] }))
  pass('snapshot before any publish: strict v1, revision 0, active [] withdrawals [] (200, not an error)')

  const alphaKey = replyKey({ agent: 'alpha' }), betaKey = replyKey({ agent: 'beta', time: '000001Z' })
  const alpha = await p.publish({ key: alphaKey, wavSeconds: 1 })
  const beta = await p.publish({ key: betaKey, wavSeconds: 2, toneHz: 660, lastModified: '2026-12-18T00:00:01.250+00:00' })
  assert.equal(beta.published_at, '2026-12-18T00:00:01.250Z', 'explicit last_modified normalised to UTC ms Z')
  assert.match(alpha.published_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
  const wavs = [await p.objectBytes(alphaKey), await p.objectBytes(betaKey)]
  assert.deepEqual(wavs[0], wavBytes(1)); assert.equal(wavs[0].length, 44 + 32000)
  assert.equal(wavs[0].subarray(0, 4).toString(), 'RIFF'); assert.equal(wavs[0].subarray(8, 12).toString(), 'WAVE')
  assert.equal(wavs[1].length, 44 + 64000); assert.notDeepEqual(wavs[0].subarray(44, 200), wavs[1].subarray(44, 200))

  const snap = await snapshot(p, secret)
  assert.equal(snap.revision, 2); assert.deepEqual(snap.withdrawals, [])
  assert.deepEqual(snap.active.map((e) => e.generation), [alpha.generation, beta.generation].sort(), 'active ordered by generation id, not publish order')
  const listed = listEntries(await p.listXml('replies/'))
  assert.deepEqual(listed.map((e) => e.key), [alphaKey, betaKey].sort())
  for (const [publication, bytes] of [[alpha, wavs[0]], [beta, wavs[1]]]) {
    const active = snap.active.find((e) => e.generation === publication.generation)
    const entry = listed.find((e) => e.key === publication.key)
    assert.deepEqual(active, { channel: 'replies', key: publication.key, generation: publication.generation, sha256: sha256(bytes), size: bytes.length, published_at: publication.published_at })
    assert.equal(active.sha256, publication.sha256); assert.equal(entry.size, active.size); assert.equal(entry.lastModified, active.published_at)
  }
  assert.equal((await p.listXml('nothing/')).includes('<Contents>'), false)
  pass('two publishes: snapshot active[] sha256/size/published_at match stored bytes and control /list XML LastModified')

  const state = await p.state()
  assert.equal(state.revision, 2); assert.equal(state.generations.filter((g) => g.active).length, 2)
  assert.deepEqual(state.generations.map((g) => Object.keys(g).includes('active')), [true, true])
  await refused(p.publish({ key: alphaKey, wavSeconds: 1 }), 409, /^ValueError:active generation requires explicit withdrawal/)
  pass('republish of an ACTIVE key refused 409 (explicit withdrawal required)')

  const withdrawal = { channel: 'replies', key: alphaKey, generation: alpha.generation }
  const { request_id: requestId } = await p.withdraw(withdrawal)
  assert.match(requestId, /^[0-9a-f]{32}$/)
  assert.equal((await p.withdraw(withdrawal)).request_id, requestId, 'withdraw is idempotent per generation')
  const after = await snapshot(p, secret)
  assert.equal(after.revision, 3)
  assert.deepEqual(after.active.map((e) => e.generation), [beta.generation])
  assert.deepEqual(after.withdrawals, [{ request_id: requestId, channel: 'replies', key: alphaKey, generation: alpha.generation }])
  assert.deepEqual(await p.objectBytes(alphaKey), wavs[0], 'withdrawn bytes stay (producer never deletes)')
  assert.ok(listEntries(await p.listXml('replies/')).some((e) => e.key === alphaKey), 'withdrawn key still LISTed')
  assert.equal((await snapshot(p, secret)).revision, 3); assert.deepEqual((await wire(p, 'GET', secret)).raw, (await wire(p, 'GET', secret)).raw, 'same revision replays byte-identically')
  pass('withdraw: snapshot revision 3, withdrawals[] carries request_id/channel/key/generation, bytes and LIST entry remain')

  // same-key gate: unknown inventory + no receipt, then inventory without receipt
  const reuse = (wavSeconds = 3) => p.publish({ key: alphaKey, wavSeconds })
  await refused(reuse(), 409, /^ValueError:same-key withdrawal quorum unresolved/)
  assert.equal((await p.inventoryComplete()).inventory, 'complete')
  await refused(reuse(), 409, /^ValueError:same-key withdrawal quorum unresolved/)
  pass('same-key republish BEFORE receipt refused 409, with inventory unknown and with inventory complete')

  const receipt = receiptFor(p, { request_id: requestId, ...withdrawal })
  const posted = await post(p, secret, receipt)
  assert.equal(posted.status, 200)
  assert.deepEqual(posted.json(), receipt)
  assert.equal(posted.raw.toString(), JSON.stringify(receipt), 'echo is compact JSON in the posted key order')
  assert.match(posted.headers.get('content-type'), /^application\/json/)
  const replay = await post(p, secret, receipt)
  assert.equal(replay.status, 200); assert.deepEqual(replay.raw, posted.raw)
  assert.deepEqual((await p.state()).receipts, [{ route: 'car', enrollment: 'epoch1', request: requestId }])
  pass('receipt: exact v1 JSON -> 200 echo equal; replay idempotent (one durable receipt row)')

  for (const [label, mutate, status] of [
    ['wrong route_id', { route_id: 'other' }, 409],
    ['wrong enrollment_id', { enrollment_id: 'epoch2' }, 409],
    ['unknown request_id', { request_id: 'f'.repeat(32) }, 409],
    ['wrong generation', { generation: beta.generation }, 409],
    ['wrong result', { result: 'ok' }, 409],
  ]) {
    assert.equal((await post(p, secret, { ...receipt, ...mutate })).status, status, label)
  }
  assert.equal((await post(p, secret, { ...receipt, extra: 1 })).status, 409, 'extra member')
  assert.equal((await post(p, secret, receiptFor(p, { request_id: requestId, channel: 'replies', key: betaKey, generation: beta.generation }))).status, 409, 'receipt for a still-active generation')
  assert.equal((await wire(p, 'POST', secret, '{"version":')).status, 409, 'malformed JSON')
  assert.equal((await p.state()).receipts.length, 1)
  pass('receipt scope/binding violations refused 409 and persist nothing')

  // receipt without inventory, then both
  await p.inventoryComplete({ complete: false })
  await refused(reuse(), 409, /^ValueError:same-key withdrawal quorum unresolved/)
  await p.inventoryComplete()
  const again = await reuse(3)
  assert.notEqual(again.generation, alpha.generation); assert.equal(again.key, alphaKey)
  assert.deepEqual(await p.objectBytes(alphaKey), wavBytes(3), 'republish overwrites the stored bytes')
  const reused = await snapshot(p, secret)
  assert.equal(reused.revision, 4)
  assert.deepEqual(reused.active.map((e) => e.generation).sort(), [again.generation, beta.generation].sort())
  assert.deepEqual(reused.withdrawals.map((w) => w.request_id), [requestId], 'old withdrawal stays in withdrawals[] forever')
  assert.equal(reused.active.find((e) => e.generation === again.generation).published_at, again.published_at)
  assert.equal(listEntries(await p.listXml(alphaKey)).find((e) => e.key === alphaKey).lastModified, again.published_at)
  pass('same-key republish AFTER receipt + inventoryComplete succeeds (new generation, revision 4); receipt without inventory is still refused')

  const second = await p.withdraw({ channel: 'replies', key: alphaKey, generation: again.generation })
  assert.notEqual(second.request_id, requestId)
  await refused(p.publish({ key: alphaKey, wavSeconds: 1 }), 409, /same-key withdrawal quorum unresolved/)
  pass('second withdrawal of the same key needs its own receipt before the next reuse')

  // credentials
  for (const bad of ['synthetic-' + 'f'.repeat(40), 'short', 'x'.repeat(300)]) {
    assert.equal((await wire(p, 'GET', bad)).status, 401, 'wrong credential GET')
    assert.equal((await post(p, bad, receipt)).status, 401, 'wrong credential POST')
  }
  assert.equal((await wire(p, 'GET', null)).status, 400, 'no Authorization header')
  assert.equal((await wire(p, 'GET', secret)).status, 200)
  pass('wrong/short credential -> 401 on GET and POST; missing Authorization -> 400')

  assert.deepEqual(await p.revoke(), { revoked: 'registry-v1' })
  assert.equal((await wire(p, 'GET', secret)).status, 401)
  assert.equal((await post(p, secret, receipt)).status, 401)
  assert.equal((await p.state()).receipts.length, 1, 'proof committed before revocation is retained')
  pass('revoke: the same secret now gets 401 on GET and POST; prior receipt retained')

  // ---- B: replace enrollment (epoch history, proof never reassigned, conservative block) ------------------------
  const b = await start()
  const secret1 = (await b.credential()).secret
  const gammaKey = replyKey({ agent: 'gamma' }), deltaKey = replyKey({ agent: 'delta', time: '000002Z' })
  const gamma = await b.publish({ key: gammaKey, wavSeconds: 1 }), delta = await b.publish({ key: deltaKey, wavSeconds: 1, toneHz: 700 })
  const gW = { channel: 'replies', key: gammaKey, generation: gamma.generation, ...(await b.withdraw({ key: gammaKey, generation: gamma.generation })) }
  const dW = { channel: 'replies', key: deltaKey, generation: delta.generation, ...(await b.withdraw({ key: deltaKey, generation: delta.generation })) }
  assert.equal((await post(b, secret1, receiptFor(b, dW))).status, 200, 'epoch1 receipt for delta only')
  const replaced = await b.replaceEnrollment()
  assert.equal(replaced.enrollment, 'epoch2'); assert.match(replaced.secret, /^synthetic-[0-9a-f]{40}$/); assert.notEqual(replaced.secret, secret1)
  assert.deepEqual(await b.credential().then(({ enrollment, secret: s, route }) => ({ enrollment, s, route })), { enrollment: 'epoch2', s: replaced.secret, route: 'car' })
  assert.equal((await wire(b, 'GET', secret1)).status, 401, 'old epoch secret denied')
  assert.equal((await post(b, secret1, receiptFor(b, gW))).status, 401, 'old epoch receipt denied')
  const epoch2 = await snapshot(b, replaced.secret)
  assert.equal(epoch2.enrollment_id, 'epoch2'); assert.equal(epoch2.withdrawals.length, 2); assert.equal(epoch2.active.length, 0)
  assert.equal((await post(b, replaced.secret, receiptFor(b, gW, 'epoch1'))).status, 409, 'epoch1 receipt via epoch2 credential')
  assert.equal((await post(b, replaced.secret, receiptFor(b, gW, 'epoch2'))).status, 200)
  assert.equal((await post(b, replaced.secret, receiptFor(b, dW, 'epoch2'))).status, 200)
  await b.inventoryComplete()
  await refused(b.publish({ key: gammaKey, wavSeconds: 1 }), 409, /same-key withdrawal quorum unresolved/)
  const redelta = await b.publish({ key: deltaKey, wavSeconds: 1 })
  assert.notEqual(redelta.generation, delta.generation)
  pass('replace-enrollment: old secret 401, epoch2 snapshot 200; key with epoch1+epoch2 proof reusable, key missing epoch1 proof blocked for good')

  // ---- C/D: unresolved publications make the snapshot unavailable (503), never an empty success ------------------
  for (const fault of ['put-throw', 'list-mismatch', 'announce-throw']) {
    const c = await start()
    const cSecret = (await c.credential()).secret
    const healthy = await c.publish({ key: replyKey({ agent: 'ok' }), wavSeconds: 1 })
    assert.equal((await snapshot(c, cSecret)).active.length, 1)
    const faulty = replyKey({ agent: 'broken', time: '000003Z' })
    const error = await refused(c.publish({ key: faulty, wavSeconds: 1, fault }), fault === 'list-mismatch' ? 409 : 503)
    const unavailable = await wire(c, 'GET', cSecret)
    assert.equal(unavailable.status, 503, `${fault}: snapshot while unresolved`); assert.equal(unavailable.raw.length, 0)
    assert.equal((await post(c, cSecret, receiptFor(c, { request_id: 'a'.repeat(32), channel: 'replies', key: faulty, generation: healthy.generation }))).status, 409)
    const last = (await c.state()).publications.at(-1)
    console.log(`     ${fault}: publish -> ${error.status} ${error.error}; snapshot 503; ledger state=${last.state} announced=${last.announced} transport_started=${last.transport_started}`)
    await refused(c.publish({ key: faulty, wavSeconds: 1 }), 409)
  }
  pass('unresolved publication (put-throw / list-mismatch / announce-throw): snapshot is 503 with an empty body, not a successful empty snapshot')

  const codes = await Promise.all(producers.map((producer) => producer.stop()))
  assert.ok(codes.every(({ code }) => code === 0), `clean fixture exit: ${JSON.stringify(codes)}`)
  pass('stop(): every fixture exited 0 on stdin close')
  clearTimeout(watchdog)
  console.log('PASS producer-harness smoke')
} catch (error) {
  console.error('FAIL', error)
  for (const producer of producers) { const stderr = producer.stderr(); if (stderr) console.error('--- producer stderr ---\n' + stderr) }
  await Promise.allSettled(producers.map((producer) => producer.stop()))
  process.exit(1)
}
