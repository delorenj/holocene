/** Host state is an input, never an assertion of installer trust or real moving-host proof. */
export type HostInfo = {
  driving: boolean; noVideo: boolean; noText: boolean; noKeyboard: boolean; noSetup: boolean
  maxLabel: number; maxItems: number
}
export const PARKED_HOST: HostInfo = {
  driving: false, noVideo: false, noText: false, noKeyboard: false, noSetup: false, maxLabel: 0, maxItems: 0,
}
export const UNKNOWN_HOST: HostInfo = {
  ...PARKED_HOST, driving: true, noVideo: true, noText: true, noKeyboard: true, noSetup: true,
}
export function normHost(h: unknown, native = !!(globalThis as any).window?.HoloceneNative): HostInfo {
  if (!h || typeof h !== 'object' || typeof (h as HostInfo).driving !== 'boolean') return native ? UNKNOWN_HOST : PARKED_HOST
  const o = h as Partial<HostInfo>
  const limit = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
  return {
    driving: !!o.driving, noText: !!o.noText, noVideo: !!o.noVideo,
    noKeyboard: o.noKeyboard ?? !!o.driving, noSetup: o.noSetup ?? !!o.driving,
    maxLabel: limit(o.maxLabel), maxItems: limit(o.maxItems),
  }
}
export function readHost(): HostInfo {
  const native = (window as any).HoloceneNative
  try {
    const raw = native?.hostState?.()
    if (raw) return normHost(JSON.parse(raw))
  } catch { return UNKNOWN_HOST }
  // Old native hosts lack hostState. Never infer parked from a missing/disconnected car bridge.
  if (native) return UNKNOWN_HOST
  return new URLSearchParams(location.search).get('driving') === '1' ? UNKNOWN_HOST : PARKED_HOST
}

export type DrivingAction = { id: string; label: string; run(): void }
/** Strategy shared by Pad and Wingman. Selection is bound to identity, never a changing list index. */
export class ActionNavigator {
  id = ''
  open = false
  enter(actions: DrivingAction[]): DrivingAction | undefined {
    this.open = true
    this.id = actions.find(a => a.id === this.id)?.id ?? actions[0]?.id ?? ''
    return actions.find(a => a.id === this.id)
  }
  move(actions: DrivingAction[], delta: number): DrivingAction | undefined {
    const index = actions.findIndex(a => a.id === this.id)
    const next = actions[((index < 0 ? (delta > 0 ? -1 : 0) : index) + delta + actions.length) % actions.length]
    this.open = true
    this.id = next?.id ?? ''
    return next
  }
  apply(actions: DrivingAction[]): boolean {
    // A vanished action must be selected explicitly again, never replaced under the confirm key.
    if (!this.open) return false
    const action = actions.find(a => a.id === this.id)
    if (!action) return false
    action.run()
    return true
  }
  close() { this.open = false; this.id = '' }
}

export type NavigationConfirm = { action?: string; token?: string; nonce?: string }
/** Root remains the legacy protocol. A versioned request never silently downgrades. */
export function navigationProtocol(search: string): 'legacy' | 'strict-v1' | 'unsupported' {
  const values = new URLSearchParams(search).getAll('nav')
  return !values.length ? 'legacy' : values.length === 1 && values[0] === '1' ? 'strict-v1' : 'unsupported'
}
type NavigationBridge = {
  navigationCue?(nonce: string, token: string, text: string): void
  cancelNavigation?(nonce: string, token: string): void
}

/**
 * One renderer selection and its strict native readback. A confirm is NEVER Record/Send.
 * The token binds page instance, menu/selection generation, target identity, action id AND wording.
 * This is an interaction fence, not Summary/native playback admission authority.
 */
export class NavigationReadback {
  private generation = 0
  private choice?: { nonce: string; token: string; target: string; action: string; label: string; heard: boolean; bridge: NavigationBridge }
  offer(nonce: string, target: string, action: DrivingAction | undefined, text: string, bridge: NavigationBridge): boolean {
    this.invalidate()
    if (!nonce || !action || !bridge.navigationCue) return false
    const token = JSON.stringify([nonce, ++this.generation, target, action.id, action.label, text])
    this.choice = { nonce, token, target, action: action.id, label: action.label, heard: false, bridge }
    bridge.navigationCue(nonce, token, text)
    return true
  }
  state(token: string, phase: string) {
    if (this.choice?.token !== token) return
    if (phase === 'heard') this.choice.heard = true
    else this.invalidate()
  }
  invalidate() {
    const old = this.choice
    this.choice = undefined
    this.generation++
    if (old) old.bridge.cancelNavigation?.(old.nonce, old.token)
  }
  take(event: NavigationConfirm, nonce: string, target: string, action: DrivingAction | undefined): boolean {
    const c = this.choice
    // No effect, including speech/capture/unlock, on any stale or ordinary "confirm".
    if (event.action !== 'navigation_confirm' || !c || !c.heard || event.token !== c.token ||
        event.nonce !== nonce || c.nonce !== nonce || c.target !== target ||
        c.action !== action?.id || c.label !== action?.label) return false
    this.choice = undefined // consume before the action, including a synchronous rerender/reentrant confirm
    this.generation++
    return true
  }
}

/** Interface speech, not agent replies: native uses the existing single audio arbiter. */
export function sayUi(text: string) {
  const native = (window as any).HoloceneNative
  if (native?.speakUi) { native.speakUi(text); return }
  if (native) return // do not introduce an independent WebView player over native reply/capture audio
  if (typeof speechSynthesis !== 'undefined') {
    speechSynthesis.cancel()
    speechSynthesis.speak(new SpeechSynthesisUtterance(text))
  }
}

/** Real keyboard/rotary gestures enable browser audio; no text editor interception or host reserved keys. */
export function commandKey(e: KeyboardEvent): string | null {
  if (e.target instanceof HTMLElement && e.target.closest('input,textarea,[contenteditable=true]')) return null
  return ({ ArrowRight: 'select_next', ArrowLeft: 'select_prev', Enter: 'toggle_record', Escape: 'cancel', F2: 'menu' } as Record<string, string>)[e.key] ?? null
}

/** Public UI outcomes only: never a claim that a physical native speaker was heard. */
export const SOUND_STATUS = {
  native_ready: 'Native reply sound is ready. Browser audio unlock is not required.',
  unlocked: 'Reply sound unlocked.',
  already_ready: 'Reply sound is already ready.',
  held: 'Reply sound is held during a call. Retry after the call.',
  busy: 'Reply sound is busy. Retry after recording or playback finishes.',
  locked: 'Reply sound is still locked. Use Enable reply sound and confirm again.',
} as const
