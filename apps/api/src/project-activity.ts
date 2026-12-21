// Read-only adapters for HOLOC-77. Registry identity belongs to PJangler;
// Crank inventory uses only its supported list command. No collector is started
// here, and no raw envelope, source error or private body is serialized.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";
import type { ProjectRecord } from "./hub-model.js";
import { committedDeclaration } from "./products.js";
import { parseProjectSegment } from "./project-identity.js";
import type { ActivityRow as StoreActivityRow, EventStore } from "./event-store.js";
import { retentionFromEnv } from "./event-retention.js";
import {
  buildProjectTimeline, isTimelineWindow, parseCrankInventory,
  projectModeFromDeclaration, resolveCrankPresence, sortActivityRows, unavailableMode,
  validFactTime, WORK_FACT_TYPES, WORK_WINDOW_MS, TIMELINE_WINDOW_MS,
  type ActivityRow, type CrankBinding, type ProjectModeView, type ProjectTimeline,
  type TimelineCoverage, type TimelineWindow, type WorkSummary
} from "./project-activity-model.js";
import { cachedWork, computeWork, toWorkFact, workerWork, type TargetAnswer } from "./project-activity-work.js";
import { sweepStaleScratch } from "./project-activity-scratch.js";
import { googleOperator } from "./auto-enrollment-auth.js";
import { configuredPrivateReadAuth, type PrivateReadAuth } from "./genesis-private-read-auth.js";

const execFileAsync = promisify(execFile);
const CRANK_TIMEOUT_MS = 5_000;
const CRANK_MAX_BUFFER = 1024 * 1024;
/** Row cap of the plain `events` reader (tests and fallback). Production reads through `work`, uncapped. */
const FACT_LIMIT = 20_000;
const CACHE_TTL_MS = 5_000;
/** Production serves the last snapshot while the reader thread computes the next, up to this age. */
const SNAPSHOT_MAX_AGE_MS = 60_000;
/** Production recomputes at most this often: a live-window attribution is ~3-5 s of reader-thread CPU,
 * and the page polls every 5 s. */
const LIVE_SNAPSHOT_TTL_MS = 15_000;
const SOURCE_STALE_MS = 2 * 60 * 1000;
const DECLARATION_CONCURRENCY = 4;

export type SourceView = {
  state: "ok" | "down" | "stale";
  detail?: string;
  snapshotAt?: string;
  ageSeconds?: number;
  value?: string;
};
export type ProjectSources = { registry: SourceView; crank: SourceView; events: SourceView };
export type ProjectActivityPayload = {
  generatedAt: string;
  workWindow: { ms: number; from: string };
  projects: ActivityRow[];
  unbound: Array<{ source: "registry" | "crank" | "work"; name: string; reason: string }>;
  sources: ProjectSources;
  coverage: TimelineCoverage & {
    unattributed: WorkSummary["unattributed"];
  };
};
export type CollectionObservation = {
  state: string;
  catching_up?: boolean;
  pending?: number | null;
  last_event_at?: string | null;
};
export type EventRead = {
  rows: StoreActivityRow[];
  capped: boolean;
  /** The reader is still loading the window after a start: older facts are not read yet. */
  warming?: boolean;
  /** What the work reader held and how long its answer took (criteria 3 and 7: request cost). */
  reader?: { heldRows: number; materializedRows?: number; ms: number };
  earliestCollectedAt?: string;
  lastEventAt?: string;
  historyGapAt?: string;
  collection?: CollectionObservation;
  retention?: Array<{ types: string[]; from: string }>;
};
export type ProjectActivityDeps = {
  projects(): Promise<{ projects: ProjectRecord[]; down?: string }>;
  crank(): Promise<string>;
  declaration(project: ProjectRecord): Promise<{ raw?: string; commit: string }>;
  events(afterIso: string, limit: number): EventRead;
  sourceRecord?(id: string): { id: string; type: string; time: string | null; producer: string | null; source: string | null; cursor: number; collectedAt: string } | null;
  collectionCursor?(): number;
  collectionGeneration?(): string;
  sourceTarget?(fromIso: string, nowMs: number, projects: ProjectRecord[], id: string): Promise<TargetAnswer & Omit<EventRead, "rows" | "capped">>;
  /** Attributed work for the window. Defaults to attributing `events` rows in process. */
  work?(fromIso: string, nowMs: number, projects: ProjectRecord[]): Promise<WorkRead>;
  boardUrl?(project: ProjectRecord): string | undefined;
  now(): number;
  /** Serve a snapshot up to this old while the next one is computed (0 or absent: always wait). */
  serveStaleMs?: number;
  /** How long a snapshot is fresh (default CACHE_TTL_MS). */
  snapshotTtlMs?: number;
  /** Releases what the adapters own (the reader thread and its scratch index). Run on app shutdown. */
  close?(): Promise<void>;
};

