// Quiet on a call: the page's own wiring (main.tsx), not only the pure rules in callhold.ts. The real closures are cut
// out of main.tsx and run in a sandbox (as heard.test.ts does), with the host, the proxy and the clock faked, so a change
// that makes a call stop count as a failure, release a reply to the phone or forget an owed start fails here.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import vm from 'node:vm'
import { OperatorObserver } from './operator.ts'
import * as callhold from './callhold.ts'
import { CALL_FAIL_GRACE_MS, CALL_UNKNOWN } from './callhold.ts'
import { CLAIM_CONFIRM_MAX_MS, CLAIM_RENEW_MS, CLAIM_WAIT_MS, claimAnswer, confirmDue, holdDue, noteClaim, phoneRecheckDue, PHONE_RECHECK_MAX_MS, startPlan, startVerdict } from './claim.ts'
import { PLAY_STRIKES, isFocusFailure, retryPlan } from './pace.ts'
import { pushLive } from './push.ts'

const page = readFileSync(new URL('./main.tsx', import.meta.url), 'utf8')
const cut = (start: string, end: string) => {
  const a = page.indexOf(start)
  const b = page.indexOf(end, a)
  assert.ok(a >= 0 && b > a, `main.tsx no longer has ${start} ... ${end}`)
  return page.slice(a, b)
}
const code = stripTypeScriptTypes([
  cut('  const onCallNow = ', '  // A successful refresh'),
  cut('  // A push `call` event or an on_call refusal: newer', '  const refreshFlights = '),
  cut('pump.current = async () => {', '  // Browser (no host speech queue)'),
  cut('const passGate = async', '  // A waiting reply renews'),
  cut('let tick = Date.now()', '    return () => window.clearInterval(t)'),
  cut('const playFailed = ', '  // The host\'s native player reports'),
  cut(';(window as any).__hnPlayback = ', '    return () => { delete (window as any).__hnPlayback }'),
  cut('const callStopped = ', '  const askOperatorRef = '),
  cut('const sayProgress = async', '  const pollFlightsRef = '),
  cut('const feedStream = async', '  pump.current = async () => {'),
  'globalThis.api = { claimReply, passGate, playFailed, callStopped, muteForCall, evalCall, askOperator, applyCallRef, callEvent, onCallNow, sayProgress, feedStream };',
].join('\n'), { mode: 'strip' })

const A = 'replies/2026/11/16/aaaa.ogg'
const B = 'replies/2026/11/16/bbbb.ogg'

type Proxy = { claim: (body: { action: string; reply_key: string }) => unknown; operator: () => unknown }

