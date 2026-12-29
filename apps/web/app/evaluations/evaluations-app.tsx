"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Brand, ThemeToggle, useTheme } from "../hub/hub-app";
import { HubShell } from "../hub/hub-shell";
import { subscribeLiveStream, type StreamStatus } from "../hub/live-stream";
import { apiSearch, defaultFilters, filterSearch, matches, mergeRuns, parseFilters, pendingRuns, runFromFrame, stamp, wording, type Filters, type Run } from "./model";
import { LogTable } from "./log-table";
import { Inspector } from "./inspector";
import { Coverage, Summary, type Overview } from "./summary-coverage";

export function EvaluationsApp() {
  const [theme, toggleTheme] = useTheme();
  const [filters, setFilters] = useState<Filters>(defaultFilters);
  const [overview, setOverview] = useState<Overview>();
  const [rows, setRows] = useState<Run[]>([]); const rowsRef = useRef<Run[]>([]);
  const [queue, setQueue] = useState<Run[]>([]); const queueRef = useRef<Run[]>([]);
  const [paused, setPaused] = useState(false); const pausedRef = useRef(false);
  const [status, setStatus] = useState<StreamStatus>("connecting"); const [detail, setDetail] = useState("");
  const [last, setLast] = useState<string>(); const [error, setError] = useState(false); const [selected, setSelected] = useState<Run>();
  const [next, setNext] = useState<string | null>(null); const [loadingMore, setLoadingMore] = useState(false);
  const queryRef = useRef(""); const generation = useRef(0); const paginated = useRef(false); const timer = useRef<ReturnType<typeof setTimeout>>();
  const setVisible = (value: Run[]) => { rowsRef.current = value; setRows(value); };
  const setPending = (value: Run[]) => { queueRef.current = value; setQueue(value); };
  const accept = useCallback((incoming: Run[]) => {
    if (pausedRef.current) setPending(pendingRuns(rowsRef.current, queueRef.current, incoming));
    else setVisible(mergeRuns(rowsRef.current, incoming));
  }, []);
  useEffect(() => { const sync = () => setFilters(parseFilters(location.search)); sync(); window.addEventListener("popstate", sync); return () => window.removeEventListener("popstate", sync); }, []);
  const change = (key: keyof Filters, value: string) => { const updated = { ...filters, [key]: value }; setFilters(updated); history.replaceState(null, "", `?${filterSearch(updated)}`); };
  const reload = useCallback(async (reset = false) => {
    const current = ++generation.current;
    const query = reset || !queryRef.current ? apiSearch(filters) : queryRef.current; queryRef.current = query;
    try {
      const response = await fetch(`/api/modules/evaluations/overview?${query}`, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const data = await response.json() as Overview;
      if (current !== generation.current) return;
      setOverview(data); setError(false);
      if (data.list) {
        if (reset && !pausedRef.current) setVisible(data.list.evaluations);
        else accept(data.list.evaluations);
        if (!paginated.current) setNext(data.list.next);
      }
    } catch { if (current === generation.current) setError(true); }
  }, [filters, accept]);
  useEffect(() => { setVisible([]); setPending([]); setNext(null); paginated.current = false; void reload(true); return () => { generation.current++; }; }, [reload]);
  useEffect(() => {
    const scheduleRefresh = () => { if (!timer.current) timer.current = setTimeout(() => { timer.current = undefined; void reload(); }, 5000); };
    const stop = subscribeLiveStream({ url: "/api/events/stream?type=bloodbank.evaluation.", events: ["ready", "reset", "bloodbank-event"], onStatus: (s, d) => { setStatus(s); setDetail(d ?? ""); if (s === "live") scheduleRefresh(); }, onEvent: (name, data) => {
      if (name === "reset") { void reload(); return; }
      if (name !== "bloodbank-event") return;
      setLast(new Date().toISOString()); const run = runFromFrame(data); if (run) accept([run]); scheduleRefresh();
    } });
    return () => { stop(); clearTimeout(timer.current); timer.current = undefined; };
  }, [reload, accept]);
  const loadMore = async () => {
    if (!next || loadingMore) return;
    const current = generation.current; setLoadingMore(true);
    try {
      const params = new URLSearchParams(queryRef.current); params.set("before", next);
      const response = await fetch(`/api/modules/evaluations/overview?${params}`, { cache: "no-store" });
      if (!response.ok) throw new Error(); const data = await response.json() as Overview;
      if (current !== generation.current) return;
      if (!data.list) throw new Error();
      // Historical pages are deliberately visible even while the live feed is paused.
      setVisible(mergeRuns(rowsRef.current, data.list.evaluations));
      paginated.current = true; setPending(pendingRuns(rowsRef.current, [], queueRef.current)); setNext(data.list.next); setError(false);
    } catch { setError(true); } finally { setLoadingMore(false); }
  };
  const togglePause = () => { if (pausedRef.current) { setVisible(mergeRuns(rowsRef.current, queueRef.current)); setPending([]); } pausedRef.current = !pausedRef.current; setPaused(pausedRef.current); };
  const shown = rows.filter(r => matches(r, filters));
  return <div className="hub-root" data-theme={theme}><HubShell current="evaluations"><Brand/><div className="hub-header-end"><span>{status}</span><ThemeToggle theme={theme} onToggle={toggleTheme}/></div></HubShell>
    <main className="hub-body ev-body" id="hub-content" tabIndex={-1}><div className="hub-lede"><h1>Evaluation journal</h1><p>Every recorded classifier cycle, including gaps and negative results.</p><p role="status">Feed: {status}{detail && ` · ${detail}`} · last event {stamp(last)}{paused && ` · paused, ${queue.length} cycles waiting`}</p>{error && <p role="alert">Some journal data could not be loaded. Previously received rows may be stale.</p>}{overview?.errors?.map((e, i) => <p role="status" key={i}>{e.part}: unavailable ({e.code})</p>)}</div>
      <div className="ev-filters"><label>Window<select value={filters.window} onChange={e => change("window", e.target.value)}><option value="1h">1 hour</option><option value="24h">24 hours</option><option value="7d">7 days</option><option value="31d">31 days</option></select></label>
        {([['project','Project'],['cli','Agent'],['bucket','Bucket']] as const).map(([k,l]) => <label key={k}>{l}<input value={filters[k]} onChange={e => change(k,e.target.value)} placeholder="All" /></label>)}
        <label>Status<select value={filters.status} onChange={e => change("status",e.target.value)}><option value="">All</option>{["waiting","completed","partial","failed","excluded","gap","rejected","invalidated"].map(s => <option value={s} key={s}>{wording(s)}</option>)}</select></label>
        <label>Bucket outcome<select value={filters.disposition} onChange={e => change("disposition",e.target.value)}><option value="">All</option>{["matched","no_match","not_evaluated","pending","failed","disabled"].map(s => <option value={s} key={s}>{wording(s)}</option>)}</select></label>
        <button className="hub-btn" onClick={togglePause}>{paused ? "Resume" : "Pause"}</button><button className="hub-btn" onClick={() => void reload()}>Refresh</button>
      </div>
      <Summary summary={overview?.summary}/><section><h2>Live log</h2><LogTable runs={shown} loading={!overview && !rows.length} onSelect={setSelected}/>{next && <button className="hub-btn ev-more" onClick={() => void loadMore()} disabled={loadingMore}>{loadingMore ? "Loading…" : "Load older evaluations"}</button>}</section>
      <Coverage summary={overview?.summary} configured={overview?.configured}/><Inspector run={selected} onClose={() => setSelected(undefined)} onChanged={() => void reload()}/>
    </main></div>;
}
