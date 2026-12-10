import type { Source } from "../hub/types";
import { readModule } from "./board-read";

// Story 16.5: the history and capacity panel. Every number here is the hub's (GET /capacity, GET /utilisation through the
// module); this file only reads the module's answers defensively and formats units. It never estimates (AD-54).

export const WINDOWS = [1, 7, 14, 30] as const;
export const DEFAULT_WINDOW = 14;
const PREFIX = "/api/modules/mobile-deploy-hub/";
export const windowUrls = (days: number) => ({
  capacity: `${PREFIX}capacity?window=${days}`,
  utilisation: `${PREFIX}utilisation?window=${days}`,
});

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const objs = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((x) => x !== null && typeof x === "object" && !Array.isArray(x)) as Obj[] : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export type Range = { lo: number; hi: number } | null;
const range = (v: unknown): Range => {
  const r = obj(v);
  const lo = num(r.lo), hi = num(r.hi);
  return lo === null || hi === null ? null : { lo, hi };
};
export type ReplaySide = { waitMeanMs: Range; waitP95Ms: Range; abandoned: Range; transient: boolean };
const replaySide = (v: unknown): ReplaySide => {
  const r = obj(v);
  return { waitMeanMs: range(r.wait_mean_ms), waitP95Ms: range(r.wait_p95_ms), abandoned: range(r.abandoned), transient: r.transient === true };
};
export type Claimant = { kind: string | null; holder: string | null; repo: string | null; run: string | null };
export type Starved = { host: string | null; resource: string | null; pool: string | null; lock: string | null; leaseId: string | null; request: string | null; claimant: Claimant; since: string | null; starvingAt: string | null; endedAt: string | null };
export type PendingHold = { role: string | null; place: number | null; kind: string | null; holder: string | null; leaseId: string | null; why: string | null };
export type Pending = { host: string | null; at: string | null; lock: string | null; resource: string | null; repo: string | null; run: string | null; job: string | null; holds: PendingHold[] | null; holdsMore: number; blockedBy: string | null; closedAt: string | null };
export type Bucket = { start: string | null; arrivals: number | null; waitMeanMs: number | null; waitP95Ms: number | null; starved: number | null };
export type Model = { name: string | null; offeredErlangs: number | null; stable: boolean | null; cMin: number | null; wqMsC: number | null; wqMsCPlus1: number | null };
export const SAMPLE_KEYS = ["arrivals", "holds", "flexible", "pinned", "censored"] as const;
export const EXCLUDED_KEYS = ["hub_job", "internal", "smoke", "admin", "match"] as const;
export type CapacityTarget = {
  kind: string; id: string; host: string | null; members: string[]; c: number | null;
  sample: Record<(typeof SAMPLE_KEYS)[number], number | null>;
  excluded: Record<(typeof EXCLUDED_KEYS)[number], number | null>;
  pinnedShare: number | null; lowData: boolean | null;
  method: { name: string | null; warmupH: number | null; traces: number | null; scenarios: number | null; notes: string | null };
  measured: { arrivalsPerWeek: number | null; holdMeanMs: number | null; holdVarMs2: number | null; waitMeanMs: number | null; waitP95Ms: number | null; utilisation: number | null; abandonedShare: number | null };
  replay: { c: ReplaySide; cPlus1: ReplaySide };
  savingsHoursPerWeek: Range; fidelity: number | null; flags: string[]; model: Model | null;
  series: Bucket[]; bucketMs: number | null; starved: Starved[]; pending: Pending[];
};
const claimant = (v: unknown): Claimant => {
  const c = obj(v);
  return { kind: str(c.kind), holder: str(c.holder), repo: str(c.repo), run: str(c.run) };
};
export function parseTarget(raw: Obj): CapacityTarget {
  const target = obj(raw.target), sample = obj(raw.sample), excluded = obj(sample.excluded), method = obj(raw.method), measured = obj(raw.measured), replay = obj(raw.replay);
  const model = raw.model === null || raw.model === undefined ? null : obj(raw.model);
  return {
    kind: str(target.kind) ?? "target", id: str(target.id) ?? "unknown", host: str(target.host), members: strs(raw.members), c: num(raw.c),
    sample: Object.fromEntries(SAMPLE_KEYS.map((k) => [k, num(sample[k])])) as CapacityTarget["sample"],
    excluded: Object.fromEntries(EXCLUDED_KEYS.map((k) => [k, num(excluded[k])])) as CapacityTarget["excluded"],
    pinnedShare: num(raw.pinned_share), lowData: typeof raw.low_data === "boolean" ? raw.low_data : null,
    method: { name: str(method.name), warmupH: num(method.warmup_h), traces: num(method.traces), scenarios: num(method.scenarios), notes: str(method.notes) },
    measured: { arrivalsPerWeek: num(measured.arrivals_per_week), holdMeanMs: num(measured.hold_mean_ms), holdVarMs2: num(measured.hold_var_ms2), waitMeanMs: num(measured.wait_mean_ms), waitP95Ms: num(measured.wait_p95_ms), utilisation: num(measured.utilisation), abandonedShare: num(measured.abandoned_share) },
    replay: { c: replaySide(replay.c), cPlus1: replaySide(replay.c_plus_1) },
    savingsHoursPerWeek: range(raw.savings_hours_per_week), fidelity: num(raw.fidelity), flags: strs(raw.flags),
    model: model && { name: str(model.name), offeredErlangs: num(model.offered_erlangs), stable: typeof model.stable === "boolean" ? model.stable : null, cMin: num(model.c_min), wqMsC: num(model.wq_ms_c), wqMsCPlus1: num(model.wq_ms_c_plus_1) },
    series: objs(raw.series).map((b) => ({ start: str(b.start), arrivals: num(b.arrivals), waitMeanMs: num(b.wait_mean_ms), waitP95Ms: num(b.wait_p95_ms), starved: num(b.starved) })),
    bucketMs: num(raw.bucket_ms),
    starved: objs(raw.starved).map((s) => ({ host: str(s.host), resource: str(s.resource), pool: str(s.pool), lock: str(s.lock), leaseId: str(s.lease_id), request: str(s.request), claimant: claimant(s.claimant), since: str(s.since), starvingAt: str(s.starving_at), endedAt: str(s.ended_at) })),
    pending: objs(raw.pending).map((p) => ({
      host: str(p.host), at: str(p.at), lock: str(p.lock), resource: str(p.resource), repo: str(p.repo), run: str(p.run), job: str(p.job),
      holds: Array.isArray(p.holds) ? objs(p.holds).map((h) => ({ role: str(h.role), place: num(h.place), kind: str(h.kind), holder: str(h.holder), leaseId: str(h.lease_id), why: str(h.why) })) : null,
      holdsMore: num(p.holds_more) ?? 0, blockedBy: str(p.blocked_by), closedAt: str(p.closed_at),
    })),
  };
}
export type Coverage = { partial: boolean; syncedThrough: [string, string | null][] };
const coverage = (v: Obj): Coverage => ({ partial: v.partial === true, syncedThrough: Object.entries(obj(v.synced_through)).map(([host, at]) => [host, str(at)]) });
export type Capacity = Coverage & { from: string | null; to: string | null; checkedAt: string | null; targets: CapacityTarget[] };
export const UTIL_CLASSES = [["held", "Held"], ["idle_while_reserved", "Idle while reserved"], ["idle", "Idle"], ["away", "Away"], ["unknown", "Unknown"]] as const;
type UtilClass = (typeof UTIL_CLASSES)[number][0];
export type UtilRow = { id: string; label: string; kind: string | null; host: string | null; spanMs: number | null; ms: Record<UtilClass, number | null>; shares: Record<UtilClass, number | null>; slots: UtilRow[] };
export type Utilisation = Coverage & { from: string | null; to: string | null; checkedAt: string | null; resources: UtilRow[] };
const classes = (v: unknown) => Object.fromEntries(UTIL_CLASSES.map(([k]) => [k, num(obj(v)[k])])) as Record<UtilClass, number | null>;
function utilRow(r: Obj, id: string, label: string, slots: UtilRow[] = []): UtilRow {
  return { id, label, kind: str(r.kind), host: str(r.host), spanMs: num(r.span_ms), ms: classes(r.ms), shares: classes(r.shares), slots };
}

