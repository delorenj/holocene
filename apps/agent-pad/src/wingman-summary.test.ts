import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { WingmanSummary } from './wingman-summary.ts'
import { currentPane, summaryCacheUpdate } from './crank-grid.ts'

const native = readFileSync(new URL('../../auto/app/src/main/java/sh/delo/holocene/auto/AgentPad.kt', import.meta.url), 'utf8')
const arity = (name: string) => /@JavascriptInterface fun \w+\(([^)]*)\)/.exec(native.slice(native.indexOf(`@JavascriptInterface fun ${name}(`)))![1].split(',').length
assert.equal(arity('offerGovernedSummary'), 5)
assert.equal(arity('cancelGovernedSummary'), 2)
const generation = { generation_id: 'g', key: 'same', sha256: 'a'.repeat(64), size: 4, route_id: 'r', enrollment_id: 'e', revision: 1 }
const answer = () => ({ status: 200, data: { ok: true, text: 'Summary text', audio_b64: 'T2dnUw==', ext: 'ogg', generation } })
function fixture(request = async () => answer(), timeouts = {}) {
  let gate = { ready: true, allowed: true, transitions: [] }
  let changed = () => {}
  const calls: any[][] = [], cancels: any[][] = [], statuses: string[] = [], texts: string[] = []
  const host: any = { __hnDigestNonce: 'page', HoloceneNative: {
    governedSummaryVersion: () => 1, isDigestPageCurrent: (p: string) => p === host.__hnDigestNonce,
    privateSpeechAdmission() {}, offerGovernedSummary(...args: any[]) { assert.equal(args.length, 5); calls.push(args) },
    cancelGovernedSummary(...args: any[]) { assert.equal(args.length, 2); cancels.push(args) },
  } }
  const player = new WingmanSummary({ host, request, ...timeouts, text: (_, text) => texts.push(text), status: s => statuses.push(s), busy() {},
    observer: { admission: () => gate, subscribe: listener => { changed = listener; return () => { changed = () => {} } } } })
  player.open()
  const phase = (n: number, handle: string, phase: string) => host.__hnGovernedSummary?.(calls[n][0], handle, phase)
  return { player, host, calls, cancels, statuses, texts, phase, hold: () => { gate = { ...gate, allowed: false }; changed() } }
}
test('strict native v1 identity, reservation is not success and same-key retry ignores stale callbacks', async () => {
  const f = fixture(); await f.player.run('pane')
  assert.deepEqual(f.calls[0].slice(1), ['T2dnUw==', 'ogg', JSON.stringify(generation), 'page'])
  f.phase(0, 'h1', 'reserved'); f.player.cancel()
  assert.deepEqual(f.cancels, [['h1', 'page']])
  await f.player.run('pane'); f.phase(1, 'h2', 'reserved')
  f.phase(0, 'h1', 'started'); f.phase(1, 'wrong', 'started'); f.phase(1, 'h2', 'ended')
  assert.ok(!f.statuses.includes('Summary read.'))
  f.phase(1, 'h2', 'started'); f.phase(1, 'h2', 'ended')
  assert.equal(f.statuses.at(-1), 'Summary read.'); f.player.close()
})
test('cancel before reservation cancels the later native handle', async () => {
  const f = fixture(); await f.player.run('pane'); f.player.cancel(); f.phase(0, 'h', 'reserved')
  assert.deepEqual(f.cancels, [['h', 'page']]); f.player.close()
})
test('page replacement and cancelled HTTP responses cannot produce text or audio', async () => {
  let resolve!: (a: any) => void
  const f = fixture(() => new Promise(r => { resolve = r })); const p = f.player.run('pane')
  f.host.__hnDigestNonce = 'new'; resolve(answer()); await p
  assert.equal(f.calls.length, 0); assert.equal(f.texts.length, 0); f.player.close()
})
test('missing publication or denial preserves text, never claims success', async () => {
  const a = answer(); delete (a.data as any).generation
  const f = fixture(async () => a); await f.player.run('pane'); assert.equal(f.calls.length, 0)
  assert.match(f.statuses.at(-1)!, /admission is unavailable/); assert.deepEqual(f.texts, ['Summary text']); f.player.close()
  const g = fixture(); await g.player.run('pane'); g.phase(0, 'h', 'reserved'); g.phase(0, 'h', 'unavailable')
  assert.match(g.statuses.at(-1)!, /denied/); assert.ok(!g.statuses.includes('Summary read.')); g.player.close()
})
test('privacy denial preserves text and cancels both reserved and late audio handles', async () => {
  const denied = fixture(); denied.hold(); await denied.player.run('pane')
  assert.deepEqual(denied.texts, ['Summary text']); assert.deepEqual(denied.calls, []); denied.player.close()
  for (const reserved of [true, false]) {
    const f = fixture(); await f.player.run('pane')
    if (reserved) f.phase(0, 'h', 'reserved')
    f.hold()
    if (!reserved) f.phase(0, 'h', 'reserved')
    f.phase(0, 'h', 'started')
    assert.deepEqual(f.cancels, [['h', 'page']]); assert.ok(!f.statuses.includes('Reading summary.')); f.player.close()
  }
})
test('admission timeout cancels a late reservation without reporting playback success', async () => {
  const f = fixture(undefined, { startTimeoutMs: 1 }); await f.player.run('pane')
  await new Promise(resolve => setTimeout(resolve, 10)); f.phase(0, 'h', 'reserved')
  assert.deepEqual(f.cancels, [['h', 'page']]); assert.match(f.statuses.at(-1)!, /did not start/); f.player.close()
})
test('present native page fence rejects text and audio when stale or unavailable', async () => {
  for (const check of [() => false, () => { throw Error('unavailable') }]) {
    const f = fixture(); f.host.HoloceneNative.isDigestPageCurrent = check
    await f.player.run('pane')
    assert.deepEqual(f.texts, []); assert.deepEqual(f.calls, []); f.player.close()
  }
})
test('older hosts retain text without weakening native audio admission', async () => {
  for (const mode of ['missing-checker', 'old-version', 'no-bridge', 'no-nonce']) {
    const f = fixture()
    if (mode === 'missing-checker') delete f.host.HoloceneNative.isDigestPageCurrent
    if (mode === 'old-version') f.host.HoloceneNative.governedSummaryVersion = () => 0
    if (mode === 'no-bridge') delete f.host.HoloceneNative
    if (mode === 'no-nonce') { delete f.host.__hnDigestNonce; delete f.host.HoloceneNative.isDigestPageCurrent }
    await f.player.run('pane')
    assert.deepEqual(f.texts, ['Summary text'], mode)
    assert.equal(f.calls.length, 0, mode)
    assert.match(f.statuses.at(-1)!, /host cannot deliver summary audio/, mode)
    f.player.close()
  }
})
test('deferred cache updater retains only the captured pane lifetime', () => {
  const pane = { key: 'same', pmName: 'PM', tabName: 'tab', pid: 1, sessionId: 'one' }
  let panes = [pane]
  const replacement = [{ ...pane, sessionId: 'two' }]
  const update = summaryCacheUpdate(panes, replacement)
  panes = replacement // React may run the updater after panesRef has changed.
  assert.deepEqual(update({ same: 'old private summary' }), {})
  assert.deepEqual(summaryCacheUpdate(panes, panes)({ same: 'new summary', gone: 'old' }), { same: 'new summary' })
  assert.deepEqual(summaryCacheUpdate(panes, [panes[0], panes[0]])({ same: 'ambiguous' }), {})
})
test('same key with changed session or process is not the selected pane', () => {
  const pane = { key: 'same', pmName: 'PM', tabName: 'tab', pid: 1, sessionId: 'one' }
  assert.equal(currentPane([{ ...pane, sessionId: 'two' }], pane), false)
  assert.equal(currentPane([{ ...pane, pid: 2 }], pane), false)
  assert.equal(currentPane([pane], pane), true)
})
