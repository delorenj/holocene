import type { Admission } from './operator.ts'

type Answer = { status: number; data: any }
type Observer = { admission(): Admission; subscribe(listener: () => void): () => void }
type Host = {
  HoloceneNative?: {
    playSummaryClip?(id: string, b64: string, ext: string, generation: string): void
    stopSummaryClip?(): void
    privateSpeechAdmission?(admission: string, nonce: string): void
  }
  __hnDigestNonce?: string
  __hnSummaryPlayback?: (id: string, phase: string, detail: string) => void
  /** Document/window lifetime, deliberately NOT reset by React remount or a native page nonce change. */
  __hnWingmanSummaryOfferedKeys?: Set<string>
}
type Options = {
  host: Host
  observer: Observer
  request(key: string): Promise<Answer>
  text(key: string, text: string): void
  status(text: string): void
  busy(key?: string): void
  startTimeoutMs?: number
  completionTimeoutMs?: number
}

/** Text generation and native audio delivery are different outcomes. No UI-TTS summary fallback.
 * A Vox render is NOT a withdrawal publication: only owner-issued Summary metadata may
 * reach a dedicated native Summary bridge. The current API has no such publication seam.
 */
export class WingmanSummary {
  private options: Options
  private active?: { key: string; id?: string; offered: boolean; phase: 'requesting' | 'admitting' | 'playing'; timer?: ReturnType<typeof setTimeout> }
  private unsubscribe?: () => void
  private previous?: Host['__hnSummaryPlayback']
  private callback?: Host['__hnSummaryPlayback']
  private opened = false
  private offeredKeys?: Set<string>
  constructor(options: Options) {
    this.options = options
    // The proposed dedicated native callback reports only key/phase/detail, not generation. Every instance in THIS window
    // must burn a key once offered, including when the offer never started. Do not reset on close,
    // end, timeout, nonce rotation or module reload. This is NOT persistent same-key support across
    // full document/native replacement; that requires an actual end-to-end callback identity seam.
    const host = options.host
    if (host.__hnWingmanSummaryOfferedKeys === undefined) {
      try { Object.defineProperty(host, '__hnWingmanSummaryOfferedKeys', { value: new Set<string>() }) }
      catch { /* without a window-lifetime fence no offer is safe */ }
    }
    if (host.__hnWingmanSummaryOfferedKeys instanceof Set) this.offeredKeys = host.__hnWingmanSummaryOfferedKeys
  }

  open() {
    if (this.opened) return
    this.opened = true
    const host = this.options.host
    this.previous = host.__hnSummaryPlayback
    this.callback = (id, phase, detail) => {
      const attempt = this.active
      if (!this.opened || !attempt?.offered || attempt.id !== id) { this.previous?.(id, phase, detail); return }
      if (phase === 'started') {
        if (attempt.phase !== 'admitting') return // redundant start must not extend the completion deadline
        attempt.phase = 'playing'
        this.watch(attempt, this.options.completionTimeoutMs ?? 90_000, 'Audio did not finish.')
        this.options.status('Reading summary.')
      } else if (phase === 'ended') {
        if (attempt.phase !== 'playing') return // leave pending admission stop-fence/watchdog intact
        this.finish()
        this.options.status('Summary read.')
      } else if (phase === 'error' || phase === 'deferred') {
        this.audioFailed(detail === 'withdrawal_authority_unavailable' ? 'Audio admission was denied.'
          : phase === 'deferred' ? 'Audio was interrupted.' : 'Audio playback failed.', true,
          detail === 'withdrawal_authority_unavailable' ? 'Retry Summary after audio admission is restored.' : undefined)
      }
    }
    host.__hnSummaryPlayback = this.callback
    this.unsubscribe = this.options.observer.subscribe(() => {
      if (!this.active?.offered) return
      const gate = this.options.observer.admission()
      if (!gate.ready || !gate.allowed) this.audioFailed('Audio is held by the call/privacy policy.', true)
    })
  }