/** One half of the panel: what the module answered for one read. */
export type Half<T> =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "error"; error: string }
  | { state: "predates" }
  | { state: "ok"; source: Source | null; value: T };
type Answer<T> = Extract<Half<T>, { state: "ok" | "predates" | "error" }>;
function answer<T>(raw: unknown, key: string, build: (value: Obj) => T): Answer<T> {
  const a = obj(raw);
  // The module turns the hub's 404 HUB_NO_ROUTE into `{[key]: null, predates: ["route"]}` (AD-62).
  if ((a[key] === null || a[key] === undefined) && strs(a.predates).includes("route")) return { state: "predates" };
  // Anything else without the document (a sign-in page, a proxy's body) is a failed read, never an empty window.
  if (a[key] === null || typeof a[key] !== "object" || Array.isArray(a[key])) return { state: "error", error: `the module's answer has no ${key} document` };
  const source = a.source === undefined ? null : (obj(a.source) as Source);
  return { state: "ok", source, value: build(obj(a[key])) };
}
export const parseCapacity = (raw: unknown): Answer<Capacity> =>
  answer(raw, "capacity", (v) => {
    const w = obj(v.window);
    return { from: str(w.from), to: str(w.to), checkedAt: str(v.checked_at), ...coverage(v), targets: objs(v.targets).map(parseTarget) };
  });
