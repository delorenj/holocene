import { getOperatorObserver, type OperatorObserver } from './operator.ts'

/** Private interface readback uses the SAME proxy observation and callhold policy as reply playback.
 * Text is retained locally while held, never sent to a native/TTS bridge before boot observation settles.
 * Native admission also carries policy transition deadlines, so queued parts cannot outlive a car exemption.
 */
export class PrivateSpeech {
  private pending: { id: string; text: string; retain: boolean } | null = null
  private failedText: string | null = null
  private inNative = false
  /** Native said it is holding this request for the privacy gate: it resumes it itself, so the page must not resend. */
  private nativeHeld = false
  private browserPlaying = false
  private generation = 0
  private incomplete = false
  /** Native said 'dropped' for the current request this many times (HOLOC-95 F-Q8): one resend, then an honest outcome. */
  private dropRetries = 0
  private previousAllowed = false
  private serial = 0
  private observer: Pick<OperatorObserver, 'admission' | 'subscribe'>
  private host: any
  constructor(observer: Pick<OperatorObserver, 'admission' | 'subscribe'>, host: any = window) {
    this.observer = observer; this.host = host
    observer.subscribe(() => this.update())
    host.__hnPrivateUi = (id: string, phase: string) => {
      if (this.pending?.id !== id) return
      if (phase === 'held') this.nativeHeld = true
      if (phase === 'ended' || phase === 'cancelled') {
        if (phase === 'ended' && this.pending.retain) this.failedText = null
        this.pending = null; this.inNative = false; this.nativeHeld = false
      }
      if (phase === 'incomplete') this.markIncomplete()
      // HOLOC-95 F-Q8: native refused the request at its door (its admission gate was closed or stale, the page was not the
      // trusted visible one, a note was recording) and nothing else would ever tell the page. An older host never sends this
      // phase, and an older page ignores it. Send the admission first (it re-opens a native gate that only went stale), then
      // the request once more under a new id; a second drop is an incomplete readback the driver can retry on purpose.
      if (phase === 'dropped') {
        this.inNative = false; this.nativeHeld = false
        if (this.dropRetries < 1) { this.dropRetries++; if (this.pending) this.pending.id = `private:${++this.serial}`; this.update() }
        else this.markIncomplete()
      }
    }
  }
  private markIncomplete() {
    if (this.pending?.retain) this.failedText = this.pending.text
    this.inNative = false; this.nativeHeld = false; this.incomplete = true
    if (this.failedText && this.host.CustomEvent) this.host.dispatchEvent?.(new this.host.CustomEvent('hn-private-incomplete'))
  }
  request(text: string, retain = false) {
    this.cancel()
    this.dropRetries = 0
    this.pending = { id: `private:${++this.serial}`, text, retain }
    this.incomplete = false
    this.update()
  }
  retry() { if (this.failedText !== null) this.request(this.failedText, true) }
  cancel() {
    this.generation++
    if (this.pending && this.inNative) this.host.HoloceneNative?.cancelPrivateUi?.(this.pending.id, this.host.__hnDigestNonce ?? '')
    if (!this.host.HoloceneNative) this.host.speechSynthesis?.cancel()
    this.pending = null; this.inNative = false; this.nativeHeld = false; this.browserPlaying = false
  }
  private update() {
    const admission = this.observer.admission()
    const allowed = admission.ready && admission.allowed
    const native = this.host.HoloceneNative
    // Admission came back after being withheld while a request is marked in native. The native side drops a readback
    // silently when its own gate is closed at the moment of the call (no phase callback, F-Q8), so "in native" may be
    // false news. A request it is holding reports phase 'held' and resumes by itself: that one is left alone. Any other
    // is cancelled by id (a queued one is removed, so it cannot also speak) and sent again under a new id.
    // The cancel goes out before the admission, so a native resume cannot start the old request just to be cut.
    if (allowed && !this.previousAllowed && this.pending && this.inNative && !this.nativeHeld && native) {
      native.cancelPrivateUi?.(this.pending.id, this.host.__hnDigestNonce ?? '')
      this.pending.id = `private:${++this.serial}`
      this.inNative = false
    }
    if (allowed && !this.previousAllowed) this.nativeHeld = false
    native?.privateSpeechAdmission?.(JSON.stringify(admission), this.host.__hnDigestNonce ?? '')
    if (!native && !allowed && this.previousAllowed) { this.generation++; this.browserPlaying = false; this.host.speechSynthesis?.cancel() }
    this.previousAllowed = allowed
    if (!allowed || !this.pending || this.incomplete || this.inNative || this.browserPlaying) return
    if (native) {
      // Old native hosts cannot enforce admission at queue playback. Never fall back to unsafe speakUi.
      if (!native.privateSpeechAdmission || !native.speakPrivateUi || !this.host.__hnDigestNonce) return
      this.inNative = true
      native.speakPrivateUi(this.pending.id, this.pending.text, this.host.__hnDigestNonce ?? '')
      return
    }
    this.browserPlaying = true
    const version = ++this.generation
    const request = this.pending
    const parts = request.text.match(/[\s\S]{1,160}(?:\s|$)|[\s\S]{1,160}/g) ?? []
    const play = (index: number) => {
      if (version !== this.generation || this.pending !== request) return
      const gate = this.observer.admission()
      if (!gate.ready || !gate.allowed) return
      if (index === parts.length) { this.pending = null; this.browserPlaying = false; return }
      const Utterance = this.host.SpeechSynthesisUtterance
      if (!Utterance || !this.host.speechSynthesis) { this.incomplete = true; return }
      const utterance = new Utterance(parts[index])
      utterance.onstart = () => { if (!this.observer.admission().allowed) { this.generation++; this.browserPlaying = false; this.host.speechSynthesis.cancel() } }
      utterance.onend = () => play(index + 1)
      utterance.onerror = () => {
        if (version !== this.generation) return
        this.incomplete = true; this.browserPlaying = false
        if (request.retain) {
          this.failedText = request.text
          if (this.host.CustomEvent) this.host.dispatchEvent?.(new this.host.CustomEvent('hn-private-incomplete'))
        }
      }
      this.host.speechSynthesis.speak(utterance)
    }
    play(0)
  }
}
let speech: PrivateSpeech | undefined
export function sayPrivateUi(text: string) { (speech ??= new PrivateSpeech(getOperatorObserver())).request(text) }
export function sayPrivateReadback(text: string) { (speech ??= new PrivateSpeech(getOperatorObserver())).request(text, true) }
export function retryPrivateReadback() { speech?.retry() }
export function cancelPrivateUi() { speech?.cancel() }
