// Actual Pad authority consumes bytes emitted by the real producer Adapter.
// Invoked only from the private Python integration, with synthetic wire on stdin.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { WithdrawalAuthority } from '../../apps/agent-pad/src/withdrawal.ts'
const data = JSON.parse(readFileSync(0, 'utf8'))
let wire = data.old
let record = null
let removed = []
const store = {
  async load() { return record && structuredClone(record) },
  async save(value) { record = structuredClone(value) },
}
const transport = {
  async snapshot() { if (wire === null) throw Error('offline'); return new TextEncoder().encode(wire) },
  async receipt() { throw Error('no quiescence receipt in this fixture') },
}
let gate = new WithdrawalAuthority('car', 'proxy', transport, store)
gate.subscribe(ids => { removed.push(ids) })
await gate.refresh()
const oldGrant = gate.grant(data.key)
assert.equal(oldGrant.generation, data.oldGeneration)
assert.equal(await gate.verify(oldGrant, new Blob(['old']), { size: 3, lastModified: '2026-12-17T03:00:00.123Z' }), true)
assert.equal(await gate.verify(oldGrant, new Blob(['bad']), { size: 3, lastModified: '2026-12-17T03:00:00.123Z' }), false)
wire = null
await assert.rejects(gate.refresh())
assert.equal(gate.grant(data.key), null)
wire = data.old
await gate.refresh()
assert.equal(gate.grant(data.key).generation, data.oldGeneration)
wire = data.withdrawn
await gate.refresh()
assert.equal(gate.grant(data.key), null)
assert.equal(removed.some(ids => ids?.includes(data.oldGeneration)), true)
wire = data.newer
await gate.refresh()
assert.equal(gate.grant(data.key).generation, data.newGeneration)
assert.equal(gate.valid(oldGrant), false)
gate = new WithdrawalAuthority('car', 'proxy', transport, store)
await gate.refresh()
assert.equal(gate.grant(data.key).generation, data.newGeneration)
wire = data.old
await assert.rejects(gate.refresh())
assert.equal(gate.grant(data.key), null)
wire = data.newer
await gate.refresh()
assert.equal(gate.grant(data.key).generation, data.newGeneration)
console.log('PASS actual Pad authority: producer snapshots, digest, offline/reconnect, retire, same-key, restart, rollback')
