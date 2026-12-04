export type Source = { state: "ok" | "stale" | "down"; snapshotAt?: string; ageSeconds?: number; detail?: string };
export type Mode = { state: "ok"; mode: "develop" | "launch" | "polish" | "live"; provenance: "declared" | "default"; legacyAlias?: "steady"; commit: string } | { state: "unavailable"; reason: string; commit?: string };
export type Crank = { open: boolean; bindings: number; observedAt?: string; lastCheckAt?: string };
export type ActivityRow = { id: string; name: string; href: string; mode: Mode; lastWorkAt: string | null; work?: { facts: number; basis: string }; crank: Crank };
export type ActivityPayload = {
  generatedAt: string; fixture?: string; projects: ActivityRow[];
  unbound: { source: string; name: string; reason: string }[];
  sources: Record<string, Source>; coverage: Coverage;
};
export type Window = "1h" | "24h" | "3d";
export type Coverage = {
  state: "observed" | "incomplete" | "unavailable";
  intervals?: { from: string; to: string; state: "observed" | "unobserved" }[];
  capped: boolean; detail?: string; queriedFrom: string; earliestCollectedAt?: string; historyGapAt?: string;
  retention?: { types: string[]; from: string }[];
};
/** `represents`: on a sampled timeline, the exact totals of the slice this fact stands for. */
export type Fact = { id: string; at: string; type: string; kind: string; outcome: string; actor: string; basis: string; taskKey?: string; represents?: { facts: number; failed: number } };
export type Timeline = {
  project: { id: string; name: string; href: string; boardUrl?: string };
  window: Window; fixture?: string; axis: { from: string; to: string }; lastWorkAt: string | null;
  mode: Mode; crank: Crank; work: Fact[]; workCapped: boolean;
  buckets?: { at: string; facts: number; failed: number }[];
  metadata: { at: string; kind: string; detail: string }[];
  actors: { actor: string; facts: number; lastAt: string }[];
  coverage: Coverage; generatedAt: string; sources: Record<string, Source>;
  workLinks: { key?: string; href: string }[];
};

