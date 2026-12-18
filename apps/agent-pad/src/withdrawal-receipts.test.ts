import test from 'node:test'
import assert from 'node:assert/strict'
import { WithdrawalAuthority, type WithdrawalLedger, type WithdrawalRequest } from './withdrawal.ts'
import { sameReceipt, type ReceiptBody, type ReceiptRecord } from './withdrawal-io.ts'
import { WithdrawalReceiptController, type ReceiptStore } from './withdrawal-receipts.ts'

const enc = (v: unknown) => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v))
const dec = (b: Uint8Array) => new TextDecoder().decode(b)
const active = (generation: string, key = 'replies/2026/12/18/000000Z-alpha-x.ogg') =>
  ({ channel: 'replies', key, generation, sha256: 'a'.repeat(64), size: 2, published_at: '2026-12-18T00:00:00.123Z' })
const snap = (revision: number, activeList: ReturnType<typeof active>[], withdrawals: WithdrawalRequest[] = []) =>
  ({ version: 'earshot-withdrawal.v1', route_id: 'car', enrollment_id: 'epoch1', revision, active: activeList, withdrawals })
const wd = (id: string, generation: string, key = 'replies/2026/12/18/000000Z-alpha-x.ogg'): WithdrawalRequest => ({ request_id: id, channel: 'replies', key, generation })

/** The same reservation rules the IndexedDB store enforces in one transaction, over plain memory. */
class MemoryStore implements ReceiptStore {
  ledger: WithdrawalLedger | null = null
  tokens = new Map<string, string>() // token -> generation
  records = new Map<string, ReceiptRecord>()
  reserved = 0
  async load() { return this.ledger ? structuredClone(this.ledger) : null }
  async save(value: WithdrawalLedger) { this.ledger = structuredClone(value) }
  async receipts() { return [...this.records.values()].map(r => structuredClone(r)) }
  async reserveReceipt(request: WithdrawalRequest) {
    const l = this.ledger
    if (!l) return null
    const found = Object.hasOwn(l.requests, request.request_id) ? l.requests[request.request_id] : undefined
    if (!found || found.generation !== request.generation || found.key !== request.key || found.channel !== request.channel ||
      !l.observed.includes(request.generation) || !l.retired.includes(request.generation) ||
      [...this.tokens.values()].includes(request.generation)) return null
    const body: ReceiptBody = { version: 'earshot-withdrawal.v1', route_id: 'car', enrollment_id: 'epoch1', request_id: request.request_id,
      channel: request.channel, key: request.key, generation: request.generation, result: 'withdrawn' }
    const old = this.records.get(request.request_id)
    if (old?.state === 'acked') return null
    if (!old) this.records.set(request.request_id, { receipt: body, state: 'pending' })
    this.reserved++
    return enc(body)
  }
  async ackReceipt(receipt: ReceiptBody, echo: unknown) {
    const old = this.records.get(receipt.request_id)
    if (!old || !sameReceipt(old.receipt, receipt) || !sameReceipt(echo, receipt)) throw Error('refused')
    old.state = 'acked'
  }
}

async function world() {
  const store = new MemoryStore()
  let snapshot: unknown = snap(1, [active('g1')])
  const authority = new WithdrawalAuthority('car', 'epoch1', { snapshot: async () => enc(snapshot), receipt: async () => { throw Error('unused') } }, store)
  await authority.refresh()
  const sent: string[] = []
  let behave: (body: Uint8Array) => Promise<Uint8Array> = async body => body
  let native = false, current = true
  const make = () => new WithdrawalReceiptController({ route: 'car', enrollment: 'epoch1', store,
    transport: { receipt: async body => { sent.push(dec(body)); return behave(body) } }, nativePresent: () => native, credentialCurrent: () => current })
  const withdraw = async (id = 'r1', generation = 'g1', next = 2) => { snapshot = snap(next, [], [wd(id, generation)]); await authority.refresh() }
  return { store, authority, sent, make, withdraw, setBehave: (f: typeof behave) => { behave = f }, setNative: (v: boolean) => { native = v }, setCurrent: (v: boolean) => { current = v },
    publish: async (revision: number, list: ReturnType<typeof active>[], withdrawals: WithdrawalRequest[] = []) => { snapshot = snap(revision, list, withdrawals); await authority.refresh() } }
}

