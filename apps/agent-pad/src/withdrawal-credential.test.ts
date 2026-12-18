import test from 'node:test'
import assert from 'node:assert/strict'
import { CredentialEpoch } from './withdrawal-credential.ts'
import { AuthenticatedWithdrawalTransport, withdrawalBearerRequest } from './withdrawal-io.ts'

const origin = 'https://authority.invalid', endpoint = origin + '/v1/withdrawal'
const turn = () => new Promise(resolve => setImmediate(resolve))
const enc = (s: string) => new TextEncoder().encode(s)
/** A body the test releases chunk by chunk, so the credential can change between head and body. */
function slowBody() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start(c) { controller = c } })
  return { body, push: (s: string) => controller.enqueue(enc(s)), close: () => controller.close() }
}

test('the old bare credential callback is not an accepted request source', () => {
  assert.throws(() => withdrawalBearerRequest(endpoint, origin, (async () => 'secret') as any), /epoch required/)
})

test('the epoch lease reaches fetch as the abort signal and the bearer header, and is released after the exchange', async () => {
  const epoch = new CredentialEpoch('epoch1', async () => 'synthetic-secret')
  let seen: RequestInit | undefined
  const request = withdrawalBearerRequest(endpoint, origin, epoch, async (_url, init) => { seen = init; return new Response('{"a":1}') })
  const bytes = await new AuthenticatedWithdrawalTransport(request).snapshot()
  assert.equal(new TextDecoder().decode(bytes), '{"a":1}')
  assert.ok(seen?.signal instanceof AbortSignal)
  assert.equal((seen?.headers as Record<string, string>).Authorization, 'Bearer synthetic-secret')
  assert.equal(seen?.credentials, 'omit'); assert.equal(seen?.redirect, 'error')
  assert.equal(seen?.signal?.aborted, false)
  epoch.revoke()
  assert.equal(seen?.signal?.aborted, false, 'a released lease is no longer tracked')
})

test('revocation before the response head aborts the request and no response is accepted', async () => {
  const epoch = new CredentialEpoch('epoch1', async () => 'synthetic-secret')
  let release: () => void = () => {}
  let aborted = false
  const request = withdrawalBearerRequest(endpoint, origin, epoch, (_url, init) => new Promise<Response>(resolve => {
    init?.signal?.addEventListener('abort', () => { aborted = true })
    release = () => resolve(new Response('{"late":true}'))
  }))
  const pending = new AuthenticatedWithdrawalTransport(request).snapshot()
  await turn(); epoch.revoke(); release()
  await assert.rejects(pending, /revoked/)
  assert.equal(aborted, true)
})

test('revocation between the head and the last body byte rejects the exchange', async () => {
  const epoch = new CredentialEpoch('epoch1', async () => 'synthetic-secret')
  const slow = slowBody()
  const request = withdrawalBearerRequest(endpoint, origin, epoch, async () => new Response(slow.body, { status: 200 }))
  const pending = new AuthenticatedWithdrawalTransport(request).snapshot()
  await turn(); slow.push('{"partial"'); await turn()
  epoch.revoke(); slow.push(':1}'); slow.close()
  await assert.rejects(pending)
})

test('a fetcher that ignores the abort signal is still rejected by the lease check', async () => {
  const epoch = new CredentialEpoch('epoch1', async () => 'synthetic-secret')
  let release: () => void = () => {}
  const request = withdrawalBearerRequest(endpoint, origin, epoch, () => new Promise<Response>(resolve => { release = () => resolve(new Response('{"late":true}')) }))
  const pending = new AuthenticatedWithdrawalTransport(request).snapshot()
  await turn(); epoch.revoke(); release()
  await assert.rejects(pending, /revoked/)
})

test('a revoked epoch refuses to lease and a rotation is a new epoch', async () => {
  const epoch = new CredentialEpoch('epoch1', async () => 'synthetic-secret')
  let notified = 0
  epoch.onRevoke(() => { notified++ }); epoch.revoke(); epoch.revoke()
  assert.equal(notified, 1); assert.equal(epoch.isRevoked(), true)
  await assert.rejects(epoch.lease(), /revoked/)
  const next = new CredentialEpoch('epoch2', async () => 'synthetic-secret-2')
  assert.equal((await next.lease()).bearer, 'synthetic-secret-2')
})

test('a revoke while the provider is still resolving never yields a lease', async () => {
  let resolve: (v: string) => void = () => {}
  const epoch = new CredentialEpoch('epoch1', () => new Promise<string>(r => { resolve = r }))
  const lease = epoch.lease()
  epoch.revoke(); resolve('synthetic-secret')
  await assert.rejects(lease, /revoked/)
})

test('cancelling in-flight work leaves the credential usable for a new request', async () => {
  const epoch = new CredentialEpoch('epoch1', async () => 'synthetic-secret')
  const old = await epoch.lease()
  epoch.cancelInFlight()
  assert.equal(old.current(), false); assert.equal(old.signal.aborted, true)
  const fresh = await epoch.lease()
  assert.equal(fresh.current(), true)
})

test('an unusable bearer is refused, and the transport refuses a request that carries no lease', async () => {
  for (const bad of ['', 'has space', 'tab\t']) {
    await assert.rejects(new CredentialEpoch('epoch1', async () => bad).lease(), /unavailable/)
  }
  await assert.rejects(new AuthenticatedWithdrawalTransport((async () => ({ response: new Response('{}') })) as any).snapshot(), /lease required/)
})

test('a hung exchange is aborted through its own lease at the deadline, without touching other requests', async () => {
  const epoch = new CredentialEpoch('epoch1', async () => 'synthetic-secret')
  const other = await epoch.lease()
  let signal: AbortSignal | undefined
  const short = { snapshot: 20, receipt: 20 }
  const request = withdrawalBearerRequest(endpoint, origin, epoch, (_url, init) => { signal = init?.signal || undefined; return new Promise<Response>(() => {}) }, short)
  await assert.rejects(new AuthenticatedWithdrawalTransport(request, short).receipt(enc('{}')), /deadline/)
  for (let i = 0; i < 100 && !signal?.aborted; i++) await new Promise(r => setTimeout(r, 10)) // the lease's own timer, not a fixed number of turns
  assert.equal(signal?.aborted, true); assert.equal(other.current(), true)
})

test('a body stalled behind a fetcher that ignores the signal still ends at the body deadline', async () => {
  const epoch = new CredentialEpoch('epoch1', async () => 'synthetic-secret')
  const short = { snapshot: 40, receipt: 40 }
  let aborted = false
  const request = withdrawalBearerRequest(endpoint, origin, epoch, async (_url, init) => {
    init?.signal?.addEventListener('abort', () => { aborted = true })
    return new Response(new ReadableStream({ start() { /* head answered, body never arrives, signal ignored */ } }), { status: 200 })
  }, short)
  await assert.rejects(new AuthenticatedWithdrawalTransport(request, short).snapshot(), /deadline/)
  assert.equal(aborted, true, 'the lease was aborted')
  assert.equal((await epoch.lease()).current(), true, 'and the epoch itself is untouched')
})