export type WorkRead = Omit<EventRead, "rows"> & { summary: WorkSummary };

export function defaultCrankReader(bin: string = process.env.PJ_BIN ?? "pj"): () => Promise<string> {
  return async () => {
    const { stdout } = await execFileAsync(bin, ["crank", "list", "--all", "--json"], {
      timeout: CRANK_TIMEOUT_MS, maxBuffer: CRANK_MAX_BUFFER, encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    });
    return stdout;
  };
}

/** Opt-in scalar evidence leaves the existing agent/pad activity reader unchanged.
 * Collection bounds are not source-time bounds: delayed facts are filtered by
 * their envelope time only after the bounded read, never redated to collection.
 */
export function storeEvents(store: EventStore, observation?: () => CollectionObservation): ProjectActivityDeps["events"] {
  return (afterIso, limit) => {
    const lower = store.cursorAtOrAfter(afterIso);
    const rows = store.activity(Math.max(0, lower - 1), [...WORK_FACT_TYPES], limit, true);
    return { rows, capped: rows.length >= limit, ...storeEventMeta(store, afterIso, observation) };
  };
}

/** Everything an event read reports besides its rows: retention, gaps, freshness and the collector. */
export function storeEventMeta(store: EventStore, afterIso: string, observation?: () => CollectionObservation): Omit<EventRead, "rows" | "capped"> {
  {
    let historyGapAt: string | undefined;
    try {
      const gap: unknown = JSON.parse(store.meta("history_gap") ?? "null");
      if (gap && typeof gap === "object" && typeof (gap as { detected_at?: unknown }).detected_at === "string") {
        historyGapAt = (gap as { detected_at: string }).detected_at;
      }
    } catch { /* An unreadable marker is still a gap, not observation proof. */ }
    if (store.meta("history_gap") && !historyGapAt) historyGapAt = afterIso;
    const policy = retentionFromEnv();
    // Per-work-type retention lower bounds, not oldest any-type (durable repo
    // facts outlive telemetry). Sparse/missing types cannot prove continuity.
    const retention = WORK_FACT_TYPES.map((type): { types: string[]; from: string } | undefined => {
      const first = store.db.prepare("SELECT collected_at FROM events WHERE type=? ORDER BY cursor LIMIT 1").get(type)?.collected_at;
      const days = policy ? policy.telemetryTypes.includes(type) ? policy.telemetryDays : policy.durablePrefixes.some((p) => type.startsWith(p)) ? policy.durableDays : policy.defaultDays : undefined;
      const floor = days === undefined ? undefined : new Date(Date.now() - days * 86400000).toISOString();
      const from = typeof first === "string" && (!floor || first > floor) ? first : floor;
      return from ? { types: [type], from } : undefined;
    }).filter((r): r is { types: string[]; from: string } => !!r);
    const first = store.db.prepare("SELECT collected_at FROM events ORDER BY cursor LIMIT 1").get()?.collected_at;
    return {
      earliestCollectedAt: typeof first === "string" ? first : undefined,
      lastEventAt: store.lastEventAt ?? undefined, historyGapAt,
      collection: observation?.(), retention
    };
  }
}

/** Work through the shared row cache: in process for a test store (whole window read before answering),
 * or through the reader thread for the live store. Freshness metadata is read after the answer. */
