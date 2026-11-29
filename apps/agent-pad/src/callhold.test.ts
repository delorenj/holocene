import test from 'node:test'
import assert from 'node:assert/strict'
import { CALL_FAIL_GRACE_MS, CALL_RECHECK_MS, CALL_TRUST_MS, CALL_UNKNOWN, PROGRESS_CUT_MS, carDeadline, callShift, failsToForgive, holding, noteCall, noteCallRefusal, onCallStart, parseCall, progressToCut, recheckDue, requeueHead } from './callhold.ts'
import { claimAnswer, noteClaim, startPlan, startVerdict } from './claim.ts'
import { parsePush } from './push.ts'

const T = 1_700_000_000_000

test('the call event and the endpoint body parse; junk does not', () => {
  assert.deepEqual(parseCall('{"on_call":true,"call":"in_call","since":1763300000}'), { onCall: true, call: 'in_call', since: 1763300000 })
  assert.deepEqual(parseCall({ on_call: true, call: 'ringing', since: 1763300000, device: 'S26', age_s: 3, gate: false }),
    { onCall: true, call: 'ringing', since: 1763300000, gate: false })
  assert.deepEqual(parseCall({ on_call: false, call: null, since: null }), { onCall: false, call: null, since: null })
  assert.deepEqual(parseCall({ on_call: false, call: 'in_call', since: 5 }), { onCall: false, call: null, since: null }, 'off a call carries no kind')
  assert.deepEqual(parseCall({ on_call: true, call: 'In Call!', since: -1 }), { onCall: true, call: null, since: null }, 'a bad kind or time is dropped, the flag kept')
  assert.equal(parseCall('not json'), null)
  assert.equal(parseCall({ call: 'in_call' }), null, 'no on_call flag')
  assert.equal(parseCall({ on_call: 'yes' }), null)
  assert.equal(parseCall(null), null)
})

test('a call is held on every other surface; only validated, live, server-issued car presence exempts the car', () => {
  const car = { on_call: true, call: 'in_call', since: 1763300000, gate: true, in_car: true,
    car_device: 'car-device-0078', car_since: '2020-01-01T00:00:00Z', car_expires_at: T / 1000 + 12 }
  const parsed = parseCall(car)!
  const on = noteCall(CALL_UNKNOWN, parsed, T)
  assert.equal(parsed.carUntil, T + 12_000)
  assert.equal(holding(on, T, true), false)
  assert.equal(holding(on, T, false), true, 'a browser on the same event still holds')
  assert.equal(holding(on, T + 11_999, true), false)
  assert.equal(holding(on, T + 12_000, true), true, 'the absolute deadline is not renewed by client receipt')
  assert.equal(holding(on, T + CALL_TRUST_MS, true), false, 'the old call fail-open still applies')
  assert.equal(holding(noteCall(on, { ...parsed, carUntil: undefined }, T + 200), T + 201, true), true,
    'loss during the same call resumes the hold immediately')
  assert.equal(holding(noteCall(on, { ...parsed, carUntil: T + 40_000 }, T + 200), T + 201, true), false,
    'reconnect during the same call resumes car speech')
  assert.equal(holding(noteCallRefusal(on, T + 300), T + 301, true), true,
    'a proxy refusal wins over stale car presence')
  assert.equal(holding(noteCall(CALL_UNKNOWN, { ...parsed, gate: false, carUntil: undefined }, T), T + 1, true), false)
})

