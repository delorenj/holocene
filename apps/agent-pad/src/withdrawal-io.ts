import { decodeWithdrawalSnapshot, validLedger, type WithdrawalGrant, type WithdrawalLedger, type WithdrawalRequest, type WithdrawalStore, type WithdrawalTransport } from './withdrawal.ts'
import type { CredentialLease, CredentialSource } from './withdrawal-credential.ts'

/**
 * Source-only primitives. The caller owns authenticated request construction and
 * must bind it to the same route and enrollment as the authority instance. These
 * do not install an authority or constitute an output/quiescence barrier.
 */
/** The lease is part of the type: a request that cannot be fenced cannot be a withdrawal request. */
export type RequestLease = Pick<CredentialLease, 'signal' | 'current' | 'release' | 'abort'>
export type LeasedResponse = { response: Response; lease: RequestLease }
export type AuthenticatedWithdrawalRequest = (method: 'GET' | 'POST', body?: Uint8Array) => Promise<LeasedResponse>

/** One-shot request deadlines (not a schedule): a hung exchange is aborted through its own lease, never left to wedge a later drain. */
export const WITHDRAWAL_SNAPSHOT_DEADLINE_MS = 5000
export const WITHDRAWAL_RECEIPT_DEADLINE_MS = 10000
const DEFAULT_DEADLINES = { snapshot: WITHDRAWAL_SNAPSHOT_DEADLINE_MS, receipt: WITHDRAWAL_RECEIPT_DEADLINE_MS }

