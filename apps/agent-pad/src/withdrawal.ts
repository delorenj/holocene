// HOLOC-121: the authority is not deployed. This adapter deliberately exposes no
// admission until a trusted transport, durable suppression and quiescence are wired.
// It validates the producer's wire format for contract tests; validation is not a grant.
export type WithdrawalActive = { channel: string; key: string; generation: string; sha256: string; size: number; published_at: string }
export type WithdrawalRequest = { request_id: string; channel: string; key: string; generation: string }
export type WithdrawalSnapshot = { version: 'earshot-withdrawal.v1'; route_id: string; enrollment_id: string; revision: number; active: WithdrawalActive[]; withdrawals: WithdrawalRequest[] }
export interface WithdrawalTransport {
  snapshot(): Promise<Uint8Array>
  receipt(body: Uint8Array): Promise<Uint8Array>
}

const identity = /^[A-Za-z0-9_-]{1,128}$/
const channel = /^[a-z0-9][a-z0-9_-]{0,31}$/
const digest = /^[a-f0-9]{64}$/
const fields = (value: unknown, names: string[]): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === names.length && names.every(k => Object.prototype.hasOwnProperty.call(value, k))
const ident = (value: unknown): value is string => typeof value === 'string' && identity.test(value)
const objectKey = (ch: unknown, key: unknown): boolean => typeof ch === 'string' && channel.test(ch) &&
  typeof key === 'string' && key.length <= 512 && key.startsWith(ch + '/') &&
  /^[\x21-\x7e]+$/.test(key) && key.split('/').every(p => p !== '' && p !== '.' && p !== '..')

/** Strict JSON including duplicate-name rejection, before JSON.parse. */
function noDuplicateNames(text: string): void {
  let i = 0
  const ws = () => { while (/[\x20\t\r\n]/.test(text[i] || '\0')) i++ }
  const string = (): string => {
    const start = i++
    while (i < text.length) {
      if (text[i] === '\\') { i += 2; continue }
      if (text[i++] === '"') return JSON.parse(text.slice(start, i))
    }
    throw new Error('unterminated string')
  }
  const value = (): void => {
    ws()
    if (text[i] === '{') {
      i++; ws(); const seen = new Set<string>()
      if (text[i] === '}') { i++; return }
      for (;;) {
        ws(); if (text[i] !== '"') throw new Error('object name')
        const k = string(); if (seen.has(k)) throw new Error('duplicate name'); seen.add(k)
        ws(); if (text[i++] !== ':') throw new Error('colon')
        value(); ws(); const c = text[i++]; if (c === '}') return; if (c !== ',') throw new Error('object')
      }
    }
    if (text[i] === '[') {
      i++; ws(); if (text[i] === ']') { i++; return }
      for (;;) { value(); ws(); const c = text[i++]; if (c === ']') return; if (c !== ',') throw new Error('array') }
    }
    if (text[i] === '"') { string(); return }
    const m = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i))
    if (!m) throw new Error('value'); i += m[0].length
  }
  value(); ws(); if (i !== text.length) throw new Error('trailing data')
}

export function decodeWithdrawalSnapshot(raw: Uint8Array, route: string, enrollment: string): WithdrawalSnapshot {
  if (!ident(route) || !ident(enrollment) || !raw.length || raw.length > 1024 * 1024) throw new Error('scope or size')
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw)
  noDuplicateNames(text)
  const x: unknown = JSON.parse(text)
  if (!fields(x, ['version', 'route_id', 'enrollment_id', 'revision', 'active', 'withdrawals']) ||
      x.version !== 'earshot-withdrawal.v1' || x.route_id !== route || x.enrollment_id !== enrollment ||
      !Number.isSafeInteger(x.revision) || (x.revision as number) < 0 || !Array.isArray(x.active) ||
      !Array.isArray(x.withdrawals) || x.active.length > 10000 || x.withdrawals.length > 10000) throw new Error('snapshot')
  const generations = new Set<string>(), keys = new Set<string>(), requests = new Set<string>()
  for (const a of x.active) {
    if (!fields(a, ['channel', 'key', 'generation', 'sha256', 'size', 'published_at']) ||
        !objectKey(a.channel, a.key) || !ident(a.generation) || typeof a.sha256 !== 'string' || !digest.test(a.sha256) ||
        !Number.isSafeInteger(a.size) || (a.size as number) < 0 || (a.size as number) > 50 * 1024 * 1024 ||
        typeof a.published_at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(a.published_at) ||
        !Number.isFinite(Date.parse(a.published_at))) throw new Error('active')
    const key = `${a.channel}\0${a.key}`
    if (generations.has(a.generation) || keys.has(key)) throw new Error('duplicate active')
    generations.add(a.generation); keys.add(key)
  }
  for (const w of x.withdrawals) {
    if (!fields(w, ['request_id', 'channel', 'key', 'generation']) || !ident(w.request_id) ||
        !objectKey(w.channel, w.key) || !ident(w.generation) || generations.has(w.generation) || requests.has(w.request_id)) throw new Error('withdrawal')
    requests.add(w.request_id)
  }
  return x as WithdrawalSnapshot
}

/** No transport or proof is enrolled yet; never turn a wire parse into playback authority. */
export const withdrawalAdmission = Object.freeze({ allows(_key: string): boolean { return false } })
