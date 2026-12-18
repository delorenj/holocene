import test from 'node:test'
import assert from 'node:assert/strict'
import { BrowserWithdrawalOutput } from './withdrawal-browser.ts'

const grant = { channel: 'replies', key: 'replies/x', generation: 'g', sha256: 'a'.repeat(64), size: 1, published_at: '2026-12-17T00:00:00Z', epoch: 1, route_id: 'car', enrollment_id: 'web', revision: 1 }
const turn = () => new Promise(resolve => setImmediate(resolve))
function fixture() {
  let releaseAcquire: (value: string) => void = () => {}, releasePlay: () => void = () => {}
  const acquired = new Promise<string>(r => { releaseAcquire = r }), played = new Promise<void>(r => { releasePlay = r })
  let releases = 0, starts = 0, badStop = false, src: string | null = null
  const store = { acquire: () => acquired, release: async () => { releases++ } }
  const el = { paused: true, get src() { return src || '' }, set src(value: string) { src = value },
    pause() { if (badStop) throw Error('failed'); this.paused = true },
    removeAttribute() { src = null }, load() {}, getAttribute() { return src },
    play() { starts++; this.paused = false; return played } }
  const output = new BrowserWithdrawalOutput(store as any, () => true)
  return { output, el: el as unknown as HTMLAudioElement, releaseAcquire, releasePlay, counts: () => ({ releases, starts }), fail: () => { badStop = true } }
}

test('late acquire is fenced and only its own token is released after teardown', async () => {
  const f = fixture(), start = f.output.start(f.el, new Blob(['x']), grant, () => true).catch(() => {})
  const stop = f.output.stop(); f.releaseAcquire('one'); await Promise.all([start, stop])
  assert.deepEqual(f.counts(), { releases: 1, starts: 0 })
})

test('pending play is joined before release; failed teardown retains token', async () => {
  const originalCreate = URL.createObjectURL, originalRevoke = URL.revokeObjectURL
  URL.createObjectURL = () => 'blob:fixture'; URL.revokeObjectURL = () => {}
  try {
    const f = fixture(), start = f.output.start(f.el, new Blob(['x']), grant, () => true).catch(() => {})
    f.releaseAcquire('one'); await turn(); assert.equal(f.counts().starts, 1)
    f.fail(); const stop = f.output.stop().catch(() => {})
    await turn(); assert.equal(f.counts().releases, 0)
    f.releasePlay(); await Promise.all([start, stop]); assert.equal(f.counts().releases, 0)
  } finally { URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke }
})
