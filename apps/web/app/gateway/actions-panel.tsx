"use client";
import { useState } from 'react';
import type { GatewayPayload, Strategy } from './types';
import { runAction, type ActionReply, type ActionRequest } from './write-client';

const roles = ['orchestrator', 'subagent', 'fast'] as const;
function choices(s: Strategy | undefined, role: string) {
  return s?.roles.find(r => r.role === role)?.arms.map(a => a.label) ?? [];
}
function ResultSummary({ result }: { result: unknown }) {
  if (!result || typeof result !== 'object') return null;
  const data = result as { surfaces?: Array<{surface?: string; ok?: boolean; summary?: string}>; strategies?: Array<{strategy?: string; decisions?: Array<{role?: string; live?: string; arm?: string; why?: string}>}> };
  return <>{data.surfaces?.map((s, i) => <p key={i}>{s.surface ?? 'Unknown'} · {s.ok === true ? 'ok' : s.ok === false ? 'failed' : 'unknown'} · {s.summary ?? 'No summary'}</p>)}{data.strategies?.map((s, i) => <div key={i}><strong>{s.strategy}</strong>{s.decisions?.map((d, j) => <p key={j}>{d.role ?? 'Unknown'} · {d.live ?? 'unknown'} → {d.arm ?? 'unknown'} · {d.why ?? 'reason unknown'}</p>)}</div>)}</>;
}
export function ActionsPanel({ data, reload }: { data: GatewayPayload; reload: () => void }) {
  const names = data.overview?.known ?? data.overview?.strategies.map(s => s.name) ?? [];
  const strategies = data.overview?.strategies ?? [];
  const [action, setAction] = useState<ActionRequest['action']>('use');
  const [strategy, setStrategy] = useState('auto');
  const [surface, setSurface] = useState('all');
  const [desk, setDesk] = useState('');
  const [arms, setArms] = useState<Record<string,string>>({});
  const [reply, setReply] = useState<ActionReply>();
  const [previewBody, setPreviewBody] = useState<ActionRequest>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const reset = () => { setReply(undefined); setPreviewBody(undefined); setConfirm(false); setError(''); };
  const submit = async (mode: 'preview' | 'apply') => {
    const body: ActionRequest = mode === 'apply' && previewBody ? { ...previewBody, mode, previewId: reply?.previewId } : { action, mode, strategy, ...(action === 'use' ? { surface, ...(surface === 'hermes-fleet' && desk ? { desk } : {}) } : {}), ...(action === 'arm' ? { arms: Object.fromEntries(Object.entries(arms).filter(([, value]) => value)) } : {}) };
    setBusy(true); setError('');
    if (mode === 'preview') { setReply(undefined); setPreviewBody(undefined); setConfirm(false); }
    if (mode === 'apply') { setReply(undefined); setConfirm(false); }
    try { const result = await runAction(body); setReply(result); if (mode === 'preview' && result.ok && result.exitCode === 0 && result.previewId) setPreviewBody(body); else setPreviewBody(undefined); if (mode === 'apply') reload(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); if (mode === 'apply') reload(); }
    finally { setBusy(false); }
  };
  const desks = data.overview?.surfaces?.find(s => s.id === 'hermes-fleet')?.desks ?? [];
  return <section className="hub-panel gateway-section"><div className="hub-panel-head"><h2>Actions</h2></div><div className="gateway-body">
    <div className="gateway-form"><label>Action<select value={action} onChange={e => { setAction(e.target.value as typeof action); setStrategy(e.target.value === 'use' ? 'auto' : strategies[0]?.name ?? ''); reset(); }}><option value="use">Switch mode</option><option value="arm">Move arms</option><option value="sweep">Sweep</option></select></label>
    <label>{action === 'use' ? 'Mode' : 'Strategy'}<select value={strategy} onChange={e => { setStrategy(e.target.value); setArms({}); reset(); }}>{(action === 'use' ? [...new Set(['auto', ...names])] : strategies.map(s => s.name)).map(n => { const m = data.overview?.modes?.find(x => x.name === n); return <option key={n} value={n}>{action === 'use' && m ? `${m.mode} · ${m.implementation}` : n}</option>; })}</select></label>
    {action === 'use' ? <><label>Surface<select value={surface} onChange={e => { setSurface(e.target.value); setDesk(''); reset(); }}>{['all', 'claude-code', 'hermes-fleet', 'opencode', 'codex'].map(x => <option key={x}>{x}</option>)}</select></label><label>Desk<select disabled={surface !== 'hermes-fleet'} value={desk} onChange={e => { setDesk(e.target.value); reset(); }}><option value="">All desks</option>{desks.map(d => <option key={d.profile}>{d.profile}</option>)}</select></label></> : null}
    {action === 'arm' ? roles.map(role => <label key={role}>{role}<select value={arms[role] ?? ''} onChange={e => { setArms({...arms, [role]: e.target.value}); reset(); }}><option value="">Unchanged</option>{choices(strategies.find(s => s.name === strategy), role).map(x => <option key={x}>{x}</option>)}</select></label>) : null}
    </div><button className="hub-btn" disabled={busy || !strategy || (action === 'arm' && !Object.values(arms).some(Boolean))} onClick={() => void submit('preview')}>Preview</button>
    {error ? <p role="alert" className="gateway-error">{error}</p> : null}
    {reply ? <div className="gateway-preview"><p><strong>{reply.ok && reply.exitCode === 0 ? 'Preview ready' : 'Action failed'}</strong></p><code>{reply.command}</code><ResultSummary result={reply.result} /><details><summary>Result</summary><pre>{JSON.stringify(reply.result, null, 2)}</pre></details></div> : null}
    {previewBody && reply?.previewId ? <div className="gateway-confirm">{!confirm ? <button className="hub-btn" disabled={busy} onClick={() => setConfirm(true)}>Apply…</button> : <><p>Apply {action} for <strong>{strategy}</strong> {action === 'use' ? `on ${surface}${desk ? ` / ${desk}` : ''}` : ''}? Metered strategies spend paid tokens.</p><button className="hub-btn" disabled={busy} onClick={() => void submit('apply')}>Confirm apply</button> <button className="hub-btn" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button></>}</div> : null}
  </div></section>;
}
