import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeWithdrawalSnapshot, withdrawalAdmission, installWithdrawalAuthority, WithdrawalAuthority, type WithdrawalLedger } from './withdrawal.ts'

const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v))
const snapshot = () => ({ version: 'earshot-withdrawal.v1', route_id: 'car', enrollment_id: 'epoch1', revision: 1,
  active: [{ channel: 'replies', key: 'replies/test.ogg', generation: 'g1', sha256: 'a'.repeat(64), size: 2, published_at: '2026-12-17T12:34:56.123Z' }], withdrawals: [] })

test('wire accepts car prototype fields but parsing alone never grants playback', () => {
  assert.equal(decodeWithdrawalSnapshot(enc(snapshot()), 'car', 'epoch1').active[0].generation, 'g1')
  assert.equal(withdrawalAdmission.allows('replies/test.ogg'), false)
})

test('rejects malformed, ambiguous and wrong scope snapshots', () => {
  const s = snapshot()
  for (const value of [{ ...s, route_id: 'other' }, { ...s, revision: -1 }, { ...s, extra: 1 },
    { ...s, active: [s.active[0], s.active[0]] }, { ...s, active: [{ ...s.active[0], sha256: 'no' }] },
    { ...s, active: [{ ...s.active[0], published_at: '2026-02-30T00:00:00Z' }] },
    { ...s, withdrawals: [{ request_id: 'r', channel: 'replies', key: 'replies/test.ogg', generation: 'g1' }] }]) {
    assert.throws(() => decodeWithdrawalSnapshot(enc(value), 'car', 'epoch1'))
  }
  const dup = JSON.stringify(s).replace('"revision":1', '"revision":1,"revision":2')
  assert.throws(() => decodeWithdrawalSnapshot(new TextEncoder().encode(dup), 'car', 'epoch1'))
  assert.throws(() => decodeWithdrawalSnapshot(new Uint8Array([255]), 'car', 'epoch1'))
})

test('wire can carry a withdrawal and a distinct newer generation on the same key', () => {
  const s = snapshot()
  const next = { ...s, revision: 2, active: [{ ...s.active[0], generation: 'g2' }],
    withdrawals: [{ request_id: 'r1', channel: 'replies', key: 'replies/test.ogg', generation: 'g1' }] }
  assert.equal(decodeWithdrawalSnapshot(enc(next), 'car', 'epoch1').withdrawals[0].generation, 'g1')
  assert.equal(withdrawalAdmission.allows(next.active[0].key), false)
})

test('generation grants bind bytes and metadata, and withdrawal fences old grants', async () => {
  const s = snapshot()
  s.active[0].sha256 = '8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4'
  let current: unknown = s
  let saved: WithdrawalLedger | null = null
  const authority = new WithdrawalAuthority('car', 'epoch1', { snapshot: async () => enc(current), receipt: async () => new Uint8Array() },
    { load: async () => saved, save: async value => { saved = structuredClone(value) } })
  let fences = 0
  authority.subscribe(() => { fences++ })
  await authority.refresh()
  const grant = authority.grant('replies/test.ogg')!
  assert.ok(grant)
  assert.deepEqual({ route: grant.route_id, enrollment: grant.enrollment_id, revision: grant.revision }, { route: 'car', enrollment: 'epoch1', revision: 1 })
  assert.equal(authority.valid({ ...grant, route_id: 'other' }), false)
  assert.equal(authority.valid({ ...grant, enrollment_id: 'other' }), false)
  assert.equal(authority.valid({ ...grant, revision: 2 }), false)
  assert.equal(await authority.verify(grant, new Blob(['hi']), { size: 2, lastModified: s.active[0].published_at }), true)
  assert.equal(await authority.verify(grant, new Blob(['xx']), { size: 2, lastModified: s.active[0].published_at }), false)
  assert.equal(await authority.verify(grant, new Blob(['hi']), { size: 2, lastModified: '2026-12-17T12:34:56.124Z' }), false)
  current = { ...s, revision: 2, active: [{ ...s.active[0], generation: 'g2' }], withdrawals: [{ request_id: 'r1', channel: 'replies', key: s.active[0].key, generation: 'g1' }] }
  await authority.refresh()
  assert.equal(authority.valid(grant), false)
  assert.equal(authority.grant(grant.key)?.generation, 'g2')
  assert.equal(fences, 1)
  current = s
  await assert.rejects(authority.refresh())
  assert.equal(authority.grant(grant.key), null)
})

