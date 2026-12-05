import { driveTiles, type Agent } from './roster.ts'

// One quiet interval after the LAST pointer or scroll interaction. Shared by parked and driving tiles.
export const TILE_SETTLE_MS = 700

type Press = { id: string; pointer: number; cancelled: boolean }
type PendingClick = { id: string; expires: number }

/** Keeps placement separate from live status, selection, and the recording target. */
export class TileStability {
  private until = 0
  private pointers = new Set<number>()
  private press: Press | null = null
  private pending: PendingClick | null = null
  private shown = new Map<string, Agent[]>()
  private members: Agent[] = []
  private activeSurface = ''
  private activeTiles: Agent[] | null = null

  surface(surface: string): void {
    if (this.activeSurface && this.activeSurface !== surface) {
      if (this.pointers.size) this.shown.set(surface, this.activeTiles ?? [])
      else this.shown.delete(surface)
    }
    this.activeSurface = surface
  }

  get deadline(): number { return this.until }

  private quietAt(now: number): void { this.until = now + TILE_SETTLE_MS }

  down(id: string, pointer: number, now: number): void {
    if (this.pointers.size) this.press = null // multi-touch cannot be a single-tile tap
    else this.press = { id, pointer, cancelled: false }
    this.pointers.add(pointer)
    this.pending = null
    this.quietAt(now)
  }

  /** Called on the document, even if the release is outside the tile or it was removed. */
  up(pointer: number, now: number, releasedId?: string | null): void {
    if (!this.pointers.delete(pointer)) return
    const press = this.press
    if (press?.pointer === pointer) {
      this.pending = !press.cancelled && (releasedId === undefined || releasedId === press.id)
        ? { id: press.id, expires: now + TILE_SETTLE_MS } : null
      this.press = null
    }
    this.quietAt(now)
  }

  cancel(pointer: number, now: number): void {
    if (!this.pointers.delete(pointer)) return
    this.press = null
    this.pending = null
    this.quietAt(now)
  }

  scroll(now: number): void {
    if (this.press) this.press.cancelled = true
    this.pending = null
    this.quietAt(now)
  }

  /** A click must belong to the exact tile pressed, still present in the current roster. */
  click(id: string, members: Agent[], now: number): Agent | null {
    const pending = this.pending
    this.pending = null
    if (!pending || pending.id !== id || now > pending.expires) return null
    this.quietAt(now)
    return members.find((agent) => agent.id === id) ?? null
  }

  /** A click on an ancestor or another control consumes the one-shot token. */
  discardClick(): void { this.pending = null }

  /** Keyboard activation has no pointer gesture; still resolve the current member by ID. */
  keyboard(id: string, members: Agent[]): Agent | null {
    return members.find((agent) => agent.id === id) ?? null
  }

  order(surface: string, members: Agent[], ranked: Agent[], locked: boolean, now: number): Agent[] {
    const ids = new Set(members.map((a) => a.id))
    if (this.press && !ids.has(this.press.id)) this.press.cancelled = true
    if (this.pending && !ids.has(this.pending.id)) this.pending = null
    const previous = this.shown.get(surface)
    const priorMembers = this.members
    let next: Agent[]
    if (!locked && now >= this.until && !this.pointers.size) {
      next = ranked
    } else {
      // Removal cannot leave a tappable ghost. Keep surviving slots in place; newcomers wait for settle.
      next = previous?.filter((a) => ids.has(a.id)).map((a) => members.find((m) => m.id === a.id)!) ?? ranked
      // A new roster member has no old slot; append it, never replace the finger's target mid-press.
      if (priorMembers.length) next = [...next, ...members.filter((a) => !priorMembers.some((p) => p.id === a.id))]
    }
    this.members = members
    this.shown.set(surface, next)
    return next
  }

  /** The genuine host cap is unconditional, including during gestures and recordings. */
  visible(surface: string, members: Agent[], ranked: Agent[], locked: boolean, now: number,
    cap = 0, selectedId?: string, alsoId?: string): Agent[] {
    const previous = this.shown.get(surface)
    const ids = new Set(members.map((agent) => agent.id))
    const stable = !previous || (!locked && now >= this.until && !this.pointers.size) ? ranked :
      previous.filter((agent) => ids.has(agent.id))
        .map((agent) => members.find((member) => member.id === agent.id)!)
    // Retain the old order where possible, then fill vacant capped slots from the current projection.
    const candidates = [...stable, ...ranked.filter((agent) => !stable.some((old) => old.id === agent.id))]
    const next = cap > 0 ? driveTiles(candidates, selectedId, cap, alsoId) : candidates
    // If a host restriction forces the pressed tile out or moves its slot, the old press cannot activate it.
    if (this.press && (this.activeTiles?.findIndex((agent) => agent.id === this.press?.id) !== next.findIndex((agent) => agent.id === this.press?.id)
      || !next.some((agent) => agent.id === this.press?.id))) this.press.cancelled = true
    if (this.pending && !next.some((agent) => agent.id === this.pending?.id)) this.pending = null
    this.shown.set(surface, next)
    this.activeTiles = next
    return next
  }
}
