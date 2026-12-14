"use client";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { acceptsContext, freshness } from "./roster-model";
import { operatorSignIn, readGenesisPrivate } from "../operator-auth/operator-auth";
import type { GenesisEvent, CollectionSource } from "./types";
import type { StreamStatus } from "./stream";

type Activity = { health: string; last_active: string | null; messages_7d: number | null; replies_7d: number | null; friction_open: number | null; approvals_waiting: number | null; escalations_open: number | null };
type Client = { id: string; name: string; kind: string | null; employee: string | null; planner: string | null; tone: string | null; detail: string | null; capability: string | null; activity: Activity | null };
type Roster = { clients: Client[]; checked: string | null; fetched_at: string; overview: string; overview_error: string | null; counts: { needs: number; friction_open: number; friction_high: number; fleet_issues: number } | null; fleet_issues: Array<{ area: string; count: number; spread: number; latest: string | null }> };
type Part = { state: string; data: Record<string, unknown> | null };
type Context = { client_id: string; fetched_at: string; parts: Record<string, Part> };
type Load<T> = { data?: T; error?: string; loading: boolean };

async function read<T>(url: string, token: string, signal: AbortSignal): Promise<T> {
  const res = await readGenesisPrivate(url, token, signal);
  if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? "unauthorized" : "unavailable");
  return res.json() as Promise<T>;
}
const text = (v: unknown) => typeof v === "string" && v ? v : "unknown";
const items = (v: unknown): Record<string, unknown>[] => Array.isArray(v) ? v as Record<string, unknown>[] : [];
const stamp = (s: string | null | undefined) => s && Number.isFinite(Date.parse(s)) ? new Date(s).toLocaleString() : "unknown";

