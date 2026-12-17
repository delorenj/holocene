import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { clip, initial, readbackMs, selectKey, sendOutcomeText, settled, transition, visiblePanes } from './crank-grid.ts'

const panes = ['a', 'b', 'c', 'd', 'e'].map(key => ({ key, pmName: `PM ${key}`, tabName: key.toUpperCase() }))

test('selection follows server order and is keyed by pane', () => {
  const two = [{ key: 'b', pmName: 'Same', tabName: 'B' }, { key: 'a', pmName: 'Same', tabName: 'A' }]
  assert.equal(selectKey(two, undefined, 1), 'b')
  assert.equal(selectKey(two, 'b', 1), 'a')
  assert.equal(selectKey(two, 'a', 1), 'b')
  assert.equal(selectKey(two, 'b', -1), 'a')
  assert.equal(selectKey([], 'a', 1), undefined)
})

test('a crank is sent only from confirm, and confirm only opens after the readback', () => {
  let s = transition(initial, { type: 'send' }); assert.equal(s.phase, 'idle')
  s = transition(s, { type: 'record', key: 'b' }); assert.equal(s.phase, 'recording')
  assert.equal(transition(s, { type: 'send' }).phase, 'recording')
  assert.equal(transition(s, { type: 'cancel' }).phase, 'idle')
  s = transition(s, { type: 'transcribe' }); assert.equal(s.phase, 'transcribing')
  assert.equal(transition(s, { type: 'readback', attempt: '1' }).phase, 'transcribing', 'no text, no readback')
  s = transition(s, { type: 'readback', attempt: '1', text: 'hello' }); assert.equal(s.phase, 'readback')
  assert.equal(transition(s, { type: 'send' }).phase, 'readback', 'cannot send over the readback')
  assert.equal(transition(s, { type: 'cancel' }).phase, 'idle')
  s = transition(s, { type: 'ready' }); assert.equal(s.phase, 'confirm')
  assert.equal(transition(s, { type: 'record', key: 'c' }).phase, 'confirm', 'no new recording over a pending confirm')
  s = transition(s, { type: 'send' }); assert.equal(s.phase, 'sending')
  assert.equal(transition(s, { type: 'cancel' }).phase, 'sending', 'a send in flight cannot be cancelled')
  s = transition(s, { type: 'done' }); assert.equal(s.phase, 'done')
  assert.equal(settled(s), true)
  assert.equal(transition(s, { type: 'record', key: 'a' }).phase, 'recording')
})

test('driving item limit keeps the selection in view', () => {
  assert.deepEqual(visiblePanes(panes, 'a', 0).map(p => p.key), ['a', 'b', 'c', 'd', 'e'])
  assert.deepEqual(visiblePanes(panes, 'a', 3).map(p => p.key), ['a', 'b', 'c'])
  assert.deepEqual(visiblePanes(panes, 'c', 3).map(p => p.key), ['b', 'c', 'd'])
  assert.deepEqual(visiblePanes(panes, 'e', 3).map(p => p.key), ['c', 'd', 'e'])
  assert.deepEqual(visiblePanes(panes, 'zz', 2).map(p => p.key), ['a', 'b'])
})

test('labels, readback timing and outcomes', () => {
  assert.equal(clip('Green-In-Between', 6), 'Green…')
  assert.equal(clip('Holocene', 0), 'Holocene')
  assert.ok(readbackMs('x'.repeat(100)) > 6_000)
  assert.ok(readbackMs('x'.repeat(10_000)) <= 25_000)
  assert.equal(sendOutcomeText('stale', ''), 'That pane changed. Nothing was sent.')
  assert.match(sendOutcomeText('unconfirmed', ''), /Check the pane/u)
  assert.match(sendOutcomeText('refused', 'busy'), /Refused: busy/u)
})