  async run(key: string) {
    if (!this.opened) return
    this.cancel()
    const attempt = { key, offered: false, phase: 'requesting' } as NonNullable<WingmanSummary['active']>
    this.active = attempt
    this.options.busy(key)
    let answer: Answer
    try { answer = await this.options.request(key) }
    catch {
      if (this.active !== attempt) return
      this.finish()
      this.options.status('Summary unavailable. Try again.')
      return
    }
    if (this.active !== attempt) return
    const { status, data } = answer
    if (status !== 200 || !data?.ok || typeof data.text !== 'string' || !data.text.trim()) {
      this.finish()
      this.options.status(status === 404 ? 'That project is no longer a crank pane.' : 'Summary unavailable. Try again.')
      return
    }
    this.options.text(key, data.text)
    if (typeof data.audio_b64 !== 'string' || !data.audio_b64) {
      this.audioFailed('Vox audio is unavailable.')
      return
    }
    // Summary has its own authority channel. A reply publication cannot authorize narration.
    const generation = data.generation
    const fields = ['generation_id', 'key', 'sha256', 'size', 'route_id', 'enrollment_id', 'revision']
    if (!generation || typeof generation !== 'object' || Array.isArray(generation) ||
        Object.keys(generation).length !== fields.length || !fields.every(k => Object.prototype.hasOwnProperty.call(generation, k)) ||
        !['generation_id', 'key', 'sha256', 'route_id', 'enrollment_id'].every(k => typeof generation[k] === 'string' && generation[k]) ||
        !Number.isSafeInteger(generation.size) || generation.size <= 0 ||
        !Number.isSafeInteger(generation.revision) || generation.revision < 0 ||
        !generation.key.startsWith('summary/')) {
      this.audioFailed('Audio admission is unavailable.', false, 'Audio delivery must be restored before retrying Summary.')
      return
    }
    const native = this.options.host.HoloceneNative
    const gate = this.options.observer.admission()
    if (!gate.ready || !gate.allowed) { this.audioFailed('Audio is held by the call/privacy policy.'); return }
    if (!native?.playSummaryClip || !native.stopSummaryClip || !native.privateSpeechAdmission || !this.options.host.__hnDigestNonce) {
      this.audioFailed('This host cannot deliver summary audio.')
      return
    }
    if (!this.offeredKeys || this.offeredKeys.has(generation.key)) {
      this.audioFailed('Audio needs a fresh delivery.')
      return
    }
    this.offeredKeys.add(generation.key)
    attempt.id = generation.key
    attempt.offered = true
    attempt.phase = 'admitting'
    this.watch(attempt, this.options.startTimeoutMs ?? 10_000, 'Audio did not start.')
    this.options.status('Summary text is ready. Waiting for audio admission.')
    try {
      native.privateSpeechAdmission(JSON.stringify(gate), this.options.host.__hnDigestNonce)
      native.playSummaryClip(generation.key, data.audio_b64, data.ext || 'ogg', JSON.stringify(generation))
    } catch { if (this.active === attempt) this.audioFailed('Audio playback could not start.', true) }
  }

  private watch(attempt: NonNullable<WingmanSummary['active']>, ms: number, reason: string) {
    clearTimeout(attempt.timer)
    attempt.timer = setTimeout(() => {
      if (this.active === attempt) this.audioFailed(reason, true)
    }, ms)
  }
  private audioFailed(reason: string, stop = false, retry = 'Retry Summary to hear it.') {
    if (stop) this.cancel()
    else this.finish()
    this.options.status(`Summary text is ready. ${reason} ${retry}`)
  }
  private finish() {
    clearTimeout(this.active?.timer)
    this.active = undefined
    this.options.busy()
  }
  cancel() {
    const offered = this.active?.offered
    this.finish() // Fence callbacks BEFORE a synchronous stop/cancel response.
    if (offered) { try { this.options.host.HoloceneNative?.stopSummaryClip?.() } catch { /* no replay */ } }
  }
  close() {
    this.opened = false
    this.cancel()
    this.unsubscribe?.()
    this.unsubscribe = undefined
    if (this.options.host.__hnSummaryPlayback === this.callback) {
      if (this.previous) this.options.host.__hnSummaryPlayback = this.previous
      else delete this.options.host.__hnSummaryPlayback
    }
  }
}
