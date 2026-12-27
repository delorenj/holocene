import React, { useEffect, useMemo, useRef, useState } from 'react'
import { focusTransport } from './focus-transport'
import { ActionNavigator, NavigationReadback, navigationProtocol, normHost, readHost, sayUi, type DrivingAction, type HostInfo, type NavigationConfirm } from './driving'
import { getOperatorObserver } from './operator'
import { WingmanSummary } from './wingman-summary'
import {
  clip, CONFIRM_TTL_MS, initial, readbackMs, selectKey, sendOutcomeText, settled, transition, visiblePanes,
  type CrankEvent, type CrankState, type Pane,
} from './crank-grid'

// The Holocene Auto Wingman tab: every live crank pane as its project's PM, in tab order. Summary reads what the
// pane did since Jarad's last own prompt in Grolf's voice; Crank records Jarad's words, reads them back, and types
// them into that pane only after an explicit confirm. Driving path (pillar nothing-parked-only): wheel previous/next
// selects a pane, the record key records a crank (and confirms it after the readback), the menu key offers Summary
// and Crank, Cancel discards. All requests go through the native device-bearer bridge, never the public upload proxy.

const w = window as any
const native = () => w.HoloceneNative
type PadEventMsg = { t: string; id?: string; name?: string; reason?: string }
function emitHost(e: PadEventMsg) {
  try { native()?.padEvent?.(JSON.stringify(e)) } catch { /* host bridge absent */ }
}
const POLL_MS = 5_000
const SUMMARY_TIMEOUT_MS = 95_000
const SEND_TIMEOUT_MS = 60_000
const TRANSCRIBE_TIMEOUT_MS = 70_000

