import type { WithdrawalLedger, WithdrawalStore, WithdrawalTransport } from './withdrawal'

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
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (!bytes.length || bytes.length > 1024 * 1024) throw Error('withdrawal response size')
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
