// HOLOC-121: the authority is not deployed. The decoder and generation state
// below are source-only; production admission remains denied until transport,
// durable suppression and consumer quiescence are wired.
export type WithdrawalActive = { channel: string; key: string; generation: string; sha256: string; size: number; published_at: string }
export type WithdrawalRequest = { request_id: string; channel: string; key: string; generation: string }
export type WithdrawalSnapshot = { version: 'earshot-withdrawal.v1'; route_id: string; enrollment_id: string; revision: number; active: WithdrawalActive[]; withdrawals: WithdrawalRequest[] }
export interface WithdrawalTransport {
  snapshot(): Promise<Uint8Array>
  receipt(body: Uint8Array): Promise<Uint8Array>
}

const identity = /^[A-Za-z0-9_-]{1,128}$/
const channel = /^[a-z0-9][a-z0-9_-]{0,31}$/
const digest = /^[a-f0-9]{64}$/
// Wire identities may be any valid identifier, including JavaScript object prototype
// names. Treat ledger records as dictionaries, never as inherited properties.
const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined
const put = <T>(record: Record<string, T>, key: string, value: T): void => {
  Object.defineProperty(record, key, { value, writable: true, enumerable: true, configurable: true })
}
const validInstant = (value: unknown): value is string => {
  if (typeof value !== 'string') return false
  const match = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?Z$/.exec(value)
  if (!match) return false
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return false
  const d = new Date(ms)
  return d.getUTCFullYear() === Number(match[1]) && d.getUTCMonth() + 1 === Number(match[2]) &&
    d.getUTCDate() === Number(match[3]) && d.getUTCHours() === Number(match[4]) &&
    d.getUTCMinutes() === Number(match[5]) && d.getUTCSeconds() === Number(match[6])
}
const fields = (value: unknown, names: string[]): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === names.length && names.every(k => Object.prototype.hasOwnProperty.call(value, k))
const ident = (value: unknown): value is string => typeof value === 'string' && identity.test(value)
const objectKey = (ch: unknown, key: unknown): boolean => typeof ch === 'string' && channel.test(ch) &&
  typeof key === 'string' && key.length <= 512 && key.startsWith(ch + '/') &&
  /^[\x21-\x7e]+$/.test(key) && key.split('/').every(p => p !== '' && p !== '.' && p !== '..')

/** Strict JSON including duplicate-name rejection, before JSON.parse. */
function noDuplicateNames(text: string): void {
  let i = 0
  const ws = () => { while (/[\x20\t\r\n]/.test(text[i] || '\0')) i++ }
  const string = (): string => {
    const start = i++
    while (i < text.length) {
      if (text[i] === '\\') { i += 2; continue }
      if (text[i++] === '"') return JSON.parse(text.slice(start, i))
    }
    throw new Error('unterminated string')
  }
  const value = (): void => {
    ws()
    if (text[i] === '{') {
      i++; ws(); const seen = new Set<string>()
      if (text[i] === '}') { i++; return }
      for (;;) {
        ws(); if (text[i] !== '"') throw new Error('object name')
        const k = string(); if (seen.has(k)) throw new Error('duplicate name'); seen.add(k)
        ws(); if (text[i++] !== ':') throw new Error('colon')
        value(); ws(); const c = text[i++]; if (c === '}') return; if (c !== ',') throw new Error('object')
      }
    }
    if (text[i] === '[') {
      i++; ws(); if (text[i] === ']') { i++; return }
      for (;;) { value(); ws(); const c = text[i++]; if (c === ']') return; if (c !== ',') throw new Error('array') }
    }
    if (text[i] === '"') { string(); return }
    const m = /^(?:true|false|null|0|[1-9]\d*)/.exec(text.slice(i))
    if (!m) throw new Error('value'); i += m[0].length
  }
  value(); ws(); if (i !== text.length) throw new Error('trailing data')
}

/** Strict UTF-8 JSON with duplicate-name rejection: the only parser for authority wire and echo bytes. */
export function parseStrictJson(raw: Uint8Array): unknown {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw)
  noDuplicateNames(text)
  return JSON.parse(text)
}