/** Explicit origin and credential epoch, never sourced from upload or URL data. The lease spans request, response and body. */
export function withdrawalBearerRequest(endpoint: string, expectedOrigin: string, source: CredentialSource, fetcher: typeof fetch = fetch, deadlines = DEFAULT_DEADLINES): AuthenticatedWithdrawalRequest {
  const url = new URL(endpoint)
  if (url.protocol !== 'https:' || url.origin !== expectedOrigin || url.pathname !== '/v1/withdrawal' || url.search || url.hash || url.username || url.password) throw Error('withdrawal endpoint')
  if (!source || typeof source.lease !== 'function') throw Error('withdrawal credential epoch required')
  return async (method, body) => {
    const lease = await source.lease()
    // Until the response head arrives the lease itself is the only handle on the request, so that deadline lives here.
    const headTimer = setTimeout(() => { try { lease.abort() } catch { /* already finished */ } }, method === 'GET' ? deadlines.snapshot : deadlines.receipt)
    try {
      if (!lease.current()) throw Error('withdrawal credential revoked')
      const bearer = (lease as CredentialLease).bearer
      if (!bearer || /[\x00-\x20\x7f]/.test(bearer)) throw Error('withdrawal credential unavailable')
      const response = await fetcher(url.href, { method, cache: 'no-store', credentials: 'omit', redirect: 'error', signal: lease.signal,
        headers: { Authorization: `Bearer ${bearer}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: body.slice().buffer } : {}) })
      if (!lease.current()) { void response.body?.cancel().catch(() => {}); throw Error('withdrawal credential revoked') }
      return { response, lease }
    } catch (error) { lease.release(); throw error } finally { clearTimeout(headTimer) }
  }
}

export class AuthenticatedWithdrawalTransport implements WithdrawalTransport {
  private readonly request: AuthenticatedWithdrawalRequest
  private readonly deadlines: { snapshot: number; receipt: number }
  constructor(request: AuthenticatedWithdrawalRequest, deadlines = DEFAULT_DEADLINES) {
    this.request = request; this.deadlines = deadlines
  }

  private async read(method: 'GET' | 'POST', deadline: number, body?: Uint8Array): Promise<Uint8Array> {
    const issued = this.request(method, body?.slice())
    let timer: ReturnType<typeof setTimeout> | undefined
    let leased: LeasedResponse
    // The deadline also covers a request that has not produced its response head yet.
    const early = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('withdrawal request deadline')), deadline) })
    try { leased = await Promise.race([issued, early]) } catch (error) {
      clearTimeout(timer)
      void issued.then(l => { try { l?.lease?.abort(); void l?.response?.body?.cancel().catch(() => {}) } catch { /* already finished */ } }, () => {})
      throw error
    }
    const { response, lease } = leased || ({} as LeasedResponse)
    if (!response || !lease || typeof lease.current !== 'function' || typeof lease.release !== 'function' || typeof lease.abort !== 'function' || !(lease.signal instanceof AbortSignal)) {
      clearTimeout(timer)
      void response?.body?.cancel().catch(() => {})
      throw Error('withdrawal credential lease required')
    }
    clearTimeout(timer)
    // The body deadline aborts the lease AND rejects the read race, so a fetcher that ignores the signal cannot wedge a drain.
    let bodyTimer: ReturnType<typeof setTimeout> | undefined
    const bodyDeadline = new Promise<never>((_, reject) => { bodyTimer = setTimeout(() => { try { lease.abort() } catch { /* already finished */ } reject(Error('withdrawal body deadline')) }, deadline) })
    bodyDeadline.catch(() => {})
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
    try {
      // The lease must still be current when the head, every body chunk and the whole body have been seen.
      const live = () => { if (!lease.current()) throw Error('withdrawal credential revoked') }
      live()
      if (!response.ok || response.redirected) throw Error('withdrawal authority unavailable')
      const length = response.headers.get('content-length')
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > 1024 * 1024)) throw Error('withdrawal response size')
      if (!response.body) throw Error('withdrawal response body missing')
      reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let size = 0
      for (;;) {
        const { done, value } = await Promise.race([reader.read(), bodyDeadline])
        live()
        if (done) break
        size += value.byteLength
        if (size > 1024 * 1024) throw Error('withdrawal response size')
        chunks.push(value.slice())
      }
      if (!size) throw Error('withdrawal response size')
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
      live()
      return bytes
    } catch (error) {
      void reader?.cancel().catch(() => {})
      throw error
    } finally {
      clearTimeout(bodyTimer)
      try { reader?.releaseLock() } catch { /* a cancelled read still holds the lock until it settles */ }
      lease.release()
    }
  }

  snapshot(): Promise<Uint8Array> { return this.read('GET', this.deadlines.snapshot) }
  receipt(body: Uint8Array): Promise<Uint8Array> {
    if (!body.length || body.length > 8192) return Promise.reject(Error('withdrawal receipt size'))
    return this.read('POST', this.deadlines.receipt, body)
  }
}

/** The exact wire object a consumer sends and a producer echoes. */
export type ReceiptBody = { version: 'earshot-withdrawal.v1'; route_id: string; enrollment_id: string; request_id: string; channel: string; key: string; generation: string; result: 'withdrawn' }
const receiptNames = ['version', 'route_id', 'enrollment_id', 'request_id', 'channel', 'key', 'generation', 'result'] as const
/** Strict semantic equality: exactly these eight string members, each equal. Byte layout and member order do not matter. */
export function sameReceipt(a: unknown, b: unknown): boolean {
  if (!a || typeof a !== 'object' || Array.isArray(a) || !b || typeof b !== 'object' || Array.isArray(b)) return false
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>
  if (Object.keys(x).length !== receiptNames.length || Object.keys(y).length !== receiptNames.length) return false
  return receiptNames.every(n => Object.prototype.hasOwnProperty.call(x, n) && Object.prototype.hasOwnProperty.call(y, n) &&
    typeof x[n] === 'string' && x[n] === y[n])
}
export type ReceiptRecord = { receipt: ReceiptBody; state: 'pending' | 'acked' }

const scopeName = /^[A-Za-z0-9_-]{1,128}$/
type Envelope = { route: string; enrollment: string; ledger: WithdrawalLedger }

const hasOwn = (record: object, key: string) => Object.prototype.hasOwnProperty.call(record, key)
/** True when `next` keeps everything `old` recorded: a committed ledger is monotone. */
function covers(old: WithdrawalLedger, next: WithdrawalLedger): boolean {
  if (!validLedger(old) || !validLedger(next)) return false
  return old.observed.every(g => next.observed.includes(g)) && old.retired.every(g => next.retired.includes(g)) &&
    Object.keys(old.known).every(k => hasOwn(next.known, k)) && Object.keys(old.requests).every(k => hasOwn(next.requests, k))
}

/** One scope-bound record per enrollment; save resolves only after IDB commit. */
export class IndexedDbWithdrawalStore implements WithdrawalStore {
  private readonly key: string
  private readonly db: IDBDatabase
  private readonly route: string
  private readonly enrollment: string
  constructor(db: IDBDatabase, route: string, enrollment: string) {
    if (!scopeName.test(route) || !scopeName.test(enrollment)) throw Error('withdrawal store scope')
    this.db = db; this.route = route; this.enrollment = enrollment
    this.key = JSON.stringify([route, enrollment])
  }

  static async open(factory: IDBFactory, route: string, enrollment: string, database = 'holocene-withdrawal-v1'): Promise<IndexedDbWithdrawalStore> {
    if (!scopeName.test(route) || !scopeName.test(enrollment) || !database) throw Error('withdrawal store scope')
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(database, 1)
      request.onupgradeneeded = () => { request.result.createObjectStore('ledgers') }
      request.onerror = () => reject(request.error || Error('withdrawal database open'))
      request.onblocked = () => reject(Error('withdrawal database blocked'))
      request.onsuccess = () => resolve(request.result)
    })
    return new IndexedDbWithdrawalStore(db, route, enrollment)
  }

  close(): void { this.db.close() }

  /** Acquires a unique token in the same transaction domain as retirement. */
  acquire(grant: WithdrawalGrant): Promise<string> {
    const token = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('ledgers', 'readwrite', { durability: 'strict' })
      const store = tx.objectStore('ledgers')
      const get = store.get(this.key)
      get.onsuccess = () => {
        const e = get.result as Envelope | undefined
        const a = e?.ledger?.active && Object.prototype.hasOwnProperty.call(e.ledger.active, grant.generation) ? e.ledger.active[grant.generation] : undefined
        if (!e || e.route !== this.route || e.enrollment !== this.enrollment || grant.route_id !== this.route ||
          grant.enrollment_id !== this.enrollment || !a || e.ledger.retired.includes(grant.generation) ||
          a.channel !== grant.channel || a.key !== grant.key || a.generation !== grant.generation ||
          a.sha256 !== grant.sha256 || a.size !== grant.size || a.published_at !== grant.published_at) { tx.abort(); return }
        store.add({ route: this.route, enrollment: this.enrollment, generation: grant.generation, token }, JSON.stringify(['lease', this.route, this.enrollment, token]))
      }
      tx.oncomplete = () => resolve(token)
      tx.onabort = () => reject(tx.error || Error('withdrawal output admission refused'))
      tx.onerror = () => {}
    })
  }

  /** Only the owner holding the opaque token may release it after confirmed stop. */
  release(token: string, generation: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('ledgers', 'readwrite', { durability: 'strict' })
      const store = tx.objectStore('ledgers'), key = JSON.stringify(['lease', this.route, this.enrollment, token])
      const get = store.get(key)
      get.onsuccess = () => {
        const value = get.result
        if (!value || value.route !== this.route || value.enrollment !== this.enrollment || value.generation !== generation || value.token !== token) { tx.abort(); return }
        store.delete(key)
      }
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error || Error('withdrawal output release refused'))
      tx.onerror = () => {}
    })
  }

  /**
   * Atomically reserve a receipt only after observed-active, retirement and absence of every token. The reservation
   * is the durable pending identity: it survives offline, a bad echo and a restart, and is never downgraded once
   * acknowledged. Null means nothing may be sent now.
   */
  reserveReceipt(request: WithdrawalRequest): Promise<Uint8Array | null> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('ledgers', 'readwrite', { durability: 'strict' })
      const store = tx.objectStore('ledgers')
      const rkey = JSON.stringify(['receipt', this.route, this.enrollment, request.request_id])
      const ledgerRead = store.get(this.key), prior = store.get(rkey), all = store.getAll()
      let result: Uint8Array | null = null
      all.onsuccess = () => {
        const e = ledgerRead.result as Envelope | undefined
        try {
          if (!e || e.route !== this.route || e.enrollment !== this.enrollment) return
          const ledger = e.ledger
          if (!validLedger(ledger)) throw Error('withdrawal ledger invalid')
          const snap = decodeWithdrawalSnapshot(new TextEncoder().encode(ledger.wire), this.route, this.enrollment)
          const found = snap.withdrawals.find(w => w.request_id === request.request_id)
          const known = Object.prototype.hasOwnProperty.call(ledger.known, request.generation) ? ledger.known[request.generation] : undefined
          if (!found || found.channel !== request.channel || found.key !== request.key || found.generation !== request.generation ||
            !ledger.observed.includes(request.generation) || !ledger.retired.includes(request.generation) ||
            !known || known.key !== request.key || known.channel !== request.channel ||
            all.result.some(v => v?.route === this.route && v?.enrollment === this.enrollment && v?.generation === request.generation && typeof v?.token === 'string')) return
          const body: ReceiptBody = { version: 'earshot-withdrawal.v1', route_id: this.route, enrollment_id: this.enrollment,
            request_id: request.request_id, channel: request.channel, key: request.key, generation: request.generation, result: 'withdrawn' }
          const old = prior.result as { route?: string; enrollment?: string; receipt?: unknown; state?: string } | undefined
          if (old) {
            if (old.route !== this.route || old.enrollment !== this.enrollment || !sameReceipt(old.receipt, body)) throw Error('conflicting receipt identity')
            if (old.state === 'acked') return
          } else store.put({ route: this.route, enrollment: this.enrollment, receipt: body, state: 'pending' }, rkey)
          result = new TextEncoder().encode(JSON.stringify(body))
        } catch { result = null; tx.abort() }
      }
      tx.oncomplete = () => resolve(result)
      tx.onabort = () => reject(tx.error || Error('withdrawal receipt reservation refused'))
      tx.onerror = () => {}
    })
  }

  /** Every receipt identity this enrollment has reserved, with whether its echo was accepted. Read only. */
  receipts(): Promise<ReceiptRecord[]> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('ledgers', 'readonly')
      const all = tx.objectStore('ledgers').getAll()
      let value: ReceiptRecord[] = []
      all.onsuccess = () => {
        for (const v of all.result) {
          if (v?.route !== this.route || v?.enrollment !== this.enrollment || !v.receipt || typeof v.receipt !== 'object') continue
          if (v.state !== undefined && v.state !== 'pending' && v.state !== 'acked') { tx.abort(); return }
          value.push({ receipt: v.receipt, state: v.state === 'acked' ? 'acked' : 'pending' })
        }
      }
      tx.oncomplete = () => resolve(value)
      tx.onabort = () => reject(tx.error || Error('withdrawal receipt read aborted'))
      tx.onerror = () => {}
    })
  }

  /** Record that the producer echoed exactly this reserved receipt. Refuses anything not reserved or not equal. */
  ackReceipt(receipt: ReceiptBody, echo: unknown): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('ledgers', 'readwrite', { durability: 'strict' })
      const store = tx.objectStore('ledgers')
      const rkey = JSON.stringify(['receipt', this.route, this.enrollment, receipt.request_id])
      const get = store.get(rkey)
      get.onsuccess = () => {
        const old = get.result as { route?: string; enrollment?: string; receipt?: unknown; state?: string } | undefined
        if (!old || old.route !== this.route || old.enrollment !== this.enrollment || !sameReceipt(old.receipt, receipt) || !sameReceipt(echo, receipt)) { tx.abort(); return }
        if (old.state !== 'acked') store.put({ ...old, state: 'acked', echo }, rkey)
      }
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error || Error('withdrawal receipt acknowledgement refused'))
      tx.onerror = () => {}
    })
  }

  load(): Promise<WithdrawalLedger | null> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('ledgers', 'readonly')
      const store = tx.objectStore('ledgers')
      const get = store.get(this.key), all = store.getAll()
      let value: WithdrawalLedger | null = null
      all.onsuccess = () => {
        const envelope = get.result as Envelope | undefined
        if (envelope && (envelope.route !== this.route || envelope.enrollment !== this.enrollment || !envelope.ledger)) {
          tx.abort(); return
        }
        // No ledger is only a fresh enrollment while nothing else was ever recorded for it. A receipt or an output token
        // without its ledger means the record was lost: that is corruption and must deny, never silently start over.
        if (!envelope && all.result.some(v => v?.route === this.route && v?.enrollment === this.enrollment && (v.receipt || typeof v.token === 'string'))) {
          tx.abort(); return
        }
        value = envelope?.ledger ?? null
      }
      tx.oncomplete = () => resolve(value)
      tx.onabort = () => reject(tx.error || Error('withdrawal database read aborted'))
      tx.onerror = () => { /* onabort reports transaction failure */ }
    })
  }

  save(ledger: WithdrawalLedger): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('ledgers', 'readwrite', { durability: 'strict' })
      const store = tx.objectStore('ledgers')
      const get = store.get(this.key)
      get.onsuccess = () => {
        const old = get.result as Envelope | undefined
        // Protect against another tab's stale snapshot overwriting a newer one. A committed ledger only ever grows
        // (observed, retired, known, requests): a write built from an older base, even at the same revision and wire,
        // would drop another tab's observations, so it conflicts and fails closed. The next refresh reloads and adopts.
        if (old && (old.route !== this.route || old.enrollment !== this.enrollment || !old.ledger ||
          old.ledger.revision > ledger.revision ||
          (old.ledger.revision === ledger.revision && old.ledger.wire !== ledger.wire) ||
          !covers(old.ledger, ledger))) {
          tx.abort(); return
        }
        store.put({ route: this.route, enrollment: this.enrollment, ledger } satisfies Envelope, this.key)
      }
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error || Error('withdrawal database write aborted'))
      tx.onerror = () => { /* onabort reports transaction failure */ }
    })
  }
}