function sandbox(host: 'car' | 'browser' = 'car') {
  let now = 1_700_000_000_000
  const sent: { action: string; reply_key: string }[] = []
  const timers: (() => void)[] = []
  let interval: (() => void) | null = null
  const proxy: Proxy = { claim: () => ({ ok: true }), operator: () => ({ on_call: false, call: null, since: null, gate: true }) }
  let operatorGate: Promise<void> = Promise.resolve()
  const native = { stops: 0, plays: [] as string[], stopReply() { this.stops++ }, playReply(k: string) { this.plays.push(k) } }
  const audio = { paused: 0, src: '', pause() { this.paused++ }, play: async () => {} }
  const ctx: Record<string, unknown> = {
    Date: { now: () => now }, URL: { createObjectURL: () => 'blob:x' },
    window: {
      setTimeout: (f: () => void) => { timers.push(f); return timers.length },
      setInterval: (f: () => void) => { interval = f; return 1 },
      clearInterval() {}, clearTimeout() {},
      HoloceneNative: { interruptSummary: (nonce: string) => { assert.equal(nonce, 'fixture-page'); log.push('summary:interrupt') } },
    },
    useRef: (v: unknown) => ({ current: v }),
    HOST_KIND: host, DEVICE: { id: 'car-1' }, BUCKET_BASE: 'http://fixture.invalid',
    browserWithdrawalOutput: { start: (el: typeof audio) => el.play(), stop: async () => {} },
    withdrawalAdmission: { allows: () => true, grant: () => ({}), valid: () => true, verify: async () => true, permit: () => '{}', listToken: () => 0 }, // Isolate call handling with admitted fixtures.
    CLAIM_WAIT_MS, CLAIM_RENEW_MS, CALL_FETCH_MS: callhold.CALL_FETCH_MS, PLAY_STRIKES, PHONE_RECHECK_MAX_MS,
    ...callhold, claimAnswer, noteClaim, startPlan, startVerdict, confirmDue, holdDue, phoneRecheckDue, isFocusFailure, retryPlan, pushLive,
    fetchWithin: async (url: string, _ms: number, read: (r: unknown) => Promise<unknown>, init: { body?: string } = {}) => {
      let body: unknown
      if (url.startsWith('/upload/claim')) {
        const b = JSON.parse(init.body || '{}')
        sent.push({ action: b.action, reply_key: b.reply_key })
        body = await proxy.claim(b)
      } else if (url.startsWith('/upload/operator')) {
        await operatorGate
        body = proxy.operator()
      } else throw Error(`unexpected fetch ${url}`)
      if (body === undefined) throw Error('no answer')
      return read({ status: 200, json: async () => body })
    },
    // refs
    callState: { current: CALL_UNKNOWN }, callHeld: { current: false }, callAsked: { current: 0 },
    callEventAt: { current: 0 }, callReadAsked: { current: 0 },
    playingKey: { current: '' }, playAttempt: { current: null }, playingProgress: { current: false }, streaming: { current: null },
    startedKeys: { current: new Set<string>() }, units: { current: new Map([[A, {}], [B, {}]]) },
    flights: { current: new Map() }, chunkBlobs: { current: new Map() },
    queue: { current: [B] }, progressQ: { current: [] }, progressHanded: { current: new Map() }, progressGeneration: { current: new Map() },
    audioRef: { current: audio }, focusFails: { current: {} }, loadFails: { current: {} }, failedAt: { current: {} },
    claims: { current: new Map() }, unconfirmed: { current: new Map<string, number>() }, holdInflight: { current: new Map() },
    recordingRef: { current: false }, arming: { current: false }, unlockedRef: { current: true },
    beaconsSent: { current: new Set() }, replyBytes: { current: 0 }, phoneTook: { current: new Map() },
    pump: { current: () => { log.push('pump') } },
    // the rest of the page, faked
    setOnCall() {}, setLastReply() {}, setStatus: (s: string) => log.push(`status:${s}`),
    speak: (e: { t: string }) => log.push(`speak:${e.t}`), report: (p: string) => log.push(`report:${p}`),
    finish: (k: string) => log.push(`finish:${k}`), park: (k: string) => log.push(`park:${k}`),
    leaveToPhone: (k: string) => log.push(`phone:${k}`), waitForProxy: (k: string) => log.push(`wait:${k}`),
    dropBarged: () => false, beacon() {}, playProgress() {}, forgetPhoneTake() {}, lookAtPhoneTake() {},
    mayPlayProgress: () => true,
    nativeDigest: () => 'fixture-page', digestNonce: { current: 'fixture-page' },
    cancelEntry: { current: () => log.push('summary:cancel-entry') },
    nativeSpeech: () => null, nativeChunks: () => null, nativeReply: () => (host === 'car' ? native : null),
    nextUnit: (q: string[]) => (q.length ? { key: q[0], plan: 'file' } : null),
    getBlob: async () => ({ size: 10 }), blobToBase64: async () => 'eA==', replyExt: () => 'ogg',
    readyChunks: (u: { chunks: Record<number, string> }, from: number) => Object.keys(u.chunks).map(Number).filter((i) => i >= from),
  }
  const observer = new OperatorObserver(host === 'car', (async (url: string, init: any) =>
    (ctx.fetchWithin as any)(url, callhold.CALL_FETCH_MS, async (r: any) => ({ ok: true, status: r.status, json: r.json }), init)) as any, () => now, null)
  ctx.operatorCalls = observer
  const log: string[] = []
  vm.createContext(ctx)
  vm.runInContext(code, ctx)
  observer.subscribe(() => (ctx.api as any).applyCallRef.current(observer.state))
  // the cut assigns the real pump: kept for the browser test, and a recorder stands in so a resume is seen
  const pump = ctx.pump as { current: () => unknown }
  const realPump = pump.current
  pump.current = () => { log.push('pump') }
  const api = ctx.api as {
    claimReply: (k: string, a: string) => Promise<string>; passGate: (k: string, g: unknown) => Promise<boolean>
    callStopped: (k: string) => void; muteForCall: () => void; evalCall: () => void; askOperator: () => Promise<void>
    applyCallRef: { current: (s: unknown) => void }; callEvent: (s: unknown) => void; onCallNow: () => boolean; playFailed: (k: string, t: string, d?: string) => void
    sayProgress: (f: unknown, pick: { key: string; seq: number; hold?: true }) => Promise<void>; feedStream: () => Promise<void>
  }
  const r = <T,>(name: string) => (ctx[name] as { current: T })
  const call = (onCall: boolean) => api.callEvent(callhold.noteCall(r<callhold.CallState>('callState').current, { onCall, call: onCall ? 'in_call' : null, since: onCall ? 1 : null }, now))
  const flush = () => new Promise((res) => setImmediate(res))
  return {
    ctx, api, r, log, realPump, sent, timers, native, audio, proxy, call, flush,
    tick: () => interval?.(), advance: (ms: number) => { now += ms }, get now() { return now },
    holdOperator: () => { let open = () => {}; operatorGate = new Promise((res) => { open = res }); return () => open() },
    hn: (k: string, phase: string, detail = '') => (ctx.window as { __hnPlayback: (k: string, p: string, d: string) => void }).__hnPlayback(k, phase, detail),
  }
}

