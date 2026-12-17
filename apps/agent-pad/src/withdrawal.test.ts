import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeWithdrawalSnapshot, withdrawalAdmission } from './withdrawal.ts'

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
