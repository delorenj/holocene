"use client";
import { useEffect, useRef, useState } from "react";
import { Brand, ThemeToggle, useTheme } from "../hub/hub-app";
import { HubShell } from "../hub/hub-shell";
import { SourceStrip } from "../hub/ui";
import type { Source } from "../hub/types";
import type { StreamStatus } from "../hub/live-stream";
import { boardFreshness, buildBoard, emptyModel, needsPoolsRead, parsePools, type Pool } from "./board-model";
import { createBoardSync, subscribeBoard } from "./board-live";
import { Board } from "./board-view";

async function read(url: string, signal: AbortSignal): Promise<unknown> { const res = await fetch(url, { cache: "no-store", signal }); const body = await res.json().catch(() => ({})); if (!res.ok) throw new Error([body.code, body.detail ?? body.reason ?? `${res.status} ${res.statusText}`].filter(Boolean).join(": ")); return body; }
export function DeployHubApp() {
  const [theme, toggle] = useTheme(); const model = useRef(emptyModel()); const [version, setVersion] = useState(0); const [now, setNow] = useState(() => Date.now());
  const [load, setLoad] = useState<{ status: "loading" | "ok" | "error"; error?: string }>({ status: "loading" }); const [stream, setStream] = useState<{ status: StreamStatus; detail?: string }>({ status: "connecting" }); const [pools, setPools] = useState<Pool[]>([]); const [poolSource, setPoolSource] = useState<Source>({ name: "pools", value: "loading" }); const requested = useRef<number | null>(null);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  useEffect(() => { let alive = true; let frame: number | undefined; const bump = () => { if (frame === undefined) frame = requestAnimationFrame(() => { frame = undefined; if (alive) setVersion(v => v + 1); }); }; const sync = createBoardSync({ fetchSnapshot: signal => read("/api/modules/mobile-deploy-hub/status", signal), getModel: () => model.current, setModel: m => { model.current = m; }, onLoad: l => { if (alive) setLoad(l); }, bump, retryMs: 5000, after: (fn, ms) => setTimeout(fn, ms), cancelAfter: h => clearTimeout(h as ReturnType<typeof setTimeout>) }); const close = subscribeBoard({ onEvent: (name, data, id) => sync.event(name, data, id), onStatus: (status, detail) => { if (alive) setStream({ status, detail }); } }); void sync.read(); return () => { alive = false; close(); sync.dispose(); if (frame !== undefined) cancelAnimationFrame(frame); }; }, []);
  const rev = model.current.status?.registry.rev ?? null;
  useEffect(() => { if (!needsPoolsRead(rev, requested.current)) return; let alive = true; let timer: ReturnType<typeof setTimeout> | undefined; const ctl = new AbortController(); requested.current = rev; const fetchPools = async () => { try { const result = await read("/api/modules/mobile-deploy-hub/pools", ctl.signal) as { source?: Source }; if (!alive) return; setPools(parsePools(result)); setPoolSource(result.source ?? { name: "pools", value: "live" }); } catch (e) { if (!alive) return; setPoolSource({ name: "pools", value: "stale", down: true, detail: e instanceof Error ? e.message : String(e) }); timer = setTimeout(fetchPools, 5000); } }; void fetchPools(); return () => { alive = false; ctl.abort(); clearTimeout(timer); if (requested.current === rev) requested.current = null; }; }, [rev]);
  const data = model.current.status; const freshness = boardFreshness({ model: model.current, stream: stream.status, now }); void version;
  return <div className="hub-root" data-theme={theme}><HubShell current="mobile-deploy-hub"><Brand/><div className="hub-header-end"><SourceStrip sources={[model.current.source, poolSource, { name: "stream", value: stream.status, down: stream.status === "reconnecting", detail: stream.detail }]}/><ThemeToggle theme={theme} onToggle={toggle}/></div></HubShell><main className="hub-body" id="hub-content" role="main"><div className="mdh-heading"><p className="hub-label">System</p><h1>Deploy hub</h1><p className="hub-lede">Resources, holds and queues across the fleet.</p></div>{data ? <Board board={buildBoard(data, pools, now)} freshness={freshness} now={now}/> : <div className="hub-placeholder">{load.status === "error" ? `Hub unavailable: ${load.error}` : "Loading deploy hub…"}</div>}</main></div>;
}
