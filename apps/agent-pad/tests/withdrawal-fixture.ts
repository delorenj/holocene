// This entry is only built by the browser fixture, never imported by production.
import { installWithdrawalAuthority, WithdrawalAuthority, withdrawalAdmission, type WithdrawalLedger } from '../src/withdrawal'
import { CredentialEpoch } from '../src/withdrawal-credential'
const w = window as any
w.fixtureRefresh = () => withdrawalAdmission.refresh()
w.fixtureAllows = (key: string) => withdrawalAdmission.allows(key)
w.fixtureEvents = []
withdrawalAdmission.subscribe(value => w.fixtureEvents.push(value))
if (w.HoloceneNative) {
  // A native host is a separate consumer: the synthetic authority below feeds only its bridge (the page never plays).
  let saved: WithdrawalLedger | null = null
  installWithdrawalAuthority(new WithdrawalAuthority('car', 'epoch1', {
    snapshot: async () => { const response = await fetch('/fixture-snapshot'); if (!response.ok) throw Error('authority unavailable'); return new Uint8Array(await response.arrayBuffer()) },
    receipt: async () => { throw Error('receipts are not implemented') },
  }, { load: async () => saved, save: async value => { saved = structuredClone(value) } }))
  await import('../src/main')
} else {
  // A browser page takes the real opt-in path: configureBrowserWithdrawal builds the store, transport, receipt controller
  // and output. Only the network is the fixture: the lease-bound request is pointed at the loopback snapshot.
  const main = await import('../src/main')
  await main.configureBrowserWithdrawal({
    route: 'car', enrollment: 'epoch1', endpoint: 'https://authority.fixture/v1/withdrawal', origin: 'https://authority.fixture',
    credential: new CredentialEpoch('epoch1', async () => 'synthetic-fixture-bearer'), indexedDB,
    fetcher: (async (_url: string, init: RequestInit) => fetch('/fixture-snapshot', { method: init.method, signal: init.signal, body: init.body as BodyInit | undefined })) as typeof fetch,
  })
}
