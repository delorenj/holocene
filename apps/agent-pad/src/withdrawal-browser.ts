import type { WithdrawalGrant } from './withdrawal'
import type { IndexedDbWithdrawalStore } from './withdrawal-io'

type Output = { grant: WithdrawalGrant; element: HTMLAudioElement; cancelled: boolean; acquire?: Promise<string>; token?: string; url?: string; play?: Promise<void>; stop?: Promise<void> }

/** A token outlives every asynchronous play continuation, and failed teardown retains it. */
export class BrowserWithdrawalOutput {
  private output: Output | null = null
  private readonly store: IndexedDbWithdrawalStore
  private readonly valid: (grant: WithdrawalGrant) => boolean
  constructor(store: IndexedDbWithdrawalStore, valid: (grant: WithdrawalGrant) => boolean) { this.store = store; this.valid = valid }

  async start(element: HTMLAudioElement, blob: Blob, grant: WithdrawalGrant, stillOwned: () => boolean): Promise<void> {
    if (this.output || !this.valid(grant) || !stillOwned()) throw Error('browser output unavailable')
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

  private stopOutput(output: Output): Promise<void> {
    output.cancelled = true
    if (output.stop) return output.stop
    // Stop synchronously before yielding. A throw means release is unconfirmed.
    let failed = false
    const detach = () => {
      try {
        output.element.pause()
        if (!output.element.paused) throw Error('audio did not pause')
        output.element.removeAttribute('src')
        output.element.load()
        if (output.element.getAttribute('src') !== null || !output.element.paused) throw Error('audio did not detach')
        if (output.url) { URL.revokeObjectURL(output.url); output.url = undefined }
      } catch { failed = true }
    }
    detach()
    output.stop = (async () => {
      if (output.acquire) {
        try { output.token = await output.acquire } catch { if (this.output === output) this.output = null; return }
      }
      if (output.play) await output.play.catch(() => {})
      detach()
      if (!output.token) return
      if (failed) throw Error('browser output teardown not confirmed')
      await this.store.release(output.token, output.grant.generation)
      if (this.output === output) this.output = null
    })()
    return output.stop
  }
}
