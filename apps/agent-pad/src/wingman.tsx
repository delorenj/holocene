import React, { useCallback, useEffect, useRef, useState } from 'react'
import { durableGet, durableSet } from './durable'
import { focusTransport } from './focus-transport'
import {
  type FocusProject, type SessionView, type ProjectChoice, type PendingCreate,
  REFRESH_MS, SESSION_PREF, PENDING_ID_PREF, PENDING_DRAFT_PREF, amendSession, createSession, endSession, getProjects, getSession,
  monitoringAt, monitoringLine, mutationOutcome, nativeCapture, normProjects, projectLine, readSessionView,
  replaceSession, saveAck, savedChoices, toggleChoice, newSessionId, reconnect, readPendingCreate, missingSession,
} from './wingman'

const bg: React.CSSProperties = { minHeight: '100vh', background: '#0b0f16', color: '#e6e6e6', padding: 24, fontFamily: 'system-ui, sans-serif', fontSize: 20, lineHeight: 1.4 }
const card: React.CSSProperties = { background: '#141a24', border: '2px solid #2a3140', borderRadius: 16, padding: 20, marginBottom: 16 }
const btn: React.CSSProperties = { minHeight: 48, padding: '10px 20px', borderRadius: 12, border: 'none', background: '#4f8cff', color: '#fff', fontSize: 20, fontWeight: 700, cursor: 'pointer', marginRight: 12, marginTop: 8 }
const ghost: React.CSSProperties = { ...btn, background: 'none', border: '2px solid #2a3140', color: '#b8c2d6' }
const area: React.CSSProperties = { width: '100%', minHeight: 140, boxSizing: 'border-box', background: '#0b0f16', color: '#e6e6e6', border: '2px solid #2a3140', borderRadius: 12, padding: 14, fontSize: 20, fontFamily: 'inherit' }
const quote: React.CSSProperties = { margin: '12px 0', padding: '12px 16px', borderLeft: '4px solid #4f8cff', background: '#0b0f16', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }
type Editor = 'amend' | 'replace' | 'end'
function safeLs(): Storage | undefined { try { return localStorage } catch { return undefined } }

