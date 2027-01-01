import { test } from 'node:test'
import assert from 'node:assert/strict'
import { drainDrive, driveDrainer, offerDrive, withdrawDrive } from './drive-reply.ts'
import { emptyLedger, own } from './ledger.ts'

const memo = '12345678-1234-1234-1234-123456789abc'
const key = `replies/2026/12/31/120000Z-agent-${memo}.ogg`
const row = { memo_id: memo, key: 'inbox/agent/2026/12/31/120000-text-id.txt', agent: 'agent', agent_name: 'Agent', sent_at: 123 }

test('offers only admitted owned memo replies and uses the unit key', () => {
  const calls: any[] = []
  const host = { driveReplyVersion: () => 1, offerDriveReply: (...args: any[]) => calls.push(args) }
  const ledger = own(emptyLedger(), memo, 100)
  offerDrive(host, 'nonce', key, ledger, 'device', () => 'Agent', 123, true)
  assert.deepEqual(JSON.parse(calls[0][0]), { memo_id: memo, reply_key: key, agent: 'agent', agent_name: 'Agent', device: 'device', replied_at: 123 })
  offerDrive(host, 'nonce', key, emptyLedger(), 'device', () => 'Agent', 123, true)
  offerDrive(host, 'nonce', key, ledger, 'device', () => 'Agent', 123, false)
  offerDrive(host, 'nonce', 'replies/2026/12/31/120000Z-agent.ogg', ledger, 'device', () => 'Agent', 123, true)
  assert.equal(calls.length, 1)
})

test('withdraws only with a supported bridge', () => {
  const calls: string[] = []
  withdrawDrive({ driveReplyVersion: () => 1, withdrawDriveReply: k => calls.push(k) }, 'nonce', key)
  withdrawDrive({ driveReplyVersion: () => 0, withdrawDriveReply: k => calls.push(k) }, 'nonce', key)
  withdrawDrive(undefined, undefined, key)
  assert.deepEqual(calls, [key])
})

test('acknowledges only after durable acceptance and retries failures', async () => {
  const ack: string[] = []
  const host = { driveReplyVersion: () => 1, pendingDriveMemos: () => JSON.stringify([row]), ackDriveMemo: (id: string) => ack.push(id) }
  await drainDrive(host, 'nonce', async () => false)
  assert.deepEqual(ack, [])
  await drainDrive(host, 'nonce', async got => { assert.deepEqual(got, row); return true })
  assert.deepEqual(ack, [memo])
  await drainDrive(undefined, undefined, async () => { throw Error('must not run') })
})

test('an answer is taken over once, however often the page wakes or the commit fails', async () => {
  const ack: string[] = [], taken: string[] = []
  let commits = [false, true]
  const host = { driveReplyVersion: () => 1, pendingDriveMemos: () => JSON.stringify([row]), ackDriveMemo: (id: string) => ack.push(id) }
  const drain = driveDrainer()
  const run = () => drain(host, 'nonce', async got => { taken.push(got.memo_id); await Promise.resolve(); return true }, async () => commits.shift()!)
  await Promise.all([run(), run()])
  assert.deepEqual([taken, ack], [[memo], []])
  await run()
  assert.deepEqual([taken, ack], [[memo], [memo]])
})

test('an answer that could not be taken over is tried again', async () => {
  const ack: string[] = [], answers = [false, true]
  const host = { driveReplyVersion: () => 1, pendingDriveMemos: () => JSON.stringify([row]), ackDriveMemo: (id: string) => ack.push(id) }
  const drain = driveDrainer(), run = () => drain(host, 'nonce', async () => answers.shift()!, async () => true)
  await run()
  assert.deepEqual(ack, [])
  await run()
  assert.deepEqual(ack, [memo])
})
