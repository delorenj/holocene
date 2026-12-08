import test from 'node:test'
import assert from 'node:assert/strict'
import { displayStatus, limitLabel } from './display.ts'

const longName = 'Agent with a deliberately long selected name'

test('host maxLabel bounds the entire recording and send status, not just the agent name', () => {
  const maxLabel = 18
  const recording = displayStatus(true, longName, 'previous status', maxLabel)
  const sent = displayStatus(false, longName, `sent → ${longName}`, maxLabel)
  const retry = displayStatus(false, longName, `sent → ${longName} (after a retry)`, maxLabel)
  assert.equal(recording, `Recording for ${longName}…`.slice(0, maxLabel))
  assert.equal(sent, `sent → ${longName}`.slice(0, maxLabel))
  assert.equal(retry, `sent → ${longName} (after a retry)`.slice(0, maxLabel))
  assert.ok([recording, sent, retry].every((line) => line.length <= maxLabel))
  assert.equal(limitLabel('5 thinking · 3 off-screen', maxLabel), '5 thinking · 3 off')
  assert.equal(limitLabel('pending upload', 0), 'pending upload', 'no host cap preserves parked copy')
  assert.equal(displayStatus(false, longName, `sent → ${longName}`, 0), `sent → ${longName}`)
})

import { humanStatus, statusCode } from './display.ts'

test('N3: raw mic reason codes never reach the screen or the spoken state; the code stays readable for attributes and logs', () => {
  for (const code of ['permission_needed_announced', 'permission_denied', 'permission_pending_retry']) {
    const raw = `mic unavailable: ${code}`
    const text = displayStatus(false, 'Alpha', raw, 0)
    assert.ok(!text.includes('_') && !text.includes(code), text)
    assert.match(text, /microphone/i)
    assert.equal(statusCode(raw), code)
  }
  assert.match(humanStatus('mic unavailable: native_start_failed'), /Microphone unavailable/)
  assert.match(humanStatus('mic unavailable: NotAllowedError'), /not allowed/i)
  assert.equal(humanStatus('sent → Alpha'), 'sent → Alpha', 'other statuses pass through untouched')
  assert.equal(statusCode('sent → Alpha'), '')
  assert.equal(displayStatus(false, 'Alpha', 'mic unavailable: permission_denied', 18).length, 18, 'host maxLabel still bounds the humanized line')
})

test('HOLOC-95 integration: a pending permission dialog is an unanswered question, never shown or spoken as a refusal', () => {
  // Native F-Q7(b) speaks permission_pending_retry as "awaiting an answer"; the page's own words for it must agree.
  const pending = humanStatus('mic unavailable: permission_pending_retry')
  assert.match(pending, /awaiting an answer/i)
  assert.doesNotMatch(pending, /not allowed|denied/i)
  assert.match(humanStatus('mic unavailable: permission_denied'), /not allowed/i, 'a real denial keeps its refusal wording')
  assert.match(humanStatus('mic unavailable: permission_needed_announced'), /not allowed/i)
})
