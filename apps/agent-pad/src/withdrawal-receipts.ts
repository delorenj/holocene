import { parseStrictJson, validLedger, type WithdrawalLedger, type WithdrawalRequest, type WithdrawalTransport } from './withdrawal.ts'
import { sameReceipt, type ReceiptBody, type ReceiptRecord } from './withdrawal-io.ts'

/**
 * Durable, retryable web receipt drain.
 *
 * A receipt says: "this enrollment observed that generation active, and nothing it owns still outputs it". This
 * controller sends one only when the committed ledger proves the first half and the store proves the second
 * (`reserveReceipt` checks observed-active, retirement and the absence of EVERY output token in one transaction).
 * The reservation is the durable pending identity, so offline, a bad echo, an error or a restart retains it and the
 * next refresh or output completion sends the identical bytes again. Only a strict semantic echo of the exact
 * reserved receipt is acknowledged.
 *
 * It speaks for the web page's own outputs only. A native host is a separate enrolled consumer with its own adapter;
 * while one is present this controller sends nothing, and the page never hands a web grant to it (main.tsx).
 */
export interface ReceiptStore {
  load(): Promise<WithdrawalLedger | null>
  reserveReceipt(request: WithdrawalRequest): Promise<Uint8Array | null>
  receipts(): Promise<ReceiptRecord[]>
  ackReceipt(receipt: ReceiptBody, echo: unknown): Promise<void>
}

export type DrainReport = {
  /** Acknowledged by an exact echo during this drain. */
  acked: string[]
  /** Reserved or reservable but not acknowledged: blocked by a token, never observed, offline, bad echo or error. */
  retained: string[]
  /** Set when the whole drain refused before sending anything (native host, revoked credential, bad ledger). */
  denied: string | null
}

export type ReceiptControllerOptions = {
  route: string
  enrollment: string
  store: ReceiptStore
  transport: Pick<WithdrawalTransport, 'receipt'>
  /** True while any native host bridge exists in this page: web output proves nothing about it. */
  nativePresent: () => boolean
  /** False once the credential epoch is revoked. */
  credentialCurrent: () => boolean
}

const own = <T>(record: Record<string, T>, key: string): T | undefined => Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined

export class WithdrawalReceiptController {
  private running: Promise<DrainReport> | null = null
  private again = false
  private merged: DrainReport | null = null
  private readonly opts: ReceiptControllerOptions
  constructor(opts: ReceiptControllerOptions) { this.opts = opts }

  /**
   * Run (or join) a drain. A call that arrives mid-drain is not lost: it reruns once after the current pass, so an
   * output that finished teardown during a send is still picked up.
   */
  drain(): Promise<DrainReport> {
    if (this.running) { this.again = true; return this.running }
    const run = (async () => {
      let report = await this.pass()
      while (this.again) { this.again = false; report = merge(report, await this.pass()) }
      return report
    })().finally(() => { this.running = null; this.again = false })
    this.running = run
    return run
  }

  private async pass(): Promise<DrainReport> {
    const report: DrainReport = { acked: [], retained: [], denied: null }
    const deny = (why: string): DrainReport => { report.denied = why; return report }
    try {
      if (!this.opts.credentialCurrent()) return deny('credential revoked')
      if (this.opts.nativePresent()) return deny('native host present')
      const ledger = await this.opts.store.load()
      const records = await this.opts.store.receipts()
      // A vanished ledger with receipt history is corruption or a reset: never resend, never reset.
      if (!ledger) return records.length ? deny('ledger missing') : report
      if (!validLedger(ledger)) return deny('ledger invalid')
      const acked = new Set(records.filter(r => r.state === 'acked').map(r => r.receipt.request_id))
      const requests = Object.values(ledger.requests).sort((a, b) => a.request_id < b.request_id ? -1 : 1)
      for (const request of requests) {
        if (acked.has(request.request_id)) continue
        // Nothing is even reserved for a generation this page never saw active, or one still active.
        if (!ledger.observed.includes(request.generation) || !ledger.retired.includes(request.generation)) { continue }
        const known = own(ledger.known, request.generation)
        if (!known || known.key !== request.key || known.channel !== request.channel) { report.retained.push(request.request_id); continue }
        let body: Uint8Array | null
        try { body = await this.opts.store.reserveReceipt(request) } catch { report.retained.push(request.request_id); continue }
        if (!body) { report.retained.push(request.request_id); continue }
        let sent: ReceiptBody
        try {
          sent = parseStrictJson(body) as ReceiptBody
          if (!sameReceipt(sent, { version: 'earshot-withdrawal.v1', route_id: this.opts.route, enrollment_id: this.opts.enrollment,
            request_id: request.request_id, channel: request.channel, key: request.key, generation: request.generation, result: 'withdrawn' })) throw Error('reserved receipt differs')
        } catch { report.retained.push(request.request_id); continue }
        // Re-check the two facts that can change under an await, immediately before the bytes leave.
        if (!this.opts.credentialCurrent()) return deny('credential revoked')
        if (this.opts.nativePresent()) return deny('native host present')
        let echo: unknown
        try { echo = parseStrictJson(await this.opts.transport.receipt(body)) } catch { report.retained.push(request.request_id); continue }
        if (!this.opts.credentialCurrent()) return deny('credential revoked')
        if (!sameReceipt(echo, sent)) { report.retained.push(request.request_id); continue }
        try { await this.opts.store.ackReceipt(sent, echo) } catch { report.retained.push(request.request_id); continue }
        report.acked.push(request.request_id)
      }
      return report
    } catch (error) {
      return deny(`drain failed: ${(error as Error)?.message || error}`)
    }
  }
}

function merge(a: DrainReport, b: DrainReport): DrainReport {
  const acked = [...new Set([...a.acked, ...b.acked])]
  return { acked, retained: [...new Set([...a.retained, ...b.retained])].filter(id => !acked.includes(id)), denied: b.denied ?? a.denied }
}