export const parseUtilisation = (raw: unknown): Answer<Utilisation> =>
  answer(raw, "utilisation", (v) => {
    const slots = objs(v.slots);
    return {
      from: str(v.from), to: str(v.to), checkedAt: str(v.checked_at), ...coverage(v),
      resources: objs(v.resources).map((r) => {
        const id = str(r.id) ?? "unknown";
        return utilRow(r, id, str(r.name) ?? id, slots.filter((s) => s.resource === id).map((s) => utilRow(s, str(s.slot) ?? "slot", str(s.slot) ?? "slot")));
      }),
    };
  });

// Units only: a figure is never rounded into a different claim, only shown in a readable unit. Four significant
// digits keep a small served value (0.004 h/week) from reading as zero.
const trim = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(4))));
const pad = (n: number) => String(n).padStart(2, "0");
/** A duration down to the second below an hour and to the minute below a day ("1m 24s", "2h 05m", "10d 23h"). */
export function duration(ms: number | null) {
  if (ms === null) return "n/a";
  if (ms < 1000) return `${trim(ms)} ms`;
  if (ms < 60_000) return `${trim(ms / 1000)} s`;
  const s = Math.round(ms / 1000);
  if (s < 3600) return s % 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s / 60}m`;
  const m = Math.round(s / 60);
  if (m < 1440) return m % 60 ? `${Math.floor(m / 60)}h ${pad(m % 60)}m` : `${m / 60}h`;
  const h = Math.round(m / 60);
  return h % 24 ? `${Math.floor(h / 24)}d ${pad(h % 24)}h` : `${h / 24}d`;
}
export const pct = (v: number | null) => (v === null ? "n/a" : `${trim(v * 100)}%`);
export const wait = duration;
export const rangeText = (r: Range, unit = "", fmt: (n: number) => string = trim) => (r === null ? "n/a" : `${fmt(r.lo)}–${fmt(r.hi)}${unit ? ` ${unit}` : ""}`);
const waitRange = (r: Range) => rangeText(r, "", (n) => wait(n));
const shareRange = (r: Range) => rangeText(r, "", (n) => pct(n));
export const bucketLabel = (ms: number | null) =>
  ms === null ? "unknown size" : ms === 3_600_000 ? "1 h" : ms === 86_400_000 ? "1 d" : wait(ms);

const FLAG_LABELS: Record<string, string> = {
  "low-data": "low data", "no-flexible-demand": "no flexible demand", "high-abandonment": "high abandonment", "model-mismatch": "model mismatch",
  transient: "transient", partial: "partial", "ios-contention-revisit": "iOS contention: revisit",
};
/** A known flag reads as words; an unknown one shows as the hub sent it, never hidden. */
export const flagLabel = (flag: string) => FLAG_LABELS[flag] ?? flag;
export const isKnownFlag = (flag: string) => Object.hasOwn(FLAG_LABELS, flag);

export const noFlexibleDemand = (t: CapacityTarget) => t.sample.flexible === 0 || t.flags.includes("no-flexible-demand");
export function headline(t: CapacityTarget) {
  if (noFlexibleDemand(t)) {
    return t.sample.arrivals === 0
      ? "No flexible demand: no arrivals in the window, so there is no waiting for another device to save."
      : "No flexible demand: every arrival named one device, so another device saves no waiting.";
  }
  const transient = t.replay.c.transient || t.replay.cPlus1.transient ? " (transient replay: the queue has no steady state)" : "";
  const saves = rangeText(t.savingsHoursPerWeek, "h/week");
  if (t.lowData !== false) return `Low data: replayed range only, no point estimate. Saves ${saves}${transient}`;
  return `One more device saves ${rangeText(t.savingsHoursPerWeek)} hours of waiting per week${transient}`;
}
/** A Pool's pinned arrivals by member, read from each member's own target in the same answer (the hub's figures, never split here). */
export function pinnedByMember(t: CapacityTarget, all: CapacityTarget[]) {
  if (t.kind !== "pool") return [];
  return t.members.flatMap((id) => {
    const own = all.find((o) => o.kind === "resource" && o.id === id);
    return own ? [{ id, pinned: own.sample.pinned, arrivals: own.sample.arrivals }] : [];
  });
}
export const pinnedLine = (t: CapacityTarget) =>
  `Pinned demand: ${t.sample.pinned ?? "n/a"} of ${t.sample.arrivals ?? "n/a"} arrivals (${pct(t.pinnedShare)}) named one device and cannot move to a new one.`;
/** The qualifiers printed in every figure row: `low_data` and `pinned_share` are never separated from a number (SM-C3). */
export const qualifiers = (t: CapacityTarget) =>
  `${t.lowData === null ? "data level unknown" : t.lowData ? "low data" : "enough data"} · pinned ${pct(t.pinnedShare)}`;
/** The modelled point only where the hub served one: a stable model, a figure, and not low data (AD-54). */
export const showsModelPoint = (t: CapacityTarget) => t.model !== null && t.model.stable === true && t.lowData === false;
export function modelLine(t: CapacityTarget) {
  const m = t.model;
  if (m === null) return "Model: none served (low data, pinned demand or too few flexible arrivals); the replayed range stands alone.";
  if (m.stable === false) return `Model: no steady state at c=${t.c ?? "n/a"} (offered ${m.offeredErlangs ?? "n/a"} erlangs, needs ≥ ${m.cMin ?? "n/a"})`;
  return `Model: ${m.name ?? "unnamed"}, offered ${m.offeredErlangs ?? "n/a"} erlangs`;
}
export type FigureRow = { label: string; value: string; qualifiers: string };
export function figureRows(t: CapacityTarget): FigureRow[] {
  const m = t.measured;
  const side = (s: ReplaySide) => (s.transient ? " (transient)" : "");
  const rows: [string, string][] = [
    ["Arrivals", m.arrivalsPerWeek === null ? "n/a" : `${trim(m.arrivalsPerWeek)}/week (${trim(m.arrivalsPerWeek / 168)}/hour)`],
    ["Hold mean", wait(m.holdMeanMs)],
    ["Hold variance", m.holdVarMs2 === null ? "n/a" : `${trim(m.holdVarMs2 / 3_600_000_000)} min²`],
    ["Measured wait mean", wait(m.waitMeanMs)],
    ["Measured wait p95", wait(m.waitP95Ms)],
    ["Utilisation", pct(m.utilisation)],
    ["Abandoned share", pct(m.abandonedShare)],
    [`Replayed wait mean at c=${t.c ?? "n/a"}`, waitRange(t.replay.c.waitMeanMs) + side(t.replay.c)],
    [`Replayed wait p95 at c=${t.c ?? "n/a"}`, waitRange(t.replay.c.waitP95Ms) + side(t.replay.c)],
    [`Replayed abandoned at c=${t.c ?? "n/a"}`, shareRange(t.replay.c.abandoned) + side(t.replay.c)],
    ["Replayed wait mean with one more", waitRange(t.replay.cPlus1.waitMeanMs) + side(t.replay.cPlus1)],
    ["Replayed wait p95 with one more", waitRange(t.replay.cPlus1.waitP95Ms) + side(t.replay.cPlus1)],
    ["Replayed abandoned with one more", shareRange(t.replay.cPlus1.abandoned) + side(t.replay.cPlus1)],
    ["Waiting saved", rangeText(t.savingsHoursPerWeek, "h/week")],
    ["Fidelity (replayed / measured wait)", t.fidelity === null ? "n/a" : trim(t.fidelity)],
  ];
  if (showsModelPoint(t)) {
    if (t.model!.wqMsC !== null) rows.push([`Modelled wait mean at c=${t.c ?? "n/a"}`, wait(t.model!.wqMsC)]);
    if (t.model!.wqMsCPlus1 !== null) rows.push(["Modelled wait mean with one more", wait(t.model!.wqMsCPlus1)]);
  }
  const q = qualifiers(t);
  return rows.map(([label, value]) => ({ label, value, qualifiers: q }));
}

/**
 * The panel's reads (AD-61): `capacity` and `utilisation` together, only when the panel opens, its window changes while
 * open, or the operator refreshes. Each half settles on its own; a newer trigger aborts the older pair and drops its answers.
 */
export function createWindowReads(deps: {
  read?: (url: string, signal: AbortSignal) => Promise<unknown>;
  onCapacity: (half: Half<Capacity>) => void;
  onUtilisation: (half: Half<Utilisation>) => void;
}) {
  const read = deps.read ?? ((url: string, signal: AbortSignal) => readModule(url, signal));
  let controller: AbortController | undefined;
  let generation = 0;
  let opened = false;
  let days = DEFAULT_WINDOW;
  function half<T>(url: string, signal: AbortSignal, current: number, parse: (raw: unknown) => Answer<T>, done: (h: Half<T>) => void) {
    done({ state: "loading" });
    const live = () => opened && current === generation;
    read(url, signal).then(
      (raw) => { if (live()) done(parse(raw)); },
      (error) => { if (live()) done({ state: "error", error: error instanceof Error ? error.message : String(error) }); },
    );
  }
  function run() {
    controller?.abort();
    controller = new AbortController();
    const current = ++generation;
    const urls = windowUrls(days);
    half(urls.capacity, controller.signal, current, parseCapacity, deps.onCapacity);
    half(urls.utilisation, controller.signal, current, parseUtilisation, deps.onUtilisation);
  }
  return {
    open(d: number) { opened = true; days = d; run(); },
    setWindow(d: number) { days = d; if (opened) run(); },
    refresh() { if (opened) run(); },
    close() { opened = false; generation++; controller?.abort(); controller = undefined; },
  };
}
