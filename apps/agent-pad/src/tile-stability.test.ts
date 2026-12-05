import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TileStability, TILE_SETTLE_MS } from './tile-stability.ts'
import { rankAgents, driveTiles, type Agent, type Activity } from './roster.ts'

const members: Agent[] = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id, color: '#112233' }))
const ids = (rows: Agent[]) => rows.map((a) => a.id)
const snapshot = (id: string) => new Map<string, Activity>([[id, { working: true, lastWorkAt: 10, state: 'working' }]])
const ranked = (id: string) => rankAgents(members, snapshot(id))

test('press freezes parked and driving; latest activity applies once after last interaction + finite settle', () => {
  const guard = new TileStability()
  assert.deepEqual(ids(guard.order('parked', members, ranked('a'), false, 0)), ['a', 'b', 'c', 'd'])
  assert.deepEqual(ids(guard.order('drive', members, driveTiles(ranked('a'), 'd', 2), false, 0)), ['a', 'd'])
  guard.down('a', 1, 100)
  assert.deepEqual(ids(guard.order('parked', members, ranked('b'), false, 200)), ['a', 'b', 'c', 'd'])
  assert.deepEqual(ids(guard.order('drive', members, driveTiles(ranked('b'), 'd', 2), false, 200)), ['a', 'd'])
  guard.up(1, 250)
  assert.equal(guard.click('a', members, 251)?.id, 'a')
  guard.down('a', 2, 500)
  guard.up(2, 520)
  assert.equal(guard.click('a', members, 521)?.id, 'a')
  assert.deepEqual(ids(guard.order('parked', members, ranked('c'), false, 521 + TILE_SETTLE_MS - 1)), ['a', 'b', 'c', 'd'])
  assert.deepEqual(ids(guard.order('parked', members, ranked('c'), false, 521 + TILE_SETTLE_MS)), ['c', 'a', 'b', 'd'])
  assert.deepEqual(ids(guard.order('drive', members, driveTiles(ranked('c'), 'd', 2), false, 521 + TILE_SETTLE_MS)), ['c', 'd'])
  assert.deepEqual(ids(guard.order('parked', members, ranked('c'), false, 2000)), ['c', 'a', 'b', 'd'])
})

test('scroll resets settle, cancels a touched selection, and pointer cancellation never selects', () => {
  const guard = new TileStability()
  guard.order('parked', members, members, false, 0)
  guard.down('a', 1, 10)
  guard.scroll(100)
  guard.up(1, 120)
  assert.equal(guard.click('a', members, 121), null)
  guard.scroll(300)
  assert.deepEqual(ids(guard.order('parked', members, ranked('b'), false, 300 + TILE_SETTLE_MS - 1)), ids(members))
  assert.deepEqual(ids(guard.order('parked', members, ranked('b'), false, 300 + TILE_SETTLE_MS)), ids(ranked('b')))
  guard.down('b', 2, 1100)
  guard.cancel(2, 1200)
  assert.equal(guard.click('b', members, 1201), null)
  assert.equal(guard.click('a', members, 1202), null)
})

test('driving cap and layout switches cannot replace held identity; new roster member waits at end', () => {
  const guard = new TileStability()
  guard.order('agents', members, members, false, 0)
  guard.surface('visible:false:0')
  guard.visible('visible:false:0', members, members, false, 0)
  guard.down('a', 1, 10)
  const added = [...members, { id: 'e', name: 'e', color: '#112233' }]
  assert.deepEqual(ids(guard.order('agents', added, [added[4], ...members], false, 20)), ['a', 'b', 'c', 'd', 'e'])
  guard.surface('visible:true:2')
  assert.deepEqual(ids(guard.visible('visible:true:2', added, [added[4], members[3]], false, 20)), ['a', 'b', 'c', 'd'])
  guard.up(1, 30)
  assert.equal(guard.click('a', added, 31)?.id, 'a')
  assert.deepEqual(ids(guard.visible('visible:true:2', added, [added[4], members[3]], false, 31 + TILE_SETTLE_MS)), ['e', 'd'])
})

test('press A cannot select replacement B; removal cancels while identity and recording snapshot stay A', () => {
  const guard = new TileStability()
  guard.order('parked', members, members, false, 0)
  guard.down('a', 1, 10)
  const latest = members.slice(1)
  assert.deepEqual(ids(guard.order('parked', latest, latest, false, 20)), ['b', 'c', 'd'])
  guard.up(1, 30)
  assert.equal(guard.click('b', latest, 31), null)
  assert.equal(guard.keyboard('a', latest), null)
  const selected = members[0]
  const recordingTarget = selected
  assert.equal(guard.keyboard('b', members)?.id, 'b')
  guard.order('parked', members, ranked('d'), true, 2000)
  assert.equal(selected.id, 'a')
  assert.equal(recordingTarget.id, 'a')
  assert.deepEqual(ids(guard.order('parked', members, ranked('d'), false, 2001)), ids(ranked('d')))
})
