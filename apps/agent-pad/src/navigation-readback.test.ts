import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NavigationReadback, navigationProtocol, type NavigationConfirm } from './driving.ts'

test('version selector never downgrades unknown or duplicate protocol', () => {
  assert.equal(navigationProtocol('?surface=wingman'), 'legacy')
  assert.equal(navigationProtocol('?nav=1&surface=wingman'), 'strict-v1')
  for (const q of ['?nav=', '?nav=2', '?nav=1&nav=1', '?%6eav=bogus']) assert.equal(navigationProtocol(q), 'unsupported')
})

function fixture() {
  const readback = new NavigationReadback()
  const offered: { nonce: string; token: string; text: string }[] = []
  const cancelled: string[] = []
  const bridge = {
    navigationCue: (nonce: string, token: string, text: string) => offered.push({ nonce, token, text }),
    cancelNavigation: (_: string, token: string) => cancelled.push(token),
  }
  const summary = { id: 'summary', label: 'Summary for Beta', run() { throw Error('No effects in model tests') } }
  const offer = (target = 'pane-b', action = summary, nonce = 'page-a') => {
    assert.equal(readback.offer(nonce, target, action, action.label, bridge), true)
    const last = offered.at(-1)!
    return { action: 'navigation_confirm', nonce, token: last.token } satisfies NavigationConfirm
  }
  return { readback, offered, cancelled, summary, offer, bridge }
}

test('only exact completed readback authorizes one pane/action confirmation', () => {
  const f = fixture(), event = f.offer()
  assert.equal(f.readback.take(event, 'page-a', 'pane-b', f.summary), false)
  f.readback.state(event.token, 'heard')
  for (const action of ['toggle_record', 'confirm', 'record']) {
    assert.equal(f.readback.take({ ...event, action }, 'page-a', 'pane-b', f.summary), false)
  }
  assert.equal(f.readback.take(event, 'page-a', 'pane-b', f.summary), true)
  assert.equal(f.readback.take(event, 'page-a', 'pane-b', f.summary), false)
})

test('page, target, action, wording and menu generations cannot be substituted', () => {
  for (const replacement of ['page', 'target', 'action', 'wording', 'token']) {
    const f = fixture(), event = f.offer()
    f.readback.state(event.token, 'heard')
    assert.equal(f.readback.take(
      replacement === 'token' ? { ...event, token: 'unrelated-ui-cue' } : event,
      replacement === 'page' ? 'page-b' : 'page-a',
      replacement === 'target' ? 'pane-a' : 'pane-b',
      replacement === 'action' ? { ...f.summary, id: 'crank' }
        : replacement === 'wording' ? { ...f.summary, label: 'Summary for replacement' } : f.summary,
    ), false)
  }
  const f = fixture(), old = f.offer(), current = f.offer()
  assert.notEqual(old.token, current.token)
  f.readback.state(old.token, 'heard')
  assert.equal(f.readback.take(current, 'page-a', 'pane-b', f.summary), false)
  f.readback.state(current.token, 'heard')
  assert.equal(f.readback.take(current, 'page-a', 'pane-b', f.summary), true)
})

test('close, cancel, interruption, replacement and late heard cannot resurrect a selection', () => {
  for (const phase of ['invalidated', 'halt', 'drop', 'incomplete']) {
    const f = fixture(), event = f.offer()
    f.readback.state(event.token, 'heard')
    f.readback.state(event.token, phase)
    f.readback.state(event.token, 'heard')
    assert.equal(f.readback.take(event, 'page-a', 'pane-b', f.summary), false)
    assert.deepEqual(f.cancelled, [event.token])
  }
  const f = fixture(), event = f.offer()
  f.readback.invalidate()
  f.readback.state(event.token, 'heard')
  assert.equal(f.readback.take(event, 'page-a', 'pane-b', f.summary), false)
})

test('missing native protocol or page identity fails closed, without synthesizing completion', () => {
  const f = fixture()
  assert.equal(f.readback.offer('', 'pane-b', f.summary, 'Summary', f.bridge), false)
  assert.equal(f.readback.offer('page-a', 'pane-b', f.summary, 'Summary', {}), false)
  assert.equal(f.readback.offer('page-a', 'pane-b', undefined, 'Summary', f.bridge), false)
  assert.deepEqual(f.offered, [])
})