test('a call stops the playing reply: back at the head, no strike, no release, its start forgotten, its tries back', () => {
  const s = sandbox()
  s.r<string>('playingKey').current = A
  s.r<Set<string>>('startedKeys').current.add(A)
  s.r<Record<string, number>>('loadFails').current[A] = 1 // the ring's error landed before the call event
  s.r<Record<string, number>>('focusFails').current[A] = 4
  s.call(true)
  assert.ok(s.log.includes('summary:cancel-entry'), 'call cancels pending deliberate-entry narration')
  assert.ok(s.log.includes('summary:interrupt'), 'call invalidates native summary delivery')
  assert.equal(s.native.stops, 1, 'muted through the host')
  assert.deepEqual(s.r<string[]>('queue').current, [A, B], 'back at the head of the queue')
  assert.equal(s.r<string>('playingKey').current, '', 'the speaking tile clears (the watchdog is disarmed with it)')
  assert.equal(s.r<Set<string>>('startedKeys').current.has(A), false, 'its replay claims its start again')
  assert.equal(s.r<Record<string, number>>('loadFails').current[A], undefined, 'no strike carried past the call')
  assert.equal(s.r<Record<string, number>>('focusFails').current[A], undefined)
  assert.deepEqual(s.sent, [], 'nothing released to the phone')
  assert.ok(!s.log.some((l) => l.startsWith('finish:') || l.startsWith('report:')), 'not finished, not marked heard')
  // the hang-up pumps the queue again
  s.log.length = 0
  s.call(false)
  assert.ok(s.log.includes('pump'))
})

test('the host\'s error while on a call is a call stop, not a failure', () => {
  const s = sandbox()
  s.call(true)
  assert.ok(s.log.includes('summary:cancel-entry'), 'call cancels pending deliberate-entry narration')
  assert.ok(s.log.includes('summary:interrupt'), 'call invalidates native summary delivery')
  s.r<string>('playingKey').current = A
  s.hn(A, 'error', 'focus_lost')
  assert.equal(s.r<Record<string, number>>('loadFails').current[A], undefined)
  assert.equal(s.r<Record<string, number>>('focusFails').current[A], undefined)
  assert.deepEqual(s.r<string[]>('queue').current, [A, B])
  assert.deepEqual(s.sent, [])
  assert.ok(!s.log.some((l) => l.includes('play failed')))
})

