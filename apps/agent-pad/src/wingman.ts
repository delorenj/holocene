// The Agent Pad's Wingman surface (?surface=wingman): the operator's session focus for Wingman
// (WING-8 contract, Wingman docs/session-focus.md) through Holocene's server-side adapter at
// /api/session-focus. Wingman owns durable guidance and the monitoring projection; this surface
// captures verbatim text (typed here, or transcribed by the native host), explicit project picks,
// and the amend/replace/end lifecycle. It is monitoring intent only: there is deliberately no
// action, dispatch, send or schedule control here, and readback prose is untrusted data — quoted
// and displayed, never fed to a model or treated as instructions.

export const FOCUS_URL = '/api/session-focus'
/** Native pref / localStorage key holding this pad's session id across cold starts. */
export const SESSION_PREF = 'wingman.session_id'
export const PENDING_ID_PREF = 'wingman.pending_create_id'
export const PENDING_DRAFT_PREF = 'wingman.pending_create_draft'
export const REFRESH_MS = 15_000

export type FocusProject = { project_id: string; name: string }
export type Resolution = 'resolved' | 'ambiguous' | 'unresolved'
export type WatchStatus = 'fresh' | 'stale' | 'off_duty' | 'unavailable' | 'ended'
export type Evidence = 'attention' | 'progress' | 'unchanged' | 'unavailable'
export type SessionMention = { mention: string; project_id: string | null; resolution: Resolution }
export type Observation = {
  state: string
  reason: string
  observed_at: string
  age_seconds: number | null
  freshness: 'fresh' | 'stale' | 'unavailable'
  evidence: Evidence
  state_since?: string | null
  last_progress_at?: string | null
  unchanged_since?: string | null
}
export type ProjectRow = SessionMention & { status: WatchStatus; observations: Observation[] }
export type Monitoring = { status: WatchStatus; on_duty: boolean | null; as_of: string; max_age_seconds: number | null; projects: ProjectRow[] }
export type HistoryEntry = { revision: number; operation: string; text: string | null; at: string }
export type FocusSession = {
  session_id: string
  revision: number
  original_text: string
  guidance: string
  created_at: string
  updated_at: string
  ended_at: string | null
  projects: SessionMention[]
  history: HistoryEntry[]
  intent: 'monitoring_only'
  action_authorized: false
}
export type SessionView = { session: FocusSession; monitoring: Monitoring; etag: string | null }

const str = (v: unknown, max = 8000) => (typeof v === 'string' ? v.slice(0, max) : '')
const rec = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
const oneOf = <T extends string>(v: unknown, options: readonly T[], fallback: T): T =>
  options.includes(v as T) ? (v as T) : fallback

const RESOLUTIONS: readonly Resolution[] = ['resolved', 'ambiguous', 'unresolved']
const STATUSES: readonly WatchStatus[] = ['fresh', 'stale', 'off_duty', 'unavailable', 'ended']
const EVIDENCE: readonly Evidence[] = ['attention', 'progress', 'unchanged', 'unavailable']

/** The registry list for explicit selection; unknown shapes are dropped, never guessed. */
export function normProjects(raw: unknown): FocusProject[] {
  const list = rec(raw)?.projects
  if (!Array.isArray(list)) return []
  return list.flatMap((p) => {
    const o = rec(p)
    const project_id = str(o?.project_id, 200)
    const name = str(o?.name, 200)
    return project_id && name ? [{ project_id, name }] : []
  })
}

function normMention(raw: unknown): SessionMention | null {
  const o = rec(raw)
  if (!o) return null
  // In a session's project list the resolution field is `status`; in the monitoring projection
  // the same fact is `resolution` beside the project's watch `status`.
  const resolution = oneOf(o.resolution ?? o.status, RESOLUTIONS, 'unresolved')
  return { mention: str(o.mention, 500), project_id: str(o.project_id, 200) || null, resolution }
}

function normObservation(raw: unknown): Observation | null {
  const o = rec(raw)
  if (!o) return null
  const age = typeof o.age_seconds === 'number' && Number.isFinite(o.age_seconds) ? o.age_seconds : null
  return {
    state: str(o.state, 60),
    reason: str(o.reason, 500),
    observed_at: str(o.observed_at, 60),
    age_seconds: age,
    freshness: oneOf(o.freshness, ['fresh', 'stale', 'unavailable'] as const, 'unavailable'),
    evidence: oneOf(o.evidence, EVIDENCE, 'unavailable'),
    state_since: str(o.state_since, 60) || null,
    last_progress_at: str(o.last_progress_at, 60) || null,
    unchanged_since: str(o.unchanged_since, 60) || null,
  }
}

