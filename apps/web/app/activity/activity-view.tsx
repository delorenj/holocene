"use client";
import { useEffect, useRef, useState } from "react";
import { operatorSignIn, readGenesisPrivate } from "../operator-auth/operator-auth";
import { projectHref } from "../projects/review-model";
import { TimelineMarkers } from "./timeline-markers";
import { DensityChart } from "./density-chart";
import { dateLabel, densityBins, factTotals, failureClusters, position, recentRows, timeParts, windowTotals, type ActivityPayload, type Crank, type Mode, type Source, type Timeline, type Window } from "./model";
import { useRead } from "./use-read";
import "./activity.css";

export function ModeBadge({ mode }: { mode: Mode }) {
  return <span className="activity-mode" title={mode.state === "unavailable" ? mode.reason : `${mode.provenance}${mode.legacyAlias ? " · legacy steady" : ""} · commit ${mode.commit}`}>
    {mode.state === "unavailable" ? "Unavailable" : mode.mode[0].toUpperCase() + mode.mode.slice(1)}
    <small>{mode.state === "unavailable" ? mode.reason : mode.provenance === "default" ? "confirmed absent · default" : `declared${mode.legacyAlias ? " · steady alias" : ""}`}</small>
  </span>;
}
export function Sources({ sources }: { sources: Record<string, Source> }) {
  return <details className="activity-sources"><summary>Sources · {Object.entries(sources).map(([name, s]) => `${name}: ${s.state} (${dateLabel(s.snapshotAt)})`).join(" · ")}</summary>
    <ul>{Object.entries(sources).map(([name, s]) => <li key={name}><strong>{name}: {s.state}</strong> · observation {dateLabel(s.snapshotAt)}{s.ageSeconds !== undefined ? ` · ${s.ageSeconds}s old at response` : ""}{s.detail ? ` · ${s.detail}` : ""}</li>)}</ul>
    <p>Read availability does not prove continuous historical observation.</p>
  </details>;
}
export function CrankBadge({ crank, source }: { crank: Crank; source?: Source }) {
  return <span>{source?.state === "down" ? "Crank unavailable" : source?.state === "stale" ? (crank.open ? `Crank open · ${crank.bindings} binding(s) · last known` : "No open Crank in last-known inventory") : crank.open ? `Crank open · ${crank.bindings} binding(s)` : "No open Crank observed"}<small>Inventory {dateLabel(crank.observedAt ?? source?.snapshotAt)}{crank.lastCheckAt ? ` · check ${dateLabel(crank.lastCheckAt)} (not work)` : ""}</small></span>;
}
export function RecentProjects() {
  const read = useRead<ActivityPayload>("/api/modules/project-activity");
  const [lastGood, setLastGood] = useState<ActivityPayload>();
  useEffect(() => { if (read.data?.sources.events.state !== "down" && read.data?.sources.registry.state === "ok") setLastGood(read.data); }, [read.data]);
  const { retained, rows } = recentRows(read.data, lastGood);
  return <section className="activity-panel" aria-labelledby="recent-projects">
    <div className="activity-heading"><div><h1 id="recent-projects">Recent projects</h1><p>Actual work in the last 3 days, plus every confirmed open Crank. No PM required.</p></div><button onClick={read.reload}>Refresh projects</button></div>
    {read.failure !== undefined ? <p role="status" className="activity-warning">Project activity unavailable{read.data ? ` · last good read ${dateLabel(read.at)}` : ""}. Retry with Refresh projects.</p> : null}
    {!read.data && read.failure === undefined ? <p role="status">Reading project activity…</p> : null}
    {read.data ? <>
      {read.data.fixture ? <p className="activity-warning">{read.data.fixture}</p> : null}
      <p className="activity-caption">Projection {dateLabel(read.data.generatedAt)} · coverage {read.data.coverage.state}{read.data.coverage.capped ? " · capped" : ""}</p>
      <Sources sources={read.data.sources} />
      {retained ? <p className="activity-warning" role="status">Membership / work source unavailable. Rows retained from last good projection {dateLabel(retained.generatedAt)}; not current activity. Source states above describe this attempt.</p> : null}
      <ul className="activity-projects">{rows.map((p) => <li key={p.id} data-project-id={p.id}>
        <div><a className="activity-project-link" href={projectHref(p.id)}>{p.name}</a><small>{p.id}</small></div>
        <ModeBadge mode={p.mode} />
        <span>Last actual work<small>{p.lastWorkAt ? dateLabel(p.lastWorkAt) : "Unknown — no attributable work observed"}{p.work ? ` · ${p.work.facts} facts · ${p.work.basis}` : ""}</small></span>
        <CrankBadge crank={p.crank} source={read.data!.sources.crank} />
      </li>)}</ul>
      {!rows.length ? <p>{Object.values(read.data.sources).some((s) => s.state !== "ok") ? "No rows available from this degraded read; project membership may be incomplete." : "No projects with attributable 3-day work or an open Crank in this bounded read."}</p> : null}
      {read.data.unbound.length ? <details><summary>{read.data.unbound.length} attribution / identity diagnostics</summary><ul>{read.data.unbound.map((u, i) => <li key={i}>{u.source} · {u.name}: {u.reason}</li>)}</ul></details> : null}
    </> : null}
  </section>;
}
type SourceRecord = { projectId: string; id: string; type: string; at: string; actor: string; basis: string; kind: string; outcome: string; taskKey?: string; producer: string | null; source: string | null; cursor: number; collectedAt: string };
export function SourceInspector({ projectId, window, fact, clientId }: { projectId: string; window: Window; fact: { id: string }; clientId: string }) {
  const [token, setToken] = useState<string>();
  const [result, setResult] = useState<SourceRecord>();
  const [message, setMessage] = useState("");
  const button = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (token || !clientId || !button.current) return;
    const controller = new AbortController();
    void operatorSignIn(button.current, clientId, setToken, () => setMessage("Sign-in unavailable."), controller.signal).catch(() => { if (!controller.signal.aborted) setMessage("Sign-in unavailable."); });
    return () => controller.abort();
  }, [token, clientId]);
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    setResult(undefined); setMessage("Reading source…");
    const path = `/api/modules/project-activity/${projectId}/source/${window}/${fact.id}`;
    if (!/^[a-z0-9][a-z0-9._-]{0,99}$/.test(projectId) || !/^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/.test(fact.id)) { setMessage("Source identity unavailable."); return; }
    void readGenesisPrivate(path, token, controller.signal).then(async response => {
      if (!response.ok) throw Error("unavailable");
      const data = await response.json() as SourceRecord;
      if (data.projectId !== projectId || data.id !== fact.id) throw Error("mismatch");
      if (!controller.signal.aborted) { setResult(data); setMessage(""); }
    }).catch(() => { if (!controller.signal.aborted) { setResult(undefined); setMessage("Source unavailable, stale, partial or changed. Retry by selecting again."); } });
    return () => controller.abort();
  }, [token, projectId, window, fact.id]);
  return <section aria-label="Source record"><h4>Structured source record</h4><p>Recorded observation, not an independent delivery receipt or frozen history.</p>
    {!token ? <><p>{clientId ? "Sign in to inspect this source." : "Operator sign-in unavailable."}</p><div ref={button} /></> : <button type="button" onClick={() => { setToken(undefined); setResult(undefined); }}>Sign out</button>}
    {message ? <p role="status">{message}</p> : null}
    {result ? <dl><dt>Event ID</dt><dd>{result.id}</dd><dt>Event type</dt><dd>{result.type}</dd><dt>Event time</dt><dd>{dateLabel(result.at)}</dd><dt>Actor</dt><dd>{result.actor}</dd><dt>Attribution</dt><dd>{result.basis}</dd><dt>Kind / outcome</dt><dd>{result.kind} / {result.outcome}</dd>{result.taskKey ? <><dt>Work</dt><dd>{result.taskKey}</dd></> : null}<dt>Producer / source</dt><dd>{result.producer ?? "Unknown"} / {result.source ?? "Unknown"}</dd><dt>Collection cursor / time</dt><dd>{result.cursor} · {dateLabel(result.collectedAt)}</dd></dl> : null}
  </section>;
}
export function SourceDisclosure({ projectId, window, fact, clientId }: { projectId: string; window: Window; fact: { id: string }; clientId: string }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}><summary>Inspect source record</summary>{open ? <SourceInspector projectId={projectId} window={window} fact={fact} clientId={clientId} /> : null}</details>;
}
export function ProjectActivity({ projectId, operatorClientId = "" }: { projectId: string; operatorClientId?: string }) {
  const [window, setWindow] = useState<Window>("24h");
  const [selection, setSelection] = useState<{ resource: string; id: string }>();
  const resource = `${projectId}:${window}`;
  const selected = selection?.resource === resource ? selection.id : undefined;
  const setSelected = (id: string) => setSelection({ resource, id });
  const read = useRead<Timeline>(`/api/modules/project-activity/${encodeURIComponent(projectId)}/timeline?window=${window}`);
  const [lastGood, setLastGood] = useState<{ url: string; value: Timeline }>();
  useEffect(() => { if (read.data && read.data.sources.events.state !== "down") setLastGood({ url: resource, value: read.data }); }, [read.data, resource]);
  const retained = read.data?.sources.events.state === "down" && lastGood?.url === resource ? lastGood.value : undefined;
  const t = read.data && retained ? { ...read.data, work: retained.work, actors: retained.actors, lastWorkAt: retained.lastWorkAt } : read.data;
  const fact = t?.work.find((w) => w.id === selected);
  const totals = t ? windowTotals(t) : undefined;
  const clusters = t ? failureClusters(densityBins(t)) : [];
  const last = timeParts(t?.lastWorkAt);
  const crankDown = t?.sources.crank?.state === "down";
  return <section className="activity-panel activity-home" aria-labelledby="project-activity">
    <div className="activity-heading">
      <h2 id="project-activity">Project activity</h2>
      <div className="activity-controls">
        {t ? <span className={`activity-crank ${crankDown ? "is-down" : t.crank.open ? "is-open" : ""}`} title={`Crank inventory ${dateLabel(t.crank.observedAt ?? t.sources.crank?.snapshotAt)} (read-only; Holocene does not start or stop Crank)`}>
          <span className="activity-label">Crank</span><span className="activity-crank-dot" aria-hidden="true" />
          <span>{crankDown ? "Unavailable" : t.crank.open ? `Open · ${t.crank.bindings}` : "None open"}{t.sources.crank?.state === "stale" ? " · last known" : ""}</span>
        </span> : null}
        <div className="activity-windows" aria-label="Timeline window">{(["1h", "24h", "3d"] as const).map((w) => <button key={w} aria-pressed={window === w} onClick={() => { setSelection(undefined); setWindow(w); }}>{w}</button>)}</div>
        <button className="activity-refresh" onClick={read.reload}>↻ Refresh activity</button>
      </div>
    </div>
    {read.failure !== undefined ? <p role="status" className="activity-warning">Activity unavailable{t ? ` · last good read ${dateLabel(read.at)}` : ""}. Catalog and reviews remain independent.</p> : null}
    {!t && read.failure === undefined ? <p role="status">Reading {window} activity…</p> : null}
    {t && totals ? <>
      {t.fixture ? <p className="activity-warning">{t.fixture}</p> : null}
      {retained ? <p className="activity-warning" role="status">Work source unavailable. Facts retained from {dateLabel(retained.generatedAt)}; not current activity. Positions use this attempt's labelled axis, and all coverage is unknown.</p> : null}
      <div className="activity-stats">
        <div><span className="activity-label">Current state</span><ModeBadge mode={t.mode} /></div>
        <div><span className="activity-label">Last actual work</span>
          <strong className="activity-metric">{last ? last.time : "Unknown"}</strong>
          <small className="activity-mono">{last ? last.date : "No attributable work observed"}</small></div>
        <div><span className="activity-label">Explicit failures</span>
          <strong className={`activity-metric ${totals.failed ? "is-failed" : ""}`}>{totals.failed.toLocaleString()}</strong>
          <small>{totals.failed ? `Across ${clusters.length} cluster${clusters.length === 1 ? "" : "s"} in window` : `None in this ${window} window`}</small></div>
      </div>
      <div className="activity-density-head">
        <h3>Activity density</h3>
        <span className="activity-mono activity-range">{window === "1h" ? timeParts(t.axis.from)?.time : dateLabel(t.axis.from)} – Now · {totals.facts.toLocaleString()} work fact{totals.facts === 1 ? "" : "s"}</span>
        <span id="timeline-legend" className="activity-legend">
          <span><i className="activity-swatch is-cool" aria-hidden="true" />Work density</span>
          <span><i className="activity-swatch is-hot" aria-hidden="true" />Explicit-failure cluster</span>
          <span><i className="activity-swatch is-unknown" aria-hidden="true" />Unknown / unobserved</span>
        </span>
      </div>
      <DensityChart timeline={t} />
      <div className="activity-axis" aria-label={`Real time axis from ${dateLabel(t.axis.from)} to now ${dateLabel(t.axis.to)}`}><time>{dateLabel(t.axis.from)}</time><time>{dateLabel(new Date((Date.parse(t.axis.from) + Date.parse(t.axis.to)) / 2).toISOString())}</time><time>Now · {dateLabel(t.axis.to)}</time></div>
      <p className="activity-track-caption">Facts · ● work · × explicit failure · select one to inspect it. Silence is not a stall alarm.</p>
      <TimelineMarkers timeline={t} selected={selected} onSelect={setSelected} />
      <div className="activity-metadata-track" aria-label="Presence metadata timeline (not work)">{t.metadata.map((m, i) => { const x = position(m.at, t.axis); return x === undefined ? null : <span key={i} style={{ left: `clamp(12px, ${x}%, calc(100% - 12px))` }} title={`${m.kind} · ${dateLabel(m.at)} (not work)`} aria-label={`${m.kind} at ${dateLabel(m.at)}, not work`}>◇</span>; })}</div>
      <div className="activity-detail" data-selected-fact-id={fact?.id} aria-live="polite">{fact ? <><h3>{fact.outcome === "failed" ? "Explicit failure" : "Work fact"}</h3><dl><dt>Event ID</dt><dd>{fact.id}</dd><dt>When</dt><dd>{dateLabel(fact.at)}</dd><dt>Who</dt><dd>{fact.actor}</dd><dt>Evidence source</dt><dd>{fact.type}</dd><dt>Attribution</dt><dd>{fact.basis}</dd><dt>Kind / outcome</dt><dd>{fact.kind} / {fact.outcome}</dd>{fact.taskKey ? <><dt>Work</dt><dd>{fact.taskKey}</dd></> : null}</dl><p>Collection: {t.sources.events.state} · {dateLabel(t.sources.events.snapshotAt)} · {t.coverage.capped ? "partial" : t.coverage.state}</p><SourceDisclosure key={`${resource}:${fact.id}`} projectId={projectId} window={window} fact={fact} clientId={operatorClientId} /></> : <p>{selected ? "Selected fact is outside this bounded window/read; no replacement was selected." : "Select a marker to inspect its timestamp, actor and evidence source."}</p>}</div>
      <dl className="activity-facts-row">
        <div><dt className="activity-label">Window totals</dt><dd className="activity-mono">{totals.facts.toLocaleString()} facts · {totals.failed.toLocaleString()} failed{t.workCapped ? ` · ${t.work.length} shown` : ""}</dd></div>
        <div><dt className="activity-label">Observed actors</dt><dd>{t.actors.length ? t.actors.slice(0, 3).map((a) => `${a.actor} (${a.facts})`).join(" · ") : "None observed — not proof of inactivity"}{t.actors.length > 3 ? ` · +${t.actors.length - 3} more` : ""}</dd></div>
        <div><dt className="activity-label">Projection</dt><dd className="activity-mono">{timeParts(t.generatedAt)?.time ?? "Unknown"} · {t.coverage.state}{t.coverage.capped ? " · capped" : ""}</dd></div>
      </dl>
      <p className="activity-caption">Projection {dateLabel(t.generatedAt)} · {t.coverage.state}{t.coverage.capped ? " · capped / partial" : ""}{t.workCapped ? ` · ${t.work.length} markers for ${factTotals(t.work).facts} facts` : ""}</p>
      <Sources sources={t.sources} />
      <details className="activity-metadata"><summary>Presence / check metadata ({t.metadata.length}) — not work</summary><ul>{t.metadata.map((m, i) => <li key={i}>{dateLabel(m.at)} · {m.kind} · {m.detail}</li>)}</ul></details>
      <details><summary>{t.workCapped ? `${t.work.length} sampled of ${factTotals(t.work).facts} work facts (keyboard list)` : `All ${t.work.length} retained work facts (keyboard list)`}</summary><ul>{t.work.map((w) => <li key={w.id}><button onClick={() => setSelected(w.id)}>{dateLabel(w.at)} · {w.actor} · {w.kind} · {w.outcome}</button></li>)}</ul></details>
      <details><summary>Coverage and retention</summary><p>{t.coverage.detail ?? "Continuous observation is not proven."}</p><p>Queried from {dateLabel(t.coverage.queriedFrom)} · earliest collected {dateLabel(t.coverage.earliestCollectedAt)} · gap {dateLabel(t.coverage.historyGapAt)}</p><ul>{t.coverage.retention?.map((r, i) => <li key={i}>{r.types.join(", ")} retained from {dateLabel(r.from)}</li>)}</ul></details>
      <nav aria-label="Project work links">{t.project.boardUrl ? <a href={t.project.boardUrl}>Project board</a> : null}{t.workLinks.slice(0, 12).map((l) => <a key={l.href} href={l.href}>{l.key ?? "Work item"}</a>)}</nav>
    </> : null}
  </section>;
}
