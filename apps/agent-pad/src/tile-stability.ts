import type { Agent } from './roster'

// One quiet interval after the LAST pointer or scroll interaction. Shared by parked and driving tiles.
export const TILE_SETTLE_MS = 700

type Gesture = { id: string; pointer: number; cancelled: boolean }

/** Keeps placement separate from live status, selection, and the recording target. */
export class TileStability {
  private until = 0
  private gesture: Gesture | null = null
  private shown = new Map<string, Agent[]>()
  private members: Agent[] = []
  private activeSurface = ''
  private activeTiles: Agent[] | null = null

  surface(surface: string): void {
    if (this.activeSurface && this.activeSurface !== surface) {
      if (this.gesture) this.shown.set(surface, this.activeTiles ?? [])
      else this.shown.delete(surface)
    }
    this.activeSurface = surface
  }

  get deadline(): number { return this.until }

  private quietAt(now: number): void { this.until = now + TILE_SETTLE_MS }

  down(id: string, pointer: number, now: number): void {
    this.gesture = { id, pointer, cancelled: false }
    this.quietAt(now)
  }

  up(pointer: number, now: number): void {
    if (this.gesture?.pointer !== pointer) return
    this.quietAt(now)
  }

  cancel(pointer: number, now: number): void {
    if (this.gesture?.pointer !== pointer) return
    this.gesture = null
    this.quietAt(now)
  }

  scroll(now: number): void {
    this.gesture = null
    this.quietAt(now)
  }

  /** A click must belong to the exact tile pressed, still present in the current roster. */
  click(id: string, members: Agent[], now: number): Agent | null {
    const gesture = this.gesture
    this.gesture = null
    if (!gesture || gesture.id !== id || gesture.cancelled) return null
    this.quietAt(now)
    return members.find((agent) => agent.id === gesture.id) ?? null
  }

  /** Keyboard activation has no pointer gesture; still resolve the current member by ID. */
  keyboard(id: string, members: Agent[]): Agent | null {
    return members.find((agent) => agent.id === id) ?? null
  }

  order(surface: string, members: Agent[], ranked: Agent[], locked: boolean, now: number): Agent[] {
    const ids = new Set(members.map((a) => a.id))
    if (this.gesture && !ids.has(this.gesture.id)) this.gesture.cancelled = true
    const previous = this.shown.get(surface)
    const priorMembers = this.members
    let next: Agent[]
    if (!locked && now >= this.until && !this.gesture) {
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

  /** A cap or layout change has its own visible set, but an active gesture keeps the old slots. */
  visible(surface: string, members: Agent[], ranked: Agent[], locked: boolean, now: number): Agent[] {
    const previous = this.shown.get(surface)
    if (!previous || (!locked && now >= this.until && !this.gesture)) {
      this.shown.set(surface, ranked)
      this.activeTiles = ranked
      return ranked
    }
    const ids = new Set(members.map((agent) => agent.id))
    const next = previous.filter((agent) => ids.has(agent.id))
      .map((agent) => members.find((member) => member.id === agent.id)!)
    this.shown.set(surface, next)
    this.activeTiles = next
    return next
  }
}
