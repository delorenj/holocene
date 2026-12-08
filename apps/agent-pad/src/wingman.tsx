import React, { useCallback, useEffect, useRef, useState } from 'react'
import { durableGet, durableSet } from './durable'
import { ActionNavigator, commandKey, normHost, readHost, type DrivingAction } from './driving'
import { sayPrivateUi as sayUi, sayPrivateReadback, retryPrivateReadback, cancelPrivateUi } from './private-speech'
import { getOperatorObserver } from './operator'
import { limitLabel } from './display'
import { focusTransport } from './focus-transport'
import {
  type FocusProject, type SessionView, type ProjectChoice, type PendingCreate,
  REFRESH_MS, SESSION_PREF, PENDING_ID_PREF, PENDING_DRAFT_PREF, amendSession, createSession, endSession, getProjects, getSession,
  monitoringAt, monitoringLine, mutationOutcome, nativeCapture, normProjects, projectLine, readSessionView, readbackText,
  replaceSession, saveAck, savedChoices, toggleChoice, newSessionId, reconnect, readPendingCreate, missingSession,
} from './wingman'

const CANCELLED_NOTE = 'Capture cancelled; nothing delivered.'
const CANCEL_HOST_GRACE_MS = 500
const bg: React.CSSProperties = { minHeight: '100vh', background: '#0b0f16', color: '#e6e6e6', padding: 24, fontFamily: 'system-ui, sans-serif', fontSize: 20, lineHeight: 1.4 }
const card: React.CSSProperties = { background: '#141a24', border: '2px solid #2a3140', borderRadius: 16, padding: 20, marginBottom: 16 }
const btn: React.CSSProperties = { minHeight: 48, padding: '10px 20px', borderRadius: 12, border: 'none', background: '#4f8cff', color: '#fff', fontSize: 20, fontWeight: 700, cursor: 'pointer', marginRight: 12, marginTop: 8 }
const ghost: React.CSSProperties = { ...btn, background: 'none', border: '2px solid #2a3140', color: '#b8c2d6' }
const area: React.CSSProperties = { width: '100%', minHeight: 140, boxSizing: 'border-box', background: '#0b0f16', color: '#e6e6e6', border: '2px solid #2a3140', borderRadius: 12, padding: 14, fontSize: 20, fontFamily: 'inherit' }
const quote: React.CSSProperties = { margin: '12px 0', padding: '12px 16px', borderLeft: '4px solid #4f8cff', background: '#0b0f16', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }
type Editor = 'amend' | 'replace' | 'end'
function safeLs(): Storage | undefined { try { return localStorage } catch { return undefined } }

