"use client";
import { useEffect, useRef, useState } from "react";
import { coverageSegments, dateLabel, factTotals, markerGroups, position, type Fact, type Timeline } from "./model";

export function TimelineMarkers({ timeline: t, selected, onSelect }: { timeline: Timeline; selected?: string; onSelect: (id: string) => void }) {
  const track = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // Store an immutable member ID, not a group index: polls and resizes can regroup.
  const [openMember, setOpenMember] = useState<string>();
  useEffect(() => {
    const node = track.current;
    if (!node) return;
    const measure = () => setWidth(node.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const groups = markerGroups(t.work, t.axis, width);
  const picker = groups.find((g) => g.facts.some((f) => f.id === openMember));
  const label = (w: Fact) => `${w.outcome === "failed" ? "Explicit failure" : "Work"}: ${w.kind}, ${w.actor}, ${dateLabel(w.at)}${w.represents && w.represents.facts > 1 ? ` (shown for ${w.represents.facts} facts here, ${w.represents.failed} explicit failures)` : ""}`;
  return <>
    <div ref={track} className="activity-track" aria-describedby="timeline-legend" aria-label="Work timeline">
      {coverageSegments(t.axis, t.coverage).map((s, i) => <span key={i} className={`activity-gap is-${s.state}`} style={{ left: `${s.left}%`, width: `${s.width}%` }} title={s.state === "quiet" ? "Observed interval: no additional work facts" : "Unknown / unobserved coverage"} />)}
      {groups.map((g) => {
        const totals = factTotals(g.facts);
        if (g.facts.length <= 3 && width > 0 && totals.facts === g.facts.length) return g.facts.map((w, lane) => <button key={w.id} data-fact-id={w.id} className={`activity-marker ${w.outcome === "failed" ? "is-failed" : ""}`} style={{ left: `${position(w.at, t.axis)}%`, top: `${12 + lane * 46}px` }} aria-label={label(w)} aria-pressed={selected === w.id} onClick={() => onSelect(w.id)}>{w.outcome === "failed" ? "×" : "●"}</button>);
        const failures = totals.failed;
        const open = !!openMember && g.facts.some((w) => w.id === openMember);
        return <span key={g.facts[0].id}>
          <span className="activity-cluster-range" aria-hidden="true" style={{ left: `${g.from}%`, width: `${g.to - g.from}%` }} />
          <button className={`activity-marker activity-cluster ${failures ? "is-failed" : ""}`} data-cluster-ids={JSON.stringify(g.facts.map((w) => w.id))} style={{ left: `${g.left}%`, top: "12px" }} aria-label={`${totals.facts} work facts, ${failures} explicit failures. Open fact picker. ${dateLabel(g.facts[0].at)} to ${dateLabel(g.facts.at(-1)!.at)}`} aria-expanded={open} aria-controls="activity-fact-picker" onClick={() => setOpenMember(open ? undefined : g.facts[0].id)}>{failures ? "× " : ""}{totals.facts}</button>
        </span>;
      })}
      <span className="activity-now" title={`Now at projection: ${t.axis.to}`} />
    </div>
    {picker ? <section id="activity-fact-picker" className="activity-picker" aria-label="Cluster fact picker">
      <h3>{picker.facts.length === factTotals(picker.facts).facts ? `${picker.facts.length} nearby work facts` : `${picker.facts.length} of ${factTotals(picker.facts).facts} nearby work facts shown`}</h3>
      <p>Grouped hit targets only; timestamps and the elapsed-time axis are unchanged. Choose an individual fact.</p>
      <button onClick={() => setOpenMember(undefined)}>Close fact picker</button>
      <ul>{picker.facts.map((w) => <li key={w.id}><button data-picker-fact-id={w.id} aria-pressed={selected === w.id} onClick={() => onSelect(w.id)}>{label(w)} · {w.outcome}</button></li>)}</ul>
    </section> : null}
  </>;
}
