import test from 'node:test'
import assert from 'node:assert/strict'
import { BrowserWithdrawalOutput } from './withdrawal-browser.ts'

const grant = { channel: 'replies', key: 'replies/x', generation: 'g', sha256: 'a'.repeat(64), size: 1, published_at: '2026-12-17T00:00:00Z', epoch: 1, route_id: 'car', enrollment_id: 'web', revision: 1 }
const turn = () => new Promise(resolve => setImmediate(resolve))
function fixture(opts: { release?: () => Promise<void>; onReleased?: (generation: string) => void } = {}) {
  let releaseAcquire: (value: string) => void = () => {}, releasePlay: () => void = () => {}
  const acquired = new Promise<string>(r => { releaseAcquire = r }), played = new Promise<void>(r => { releasePlay = r })
  let releases = 0, starts = 0, badStop = false, loadMode: 'ok' | 'stuck' | 'ready-only' | 'network-only' = 'ok', src: string | null = null
  const store = { acquire: () => acquired, release: async () => { releases++; await opts.release?.() } }
  // Real Chromium semantics: load() empties the element but leaves currentSrc holding the last URL.
  const el = { paused: true, ended: false, currentSrc: '', readyState: 0, networkState: 0,
    get src() { return src || '' }, set src(value: string) { src = value; this.currentSrc = value; this.networkState = 1 },
    pause() { if (badStop) throw Error('failed'); this.paused = true },
    removeAttribute() { src = null }, load() { if (loadMode === 'stuck') return; if (loadMode !== 'network-only') this.readyState = 0; if (loadMode !== 'ready-only') this.networkState = 3 }, getAttribute() { return src },
    play() { starts++; this.paused = false; this.readyState = 4; this.networkState = 1; return played } }
  const output = new BrowserWithdrawalOutput(store as any, () => true, opts.onReleased)
  return { output, el: el as unknown as HTMLAudioElement, releaseAcquire, releasePlay, counts: () => ({ releases, starts }),
    fail: () => { badStop = true }, heal: () => { badStop = false }, stuck: (mode: 'stuck' | 'ready-only' | 'network-only' = 'stuck') => { loadMode = mode }, unstick: () => { loadMode = 'ok' } }
}
const urls = () => {
  const originalCreate = URL.createObjectURL, originalRevoke = URL.revokeObjectURL
  URL.createObjectURL = () => 'blob:fixture'; URL.revokeObjectURL = () => {}
  return () => { URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke }
}

test('late acquire is fenced and only its own token is released after teardown', async () => {
  const f = fixture(), start = f.output.start(f.el, new Blob(['x']), grant, () => true).catch(() => {})
  const stop = f.output.stop(); f.releaseAcquire('one'); await Promise.all([start, stop])
  assert.deepEqual(f.counts(), { releases: 1, starts: 0 })
})

test('pending play is joined before release; failed teardown retains token', async () => {
  const restore = urls()
  try {
    const f = fixture(), start = f.output.start(f.el, new Blob(['x']), grant, () => true).catch(() => {})
    f.releaseAcquire('one'); await turn(); assert.equal(f.counts().starts, 1)
    f.fail(); const stop = f.output.stop().catch(() => {})
    await turn(); assert.equal(f.counts().releases, 0)
    f.releasePlay(); await Promise.all([start, stop]); assert.equal(f.counts().releases, 0)
    assert.equal(f.output.busy(), true, 'the unconfirmed output still owns its token')
  } finally { restore() }
})

test('a healthy stop still waits for the play in flight: no release while play() is unsettled', async () => {
  const restore = urls()
  try {
    const f = fixture(), start = f.output.start(f.el, new Blob(['x']), grant, () => true).catch(() => {})
    f.releaseAcquire('one'); await turn(); assert.equal(f.counts().starts, 1)
    const stop = f.output.stop()
    await turn(); await turn(); assert.equal(f.counts().releases, 0, 'the token is held while play() has not settled')
    f.releasePlay(); await Promise.all([start, stop])
    assert.deepEqual([f.counts().releases, f.output.busy()], [1, false])
  } finally { restore() }
})