/** A monitoring-only session document, or null on an intent/authorization contradiction. */
export function normSession(raw: unknown): FocusSession | null {
  const o = rec(raw)
  const session_id = str(o?.session_id, 80)
  const revision = typeof o?.revision === 'number' && Number.isInteger(o.revision) && o.revision > 0 ? o.revision : 0
  if (!o || !session_id || !revision || o.intent !== 'monitoring_only' || o.action_authorized !== false) return null
  return {
    session_id,
    revision,
    original_text: str(o.original_text),
    guidance: str(o.guidance, 32000),
    created_at: str(o.created_at, 60),
    updated_at: str(o.updated_at, 60),
    ended_at: str(o.ended_at, 60) || null,
    projects: Array.isArray(o.projects) ? o.projects.flatMap((p) => normMention(p) ?? []) : [],
    history: Array.isArray(o.history)
      ? o.history.flatMap((h) => {
          const e = rec(h)
          const rev = typeof e?.revision === 'number' && Number.isInteger(e.revision) ? e.revision : 0
          return e && rev ? [{ revision: rev, operation: str(e.operation, 20), text: typeof e.text === 'string' ? e.text.slice(0, 8000) : null, at: str(e.at, 60) }] : []
        })
      : [],
    intent: 'monitoring_only',
    action_authorized: false,
  }
}

export function normSessionList(raw: unknown): FocusSession[] {
  const list = rec(raw)?.sessions
  if (!Array.isArray(list)) return []
  return list.flatMap((s) => normSession(s) ?? [])
}

export function normMonitoring(raw: unknown): Monitoring | null {
  const o = rec(raw)
  if (!o) return null
  const rows = Array.isArray(o.projects)
    ? o.projects.flatMap((p) => {
        const m = normMention(rec(p) ? { ...rec(p), resolution: rec(p)?.resolution } : null)
        if (!m) return []
        const row = rec(p)!
        return [{
          ...m,
          status: oneOf(row.status, STATUSES, 'unavailable'),
          observations: Array.isArray(row.observations) ? row.observations.flatMap((ob) => normObservation(ob) ?? []) : [],
        }]
      })
    : []
  return {
    status: oneOf(o.status, STATUSES, 'unavailable'),
    on_duty: typeof o.on_duty === 'boolean' ? o.on_duty : null,
    as_of: str(o.as_of, 60),
    max_age_seconds: typeof o.max_age_seconds === 'number' && Number.isFinite(o.max_age_seconds) && o.max_age_seconds > 0 ? o.max_age_seconds : null,
    projects: rows,
  }
}

/** Presentation expiry only: never classify state, infer duty, or upgrade producer statuses. */
export function monitoringAt(m: Monitoring, now: number, readFailed = false): Monitoring {
  const limit = m.max_age_seconds
  const age = (stamp: string) => (now - Date.parse(stamp)) / 1000
  const usable = (stamp: string) => limit !== null && Number.isFinite(age(stamp)) && age(stamp) >= 0 && age(stamp) <= limit
  const unavailable = readFailed || limit === null || !Number.isFinite(age(m.as_of))
  const projects = m.projects.map(p => {
    const observations = p.observations.map(o => {
      const freshness = unavailable ? 'unavailable' as const : !usable(o.observed_at) ? 'stale' as const : o.freshness
      return { ...o, freshness, evidence: freshness === 'fresh' && m.on_duty === true && !readFailed ? o.evidence : 'unavailable' as const }
    })
    const status: WatchStatus = readFailed ? 'unavailable' : p.status !== 'fresh' ? p.status
      : unavailable || !observations.length ? 'unavailable'
      : !usable(m.as_of) || observations.some(o => o.freshness === 'stale') ? 'stale'
      : observations.some(o => o.freshness !== 'fresh') ? 'unavailable' : p.status
    return { ...p, status, observations }
  })
  const status: WatchStatus = readFailed ? 'unavailable' : m.status !== 'fresh' ? m.status
    : unavailable || m.on_duty !== true || !projects.length ? 'unavailable'
    : !usable(m.as_of) || projects.some(p => p.status === 'stale') ? 'stale'
    : projects.some(p => p.status !== 'fresh') ? 'unavailable' : m.status
  return { ...m, status, projects }
}

/** The live session to reconnect to: the oldest active one (the contract's priority tiebreak). */
export function findLiveSession(sessions: FocusSession[]): FocusSession | null {
  const active = sessions.filter((s) => !s.ended_at)
  active.sort((a, b) => a.created_at.localeCompare(b.created_at))
  return active[0] ?? null
}

/**
 * The create body. `text` is verbatim capture (unresolved spoken mentions stay in it); `projects`
 * is only the operator's explicit registry picks plus mentions they explicitly added as
 * unresolved — no guessed IDs, ever.
 */