test('failures counted just before the call event (the ring came first) are forgiven at the call start', () => {
  const s = sandbox()
  s.r<string>('playingKey').current = A
  s.api.playFailed(A, 'play failed: host player', 'error') // a plain error: a strike, retried later
  assert.equal(s.r<Record<string, number>>('loadFails').current[A], 1)
  s.r<string>('playingKey').current = '' // waiting for its retry, so nothing plays when the call event lands
  s.advance(CALL_FAIL_GRACE_MS - 1000)
  s.call(true)
  assert.ok(s.log.includes('summary:cancel-entry'), 'call cancels pending deliberate-entry narration')
  assert.ok(s.log.includes('summary:interrupt'), 'call invalidates native summary delivery')
  assert.equal(s.r<Record<string, number>>('loadFails').current[A], undefined, 'the strike was the call\'s')
  // an old failure is the reply's own and stands
  const t = sandbox()
  t.r<string>('playingKey').current = A
  t.api.playFailed(A, 'play failed: host player', 'error')
  t.advance(CALL_FAIL_GRACE_MS + 1000)
  t.call(true)
  assert.equal(t.r<Record<string, number>>('loadFails').current[A], 1)
})

test('browser: a call pausing play() mid-start (AbortError) is no strike', async () => {
  const s = sandbox('browser')
  s.r<string[]>('queue').current = [A, B]
  let reject: (e: Error) => void = () => {}
  s.audio.play = () => new Promise<void>((_, rej) => { reject = rej })
  const running = s.realPump() as Promise<void>
  await s.flush()
  assert.equal(s.r<string>('playingKey').current, A, 'play() is out')
  s.call(true)
  assert.ok(s.log.includes('summary:cancel-entry'), 'call cancels pending deliberate-entry narration')
  assert.ok(s.log.includes('summary:interrupt'), 'call invalidates native summary delivery')
  reject(Object.assign(new Error('The play() request was interrupted by a call to pause()'), { name: 'AbortError' }))
  await running
  assert.equal(s.r<Record<string, number>>('loadFails').current[A], undefined)
  assert.ok(!s.log.some((l) => l.includes('play failed')), 'no failure line')
  assert.deepEqual(s.r<string[]>('queue').current, [A, B])
})

test('an owed start the proxy refuses for the call stays owed, and its clock stops during the call', async () => {
  const s = sandbox()
  s.r<string[]>('queue').current = []
  const owed = s.r<Map<string, number>>('unconfirmed').current
  // played on a live hold while the proxy was down: its start went unanswered
  s.proxy.claim = () => undefined
  await s.api.claimReply(A, 'start')
  assert.ok(owed.has(A))
  // the proxy is back, but the phone rings: the re-send is refused for the call
  s.proxy.claim = () => ({ ok: false, on_call: true, owner: 'car' })
  await s.api.claimReply(A, 'start')
  assert.ok(owed.has(A), 'a call refusal settles nothing')
  assert.equal(s.api.onCallNow(), true, 'and the pad holds for the call')
  // a long call: the re-send stops, and the owed start does not age out
  const since = owed.get(A)!
  for (let i = 0; i < 6; i++) { s.advance(CLAIM_CONFIRM_MAX_MS / 4); s.call(true); s.tick() }
  assert.ok(owed.has(A), 'still owed after a call longer than CLAIM_CONFIRM_MAX_MS')
  assert.ok(owed.get(A)! > since)
  // the hang-up: re-sent, and the proxy's yes settles it
  s.call(false)
  s.proxy.claim = () => ({ ok: true })
  s.sent.length = 0
  s.tick()
  await s.flush()
  assert.deepEqual(s.sent, [{ action: 'start', reply_key: A }], 're-sent once the call is over')
  assert.equal(owed.has(A), false)
})

test('a start refused for the call while its audio still plays is owed; one the call cut is not', async () => {
  for (const crossed of [true, false]) {
    const s = sandbox()
    s.r<string[]>('queue').current = []
    let answer: (b: unknown) => void = () => {}
    s.proxy.claim = () => new Promise((res) => { answer = res })
    s.r<string>('playingKey').current = A
    s.r<Set<string>>('startedKeys').current.add(A)
    const p = s.api.claimReply(A, 'start')
    s.advance(5)
    if (crossed) s.call(false) // the hang-up report lands while the start is out: the refusal is old news
    answer({ ok: false, on_call: true })
    await p
    const owed = s.r<Map<string, number>>('unconfirmed').current.has(A)
    if (crossed) {
      assert.equal(s.api.onCallNow(), false, 'the crossed refusal is not taken as a call')
      assert.equal(s.native.stops, 0, 'so the audio goes on')
      assert.equal(owed, true, 'and its start is re-sent until the proxy records it')
    } else {
      assert.equal(s.api.onCallNow(), true)
      assert.equal(s.native.stops, 1, 'the refusal mutes it')
      assert.equal(owed, false, 'the cut reply claims its replay\'s start itself')
      assert.deepEqual(s.r<string[]>('queue').current, [A])
    }
  }
})

