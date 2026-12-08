import test from 'node:test'
import assert from 'node:assert/strict'
import {
  type FetchLike,
  type FocusReply,
  amendSession,
  createBody,
  createSession,
  endSession,
  readbackText,
  evidenceLine,
  findLiveSession,
  focusCall,
  getSession,
  isUnavailable,
  monitoringLine,
  mutationOutcome,
  normMonitoring,
  normProjects,
  normSession,
  normSessionList,
  projectLine,
  readSessionView,
  saveAck,
  surfaceFromSearch,
  type ProjectChoice,
  savedChoices, toggleChoice, reconnect, newSessionId, monitoringAt, readPendingCreate, missingSession,
  SESSION_PREF,
  FOCUS_URL,
} from './wingman.ts'

const ID = '11111111-1111-5111-8111-111111111111'

const SESSION = {
  session_id: ID,
  revision: 3,
  original_text: 'watch holocene and the thing I cannot name',
  guidance: 'watch holocene and the thing I cannot name. also bloodbank',
  created_at: '2026-11-29T10:00:00Z',
  updated_at: '2026-11-29T10:05:00Z',
  ended_at: null,
  intent: 'monitoring_only',
  action_authorized: false,
  projects: [
    { mention: 'Holocene', project_id: 'holocene', status: 'resolved', candidates: ['holocene'] },
    { mention: 'the thing I cannot name', project_id: null, status: 'unresolved', candidates: [] },
  ],
  history: [
    { revision: 1, operation: 'create', text: 'watch holocene and the thing I cannot name', at: '2026-11-29T10:00:00Z' },
    { revision: 3, operation: 'amend', text: 'also bloodbank', at: '2026-11-29T10:05:00Z' },
  ],
}

const MONITORING = {
  status: 'off_duty',
  on_duty: false,
  as_of: '2026-11-29T10:06:00Z',
  projects: [
    { mention: 'Holocene', project_id: 'holocene', resolution: 'resolved', status: 'off_duty', observations: [] },
    { mention: 'the thing I cannot name', project_id: null, resolution: 'unresolved', status: 'off_duty', observations: [] },
  ],
}

test('a projects list is parsed defensively for explicit selection', () => {
  assert.deepEqual(normProjects({ projects: [{ project_id: 'holocene', name: 'Holocene' }] }), [{ project_id: 'holocene', name: 'Holocene' }])
  assert.deepEqual(normProjects({ projects: [{ project_id: 'x' }, { name: '' }, null, 'junk'] }), [])
  assert.deepEqual(normProjects(null), [])
  assert.deepEqual(normProjects({}), [])
})

test('a session document is parsed defensively and intent is always monitoring-only', () => {
  const s = normSession(SESSION)
  assert.ok(s)
  assert.equal(s.revision, 3)
  assert.equal(s.intent, 'monitoring_only')
  assert.equal(s.action_authorized, false)
  assert.equal(s.projects[0].resolution, 'resolved')
  assert.equal(s.projects[1].resolution, 'unresolved')
  assert.equal(s.history.length, 2)
  assert.equal(normSession({ session_id: ID }), null, 'no revision, no session')
  assert.equal(normSession('junk'), null)
  assert.equal(normSession({ session_id: ID, revision: 0 }), null)
})

test('the monitoring projection keeps resolution and watch status as separate facts', () => {
  const m = normMonitoring(MONITORING)
  assert.ok(m)
  assert.equal(m.status, 'off_duty')
  assert.equal(m.projects[0].resolution, 'resolved')
  assert.equal(m.projects[1].status, 'off_duty')
  const weird = normMonitoring({ status: 'green', projects: [{ mention: 'x', status: 'glowing', observations: [{ evidence: 'loud' }] }] })
  assert.equal(weird?.status, 'unavailable', 'an unknown aggregate status is unavailable, never guessed')
  assert.equal(weird?.projects[0].status, 'unavailable')
  assert.equal(weird?.projects[0].observations[0].evidence, 'unavailable')
  assert.equal(normMonitoring(null), null)
})

test('the live session is the oldest active one; ended sessions never reconnect', () => {
  const ended = { ...SESSION, session_id: 'a', created_at: '2026-11-29T09:00:00Z', ended_at: '2026-11-29T09:30:00Z' }
  const older = { ...SESSION, session_id: 'b', created_at: '2026-11-29T10:00:00Z' }
  const newer = { ...SESSION, session_id: 'c', created_at: '2026-11-29T11:00:00Z' }
  const list = normSessionList({ sessions: [newer, ended, older] })
  assert.equal(findLiveSession(list)?.session_id, 'b')
  assert.equal(findLiveSession(normSessionList({ sessions: [ended] })), null)
  assert.equal(normSessionList({ sessions: 'nope' }).length, 0)
})

