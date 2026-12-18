/**
 * Credential epoch for one withdrawal enrollment. A request holds a lease for its whole life: header
 * construction, the response head, and every body byte. Revoking or rotating the epoch aborts every
 * outstanding lease and marks it not current, so no snapshot, grant or receipt echo that was still in
 * flight can be accepted afterwards. The bearer lives only inside a lease; nothing here persists it.
 *
 * A rotation is a new enrollment epoch on the producer (`replace_enrollment`), so it is a new
 * `CredentialEpoch` handed to a fresh trusted configuration. The old epoch is only ever revoked, and the page
 * that held it stays denied until it is reloaded with the new configuration (a page is configured once).
 */
export interface CredentialLease {
  readonly bearer: string
  readonly signal: AbortSignal
  /** False once the epoch was revoked or its in-flight work was cancelled. Check before accepting any result. */
  current(): boolean
  /** The request is finished (accepted or refused); stop tracking it. */
  release(): void
  /** Abort this one request (a deadline). It stops being current; the credential epoch itself is untouched. */
  abort(): void
}
export interface CredentialSource {
  lease(): Promise<CredentialLease>
}

const bearerOk = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 4096 && !/[\x00-\x20\x7f]/.test(v)

export class CredentialEpoch implements CredentialSource {
  private generation = 0
  private revoked = false
  private readonly inflight = new Set<AbortController>()
  private readonly listeners = new Set<() => void>()
  readonly id: string
  private readonly provider: () => Promise<string>
  constructor(id: string, provider: () => Promise<string>) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || typeof provider !== 'function') throw Error('credential epoch')
    this.id = id; this.provider = provider
  }

  isRevoked(): boolean { return this.revoked }
  onRevoke(fn: () => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn) }

  async lease(): Promise<CredentialLease> {
    if (this.revoked) throw Error('withdrawal credential revoked')
    const generation = this.generation
    const bearer = await this.provider()
    // A revoke or cancel that landed while the provider was resolving must not be raced by its answer.
    if (this.revoked || generation !== this.generation) throw Error('withdrawal credential revoked')
    if (!bearerOk(bearer)) throw Error('withdrawal credential unavailable')
    const ctl = new AbortController()
    this.inflight.add(ctl)
    return Object.freeze({
      bearer,
      signal: ctl.signal,
      current: () => !this.revoked && generation === this.generation && !ctl.signal.aborted,
      release: () => { this.inflight.delete(ctl) },
      abort: () => { ctl.abort(); this.inflight.delete(ctl) },
    })
  }

  /** Abort every request in flight and invalidate its lease, but keep the credential usable for a new request. */
  cancelInFlight(): void {
    this.generation++
    for (const ctl of [...this.inflight]) ctl.abort()
    this.inflight.clear()
  }

  /** Permanent: the epoch is revoked or rotated away. Idempotent; listeners run once. */
  revoke(): void {
    if (this.revoked) return
    this.revoked = true
    this.cancelInFlight()
    for (const fn of [...this.listeners]) { try { fn() } catch { /* every listener must still run */ } }
  }
}
