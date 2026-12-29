"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Brand, ThemeToggle, useTheme } from "../hub/hub-app";
import { HubShell } from "../hub/hub-shell";
import { subscribeLiveStream, type StreamStatus } from "../hub/live-stream";
import { apiSearch, defaultFilters, filterSearch, matches, mergeRuns, parseFilters, pendingRuns, runFromFrame, stamp, wording, type Filters, type Run } from "./model";
import { LogTable } from "./log-table";
import { Inspector } from "./inspector";
import { Coverage, Summary, type Overview } from "./summary-coverage";

const statuses = ["waiting", "completed", "partial", "failed", "excluded", "gap", "rejected", "invalidated"];
const dispositions = ["matched", "no_match", "not_evaluated", "pending", "failed", "disabled"];
const partNames: Record<string, string> = { list: "The log", summary: "Totals and coverage", configured: "The configuration" };
const feed: Partial<Record<StreamStatus, string>> = { live: "Live", connecting: "Connecting…" };

async function readOverview(query: string): Promise<Overview> {
  const response = await fetch(`/api/modules/evaluations/overview?${query}`, { cache: "no-store" });
  if (!response.ok) throw new Error();
  return response.json();
}

export function EvaluationsApp() {
  const [theme, toggleTheme] = useTheme();
  const [filters, setFilters] = useState<Filters>(defaultFilters);
  const [applied, setApplied] = useState<Filters>();
  const [overview, setOverview] = useState<Overview>();
  const [rows, setRows] = useState<Run[]>([]);
  const [queue, setQueue] = useState<Run[]>([]);
  const [paused, setPaused] = useState(false);
  const [status, setStatus] = useState<StreamStatus>("connecting");
  const [last, setLast] = useState<string>();
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState<Run>();
  const [next, setNext] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const rowsRef = useRef<Run[]>([]), queueRef = useRef<Run[]>([]), pausedRef = useRef(false);
  const generation = useRef(0), pageQuery = useRef(""), paginated = useRef(false);
  // Until a fresh first page arrives, `since` holds what came in live meanwhile. `epoch` tells older pages which log they belong to.
  const since = useRef<Run[] | null>(null), stale = useRef(false), epoch = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const setVisible = (value: Run[]) => { rowsRef.current = value; setRows(value); };
  const setPending = (value: Run[]) => { queueRef.current = value; setQueue(value); };
  const accept = useCallback((incoming: Run[]) => {
    if (since.current) since.current = mergeRuns(since.current, incoming);
    if (pausedRef.current) setPending(pendingRuns(rowsRef.current, queueRef.current, incoming));
    else setVisible(mergeRuns(rowsRef.current, incoming));
  }, []);

  useEffect(() => {
    const sync = () => { const found = parseFilters(location.search); setFilters(found); setApplied(found); };
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  // Typing waits for a pause before it asks the server.
  useEffect(() => { const wait = setTimeout(() => setApplied(old => old && filterSearch(old) !== filterSearch(filters) ? filters : old), 350); return () => clearTimeout(wait); }, [filters]);
  const change = (key: keyof Filters, value: string) => {
    const updated = { ...filters, [key]: value };
    setFilters(updated);
    history.replaceState(null, "", `?${filterSearch(updated)}`);
  };

  const startOver = () => { since.current = []; stale.current = false; paginated.current = false; epoch.current++; };
  const reload = useCallback(async () => {
    if (!applied) return;
    const current = ++generation.current;
    // A fresh window each time, so "last hour" keeps moving. Older pages keep the query they started with.
    const query = apiSearch(applied);
    try {
      const data = await readOverview(query);
      if (current !== generation.current) return;
      setOverview(data); setError(false);
      if (!data.list) return;
      if (since.current) { setVisible(mergeRuns(since.current, data.list.evaluations)); setPending([]); since.current = null; }
      else accept(data.list.evaluations);
      if (!paginated.current) { setNext(data.list.next); pageQuery.current = query; }
    } catch { if (current === generation.current) setError(true); }
  }, [applied, accept]);
  useEffect(() => {
    setVisible([]); setPending([]); setNext(null); setOverview(undefined); startOver();
    void reload();
    return () => { generation.current++; };
  }, [reload]);
  useEffect(() => {
    const refresh = () => { timer.current ??= setTimeout(() => { timer.current = undefined; void reload(); }, 5000); };
    const stop = subscribeLiveStream({
      url: "/api/events/stream?type=bloodbank.evaluation.", events: ["ready", "reset", "bloodbank-event"],
      onStatus: value => { setStatus(value); if (value === "live") refresh(); },
      onEvent: (name, data) => {
        // The feed lost its place, so rows may be missing in the middle: read the log again, but not under a paused reader.
        if (name === "reset") { if (pausedRef.current) stale.current = true; else startOver(); void reload(); return; }
        if (name !== "bloodbank-event") return;
        setLast(new Date().toISOString());
        const run = runFromFrame(data);
        if (run) accept([run]);
        refresh();
      },
    });
    return () => { stop(); clearTimeout(timer.current); timer.current = undefined; };
  }, [reload, accept]);

  const loadMore = async () => {
    if (!next || loadingMore) return;
    const wanted = epoch.current;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams(pageQuery.current);
      params.set("before", next);
      const data = await readOverview(params.toString());
      if (wanted !== epoch.current) return;
      if (!data.list) throw new Error();
      // Older pages were asked for, so they show even while the live log is paused.
      setVisible(mergeRuns(rowsRef.current, data.list.evaluations));
      setPending(pendingRuns(rowsRef.current, [], queueRef.current));
      paginated.current = true; setNext(data.list.next); setError(false);
    } catch { setError(true); } finally { setLoadingMore(false); }
  };
  const togglePause = () => {
    if (pausedRef.current) { setVisible(mergeRuns(rowsRef.current, queueRef.current)); setPending([]); }
    pausedRef.current = !pausedRef.current;
    setPaused(pausedRef.current);
    if (stale.current && !pausedRef.current) { startOver(); void reload(); }
  };

  const shown = rows.filter(run => matches(run, filters));
  const waiting = queue.filter(run => matches(run, filters)).length;
  const state = overview?.list ? "ready" : overview || error ? "unavailable" : "loading";
  const known: Partial<Record<keyof Filters, string[]>> = {
    project: ["none", ...(overview?.summary?.projects ?? []).flatMap((p: { project_id: string | null }) => p.project_id ?? [])],
    cli: (overview?.summary?.coverage ?? []).flatMap((c: { cli: string | null }) => c.cli ?? []),
    bucket: (overview?.configured?.evaluators ?? []).flatMap(e => e.buckets.map((b: { id: string }) => b.id)),
  };
  return <div className="hub-root" data-theme={theme}>
    <HubShell current="evaluations"><Brand /><div className="hub-header-end"><ThemeToggle theme={theme} onToggle={toggleTheme} /></div></HubShell>
    <main className="hub-body ev-body" id="hub-content" tabIndex={-1}>
      <div className="hub-lede"><h1>Evaluations</h1>
        <p>Every finished turn that an automated evaluator handled, what it decided, and why. Open one to check it.</p>
        {error && <p role="alert">The latest data could not be loaded. What you see may be out of date.</p>}
        {overview?.errors?.map(e => <p role="alert" key={e.part}>{partNames[e.part] ?? e.part} cannot be read right now.</p>)}</div>
      <Summary summary={overview?.summary} />
      <section className="hub-panel"><header className="hub-panel-head"><h2>Log</h2><span className="hub-panel-count">{shown.length}</span>
        <span className="hub-panel-meta" role="status">{paused ? `Paused, ${waiting} new` : feed[status] ?? "Reconnecting…"}{last && `, last change ${stamp(last)}`}</span></header>
        <div className="ev-filters">
          <label>Time<select value={filters.window} onChange={e => change("window", e.target.value)}><option value="1h">Last hour</option><option value="24h">Last 24 hours</option><option value="7d">Last 7 days</option><option value="31d">Last 31 days</option></select></label>
          {([["project", "Project"], ["cli", "Agent"], ["bucket", "Bucket"]] as const).map(([key, label]) => <label key={key}>{label}
            <input list={`ev-${key}`} value={filters[key]} onChange={e => change(key, e.target.value)} placeholder="All" />
            <datalist id={`ev-${key}`}>{known[key]?.map(value => <option key={value} value={value} />)}</datalist></label>)}
          <label>Status<select value={filters.status} onChange={e => change("status", e.target.value)}><option value="">All</option>{statuses.map(s => <option value={s} key={s}>{wording(s)}</option>)}</select></label>
          <label>Bucket result<select value={filters.disposition} onChange={e => change("disposition", e.target.value)}><option value="">All</option>{dispositions.map(s => <option value={s} key={s}>{wording(s)}</option>)}</select></label>
          <div className="ev-actions"><button type="button" className="hub-btn" onClick={togglePause}>{paused ? "Resume" : "Pause"}</button><button type="button" className="hub-btn" onClick={() => void reload()}>Refresh</button></div>
        </div>
        <LogTable runs={shown} state={state} onSelect={setSelected} />
        {next && <div className="ev-more"><button type="button" className="hub-btn" onClick={() => void loadMore()} disabled={loadingMore}>{loadingMore ? "Loading…" : "Load older"}</button></div>}
      </section>
      <Coverage summary={overview?.summary} configured={overview?.configured} onProject={id => { change("project", id); document.getElementById("hub-content")?.scrollIntoView(); }} />
      <Inspector run={selected} onClose={() => setSelected(undefined)} onChanged={() => void reload()} />
    </main></div>;
}