test('a half-unloaded element is not a confirmed stop: readyState and networkState must both read back', async () => {
  const restore = urls()
  try {
    for (const mode of ['ready-only', 'network-only'] as const) {
      const f = fixture(), start = f.output.start(f.el, new Blob(['x']), grant, () => true).catch(() => {})
      f.releaseAcquire('one'); await turn(); f.releasePlay(); await start
      f.stuck(mode); await assert.rejects(f.output.stop(), /not confirmed/, mode)
      assert.equal(f.counts().releases, 0, mode)
      f.unstick(); await f.output.stop(); assert.equal(f.counts().releases, 1, mode)
    }
  } finally { restore() }
})

test('a failed teardown is retried by the next stop and only a confirmed one releases', async () => {
  const restore = urls(), released: string[] = []
  try {
    const f = fixture({ onReleased: g => released.push(g) }), start = f.output.start(f.el, new Blob(['x']), grant, () => true).catch(() => {})
    f.releaseAcquire('one'); await turn(); f.releasePlay(); await start
    f.fail(); await assert.rejects(f.output.stop(), /not confirmed/)
    assert.deepEqual([f.counts().releases, released], [0, []])
    await assert.rejects(f.output.stop(), /not confirmed/, 'a second stop verifies again instead of replaying the cached failure')
    f.heal(); await f.output.stop()
    assert.deepEqual([f.counts().releases, released, f.output.busy()], [1, ['g'], false])
  } finally { restore() }
})

test('release requires positive read-back: a source that is still loaded is not a confirmed stop', async () => {
  const restore = urls()
  try {
    const f = fixture(), start = f.output.start(f.el, new Blob(['x']), grant, () => true).catch(() => {})
    f.releaseAcquire('one'); await turn(); f.releasePlay(); await start
    f.stuck(); await assert.rejects(f.output.stop(), /not confirmed/)
    assert.equal(f.counts().releases, 0)
    f.unstick(); await f.output.stop(); assert.equal(f.counts().releases, 1)
  } finally { restore() }
})

test('a new output waits for the previous teardown instead of failing against it, and refuses a live one', async () => {
  const restore = urls()
  try {
    let finish: () => void = () => {}
    const f = fixture({ release: () => new Promise<void>(r => { finish = r }) }), first = f.output.start(f.el, new Blob(['x']), grant, () => true)
    f.releaseAcquire('one'); await turn(); f.releasePlay(); await first
    await assert.rejects(f.output.start(f.el, new Blob(['y']), grant, () => true), /unavailable/, 'a live output is never raced')
    const stopping = f.output.stop()
    let second = 'pending'
    const next = f.output.start(f.el, new Blob(['y']), grant, () => true).then(() => { second = 'started' }, () => { second = 'refused' })
    await turn(); assert.equal(second, 'pending', 'start joined the in-flight teardown')
    finish(); await stopping; await next
    assert.equal(f.counts().releases, 1)
  } finally { restore() }
})

test('a stale grant is refused before any token is taken', async () => {
  const f = fixture(), output = new BrowserWithdrawalOutput({ acquire: async () => { throw Error('must not acquire') }, release: async () => {} } as any, () => false)
  await assert.rejects(output.start(f.el, new Blob(['x']), grant, () => true), /unavailable/)
  assert.equal(output.busy(), false)
})

test('an acquire refused by the committed ledger leaves nothing to release', async () => {
  const el = fixture().el
  const output = new BrowserWithdrawalOutput({ acquire: async () => { throw Error('refused') }, release: async () => { throw Error('nothing to release') } } as any, () => true)
  await assert.rejects(output.start(el, new Blob(['x']), grant, () => true), /refused/)
  assert.equal(output.busy(), false)
})
