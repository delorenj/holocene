import { CALL_FETCH_MS, CALL_TRUST_MS, CALL_UNKNOWN, holding, noteCall, parseCall, recheckDue, type CallState } from './callhold.ts'
import { PUSH_STALE_MS, pushBackoff, pushLive } from './push.ts'
import { validDeviceId } from './ledger.ts'
import { rosterDb } from './pad-store.ts'

export type Admission = { ready: boolean; allowed: boolean; transitions: { at: number; allowed: boolean }[] }
type Feed = (kind: string, data: unknown) => void
/** The existing proxy observation/policy, now one owner shared by every hosted surface. */
export class OperatorObserver {
  state: CallState = CALL_UNKNOWN
  ready = false
  heardAt = 0
  nats = false
  private revision = 0
  private reads = 0
  private appliedRead = 0
  private askedAt = 0
  private listeners = new Set<() => void>()
  private feeds = new Set<Feed>()
  private boundary: ReturnType<typeof setTimeout> | undefined
  private interval: ReturnType<typeof setInterval> | undefined
  private retry: ReturnType<typeof setTimeout> | undefined
  private stream: EventSource | null = null
  private stopped = true
  private deviceId = ''
  private failures = 0
  private openedAt = 0
  private car: boolean
  private request: typeof fetch
  private clock: () => number
  private events: ((url: string) => EventSource) | null
  constructor(car: boolean, request: typeof fetch = (input, init) => fetch(input, init), clock = Date.now,
    events: ((url: string) => EventSource) | null = typeof EventSource === 'undefined' ? null : url => new EventSource(url)) {
    this.car = car; this.request = request; this.clock = clock; this.events = events
  }
  admission(): Admission {
    const now = this.clock(), allowed = !holding(this.state, now, this.car)
    const edges = [...new Set([this.state.carUntil ?? 0, this.state.at + CALL_TRUST_MS])].filter(t => t > now).sort((a, b) => a - b)
    return { ready: this.ready, allowed: this.ready && allowed,
      transitions: this.ready ? edges.map(at => ({ at, allowed: !holding(this.state, at, this.car) })) : [] }
  }
  subscribe(fn: () => void) { this.listeners.add(fn); fn(); return () => { this.listeners.delete(fn) } }
  feed(fn: Feed) { this.feeds.add(fn); return () => { this.feeds.delete(fn) } }
  acceptState(state: CallState) { this.revision++; this.state = state; this.ready = true; this.emit() }
  private emit() {
    clearTimeout(this.boundary)
    for (const listener of this.listeners) listener()
    const next = this.admission().transitions[0]
    if (next && !this.stopped) this.boundary = setTimeout(() => this.emit(), Math.max(1, next.at - this.clock()))
  }
  async refresh() {
    const serial = ++this.reads, revision = this.revision
    this.askedAt = this.clock()
    const ctl = new AbortController(), timeout = setTimeout(() => ctl.abort(), CALL_FETCH_MS)
    try {
      const answer = await this.request('/upload/operator', { cache: 'no-store', signal: ctl.signal })
      const info = answer.ok ? parseCall(await answer.json()) : null
      if (revision === this.revision && serial > this.appliedRead) {
        this.appliedRead = serial
        if (info) this.state = noteCall(this.state, info, this.clock())
      }
    } catch { /* Same fail-open/trust policy: an unavailable endpoint does not invent a call or fresh presence. */ }
    finally { clearTimeout(timeout); this.ready = true; this.emit() }
  }
  device(id: string) { if (id === this.deviceId) return; this.deviceId = id; this.closeStream(); this.open() }
  start() {
    if (!this.stopped) return
    this.stopped = false
    void this.refresh()
    void rosterDb('readonly', s => s.get('device')).then(id => { if (validDeviceId(id)) this.device(id); else this.open() })
    this.interval = setInterval(() => {
      const now = this.clock()
      if (recheckDue(this.state, this.askedAt, now, pushLive(this.heardAt, this.nats, now))) void this.refresh()
      this.emit()
      if (this.stream && now - (this.heardAt || this.openedAt) > PUSH_STALE_MS) { this.closeStream(); this.schedule() }
    }, 2500)
  }
  stop() { this.stopped = true; clearInterval(this.interval); clearTimeout(this.boundary); clearTimeout(this.retry); this.closeStream() }
  private closeStream() { this.stream?.close(); this.stream = null; this.heardAt = 0 }
  private schedule() { clearTimeout(this.retry); if (!this.stopped) this.retry = setTimeout(() => this.open(), pushBackoff(this.failures++)) }
  private open() {
    if (this.stopped || this.stream || !this.events) return
    const kind = this.car ? 'car' : 'browser'
    try { this.stream = this.events(`/upload/events?device=${encodeURIComponent(this.deviceId)}&host=${kind}`) }
    catch { this.schedule(); return }
    this.openedAt = this.clock()
    const source = this.stream
    for (const kind of ['hello', 'beat', 'resync', 'memo', 'call']) source.addEventListener(kind, e => {
      let data: any
      try { data = JSON.parse((e as MessageEvent).data) } catch { return }
      this.heardAt = this.clock()
      if (typeof data?.nats === 'boolean') this.nats = data.nats
      if (kind === 'hello' || kind === 'resync') { this.failures = 0; void this.refresh() }
      if (kind === 'call') {
        const info = parseCall(data)
        if (info) this.acceptState(noteCall(this.state, info, this.clock()))
      }
      for (const listener of this.feeds) listener(kind, data)
    })
    source.onerror = () => { if (source.readyState === 2) { this.closeStream(); this.schedule() } }
  }
}
let observer: OperatorObserver | undefined
export function getOperatorObserver(): OperatorObserver {
  if (!observer) { observer = new OperatorObserver(!!(window as any).HoloceneNative); observer.start() }
  return observer
}