export function WingmanSurface() {
  useState(getOperatorObserver) // boot call observation exists on this surface too, before any private readback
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
  const [incompleteReadback, setIncompleteReadback] = useState(false)
  const [host, setHost] = useState(readHost)
  const [actionLabel, setActionLabel] = useState('Session focus')
  const navigator = useRef(new ActionNavigator()).current
  /** The capture-state message the native host already spoke; the note effect skips exactly that one (HOLOC-95 F-Q3). */
  const hostSaid = useRef<string | null>(null)
  // A page-initiated native cancel (F-Q3, round 4): the host answers it asynchronously and, when it had a live capture, says the
  // state itself. The page's own note waits this long for that flagged answer before speaking, so exactly one side says it.
  const cancelHold = useRef<string | null>(null)
  /** Last menu state sent to the host: it hands a mapped Cancel back to the radio while nothing here is open (F-Q5). */
  const menuSent = useRef<string | null>(null)
  const [capturing, setCapturing] = useState(false)
  const captureTarget = useRef<'draft' | 'mention' | null>(null)
  const browserCapture = useRef<any>(null)
  const control = useRef<(action?: string) => void>(() => {})
  const actionsRef = useRef<DrivingAction[]>([])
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
      if (typeof text === 'string' && captureTarget.current) {
        if (captureTarget.current === 'mention') setMention(text)
        else setDraft(text)
        captureTarget.current = null
        setCapturing(false)
        setNote('Capture ready. Read back and correct before saving; nothing was sent.')
      }
    }
    // hostSpoke: the native host already said this message aloud, so the page's note effect stays quiet (one owner speaks,
    // HOLOC-95 F-Q3). An older host passes nothing and the page keeps speaking it, as before.
    ;(window as any).__hnFocusCaptureState = (state: string, hostSpoke?: boolean) => {
      if (hostSpoke === true) hostSaid.current = state
      setNote(state)
      const active = /^(Listening|Opening|Finishing)/.test(state)
      setCapturing(active)
      if (!active) captureTarget.current = null
    }
    return () => { delete (window as any).__hnWingmanCapture; delete (window as any).__hnFocusCaptureState }
  }, [])
  const cancelCapture = () => {
    captureTarget.current = null
    setCapturing(false)
    browserCapture.current?.abort()
    browserCapture.current = null
    const native = (window as any).HoloceneNative
    // A host with cancelFocus answers a live capture's cancel itself (async, flagged as spoken); the page speaks only if it does not.
    cancelHold.current = typeof native?.cancelFocus === 'function' ? CANCELLED_NOTE : null
    native?.cancelFocus?.()
    setNote(CANCELLED_NOTE)
  }
  const record = (target: 'draft' | 'mention' = 'draft') => {
    if (capturing || busy) return
    cancelPrivateUi()
    captureTarget.current = target
    setCapturing(true)
    setNote('Requesting spoken capture…')
    const capture = nativeCapture()
    if (capture) {
      try { capture.captureFocus?.() } catch { captureTarget.current = null; setCapturing(false); setNote('Capture unavailable. Record again to retry.') }
      return
    }
    const Recognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
    if (!Recognition) { captureTarget.current = null; setCapturing(false); setNote('Speech recognition unavailable on this browser. Nothing captured.'); return }
    try {
      const engine = new Recognition()
      browserCapture.current = engine
      engine.lang = 'en-US'; engine.interimResults = false
      engine.onresult = (e: any) => {
        if (browserCapture.current !== engine) return
        ;(window as any).__hnWingmanCapture?.(e.results?.[0]?.[0]?.transcript)
      }
      engine.onerror = () => { if (browserCapture.current === engine) { captureTarget.current = null; setCapturing(false); setNote('Capture unavailable or no speech heard. Nothing delivered.') } }
      engine.onend = () => { if (browserCapture.current === engine) { browserCapture.current = null; setCapturing(false) } }
      engine.start()
    } catch { captureTarget.current = null; setCapturing(false); setNote('Capture unavailable. Nothing delivered.') }
  }
  const openEditor = (kind: Editor) => {
    if (!view || capturing || busy) return
    setEditor({ kind, view })
    setDraft(kind === 'replace' ? view.session.guidance : '')
    setChoices(savedChoices(view.session.projects))
    setNote('')
    // Reconnect does not fetch the registry; every editor opening does. Saved mentions/order
    // are independent from that list, so outages/ambiguity cannot silently clear priorities.
    void registry()
  }
  const save = async () => {
    if (busy || capturing || !draft.trim()) return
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
    if (!editor || busy || capturing) return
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
  const startNew = () => {
    pending.current = null; setRecovering(false); setEditor(null); setView(null); setDraft(''); setChoices([]); setNote(''); void registry(); setPhase('capture')
  }
  const readback = () => {
    const current = viewRef.current
    const focus = phase === 'capture' || editor ? draft : current?.session.guidance
    const selectedProjects = phase === 'capture' || editor ? choices : savedChoices(current?.session.projects ?? [])
    const original = phase === 'active' && !editor && current && current.session.original_text !== current.session.guidance
      ? current.session.original_text : ''
    sayPrivateReadback(readbackText(focus, original,
      selectedProjects.map((p, i) => `Priority ${i + 1}: ${p.mention}${p.project_id ? '' : ', unresolved'}`),
      current ? monitoringLine(monitoringAt(current.monitoring, Date.now(), readFailed).status) : 'Not saved'))
  }
  const editing = phase === 'capture' || !!editor && editor.kind !== 'end'
  const canPick = phase === 'capture' || editor?.kind === 'replace'
  const endedNow = !!view && (view.session.ended_at !== null || view.monitoring.status === 'ended')
  const actions: DrivingAction[] = capturing ? [
    { id: 'stop-capture', label: 'Stop spoken capture', run: () => {
      if (browserCapture.current) browserCapture.current.stop()
      else (window as any).HoloceneNative?.stopFocus?.()
    } },
    { id: 'cancel-capture', label: 'Cancel spoken capture', run: cancelCapture },
  ] : [
    { id: 'readback', label: 'Read focus and priorities back', run: readback },
    ...(incompleteReadback ? [{ id: 'retry-readback', label: 'Retry incomplete readback', run: () => { retryPrivateReadback(); setIncompleteReadback(false) } }] : []),
    ...(phase === 'unavailable' ? [{ id: 'retry', label: 'Retry reconnect', run: () => { void boot() } }] : []),
    ...(editing ? [{ id: 'record', label: 'Record focus draft', run: () => record() }] : []),
    ...(canPick ? [
      ...projects.map(p => ({ id: `project:${p.project_id}`, label: `${choices.some(c => c.project_id === p.project_id) ? 'Remove' : 'Add'} project ${p.name}`, run: () => {
        setChoices(cur => toggleChoice(cur, p)); sayUi(`${choices.some(c => c.project_id === p.project_id) ? 'Removed' : 'Added'} project ${p.name}. Priority order follows explicit picks.`)
      } })),
      ...choices.map((p, i) => ({ id: `remove:${i}:${p.mention}`, label: `Remove priority ${i + 1}: ${p.mention}`, run: () => { setChoices(cur => cur.filter((_, n) => n !== i)); sayUi(`Removed ${p.mention}.`) } })),
      { id: 'record-mention', label: 'Record unresolved project mention', run: () => record('mention') },
      { id: 'read-mention', label: 'Read unresolved project mention', run: () => sayPrivateReadback(mention || 'No unresolved mention recorded.') },
      ...(mention.trim() ? [{ id: 'add-mention', label: 'Add recorded unresolved mention', run: () => {
        setChoices(cur => [...cur, { mention: mention.trim() }]); setMention(''); sayUi('Unresolved mention added. No project ID inferred.')
      } }] : []),
    ] : []),
    ...(phase === 'capture' ? [{ id: 'save', label: recovering ? 'Reconfirm create using retained identity' : 'Save focus', run: () => {
      if (!draft.trim()) sayUi('No draft. Record focus first.')
      else void save()
    } }] : []),
    ...(phase === 'active' && !endedNow && !editor ? (['amend', 'replace', 'end'] as const).map(kind => ({
      id: kind, label: `${kind} saved focus`, run: () => { openEditor(kind); sayUi(`Editing ${kind}, revision ${view?.session.revision}. ${kind === 'end' ? 'Confirm end or Cancel.' : 'Record a draft, read it back, then confirm.'}`) },
    })) : []),
    ...(editor ? [
      { id: 'confirm', label: `Confirm ${editor.kind}`, run: () => { if (editor.kind !== 'end' && !draft.trim()) sayUi('No draft. Record first.'); else void mutate() } },
      { id: 'cancel-edit', label: 'Cancel edit', run: () => { cancelCapture(); setEditor(null); setNote('Edit cancelled. Saved focus unchanged.') } },
    ] : []),
    ...(endedNow ? [{ id: 'new', label: 'Start a new focus', run: startNew }] : []),
    { id: 'refresh', label: 'Read monitoring observations', run: () => {
      const current = viewRef.current
      if (!current) { sayUi('No saved focus.'); return }
      const m = monitoringAt(current.monitoring, Date.now(), readFailed)
      sayPrivateReadback(`${monitoringLine(m.status)}. ${m.projects.map(p => `${p.mention}: ${projectLine(p)}. ${p.observations.map(o => `${o.state || 'unavailable'}, ${o.reason || 'unavailable'}, ${o.freshness}, observed ${o.observed_at || 'unknown'}, last progress ${o.last_progress_at || 'unknown'}, unchanged since ${o.unchanged_since || 'unknown'}`).join('. ')}`).join('. ')}. Unchanged duration is not proof of a stall.`)
    } },
    { id: 'reconnect', label: 'Refresh saved focus and registry', run: () => { void refresh(); void registry(); sayUi('Refreshing. Saved identity and open editor precondition retained.') } },
  ]
  actionsRef.current = actions
  const reportMenu = () => {
    const state = navigator.open || !!editor || capturing ? 'open' : 'closed'
    if (menuSent.current === state) return
    menuSent.current = state
    ;(window as any).HoloceneNative?.padEvent?.(JSON.stringify({ t: 'menu_state', reason: state }))
  }
  control.current = (action) => {
    if (busy) { sayUi('Request pending. No duplicate confirmation sent.'); return }
    const current = actionsRef.current
    if (action === 'cancel') {
      navigator.close() // Cancel invalidates executable selection, including after a spoken capture.
      if (capturing) cancelCapture()
      else { if (editor) { setEditor(null); setNote('Edit cancelled. Saved focus unchanged.') } else sayUi('Menu cancelled.') }
    } else if (action === 'stop') {
      if (capturing) current.find(a => a.id === 'stop-capture')?.run()
    } else if (action === 'menu') {
      const selected = navigator.enter(current)
      setActionLabel(selected?.label ?? 'No actions available')
      sayUi(selected?.label ?? 'No actions available')
    } else if (action === 'select_next' || action === 'select_prev') {
      const selected = navigator.move(current, action === 'select_next' ? 1 : -1)
      setActionLabel(selected?.label ?? 'No actions available'); sayUi(selected?.label ?? 'No actions available')
    } else if (action === 'toggle_record') {
      if (capturing) {
        if (navigator.id === 'cancel-capture') current.find(a => a.id === 'cancel-capture')?.run()
        else current.find(a => a.id === 'stop-capture')?.run()
      } else if (!navigator.apply(current)) { const next = navigator.enter(current); setActionLabel(next?.label ?? ''); sayUi('Choose an action before confirming. ' + (next?.label ?? '')) }
    }
    reportMenu()
  }
  // Also on every render: an editor or a capture opening or closing changes what a Cancel would cancel. On first mount this
  // tells the host the page reports its menu at all (an older page never does, and keeps the old Cancel routing).
  useEffect(() => { reportMenu() })
  useEffect(() => {
    const w = window as any
    w.__hnControl = (c: { action?: string }) => control.current(c?.action)
    w.__hnHost = (h: unknown) => setHost(normHost(h))
    const key = (e: KeyboardEvent) => { const action = commandKey(e); if (action) { e.preventDefault(); control.current(action) } }
    const textFocus = () => {
      const typing = document.activeElement instanceof HTMLElement && !!document.activeElement.closest('input,textarea,[contenteditable=true]')
      w.HoloceneNative?.padEvent?.(JSON.stringify({ t: 'text_focus', reason: typing ? 'on' : 'off' }))
    }
    const failed = () => setIncompleteReadback(true)
    window.addEventListener('hn-private-incomplete', failed)
    document.addEventListener('focusin', textFocus)
    document.addEventListener('focusout', textFocus)
    document.addEventListener('keydown', key)
    return () => { window.removeEventListener('hn-private-incomplete', failed); document.removeEventListener('keydown', key); document.removeEventListener('focusin', textFocus); document.removeEventListener('focusout', textFocus); delete w.__hnControl; delete w.__hnHost; browserCapture.current?.abort(); cancelPrivateUi() }
  }, [])
  useEffect(() => {
    if (host.driving && note) {
      if (hostSaid.current === note) { hostSaid.current = null; cancelHold.current = null; return }
      hostSaid.current = null
      if (cancelHold.current === note) {
        // The host may still be about to say it: give its flagged answer a moment, then say it here if it stayed silent
        // (an older host, or a cancel with no live capture to report).
        cancelHold.current = null
        const timer = window.setTimeout(() => {
          if (hostSaid.current === note) hostSaid.current = null
          else sayUi(note)
        }, CANCEL_HOST_GRACE_MS)
        return () => window.clearTimeout(timer)
      }
      sayUi(note)
    }
  }, [note, host.driving])
  // One action label, never transcripts, project lists, editors, animation or a setup dialog in the restricted view.
  if (host.driving || host.noText || host.noKeyboard) return <div style={bg} data-driving="true">
    <button style={btn} onClick={() => control.current('toggle_record')}>{limitLabel(host.noText ? 'Action' : 'Choose action', host.maxLabel)}</button>
  </div>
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
  const captureEditor = <><button type="button" style={btn} onClick={() => record()}>Record</button>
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
    {ended && <div style={card}><p>This focus has ended; history is kept.</p><button style={btn} onClick={startNew}>Start a new focus</button></div>}<p role="status">{note}</p>
  </div>
}