test('wire-valid prototype-like generation and request ids survive durable state and retirement', async () => {
  let current: unknown = { ...snapshot(), active: [{ ...snapshot().active[0], generation: '__proto__' }] }
  let saved: WithdrawalLedger | null = null
  const make = () => new WithdrawalAuthority('car', 'epoch1', {
    snapshot: async () => enc(current), receipt: async () => new Uint8Array(),
  }, { load: async () => saved, save: async value => { saved = structuredClone(value) } })
  const first = make()
  await first.refresh()
  const grant = first.grant('replies/test.ogg')!
  assert.equal(grant.generation, '__proto__')
  assert.equal(first.valid(grant), true)
  current = { ...snapshot(), revision: 2, active: [], withdrawals: [
    { request_id: 'constructor', channel: 'replies', key: grant.key, generation: grant.generation },
  ] }
  await first.refresh()
  assert.equal(first.valid(grant), false)
  const restarted = make()
  await restarted.refresh()
  assert.equal(restarted.grant(grant.key), null)
  current = { ...snapshot(), revision: 3, active: [{ ...snapshot().active[0], generation: '__proto__' }] }
  await assert.rejects(restarted.refresh(), /generation binding/)
})

test('admission requires current listing metadata and fences stale listing and hash work', async () => {
  const s = snapshot()
  s.active[0].sha256 = '8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4'
  let current: unknown = s, saved: WithdrawalLedger | null = null
  const authority = new WithdrawalAuthority('car', 'epoch1', { snapshot: async () => enc(current), receipt: async () => new Uint8Array() },
    { load: async () => saved, save: async value => { saved = structuredClone(value) } })
  installWithdrawalAuthority(authority)
  try {
    await withdrawalAdmission.refresh()
    const token = withdrawalAdmission.listToken(), key = s.active[0].key
    withdrawalAdmission.remember(key, { size: 3, lastModified: s.active[0].published_at }, token)
    assert.equal(withdrawalAdmission.grant(key), null)
    withdrawalAdmission.remember(key, { size: 2, lastModified: s.active[0].published_at }, token)
    const grant = withdrawalAdmission.grant(key)!
    assert.ok(grant)
    assert.equal(await withdrawalAdmission.verify(grant, new Blob(['hi'])), true)
    assert.equal(await withdrawalAdmission.verify(grant, new Blob(['xx'])), false)
    current = { ...s, revision: 2, active: [], withdrawals: [{ request_id: 'r', channel: 'replies', key, generation: 'g1' }] }
    await withdrawalAdmission.refresh()
    withdrawalAdmission.remember(key, { size: 2, lastModified: s.active[0].published_at }, token)
    assert.equal(withdrawalAdmission.valid(grant), false)
    assert.equal(withdrawalAdmission.grant(key), null)
  } finally { installWithdrawalAuthority(null) }
})

test('timed-out storage save fences and cannot revive from a late commit', async () => {
  const s = snapshot(); let data: unknown = s, saved: WithdrawalLedger | null = null
  let block = false, release = () => {}
  const authority = new WithdrawalAuthority('car', 'epoch1', { snapshot: async () => enc(data), receipt: async () => new Uint8Array() }, {
    load: async () => saved,
    save: async value => { if (block) await new Promise<void>(r => { release = r }); saved = structuredClone(value) },
  })
  await authority.refresh()
  const old = authority.grant(s.active[0].key)!
  data = { ...s, revision: 2, active: [], withdrawals: [{ request_id: 'r', channel: 'replies', key: old.key, generation: 'g1' }] }
  block = true
  await assert.rejects(authority.refresh(), /timeout/)
  assert.equal(authority.valid(old), false)
  await assert.rejects(authority.refresh(), /storage operation still pending/)
  block = false; release(); await new Promise(r => setImmediate(r))
  assert.equal(authority.valid(old), false)
  data = s
  await assert.rejects(authority.refresh(), /stale revision/)
  data = { ...s, revision: 2, active: [], withdrawals: [{ request_id: 'r', channel: 'replies', key: old.key, generation: 'g1' }] }
  await authority.refresh()
  assert.equal(authority.grant(old.key), null)
})

test('overlapping refreshes and stale hash continuations cannot revive a grant', async () => {
  const s = snapshot()
  s.active[0].sha256 = '8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4'
  let data = enc(s), saved: WithdrawalLedger | null = null
  let blocked = false, release = () => {}
  const authority = new WithdrawalAuthority('car', 'epoch1', {
    snapshot: async () => { const captured = data; if (blocked) await new Promise<void>(r => { release = r }); return captured },
    receipt: async () => new Uint8Array(),
  }, { load: async () => saved, save: async value => { saved = structuredClone(value) } })
  await authority.refresh()
  const grant = authority.grant(s.active[0].key)!
  let unblockBlob = () => {}
  const delayed = new Blob(['hi'])
  delayed.arrayBuffer = () => new Promise<ArrayBuffer>(r => { unblockBlob = () => r(new TextEncoder().encode('hi').buffer) })
  const verification = authority.verify(grant, delayed, { size: 2, lastModified: s.active[0].published_at })
  blocked = true
  const older = authority.refresh()
  await new Promise(r => setImmediate(r))
  data = enc({ ...s, revision: 2, active: [], withdrawals: [{ request_id: 'r', channel: 'replies', key: grant.key, generation: 'g1' }] })
  blocked = false
  const newer = authority.refresh()
  unblockBlob(); release()
  assert.equal(await verification, false)
  await Promise.all([older, newer])
  assert.equal(authority.grant(grant.key), null)
})

