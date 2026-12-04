"use client";
// HOLOC-89: the Stitch "Activity density" plot, drawn from the timeline's exact buckets. Cool spectrum = work
// density; hot markers = explicit-failure clusters (the design's prompt markers, bound to a fact we actually have).
import { useId } from "react";
import { coverageSegments, dateLabel, densityBins, densityPath, failureClusters, smooth, type Timeline } from "./model";

const W = 960, H = 168, TOP = 22;

export function DensityChart({ timeline: t, bins: n = 96 }: { timeline: Timeline; bins?: number }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const bins = densityBins(t, n);
  // Square-root height keeps a quiet stretch visible beside one large burst; counts never use this shape.
  const shape = smooth(bins.map((b) => Math.sqrt(b.facts)), 2);
  const { area, ridge } = densityPath(shape, W, H, TOP);
  const clusters = failureClusters(bins);
  const max = Math.max(0, ...shape);
  const yAt = (pct: number) => {
    const i = Math.min(n - 1, Math.max(0, Math.floor(pct / 100 * n)));
    return max > 0 ? H - (shape[i] / max) * (H - TOP) : H;
  };
  const total = bins.reduce((s, b) => s + b.facts, 0);
  const span = (Date.parse(t.axis.to) - Date.parse(t.axis.from)) / n;
  const binLabel = (pct: number) => dateLabel(new Date(Date.parse(t.axis.from) + (pct / 100) * n * span).toISOString());
  return <div className="activity-density">
    <svg viewBox={`0 0 ${W} ${H + 2}`} role="img"
      aria-label={total ? `Work density from ${dateLabel(t.axis.from)} to ${dateLabel(t.axis.to)}: ${total} work facts, ${clusters.length} explicit-failure cluster(s)` : `No attributable work facts between ${dateLabel(t.axis.from)} and ${dateLabel(t.axis.to)}`}>
      <defs>
        <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#2563eb" stopOpacity="0.85" />
          <stop offset="55%" stopColor="#38bdf8" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.12" />
        </linearGradient>
        <linearGradient id={`${id}-ridge`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#0284c7" />
          <stop offset="60%" stopColor="#2563eb" />
          <stop offset="100%" stopColor="#312e81" />
        </linearGradient>
        <linearGradient id={`${id}-hot`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ef4444" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#f97316" stopOpacity="0.04" />
        </linearGradient>
        <pattern id={`${id}-hatch`} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(135)">
          <line x1="0" y1="0" x2="0" y2="8" className="activity-density-hatch" strokeWidth="2" />
        </pattern>
      </defs>
      {coverageSegments(t.axis, t.coverage).filter((s) => s.state === "unknown").map((s, i) =>
        <rect key={i} x={s.left / 100 * W} y={0} width={s.width / 100 * W} height={H} fill={`url(#${id}-hatch)`} className="activity-density-unknown" />)}
      <line x1="0" y1={TOP + (H - TOP) / 3} x2={W} y2={TOP + (H - TOP) / 3} className="activity-density-rule" />
      <line x1="0" y1={TOP + 2 * (H - TOP) / 3} x2={W} y2={TOP + 2 * (H - TOP) / 3} className="activity-density-rule" />
      {clusters.map((c, i) => <rect key={`hot-${i}`} x={(c.from / 100) * W - W / n / 2} y={TOP} width={Math.max(W / n, ((c.to - c.from) / 100) * W + W / n)} height={H - TOP} fill={`url(#${id}-hot)`} />)}
      <path d={area} fill={`url(#${id}-fill)`} />
      <path d={ridge} fill="none" stroke={`url(#${id}-ridge)`} strokeWidth="2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      {clusters.map((c, i) => {
        const x = (c.at / 100) * W;
        return <g key={`m-${i}`} className="activity-density-failure">
          <title>{`${c.failed} explicit failure(s) among ${c.facts} work facts, ${binLabel(c.from)} to ${binLabel(c.to)}`}</title>
          <line x1={x} y1={14} x2={x} y2={H} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
          <rect x={x - 6} y={4} width={12} height={12} rx={2} />
          <circle cx={x} cy={yAt(c.at)} r={4.5} />
        </g>;
      })}
      <line x1="0" y1={H} x2={W} y2={H} className="activity-density-base" />
      <line x1={W - 1} y1={0} x2={W - 1} y2={H} className="activity-density-now" />
    </svg>
  </div>;
}
