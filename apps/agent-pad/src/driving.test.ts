import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ActionNavigator, normHost, UNKNOWN_HOST, PARKED_HOST } from './driving.ts'

test('native missing, disconnected, malformed and unknown host are never parked', () => {
  for (const raw of [null, undefined, {}, 'bad', { driving: 'false' }]) assert.deepEqual(normHost(raw, true), UNKNOWN_HOST)
  assert.deepEqual(normHost(null, false), PARKED_HOST)
  assert.equal(normHost({ driving: true }, true).noSetup, true)
  assert.equal(normHost({ driving: false, noSetup: false }, true).driving, false)
})

test('every restriction and host item/label limit is preserved by the layout strategy', () => {
  const h = { driving: true, noText: true, noVideo: true, noKeyboard: true, noSetup: true, maxLabel: 8, maxItems: 1 }
  assert.deepEqual(normHost(h, true), h)
  assert.equal(normHost({ ...h, maxItems: Infinity, maxLabel: -1 }, true).maxItems, 0)
})

test('selection and confirmation use action identity; background reorder/removal cannot retarget', () => {
  const called: string[] = []
  const actions = ['record', 'project:a', 'save', 'cancel'].map(id => ({ id, label: id, run: () => called.push(id) }))
  const n = new ActionNavigator()
  assert.equal(n.enter(actions)?.id, 'record')
  for (const id of ['project:a', 'save', 'cancel', 'record']) assert.equal(n.move(actions, 1)?.id, id)
  n.move(actions, 1)
  assert.equal(n.apply(actions.toReversed()), true)
  assert.deepEqual(called, ['project:a'])
  assert.equal(n.apply(actions.filter(a => a.id !== 'project:a')), false)
  assert.deepEqual(called, ['project:a'])
  n.close()
  assert.equal(n.open, false)
})


test('Cancel invalidates every executable selection until a new explicit menu selection', () => {
  for (const id of ['save', 'amend', 'replace', 'end', 'ordinary', 'record']) {
    const n = new ActionNavigator(), calls: string[] = []
    const actions = [id, 'other'].map(id => ({ id, label: id, run: () => calls.push(id) }))
    n.enter(actions); n.close()
    assert.equal(n.id, '')
    assert.equal(n.apply(actions), false)
    assert.deepEqual(calls, [])
    n.enter(actions); assert.equal(n.apply(actions), true)
    assert.deepEqual(calls, [id])
  }
})
