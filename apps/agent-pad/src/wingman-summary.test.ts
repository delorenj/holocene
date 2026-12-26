import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import vm from 'node:vm'
const { WingmanSummary } = await import(process.env.HOLOC139_SUMMARY_MODULE || './wingman-summary.ts')
import type { Admission } from './operator.ts'

const android = readFileSync(new URL('../../auto/app/src/main/java/sh/delo/holocene/auto/AgentPad.kt', import.meta.url), 'utf8')
const nativeArity = /@JavascriptInterface fun playReply\(([^)]*)\)/.exec(android)![1].split(',').length
assert.equal(nativeArity, 4)
const text = 'Green In Between has its summary, including the last sentence.'
// Synthetic owner fixture ONLY. Production Wingman does not issue these; Android tests exercise its real admission.
const generation = { generation_id: 'test-generation', key: 'replies/test-summary.ogg', sha256: 'a'.repeat(64),
  size: 4, route_id: 'test-car', enrollment_id: 'test-device', revision: 1 }
const answer = () => ({ status: 200, data: { ok: true, text, audio_b64: 'T2dnUw==', ext: 'ogg', generation } })
const turn = () => new Promise<void>(resolve => setImmediate(resolve))

function fixture(request: () => Promise<any> = async () => answer(), startTimeoutMs = 1000, completionTimeoutMs = 1000) {
  let gate: Admission = { ready: true, allowed: true, transitions: [] }
  const listeners = new Set<() => void>()
  const statuses: string[] = [], texts: [string, string][] = [], busy: (string | undefined)[] = []
  const calls: any[][] = []
  let stops = 0, bridgeThrows = false
  const host: any = {
    __hnDigestNonce: 'test-page',
    HoloceneNative: {
      // Android rejects an arity mismatch; do not use a permissive zero-argument JS fake.
      playReply(...args: any[]) {
        assert.equal(args.length, nativeArity, 'must match Android @JavascriptInterface, including generation')
        if (bridgeThrows) throw new Error('Android bridge mismatch')
        calls.push(args)
      },
      stopReply() { stops++ },
      privateSpeechAdmission(raw: string, nonce: string) { assert.equal(nonce, 'test-page'); assert.deepEqual(JSON.parse(raw), gate) },
    },
  }
  const options = {
    host, request, text: (key, value) => texts.push([key, value]), status: value => statuses.push(value),
    busy: key => busy.push(key), startTimeoutMs, completionTimeoutMs,
    observer: { admission: () => gate, subscribe: listener => { listeners.add(listener); listener(); return () => { listeners.delete(listener) } } },
  }
  const player = new WingmanSummary(options)
  player.open()
  return { player, options, host, statuses, texts, calls, busy, get stops() { return stops },
    throwBridge() { bridgeThrows = true },
    gate(value: Admission) { gate = value; for (const listener of listeners) listener() },
    async phase(phase: string, detail = '', id = generation.key) { await turn(); host.__hnPlayback?.(id, phase, detail) },
  }
}

test('unchanged baseline reproduces displayed text followed by Summary unavailable at Android arity', async () => {
  const source = execFileSync('git', ['show', '99c30e41592948ad0f20367ea51c516ff89217d0:apps/agent-pad/src/crank-grid.tsx'], { encoding: 'utf8' })
  const f = fixture()
  await componentSummary(source, f)
  assert.deepEqual(f.texts, [['green-in-between', text]])
  assert.ok(f.statuses.includes('Summary unavailable. Try again.'), 'the real old handler swallows the bridge arity exception as a text failure')
  f.player.close()
})

/** Run the real component handler, not a hand-copied summary implementation. Allows baseline red/candidate green. */
async function componentSummary(source: string, f: ReturnType<typeof fixture>) {
  const start = source.indexOf('  async function summary(p: Pane)')
  const end = source.indexOf('\n  function stopSummary()', start)
  assert.ok(start >= 0 && end > start, 'the existing component Summary entrypoint must exist')
  const js = source.slice(start, end).replace('(p: Pane)', '(p)')
  const context = vm.createContext({
    settled: () => true, stateRef: { current: {} }, summaryLoading: { current: false }, summaryGen: { current: 0 },
    selectedRef: {}, setSelected() {}, setSummaryKey() {}, note: (value: string) => f.statuses.push(value),
    show() {}, setSummaries(update: any) { const value = update({}); f.texts.push(['green-in-between', value['green-in-between']]) },
    request: async () => answer(), SUMMARY_TIMEOUT_MS: 95_000, native: () => f.host.HoloceneNative,
    summaryPlayer: f.player, applyPending() {}, sayUi(value: string) { throw new Error(`Substantive local fallback: ${value}`) },
  })
  await vm.runInContext(`${js}; summary({ key: 'green-in-between', pmName: 'GIB PM', tabName: 'Green In Between' })`, context)
}

