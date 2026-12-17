import type { FetchLike } from './wingman'

export type FocusNative = { focusRequest?: (id: string, method: string, path: string, body: string, etag: string, nonce: string) => void }
type Host = { HoloceneNative?: FocusNative; __hnDigestNonce?: string; __hnFocusReply?: (id: string, answer: any) => void }

/** Never falls back to anonymous fetch on native (including an old host without this capability). */
export function focusTransport(host: Host, desktop: FetchLike): { fetcher: FetchLike; close: () => void } {
  let serial = 0
  const pending = new Map<string, (answer: any) => void>()
  host.__hnFocusReply = (id, answer) => { pending.get(id)?.(answer) }
  const close = () => {
    for (const resolve of pending.values()) resolve({ status: 0 })
    pending.clear()
    delete host.__hnFocusReply
  }
  const fetcher: FetchLike = async (url, init = {}) => {
    if (!host.HoloceneNative) return desktop(url, init)
    const native = host.HoloceneNative
    if (typeof native.focusRequest !== 'function') throw new Error('native transport unavailable')
    // onPageFinished supplies the same nonce used by HOLOC-73. Boot can run just before it.
    for (let i = 0; !host.__hnDigestNonce && i < 40; i++) await new Promise(r => setTimeout(r, 50))
    if (!host.__hnDigestNonce) throw new Error('page not ready')
    const answer: any = await new Promise((resolve) => {
      const id = `focus-${++serial}`
      const timer = setTimeout(() => { pending.delete(id); resolve({ status: 0 }) }, init.timeoutMs ?? 15000)
      pending.set(id, value => { clearTimeout(timer); pending.delete(id); resolve(value) })
      try { native.focusRequest!(id, init.method ?? 'GET', url, init.body ?? '', init.headers?.['If-Match'] ?? '', host.__hnDigestNonce!) }
      catch { pending.get(id)?.({ status: 0 }) }
    })
    return { status: answer.status ?? 0, headers: { get: name => name.toLowerCase() === 'etag' ? answer.etag ?? null : null }, json: async () => answer.body ?? null }
  }
  return { fetcher, close }
}
