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

export function decodeWithdrawalSnapshot(raw: Uint8Array, route: string, enrollment: string): WithdrawalSnapshot {
  if (!ident(route) || !ident(enrollment) || !raw.length || raw.length > 1024 * 1024) throw new Error('scope or size')
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw)
  noDuplicateNames(text)
  const x: unknown = JSON.parse(text)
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

export type WithdrawalGrant = Readonly<WithdrawalActive & { epoch: number }>
export type WithdrawalLedger = {
  revision: number; wire: string; active: Record<string, WithdrawalActive>; known: Record<string, WithdrawalActive | WithdrawalRequest>;
  retired: string[]; requests: Record<string, WithdrawalRequest>; observed: string[]
}
export interface WithdrawalStore {
  // A successful save must mean the entire record has committed durably.
  load(): Promise<WithdrawalLedger | null>
  save(value: WithdrawalLedger): Promise<void>
}

/** One serialized authority stream per enrollment. No stale async operation can renew a grant. */
export class WithdrawalAuthority {
  private ledger: WithdrawalLedger | null = null
  private usable = false
  private epoch = 0
  private serial: Promise<void> = Promise.resolve()
  private listeners = new Set<() => void>()
  private readonly route: string
  private readonly enrollment: string
  private readonly transport: WithdrawalTransport
  private readonly store: WithdrawalStore
  constructor(route: string, enrollment: string, transport: WithdrawalTransport, store: WithdrawalStore) {
    this.route = route; this.enrollment = enrollment; this.transport = transport; this.store = store
  }

  subscribe(fn: () => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  private fence(): void {
    this.usable = false
    this.epoch++
    for (const f of this.listeners) { try { f() } catch { /* one consumer cannot block the others */ } }
  }
  invalidate(): void { this.fence() }
  grant(key: string): WithdrawalGrant | null {
    if (!this.usable || !this.ledger) return null
    const active = Object.values(this.ledger.active).find(a => a.key === key)
    return active ? Object.freeze({ ...active, epoch: this.epoch }) : null
  }
  valid(grant: WithdrawalGrant): boolean {
    if (!this.usable || grant.epoch !== this.epoch || !this.ledger) return false
    const active = own(this.ledger.active, grant.generation)
    const { epoch: _epoch, ...rest } = grant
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
    // Fence immediately, even if another refresh is still in flight.
    this.fence()
    const ticket = this.epoch
    const work = async () => {
      try {
        if (!this.ledger) this.ledger = await this.store.load() || { revision: -1, wire: '', active: {}, known: {}, retired: [], requests: {}, observed: [] }
        const bytes = await this.transport.snapshot()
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
          await this.store.save(result)
          this.ledger = result
        }
        if (ticket === this.epoch) this.usable = true
      } catch (e) { if (ticket === this.epoch) this.fence(); throw e }
    }
    const next = this.serial.then(work, work)
    this.serial = next.catch(() => {})
    return next
  }
}

/** No authority transport is enrolled in production yet. */
export const withdrawalAdmission = Object.freeze({ allows(_key: string): boolean { return false } })