test('create bodies carry verbatim text, explicit picks with ids, and unresolved mentions without ids', () => {
  const body = createBody(ID, 'watch holocene and  the thing', [{ project_id: 'holocene', name: 'Holocene' }], [' the thing ', ''])
  assert.deepEqual(body, {
    session_id: ID,
    text: 'watch holocene and  the thing', // verbatim, whitespace and all
    projects: [{ mention: 'Holocene', project_id: 'holocene' }, { mention: 'the thing' }],
  })
  assert.deepEqual(createBody(ID, 'x', [], []).projects, [])
})

// ---- wire layer, with a stubbed fetcher ----

type Recorded = { url: string; method: string; headers: Record<string, string>; body: string | null }
function stubFetch(answer: { status: number; body?: unknown; etag?: string } | 'down'): { fetcher: FetchLike; calls: Recorded[] } {
  const calls: Recorded[] = []
  const fetcher: FetchLike = async (url, init = {}) => {
    calls.push({
      url,
      method: init.method ?? 'GET',
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body ?? null,
    })
    if (answer === 'down') throw new Error('network down')
    return {
      status: answer.status,
      headers: { get: (n: string) => (n.toLowerCase() === 'etag' ? answer.etag ?? null : null) },
      json: async () => answer.body,
    }
  }
  return { fetcher, calls }
}

test('reads carry no body and no credentials; the browser bundle never sees the sidecar pair', async () => {
  const { fetcher, calls } = stubFetch({ status: 200, body: { session: SESSION, monitoring: MONITORING }, etag: '"3"' })
  const reply = await getSession(fetcher, ID)
  assert.equal(calls[0].url, `${FOCUS_URL}/sessions/${ID}`)
  assert.equal(calls[0].method, 'GET')
  assert.equal(calls[0].body, null)
  assert.deepEqual(Object.keys(calls[0].headers), ['Accept'])
  const view = readSessionView(reply)
  assert.equal(view?.session.session_id, ID)
  assert.equal(view?.etag, '"3"', 'the ETag from the last read becomes the next If-Match')
})

test('mutations send the last-read ETag as If-Match; end carries no body', async () => {
  const { fetcher, calls } = stubFetch({ status: 200, body: { session: SESSION, monitoring: MONITORING }, etag: '"4"' })
  await amendSession(fetcher, ID, '"3"', 'also bloodbank')
  assert.equal(calls[0].method, 'PATCH')
  assert.equal(calls[0].headers['If-Match'], '"3"')
  assert.deepEqual(JSON.parse(calls[0].body!), { text: 'also bloodbank' })
  await endSession(fetcher, ID, '"4"')
  assert.equal(calls[1].method, 'DELETE')
  assert.equal(calls[1].headers['If-Match'], '"4"')
  assert.equal(calls[1].body, null)
})

test('create posts the caller-generated UUID for reconnect/retry identity', async () => {
  const { fetcher, calls } = stubFetch({ status: 201, body: { session: SESSION, monitoring: MONITORING }, etag: '"1"' })
  await createSession(fetcher, createBody(ID, 'text', [], []))
  assert.equal(calls[0].method, 'POST')
  assert.equal(JSON.parse(calls[0].body!).session_id, ID)
})

test('412 and 428 mean re-read and re-confirm, never a blind retry; a dead upstream is unavailable', async () => {
  assert.equal(mutationOutcome({ status: 412, body: null, etag: null }), 'conflict')
  assert.equal(mutationOutcome({ status: 428, body: null, etag: null }), 'conflict')
  assert.equal(mutationOutcome({ status: 409, body: null, etag: null }), 'ended')
  assert.equal(mutationOutcome({ status: 404, body: null, etag: null }), 'gone')
  assert.equal(mutationOutcome({ status: 422, body: null, etag: null }), 'refused')
  assert.equal(mutationOutcome({ status: 503, body: null, etag: null }), 'unavailable')
  assert.equal(mutationOutcome({ status: 0, body: null, etag: null }), 'unavailable')
  assert.equal(mutationOutcome({ status: 200, body: null, etag: null }), 'done')
  const { fetcher } = stubFetch('down')
  const reply: FocusReply = await focusCall(fetcher, 'GET', '/sessions/x')
  assert.equal(reply.status, 0)
  assert.ok(isUnavailable(reply))
  assert.equal(readSessionView(reply), null)
})

// ---- truthful wording ----