test('missing, malformed, and expired car evidence never exempts a known call', () => {
  const good = { in_car: true, car_device: 'car-device-0078', car_since: '2020-01-01T00:00:00Z', car_expires_at: T / 1000 + 10 }
  const bad = [ {}, { in_car: 'true' }, { car_device: null }, { car_device: 'car-device-0078\n' },
    { car_since: 'yesterday' }, { car_since: '2026-01-01' }, { car_expires_at: null },
    { car_expires_at: true }, { car_expires_at: '9999999999' }, { car_expires_at: Infinity },
    { car_expires_at: (Date.parse(good.car_since) / 1000) - 1 } ]
  for (const extra of bad) {
    const fields = { ...good, ...extra }
    if (Object.keys(extra).length === 0) delete (fields as Partial<typeof good>).in_car
    assert.equal(carDeadline(fields), undefined, JSON.stringify(extra))
    const on = noteCall(CALL_UNKNOWN, parseCall({ on_call: true, call: 'in_call', since: 1, ...fields })!, T)
    assert.equal(holding(on, T, true), true)
  }
  const old = noteCall(CALL_UNKNOWN, parseCall({ on_call: true, ...good, car_expires_at: T / 1000 - 1 })!, T)
  assert.equal(holding(old, T, true), true)
})


test('car presence timestamp components must round-trip without calendar normalization', () => {
  const T = Date.parse('2026-11-29T00:00:00Z')
  const car = { on_call: true, call: 'in_call', since: 1, gate: true, in_car: true,
    car_device: 'car-device-0078', car_expires_at: T / 1000 + 60 }
  for (const since of ['2026-02-30T00:00:00Z', '2025-02-29T00:00:00Z', '2026-04-31T00:00:00Z',
    '2026-01-01T24:00:00Z', '2026-00-01T00:00:00Z', '2026-13-01T00:00:00Z', '2026-01-01T00:60:00Z']) {
    const info = parseCall({ ...car, car_since: since })!
    assert.equal(info.carUntil, undefined, since)
    assert.equal(holding(noteCall(CALL_UNKNOWN, info, T), T, true), true, since)
  }
  for (const since of ['2024-02-29T00:00:00Z', '2026-02-28T23:59:59Z', '2026-04-30T00:00:00Z']) {
    assert.equal(carDeadline({ ...car, car_since: since }), T + 60_000, since)
  }
})

test('the call event never reads as a memo fact (the memo parser is untouched)', () => {
  assert.equal(parsePush('{"on_call":true,"call":"in_call","since":1}'), null)
})

test('fail-open: nothing known, an old report or a call the proxy stopped confirming holds nothing', () => {
  assert.equal(holding(CALL_UNKNOWN, T), false)
  const on = noteCall(CALL_UNKNOWN, { onCall: true, call: 'in_call', since: 1 }, T)
  assert.equal(holding(on, T + 1000), true)
  assert.equal(holding(on, T + CALL_TRUST_MS - 1), true)
  assert.equal(holding(on, T + CALL_TRUST_MS), false, 'unconfirmed for CALL_TRUST_MS: forgotten')
  assert.equal(holding(noteCall(on, { onCall: false, call: null, since: null }, T + 5000), T + 5001), false)
})

test('the kill switch: a proxy that reports gate off is not obeyed by the pad; a push event without it keeps it', () => {
  const off = noteCall(CALL_UNKNOWN, { onCall: false, call: null, since: null, gate: false }, T)
  const on = noteCall(off, { onCall: true, call: 'in_call', since: 1 }, T + 1000)
  assert.equal(on.gate, false)
  assert.equal(holding(on, T + 1001), false)
  assert.equal(holding(noteCall(on, { onCall: true, call: 'in_call', since: 1, gate: true }, T + 2000), T + 2001), true)
})

test('an on-call claim refusal starts the hold even before the push event, and keeps a known kind', () => {
  const r = noteCallRefusal(CALL_UNKNOWN, T)
  assert.equal(holding(r, T + 1), true)
  assert.equal(r.call, null)
  const known = noteCall(CALL_UNKNOWN, { onCall: true, call: 'ringing', since: 9 }, T)
  assert.equal(noteCallRefusal(known, T + 1000).call, 'ringing')
  // a refusal means the gate is on, whatever the pad last heard
  assert.equal(noteCallRefusal({ ...known, gate: false }, T + 1000).gate, true)
})