test('component keeps text and reports an audio-specific bridge failure, never Summary unavailable', async () => {
  const f = fixture()
  f.throwBridge()
  const source = process.env.HOLOC139_GRID_SOURCE
    ? readFileSync(process.env.HOLOC139_GRID_SOURCE, 'utf8')
    : readFileSync(new URL('./crank-grid.tsx', import.meta.url), 'utf8')
  await componentSummary(source, f)
  assert.deepEqual(f.texts, [['green-in-between', text]])
  assert.ok(f.statuses.some(s => s.includes('Audio playback could not start.')))
  assert.ok(f.statuses.every(s => !s.startsWith('Summary unavailable')), f.statuses.join('\n'))
  f.player.close()
})

for (const project of ['green-in-between', 'holocene', 'new-project']) {
  test(`all Summary buttons use the exact four-argument owner-key contract: ${project}`, async () => {
    const f = fixture()
    await f.player.run(project)
    assert.deepEqual(f.texts, [[project, text]])
    assert.deepEqual(f.calls[0], [generation.key, 'T2dnUw==', 'ogg', JSON.stringify(generation)])
    assert.ok(!f.statuses.includes('Summary read.'), 'void bridge return is not playback success')
    await f.phase('started')
    assert.equal(f.statuses.at(-1), 'Reading summary.')
    await f.phase('ended')
    assert.equal(f.statuses.at(-1), 'Summary read.')
    assert.equal(f.busy.at(-1), undefined)
    f.player.close()
  })
}

for (const audio of [null, '']) {
  test(`missing Vox audio (${String(audio)}) preserves text without substantive local TTS`, async () => {
    const f = fixture(async () => ({ status: 200, data: { ok: true, text, audio_b64: audio } }))
    await f.player.run('green-in-between')
    assert.deepEqual(f.texts, [['green-in-between', text]])
    assert.equal(f.calls.length, 0)
    assert.match(f.statuses.at(-1)!, /Summary text is ready\. Vox audio is unavailable\./)
    f.player.close()
  })
}

test('the real current API shape has no publication: no null/fabricated generation is sent to native', async () => {
  const current = answer(); delete (current.data as any).generation
  const f = fixture(async () => current)
  await f.player.run('green-in-between')
  assert.equal(f.calls.length, 0)
  assert.deepEqual(f.texts, [['green-in-between', text]])
  assert.match(f.statuses.at(-1)!, /Audio admission is unavailable/)
  f.player.close()
})

test('asynchronous native denial is not treated as success, text remains retryable', async () => {
  const f = fixture()
  await f.player.run('green-in-between')
  await f.phase('error', 'withdrawal_authority_unavailable')
  assert.deepEqual(f.texts, [['green-in-between', text]])
  assert.match(f.statuses.at(-1)!, /Audio admission was denied.*Retry Summary/)
  assert.equal(f.stops, 1)
  await f.phase('started'); await f.phase('ended')
  assert.ok(!f.statuses.includes('Summary read.'), 'late native callbacks cannot resurrect denied playback')
  f.player.close()
})

test('stale selection/cancel during generation ignores the late HTTP answer', async () => {
  let resolve!: (value: any) => void
  const f = fixture(() => new Promise(r => { resolve = r }))
  const pending = f.player.run('old-project')
  f.player.cancel()
  resolve(answer())
  await pending
  assert.equal(f.calls.length, 0)
  assert.equal(f.texts.length, 0)
  f.player.close()
})

test('cancel while waiting for native admission fences later started/ended callbacks', async () => {
  const f = fixture()
  await f.player.run('green-in-between')
  f.player.cancel()
  await f.phase('started'); await f.phase('ended')
  assert.equal(f.stops, 1)
  assert.ok(!f.statuses.includes('Summary read.'))
  assert.deepEqual(f.texts, [['green-in-between', text]])
  f.player.close()
})

test('a retry cannot reuse the old callback key and mistake a cancelled delivery for success', async () => {
  const f = fixture()
  await f.player.run('green-in-between')
  f.player.cancel()
  await f.player.run('green-in-between')
  assert.equal(f.calls.length, 1)
  assert.match(f.statuses.at(-1)!, /Audio needs a fresh delivery/)
  await f.phase('started'); await f.phase('ended')
  assert.ok(!f.statuses.includes('Summary read.'))
  f.player.close()
})

