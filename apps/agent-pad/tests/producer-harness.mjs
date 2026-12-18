// Real-producer harness for Agent Pad browser tests (HOLOC-119 over HOLOC-120).
//
// Spawns apps/agent-pad/tests/producer_fixture.py, which runs the ACTUAL
// services/inbox-watcher withdrawal producer (Authority + Coordinator + Adapter +
// RegistryAuthorizer + device registry + withdrawal_http) on loopback with a
// synthetic transport and synthetic credentials. A test drives publish/withdraw
// through the control API and reads the snapshot/receipt wire from `authorityUrl`
// instead of hand-writing withdrawal JSON.
//
//   const p = await startProducer({ services: '/abs/services/inbox-watcher' })
//   try { ...; } finally { await p.stop() }
//
// Control methods throw ProducerError (status, error, body) on any non-2xx so a
// test can assert the producer's own refusals (409 same-key gate, 503 unresolved).
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const FIXTURE = fileURLToPath(new URL('./producer_fixture.py', import.meta.url))
const READY_TIMEOUT_MS = 20_000

export class ProducerError extends Error {
  constructor(message, { status, body } = {}) {
    super(message)
    this.name = 'ProducerError'
    this.status = status
    this.body = body
    this.error = body && typeof body === 'object' ? body.error : undefined
  }
}

// Valid 16 kHz mono 16-bit PCM RIFF/WAVE of `seconds` of a low-amplitude tone.
export function wavBytes(seconds = 1, { rate = 16000, toneHz = 440, amplitude = 1200 } = {}) {
  const count = Math.round(seconds * rate)
  const pcm = Buffer.alloc(count * 2)
  for (let i = 0; i < count; i++) pcm.writeInt16LE(Math.trunc(amplitude * Math.sin((2 * Math.PI * toneHz * i) / rate)), i * 2)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVEfmt ', 8, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

// replies/2026/12/18/000000Z-alpha-<uuid>.ogg, the key shape the Pad lists.
export function replyKey({ agent = 'alpha', day = '2026/12/18', time = '000000Z', id = randomUUID(), ext = 'ogg' } = {}) {
  return `replies/${day}/${time}-${agent}-${id}.${ext}`
}

export async function startProducer({ services, python = 'python3', readyTimeoutMs = READY_TIMEOUT_MS } = {}) {
  if (!services || !services.startsWith('/')) throw new Error('startProducer: absolute `services` path required')
  const child = spawn(python, [FIXTURE, '--services', services], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } })
  let stdout = '', stderr = '', exited = null
  const exit = new Promise((done) => {
    child.once('exit', (code, signal) => { exited = { code, signal }; done(exited) })
    // A failed spawn (ENOENT) never emits 'exit'.
    child.once('error', (error) => { if (child.pid === undefined) { exited = { code: null, signal: null, error }; done(exited) } })
  })
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8192) })
  child.stdin.on('error', () => {}) // EPIPE when the fixture is already gone
  // Never leave an orphan: the fixture also exits when its stdin pipe closes with us.
  const reap = () => { if (exited === null) child.kill('SIGKILL') }
  process.once('exit', reap)

  let ready
  try {
    ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`producer not ready after ${readyTimeoutMs} ms`)), readyTimeoutMs)
      child.once('error', (error) => { clearTimeout(timer); reject(error) })
      child.once('exit', (code, signal) => { clearTimeout(timer); reject(new Error(`producer exited before ready (code=${code} signal=${signal})`)) })
      child.stdout.on('data', (chunk) => {
        stdout += chunk
        const newline = stdout.indexOf('\n')
        if (newline < 0) return
        clearTimeout(timer)
        try { resolve(JSON.parse(stdout.slice(0, newline))) } catch (error) { reject(new Error(`bad ready line: ${stdout.slice(0, newline)}`)) }
      })
    })
  } catch (error) {
    child.kill('SIGKILL')
    await exit
    process.removeListener('exit', reap)
    throw new Error(`${error.message}\n--- producer stderr ---\n${stderr}`)
  }

  const control = async (method, path, body) => {
    const response = await fetch(ready.control + path, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const raw = Buffer.from(await response.arrayBuffer())
    return { status: response.status, ok: response.ok, headers: response.headers, raw }
  }
  const json = async (method, path, body) => {
    const result = await control(method, path, body)
    let parsed
    try { parsed = JSON.parse(result.raw.toString('utf8')) } catch { parsed = undefined }
    if (!result.ok) throw new ProducerError(`${method} ${path} -> ${result.status} ${parsed?.error ?? result.raw.toString('utf8')}`, { status: result.status, body: parsed })
    return parsed
  }

  let stopped
  return {
    authorityUrl: ready.authority,
    controlUrl: ready.control,
    route: ready.route,
    enrollment: ready.enrollment,
    // opts: { channel?, key, wavSeconds? | bytes?(Buffer) | b64?, toneHz?, lastModified?, fault? }
    // channel defaults to the key's first path segment. -> { generation, sha256, size, published_at }
    publish(opts = {}) {
      const { key, channel = typeof key === 'string' ? key.split('/')[0] : undefined } = opts
      const body = { channel, key }
      const seconds = opts.wavSeconds ?? opts.wav_seconds
      if (seconds !== undefined) body.wav_seconds = seconds
      if (opts.bytes !== undefined) body.b64 = Buffer.from(opts.bytes).toString('base64')
      if (opts.b64 !== undefined) body.b64 = opts.b64
      const tone = opts.toneHz ?? opts.tone_hz
      if (tone !== undefined) body.tone_hz = tone
      const modified = opts.lastModified ?? opts.last_modified
      if (modified !== undefined) body.last_modified = modified
      if (opts.fault !== undefined) body.fault = opts.fault
      return json('POST', '/publish', body)
    },
    // opts: { channel?, key, generation } -> { request_id }
    withdraw({ key, generation, channel = typeof key === 'string' ? key.split('/')[0] : undefined }) {
      return json('POST', '/withdraw', { channel, key, generation })
    },
    state: () => json('GET', '/state'),
    async objectBytes(key) {
      const result = await control('GET', '/object?key=' + encodeURIComponent(key))
      if (!result.ok) throw new ProducerError(`GET /object ${key} -> ${result.status}`, { status: result.status })
      return result.raw
    },
    async listXml(prefix = '') {
      const result = await control('GET', '/list?prefix=' + encodeURIComponent(prefix))
      if (!result.ok) throw new ProducerError(`GET /list -> ${result.status}`, { status: result.status })
      return result.raw.toString('utf8')
    },
    revoke: (opts = {}) => json('POST', '/revoke', opts),
    replaceEnrollment: (opts = {}) => json('POST', '/replace-enrollment', opts),
    inventoryComplete: (opts = {}) => json('POST', '/inventory-complete', opts),
    credential: () => json('GET', '/credential'),
    // Escape hatch: raw control call without throwing. -> { status, ok, headers, raw }
    control,
    stderr: () => stderr,
    // Closes stdin (clean shutdown + temp-dir removal), SIGTERM after 3 s, SIGKILL after 6 s.
    // -> { code, signal } of the fixture process.
    async stop() {
      stopped ??= (async () => {
        if (exited === null) {
          child.stdin.end()
          const grace = setTimeout(() => { if (exited === null) child.kill('SIGTERM') }, 3000)
          const force = setTimeout(() => { if (exited === null) child.kill('SIGKILL') }, 6000)
          await exit
          clearTimeout(grace); clearTimeout(force)
        }
        process.removeListener('exit', reap)
        return exited
      })()
      return stopped
    },
  }
}