test('a call verdict the pad did not take as a call asks again shortly; one it did waits for the hang-up', async () => {
  const s = sandbox()
  s.r<string>('playingKey').current = A
  assert.equal(await s.api.passGate(A, { answer: Promise.resolve('call'), plan: 'claim' }), false)
  assert.equal(s.timers.length, 1, 'not on a call (the refusal crossed the hang-up): pumped again shortly')
  s.timers[0]()
  assert.ok(s.log.includes('pump'))
  const t = sandbox()
  t.call(true)
  t.r<string>('playingKey').current = A
  assert.equal(await t.api.passGate(A, { answer: Promise.resolve('call'), plan: 'play' }), false)
  assert.equal(t.timers.length, 0, 'on a call: the hang-up pumps')
  assert.equal(t.r<string>('playingKey').current, '')
})

test('an endpoint presence-only change during one call resumes car speech and loss requeues it without a strike', async () => {
  const s = sandbox()
  const car = { on_call: true, call: 'in_call', since: 1, gate: true, in_car: true,
    car_device: 'car-device-0078', car_since: '2020-01-01T00:00:00Z', car_expires_at: s.now / 1000 + 30 }
  s.proxy.operator = () => ({ ...car, in_car: false, car_device: null, car_since: null, car_expires_at: null })
  await s.api.askOperator()
  assert.equal(s.api.onCallNow(), true)
  s.proxy.operator = () => car
  s.advance(100)
  await s.api.askOperator()
  assert.equal(s.api.onCallNow(), false)
  assert.ok(s.log.includes('pump'), 'presence-only connect resumes a waiting reply')
  s.r<string>('playingKey').current = A
  s.r<Set<string>>('startedKeys').current.add(A)
  s.proxy.operator = () => ({ ...car, in_car: false, car_device: null, car_since: null, car_expires_at: null })
  s.advance(100)
  await s.api.askOperator()
  assert.equal(s.api.onCallNow(), true, 'same call, presence lost')
  assert.equal(s.native.stops, 1)
  assert.deepEqual(s.r<string[]>('queue').current, [A, B])
  assert.equal(s.r<Record<string, number>>('loadFails').current[A], undefined)
  assert.deepEqual(s.sent, [], 'no reply released to the phone')
  s.advance(100)
  s.api.callEvent(callhold.noteCall(s.r<callhold.CallState>('callState').current, callhold.parseCall(car)!, s.now))
  assert.equal(s.api.onCallNow(), false, 'reconnect during the same call resumes the queue')
  assert.equal(s.native.stops, 1)
})

test('real progress and chunk handoff permit live car audio on a call, then stop on presence loss or expiry', async () => {
  const s = sandbox()
  const car = { on_call: true, call: 'in_call', since: 1, gate: true, in_car: true,
    car_device: 'car-device-0078', car_since: '2020-01-01T00:00:00Z', car_expires_at: s.now / 1000 + 10 }
  s.proxy.operator = () => car
  await s.api.askOperator()
  const handed: string[] = []
  s.ctx.nativeSpeech = () => ({ speechProgress: (_m: string, seq: number) => handed.push(`progress:${seq}`) })
  s.ctx.nativeChunks = () => ({ playReplyChunk: (_k: string, i: number) => handed.push(`chunk:${i}`) })
  const f = { memoId: 'm', progressSeq: 0, finalAt: 0 }
  await s.api.sayProgress(f, { key: 'progress/one.ogg', seq: 1, hold: true })
  assert.deepEqual(handed, ['progress:1'])
  s.r<Map<string, unknown>>('units').current.set(A, { chunks: { 1: 'c1' }, n: 1 })
  const stream = { unit: A, offered: new Set<number>(), gate: null, busy: false, again: false, fails: 0 }
  s.r<typeof stream | null>('streaming').current = stream
  await s.api.feedStream()
  assert.deepEqual(handed, ['progress:1', 'chunk:1'])
  s.r<typeof stream | null>('streaming').current = null
  s.advance(10_001)
  s.api.evalCall()
  assert.equal(s.api.onCallNow(), true, 'server-issued deadline restores the call hold')
  await s.api.sayProgress(f, { key: 'progress/two.ogg', seq: 2 })
  assert.deepEqual(handed, ['progress:1', 'chunk:1'])
  const next = { ...stream, offered: new Set<number>(), busy: false, again: false }
  s.r<typeof stream | null>('streaming').current = next
  await s.api.feedStream()
  assert.deepEqual(handed, ['progress:1', 'chunk:1'], 'no second chunk handed to the host')
  assert.equal(next.offered.size, 0)
})


