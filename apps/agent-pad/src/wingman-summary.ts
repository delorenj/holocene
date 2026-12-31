import type { Admission } from './operator.ts'

type Answer = { status: number; data: any }
type Observer = { admission(): Admission; subscribe(listener: () => void): () => void }
type Callback = (request: string, handle: string, phase: string) => void
type Host = {
  HoloceneNative?: {
    governedSummaryVersion?(): number
    offerGovernedSummary?(request: string, b64: string, ext: string, generation: string, nonce: string): void
    cancelGovernedSummary?(handle: string, nonce: string): void
    privateSpeechAdmission?(admission: string, nonce: string): void
    isDigestPageCurrent?(nonce: string): boolean
  }
  __hnDigestNonce?: string
  __hnGovernedSummary?: Callback
}
type Options = {
  host: Host; observer: Observer; request(key: string): Promise<Answer>
  text(key: string, text: string): void; status(text: string): void; busy(key?: string): void
  startTimeoutMs?: number; completionTimeoutMs?: number
}
type Attempt = { key: string; page: string; request?: string; handle?: string; phase: 'requesting' | 'admitting' | 'playing'; timer?: ReturnType<typeof setTimeout> }

/** Summary is a distinct native governed channel; a rendered clip is not a publication. */
export class WingmanSummary {
  private active?: Attempt
  private pending = new Map<string, Attempt>()
  private unsubscribe?: () => void
  private previous?: Callback
  private callback?: Callback
  private opened = false
  private options: Options
  constructor(options: Options) { this.options = options }
  private textCurrent(page: string) {
    const host = this.options.host
    if ((host.__hnDigestNonce ?? '') !== page) return false
    // Older hosts can display text; a present native freshness fence still applies.
    try { return !host.HoloceneNative?.isDigestPageCurrent || host.HoloceneNative.isDigestPageCurrent(page) === true } catch { return false }
  }
  private current(page: string) {
    const host = this.options.host
    try { return host.__hnDigestNonce === page && host.HoloceneNative?.isDigestPageCurrent?.(page) === true } catch { return false }
  }
  private restore() {
    const host = this.options.host
    if (!this.opened && !this.pending.size && host.__hnGovernedSummary === this.callback) {
      if (this.previous) host.__hnGovernedSummary = this.previous
      else delete host.__hnGovernedSummary
    }
  }
  open() {
    if (this.opened) return
    this.opened = true
    const host = this.options.host
    this.previous = host.__hnGovernedSummary
    this.callback = (request, handle, phase) => {
      const attempt = this.pending.get(request)
      if (!attempt) { this.previous?.(request, handle, phase); return }
      if (!this.current(attempt.page)) { this.pending.delete(request); if (this.active === attempt) this.finish(); this.restore(); return }
      if (phase === 'reserved') {
        if (!handle || attempt.handle) return
        attempt.handle = handle
        if (this.active !== attempt || !this.opened) {
          this.pending.delete(request)
          try { host.HoloceneNative?.cancelGovernedSummary?.(handle, attempt.page) } catch { /* native page teardown also cancels */ }
          this.restore()
        }
        return
      }
      if (!attempt.handle || attempt.handle !== handle || this.active !== attempt) return
      if (phase === 'started' && attempt.phase === 'admitting') {
        attempt.phase = 'playing'
        this.watch(attempt, this.options.completionTimeoutMs ?? 90_000, 'Audio did not finish.')
        this.options.status('Reading summary.')
      } else if (phase === 'ended' && attempt.phase === 'playing') {
        this.finish(); this.options.status('Summary read.')
      } else if (phase === 'unavailable' || phase === 'interrupted' || phase === 'cancelled') {
        this.finish()
        this.options.status(`Summary text is ready. ${phase === 'unavailable' ? 'Audio admission was denied.' : 'Audio was interrupted.'} Retry Summary to hear it.`)
      }
    }
    host.__hnGovernedSummary = this.callback
    this.unsubscribe = this.options.observer.subscribe(() => {
      if (!this.active?.request) return
      const gate = this.options.observer.admission()
      if (!gate.ready || !gate.allowed) this.audioFailed('Audio is held by the call/privacy policy.', true)
    })
  }
  async run(key: string) {
    if (!this.opened) return
    this.cancel()
    const page = this.options.host.__hnDigestNonce ?? ''
    const attempt: Attempt = { key, page, phase: 'requesting' }
    this.active = attempt; this.options.busy(key)
    let answer: Answer
    try { answer = await this.options.request(key) } catch {
      if (this.active === attempt) { this.finish(); this.options.status('Summary unavailable. Try again.') }
      return
    }
    if (this.active !== attempt) return
    if (!this.textCurrent(page)) { this.finish(); return }
    const { status, data } = answer
    if (status !== 200 || !data?.ok || typeof data.text !== 'string' || !data.text.trim()) {
      this.finish(); this.options.status(status === 404 ? 'That project is no longer a crank pane.' : 'Summary unavailable. Try again.'); return
    }
    this.options.text(key, data.text)
    if (typeof data.audio_b64 !== 'string' || !data.audio_b64) { this.audioFailed('Vox audio is unavailable.'); return }
    const generation = data.generation
    const fields = ['generation_id', 'key', 'sha256', 'size', 'route_id', 'enrollment_id', 'revision']
    if (!generation || typeof generation !== 'object' || Array.isArray(generation) ||
      Object.keys(generation).length !== fields.length || !fields.every(k => Object.prototype.hasOwnProperty.call(generation, k)) ||
      !['generation_id', 'key', 'sha256', 'route_id', 'enrollment_id'].every(k => typeof generation[k] === 'string' && generation[k]) ||
      !Number.isSafeInteger(generation.size) || generation.size <= 0 || !Number.isSafeInteger(generation.revision) || generation.revision < 0) {
      this.audioFailed('Audio admission is unavailable.'); return
    }
    const native = this.options.host.HoloceneNative
    const gate = this.options.observer.admission()
    if (!gate.ready || !gate.allowed) { this.audioFailed('Audio is held by the call/privacy policy.'); return }
    let request: string
    try {
      if (native?.governedSummaryVersion?.() !== 1 || !native.offerGovernedSummary || !native.cancelGovernedSummary || !native.privateSpeechAdmission || !this.current(page)) throw Error('unsupported')
      request = `summary-${globalThis.crypto.randomUUID()}`
    } catch { this.audioFailed('This host cannot deliver summary audio.'); return }
    attempt.request = request; attempt.phase = 'admitting'; this.pending.set(request, attempt)
    this.watch(attempt, this.options.startTimeoutMs ?? 10_000, 'Audio did not start.')
    this.options.status('Summary text is ready. Waiting for audio admission.')
    try {
      native.privateSpeechAdmission(JSON.stringify(gate), page)
      native.offerGovernedSummary(request, data.audio_b64, data.ext || 'ogg', JSON.stringify(generation), page)
    } catch { if (this.active === attempt) this.audioFailed('Audio playback could not start.', true) }
  }
  private watch(attempt: Attempt, ms: number, reason: string) {
    clearTimeout(attempt.timer)
    attempt.timer = setTimeout(() => { if (this.active === attempt) this.audioFailed(reason, true) }, ms)
  }
  private audioFailed(reason: string, stop = false) {
    if (stop) this.cancel(); else this.finish()
    this.options.status(`Summary text is ready. ${reason} Retry Summary to hear it.`)
  }
  private finish() {
    const attempt = this.active
    clearTimeout(attempt?.timer)
    if (attempt?.request && attempt.handle) this.pending.delete(attempt.request)
    this.active = undefined; this.options.busy()
  }
  cancel() {
    const attempt = this.active
    this.finish()
    if (attempt?.handle && this.current(attempt.page)) {
      try { this.options.host.HoloceneNative?.cancelGovernedSummary?.(attempt.handle, attempt.page) } catch { /* page teardown cancels */ }
    }
  }
  close() { this.opened = false; this.cancel(); this.unsubscribe?.(); this.unsubscribe = undefined; this.restore() }
}