export function storeWork(store: EventStore, opts: { observation?: () => CollectionObservation; thread?: boolean; maxRows?: number; scratchBase?: string } = {}): NonNullable<ProjectActivityDeps["work"]> & { target: NonNullable<ProjectActivityDeps["sourceTarget"]>; warm?(fromIso: string): void; close?(): Promise<void> } {
  if (!opts.thread) {
    const local = cachedWork(store, { untilComplete: true, maxRows: opts.maxRows, sourceProof: true });
    return Object.assign(async (fromIso: string, nowMs: number, projects: ProjectRecord[]) => {
      const answer = local.answer({ fromIso, nowMs, projects });
      return { summary: answer.summary, capped: !answer.complete, warming: !answer.complete && !answer.truncated, reader: { heldRows: answer.rows, materializedRows: answer.materializedRows, ms: answer.ms }, ...storeEventMeta(store, fromIso, opts.observation) };
    }, { target: async (fromIso: string, nowMs: number, projects: ProjectRecord[], id: string) => ({ ...local.target({ fromIso, nowMs, projects }, id), ...storeEventMeta(store, fromIso, opts.observation) }), close: async () => local.close() });
  }
  const reader = workerWork(store.path, { scratchBase: opts.scratchBase });
  const work = async (fromIso: string, nowMs: number, projects: ProjectRecord[]) => {
    const answer = await reader.request({ fromIso, nowMs, projects });
    return { summary: answer.summary, capped: !answer.complete, warming: !answer.complete && !answer.truncated, reader: { heldRows: answer.rows, materializedRows: answer.materializedRows, ms: answer.ms }, ...storeEventMeta(store, fromIso, opts.observation) };
  };
  return Object.assign(work, { target: async (fromIso: string, nowMs: number, projects: ProjectRecord[], id: string) => ({ ...await reader.target({ fromIso, nowMs, projects }, id), ...storeEventMeta(store, fromIso, opts.observation) }), warm: (fromIso: string) => reader.warm(fromIso), close: () => reader.close() });
}

/** The plain path: one capped `events` read, attributed on this thread. */
function inProcessWork(deps: ProjectActivityDeps): NonNullable<ProjectActivityDeps["work"]> {
  return async (fromIso, nowMs, projects) => {
    const { rows, ...read } = deps.events(fromIso, FACT_LIMIT);
    return { ...read, summary: computeWork(rows.map(toWorkFact), projects, nowMs) };
  };
}

/** Indexed identity lookup, returning scalar coordinates only, never an envelope. */
export function storeSourceRecord(store: EventStore): NonNullable<ProjectActivityDeps["sourceRecord"]> {
  return id => {
    const row = store.db.prepare("SELECT event_id,type,collected_at,cursor,source,json_extract(envelope,'$.time') AS time,json_extract(envelope,'$.producer') AS producer FROM events WHERE event_id=?").get(id);
    if (!row) return null;
    const identity = (v: unknown) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9:._/-]{0,127}$/.test(v) ? v : null;
    return { id: String(row.event_id), type: String(row.type), time: typeof row.time === "string" ? row.time : null,
      producer: identity(row.producer), source: identity(row.source), cursor: Number(row.cursor), collectedAt: String(row.collected_at) };
  };
}

export function defaultProjectActivityDeps(sources: {
  projects: ProjectActivityDeps["projects"]; store: EventStore; collection?: () => CollectionObservation;
}): ProjectActivityDeps {
  const planeUrl = (process.env.PLANE_URL ?? "https://plane.delo.sh").replace(/\/$/, "");
  // A previous process that died without cleanup (crash, SIGKILL, a build before shutdown cleanup)
  // left its scratch index behind; remove what no live process owns before making our own.
  try { sweepStaleScratch(); } catch { /* the sweep is housekeeping; a failure must not stop the API */ }
  // A file store gets the reader thread, started now so the window is loaded before anyone asks.
  const work = sources.store.path === ":memory:" ? storeWork(sources.store, { observation: sources.collection })
    : storeWork(sources.store, { observation: sources.collection, thread: true });
  work.warm?.(new Date(Date.now() - WORK_WINDOW_MS).toISOString());
  return {
    projects: sources.projects, crank: defaultCrankReader(), declaration: committedDeclaration,
    events: storeEvents(sources.store, sources.collection), sourceRecord: storeSourceRecord(sources.store), collectionCursor: () => sources.store.cursor,
    collectionGeneration: () => `${sources.store.db.prepare("PRAGMA data_version").get()!.data_version}:${sources.store.db.prepare("SELECT total_changes() AS n").get()!.n}`, sourceTarget: work.target, work, serveStaleMs: SNAPSHOT_MAX_AGE_MS, snapshotTtlMs: LIVE_SNAPSHOT_TTL_MS,
    boardUrl: (p) => p.boardId && p.workspace ? `${planeUrl}/${p.workspace}/projects/${p.boardId}/issues/` : undefined,
    now: Date.now, close: async () => { await work.close?.(); }
  };
}