export function decodeWithdrawalSnapshot(raw: Uint8Array, route: string, enrollment: string): WithdrawalSnapshot {
  if (!ident(route) || !ident(enrollment) || !raw.length || raw.length > 1024 * 1024) throw new Error('scope or size')
  const x: unknown = parseStrictJson(raw)
  if (!fields(x, ['version', 'route_id', 'enrollment_id', 'revision', 'active', 'withdrawals']) ||
      x.version !== 'earshot-withdrawal.v1' || x.route_id !== route || x.enrollment_id !== enrollment ||
      !Number.isSafeInteger(x.revision) || (x.revision as number) < 0 || !Array.isArray(x.active) ||
      !Array.isArray(x.withdrawals) || x.active.length > 10000 || x.withdrawals.length > 10000) throw new Error('snapshot')
  const generations = new Set<string>(), keys = new Set<string>(), requests = new Set<string>()
  for (const a of x.active) {
    if (!fields(a, ['channel', 'key', 'generation', 'sha256', 'size', 'published_at']) ||
        !objectKey(a.channel, a.key) || !ident(a.generation) || typeof a.sha256 !== 'string' || !digest.test(a.sha256) ||
        !Number.isSafeInteger(a.size) || (a.size as number) < 0 || (a.size as number) > 50 * 1024 * 1024 ||
        !validInstant(a.published_at)) throw new Error('active')
    const key = `${a.channel}\0${a.key}`
    if (generations.has(a.generation) || keys.has(key)) throw new Error('duplicate active')
    generations.add(a.generation); keys.add(key)
  }
  for (const w of x.withdrawals) {
    if (!fields(w, ['request_id', 'channel', 'key', 'generation']) || !ident(w.request_id) ||
        !objectKey(w.channel, w.key) || !ident(w.generation) || generations.has(w.generation) || requests.has(w.request_id)) throw new Error('withdrawal')
    requests.add(w.request_id)
  }
  return x as WithdrawalSnapshot
}

export type WithdrawalGrant = Readonly<WithdrawalActive & { epoch: number; route_id: string; enrollment_id: string; revision: number }>
export type WithdrawalLedger = {
  revision: number; wire: string; active: Record<string, WithdrawalActive>; known: Record<string, WithdrawalActive | WithdrawalRequest>;
  retired: string[]; requests: Record<string, WithdrawalRequest>; observed: string[]
}
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string')
/** A stored ledger is trusted only when every field has its exact shape; anything else is corruption, never reset. */
export function validLedger(v: unknown): v is WithdrawalLedger {
  return plain(v) && Number.isSafeInteger(v.revision) && (v.revision as number) >= -1 && typeof v.wire === 'string' &&
    plain(v.active) && plain(v.known) && plain(v.requests) && strings(v.retired) && strings(v.observed)
}
export interface WithdrawalStore {
  // A successful save must mean the entire record has committed durably.
  load(): Promise<WithdrawalLedger | null>
  save(value: WithdrawalLedger): Promise<void>
}

export const WITHDRAWAL_REFRESH_TIMEOUT_MS = 2000

/** One serialized authority stream per enrollment. No stale async operation can renew a grant. */
export class WithdrawalAuthority {
  private ledger: WithdrawalLedger | null = null
  private usable = false
  private epoch = 0
  private serial: Promise<void> = Promise.resolve()
  private pending = 0
  private storagePending = false
  private listeners = new Set<(removed: string[] | null) => void>()
  private readonly route: string
  private readonly enrollment: string
  private readonly transport: WithdrawalTransport
  private readonly store: WithdrawalStore
  constructor(route: string, enrollment: string, transport: WithdrawalTransport, store: WithdrawalStore) {
    this.route = route; this.enrollment = enrollment; this.transport = transport; this.store = store
  }