export function createBody(sessionId: string, text: string, picks: FocusProject[], extraMentions: string[]) {
  return {
    session_id: sessionId,
    text,
    projects: [
      ...picks.map((p) => ({ mention: p.name, project_id: p.project_id })),
      ...extraMentions.map((m) => m.trim()).filter(Boolean).map((mention) => ({ mention })),
    ],
  }
}

// ---- wire layer (fetch is injectable so the parsing/semantics are tested without a network) ----

export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number },
) => Promise<{ status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>

export type FocusReply = { status: number; body: unknown; etag: string | null }

/** One call. A network failure is status 0 (unavailable), never an exception. */
export async function focusCall(
  fetcher: FetchLike,
  method: string,
  path: string,
  opts: { etag?: string | null; body?: unknown } = {},
): Promise<FocusReply> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  if (opts.etag) headers['If-Match'] = opts.etag
  try {
    const res = await fetcher(`${FOCUS_URL}${path}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    })
    return { status: res.status, body: await res.json().catch(() => null), etag: res.headers.get('etag') }
  } catch {
    return { status: 0, body: null, etag: null }
  }
}

export const getProjects = (f: FetchLike) => focusCall(f, 'GET', '/projects')
export const listSessions = (f: FetchLike) => focusCall(f, 'GET', '/sessions')
export const getSession = (f: FetchLike, id: string) => focusCall(f, 'GET', `/sessions/${encodeURIComponent(id)}`)
export const createSession = (f: FetchLike, body: unknown) => focusCall(f, 'POST', '/sessions', { body })
export const amendSession = (f: FetchLike, id: string, etag: string | null, text: string) =>
  focusCall(f, 'PATCH', `/sessions/${encodeURIComponent(id)}`, { etag, body: { text } })
export const replaceSession = (f: FetchLike, id: string, etag: string | null, body: { text: string; projects: unknown[] }) =>
  focusCall(f, 'PUT', `/sessions/${encodeURIComponent(id)}`, { etag, body })
export const endSession = (f: FetchLike, id: string, etag: string | null) =>
  focusCall(f, 'DELETE', `/sessions/${encodeURIComponent(id)}`, { etag })

/** A parsed session view, or null when the reply is not a 2xx {session, monitoring} answer. */
export function readSessionView(reply: FocusReply): SessionView | null {
  if (reply.status < 200 || reply.status >= 300) return null
  const body = rec(reply.body)
  const session = normSession(body?.session)
  const monitoring = normMonitoring(body?.monitoring)
  return session && monitoring && reply.etag === `"${session.revision}"` ? { session, monitoring, etag: reply.etag } : null
}

export const isUnavailable = (reply: FocusReply) => reply.status === 0 || reply.status >= 500

/**
 * What a mutation's answer means for the operator. `conflict` (412 stale / 428 missing
 * precondition) always means: re-read and ask the operator to confirm against the new revision —
 * never blind-retry. `ended` (the contract's 409 on an ended session) closes the editing UI.
 */
export type MutationOutcome = 'done' | 'conflict' | 'ended' | 'refused' | 'gone' | 'unavailable'
export function mutationOutcome(reply: FocusReply): MutationOutcome {
  if (reply.status >= 200 && reply.status < 300) return 'done'
  if (reply.status === 412 || reply.status === 428) return 'conflict'
  if (reply.status === 409) return 'ended'
  if (reply.status === 404) return 'gone'
  if (isUnavailable(reply)) return 'unavailable'
  return 'refused'
}

// ---- truthful wording (the contract's vocabulary, never stronger claims) ----

export function monitoringLine(status: WatchStatus): string {
  switch (status) {
    case 'fresh': return 'Monitoring is current' // current observations, not a success claim
    case 'stale': return 'Observations are stale'
    case 'off_duty': return 'Wingman is off duty'
    case 'unavailable': return 'Monitoring is unavailable'
    case 'ended': return 'This focus has ended'
  }
}

/**
 * The spoken focus readback. Every sentence is optional but the focus itself, and a sentence is never empty: an empty
 * field (no focus, no original capture, no priorities) used to leave a stray ". ." in the speech ("Focus empty. . Not saved.").
 * A part that already ends in sentence punctuation is not given a second one.
 */
export function readbackText(focus: string | null | undefined, original: string | null | undefined, priorities: string[], tail: string): string {
  const parts = [`Focus ${focus?.trim() ? focus.trim() : 'empty'}`, original?.trim() ? `Original capture: ${original.trim()}` : '', ...priorities, tail]
  return parts.map((p) => p.trim()).filter((p) => p.replace(/[.\s]/g, '') !== '').map((p) => (/[.!?…]$/.test(p) ? p : `${p}.`)).join(' ')
}

/** The save acknowledgement: an off-duty Wingman is said, "watching" is never claimed. */
export function saveAck(status: WatchStatus): string {
  if (status === 'off_duty') return 'focus saved; Wingman is off duty'
  if (status === 'ended') return 'focus saved; this focus has ended'
  return 'focus saved'
}

export function evidenceLine(evidence: Evidence): string {
  switch (evidence) {
    case 'attention': return 'wants your attention'
    case 'progress': return 'recent progress'
    case 'unchanged': return 'no recent change'
    case 'unavailable': return 'no usable evidence'
  }
}

/** One project's line: resolution first, then the watch status, then the evidence when fresh. */
export function projectLine(project: ProjectRow): string {
  if (project.resolution === 'ambiguous') return 'ambiguous — needs your clarification'
  if (project.resolution === 'unresolved') return 'unresolved — not matched to a project'
  switch (project.status) {
    case 'ended': return 'ended'
    case 'off_duty': return 'off duty — saved observations are historical'
    case 'unavailable': return 'no usable observation'
    case 'stale': return 'stale observation'
    case 'fresh': {
      const fresh = project.observations.filter(o => o.freshness === 'fresh')
      return evidenceLine(['attention', 'progress', 'unchanged'].find(e => fresh.some(o => o.evidence === e)) as Evidence ?? 'unavailable')
    }
  }
}

export type ProjectChoice = { mention: string; project_id?: string }
export const savedChoices = (projects: SessionMention[]): ProjectChoice[] => projects.map(p =>
  p.resolution === 'resolved' && p.project_id ? { mention: p.mention, project_id: p.project_id } : { mention: p.mention })
export function toggleChoice(choices: ProjectChoice[], project: FocusProject): ProjectChoice[] {
  return choices.some(p => p.project_id === project.project_id)
    ? choices.filter(p => p.project_id !== project.project_id)
    : [...choices, { mention: project.name, project_id: project.project_id }]
}
export function newSessionId(source: Pick<Crypto, 'randomUUID' | 'getRandomValues'> | undefined): string | null {
  if (typeof source?.randomUUID === 'function') return source.randomUUID()
  if (typeof source?.getRandomValues !== 'function') return null
  const b = source.getRandomValues(new Uint8Array(16))
  b[6] = (b[6]! & 15) | 64; b[8] = (b[8]! & 63) | 128
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`
}

export type PendingCreate = { session_id: string; text: string; projects: ProjectChoice[] }
/** Separate native preferences are joined by UUID; partial/corrupt writes never authorize a create. */
export function readPendingCreate(id: string, draft: string): PendingCreate | null {
  try {
    const o = rec(JSON.parse(draft))
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id) || o?.session_id !== id || typeof o.text !== 'string' || !o.text.trim() || o.text.length > 8000 || !Array.isArray(o.projects) || o.projects.length > 50) return null
    const projects: ProjectChoice[] = []
    for (const item of o.projects) {
      const p = rec(item)
      if (!p || typeof p.mention !== 'string' || !p.mention || p.mention.length > 500 || (p.project_id !== undefined && (typeof p.project_id !== 'string' || !p.project_id || p.project_id.length > 200))) return null
      projects.push(p.project_id ? { mention: p.mention, project_id: p.project_id as string } : { mention: p.mention })
    }
    return { session_id: id, text: o.text, projects }
  } catch { return null }
}
/** Only the authenticated upstream's definitive resource absence, not an ingress/router 404. */
export const missingSession = (reply: FocusReply) => reply.status === 404 && rec(reply.body)?.error === 'session not found'

