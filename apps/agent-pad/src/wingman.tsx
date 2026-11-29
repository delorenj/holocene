// The Wingman surface's thin DOM wiring (?surface=wingman). All parsing, wording and wire
// semantics live in wingman.ts (tested); this component only renders state and forwards explicit
// operator clicks. Opening the surface sends nothing: the boot path is GETs only.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { durableGet, durableSet } from './durable'
import {
  type FocusProject,
  type SessionView,
  type WatchStatus,
  REFRESH_MS,
  SESSION_PREF,
  amendSession,
  createBody,
  createSession,
  endSession,
  findLiveSession,
  getProjects,
  getSession,
  isUnavailable,
  listSessions,
  monitoringLine,
  mutationOutcome,
  nativeCapture,
  normProjects,
  normSessionList,
  projectLine,
  readSessionView,
  replaceSession,
  saveAck,
} from './wingman'

const bg: React.CSSProperties = { minHeight: '100vh', background: '#0b0f16', color: '#e6e6e6', padding: 24, fontFamily: 'system-ui, sans-serif', fontSize: 20, lineHeight: 1.4 }
const card: React.CSSProperties = { background: '#141a24', border: '2px solid #2a3140', borderRadius: 16, padding: 20, marginBottom: 16 }
const btn: React.CSSProperties = { minHeight: 48, padding: '10px 20px', borderRadius: 12, border: 'none', background: '#4f8cff', color: '#fff', fontSize: 20, fontWeight: 700, cursor: 'pointer', marginRight: 12, marginTop: 8 }
const ghostBtn: React.CSSProperties = { ...btn, background: 'none', border: '2px solid #2a3140', color: '#b8c2d6' }
const dangerBtn: React.CSSProperties = { ...btn, background: '#e74c3c' }
const area: React.CSSProperties = { width: '100%', minHeight: 140, boxSizing: 'border-box', background: '#0b0f16', color: '#e6e6e6', border: '2px solid #2a3140', borderRadius: 12, padding: 14, fontSize: 20, fontFamily: 'inherit' }
const quote: React.CSSProperties = { margin: '12px 0', padding: '12px 16px', borderLeft: '4px solid #4f8cff', background: '#0b0f16', borderRadius: 8, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }
const statusLine: React.CSSProperties = { color: '#b8c2d6', minHeight: 28, marginTop: 8 }

type Phase = 'loading' | 'capture' | 'active'
/** Which lifecycle editor is open; the mutation itself needs a second, explicit confirm click. */
type Editor = 'amend' | 'replace' | 'end' | null

function safeLs(): Storage | undefined {
  try { return localStorage } catch { return undefined }
}

