// This entry is only built by the browser fixture, never imported by production.
import { installWithdrawalAuthority, WithdrawalAuthority, withdrawalAdmission, type WithdrawalLedger } from '../src/withdrawal'
let saved: WithdrawalLedger | null = null
const authority = new WithdrawalAuthority('car', 'epoch1', {
  snapshot: async () => { const response = await fetch('/fixture-snapshot'); if (!response.ok) throw Error('authority unavailable'); return new Uint8Array(await response.arrayBuffer()) },
  receipt: async () => { throw Error('receipts are not implemented') },
}, { load: async () => saved, save: async value => { saved = structuredClone(value) } })
installWithdrawalAuthority(authority)
;(window as any).fixtureRefresh = () => withdrawalAdmission.refresh()
;(window as any).fixtureAllows = (key: string) => withdrawalAdmission.allows(key)
;(window as any).fixtureEvents = []
withdrawalAdmission.subscribe(value => (window as any).fixtureEvents.push(value))
await import('../src/main')