test('full-reply encoding cannot outlive car presence and resurrect a call-stopped reply', async () => {
  for (const transition of ['expiry', 'expiry-evaluated', 'new-call'] as const) {
    const s = sandbox()
    const car = { on_call: transition !== 'new-call', call: transition !== 'new-call' ? 'in_call' : null, since: 1, gate: true, in_car: true,
      car_device: 'car-device-0078', car_since: '2020-01-01T00:00:00Z', car_expires_at: s.now / 1000 + 5 }
    s.proxy.operator = () => car
    await s.api.askOperator()
    s.r<string[]>('queue').current = [A, B]
    let finishEncoding: (b64: string) => void = () => {}
    let encoding = false
    s.ctx.blobToBase64 = () => new Promise<string>((resolve) => { encoding = true; finishEncoding = resolve })
    const running = s.realPump()
    await s.flush()
    assert.equal(encoding, true, 'full reply reached its asynchronous encode')
    assert.deepEqual(s.native.plays, [])
    s.advance(5_001)
    if (transition === 'new-call') s.call(true)
    if (transition === 'expiry-evaluated') s.api.evalCall()
    assert.equal(s.api.onCallNow(), true, 'the active call holds once presence expires')
    const stopsBeforeCompletion = s.native.stops
    finishEncoding('encoded-after-expiry')
    await running
    assert.deepEqual(s.native.plays, [], 'expired callback never hands audio to the host')
    assert.equal(s.native.stops, stopsBeforeCompletion, 'no late generic stop from an obsolete callback')
    assert.equal(s.r<string>('playingKey').current, '')
    assert.deepEqual(s.r<string[]>('queue').current, [A, B], 'reply stays at the head for retry')
    assert.equal(s.r<Record<string, number>>('loadFails').current[A], undefined)
    assert.equal(s.r<Set<string>>('startedKeys').current.has(A), false)
    assert.ok(s.sent.every((b) => b.action === 'hold'), 'no start or release to the phone')
    assert.ok(!s.log.some((l) => l.startsWith('finish:') || l.startsWith('report:')))
    s.advance(1)
    s.call(false)
    s.ctx.blobToBase64 = async () => 'fresh-encoding-after-hangup'
    await s.realPump()
    assert.deepEqual(s.native.plays, [A], 'hang-up retry still plays the owed reply exactly once')
  }
})

test('an impossible calendar date from an operator read never enables page cue or chunk playback', async () => {
  for (const since of ['2026-02-30T00:00:00Z', '2025-02-29T00:00:00Z', '2026-04-31T00:00:00Z', '2026-01-01T24:00:00Z']) {
    const s = sandbox()
    s.advance(Date.parse('2026-11-29T00:00:00Z') - s.now)
    s.proxy.operator = () => ({ on_call: true, call: 'in_call', since: 1, gate: true, in_car: true,
      car_device: 'car-device-0078', car_since: since, car_expires_at: s.now / 1000 + 60 })
    await s.api.askOperator()
    assert.equal(s.api.onCallNow(), true, since)
    const handed: string[] = []
    s.ctx.nativeSpeech = () => ({ speechProgress: () => handed.push('cue') })
    s.ctx.nativeChunks = () => ({ playReplyChunk: () => handed.push('chunk') })
    await s.api.sayProgress({ memoId: 'calendar', progressSeq: 0, finalAt: 0 }, { key: 'progress/calendar.ogg', seq: 1, hold: true })
    s.r<Map<string, unknown>>('units').current.set(A, { chunks: { 1: 'calendar-chunk' }, n: 1 })
    s.r<unknown>('streaming').current = { unit: A, offered: new Set<number>(), gate: null, busy: false, again: false, fails: 0 }
    await s.api.feedStream()
    assert.deepEqual(handed, [], since)
  }
})