type EventWindow = { collector: CollectionSource; generatedAt: string; stream: StreamStatus; poll: "unavailable" | "error" | "ok" };
type RosterProps = { events?: GenesisEvent[]; eventWindow?: EventWindow };
export function GenesisRoster(props: RosterProps) {
  const [token, setToken] = useState<string>();
  const [error, setError] = useState(false);
  const button = useRef<HTMLDivElement>(null);
  const clientId = process.env.NEXT_PUBLIC_HOLOCENE_AUTO_GOOGLE_AUDIENCE ?? "";
  useEffect(() => {
    if (token || !clientId || !button.current) return;
    const controller = new AbortController();
    void operatorSignIn(button.current, clientId, setToken, () => setError(true), controller.signal).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [token, clientId]);
  return <>{token ? <><button type="button" className="hub-btn gn-btn" onClick={() => setToken(undefined)}>Sign out of private reads</button><GenesisRosterContent {...props} token={token} /></> : <section className="gn-section"><h2>Genesis clients</h2><p>{clientId ? "Sign in to read the private client roster." : "Operator sign-in is unavailable: Google client ID is not configured."}</p>{error && <p role="alert">Sign-in unavailable. Reload to retry.</p>}<div ref={button} /></section>}</>;
}
export function GenesisRosterContent({ events, eventWindow, token }: RosterProps & { token: string }) {
  const [roster, setRoster] = useState<Load<Roster>>({ loading: true });
  const [selected, setSelected] = useState<string>();
  const [context, setContext] = useState<Load<Context>>({ loading: false });
  const [query, setQuery] = useState("");
  const [reload, setReload] = useState(0);
  const [contextReload, setContextReload] = useState(0);
  const [clock, setClock] = useState(() => Date.now());
  const backRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const clientButtons = useRef(new Map<string, HTMLButtonElement>());
  const focusIntent = useRef<{ target: "detail" } | { target: "client"; id: string } | null>(null);
  useLayoutEffect(() => {
    const intent = focusIntent.current;
    if (!intent) return;
    focusIntent.current = null;
    if (intent.target === "detail") backRef.current?.focus();
    else (clientButtons.current.get(intent.id) ?? searchRef.current)?.focus();
  }, [selected]);
  useEffect(() => { const timer = setInterval(() => setClock(Date.now()), 15_000); return () => clearInterval(timer); }, []);
  useEffect(() => {
    const controller = new AbortController(); let active = true;
    setRoster(s => ({ ...s, loading: true, error: undefined }));
    void read<Roster>("/api/modules/genesis/roster", token, controller.signal).then(data => { if (active) { setClock(Date.now()); setRoster({ data, loading: false }); } }, error => { if (active) setRoster(s => ({ ...s, loading: false, error: error.message })); });
    return () => { active = false; controller.abort(); };
  }, [reload, token]);
  useEffect(() => {
    if (!selected) { setContext({ loading: false }); return; }
    const controller = new AbortController(); let active = true;
    setContext({ loading: true });
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(selected)) { setContext({ loading: false, error: "invalid client" }); return; }
    void read<Context>(`/api/modules/genesis/clients/${selected}/context`, token, controller.signal).then(data => {
      if (acceptsContext(selected, data.client_id, active)) { setClock(Date.now()); setContext({ data, loading: false }); }
      else if (active) setContext({ loading: false, error: "invalid response" });
    }, error => { if (active) setContext({ loading: false, error: error.message }); });
    return () => { active = false; controller.abort(); };
  }, [selected, contextReload, token]);
  const clients = roster.data?.clients ?? [];
  const shown = clients.filter(c => `${c.name} ${c.id} ${c.kind ?? ""}`.toLowerCase().includes(query.toLowerCase().trim()));
  const client = clients.find(c => c.id === selected);
  const parts = context.data && context.data.client_id === selected ? context.data.parts : undefined;
  const selectedEvents = events?.filter(e => e.client_id === selected);
  return <section className="gn-section" aria-labelledby="gn-roster-title">
    <div className="gn-timeline-head"><h2 className="gn-head" id="gn-roster-title"><span className="hub-label">Genesis clients</span><span className="gn-count">{roster.data ? clients.length : "—"}</span></h2>
      <button type="button" className="hub-btn gn-btn" disabled={roster.loading} onClick={() => setReload(n => n + 1)}>Refresh roster</button></div>
    <p className="gn-status">Genesis inventory fetch: {freshness(roster.data?.fetched_at, clock, !!roster.error)} · {stamp(roster.data?.fetched_at)}. Owner overview: {freshness(roster.data?.checked ?? undefined, clock, !!roster.data?.overview_error)} · checked {stamp(roster.data?.checked)} · {roster.data?.overview ?? "unknown"}. Activity is not readiness; quiet is not an outage.</p>
    {roster.data?.counts && <p className="gn-status">Owner overview: {roster.data.counts.needs} needs · {roster.data.counts.friction_open} open friction · {roster.data.counts.friction_high} high · {roster.data.counts.fleet_issues} fleet issues.</p>}
    {roster.data?.fleet_issues?.length ? <ul className="gn-context-list">{roster.data.fleet_issues.map(i => <li key={i.area}>{i.area}: {i.count} reports across {i.spread} clients · latest {stamp(i.latest)}</li>)}</ul> : null}
    {roster.loading && <p role="status">Reading roster…</p>}
    {roster.error && <p role="alert">Roster {roster.error}; {roster.data ? "showing a stale last read." : "try Refresh roster."}</p>}
    {roster.data?.overview_error && <p role="status">Overview {roster.data.overview_error}; activity is unknown.</p>}
    <div className={`gn-roster ${selected ? "has-selection" : ""}`}>
      <div className="gn-roster-list">
        <label htmlFor="gn-roster-search">Search clients</label><input ref={searchRef} id="gn-roster-search" type="search" value={query} onChange={e => setQuery(e.target.value)} />
        {roster.data && !shown.length && <p className="gn-empty">{clients.length ? "No clients match." : "No clients in inventory."}</p>}
        <ul>{shown.map(c => <li key={c.id}><button ref={node => { if (node) clientButtons.current.set(c.id, node); else clientButtons.current.delete(c.id); }} type="button" aria-pressed={selected === c.id} onClick={() => { if (selected === c.id) return; focusIntent.current = { target: "detail" }; setSelected(c.id); }}><strong>{c.name}</strong><span>{c.kind ?? "unknown"} · {c.activity?.health ?? "activity unknown"}</span></button></li>)}</ul>
      </div>
      <div className="gn-roster-detail">
        {selected ? <><button ref={backRef} type="button" className="hub-btn gn-btn" onClick={() => { focusIntent.current = { target: "client", id: selected }; setSelected(undefined); }}>Back to clients</button>
          <h3>{client?.name ?? "Client no longer in roster"}</h3><p className="gn-status">{selected}</p>
          {client && <><dl className="gn-fields"><dt>Kind</dt><dd>{text(client.kind)}</dd><dt>Employee</dt><dd>{text(client.employee)}</dd><dt>Planner</dt><dd>{text(client.planner)}</dd><dt>Activity</dt><dd>{client.activity?.health ?? "unknown"} · last client message {stamp(client.activity?.last_active)}</dd><dt>Last 7 days</dt><dd>{client.activity?.messages_7d ?? "unknown"} messages · {client.activity?.replies_7d ?? "unknown"} replies</dd><dt>Open</dt><dd>{client.activity?.friction_open ?? "unknown"} friction · {client.activity?.approvals_waiting ?? "unknown"} approvals · {client.activity?.escalations_open ?? "unknown"} escalations</dd></dl></>}
          <section className="gn-context"><h4>Bloodbank events</h4><p>Selected client only, from the recent shared collection window; unattributed events are not included and history may be incomplete.</p>
            {eventWindow ? <p>Collector at snapshot: {eventWindow.collector.state}{eventWindow.collector.catchingUp ? " (catching up)" : ""} · snapshot {freshness(eventWindow.generatedAt, clock, eventWindow.stream !== "live" && eventWindow.poll !== "ok")} · generated {stamp(eventWindow.generatedAt)} · stream {eventWindow.stream} · poll {eventWindow.poll}.</p> : <p>Collection status unavailable.</p>}
            {!selectedEvents ? <p>Collection window unavailable.</p> : selectedEvents.length ? <ul className="gn-context-list">{selectedEvents.map(e => <li key={e.id}>{e.type} · {stamp(e.time ?? e.collected_at)}{e.summary ? ` · ${e.summary}` : ""}</li>)}</ul> : <p>No attributed events in this window.</p>}</section>
          <button type="button" className="hub-btn gn-btn" disabled={context.loading} onClick={() => setContextReload(n => n + 1)}>Refresh context</button>
          {context.loading && <p role="status">Reading client context…</p>}{context.error && <p role="alert">Context {context.error}. Use Refresh context to retry.</p>}
          {parts && <><p className="gn-status">Genesis stored context · {freshness(context.data?.fetched_at, clock, !!context.error)} · fetched {stamp(context.data?.fetched_at)}. Histories are bounded, not complete.</p>
            {Object.entries(parts).map(([name, part]) => <section key={name} className="gn-context"><h4>{name}</h4>{part.state !== "available" ? <p>{part.state}</p> : <ContextPart name={name} data={part.data ?? {}} />}</section>)}</>}
        </> : <p className="gn-empty">Select a client to see configuration, activity and conversation.</p>}
      </div>
    </div>
  </section>;
}
function ContextPart({ name, data }: { name: string; data: Record<string, unknown> }) {
  if (name === "guidance") return <p>Tone: {text(data.tone)} · detail: {text(data.detail)} · capability: {text(data.capability)}</p>;
  if (name === "digest") return <><p>{data.stale ? "Stale stored digest" : "Stored digest"} · {stamp(text(data.created))}</p><p className="gn-detail">{typeof data.body === "string" ? data.body : "No stored digest."}</p></>;
  if (name === "walkthrough") {
    const steps = items(data.steps);
    return <><p>Charter version: {typeof data.charter_version === "number" ? data.charter_version : "none recorded"}. Answer and charter contents are not displayed.</p>{steps.length ? <ul className="gn-context-list">{steps.map((step, index) => <li key={`${text(step.id)}-${index}`}>{text(step.title)} · {step.answered ? "answered" : "unanswered"}</li>)}</ul> : <p>No walkthrough steps recorded.</p>}</>;
  }
  const key = name === "chat" ? "messages" : name === "setup" ? "outcomes" : name === "friction" ? "items" : "steps";
  const rows = items(data[key]);
  if (!rows.length) return <p>No {name} recorded.</p>;
  return <ul className="gn-context-list">{rows.map((row, index) => <li key={`${text(row.id)}-${index}`}>
    {name === "chat" ? <><strong>{text(row.role)}</strong> · {stamp(text(row.created))}<p className="gn-detail">{text(row.content)}</p></> : name === "setup" ? <>{text(row.card)} · {text(row.outcome)} · {text(row.code)} · {stamp(text(row.at))}</> : name === "walkthrough" ? <>{text(row.title)} · {row.answered ? "answered" : "unanswered"}</> : <>{text(row.area)} · {text(row.kind)} · {text(row.priority)} · {text(row.status)} · {stamp(text(row.created))}</>}
  </li>)}</ul>;
}
