import { memoOfReply, type Ledger } from './ledger.ts'
import { replyAgent } from './roster.ts'

export type DriveBridge = {
  driveReplyVersion?: () => number
  offerDriveReply?: (json: string, nonce: string) => void
  withdrawDriveReply?: (key: string, nonce: string) => void
  pendingDriveMemos?: (nonce: string) => string
  ackDriveMemo?: (memo: string, nonce: string) => void
}
export type DriveMemo = { memo_id: string; key: string; agent: string; agent_name: string; sent_at: number }
export function driveBridge(host: DriveBridge | undefined, nonce: unknown): { host: DriveBridge; nonce: string } | null {
  try { return host && typeof nonce === 'string' && nonce && host.driveReplyVersion?.() === 1 ? { host, nonce } : null } catch { return null }
}
export function offerDrive(host: DriveBridge | undefined, nonce: unknown, key: string, ledger: Ledger, device: string, name: (id: string) => string, repliedAt: number, admitted: boolean): void {
  const bridge = driveBridge(host, nonce), memo = memoOfReply(key), agent = replyAgent(key)
  if (!bridge || !bridge.host.offerDriveReply || !memo || !ledger.owned[memo] || !agent || !device || !admitted || !repliedAt) return
  try { bridge.host.offerDriveReply(JSON.stringify({ memo_id: memo, reply_key: key, agent, agent_name: name(agent), device, replied_at: repliedAt }), bridge.nonce) } catch { /* older host or destroyed page */ }
}
export function withdrawDrive(host: DriveBridge | undefined, nonce: unknown, key: string): void {
  const bridge = driveBridge(host, nonce)
  try { bridge?.host.withdrawDriveReply?.(key, bridge.nonce) } catch { /* host independently enforces withdrawal */ }
}
export async function drainDrive(host: DriveBridge | undefined, nonce: unknown, accept: (memo: DriveMemo) => Promise<boolean>): Promise<void> {
  const bridge = driveBridge(host, nonce)
  if (!bridge?.host.pendingDriveMemos || !bridge.host.ackDriveMemo) return
  try {
    const rows: unknown = JSON.parse(bridge.host.pendingDriveMemos(bridge.nonce))
    if (!Array.isArray(rows)) return
    for (const row of rows) {
      if (!row || typeof row.memo_id !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row.memo_id) || typeof row.key !== 'string' || typeof row.agent !== 'string' || typeof row.agent_name !== 'string' || !Number.isFinite(row.sent_at)) continue
      if (await accept(row)) bridge.host.ackDriveMemo(row.memo_id, bridge.nonce)
    }
  } catch { /* leave unacknowledged for the next resume */ }
}
