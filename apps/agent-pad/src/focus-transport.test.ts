import test from 'node:test'
import assert from 'node:assert/strict'
import { focusTransport } from './focus-transport.ts'

test('native holds auth: narrow request/envelope, no bearer in page and never desktop fallback', async () => {
  const calls: any[][] = []
  const host: any = { __hnDigestNonce: 'page-nonce', HoloceneNative: { focusRequest: (...args: any[]) => {
    calls.push(args)
    queueMicrotask(() => host.__hnFocusReply(args[0], { status: 200, etag: '"7"', body: { session: 'fixture' } }))
  } } }
  const transport = focusTransport(host, async () => { throw Error('desktop must not run') })
  const response = await transport.fetcher('/api/session-focus/sessions', { method: 'GET' })
  assert.equal(response.status, 200); assert.equal(response.headers.get('etag'), '"7"')
  assert.deepEqual(await response.json(), { session: 'fixture' })
  assert.deepEqual(calls[0].slice(1), ['GET', '/api/session-focus/sessions', '', '', 'page-nonce'])
  transport.close()
  const oldHost = focusTransport({ HoloceneNative: {} }, async () => { throw Error('anonymous fallback') })
  await assert.rejects(oldHost.fetcher('/api/session-focus/projects'), /unavailable/)
  oldHost.close()
})

test('unmount cancels pending callbacks; desktop uses only same-origin relative path', async () => {
  const host: any = { __hnDigestNonce: 'n', HoloceneNative: { focusRequest() {} } }
  const transport = focusTransport(host, async () => { throw Error('no') })
  const pending = transport.fetcher('/api/session-focus/projects')
  transport.close()
  assert.equal((await pending).status, 0)
  assert.equal(host.__hnFocusReply, undefined)
  const urls: string[] = []
  const desktop = focusTransport({}, async url => { urls.push(url); return { status: 401, headers: { get: () => null }, json: async () => ({ error: 'unauthorized' }) } })
  assert.equal((await desktop.fetcher('/api/session-focus/projects')).status, 401)
  assert.deepEqual(urls, ['/api/session-focus/projects'])
  desktop.close()
})