test('an observed, retired generation with no output token is sent exactly once and acknowledged by a strict echo', async () => {
  const w = await world(); await w.withdraw()
  const c = w.make()
  const report = await c.drain()
  assert.deepEqual(report, { acked: ['r1'], retained: [], denied: null })
  assert.equal(w.sent.length, 1)
  assert.deepEqual(JSON.parse(w.sent[0]), { version: 'earshot-withdrawal.v1', route_id: 'car', enrollment_id: 'epoch1', request_id: 'r1',
    channel: 'replies', key: 'replies/2026/12/18/000000Z-alpha-x.ogg', generation: 'g1', result: 'withdrawn' })
  assert.equal((await w.store.receipts())[0].state, 'acked')
  assert.deepEqual(await c.drain(), { acked: [], retained: [], denied: null }, 'an acknowledged receipt is never sent again')
  assert.equal(w.sent.length, 1)
})

test('a generation this page never saw active is never acknowledged', async () => {
  const w = await world()
  await w.publish(2, [], [wd('rUnseen', 'gNever')])
  const c = w.make()
  assert.deepEqual(await c.drain(), { acked: [], retained: [], denied: null })
  assert.equal(w.sent.length, 0); assert.equal(w.store.records.size, 0)
})

test('a live output token blocks the receipt, and the release lets the retry send it', async () => {
  const w = await world(); w.store.tokens.set('t1', 'g1')
  await w.withdraw()
  const c = w.make()
  assert.deepEqual(await c.drain(), { acked: [], retained: ['r1'], denied: null })
  assert.equal(w.sent.length, 0, 'nothing leaves while this page still owns output for the generation')
  w.store.tokens.clear()
  assert.deepEqual((await c.drain()).acked, ['r1']); assert.equal(w.sent.length, 1)
})

test('offline keeps the pending identity and the retry resends the identical bytes', async () => {
  const w = await world(); await w.withdraw()
  w.setBehave(async () => { throw Error('offline') })
  const c = w.make()
  assert.deepEqual(await c.drain(), { acked: [], retained: ['r1'], denied: null })
  assert.equal((await w.store.receipts())[0].state, 'pending')
  w.setBehave(async body => body)
  assert.deepEqual((await c.drain()).acked, ['r1'])
  assert.equal(w.sent.length, 2); assert.equal(w.sent[0], w.sent[1], 'the retry carries the exact same receipt')
})

test('only a strict semantic echo is acknowledged; every other answer retains the pending identity', async () => {
  const good = { version: 'earshot-withdrawal.v1', route_id: 'car', enrollment_id: 'epoch1', request_id: 'r1',
    channel: 'replies', key: 'replies/2026/12/18/000000Z-alpha-x.ogg', generation: 'g1', result: 'withdrawn' }
  const bad: [string, string | Uint8Array][] = [
    ['wrong generation', JSON.stringify({ ...good, generation: 'g2' })],
    ['wrong request', JSON.stringify({ ...good, request_id: 'r2' })],
    ['wrong result', JSON.stringify({ ...good, result: 'ok' })],
    ['wrong route', JSON.stringify({ ...good, route_id: 'other' })],
    ['extra member', JSON.stringify({ ...good, extra: 'x' })],
    ['missing member', JSON.stringify((({ result, ...rest }) => rest)(good))],
    ['non-string member', JSON.stringify({ ...good, generation: 7 })],
    ['duplicate member', JSON.stringify(good).replace('"result":"withdrawn"', '"result":"withdrawn","result":"withdrawn"')],
    ['array', '[]'], ['text', 'ok'], ['empty object', '{}'], ['null', 'null'], ['invalid utf-8', new Uint8Array([255, 254])],
  ]
  for (const [name, answer] of bad) {
    const w = await world(); await w.withdraw()
    w.setBehave(async () => typeof answer === 'string' ? enc(answer) : answer)
    const c = w.make()
    assert.deepEqual(await c.drain(), { acked: [], retained: ['r1'], denied: null }, name)
    assert.equal((await w.store.receipts())[0].state, 'pending', name)
    w.setBehave(async body => body)
    assert.deepEqual((await c.drain()).acked, ['r1'], `${name}: the next good echo is accepted`)
  }
  // Member order and whitespace are not part of the contract: the producer re-serializes.
  const w = await world(); await w.withdraw()
  w.setBehave(async () => enc(`{ "result":"withdrawn","generation":"g1",\n"key":"${good.key}","channel":"replies","request_id":"r1","enrollment_id":"epoch1","route_id":"car","version":"earshot-withdrawal.v1" }`))
  assert.deepEqual((await w.make().drain()).acked, ['r1'])
})