test('wording follows the contract statuses and never claims watching or success', () => {
  assert.equal(saveAck('off_duty'), 'focus saved; Wingman is off duty')
  assert.equal(saveAck('fresh'), 'focus saved')
  for (const status of ['fresh', 'stale', 'off_duty', 'unavailable', 'ended'] as const) {
    assert.doesNotMatch(saveAck(status), /watching|succeed/i)
    assert.doesNotMatch(monitoringLine(status), /succeed|progress of the task/i)
  }
  assert.equal(monitoringLine('fresh'), 'Monitoring is current')
  assert.equal(monitoringLine('ended'), 'This focus has ended')
  assert.equal(evidenceLine('attention'), 'wants your attention')
  assert.equal(evidenceLine('unchanged'), 'no recent change')
})

test('project lines resolve first, then watch status, then evidence', () => {
  const base = { mention: 'X', project_id: 'x', observations: [] }
  assert.equal(projectLine({ ...base, resolution: 'ambiguous', status: 'fresh' }), 'ambiguous — needs your clarification')
  assert.equal(projectLine({ ...base, resolution: 'unresolved', status: 'fresh' }), 'unresolved — not matched to a project')
  assert.equal(projectLine({ ...base, resolution: 'resolved', status: 'off_duty' }), 'off duty — saved observations are historical')
  assert.equal(projectLine({ ...base, resolution: 'resolved', status: 'stale' }), 'stale observation')
  assert.equal(projectLine({ ...base, resolution: 'resolved', status: 'unavailable' }), 'no usable observation')
  assert.equal(projectLine({ ...base, resolution: 'resolved', status: 'ended' }), 'ended')
  assert.equal(
    projectLine({
      ...base,
      resolution: 'resolved',
      status: 'fresh',
      observations: [{ state: 'working', reason: '', observed_at: '', age_seconds: 5, freshness: 'fresh', evidence: 'progress' }],
    }),
    'recent progress',
  )
})

test('the surface selector only matches ?surface=wingman, and the persistence key is stable', () => {
  assert.equal(surfaceFromSearch('?surface=wingman'), 'wingman')
  assert.equal(surfaceFromSearch('?foo=1&surface=wingman'), 'wingman')
  assert.equal(surfaceFromSearch(''), null)
  assert.equal(surfaceFromSearch('?surface=pad'), null)
  assert.equal(SESSION_PREF, 'wingman.session_id')
})

test('replacement retains unresolved/ambiguous mentions in saved order without needing registry', () => {
  const choices = savedChoices([
    { mention: 'unclear', project_id: null, resolution: 'ambiguous' },
    { mention: 'B', project_id: 'b', resolution: 'resolved' },
    { mention: 'missing', project_id: null, resolution: 'unresolved' },
    { mention: 'A', project_id: 'a', resolution: 'resolved' },
  ])
  assert.deepEqual(choices, [{ mention: 'unclear' }, { mention: 'B', project_id: 'b' }, { mention: 'missing' }, { mention: 'A', project_id: 'a' }])
  let picks: ProjectChoice[] = []
  picks = toggleChoice(picks, { project_id: 'b', name: 'B' })
  picks = toggleChoice(picks, { project_id: 'a', name: 'A' })
  assert.deepEqual(picks.map(p => p.project_id), ['b', 'a'])
  picks = toggleChoice(picks, { project_id: 'b', name: 'B' })
  picks = toggleChoice(picks, { project_id: 'b', name: 'B' })
  assert.deepEqual(picks.map(p => p.project_id), ['a', 'b'])
})

test('remembered session outage never falls through to list/create or pretends first use', async () => {
  const { fetcher, calls } = stubFetch('down')
  assert.equal(await reconnect(fetcher, ID), 'unavailable')
  assert.equal(calls.length, 1); assert.equal(calls[0].url, FOCUS_URL + '/sessions/' + ID)
  assert.equal(await reconnect(fetcher, ''), 'unavailable')
  const empty = stubFetch({ status: 200, body: { sessions: [] } })
  assert.equal(await reconnect(empty.fetcher, ''), 'empty')
})

test('contradictory intent and missing/mismatched ETag are refused, never coerced', () => {
  assert.equal(normSession({ ...SESSION, action_authorized: true }), null)
  assert.equal(normSession({ ...SESSION, intent: 'hands' }), null)
  for (const etag of [null, '"2"', 'unquoted']) assert.equal(readSessionView({ status: 200, body: { session: SESSION, monitoring: MONITORING }, etag }), null)
})

test('attention outranks progress across tabs; contract stall timestamps are retained', () => {
  const m = normMonitoring({ status: 'fresh', projects: [{ mention: 'H', resolution: 'resolved', status: 'fresh', observations: [
    { state: 'working', reason: 'screen changed', evidence: 'progress', freshness: 'fresh', state_since: 's', last_progress_at: 'p', unchanged_since: 'u' },
    { state: 'decision', reason: 'needs choice', evidence: 'attention', freshness: 'fresh' },
  ] }] })!
  assert.equal(projectLine(m.projects[0]), 'wants your attention')
  assert.equal(m.projects[0].observations[0].last_progress_at, 'p')
  assert.equal(m.projects[0].observations[0].unchanged_since, 'u')
  assert.equal(m.projects[0].observations[0].state_since, 's')
})