test('transitions: start mutes, end resumes, nothing else fires', () => {
  assert.equal(callShift(false, true), 'start')
  assert.equal(callShift(true, false), 'end')
  assert.equal(callShift(true, true), null)
  assert.equal(callShift(false, false), null)
})

test('the endpoint is re-read only while a call is believed, every CALL_RECHECK_MS', () => {
  const on = noteCall(CALL_UNKNOWN, { onCall: true, call: 'in_call', since: 1 }, T)
  assert.equal(recheckDue(on, T, T + CALL_RECHECK_MS - 1), false)
  assert.equal(recheckDue(on, T, T + CALL_RECHECK_MS), true)
  assert.equal(recheckDue(CALL_UNKNOWN, 0, T), false, 'not on a call: the push stream and the reconnect read are enough')
  // the push stream is down or half-open: its call event cannot arrive, so the endpoint is read at the same pace
  assert.equal(recheckDue(CALL_UNKNOWN, T, T + CALL_RECHECK_MS, false), true)
  assert.equal(recheckDue(CALL_UNKNOWN, T, T + CALL_RECHECK_MS - 1, false), false)
})

test('play failures just before the call event are the call\'s; older ones stand', () => {
  assert.deepEqual(failsToForgive({ a: T - 1000, b: T - CALL_FAIL_GRACE_MS - 1 }, T), ['a'])
  assert.deepEqual(failsToForgive({}, T), [])
})

test('the call start: a reply is requeued at the head, a progress clip is dropped, silence is left alone', () => {
  assert.equal(onCallStart('reply'), 'requeue')
  assert.equal(onCallStart('progress'), 'drop')
  assert.equal(onCallStart(null), 'none')
  assert.deepEqual(requeueHead(['replies/b', 'replies/a', 'replies/c'], 'replies/a'), ['replies/a', 'replies/b', 'replies/c'])
  assert.deepEqual(requeueHead(['replies/b'], 'replies/a'), ['replies/a', 'replies/b'], 'a reply no longer queued goes back on')
  assert.deepEqual(requeueHead(['replies/a', 'replies/b'], 'replies/a'), ['replies/a', 'replies/b'])
})

test('only progress clips that may still sound are cut in the host', () => {
  const handed = new Map([['m-recent', T - 1000], ['m-old', T - PROGRESS_CUT_MS - 1]])
  assert.deepEqual(progressToCut(handed, T), ['m-recent'])
  assert.deepEqual(progressToCut(new Map(), T), [])
})

test('a claim refused for the call is wait-at-the-head: never a skip, never a play, never forgets the phone', () => {
  assert.equal(claimAnswer(200, { ok: false, on_call: true, owner: 'car' }), 'call')
  assert.equal(claimAnswer(200, { ok: false, on_call: true, owner: 'phone' }), 'call', 'the owner is settled after the hang-up')
  assert.equal(claimAnswer(200, { ok: false, on_call: false, owner: 'phone' }), 'phone')
  assert.equal(claimAnswer(200, { ok: true, on_call: true }), 'car', 'a yes (gate off) is a yes')
  assert.equal(startVerdict('play', 'call'), 'call', 'even on a live hold: the proxy refused it')
  assert.equal(startVerdict('claim', 'call'), 'call')
  // a refusal replaces a live hold: no start is made on a hold the proxy did not renew
  const held = noteClaim(undefined, 'car', T)
  const refused = noteClaim(held, 'call', T + 1000)
  assert.equal(refused?.answer, 'call')
  assert.equal(startPlan(refused, T + 1500), 'claim')
  // the phone's take stands
  const phone = noteClaim(undefined, 'phone', T)
  assert.equal(noteClaim(phone, 'call', T + 1000), phone)
  assert.equal(startPlan(noteClaim(phone, 'call', T + 1000), T + 2000), 'skip')
})
