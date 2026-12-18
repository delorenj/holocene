// Built only for the headless browser tests, never imported by production. It is the TRUSTED composition: it hands the
// real Pad (src/main.tsx) an explicit route, enrollment, endpoint and credential epoch, exactly as an installer would.
import { withdrawalAdmission } from '../src/withdrawal'
import { CredentialEpoch } from '../src/withdrawal-credential'
const w = window as any
const cfg = w.__webConfig as { route: string; enrollment: string; endpoint: string; origin: string; database?: string; configure?: boolean }
const main = await import('../src/main')
const credential = new CredentialEpoch(cfg.enrollment, async () => w.__bearer)
w.fixtureCredential = credential
w.fixtureEvents = []
withdrawalAdmission.subscribe(value => w.fixtureEvents.push(value))
w.fixtureRefresh = () => withdrawalAdmission.refresh()
w.fixtureAllows = (key: string) => withdrawalAdmission.allows(key)
w.fixtureGrant = (key: string) => { const g = withdrawalAdmission.grant(key); return g ? JSON.parse(JSON.stringify(g)) : null }
// Raw, read-only look at what the page durably holds: the ledger, every reserved receipt and every output token.
w.fixturePeek = () => new Promise((resolve, reject) => {
  const open = indexedDB.open(cfg.database || 'holocene-withdrawal-v1', 1)
  open.onerror = () => reject(open.error)
  open.onsuccess = () => {
    const db = open.result
    const all = db.transaction('ledgers', 'readonly').objectStore('ledgers').getAll()
    all.onsuccess = () => {
      const rows = all.result as any[]
      db.close()
      resolve({
        ledger: rows.find(r => r?.ledger)?.ledger ?? null,
        receipts: rows.filter(r => r?.receipt).map(r => ({ receipt: r.receipt, state: r.state === 'acked' ? 'acked' : 'pending' })),
        tokens: rows.filter(r => typeof r?.token === 'string').map(r => ({ generation: r.generation, token: r.token })),
      })
    }
    all.onerror = () => { db.close(); reject(all.error) }
  }
})
w.fixtureConfigure = async () => {
  try {
    w.fixtureHandle = await main.configureBrowserWithdrawal({ route: cfg.route, enrollment: cfg.enrollment, endpoint: cfg.endpoint, origin: cfg.origin, credential, indexedDB, database: cfg.database })
    w.fixtureConfigureError = null
  } catch (error) { w.fixtureConfigureError = String((error as Error)?.message || error) }
}
w.fixtureDrain = () => w.fixtureHandle.drain()
if (cfg.configure !== false) await w.fixtureConfigure()
w.fixtureReady = true