export function WingmanSurface() {
  const [transport] = useState(() => focusTransport(window as any, fetch))
  const f = transport.fetcher
  const [phase, setPhase] = useState<'loading' | 'unavailable' | 'capture' | 'active'>('loading')
  const [view, setView] = useState<SessionView | null>(null)
  const [projects, setProjects] = useState<FocusProject[]>([])
  const [choices, setChoices] = useState<ProjectChoice[]>([])
  const [mention, setMention] = useState('')
  const [note, setNote] = useState('')
  const [draft, setDraft] = useState('')
  // Immutable editor snapshot: background reads cannot silently advance the correction's precondition.
  const [editor, setEditor] = useState<{ kind: Editor; view: SessionView } | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef<PendingCreate | null>(null)
  const [recovering, setRecovering] = useState(false)
  const [readFailed, setReadFailed] = useState(false)
  const [now, setNow] = useState(Date.now)
  const pref = (key: string) => durableGet(key, (window as any).HoloceneNative, safeLs())
  const putPref = (key: string, value: string) => durableSet(key, value, (window as any).HoloceneNative, safeLs())
  const viewRef = useRef(view); viewRef.current = view
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false; transport.close() }, [transport])
  const apply = useCallback((v: SessionView) => {
    if (!alive.current) return
    setView(v); setReadFailed(false); setNow(Date.now())
    durableSet(SESSION_PREF, v.session.session_id, (window as any).HoloceneNative, safeLs())
    if (durableGet(PENDING_ID_PREF, (window as any).HoloceneNative, safeLs()) === v.session.session_id) {
      durableSet(PENDING_ID_PREF, '', (window as any).HoloceneNative, safeLs())
      durableSet(PENDING_DRAFT_PREF, '', (window as any).HoloceneNative, safeLs())
      pending.current = null
    }
  }, [])
  const registry = useCallback(async () => {
    const r = await getProjects(f)
    if (!alive.current) return
    setProjects(normProjects(r.body))
    if (r.status !== 200) setNote('Project registry unavailable; saved priorities are retained. No projects will be guessed.')
  }, [f])
  const boot = useCallback(async () => {
    setPhase('loading')
    const pendingId = pref(PENDING_ID_PREF)
    pending.current = readPendingCreate(pendingId, pref(PENDING_DRAFT_PREF))
    const saved = pref(SESSION_PREF)
    if (pendingId) {
      // A pending UUID takes priority over the last confirmed session; cold start only reads.
      const read = await getSession(f, pendingId)
      if (!alive.current) return
      const next = readSessionView(read)
      if (next && next.session.session_id === pendingId) { apply(next); setPhase('active'); return }
      if (pending.current && missingSession(read)) {
        setDraft(pending.current.text); setChoices(pending.current.projects); setRecovering(true)
        await registry(); setNote('Wingman confirms this pending session does not exist. Review the retained draft and explicitly reconfirm creation with the same UUID.'); setPhase('capture'); return
      }
      setPhase('unavailable'); setNote('Pending save cannot be resolved. Retry reconnect; no create was sent.'); return
    }
    const result = await reconnect(f, saved)
    if (!alive.current) return
    if (result === 'unavailable') { setPhase('unavailable'); setNote('Cannot read your saved focus. Retry reconnect; no new session was created.'); return }
    if (result !== 'empty') { apply(result); setPhase('active'); return }
    await registry()
    setRecovering(false); setPhase('capture')
  }, [f, apply, registry])
  useEffect(() => { void boot() }, [boot])
  const refresh = useCallback(async () => {
    const cur = viewRef.current
    if (!cur) return
    const next = readSessionView(await getSession(f, cur.session.session_id))
    if (next) { apply(next); setNote(cur => cur.startsWith('Wingman unavailable or invalid response/ETag;') ? '' : cur) }
    else if (alive.current) {
      setReadFailed(true)
      setNote('Wingman unavailable or invalid response/ETag; retained observations are historical.')
    }
  }, [f, apply])
  useEffect(() => {
    if (phase !== 'active') return
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh() }, REFRESH_MS)
    const visible = () => { if (document.visibilityState === 'visible') void refresh() }
    document.addEventListener('visibilitychange', visible)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', visible) }
  }, [phase, refresh])
  useEffect(() => {
    if (phase !== 'active') return
    // Page-only presentation clock: expires producer data even while a read is stalled.
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [phase])
  useEffect(() => {
    ;(window as any).__hnWingmanCapture = (text: unknown) => {
      if (typeof text === 'string') { setDraft(text); setNote('Capture ready. Read back and correct before saving; nothing was sent.') }
    }
    ;(window as any).__hnFocusCaptureState = (state: string) => setNote(state)
    return () => { delete (window as any).__hnWingmanCapture; delete (window as any).__hnFocusCaptureState }
  }, [])
  const record = () => {
    const capture = nativeCapture()
    if (!capture) { setNote('Spoken capture unavailable; type your focus below.'); return }
    setNote('Requesting spoken capture…')
    try { capture.captureFocus?.() } catch { setNote('Capture unavailable; type your focus below.') }
  }
  const openEditor = (kind: Editor) => {
    if (!view) return
    setEditor({ kind, view })
    setDraft(kind === 'replace' ? view.session.guidance : '')
    setChoices(savedChoices(view.session.projects))
    setNote('')
    // Reconnect does not fetch the registry; every editor opening does. Saved mentions/order
    // are independent from that list, so outages/ambiguity cannot silently clear priorities.
    void registry()
  }
  const save = async () => {
    if (busy || !draft.trim()) return
    setBusy(true)
    try {
      const prior = pending.current
      if (prior) {
        // A confirmation always re-reads first; even a previous definitive 404 may now exist.
        const read = await getSession(f, prior.session_id)
        const existing = readSessionView(read)
        if (existing && existing.session.session_id === prior.session_id) { apply(existing); setPhase('active'); return }
        if (!missingSession(read)) { setPhase('unavailable'); setNote('Pending save remains uncertain. No create was sent; retry reconnect.'); return }
      }
      const id = prior?.session_id ?? newSessionId(globalThis.crypto)
      if (!id) { setNote('Secure session identity unavailable; nothing saved.'); return }
      const body = { session_id: id, text: draft, projects: choices }
      const encoded = JSON.stringify(body)
      if (!readPendingCreate(id, encoded) || new TextEncoder().encode(encoded).byteLength > 65536) { setNote('Draft is too large or invalid; nothing sent.'); return }
      // Save draft before identity; a partial write fails closed on the next boot. Confirmed id is separate.
      putPref(PENDING_DRAFT_PREF, encoded); putPref(PENDING_ID_PREF, id)
      const native = (window as any).HoloceneNative
      const persisted = (key: string) => {
        try { return typeof native?.getPref === 'function' ? native.getPref(key) : pref(key) }
        catch { return '' }
      }
      if (persisted(PENDING_ID_PREF) !== id || persisted(PENDING_DRAFT_PREF) !== encoded) {
        setNote('Cannot durably retain this draft; nothing sent. Update the native host or storage before saving.'); return
      }
      pending.current = body
      const reply = await createSession(f, body)
      let next = readSessionView(reply)
      if (!next) next = readSessionView(await getSession(f, id))
      if (next && next.session.session_id === id) { apply(next); setPhase('active'); setNote(saveAck(next.monitoring.status)) }
      else { setPhase('unavailable'); setNote(`Save not confirmed (${reply.status}). Draft and UUID retained; reconnect before any explicit reconfirmation.`) }
    } finally { setBusy(false) }
  }
  const mutate = async () => {
    if (!editor || busy) return
    const { kind, view: frozen } = editor
    if (!frozen.etag) { setNote('Missing revision; reconnect before correcting.'); return }
    setBusy(true)
    try {
      const id = frozen.session.session_id
      const reply = kind === 'amend' ? await amendSession(f, id, frozen.etag, draft)
        : kind === 'replace' ? await replaceSession(f, id, frozen.etag, { text: draft, projects: choices })
        : await endSession(f, id, frozen.etag)
      const outcome = mutationOutcome(reply)
      const next = readSessionView(reply)
      if (outcome === 'done' && next) {
        apply(next); setEditor(null); setNote(kind === 'end' ? 'Focus ended; history kept.' : saveAck(next.monitoring.status)); return
      }
      if (outcome === 'conflict' || outcome === 'ended') {
        setEditor(null)
        await refresh()
        setNote('Session changed. Re-read the latest revision, reopen the editor and confirm again. Nothing was retried.'); return
      }
      setNote(`Change not confirmed (${reply.status}); re-read before retrying. Invalid/missing ETag is not accepted.`)
    } finally { setBusy(false) }
  }
  const picker = <div>
    <p>Explicit project picks — tap order is priority order. No IDs or dates are inferred from speech.</p>
    {projects.map(p => <button type="button" key={p.project_id} style={{ ...ghost, background: choices.some(x => x.project_id === p.project_id) ? '#234d88' : 'none' }}
      onClick={() => setChoices(cur => toggleChoice(cur, p))}>{p.name}</button>)}
    {!projects.length && <p>Project list unavailable; retained mentions below are unchanged.</p>}
    <ol>{choices.map((p, i) => <li key={i}>{p.mention}{!p.project_id ? ' (unresolved / needs clarification)' : ''}
      <button type="button" style={ghost} onClick={() => setChoices(cur => cur.filter((_, n) => n !== i))}>Remove</button></li>)}</ol>
    <input aria-label="Unresolved project mention" value={mention} onChange={e => setMention(e.target.value)} style={{ ...area, minHeight: 48 }} />
    <button type="button" style={ghost} onClick={() => { if (mention.trim()) setChoices(cur => [...cur, { mention: mention.trim() }]); setMention('') }}>Add unresolved mention</button>
  </div>
  const captureEditor = <><button type="button" style={btn} onClick={record}>Record</button>
    <textarea aria-label="Focus text" style={area} value={draft} onChange={e => setDraft(e.target.value)} maxLength={8000} /></>
  if (phase === 'loading') return <div style={bg}>Reading focus…</div>
  if (phase === 'unavailable') return <div style={bg}><p role="status">{note}</p><button style={btn} onClick={() => void boot()}>Retry reconnect</button></div>
  if (phase === 'capture') return <div style={bg}><h1>Session focus</h1><p>Monitoring intent only. Nothing here dispatches, sends or schedules work.</p>
    <div style={card}>{recovering && <p>Pending session UUID: {pending.current?.session_id}. No automatic retry.</p>}{captureEditor}{picker}<button style={btn} disabled={busy || !draft.trim()} onClick={() => void save()}>{recovering ? 'Reconfirm create with same UUID' : 'Save focus'}</button><p role="status">{note}</p></div></div>
  const session = view!.session, monitoring = monitoringAt(view!.monitoring, now, readFailed)
  const ended = session.ended_at !== null || monitoring.status === 'ended'
  return <div style={bg}><h1>Session focus</h1>
    <div style={card}><p>Your focus (verbatim):</p><blockquote style={quote}>{session.guidance}</blockquote>
      {session.original_text !== session.guidance && <><p>Original capture:</p><blockquote style={quote}>{session.original_text}</blockquote></>}
      <p>revision {session.revision} · updated {session.updated_at} · monitoring only, no actions</p></div>
    <div style={card}><strong>{monitoringLine(monitoring.status)}</strong>
      {(readFailed || monitoring.status === 'stale' || monitoring.status === 'unavailable') && <p>Retained observations are historical, not current monitoring.</p>}
      <ol>{monitoring.projects.map((p, i) => <li key={i}><strong>{p.mention}</strong> — {projectLine(p)}
        {p.observations.map((o, j) => <div key={j} style={{ fontSize: 17, marginBottom: 12 }}>
          State: {o.state || 'unavailable'} · Reason: {o.reason || 'unavailable'} · {o.freshness}<br />
          Observed: {o.observed_at || 'unavailable'} · State since: {o.state_since || 'unavailable'}<br />
          Last progress: {o.last_progress_at || 'unavailable'} · Unchanged since: {o.unchanged_since || 'unavailable'}<br />
          Unchanged duration is evidence to discuss, not proof of a stall.
        </div>)}</li>)}</ol>
      {!monitoring.projects.length && <p>No projects in this focus.</p>}<p>as of {monitoring.as_of}</p></div>
    {!ended && <div style={card}>{!editor ? <>{(['amend', 'replace', 'end'] as const).map(kind => <button key={kind} style={ghost} onClick={() => openEditor(kind)}>{kind}</button>)}</>
      : <><p>Editing revision {editor.view.session.revision}. Background refresh never changes this precondition.</p>
        {editor.kind !== 'end' && captureEditor}{editor.kind === 'replace' && picker}
        {editor.kind === 'end' && <p>End this focus? Guidance and history remain readable.</p>}
        <button style={btn} disabled={busy || (editor.kind !== 'end' && !draft.trim())} onClick={() => void mutate()}>Confirm {editor.kind}</button>
        <button style={ghost} disabled={busy} onClick={() => setEditor(null)}>Cancel</button></>}</div>}
    {ended && <div style={card}><p>This focus has ended; history is kept.</p><button style={btn} onClick={() => {
      pending.current = null; setRecovering(false); setEditor(null); setView(null); setDraft(''); setChoices([]); setNote(''); void registry(); setPhase('capture')
    }}>Start a new focus</button></div>}<p role="status">{note}</p>
  </div>
}