  subscribe(fn: (removed: string[] | null) => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  isRefreshing(): boolean { return this.pending > 0 }
  currentWire(): string | null { return this.usable && !this.pending && this.ledger ? this.ledger.wire : null }
  private notify(removed: string[] | null): void {
    let failed = false
    for (const f of this.listeners) { try { f(removed) } catch { failed = true } }
    if (failed) throw Error('withdrawal consumer fence failed')
  }
  private fence(): void {
    this.usable = false
    this.epoch++
    this.notify(null)
  }
  invalidate(): void { this.fence() }
  grant(key: string): WithdrawalGrant | null {
    if (!this.usable || this.pending || !this.ledger) return null
    const active = Object.values(this.ledger.active).find(a => a.key === key)
    return active ? Object.freeze({ ...active, epoch: this.epoch, route_id: this.route, enrollment_id: this.enrollment, revision: this.ledger.revision }) : null
  }
  valid(grant: WithdrawalGrant): boolean {
    if (!this.usable || this.pending || grant.epoch !== this.epoch || !this.ledger) return false
    const active = own(this.ledger.active, grant.generation)
    if (grant.route_id !== this.route || grant.enrollment_id !== this.enrollment || grant.revision > this.ledger.revision) return false
    const { epoch: _epoch, route_id: _route, enrollment_id: _enrollment, revision: _revision, ...rest } = grant
    return !!active && JSON.stringify(active) === JSON.stringify(rest)
  }
  async verify(grant: WithdrawalGrant, blob: Blob, metadata: { size: number; lastModified: string }): Promise<boolean> {
    if (!this.valid(grant) || metadata.size !== grant.size || blob.size !== grant.size ||
        Date.parse(metadata.lastModified) !== Date.parse(grant.published_at)) return false
    try {
      const bytes = await blob.arrayBuffer()
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('')
      return this.valid(grant) && hash === grant.sha256
    } catch { return false }
  }
  refresh(): Promise<void> {
    // Suspend new admissions while a read is outstanding, but leave already-playing
    // audio alone until the snapshot proves removal or the authority fails.
    this.pending++
    const ticket = this.epoch
    const current = () => { if (ticket !== this.epoch) throw Error('stale withdrawal refresh') }
    const work = async () => {
      current()
      if (this.storagePending) throw Error('withdrawal storage operation still pending')
      // The committed record is the authority on every refresh, not only the first: another tab may have advanced it,
      // and a record that vanished, regressed or lost its shape is corruption. Corruption denies; it is never reset.
      this.storagePending = true
      const loaded = await this.store.load().finally(() => { this.storagePending = false })
      current()
      if (loaded !== null && !validLedger(loaded)) throw Error('withdrawal ledger invalid')
      if (this.ledger && this.ledger.revision >= 0 && (!loaded || loaded.revision < this.ledger.revision ||
          loaded.revision === this.ledger.revision && loaded.wire !== this.ledger.wire)) throw Error('withdrawal ledger regressed')
      const held = this.ledger
      this.ledger = loaded || this.ledger || { revision: -1, wire: '', active: {}, known: {}, retired: [], requests: {}, observed: [] }
      // Another tab may already have committed a retirement of a generation this tab still holds a grant for. Adopting that
      // record is the proof of removal: fence exactly those generations now, or their output would keep sounding.
      if (held && loaded) {
        const gone = Object.keys(held.active).filter(generation => !own(loaded.active, generation))
        if (gone.length) { current(); this.notify(gone) }
      }
      const bytes = await this.transport.snapshot()
      current()
        const next = decodeWithdrawalSnapshot(bytes, this.route, this.enrollment)
        const wire = new TextDecoder().decode(bytes)
        const old = this.ledger
        if (next.revision < old.revision || (next.revision === old.revision && wire !== old.wire)) throw Error('stale revision')
        if (next.revision !== old.revision) {
          const result: WithdrawalLedger = JSON.parse(JSON.stringify(old))
          const active: Record<string, WithdrawalActive> = {}
          const retired = new Set(result.retired)
          const incoming = new Set(next.active.map(a => a.generation))
          for (const generation of Object.keys(old.active)) if (!incoming.has(generation)) retired.add(generation)
          for (const w of next.withdrawals) {
            const prior = own(result.known, w.generation)
            const previousRequest = own(result.requests, w.request_id)
            if (prior && (prior.channel !== w.channel || prior.key !== w.key) || previousRequest && JSON.stringify(previousRequest) !== JSON.stringify(w)) throw Error('withdrawal binding')
            put(result.known, w.generation, prior || w)
            put(result.requests, w.request_id, w)
            retired.add(w.generation)
          }
          for (const a of next.active) {
            const prior = own(result.known, a.generation)
            if (retired.has(a.generation) || prior && JSON.stringify(prior) !== JSON.stringify(a)) throw Error('generation binding')
            put(result.known, a.generation, a)
            put(active, a.generation, a)
          }
          result.retired = [...retired]
          result.observed = [...new Set([...result.observed, ...Object.keys(active)])]
          result.active = active; result.revision = next.revision; result.wire = wire
          this.storagePending = true
          await this.store.save(result).finally(() => { this.storagePending = false })
          current()
          this.ledger = result
          const removed = Object.keys(old.active).filter(id => !own(active, id))
          if (removed.length) this.notify(removed)
        }
        current()
        this.usable = true
    }
    let timer: ReturnType<typeof setTimeout>
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('withdrawal refresh timeout')), WITHDRAWAL_REFRESH_TIMEOUT_MS) })
    const next = Promise.race([this.serial.then(work, work), timeout])
      .catch(e => {
        // A timed-out write may still commit later. Reload it before any later admission,
        // and never issue another storage operation while it remains unsettled.
        if (this.storagePending) this.ledger = null
        if (ticket === this.epoch) this.fence()
        throw e
      })
      .finally(() => { clearTimeout(timer); this.pending-- })
    this.serial = next.catch(() => {})
    return next
  }
}