export function WingmanSurface() {
  const [phase, setPhase] = useState<Phase>('loading')
  const [view, setView] = useState<SessionView | null>(null)
  const [projects, setProjects] = useState<FocusProject[]>([])
  const [note, setNote] = useState('')
  const [editor, setEditor] = useState<Editor>(null)
  const [draft, setDraft] = useState('')
  const [picks, setPicks] = useState<Set<string>>(new Set())
  const [extraMentions, setExtraMentions] = useState<string[]>([])
  const [mentionDraft, setMentionDraft] = useState('')
  const [busy, setBusy] = useState(false)
  // The id minted for the create in flight, retained so a retry (and the contract's 409
  // adopt-the-landed-create path) reuses the same identity instead of minting a second session.
  const pendingId = useRef('')
  const viewRef = useRef(view)
  viewRef.current = view

  const apply = useCallback((v: SessionView) => {
    setView(v)
    durableSet(SESSION_PREF, v.session.session_id, (window as any).HoloceneNative, safeLs())
  }, [])

  const refresh = useCallback(async () => {
    const cur = viewRef.current
    if (!cur) return
    const reply = await getSession(fetch, cur.session.session_id)
    const next = readSessionView(reply)
    if (next) { apply(next); return }
    if (reply.status === 404) setNote('Wingman no longer has this session')
    else if (isUnavailable(reply)) setNote('Wingman is unavailable; showing the last read')
  }, [apply])

  // Boot: read-only. The retained session id (native pref) is read first; without one, the
  // session list is scanned for a live session. Nothing is posted here.
  useEffect(() => {
    let cancelled = false
    const boot = async () => {
      const saved = durableGet(SESSION_PREF, (window as any).HoloceneNative, safeLs())
      if (saved) {
        const v = readSessionView(await getSession(fetch, saved))
        if (v && !cancelled) { apply(v); setPhase('active'); return }
      }
      const listed = normSessionList((await listSessions(fetch)).body)
      const live = findLiveSession(listed)
      if (live) {
        const v = readSessionView(await getSession(fetch, live.session_id))
        if (v && !cancelled) { apply(v); setPhase('active'); return }
      }
      if (cancelled) return
      setProjects(normProjects((await getProjects(fetch)).body))
      setPhase('capture')
    }
    void boot()
    return () => { cancelled = true }
  }, [apply])

  // The native host's spoken capture drives the surface through this hook (its transcription is
  // readback, editable before save). Feature-detected: a plain browser uses the typed fallback.
  useEffect(() => {
    ;(window as any).__hnWingmanCapture = (text: unknown) => {
      if (typeof text === 'string') setDraft(text)
    }
    return () => { delete (window as any).__hnWingmanCapture }
  }, [])

  // Refresh while visible; stop when the tab is hidden (visibilitychange).
  useEffect(() => {
    if (phase !== 'active') return
    let t = 0
    const tick = () => {
      if (document.visibilityState === 'visible') void refresh()
      t = window.setTimeout(tick, REFRESH_MS)
    }
    const onVis = () => { if (document.visibilityState === 'visible') void refresh() }
    t = window.setTimeout(tick, REFRESH_MS)
    document.addEventListener('visibilitychange', onVis)
    return () => { window.clearTimeout(t); document.removeEventListener('visibilitychange', onVis) }
  }, [phase, refresh])

  const save = async () => {
    if (!draft.trim() || busy) return
    setBusy(true)
    setNote('')
    try {
      if (!pendingId.current) pendingId.current = crypto.randomUUID()
      const id = pendingId.current
      const picked = projects.filter((p) => picks.has(p.project_id))
      let reply = await createSession(fetch, createBody(id, draft, picked, extraMentions))
      if (reply.status === 409) reply = await getSession(fetch, id) // the create landed already; adopt it
      const v = readSessionView(reply)
      if (v) {
        apply(v)
        pendingId.current = ''
        setPhase('active')
        setNote(saveAck(v.monitoring.status))
        return
      }
      setNote(isUnavailable(reply) ? 'Wingman is unavailable; nothing was saved' : `Wingman refused that save (${reply.status})`)
    } finally {
      setBusy(false)
    }
  }

  // Amend / replace / end, each confirmed explicitly in the open editor. A conflict (412/428)
  // re-reads and asks the operator to confirm against the new revision; it never blind-retries.
  const runMutation = async (kind: Exclude<Editor, null>) => {
    const cur = viewRef.current
    if (!cur || !cur.etag || busy) return
    setBusy(true)
    setNote('')
    try {
      const id = cur.session.session_id
      const reply =
        kind === 'amend' ? await amendSession(fetch, id, cur.etag, draft)
        : kind === 'replace'
          ? await replaceSession(fetch, id, cur.etag, {
              text: draft,
              projects: [...projects.filter((p) => picks.has(p.project_id)).map((p) => ({ mention: p.name, project_id: p.project_id })),
                ...extraMentions.map((mention) => ({ mention }))],
            })
          : await endSession(fetch, id, cur.etag)
      const outcome = mutationOutcome(reply)
      if (outcome === 'done') {
        const v = readSessionView(reply)
        if (v) {
          apply(v)
          setEditor(null)
          setNote(kind === 'end' ? 'focus ended; its history is kept' : saveAck(v.monitoring.status))
          return
        }
      }
      if (outcome === 'conflict') {
        await refresh()
        setEditor(null)
        setNote('the session changed meanwhile; re-read the new revision and confirm again')
        return
      }
      if (outcome === 'ended') {
        await refresh()
        setEditor(null)
        setNote('this focus has already ended; history is kept')
        return
      }
      setNote(outcome === 'unavailable' ? 'Wingman is unavailable; nothing was changed' : `Wingman refused that change (${reply.status})`)
    } finally {
      setBusy(false)
    }
  }

  const startNew = () => {
    pendingId.current = ''
    setView(null)
    setEditor(null)
    setDraft('')
    setPicks(new Set())
    setExtraMentions([])
    setNote('')
    void getProjects(fetch).then((r) => setProjects(normProjects(r.body)))
    setPhase('capture')
  }

  const togglePick = (id: string) =>
    setPicks((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const projectPicker = (
    <div style={{ marginTop: 12 }}>
      <div style={{ color: '#b8c2d6', marginBottom: 8 }}>Projects (explicit picks only — unresolved mentions stay in your text):</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {projects.map((p) => (
          <button key={p.project_id} type="button" onClick={() => togglePick(p.project_id)}
            style={{ ...ghostBtn, marginTop: 0, marginRight: 0, ...(picks.has(p.project_id) ? { background: '#4f8cff', color: '#fff', borderColor: '#4f8cff' } : {}) }}>
            {p.name}
          </button>
        ))}
        {!projects.length && <span style={{ color: '#b8c2d6' }}>no project list (Wingman unavailable)</span>}
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' }}>
        <input value={mentionDraft} onChange={(e) => setMentionDraft(e.target.value)} placeholder="add an unresolved mention"
          style={{ ...area, minHeight: 0, flex: 1, padding: 10 }} />
        <button type="button" style={ghostBtn} onClick={() => {
          const m = mentionDraft.trim()
          if (m && !extraMentions.includes(m)) setExtraMentions((cur) => [...cur, m])
          setMentionDraft('')
        }}>add</button>
      </div>
      {extraMentions.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
          {extraMentions.map((m) => (
            <button key={m} type="button" title="tap to remove" onClick={() => setExtraMentions((cur) => cur.filter((x) => x !== m))}
              style={{ ...ghostBtn, marginTop: 0, marginRight: 0, borderStyle: 'dashed' }}>
              {m} (unresolved)
            </button>
          ))}
        </div>
      )}
    </div>
  )

  if (phase === 'loading') return <div style={bg}><p style={statusLine}>reading focus…</p></div>

  if (phase === 'capture') {
    const capture = nativeCapture()
    return (
      <div style={bg}>
        <h1 style={{ fontSize: 32 }}>Session focus</h1>
        <p style={{ color: '#b8c2d6' }}>Monitoring intent only. Your words are stored verbatim — nothing here sends, dispatches or schedules work.</p>
        <div style={card}>
          {capture
            ? <button type="button" style={btn} onClick={() => { try { capture.captureFocus?.() } catch { /* host bridge error */ } }}>Record</button>
            : <p style={{ color: '#b8c2d6' }}>Type your focus below (spoken capture needs the native app).</p>}
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)} style={area}
            placeholder="What should Wingman keep an eye on? Your text is kept verbatim, including names it cannot resolve." />
          {projectPicker}
          <div>
            <button type="button" style={btn} disabled={!draft.trim() || busy} onClick={() => void save()}>Save focus</button>
          </div>
          <p style={statusLine}>{note}</p>
        </div>
      </div>
    )
  }

  const session = view!.session
  const monitoring = view!.monitoring
  const ended = session.ended_at !== null || monitoring.status === 'ended'
  return (
    <div style={bg}>
      <h1 style={{ fontSize: 32 }}>Session focus</h1>
      <div style={card}>
        <div style={{ color: '#b8c2d6' }}>Your focus (verbatim):</div>
        <blockquote style={quote}>{session.guidance}</blockquote>
        {session.original_text !== session.guidance && (
          <>
            <div style={{ color: '#b8c2d6' }}>Original capture:</div>
            <blockquote style={{ ...quote, borderLeftColor: '#2a3140' }}>{session.original_text}</blockquote>
          </>
        )}
        <div style={{ color: '#b8c2d6', fontSize: 16 }}>
          revision {session.revision} · updated {session.updated_at}{session.ended_at ? ` · ended ${session.ended_at}` : ''} · monitoring only, no actions
        </div>
      </div>
      <div style={card}>
        <div style={{ fontWeight: 700 }}>{monitoringLine(monitoring.status)}</div>
        <ul style={{ margin: '8px 0', paddingLeft: 20 }}>
          {monitoring.projects.map((p, i) => (
            <li key={`${p.mention}-${i}`}>
              <strong>{p.mention}</strong> — {projectLine(p)}
            </li>
          ))}
          {!monitoring.projects.length && <li style={{ color: '#b8c2d6' }}>no projects in this focus</li>}
        </ul>
        <div style={{ color: '#b8c2d6', fontSize: 16 }}>as of {monitoring.as_of}</div>
      </div>
      {!ended && (
        <div style={card}>
          {!editor && (
            <div>
              <button type="button" style={ghostBtn} onClick={() => { setDraft(''); setEditor('amend') }}>Amend</button>
              <button type="button" style={ghostBtn} onClick={() => { setDraft(session.guidance); setPicks(new Set(session.projects.flatMap((p) => p.project_id ? [p.project_id] : []))); setEditor('replace') }}>Replace</button>
              <button type="button" style={dangerBtn} onClick={() => setEditor('end')}>End</button>
            </div>
          )}
          {(editor === 'amend' || editor === 'replace') && (
            <div>
              <div style={{ color: '#b8c2d6', marginBottom: 8 }}>
                {editor === 'amend' ? 'Amendment (appended to your focus):' : 'Replacement focus (your original text is kept):'}
              </div>
              <textarea value={draft} onChange={(e) => setDraft(e.target.value)} style={area} />
              {editor === 'replace' && projectPicker}
              <button type="button" style={btn} disabled={!draft.trim() || busy} onClick={() => void runMutation(editor)}>
                Confirm {editor}
              </button>
              <button type="button" style={ghostBtn} onClick={() => setEditor(null)}>Cancel</button>
            </div>
          )}
          {editor === 'end' && (
            <div>
              <p>End this focus? Monitoring intent closes; the session and its history remain readable.</p>
              <button type="button" style={dangerBtn} disabled={busy} onClick={() => void runMutation('end')}>Confirm end</button>
              <button type="button" style={ghostBtn} onClick={() => setEditor(null)}>Cancel</button>
            </div>
          )}
        </div>
      )}
      {ended && (
        <div style={card}>
          <p>This focus has ended. Its guidance and history are kept.</p>
          <button type="button" style={btn} onClick={startNew}>Start a new focus</button>
        </div>
      )}
      <p style={statusLine}>{note}</p>
    </div>
  )
}