const EMPTY_WINDOWS = { "1h": { facts: [], total: 0, buckets: [], actors: [] }, "24h": { facts: [], total: 0, buckets: [], actors: [] }, "3d": { facts: [], total: 0, buckets: [], actors: [] } };

// No error message/stderr/code is response data, even if regexes would scrub it.
function failed(source: "registry" | "crank" | "events", error?: unknown): string {
  if (source === "crank" && error && typeof error === "object" && (error as { killed?: unknown }).killed === true) return "Crank inventory timed out.";
  return { registry: "Project registry unavailable.", crank: "Crank inventory unavailable.", events: "Event collection unavailable." }[source];
}

function coverageOf(read: Omit<EventRead, "rows">, attribution: WorkSummary, now: number, fromIso: string, down?: string): TimelineCoverage {
  let detail = "Collection continuity is not recorded; unobserved, not quiet.";
  if (read.earliestCollectedAt && Date.parse(read.earliestCollectedAt) > Date.parse(fromIso)) detail = "Retention begins after the window start; earlier work is unobserved, not quiet.";
  if (read.capped) detail = read.warming ? "Work history is still loading after a restart; earlier facts are not read yet."
    : "Event read hit its row cap; earlier facts or causal anchors may be missing.";
  else if (read.historyGapAt) detail = "The event stream has a recorded collection gap.";
  else if (!read.lastEventAt) detail = "No event observation is available; unobserved, not quiet.";
  else if (!read.collection || read.collection.state !== "live") detail = "Collector observation unavailable or disconnected; unobserved, not quiet.";
  else if (read.collection.catching_up || read.collection.pending == null || read.collection.pending > 0) detail = "Collector is catching up or backlog is unknown; unobserved, not quiet.";
  else if (now - Date.parse(read.lastEventAt) > SOURCE_STALE_MS) detail = "Event observation is stale; unobserved, not quiet.";
  if (attribution.unattributed.total) detail += " Some facts lack unambiguous project evidence.";
  if (attribution.unknownPurpose) detail += " Scheduled activity without work-purpose evidence is excluded as unknown.";
  return {
    // Neither oldest retained row nor a connected collector proves historical
    // continuity. Do not label historical silence observed without such proof.
    state: down ? "unavailable" : "incomplete", detail: down ?? detail,
    capped: read.capped, duplicates: attribution.duplicates,
    rejectedInvalidTime: attribution.rejectedInvalidTime, rejectedFutureTime: attribution.rejectedFutureTime,
    unattributedCount: attribution.unattributed.total,
    ignoredRoutine: attribution.ignoredRoutine, unknownPurpose: attribution.unknownPurpose,
    queriedFrom: fromIso,
    intervals: [{ from: fromIso, to: new Date(now).toISOString(), state: "unobserved" }],
    ...(read.retention ? { retention: read.retention } : {}),
    ...(read.earliestCollectedAt ? { earliestCollectedAt: read.earliestCollectedAt } : {}),
    ...(read.historyGapAt ? { historyGapAt: read.historyGapAt } : {}),
    ...(read.reader ? { reader: read.reader } : {})
  };
}