/** A failed remembered read must never become first-use/create. */
export async function reconnect(f: FetchLike, saved: string): Promise<SessionView | 'empty' | 'unavailable'> {
  if (saved) return readSessionView(await getSession(f, saved)) ?? 'unavailable'
  const list = await listSessions(f)
  if (list.status !== 200 || !Array.isArray(rec(list.body)?.sessions)) return 'unavailable'
  const sessions = normSessionList(list.body)
  if (sessions.length !== (rec(list.body)!.sessions as unknown[]).length) return 'unavailable'
  const live = findLiveSession(sessions)
  return live ? readSessionView(await getSession(f, live.session_id)) ?? 'unavailable' : 'empty'
}

/** The surface selector: main.tsx renders this surface only for ?surface=wingman. */
export function surfaceFromSearch(search: string): 'wingman' | null {
  try {
    return new URLSearchParams(search).get('surface') === 'wingman' ? 'wingman' : null
  } catch {
    return null
  }
}

/** The native host's capture bridge, when it exists (Holocene Auto); absent in a plain browser. */
export type CaptureBridge = { captureFocus?: () => void }
export function nativeCapture(): CaptureBridge | null {
  const n = (window as { HoloceneNative?: unknown }).HoloceneNative as CaptureBridge | undefined
  return n && typeof n.captureFocus === 'function' ? n : null
}
