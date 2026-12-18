import { decodeWithdrawalSnapshot, type WithdrawalGrant, type WithdrawalLedger, type WithdrawalRequest, type WithdrawalStore, type WithdrawalTransport } from './withdrawal'

/**
 * Source-only primitives. The caller owns authenticated request construction and
 * must bind it to the same route and enrollment as the authority instance. These
 * do not install an authority or constitute an output/quiescence barrier.
 */
export type AuthenticatedWithdrawalRequest = (method: 'GET' | 'POST', body?: Uint8Array) => Promise<Response>

/** Explicit origin and credential provider, never sourced from upload or URL data. */
export function withdrawalBearerRequest(endpoint: string, expectedOrigin: string, credential: () => Promise<string>, fetcher: typeof fetch = fetch): AuthenticatedWithdrawalRequest {
  const url = new URL(endpoint)
  if (url.protocol !== 'https:' || url.origin !== expectedOrigin || url.pathname !== '/v1/withdrawal' || url.search || url.hash || url.username || url.password) throw Error('withdrawal endpoint')
  return async (method, body) => {
    const bearer = await credential()
    if (!bearer || /[\x00-\x20\x7f]/.test(bearer)) throw Error('withdrawal credential unavailable')
    return fetcher(url.href, { method, cache: 'no-store', credentials: 'omit', redirect: 'error',
      headers: { Authorization: `Bearer ${bearer}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: body.slice().buffer } : {}) })
  }
}

export class AuthenticatedWithdrawalTransport implements WithdrawalTransport {
  constructor(private readonly request: AuthenticatedWithdrawalRequest) {}

  private async read(method: 'GET' | 'POST', body?: Uint8Array): Promise<Uint8Array> {
    const response = await this.request(method, body?.slice())
    if (!response.ok || response.redirected) throw Error('withdrawal authority unavailable')
    const length = response.headers.get('content-length')
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > 1024 * 1024)) throw Error('withdrawal response size')
    if (!response.body) throw Error('withdrawal response body missing')
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > 1024 * 1024) { void reader.cancel().catch(() => {}); throw Error('withdrawal response size') }
        chunks.push(value.slice())
      }
    } finally { reader.releaseLock() }
    if (!size) throw Error('withdrawal response size')
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
    return bytes
  }

  snapshot(): Promise<Uint8Array> { return this.read('GET') }
  receipt(body: Uint8Array): Promise<Uint8Array> {
    if (!body.length || body.length > 8192) return Promise.reject(Error('withdrawal receipt size'))
    return this.read('POST', body)
  }
}

const scopeName = /^[A-Za-z0-9_-]{1,128}$/
type Envelope = { route: string; enrollment: string; ledger: WithdrawalLedger }

/** One scope-bound record per enrollment; save resolves only after IDB commit. */
export class IndexedDbWithdrawalStore implements WithdrawalStore {
  private readonly key: string
  constructor(private readonly db: IDBDatabase, private readonly route: string, private readonly enrollment: string) {
    if (!scopeName.test(route) || !scopeName.test(enrollment)) throw Error('withdrawal store scope')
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

  /** Atomically reserve a receipt only after retirement and all tokens are gone. */
  reserveReceipt(request: WithdrawalRequest): Promise<Uint8Array | null> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('ledgers', 'readwrite', { durability: 'strict' })
      const store = tx.objectStore('ledgers')
      const ledgerRead = store.get(this.key), all = store.getAll()
      let result: Uint8Array | null = null
      all.onsuccess = () => {
        const e = ledgerRead.result as Envelope | undefined
        try {
          if (!e || e.route !== this.route || e.enrollment !== this.enrollment) return
          const ledger = e.ledger
          const snap = decodeWithdrawalSnapshot(new TextEncoder().encode(ledger.wire), this.route, this.enrollment)
          const found = snap.withdrawals.find(w => w.request_id === request.request_id)
          const known = Object.prototype.hasOwnProperty.call(ledger.known, request.generation) ? ledger.known[request.generation] : undefined
          if (!found || found.channel !== request.channel || found.key !== request.key || found.generation !== request.generation ||
            !ledger.observed.includes(request.generation) || !ledger.retired.includes(request.generation) ||
            !known || known.key !== request.key || known.channel !== request.channel ||
            all.result.some(v => v?.route === this.route && v?.enrollment === this.enrollment && v?.generation === request.generation && typeof v?.token === 'string')) return
          const body = { version: 'earshot-withdrawal.v1', route_id: this.route, enrollment_id: this.enrollment, ...request, result: 'withdrawn' }
          result = new TextEncoder().encode(JSON.stringify(body))
          store.put({ route: this.route, enrollment: this.enrollment, receipt: body }, JSON.stringify(['receipt', this.route, this.enrollment, request.request_id]))
        } catch { tx.abort() }
      }
      tx.oncomplete = () => resolve(result)
      tx.onabort = () => reject(tx.error || Error('withdrawal receipt reservation refused'))
      tx.onerror = () => {}
    })
  }

  load(): Promise<WithdrawalLedger | null> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('ledgers', 'readonly')
      const get = tx.objectStore('ledgers').get(this.key)
      let value: WithdrawalLedger | null = null
      get.onsuccess = () => {
        const envelope = get.result as Envelope | undefined
        if (envelope && (envelope.route !== this.route || envelope.enrollment !== this.enrollment || !envelope.ledger)) {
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
        // Protect against another tab's stale snapshot overwriting a newer one.
        if (old && (old.route !== this.route || old.enrollment !== this.enrollment || !old.ledger ||
          old.ledger.revision > ledger.revision ||
          (old.ledger.revision === ledger.revision && old.ledger.wire !== ledger.wire))) {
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