export function createProjectActivity(deps: ProjectActivityDeps) {
  // Read through `deps` on each call: a harness may swap an adapter after creation.
  const plain = inProcessWork(deps);
  const work: NonNullable<ProjectActivityDeps["work"]> = (...args) => (deps.work ?? plain)(...args);
  let lastGoodProjects: { at: number; projects: ProjectRecord[] } | undefined;
  let lastGoodCrank: { at: number; bindings: CrankBinding[] } | undefined;

  function stale<T>(last: { at: number } | undefined, now: number, detail: string, value: T): { value: T; source: SourceView } {
    return { value, source: { state: last ? "stale" : "down", detail,
      ...(last ? { snapshotAt: new Date(last.at).toISOString(), ageSeconds: Math.max(0, Math.floor((now - last.at) / 1000)) } : {}) } };
  }
  async function registry(now: number) {
    try {
      const read = await deps.projects();
      if (read.down) throw new Error("registry_down");
      const conflicts = [...new Set(read.projects.filter((p, i, ps) => ps.findIndex((q) => q.id === p.id) !== i).map((p) => p.id))];
      if (conflicts.length) {
        return { projects: read.projects.filter((p) => !conflicts.includes(p.id)), conflicts,
          source: { state: "down" as const, detail: "Conflicting canonical project identities in registry." } };
      }
      lastGoodProjects = { at: now, projects: read.projects };
      return { projects: read.projects, conflicts, source: { state: "ok" as const, snapshotAt: new Date(now).toISOString(), value: `${read.projects.length} projects` } };
    } catch {
      const read = stale(lastGoodProjects, now, failed("registry"), lastGoodProjects?.projects ?? []);
      return { projects: read.value, conflicts: [] as string[], source: read.source };
    }
  }
  async function crank(now: number) {
    try {
      const raw = await deps.crank();
      // Also enforce bounds for injected/equally authoritative adapters.
      if (Buffer.byteLength(raw) > CRANK_MAX_BUFFER) throw new Error("output_limit");
      let bindings: CrankBinding[];
      try { bindings = parseCrankInventory(raw); } catch {
        return stale(lastGoodCrank, now, "Crank inventory is invalid.", lastGoodCrank?.bindings ?? []);
      }
      lastGoodCrank = { at: now, bindings };
      return { value: bindings, source: { state: "ok" as const, snapshotAt: new Date(now).toISOString(), value: `${bindings.length} bindings` } };
    } catch (error) { return stale(lastGoodCrank, now, failed("crank", error), lastGoodCrank?.bindings ?? []); }
  }
  let declarationActive = 0;
  const declarationWaiters: Array<() => void> = [];
  const modeCache = new Map<string, { at: number; pending: boolean; promise: Promise<ProjectModeView>; value?: ProjectModeView; stale?: ProjectModeView }>();
  async function readMode(p: ProjectRecord): Promise<ProjectModeView> {
    if (declarationActive >= DECLARATION_CONCURRENCY) await new Promise<void>((resolve) => declarationWaiters.push(resolve));
    else declarationActive++;
    try { return projectModeFromDeclaration(await deps.declaration(p)); }
    catch { return unavailableMode(); }
    finally {
      const next = declarationWaiters.shift();
      if (next) next(); else declarationActive--;
    }
  }
  async function modes(projects: ProjectRecord[], registryAvailable: boolean) {
    const out = new Map<string, ProjectModeView>();
    await Promise.all(projects.map(async (p) => {
      if (!registryAvailable) { out.set(p.id, unavailableMode()); return; }
      const key = `${p.id}:${p.repoPath}`;
      const now = deps.now();
      let entry = modeCache.get(key);
      if (!entry || (!entry.pending && now - entry.at >= (deps.snapshotTtlMs ?? CACHE_TTL_MS))) {
        const next: NonNullable<typeof entry> = { at: now, pending: true, promise: Promise.resolve(unavailableMode()), stale: entry?.value };
        next.promise = readMode(p).then((value) => { next.value = value; return value; }).finally(() => { next.pending = false; next.at = deps.now(); });
        entry = next; modeCache.set(key, next);
      }
      // With serve-stale on (production), a declaration re-read never holds the list up:
      // the previous answer stands until the new one is in.
      out.set(p.id, entry.pending && entry.stale && deps.serveStaleMs ? entry.stale : await entry.promise);
    }));
    return out;
  }
  async function collect() {
    const now = deps.now();
    const fromIso = new Date(now - WORK_WINDOW_MS).toISOString();
    const cursorBefore = deps.collectionCursor?.(), generationBefore = deps.collectionGeneration?.();
    const [reg, cr] = await Promise.all([registry(now), crank(now)]);
    const keys = new Set(reg.projects.map((p) => `${p.id}:${p.repoPath}`));
    for (const key of modeCache.keys()) if (!keys.has(key)) modeCache.delete(key);
    let read: WorkRead | undefined, down: string | undefined;
    try { read = await work(fromIso, now, reg.projects); } catch { down = failed("events"); }
    read ??= { capped: false, summary: computeWork([], reg.projects, now) };
    const attribution = read.summary;
    const presence = resolveCrankPresence(cr.value, reg.projects);
    for (const p of presence.byProject.values()) {
      p.observedAt = cr.source.snapshotAt;
      if (p.lastCheckAt && "reject" in validFactTime(p.lastCheckAt, now)) delete p.lastCheckAt;
    }
    const coverage = coverageOf(read, attribution, now, fromIso, down);
    // `now` was taken before the registry and Crank reads; on a busy bus the newest event is
    // collected after it, so judge freshness against the time the event read finished.
    const readNow = Math.max(now, deps.now());
    const time = validFactTime(read.lastEventAt, readNow);
    const fresh = "ms" in time && readNow - time.ms <= SOURCE_STALE_MS;
    const observed = read.collection?.state === "live" && !read.collection.catching_up && read.collection.pending === 0 && fresh;
    const events: SourceView = {
      state: down ? "down" : observed && !read.historyGapAt && !read.capped ? "ok" : "stale",
      detail: down ?? (observed ? coverage.detail : "Event observation is absent, stale, disconnected or catching up."),
      ...("ms" in time ? { snapshotAt: read.lastEventAt, ageSeconds: Math.max(0, Math.floor((readNow - time.ms) / 1000)) } : {})
    };
    const sources: ProjectSources = { registry: reg.source, crank: cr.source, events };
    return { now, fromIso, reg, attribution, presence, coverage, sources, cursorBefore, cursorAfter: deps.collectionCursor?.(), generationBefore, generationAfter: deps.collectionGeneration?.() };
  }
  // One bounded source snapshot for ALL routes/windows. Mixed concurrent GETs
  // share the executable/registry/event read and the same observation time.
  type Snapshot = Awaited<ReturnType<typeof collect>>;
  let cached: { at: number; value: Snapshot } | undefined;
  let inflight: Promise<Snapshot> | undefined;
  async function snapshot(): Promise<Snapshot> {
    const age = cached ? deps.now() - cached.at : Infinity;
    const changed = !!cached && ((deps.collectionCursor && cached.value.cursorAfter !== deps.collectionCursor()) || (deps.collectionGeneration && cached.value.generationAfter !== deps.collectionGeneration()));
    if (!changed && age < (deps.snapshotTtlMs ?? CACHE_TTL_MS)) return cached!.value;
    inflight ??= collect().then((value) => { cached = { at: deps.now(), value }; return value; }).finally(() => { inflight = undefined; });
    // Attribution of a busy window takes seconds on the reader thread: keep serving the
    // last snapshot while the next one is computed, as long as it is recent.
    if (!changed && cached && age < (deps.serveStaleMs ?? 0)) { inflight.catch(() => undefined); return cached.value; }
    return inflight;
  }
  let listCache: { snapshot: Snapshot; value: ProjectActivityPayload } | undefined;
  let listInflight: { snapshot: Snapshot; promise: Promise<ProjectActivityPayload> } | undefined;
  async function read(): Promise<ProjectActivityPayload> {
    const s = await snapshot();
    if (listCache?.snapshot === s) return listCache.value;
    if (listInflight?.snapshot === s) return listInflight.promise;
    const promise = (async () => {
      const ids = new Set([...s.attribution.byProject.keys(), ...s.presence.byProject.keys()]);
      const union = s.reg.projects.filter((p) => ids.has(p.id));
      const mode = await modes(union, s.sources.registry.state === "ok");
      const rows: ActivityRow[] = union.map((p) => {
        const work = s.attribution.byProject.get(p.id), boardUrl = deps.boardUrl?.(p);
        return { id: p.id, name: p.name, href: `/projects/${encodeURIComponent(p.id)}`,
          ...(p.board ? { board: p.board } : {}), ...(boardUrl ? { boardUrl } : {}),
          mode: mode.get(p.id) ?? unavailableMode(), lastWorkAt: work ? new Date(work.lastWorkAtMs).toISOString() : null,
          ...(work ? { work: { facts: work.facts, basis: work.bases.length > 1 ? "mixed" as const : work.bases[0] } } : {}),
          crank: s.presence.byProject.get(p.id) ?? { open: false, bindings: 0 } };
      });
      const value: ProjectActivityPayload = {
        generatedAt: new Date(s.now).toISOString(), workWindow: { ms: WORK_WINDOW_MS, from: s.fromIso }, projects: sortActivityRows(rows), sources: s.sources,
        unbound: [
          ...s.reg.conflicts.map((id) => ({ source: "registry" as const, name: id, reason: "Conflicting canonical identity." })),
          ...s.presence.unbound.map((u) => ({ source: "crank" as const, name: u.name, reason: u.reason })),
          ...s.attribution.unattributed.sample.slice(0, 10).map((u) => ({ source: "work" as const, name: u.actor, reason: u.reason }))
        ], coverage: { ...s.coverage, unattributed: s.attribution.unattributed }
      };
      listCache = { snapshot: s, value }; return value;
    })().finally(() => { if (listInflight?.snapshot === s) listInflight = undefined; });
    listInflight = { snapshot: s, promise };
    return promise;
  }
  async function timeline(segment: string, window: TimelineWindow): Promise<(ProjectTimeline & { generatedAt: string; sources: ProjectSources; mode: ProjectModeView; crank: { open: boolean; bindings: number; observedAt?: string; lastCheckAt?: string }; workLinks: Array<{ key?: string; href: string }> }) | { status: number; error: string }> {
    const parsed = parseProjectSegment(segment);
    if ("error" in parsed) return { status: 400, error: "Invalid canonical project id." };
    const s = await snapshot();
    if (s.reg.conflicts.includes(parsed.id)) return { status: 409, error: "Conflicting canonical project identity." };
    if (s.sources.registry.state === "down") return { status: 503, error: failed("registry") };
    const p = s.reg.projects.find((p) => p.id === parsed.id);
    if (!p) return { status: 404, error: `No PJangler project has the id ${parsed.id}` };
    const from = new Date(s.now - TIMELINE_WINDOW_MS[window]).toISOString();
    const coverage: TimelineCoverage = { ...s.coverage, intervals: [{ from, to: new Date(s.now).toISOString(), state: "unobserved" }] };
    const work = s.attribution.byProject.get(p.id);
    const mode = await modes([p], s.sources.registry.state === "ok");
    const boardUrl = deps.boardUrl?.(p);
    const links = boardUrl ? (work?.links ?? []).map((l) => ({ key: l.taskKey, href: `${boardUrl}${encodeURIComponent(l.taskId)}/` })) : [];
    return { ...buildProjectTimeline({ project: p, boardUrl, work: work ?? { lastWorkAtMs: 0, windows: EMPTY_WINDOWS }, crank: s.presence.byProject.get(p.id), coverage, window, nowMs: s.now }),
      generatedAt: new Date(s.now).toISOString(), sources: s.sources, mode: mode.get(p.id) ?? unavailableMode(), crank: s.presence.byProject.get(p.id) ?? { open: false, bindings: 0 }, workLinks: links.slice(0, 100) };
  }
  async function directory() {
    const s = await snapshot();
    return { generatedAt: new Date(s.now).toISOString(), source: s.sources.registry,
      projects: s.reg.projects.map(({ id, name }) => ({ id, name })), conflicts: s.reg.conflicts };
  }
  // Source inspection never starts a fleet-wide attribution. It requires the
  // already-built timeline snapshot and revalidates its cursor and registry.
  const registryIdentity = (projects: ProjectRecord[]) => JSON.stringify(projects.map(p => [p.id, p.repoPath]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
  async function source(segment: string, window: TimelineWindow, id: string) {
    const parsed = parseProjectSegment(segment);
    if ("error" in parsed || !/^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/.test(id)) return { status: 400, error: "Invalid source identity." };
    try {
      if (!deps.collectionCursor || !deps.sourceRecord || !deps.sourceTarget) return { status: 503, error: "Source unavailable." };
      const before = deps.collectionCursor(), generation = deps.collectionGeneration?.();
      const s = cached?.value;
      if (!s || s.cursorBefore !== before || s.cursorAfter !== before || (deps.collectionGeneration && (s.generationBefore !== generation || s.generationAfter !== generation)) || deps.now() - cached!.at >= (deps.snapshotTtlMs ?? CACHE_TTL_MS))
        return { status: 503, error: "Timeline proof unavailable or changed; refresh." };
      if (s.reg.conflicts.includes(parsed.id)) return { status: 409, error: "Conflicting project identity." };
      if (s.sources.registry.state !== "ok" || s.sources.events.state !== "ok" || s.coverage.capped)
        return { status: 503, error: "Source stale, partial or changing; retry." };
      if (!s.reg.projects.some(p => p.id === parsed.id)) return { status: 404, error: "Project unavailable." };
      const selectedWindow = s.attribution.byProject.get(parsed.id)?.windows[window];
      if (selectedWindow && selectedWindow.total > selectedWindow.facts.length)
        return { status: 503, error: "Source window sampled; retry with a narrower window." };
      const matches = selectedWindow?.facts.filter(f => f.id === id) ?? [];
      if (matches.length !== 1) return { status: 404, error: "Source unavailable in this project and window." };
      const target = await deps.sourceTarget(s.fromIso, deps.now(), s.reg.projects, id);
      const current = await registry(deps.now());
      const now = deps.now(), observed = validFactTime(target.lastEventAt, now);
      if (cached?.value !== s || now - cached.at >= (deps.snapshotTtlMs ?? CACHE_TTL_MS) || current.source.state !== "ok" || registryIdentity(current.projects) !== registryIdentity(s.reg.projects) ||
          deps.collectionCursor() !== before || (deps.collectionGeneration && deps.collectionGeneration() !== generation) || !target.complete || target.historyGapAt || target.collection?.state !== "live" ||
          target.collection.catching_up || target.collection.pending !== 0 || !("ms" in observed) || now - observed.ms > SOURCE_STALE_MS)
        return { status: 503, error: "Source stale, partial or changing; retry." };
      const fact = matches[0], found = target.facts;
      if (found.length !== 1 || found[0].projectId !== parsed.id || JSON.stringify(found[0].fact) !== JSON.stringify(fact))
        return { status: 409, error: "Source attribution changed; refresh." };
      const row = deps.sourceRecord(id);
      if (!row || (deps.collectionGeneration && deps.collectionGeneration() !== generation) || row.type !== fact.type || !row.time || Date.parse(row.time) !== Date.parse(fact.at) ||
          Date.parse(fact.at) < now - TIMELINE_WINDOW_MS[window] || Date.parse(fact.at) > now || deps.collectionCursor() !== before)
        return { status: 409, error: "Source expired or changed; retry." };
      return { projectId: parsed.id, id: fact.id, type: fact.type, at: fact.at, actor: fact.actor, basis: fact.basis,
        kind: fact.kind, outcome: fact.outcome, ...(fact.taskKey ? { taskKey: fact.taskKey } : {}),
        producer: row.producer, source: row.source, cursor: row.cursor, collectedAt: row.collectedAt };
    } catch { return { status: 503, error: "Source unavailable." }; }
  }
  return { read, timeline, directory, source, close: async () => { await deps.close?.(); } };
}

export function registerProjectActivityRoutes(app: FastifyInstance, activity: ReturnType<typeof createProjectActivity>, auth: PrivateReadAuth | undefined = configuredPrivateReadAuth(process.env)) {
  // Shutdown ends the reader thread so its exit handler removes the scratch index; process.exit
  // right after app.close() would otherwise leave hundreds of MB in the temp dir on every deploy.
  app.addHook("onClose", async () => { await activity.close(); });
  app.get("/api/modules/project-activity/registered", async (_req, reply) => {
    reply.header("Cache-Control", "no-store"); return activity.directory();
  });
  app.get("/api/modules/project-activity", async (_req, reply) => {
    reply.header("Cache-Control", "no-store"); return activity.read();
  });
  app.get<{ Params: { segment: string; window: string; id: string } }>("/api/modules/project-activity/:segment/source/:window/:id", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const target = req.raw.url ?? "";
    if (!/^\/api\/modules\/project-activity\/[a-z0-9][a-z0-9._-]{0,99}\/source\/(?:1h|24h|3d)\/[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/.test(target)) return reply.code(404).send({ error: "not_found" });
    const bearer = req.headers.authorization;
    if (!auth || req.headers.origin !== auth.origin || typeof bearer !== "string" || !bearer.startsWith("Bearer ") || !(await googleOperator(bearer.slice(7), auth.auth)))
      return reply.code(403).send({ error: "forbidden" });
    if (!isTimelineWindow(req.params.window)) return reply.code(400).send({ error: "Invalid window." });
    const result = await activity.source(req.params.segment, req.params.window, req.params.id);
    if ("status" in result && typeof result.status === "number") return reply.code(result.status).send({ error: result.error });
    return result;
  });
  app.get<{ Params: { segment: string }; Querystring: { window?: string } }>("/api/modules/project-activity/:segment/timeline", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const window = req.query.window ?? "24h";
    if (!isTimelineWindow(window)) return reply.status(400).send({ error: "Invalid window. Use 1h, 24h or 3d." });
    const result = await activity.timeline(req.params.segment, window);
    if ("status" in result) return reply.status(result.status).send({ error: result.error });
    return result;
  });
}