test('the committed ledger is read on every refresh: a newer record is adopted, a vanished, older or malformed one denies without reset', async () => {
  const base = snapshot()
  const act = (generation: string, key: string) => ({ ...base.active[0], generation, key })
  const wire = (revision: number, active: unknown[], withdrawals: unknown[] = []) => enc({ ...base, revision, active, withdrawals })
  let saved: WithdrawalLedger | null = null
  let next: Uint8Array = wire(1, [act('g1', 'replies/test.ogg')])
  const authority = new WithdrawalAuthority('car', 'epoch1', { snapshot: async () => next, receipt: async () => new Uint8Array() },
    { load: async () => (saved ? structuredClone(saved) : null), save: async value => { saved = structuredClone(value) } })
  await authority.refresh()
  assert.deepEqual(saved!.observed, ['g1'])
  // Another tab observed g2 and committed revision 2 while this one was idle: the next refresh must keep that observation.
  const other: WithdrawalLedger = structuredClone(saved!)
  other.revision = 2; other.wire = new TextDecoder().decode(wire(2, [act('g2', 'replies/other.ogg')]))
  other.active = { g2: act('g2', 'replies/other.ogg') }; other.known = { ...other.known, g2: act('g2', 'replies/other.ogg') }
  other.retired = ['g1']; other.observed = ['g1', 'g2']
  saved = other
  next = wire(3, [act('g2', 'replies/other.ogg')], [{ request_id: 'r1', channel: 'replies', key: 'replies/test.ogg', generation: 'g1' }])
  await authority.refresh()
  assert.deepEqual([...saved!.observed].sort(), ['g1', 'g2'])
  assert.equal(saved!.revision, 3)
  // A record that vanished, regressed or lost its shape is corruption.
  const intact = structuredClone(saved!)
  for (const [name, broken] of [['vanished', null], ['regressed', { ...intact, revision: 1, wire: 'old' }], ['malformed', { ...intact, retired: 'g1' }], ['unshaped', { revision: 'x' }]] as const) {
    saved = broken as WithdrawalLedger | null
    await assert.rejects(authority.refresh(), /ledger/, name)
    assert.equal(authority.grant('replies/other.ogg'), null, `${name} fences every grant`)
    assert.equal(authority.currentWire(), null)
    assert.deepEqual(saved, broken, `${name} is never reset or rewritten`)
  }
  saved = intact
  await authority.refresh()
  assert.ok(authority.grant('replies/other.ogg'), 'the intact record is trusted again')
})

test('a retirement another tab committed first still fences this tab: adopting the record fences the removed generations', async () => {
  const base = snapshot()
  const wire = (revision: number, active: unknown[], withdrawals: unknown[] = []) => enc({ ...base, revision, active, withdrawals })
  let saved: WithdrawalLedger | null = null
  const store = { load: async () => (saved ? structuredClone(saved) : null), save: async (value: WithdrawalLedger) => { saved = structuredClone(value) } }
  let served: Uint8Array = wire(1, [base.active[0]])
  const mk = () => new WithdrawalAuthority('car', 'epoch1', { snapshot: async () => served, receipt: async () => new Uint8Array() }, store)
  const a = mk(), b = mk()
  const fenced: Array<string[] | null> = []
  a.subscribe(removed => fenced.push(removed))
  await a.refresh(); await b.refresh()
  const grant = a.grant('replies/test.ogg')!
  assert.ok(grant && a.valid(grant))
  // The producer withdraws g1; tab B commits that retirement first. Tab A has not seen it and still plays g1.
  served = wire(2, [], [{ request_id: 'r1', channel: 'replies', key: 'replies/test.ogg', generation: 'g1' }])
  await b.refresh()
  assert.deepEqual(fenced, [], 'tab A has not refreshed yet')
  await a.refresh()
  assert.deepEqual(fenced, [['g1']], 'adopting the committed retirement fences exactly the removed generation, once')
  assert.equal(a.valid(grant), false); assert.equal(a.grant('replies/test.ogg'), null)
  await a.refresh()
  assert.deepEqual(fenced, [['g1']], 'and never again')
})