test('a restarted page drains the receipt a previous page reserved but never delivered', async () => {
  const w = await world(); await w.withdraw()
  w.setBehave(async () => { throw Error('page closed mid-send') })
  await w.make().drain()
  w.setBehave(async body => body)
  const reborn = w.make() // a new controller over the same durable store
  assert.deepEqual((await reborn.drain()).acked, ['r1'])
})

test('a native host present, or a revoked credential, sends nothing', async () => {
  const w = await world(); await w.withdraw()
  w.setNative(true)
  assert.deepEqual(await w.make().drain(), { acked: [], retained: [], denied: 'native host present' })
  w.setNative(false); w.setCurrent(false)
  assert.deepEqual(await w.make().drain(), { acked: [], retained: [], denied: 'credential revoked' })
  assert.equal(w.sent.length, 0); assert.equal(w.store.records.size, 0)
})

test('a credential revoked while the receipt is in flight discards the echo', async () => {
  const w = await world(); await w.withdraw()
  w.setBehave(async body => { w.setCurrent(false); return body })
  const report = await w.make().drain()
  assert.equal(report.denied, 'credential revoked'); assert.deepEqual(report.acked, [])
  assert.equal((await w.store.receipts())[0].state, 'pending')
})

test('a missing or corrupt ledger denies without resetting history or acknowledging', async () => {
  const w = await world(); await w.withdraw()
  const c = w.make()
  await c.drain()
  const history = structuredClone(await w.store.receipts())
  w.store.ledger = null
  assert.equal((await c.drain()).denied, 'ledger missing')
  w.store.ledger = { revision: 'x' } as any
  assert.equal((await c.drain()).denied, 'ledger invalid')
  assert.deepEqual(await w.store.receipts(), history, 'receipt history is untouched')
  const fresh = new MemoryStore()
  assert.deepEqual(await new WithdrawalReceiptController({ route: 'car', enrollment: 'epoch1', store: fresh, transport: { receipt: async b => b },
    nativePresent: () => false, credentialCurrent: () => true }).drain(), { acked: [], retained: [], denied: null }, 'a brand new store has nothing to say')
})

test('a drain requested during a drain runs once more instead of being lost', async () => {
  const w = await world(); await w.withdraw()
  let release: () => void = () => {}
  w.setBehave(body => new Promise<Uint8Array>(r => { release = () => r(body) }))
  const c = w.make()
  const first = c.drain()
  await new Promise(r => setImmediate(r))
  w.store.tokens.set('t2', 'g2') // an output for a second generation appears and is stopped while the first send is out
  await w.publish(3, [active('g2', 'replies/2026/12/18/000001Z-alpha-y.ogg')], [wd('r1', 'g1')])
  await w.publish(4, [], [wd('r1', 'g1'), wd('r2', 'g2', 'replies/2026/12/18/000001Z-alpha-y.ogg')])
  w.store.tokens.clear()
  const second = c.drain()
  w.setBehave(async body => body)
  release()
  const report = await Promise.all([first, second])
  assert.deepEqual(report[0], report[1])
  assert.deepEqual([...report[0].acked].sort(), ['r1', 'r2'])
})

test('prototype-like generation and request identities are plain data', async () => {
  const w = await world()
  await w.publish(2, [active('__proto__', 'replies/2026/12/18/000002Z-alpha-z.ogg')])
  await w.publish(3, [], [wd('constructor', '__proto__', 'replies/2026/12/18/000002Z-alpha-z.ogg')])
  assert.deepEqual((await w.make().drain()).acked, ['constructor'])
})