export type ListMetadata = { size: number; lastModified: string }

/** Installation is module-scoped, not reachable through a page or bridge global. */
class GenerationAdmission {
  private authority: WithdrawalAuthority | null = null
  private unsubscribe: (() => void) | null = null
  private listeners = new Set<(removed: { generations: string[]; keys: string[] } | null) => void>()
  private readyListeners = new Set<(wire: string) => void>()
  private metadata = new Map<string, { grant: WithdrawalGrant; value: ListMetadata }>()
  private serial = 0
  install(authority: WithdrawalAuthority | null): void {
    this.unsubscribe?.(); this.fence(null); this.authority = authority
    this.unsubscribe = authority?.subscribe(removed => this.fence(removed)) || null
  }
  private fence(removed: string[] | null): void {
    this.serial++
    const keys: string[] = []
    for (const [key, entry] of this.metadata) {
      if (removed === null || removed.includes(entry.grant.generation)) { keys.push(key); this.metadata.delete(key) }
    }
    for (const listener of this.listeners) listener(removed === null ? null : { generations: removed, keys })
  }
  subscribe(listener: (removed: { generations: string[]; keys: string[] } | null) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  onReady(listener: (wire: string) => void): () => void { this.readyListeners.add(listener); return () => this.readyListeners.delete(listener) }
  async refresh(): Promise<void> {
    const a = this.authority
    if (!a) return
    await a.refresh()
    const wire = a.currentWire()
    if (a === this.authority && wire) for (const listener of this.readyListeners) listener(wire)
  }
  listToken(): number { return this.serial }
  remember(key: string, metadata: ListMetadata, token: number): void {
    if (token !== this.serial || this.authority?.isRefreshing()) return
    const grant = this.authority?.grant(key)
    if (!grant || !this.authority?.valid(grant)) { this.metadata.delete(key); return }
    if (metadata.size !== grant.size || !Number.isFinite(Date.parse(metadata.lastModified)) || Date.parse(metadata.lastModified) !== Date.parse(grant.published_at)) {
      if (this.metadata.has(key)) this.authority?.invalidate()
      else this.metadata.delete(key)
      return
    }
    const previous = this.metadata.get(key)
    if (previous && this.authority?.valid(previous.grant) && previous.grant.generation === grant.generation) return
    this.metadata.set(key, { grant, value: metadata })
  }
  grant(key: string): WithdrawalGrant | null {
    const item = this.metadata.get(key)
    return item && this.authority?.valid(item.grant) ? item.grant : null
  }
  allows(key: string): boolean { return !!this.grant(key) }
  valid(grant: WithdrawalGrant): boolean { return !!this.authority?.valid(grant) && this.grant(grant.key) === grant }
  async verify(grant: WithdrawalGrant, blob: Blob): Promise<boolean> {
    const item = this.metadata.get(grant.key)
    return !!item && item.grant === grant && !!this.authority && await this.authority.verify(grant, blob, item.value) && this.valid(grant)
  }
  permit(grant: WithdrawalGrant): string {
    return JSON.stringify({ generation_id: grant.generation, key: grant.key, sha256: grant.sha256, size: grant.size,
      route_id: grant.route_id, enrollment_id: grant.enrollment_id, revision: grant.revision })
  }
}

/** Default deny until a trusted application module installs an enrolled authority. */
export const withdrawalAdmission = new GenerationAdmission()
export function installWithdrawalAuthority(authority: WithdrawalAuthority | null): void { withdrawalAdmission.install(authority) }