test('presentation expiry uses producer timestamps/bound and never upgrades retained or off-duty data', () => {
  const at = Date.parse('2026-11-30T12:00:00Z')
  const m = normMonitoring({ status: 'fresh', on_duty: true, as_of: new Date(at).toISOString(), max_age_seconds: 120,
    projects: [{ mention: 'H', resolution: 'resolved', status: 'fresh', observations: [
      { state: 'decision', reason: 'choice', freshness: 'fresh', evidence: 'attention', observed_at: new Date(at - 110_000).toISOString() },
    ] }] })!
  assert.equal(m.max_age_seconds, 120)
  assert.equal(monitoringAt(m, at).status, 'fresh')
  const expired = monitoringAt(m, at + 11_000)
  assert.equal(expired.status, 'stale'); assert.equal(expired.projects[0].observations[0].freshness, 'stale')
  assert.equal(expired.projects[0].observations[0].evidence, 'unavailable')
  assert.notEqual(projectLine(expired.projects[0]), 'wants your attention')
  const outage = monitoringAt(m, at, true)
  assert.equal(outage.status, 'unavailable'); assert.equal(outage.projects[0].status, 'unavailable')
  assert.equal(outage.projects[0].observations[0].evidence, 'unavailable')
  assert.equal(monitoringAt({ ...m, max_age_seconds: null }, at).status, 'unavailable')
  assert.equal(monitoringAt({ ...m, as_of: 'invalid' }, at).status, 'unavailable')
  assert.equal(monitoringAt(m, at - 121_000).status, 'stale', 'future dates never fresh')
  assert.equal(monitoringAt({ ...m, status: 'off_duty', on_duty: false }, at).status, 'off_duty')
  assert.equal(monitoringAt({ ...m, status: 'stale' }, at).status, 'stale')
  assert.equal(m.status, 'fresh', 'pure presentation never mutates retained producer data')
})

test('pending create joins UUID and exact draft/order; only upstream definitive absence permits reconfirm', () => {
  const draft = { session_id: ID, text: 'verbatim  focus', projects: [{ mention: 'B', project_id: 'b' }, { mention: 'unclear' }] }
  assert.deepEqual(readPendingCreate(ID, JSON.stringify(draft)), draft)
  for (const bad of ['', '{', JSON.stringify({ ...draft, session_id: 'other' }), JSON.stringify({ ...draft, projects: [{}] }), JSON.stringify({ ...draft, text: '' })]) assert.equal(readPendingCreate(ID, bad), null)
  assert.equal(readPendingCreate('../hands', JSON.stringify(draft)), null)
  assert.equal(missingSession({ status: 404, etag: null, body: { error: 'session not found' } }), true)
  for (const status of [0, 401, 403, 503]) assert.equal(missingSession({ status, etag: null, body: { error: 'session not found' } }), false)
  assert.equal(missingSession({ status: 404, etag: null, body: { error: 'not_found' } }), false)
})

test('UUID fallback feature detects crypto rather than crashing or guessing an id', () => {
  assert.equal(newSessionId(undefined), null)
  assert.match(newSessionId({ getRandomValues: (b: Uint8Array) => b.fill(1) } as any)!, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test('N6: the focus readback never speaks an empty sentence, for every combination of empty fields', () => {
  assert.equal(readbackText('', '', [], 'Not saved'), 'Focus empty. Not saved.')
  assert.equal(readbackText(null, null, [], 'Wingman is off duty'), 'Focus empty. Wingman is off duty.')
  assert.equal(readbackText('   ', '', ['Priority 1: Beta, unresolved'], 'Not saved'), 'Focus empty. Priority 1: Beta, unresolved. Not saved.')
  assert.equal(readbackText('ship it', '', [], 'Monitoring is current'), 'Focus ship it. Monitoring is current.')
  assert.equal(readbackText('ship it', 'raw words', ['Priority 1: A', 'Priority 2: B'], 'Not saved'),
    'Focus ship it. Original capture: raw words. Priority 1: A. Priority 2: B. Not saved.')
  assert.equal(readbackText('done.', '', [], 'Not saved'), 'Focus done. Not saved.', 'already-punctuated text is not doubled')
  for (const text of [readbackText('', '', [], 'Not saved'), readbackText('x', '', [], '')]) assert.doesNotMatch(text, /\.\s*\.|\s{2}/)
})