test('a proxy refusal overrides previously valid car presence and browser never gets the car exception', async () => {
  const s = sandbox()
  const car = { on_call: true, call: 'in_call', since: 1, gate: true, in_car: true,
    car_device: 'car-device-0078', car_since: '2020-01-01T00:00:00Z', car_expires_at: s.now / 1000 + 30 }
  s.proxy.operator = () => car
  await s.api.askOperator()
  assert.equal(s.api.onCallNow(), false)
  s.advance(1)
  s.proxy.claim = () => ({ ok: false, on_call: true })
  assert.equal(await s.api.claimReply(A, 'hold'), 'call')
  assert.equal(s.api.onCallNow(), true, 'the authoritative claim refusal supersedes a cached exemption')
  const b = sandbox('browser')
  b.proxy.operator = () => car
  await b.api.askOperator()
  assert.equal(b.api.onCallNow(), true, 'browser host cannot claim car presence')
  b.r<string>('playingKey').current = A
  b.advance(31_000)
  b.api.evalCall()
  assert.equal(b.api.onCallNow(), true, 'expiry cannot lift the browser hold')
})


test('an endpoint read that a newer push report overtook is not applied', async () => {
  const s = sandbox()
  s.call(true)
  assert.ok(s.log.includes('summary:cancel-entry'), 'call cancels pending deliberate-entry narration')
  assert.ok(s.log.includes('summary:interrupt'), 'call invalidates native summary delivery')
  s.proxy.operator = () => ({ on_call: true, call: 'in_call', since: 1, gate: true }) // what the proxy said when asked
  const open = s.holdOperator()
  s.advance(10)
  const read = s.api.askOperator()
  s.advance(10)
  s.call(false) // the hang-up event lands while the read is out
  s.r<string>('playingKey').current = A // the queue resumed
  open()
  await read
  assert.equal(s.api.onCallNow(), false, 'the stale "on" read does not undo the hang-up')
  assert.equal(s.native.stops, 0, 'the resumed reply is not cut')
  // a read that nothing overtook is applied
  s.proxy.operator = () => ({ on_call: true, call: 'ringing', since: 2, gate: true })
  await s.api.askOperator()
  assert.equal(s.api.onCallNow(), true)
})

test('two endpoint reads overlapping are applied in the order they were sent, not the order they landed', async () => {
  const s = sandbox()
  s.proxy.operator = () => ({ on_call: true, call: 'in_call', since: 1, gate: true })
  const openOld = s.holdOperator()
  s.advance(10)
  const older = s.api.askOperator() // R1: asked while the call was on
  s.advance(10)
  s.proxy.operator = () => ({ on_call: false, call: null, since: null, gate: true })
  const openNew = s.holdOperator()
  const newer = s.api.askOperator() // R2: asked after the hang-up
  openNew()
  await newer
  assert.equal(s.api.onCallNow(), false, 'the newer read says off')
  s.proxy.operator = () => ({ on_call: true, call: 'in_call', since: 1, gate: true })
  openOld()
  await older
  assert.equal(s.api.onCallNow(), false, 'the older read landing last does not bring the call back')
  // and the reverse: the older lands first and is applied, the newer still lands after it and is applied too
  const t = sandbox()
  const g1 = t.holdOperator()
  const r1 = t.api.askOperator()
  t.advance(10)
  const g2 = t.holdOperator()
  const r2 = t.api.askOperator()
  t.proxy.operator = () => ({ on_call: true, call: 'in_call', since: 1, gate: true })
  g1()
  await r1
  assert.equal(t.api.onCallNow(), true)
  t.advance(10)
  t.proxy.operator = () => ({ on_call: false, call: null, since: null, gate: true })
  g2()
  await r2
  assert.equal(t.api.onCallNow(), false, 'a read sent after an applied one is applied even though callState moved')
})