test('recording preemption/deferred response stops audio without discarding the summary', async () => {
  const f = fixture()
  await f.player.run('green-in-between')
  await f.phase('started')
  await f.phase('deferred', 'recording')
  assert.match(f.statuses.at(-1)!, /Audio was interrupted/)
  assert.deepEqual(f.texts, [['green-in-between', text]])
  f.player.close()
})

test('call/private-source admission denies before offering and cancels after offering', async () => {
  const f = fixture()
  f.gate({ ready: false, allowed: false, transitions: [] })
  await f.player.run('green-in-between')
  assert.equal(f.calls.length, 0)
  f.gate({ ready: true, allowed: true, transitions: [] })
  await f.player.run('green-in-between')
  assert.equal(f.calls.length, 1)
  f.gate({ ready: true, allowed: false, transitions: [] })
  assert.equal(f.stops, 1)
  await f.phase('ended')
  assert.ok(!f.statuses.includes('Summary read.'))
  f.player.close()
})

test('lost asynchronous admission response times out, stops native, and retains text', async () => {
  const f = fixture(undefined, 5)
  await f.player.run('green-in-between')
  await new Promise(r => setTimeout(r, 20))
  assert.match(f.statuses.at(-1)!, /Audio did not start/)
  assert.equal(f.stops, 1)
  assert.deepEqual(f.texts, [['green-in-between', text]])
  f.player.close()
})

test('unmount restores prior callback and ignores stale replies', async () => {
  const f = fixture()
  await f.player.run('green-in-between')
  f.player.close()
  assert.equal(f.host.__hnPlayback, undefined)
  assert.equal(f.stops, 1)
})

test('close/new controller on the same window fences same-key NEW generation and old callbacks', async () => {
  const f = fixture()
  await f.player.run('old-project')
  const oldCallback = f.host.__hnPlayback
  f.player.close()
  const newer = answer()
  newer.data.generation = { ...generation, generation_id: 'new-generation', revision: 2 }
  const remounted = new WingmanSummary({ ...f.options, request: async () => newer })
  remounted.open()
  try {
    await remounted.run('new-project')
    assert.equal(f.calls.length, 1, 'a new controller must not offer the old callback key again')
    assert.equal(f.stops, 1, 'close must stop/fence the old pending native reservation')
    assert.match(f.statuses.at(-1)!, /Audio needs a fresh delivery/)
    await f.phase('ended'); await f.phase('started')
    oldCallback(generation.key, 'ended', '')
    assert.ok(!f.statuses.includes('Summary read.'))
    assert.equal(f.busy.at(-1), undefined)
  } finally { remounted.close() }
})

test('ended before legitimate started does not read or clear the pending stop fence', async () => {
  const f = fixture()
  try {
    await f.player.run('green-in-between')
    await f.phase('ended')
    assert.ok(!f.statuses.includes('Summary read.'))
    assert.equal(f.busy.at(-1), 'green-in-between')
    f.player.cancel()
    assert.equal(f.stops, 1, 'an out-of-order terminal must not suppress stopReply for pending admission')
    await f.phase('started'); await f.phase('ended')
    assert.ok(!f.statuses.includes('Summary read.'))
  } finally { f.player.close() }
})

test('completion watchdog survives redundant started; next different-key delivery works', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let response = answer()
  const f = fixture(async () => response, 1000, 20)
  try {
    await f.player.run('old-project')
    await f.phase('started')
    t.mock.timers.tick(15)
    await f.phase('started')
    t.mock.timers.tick(6)
    assert.match(f.statuses.at(-1)!, /Audio did not finish/)
    assert.equal(f.stops, 1)
    assert.equal(f.busy.at(-1), undefined)
    assert.equal(f.statuses.filter(s => s === 'Reading summary.').length, 1, 'duplicate started is idempotent')
    response = answer()
    response.data.generation = { ...generation, key: 'replies/next-summary.ogg', generation_id: 'next-generation' }
    await f.player.run('next-project')
    await f.phase('ended'); await f.phase('started') // callbacks for OLD key
    assert.equal(f.busy.at(-1), 'next-project')
    assert.ok(!f.statuses.includes('Summary read.'))
    await f.phase('started', '', response.data.generation.key)
    await f.phase('ended', '', response.data.generation.key)
    await f.phase('ended', '', response.data.generation.key)
    assert.equal(f.statuses.filter(s => s === 'Summary read.').length, 1)
    assert.equal(f.busy.at(-1), undefined)
  } finally { f.player.close() }
})
