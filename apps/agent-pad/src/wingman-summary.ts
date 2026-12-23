import type { Admission } from './operator.ts'

type Answer = { status: number; data: any }
type Observer = { admission(): Admission; subscribe(listener: () => void): () => void }
type Host = {
  HoloceneNative?: {
    playReply?(id: string, b64: string, ext: string, generation: string): void
    stopReply?(): void
    privateSpeechAdmission?(admission: string, nonce: string): void
  }
  __hnDigestNonce?: string
  __hnPlayback?: (id: string, phase: string, detail: string) => void
}
type Options = {
  host: Host
  observer: Observer
  request(key: string): Promise<Answer>
  text(key: string, text: string): void
  status(text: string): void
  busy(key?: string): void
  startTimeoutMs?: number
}

/** Text generation and native audio delivery are different outcomes. No UI-TTS summary fallback.
 * A Vox render is NOT a withdrawal publication: only owner-issued metadata may reach playReply.
 * The current Wingman producer has no such seam; keep the text usable and report that honestly.
 */
export class WingmanSummary {
  private options: Options
  private active?: { key: string; id?: string; offered: boolean; timer?: ReturnType<typeof setTimeout> }
  private unsubscribe?: () => void
  private previous?: Host['__hnPlayback']
  private callback?: Host['__hnPlayback']
  // __hnPlayback identifies only the native reply key, not the page attempt. Never let a late
  // callback for an interrupted delivery finish a retry that reused that same key.
  private offeredKeys = new Set<string>()
  constructor(options: Options) { this.options = options }

  open() {
    const host = this.options.host
    this.previous = host.__hnPlayback
    this.callback = (id, phase, detail) => {
      if (this.active?.id !== id) { this.previous?.(id, phase, detail); return }
      if (phase === 'started') {
        clearTimeout(this.active.timer)
        this.options.status('Reading summary.')
      } else if (phase === 'ended') {
        this.finish()
        this.options.status('Summary read.')
      } else if (phase === 'error' || phase === 'deferred') {
        this.audioFailed(detail === 'withdrawal_authority_unavailable' ? 'Audio admission was denied.'
          : phase === 'deferred' ? 'Audio was interrupted.' : 'Audio playback failed.', true,
          detail === 'withdrawal_authority_unavailable' ? 'Retry Summary after audio admission is restored.' : undefined)
      }
    }
    host.__hnPlayback = this.callback
    this.unsubscribe = this.options.observer.subscribe(() => {
      if (!this.active?.offered) return
      const gate = this.options.observer.admission()
      if (!gate.ready || !gate.allowed) this.audioFailed('Audio is held by the call/privacy policy.', true)
    })
  }

  async run(key: string) {
    this.cancel()
    const attempt = { key, offered: false } as NonNullable<WingmanSummary['active']>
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
    // Do not manufacture a generation, pass null, or repurpose a summary id as a reply key.
    // NativeAudioPath also requires id == generation.key and revalidates bytes against native authority.
    const generation = data.generation
    const fields = ['generation_id', 'key', 'sha256', 'size', 'route_id', 'enrollment_id', 'revision']
    if (!generation || typeof generation !== 'object' || Array.isArray(generation) ||
        Object.keys(generation).length !== fields.length || !fields.every(k => Object.prototype.hasOwnProperty.call(generation, k)) ||
        !['generation_id', 'key', 'sha256', 'route_id', 'enrollment_id'].every(k => typeof generation[k] === 'string' && generation[k]) ||
        !Number.isSafeInteger(generation.size) || generation.size <= 0 ||
        !Number.isSafeInteger(generation.revision) || generation.revision < 0) {
      this.audioFailed('Audio admission is unavailable.', false, 'Audio delivery must be restored before retrying Summary.')
      return
    }
    const native = this.options.host.HoloceneNative
    const gate = this.options.observer.admission()
    if (!gate.ready || !gate.allowed) { this.audioFailed('Audio is held by the call/privacy policy.'); return }
    if (!native?.playReply || !native.privateSpeechAdmission || !this.options.host.__hnDigestNonce) {
      this.audioFailed('This host cannot deliver summary audio.')
      return
    }
    if (this.offeredKeys.has(generation.key)) {
      this.audioFailed('Audio needs a fresh delivery.')
      return
    }
    this.offeredKeys.add(generation.key)
    attempt.id = generation.key
    attempt.offered = true
    attempt.timer = setTimeout(() => {
      if (this.active === attempt) this.audioFailed('Audio did not start.', true)
    }, this.options.startTimeoutMs ?? 10_000)
    this.options.status('Summary text is ready. Waiting for audio admission.')
    try {
      native.privateSpeechAdmission(JSON.stringify(gate), this.options.host.__hnDigestNonce)
      native.playReply(generation.key, data.audio_b64, data.ext || 'ogg', JSON.stringify(generation))
    } catch { if (this.active === attempt) this.audioFailed('Audio playback could not start.', true) }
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
    if (offered) { try { this.options.host.HoloceneNative?.stopReply?.() } catch { /* no replay */ } }
  }
  close() {
    this.cancel()
    this.unsubscribe?.()
    if (this.options.host.__hnPlayback === this.callback) {
      if (this.previous) this.options.host.__hnPlayback = this.previous
      else delete this.options.host.__hnPlayback
    }
  }
}
