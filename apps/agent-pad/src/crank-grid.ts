// Pure model for the Wingman crank grid (?surface=wingman): one tile per live crank pane, in tab order.
export type Pane = {
  key: string; pmName: string; tabName: string; avatar?: string | null; color?: string | null; busy?: boolean
  pmId?: string | null; project?: string | null; status?: string
  session?: string; paneId?: number; pid?: number; sessionId?: string | null; agent?: string
}
export const paneIdentity = (p?: Pane) => p ? JSON.stringify([p.key, p.session, p.paneId, p.pid, p.sessionId, p.agent, p.pmId, p.project, p.pmName, p.tabName]) : undefined
export const currentPane = (list: Pane[], p?: Pane) => !!p && list.filter(candidate => candidate.key === p.key).length === 1 && paneIdentity(list.find(candidate => candidate.key === p.key)) === paneIdentity(p)
// Capture identity validity before React runs its deferred state updater.
export function summaryCacheUpdate(previous: Pane[], next: Pane[]) {
  const keep = new Set(previous.filter(p => currentPane(next, p)).map(p => p.key))
  return (old: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(old).filter(([key]) => keep.has(key)))
}
// readback: the transcript is being read aloud; confirm only opens once the readback has had time to finish.
export type Phase = 'idle' | 'recording' | 'transcribing' | 'readback' | 'confirm' | 'sending' | 'done'
export type CrankState = { phase: Phase; key?: string; attempt?: string; text?: string }
export type CrankEvent =
  | { type: 'record'; key: string }
  | { type: 'transcribe' }
  | { type: 'readback'; attempt?: string; text?: string }
  | { type: 'ready' }
  | { type: 'send' }
  | { type: 'done' }
  | { type: 'cancel' }
export const initial: CrankState = { phase: 'idle' }

export function transition(s: CrankState, event: CrankEvent): CrankState {
  switch (event.type) {
    case 'cancel': return s.phase === 'sending' ? s : initial
    case 'record': return (s.phase === 'idle' || s.phase === 'done') && event.key ? { phase: 'recording', key: event.key } : s
    case 'transcribe': return s.phase === 'recording' ? { ...s, phase: 'transcribing' } : s
    case 'readback': return s.phase === 'transcribing' && event.attempt && event.text ? { ...s, phase: 'readback', attempt: event.attempt, text: event.text } : s
    case 'ready': return s.phase === 'readback' ? { ...s, phase: 'confirm' } : s
    case 'send': return s.phase === 'confirm' && s.attempt ? { ...s, phase: 'sending' } : s
    case 'done': return s.phase === 'sending' ? { ...s, phase: 'done' } : s
  }
}

/** Free to start something new (select another pane, take a fresh pane list, open the menu). */
export function settled(s: CrankState): boolean { return s.phase === 'idle' || s.phase === 'done' }

export function selectKey(panes: Pane[], key: string | undefined, delta: number): string | undefined {
  if (!panes.length) return undefined
  const index = panes.findIndex(p => p.key === key)
  if (index < 0) return panes[0].key
  return panes[(index + delta + panes.length) % panes.length].key
}

/** The host's item limit while driving: a window of tiles that always contains the selection. */
export function visiblePanes(panes: Pane[], key: string | undefined, maxItems: number): Pane[] {
  if (maxItems <= 0 || panes.length <= maxItems) return panes
  const index = Math.max(0, panes.findIndex(p => p.key === key))
  const start = Math.max(0, Math.min(index - Math.floor(maxItems / 2), panes.length - maxItems))
  return panes.slice(start, start + maxItems)
}

export function clip(label: string, maxLabel: number): string {
  return maxLabel > 0 && label.length > maxLabel ? `${label.slice(0, Math.max(1, maxLabel - 1))}…` : label
}

/** How long the spoken readback takes, so confirm never opens over it. */
export function readbackMs(spoken: string): number {
  return Math.min(25_000, 1_500 + spoken.length * 65)
}

/** The attempt lives 5 minutes on the server; the page drops it a little earlier. */
export const CONFIRM_TTL_MS = 4.5 * 60_000

export function sendOutcomeText(outcome: unknown, detail: unknown): string {
  switch (outcome) {
    case 'sent': return 'Sent.'
    case 'unconfirmed': return 'Typed, but the pane did not confirm it. Check the pane before sending again.'
    case 'log_failed': return 'Sent, but the send log failed.'
    case 'stale': return 'That pane changed. Nothing was sent.'
    case 'in_flight': return 'Already sending.'
    case 'refused': return `Refused: ${typeof detail === 'string' && detail ? detail : 'the pane is not ready'}. Nothing was sent.`
    default: return `Send failed${typeof detail === 'string' && detail ? `: ${detail}` : ''}. Check the pane before trying again.`
  }
}