export function CrankGrid() {
  const available = typeof native()?.focusRequest === 'function'
  const [transport] = useState(() => focusTransport(w, async () => { throw new Error('Open Wingman in Holocene Auto') }))
  const [host, setHost] = useState<HostInfo>(() => readHost())
  const [panes, setPanes] = useState<Pane[]>([])
  const [selected, setSelected] = useState<string>()
  const [state, setState] = useState<CrankState>(initial)
  const [message, setMessage] = useState('')
  const [summaries, setSummaries] = useState<Record<string, string>>({})
  const [summaryKey, setSummaryKey] = useState<string>()
  const [loaded, setLoaded] = useState(false)
  const [broken, setBroken] = useState<Record<string, boolean>>({})
  const [menuOpen, setMenuOpen] = useState(false)

  const stateRef = useRef(state)
  const panesRef = useRef(panes); panesRef.current = panes
  const selectedRef = useRef(selected); selectedRef.current = selected
  const pendingPanes = useRef<Pane[] | null>(null)
  const capture = useRef('')
  const crankGen = useRef(0)
  const summaryLoading = useRef(false)
  const timers = useRef<number[]>([])
  const navigator = useRef(new ActionNavigator())
  const navigationReadback = useRef(new NavigationReadback()).current
  const protocol = useRef(navigationProtocol(location.search)).current
  const [summaryPlayer] = useState(() => new WingmanSummary({
    host: w,
    // Delay observer startup until mounted; it owns the shared policy, not this surface.
    observer: {
      admission: () => getOperatorObserver().admission(),
      subscribe: listener => getOperatorObserver().subscribe(listener),
    },
    request: key => request('/api/wingman/summary', { key }, SUMMARY_TIMEOUT_MS),
    text: (key, text) => { setSummaries(old => ({ ...old, [key]: text })); show(text) },
    status: text => note(text),
    busy: key => { summaryLoading.current = !!key; setSummaryKey(key); if (!key) applyPending() },
  }))

  function move(event: CrankEvent) {
    const next = transition(stateRef.current, event)
    stateRef.current = next
    setState(next)
    if (settled(next)) applyPending()
    return next
  }
  function later(fn: () => void, ms: number) { timers.current.push(window.setTimeout(fn, ms)) }
  function clearTimers() { timers.current.forEach(t => window.clearTimeout(t)); timers.current = [] }
  function show(text: string) { setMessage(text) }
  function note(text: string) { setMessage(text); sayUi(text) }
  const paneOf = (key?: string) => panesRef.current.find(p => p.key === key)
  const paneIdentity = (p?: Pane) => p ? JSON.stringify([p.key, p.pmId, p.project, p.pmName, p.tabName]) : undefined
  const currentPane = (list: Pane[], p?: Pane) => !!p &&
    list.filter(candidate => candidate.key === p.key).length === 1 &&
    paneIdentity(list.find(candidate => candidate.key === p.key)) === paneIdentity(p)
  const frozen = () => !settled(stateRef.current) || navigator.current.open || summaryLoading.current

  function applyList(list: Pane[]) {
    if (summaryLoading.current && !list.some(p => p.key === selectedRef.current)) stopSummary()
    setPanes(list); panesRef.current = list
    const keep = list.some(p => p.key === selectedRef.current) ? selectedRef.current : list[0]?.key
    selectedRef.current = keep; setSelected(keep)
  }
  // The tile order never changes under the driver mid-action: a fresh list waits until the action settles.
  function applyPending() {
    if (!pendingPanes.current || frozen()) return
    const list = pendingPanes.current
    pendingPanes.current = null
    applyList(list)
  }

  async function request(path: string, body?: unknown, timeoutMs?: number) {
    const init = body === undefined ? { timeoutMs } : { method: 'POST', body: JSON.stringify(body), timeoutMs }
    const response = await transport.fetcher(path, init)
    const data: any = await response.json()
    if (response.status === 0) throw new Error('no answer')
    return { status: response.status, data }
  }

  // ---- pane list ----
  useEffect(() => {
    if (!available) return
    summaryPlayer.open()
    return () => summaryPlayer.close()
  }, [available, summaryPlayer])
  useEffect(() => {
    if (!available) return () => transport.close()
    let alive = true
    const poll = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        const { status, data } = await request('/api/wingman/panes')
        if (!alive) return
        if (status !== 200 || !Array.isArray(data?.panes)) { show(status === 401 ? 'Wingman is not enrolled on this device.' : 'Crank panes unavailable.'); return }
        setLoaded(true)
        const list = data.panes as Pane[]
        // Invalidate heard navigation before cancellation can unfreeze the pending list.
        if (navigator.current.open && !currentPane(list, paneOf(selectedRef.current))) {
          navigationReadback.invalidate()
        }
        pendingPanes.current = list
        if (summaryLoading.current && !list.some(p => p.key === selectedRef.current)) stopSummary()
        applyPending()
      } catch { if (alive) show('Crank panes unavailable.') }
    }
    void poll()
    const timer = window.setInterval(poll, POLL_MS)
    const visible = () => { if (document.visibilityState === 'visible') void poll(); else control.current('cancel') }
    document.addEventListener('visibilitychange', visible)
    return () => {
      alive = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', visible)
      crankGen.current++; clearTimers()
      if (capture.current) native()?.cancelCapture?.(capture.current)
      transport.close()
    }
  }, [available, transport])

  // ---- summary ----
  async function summary(p: Pane) {
    if (!settled(stateRef.current) || summaryLoading.current) return
    selectedRef.current = p.key; setSelected(p.key)
    note(`Summary for ${p.pmName}, ${p.tabName}. One moment.`)
    await summaryPlayer.run(p.key)
  }
  function stopSummary() {
    summaryPlayer.cancel()
  }

  // ---- crank ----
  function record(p: Pane) {
    if (stateRef.current.phase === 'recording') { if (capture.current) native()?.stopCapture?.(capture.current); return }
    if (!settled(stateRef.current)) return
    if (typeof native()?.beginCapture !== 'function') { note('Recording is unavailable on this host.'); return }
    if (summaryLoading.current) stopSummary(); else native()?.stopReply?.()
    const id = `crank-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    capture.current = id
    crankGen.current++
    move({ type: 'record', key: p.key })
    show(`Recording a crank for ${p.pmName}, ${p.tabName}.`)
    native().beginCapture(id, p.pmName)
  }
  function cancelCrank(spoken = true) {
    const phase = stateRef.current.phase
    if (phase === 'sending' || settled(stateRef.current)) return false
    crankGen.current++; clearTimers()
    if (phase === 'recording' && capture.current) {
      native()?.cancelCapture?.(capture.current)
      emitHost({ t: 'cancelled', name: paneOf(stateRef.current.key)?.pmName })
      capture.current = ''
      move({ type: 'cancel' }); show('Cancelled.')
      return true
    }
    capture.current = ''
    move({ type: 'cancel' })
    if (spoken) note('Cancelled. Nothing sent.'); else show('Cancelled. Nothing sent.')
    return true
  }
  async function send() {
    const old = stateRef.current
    if (old.phase !== 'confirm' || !old.attempt) return
    clearTimers()
    move({ type: 'send' })
    const p = paneOf(old.key)
    show(`Sending to ${p?.pmName ?? 'the pane'}…`)
    try {
      const { data } = await request('/api/wingman/crank/send', { attempt: old.attempt }, SEND_TIMEOUT_MS)
      move({ type: 'done' })
      note(data?.outcome === 'sent' ? `Sent to ${p?.pmName ?? 'the pane'}.` : sendOutcomeText(data?.outcome, data?.detail))
    } catch {
      move({ type: 'done' })
      note('No answer from the send. Check the pane before trying again.')
    }
  }

  useEffect(() => {
    if (!available) return
    w.__hnCaptureStarted = (id: string, ok: boolean, reason: string) => {
      if (id !== capture.current) return
      if (ok) { const p = paneOf(stateRef.current.key); emitHost({ t: 'recording', id: p?.key, name: p?.pmName }); return }
      capture.current = ''
      move({ type: 'cancel' })
      emitHost({ t: 'failed', reason: reason || 'mic' })
      show(`Recording did not start${reason ? ` (${reason.replace(/_/g, ' ')})` : ''}.`)
    }
    w.__hnCapturePermission = (id: string) => { if (id === capture.current) show('Waiting for microphone permission.') }
    w.__hnCaptureCancelled = (id: string) => {
      if (id !== capture.current) return
      capture.current = ''
      move({ type: 'cancel' })
      emitHost({ t: 'cancelled', name: paneOf(stateRef.current.key)?.pmName })
      show('Recording cancelled.')
    }
    w.__hnCaptureStopped = async (id: string, b64: string) => {
      if (id !== capture.current || stateRef.current.phase !== 'recording') return
      capture.current = ''
      const key = stateRef.current.key
      const g = ++crankGen.current
      emitHost({ t: 'stopped' })
      if (!b64) { move({ type: 'cancel' }); emitHost({ t: 'silent' }); return }
      move({ type: 'transcribe' }); show('Transcribing…')
      try {
        const { status, data } = await request('/api/wingman/crank/transcribe', { key, audio_b64: b64 }, TRANSCRIBE_TIMEOUT_MS)
        if (g !== crankGen.current) return
        if (status !== 200 || !data?.ok) {
          move({ type: 'cancel' })
          const why = data?.reason === 'nothing_heard' ? 'Nothing heard. Nothing sent.'
            : data?.reason === 'command_text' ? 'That sounded like a slash command. Nothing sent.'
            : status === 404 ? 'That pane is gone. Nothing sent.' : 'Transcription failed. Nothing sent.'
          note(why); return
        }
        const next = move({ type: 'readback', attempt: data.attempt, text: data.text })
        if (next.phase !== 'readback') { move({ type: 'cancel' }); note('Transcription failed. Nothing sent.'); return }
        const p = paneOf(key)
        const spoken = `Crank ${p?.pmName ?? 'the pane'}, ${p?.tabName ?? ''}: ${next.text}. Confirm sends, Cancel discards.`
        note(spoken)
        later(() => { if (g === crankGen.current && move({ type: 'ready' }).phase === 'confirm') show(`Confirm to send to ${p?.pmName ?? 'the pane'}: “${next.text}”`) }, readbackMs(spoken))
        later(() => { if (g === crankGen.current && (stateRef.current.phase === 'confirm' || stateRef.current.phase === 'readback')) { move({ type: 'cancel' }); note('Crank expired. Nothing sent.') } }, CONFIRM_TTL_MS)
      } catch { if (g === crankGen.current) { move({ type: 'cancel' }); note('Transcription failed. Nothing sent.') } }
    }
    w.__hnHost = (h: unknown) => { closeMenu(); setHost(normHost(h)) }
    w.__hnNavigationState = (token: string, phase: string) => navigationReadback.state(token, phase)
    return () => {
      navigationReadback.invalidate()
      for (const k of ['__hnCaptureStarted', '__hnCapturePermission', '__hnCaptureCancelled', '__hnCaptureStopped', '__hnHost', '__hnNavigationState']) delete w[k]
    }
  }, [available])

  // ---- wheel / rotary / keys ----
  const actionsFor = (p: Pane | undefined): DrivingAction[] => p ? [
    { id: 'summary', label: `Summary for ${p.pmName}`, run: () => void summary(p) },
    { id: 'crank', label: `Crank ${p.pmName}`, run: () => record(p) },
  ] : []
  function closeMenu() { navigationReadback.invalidate(); navigator.current.close(); setMenuOpen(false); emitHost({ t: 'menu_state', reason: 'closed' }); applyPending() }
  const menuTarget = (p?: Pane) => JSON.stringify([p?.key, p?.pmId, p?.project, p?.pmName, p?.tabName])
  function announceChoice(p: Pane | undefined, action: DrivingAction | undefined, entering = false) {
    if (pendingPanes.current && !currentPane(pendingPanes.current, p)) {
      navigationReadback.invalidate()
      sayUi('That pane changed. Cancel and select it again. Nothing applied.')
      return
    }
    const text = `${action?.label ?? 'No crank panes'}, ${p?.tabName ?? ''}. ${entering ? 'Next chooses, navigation confirm applies after the readback, Cancel leaves.' : ''}`
    if (protocol === 'legacy') { sayUi(`${action?.label ?? 'No crank panes'}. ${entering ? 'Previous or next chooses, confirm applies, Cancel leaves.' : ''}`); return }
    if (protocol !== 'strict-v1' || !navigationReadback.offer(w.__hnDigestNonce, menuTarget(p), action, text, native() ?? {})) {
      sayUi('Menu readback unavailable. Nothing applied.')
    }
  }
  const control = useRef<(action?: string, event?: NavigationConfirm) => void>(() => {})
  control.current = (action, event = { action }) => {
    const p = paneOf(selectedRef.current)
    const phase = stateRef.current.phase
    const nav = navigator.current
    if (action === 'navigation_confirm') {
      const selectedAction = actionsFor(p).find(a => a.id === nav.id)
      if (nav.open && settled(stateRef.current) &&
          currentPane(pendingPanes.current ?? panesRef.current, p) &&
          navigationReadback.take(event, w.__hnDigestNonce, menuTarget(p), selectedAction)) {
        closeMenu()
        selectedAction?.run()
      }
      return // Never falls through to Record, Stop or Send, even after a queued close/replacement.
    }
    if (action === 'menu') {
      if (!settled(stateRef.current)) { emitHost({ t: 'refused', reason: 'recording' }); return }
      emitHost({ t: 'menu_state', reason: 'open' }); setMenuOpen(true)
      announceChoice(p, nav.enter(actionsFor(p)), true)
      return
    }
    if (nav.open) {
      if (action === 'select_next' || action === 'select_prev') announceChoice(p, nav.move(actionsFor(p), action === 'select_next' ? 1 : -1))
      else if (protocol === 'legacy' && (action === 'toggle_record' || action === 'confirm')) {
        const acts = actionsFor(p); const act = acts.find(a => a.id === nav.id)
        if (!currentPane(pendingPanes.current ?? panesRef.current, p)) { sayUi('That pane changed. Cancel and select it again.'); return }
        closeMenu(); if (act) act.run(); else sayUi('That pane changed. Select it again.')
      }
      else if (action === 'cancel' || action === 'back') { closeMenu(); sayUi('Menu cancelled.') }
      return
    }
    if (action === 'select_next' || action === 'select_prev') {
      navigationReadback.invalidate()
      if (phase === 'recording') { emitHost({ t: 'refused', reason: 'recording' }); return }
      if (!settled(stateRef.current)) { sayUi('Confirm or cancel the crank first.'); return }
      const key = selectKey(panesRef.current, selectedRef.current, action === 'select_next' ? 1 : -1)
      if (key !== selectedRef.current) stopSummary()
      selectedRef.current = key; setSelected(key)
      const next = paneOf(key)
      if (next) emitHost({ t: 'selected', id: next.key, name: `${next.pmName}, ${next.tabName}` })
      return
    }
    if (action === 'toggle_record' || action === 'record' || action === 'confirm') {
      if (phase === 'confirm') void send()
      else if (phase === 'recording') { if (capture.current) native()?.stopCapture?.(capture.current) }
      else if (phase === 'readback') sayUi('Still reading back. Confirm after it finishes.')
      else if (phase === 'transcribing' || phase === 'sending') return
      else if (!p) emitHost({ t: 'refused', reason: 'no_agent' })
      else record(p)
      return
    }
    if (action === 'cancel' || action === 'back') {
      if (cancelCrank()) return
      if (summaryLoading.current || summaryKey) { stopSummary(); note('Summary stopped.') }
      return
    }
    if (action === 'stop') {
      closeMenu()
      // Backgrounded: a crank is never sent without its confirm, so a live one is discarded.
      cancelCrank(false)
      stopSummary()
    }
  }
  useEffect(() => {
    if (!available) return
    w.__hnControl = (event: NavigationConfirm) => control.current(event?.action, event)
    return () => { delete w.__hnControl }
  }, [available])

  const shown = useMemo(() => visiblePanes(panes, selected, host.maxItems), [panes, selected, host.maxItems])
  const label = (text: string) => clip(text, host.maxLabel)
  const touch = !host.driving
  if (!available) return <main style={S.main}><h1 style={S.h1}>Wingman</h1><p>Open Wingman in Holocene Auto.</p></main>
  return <main style={S.main} className={host.driving || host.noVideo ? 'still' : undefined}>
    <h1 style={S.h1}>Wingman</h1>
    <p aria-live="polite" style={S.message}>{host.noText ? '' : message}</p>
    {menuOpen && !host.noText && <p style={S.hint}>Choose Summary or Crank, then confirm. Cancel leaves.</p>}
    {loaded && !panes.length && <p style={S.hint}>No crank panes are running.</p>}
    <div style={{ ...S.grid, gridTemplateColumns: host.driving ? 'repeat(auto-fit, minmax(200px, 1fr))' : 'repeat(auto-fit, minmax(240px, 1fr))' }}>
      {shown.map(p => {
        const isSel = selected === p.key
        const mine = state.key === p.key
        return <section key={p.key} style={{ ...S.tile, borderColor: isSel ? '#4f8cff' : '#2a3140' }}
          onClick={() => { if (settled(stateRef.current) && !navigator.current.open) { if (p.key !== selectedRef.current) stopSummary(); selectedRef.current = p.key; setSelected(p.key) } }}>
          <div style={S.head}>
            <span style={{ ...S.avatar, background: p.color || '#4f8cff' }}>
              {p.avatar && !broken[p.key] ? <img src={p.avatar} alt="" style={S.img} onError={() => setBroken(old => ({ ...old, [p.key]: true }))} /> : (p.pmName || '?').charAt(0)}
            </span>
            <div style={{ minWidth: 0 }}>
              <strong style={S.name}>{label(p.pmName)}</strong>
              <div style={S.tab}>{label(p.tabName)}</div>
            </div>
            <span aria-label={p.busy ? 'busy' : 'idle'} style={{ marginLeft: 'auto', color: p.busy ? '#f4ae47' : '#60d394' }}>●</span>
          </div>
          {touch && <div>
            <button style={S.button} disabled={!settled(state) || !!summaryKey} onClick={() => void summary(p)}>{summaryKey === p.key ? 'Summarizing…' : 'Summary'}</button>
            <button style={S.button} disabled={!(settled(state) || (mine && state.phase === 'recording'))} onClick={() => record(p)}>{mine && state.phase === 'recording' ? 'Stop' : 'Crank'}</button>
          </div>}
          {mine && (state.phase === 'readback' || state.phase === 'confirm') && <div>
            {!host.noText && <p style={S.text}>“{state.text}”</p>}
            {touch && <>
              <button style={S.button} disabled={state.phase !== 'confirm'} onClick={() => void send()}>Send</button>
              <button style={{ ...S.button, background: '#3a4252' }} onClick={() => cancelCrank()}>Cancel</button>
            </>}
          </div>}
          {mine && state.phase === 'transcribing' && <p style={S.hint}>Transcribing…</p>}
          {mine && state.phase === 'sending' && <p style={S.hint}>Sending…</p>}
          {!host.noText && !host.driving && summaries[p.key] && <p style={S.text}>{summaries[p.key]}</p>}
        </section>
      })}
    </div>
  </main>
}

const S: Record<string, React.CSSProperties> = {
  main: { background: '#0b0f16', color: '#e6e6e6', minHeight: '100vh', padding: 20, fontFamily: 'system-ui, sans-serif', boxSizing: 'border-box' },
  h1: { margin: '0 0 8px', fontSize: 26 },
  message: { minHeight: 24, fontSize: 18, margin: '0 0 12px' },
  hint: { fontSize: 16, color: '#9aa4b2' },
  grid: { display: 'grid', gap: 16 },
  tile: { background: '#141a24', border: '2px solid #2a3140', borderRadius: 16, padding: 16 },
  head: { display: 'flex', alignItems: 'center', gap: 12 },
  avatar: { width: 56, height: 56, flex: '0 0 56px', borderRadius: '50%', display: 'grid', placeItems: 'center', overflow: 'hidden', fontWeight: 700, fontSize: 22 },
  img: { width: '100%', height: '100%', objectFit: 'cover' },
  name: { display: 'block', fontSize: 20, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  tab: { fontSize: 16, color: '#9aa4b2' },
  button: { minHeight: 52, padding: '10px 18px', borderRadius: 12, border: 0, background: '#4f8cff', color: 'white', fontSize: 18, margin: '10px 8px 0 0' },
  text: { fontSize: 17, lineHeight: 1.4 },
}