export function position(at: string, axis: Timeline["axis"]): number | undefined {
  const start = Date.parse(axis.from), end = Date.parse(axis.to), t = Date.parse(at);
  if (![start, end, t].every(Number.isFinite) || end <= start || t < start || t > end) return;
  return 100 * (t - start) / (end - start);
}
/** Gaps are quiet only where the source explicitly proves observation. Unspecified coverage stays unknown. */
export function coverageSegments(axis: Timeline["axis"], coverage: Coverage) {
  const start = Date.parse(axis.from), end = Date.parse(axis.to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  const intervals = (coverage.intervals ?? []).map((i) => ({ ...i, a: Math.max(start, Date.parse(i.from)), b: Math.min(end, Date.parse(i.to)) }))
    .filter((i) => Number.isFinite(i.a) && Number.isFinite(i.b) && i.a < i.b);
  const edges = [...new Set([start, end, ...intervals.flatMap((i) => [i.a, i.b])])].sort((a, b) => a - b);
  return edges.slice(0, -1).map((a, i) => {
    const b = edges[i + 1], covering = intervals.filter((v) => v.a <= a && v.b >= b);
    const observed = coverage.state !== "unavailable" && !coverage.capped && covering.length > 0 && covering.every((v) => v.state === "observed");
    return { left: 100 * (a - start) / (end - start), width: 100 * (b - a) / (end - start), state: observed ? "quiet" : "unknown" };
  });
}
export function agentsTab(search: string): "recent" | "hierarchy" | "focus" {
  const q = new URLSearchParams(search);
  if (q.has("focus") || q.get("agents") === "focus") return "focus";
  return q.get("agents") === "hierarchy" ? "hierarchy" : "recent";
}
export function recentRows(current?: ActivityPayload, lastGood?: ActivityPayload) {
  const retained = current && (current.sources.events.state === "down" || current.sources.registry.state !== "ok") ? lastGood : undefined;
  const latest = new Map(current?.projects.map((p) => [p.id, p]));
  const known = new Map(retained?.projects.map((p) => [p.id, p]));
  const rows = retained ? [...new Set([...known.keys(), ...latest.keys()])].map((id) => {
    const previous = known.get(id), present = latest.get(id);
    const row = present ?? previous!;
    return { ...row,
      ...(current?.sources.events.state === "down" && previous ? { lastWorkAt: previous.lastWorkAt, work: previous.work } : {}),
      mode: present?.mode ?? { state: "unavailable" as const, reason: "Current declaration unavailable; retained project membership." },
      crank: current?.sources.crank.state === "ok" ? present?.crank ?? { open: false, bindings: 0 } : row.crank
    };
  }).sort((a, b) => (Date.parse(b.lastWorkAt ?? "") || 0) - (Date.parse(a.lastWorkAt ?? "") || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) : current?.projects ?? [];
  return { retained, rows };
}
export type MarkerGroup = { facts: Fact[]; left: number; from: number; to: number };
/** Group intersecting 44px hit targets without moving the real-time axis or losing fact IDs. */
export function markerGroups(work: Fact[], axis: Timeline["axis"], width: number): MarkerGroup[] {
  // Before measurement, one conservative group avoids temporarily overlapping targets.
  const separation = Number.isFinite(width) && width > 0 ? 48 * 100 / width : Infinity;
  const points = work.flatMap((fact) => { const x = position(fact.at, axis); return x === undefined ? [] : [{ fact, x }]; })
    .sort((a, b) => a.x - b.x || (a.fact.id < b.fact.id ? -1 : a.fact.id > b.fact.id ? 1 : 0));
  const groups: MarkerGroup[] = [];
  for (const { fact, x } of points) {
    const last = groups.at(-1);
    if (last && x - last.to < separation) { last.facts.push(fact); last.to = x; last.left = (last.from + x) / 2; }
    else groups.push({ facts: [fact], left: x, from: x, to: x });
  }
  return groups;
}
/** Exact work and failure counts behind shown facts: a sampled fact counts for its whole slice. */
export function factTotals(facts: Fact[]) {
  return facts.reduce((t, f) => ({
    facts: t.facts + (f.represents?.facts ?? 1),
    failed: t.failed + (f.represents?.failed ?? (f.outcome === "failed" ? 1 : 0))
  }), { facts: 0, failed: 0 });
}
export const dateLabel = (at?: string | null) => at && Number.isFinite(Date.parse(at)) ? new Date(at).toLocaleString() : "Unknown timestamp";

// ---------------------------------------------------------------- HOLOC-89 density view (Stitch "Project Activity")
// Every number here is derived from the timeline payload: the server's exact per-slice buckets when present,
// otherwise the shown facts (each counting for its whole slice). Nothing is estimated or interpolated into a count.

export type Bin = { facts: number; failed: number };
/** The window's exact totals: buckets are exact over every in-window fact, sampled or not (HOLOC-81). */
export function windowTotals(t: Pick<Timeline, "buckets" | "work">): Bin {
  if (t.buckets?.length) return t.buckets.reduce((s, b) => ({ facts: s.facts + b.facts, failed: s.failed + b.failed }), { facts: 0, failed: 0 });
  return factTotals(t.work);
}
/** Fold the window into `n` equal time bins. Points outside the axis are dropped, never clamped onto an edge. */
export function densityBins(t: Pick<Timeline, "buckets" | "work" | "axis">, n = 96): Bin[] {
  const bins = Array.from({ length: n }, () => ({ facts: 0, failed: 0 }));
  const points = t.buckets?.length ? t.buckets : t.work.map((f) => ({ at: f.at, facts: f.represents?.facts ?? 1, failed: f.represents?.failed ?? (f.outcome === "failed" ? 1 : 0) }));
  for (const p of points) {
    const x = position(p.at, t.axis);
    if (x === undefined) continue;
    const i = Math.min(n - 1, Math.floor(x / 100 * n));
    bins[i].facts += p.facts; bins[i].failed += p.failed;
  }
  return bins;
}
/** A light Gaussian blur for the curve's shape only; counts and markers always use the raw bins. */
export function smooth(values: number[], radius = 2): number[] {
  if (radius <= 0) return [...values];
  const weights = Array.from({ length: radius * 2 + 1 }, (_, k) => Math.exp(-((k - radius) ** 2) / (2 * (radius / 2 + 0.5) ** 2)));
  return values.map((_, i) => {
    let sum = 0, weight = 0;
    weights.forEach((w, k) => { const j = i + k - radius; if (j >= 0 && j < values.length) { sum += values[j] * w; weight += w; } });
    return weight ? sum / weight : 0;
  });
}
/** A closed area path (and its ridge) through bin centres, as smooth cubic segments. Empty input is a flat baseline. */
export function densityPath(values: number[], width: number, height: number, top = 8): { area: string; ridge: string } {
  const max = Math.max(0, ...values);
  const base = height;
  const pts = values.map((v, i) => [values.length > 1 ? (i / (values.length - 1)) * width : width / 2, max > 0 ? base - (v / max) * (base - top) : base] as const);
  if (!pts.length) return { area: `M 0 ${base} L ${width} ${base} Z`, ridge: `M 0 ${base} L ${width} ${base}` };
  const f = (n: number) => Math.round(n * 10) / 10;
  let ridge = `M ${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    // Catmull-Rom to Bezier, y clamped to the plot so the curve never overshoots below the baseline.
    const c1y = Math.min(base, p1[1] + (p2[1] - p0[1]) / 6), c2y = Math.min(base, p2[1] - (p3[1] - p1[1]) / 6);
    ridge += ` C ${f(p1[0] + (p2[0] - p0[0]) / 6)} ${f(c1y)}, ${f(p2[0] - (p3[0] - p1[0]) / 6)} ${f(c2y)}, ${f(p2[0])} ${f(p2[1])}`;
  }
  return { area: `M 0 ${base} L ${f(pts[0][0])} ${f(pts[0][1])}${ridge.slice(ridge.indexOf(" C") >= 0 ? ridge.indexOf(" C") : ridge.length)} L ${width} ${base} Z`, ridge };
}
export type FailureCluster = { from: number; to: number; at: number; failed: number; facts: number };
/** Runs of bins holding explicit failures, merged across gaps of at most `gap` empty-of-failure bins. */
export function failureClusters(bins: Bin[], gap = 1): FailureCluster[] {
  const out: FailureCluster[] = [];
  let quiet = Infinity;
  bins.forEach((b, i) => {
    if (!b.failed) { quiet++; return; }
    const last = out.at(-1);
    if (last && quiet <= gap) { last.to = i; last.failed += b.failed; last.facts += b.facts; }
    else out.push({ from: i, to: i, at: i, failed: b.failed, facts: b.facts });
    quiet = 0;
  });
  // Mark each cluster at its heaviest bin, positioned as a percentage of the axis at that bin's centre.
  return out.map((c) => {
    let at = c.from;
    for (let i = c.from; i <= c.to; i++) if (bins[i].failed > bins[at].failed) at = i;
    const pct = (i: number) => 100 * (i + 0.5) / bins.length;
    return { ...c, from: pct(c.from), to: pct(c.to), at: pct(at) };
  });
}
/** Short local time and date parts for the headline stats; unknown stays labelled, never a fabricated time. */
export function timeParts(at?: string | null): { time: string; date: string } | undefined {
  const ms = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(ms)) return;
  const d = new Date(ms);
  return { time: d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), date: d.toLocaleDateString() };
}
