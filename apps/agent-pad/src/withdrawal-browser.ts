import type { WithdrawalGrant } from './withdrawal.ts'
import type { IndexedDbWithdrawalStore } from './withdrawal-io.ts'

type Output = {
  grant: WithdrawalGrant; element: HTMLAudioElement; cancelled: boolean
  acquire?: Promise<string>; token?: string; url?: string; play?: Promise<void>; stop?: Promise<void>
  /** Teardown was attempted and not confirmed. The token stays, and the next stop() tries again. */
  unconfirmed?: boolean
}

/**
 * The element is idle only when it is paused, has no source attribute, holds no media (HAVE_NOTHING) and has no
 * resource selected or loading (NETWORK_EMPTY, or NETWORK_NO_SOURCE in the instant after load()). Every clause is read
 * back after the pause/detach/load calls; a throw or any mismatch is "not confirmed". `currentSrc` is deliberately not
 * read: Chromium keeps the last URL there after load() (probed 2026-12-18), so it cannot prove a detach.
 */
function confirmDetached(element: HTMLAudioElement): boolean {
  return element.paused === true && element.getAttribute('src') === null && element.readyState === 0 && (element.networkState === 0 || element.networkState === 3)
}

/** A token outlives every asynchronous play continuation, and failed teardown retains it. */
export class BrowserWithdrawalOutput {
  private output: Output | null = null
  private readonly store: IndexedDbWithdrawalStore
  private readonly valid: (grant: WithdrawalGrant) => boolean
  private readonly released: (generation: string) => void
  /**
   * `released` runs after a token was durably released following a confirmed stop (the only moment an output can
   * stop blocking a receipt). It is a hint to drain; it never carries proof.
   */
  constructor(store: IndexedDbWithdrawalStore, valid: (grant: WithdrawalGrant) => boolean, released: (generation: string) => void = () => {}) {
    this.store = store; this.valid = valid; this.released = released
  }

  async start(element: HTMLAudioElement, blob: Blob, grant: WithdrawalGrant, stillOwned: () => boolean): Promise<void> {
    // A previous output that is already being stopped (or whose stop failed) is finished first, never raced.
    const prior = this.output
    if (prior) {
      if (!prior.cancelled && !prior.unconfirmed) throw Error('browser output unavailable')
      try { await this.stopOutput(prior) } catch { throw Error('browser output teardown not confirmed') }
      if (this.output) throw Error('browser output unavailable')
    }
    if (!this.valid(grant) || !stillOwned()) throw Error('browser output unavailable')
    const output: Output = { grant, element, cancelled: false }
    this.output = output
    try {
      output.acquire = this.store.acquire(grant)
      output.token = await output.acquire
      if (output.cancelled || !this.valid(grant) || !stillOwned()) throw Error('browser output superseded')
      output.url = URL.createObjectURL(blob)
      element.src = output.url
      if (output.cancelled || !this.valid(grant) || !stillOwned()) throw Error('browser output superseded')
      output.play = Promise.resolve(element.play())
      await output.play
      if (output.cancelled || !this.valid(grant) || !stillOwned()) throw Error('browser output superseded')
    } catch (error) {
      await this.stopOutput(output)
      throw error
    }
  }

  stop(generations: string[] | null = null): Promise<void> {
    const output = this.output
    if (!output || generations && !generations.includes(output.grant.generation)) return Promise.resolve()
    return this.stopOutput(output)
  }

  /** True while any output holds a token, including one whose teardown failed. */
  busy(): boolean { return this.output !== null }

  private stopOutput(output: Output): Promise<void> {
    output.cancelled = true
    if (output.stop) return output.stop
    // Stop synchronously before yielding. The LAST read-back decides: a transient failure that a later pass
    // confirms is confirmed, and a pass that cannot confirm retains the token for another try.
    let confirmed = false
    const detach = () => {
      try {
        output.element.pause()
        if (!output.element.paused) throw Error('audio did not pause')
        output.element.removeAttribute('src')
        output.element.load()
        if (output.url) { URL.revokeObjectURL(output.url); output.url = undefined }
        confirmed = confirmDetached(output.element)
      } catch { confirmed = false }
    }
    detach()
    const run = (async () => {
      if (output.acquire && !output.token) {
        // No token yet: nothing can have been played by this output. If admission is refused there is nothing to release.
        try { output.token = await output.acquire } catch { if (this.output === output) this.output = null; return }
      }
      if (output.play) await output.play.catch(() => {})
      detach()
      if (!output.token) return
      if (!confirmed) { output.unconfirmed = true; throw Error('browser output teardown not confirmed') }
      await this.store.release(output.token, output.grant.generation)
      output.unconfirmed = false
      if (this.output === output) this.output = null
      try { this.released(output.grant.generation) } catch { /* a drain hint must never fail teardown */ }
    })()
    output.stop = run
    // A failure is not final: clear the cached attempt so the next stop() verifies and releases again.
    run.catch(() => { if (output.stop === run) output.stop = undefined })
    return run
  }
}
