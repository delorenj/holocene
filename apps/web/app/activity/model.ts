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
