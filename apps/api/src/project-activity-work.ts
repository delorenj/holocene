// HOLOC-81 full-window reader. The rebuildable scratch scalar index has no
// global row eviction. Attribution consumes complete causal components, then
// folds them into exact per-project counters/actors/axis slices. Raw detail is
// bounded independently (see project-activity-index.ts and docs/HOLOC-81.md).
// One worker and one in-flight API snapshot; reads are <=4,000 cursors, catch-up
// slices <=1.5s, answer execution <=60s. Memory: independent components are
// batched at 20,000 rows, but one connected component (a long-lived pane, one
// invocation tree) is materialized whole, so the real ceiling is the largest
// component, up to 600,000 rows. A component over that bound fails the source
// explicitly; it never truncates other projects into a healthy result.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { WorkIndex } from "./project-activity-index.js";
import { claimScratch, SCRATCH_PREFIX } from "./project-activity-scratch.js";
import type { ProjectRecord } from "./hub-model.js";
import type { ActivityRow as StoreActivityRow, EventStore } from "./event-store.js";
import { attributeWorkFacts, summarizeWork, WORK_WINDOW_MS, type WorkFact, type WorkSummary } from "./project-activity-model.js";
/** A request waits this long for the reader before it reports the event source down. */
const REQUEST_TIMEOUT_MS = 60_000;
/** At most this long of backward reading per request; the rest continues between requests. */
const BACKFILL_SLICE_MS = 1_500;
/** Retired global bound, exported only for regression fixtures; NOT a reader limit. */
export const MAX_HELD_ROWS = 600_000;

export function toWorkFact(row: StoreActivityRow): WorkFact {
  // Explicit allowlist; never spread adapter inputs into API output.
  return {
    id: row.id, type: row.type, at: row.time, cli: row.cli, actorType: row.actorType,
    actorAgent: row.actorAgent, producer: row.producer, correlationId: row.correlationId,
    cwd: row.cwd, pane: row.pane, session: row.session, outcome: row.outcome,
    invocationId: row.invocationId, parentInvocationId: row.parentInvocationId, toolId: row.toolId,
    turnId: row.turnId, threadId: row.threadId, childSessionId: row.childSessionId, nativeSessionId: row.nativeSessionId, commandId: row.commandId, causationId: row.causationId,
    projectId: row.projectId, identityConflict: row.identityConflict, taskKey: row.taskKey, taskId: row.taskId,
    routine: row.routine, workPurpose: row.workPurpose, scheduled: row.scheduled, noReply: row.noReply
  };
}

export function computeWork(facts: WorkFact[], projects: ProjectRecord[], nowMs: number): WorkSummary {
  return summarizeWork(attributeWorkFacts(facts, projects, nowMs, nowMs - WORK_WINDOW_MS), nowMs);
}

export type WorkRequest = { fromIso: string; nowMs: number; projects: ProjectRecord[] };
export type WorkAnswer = { summary: WorkSummary; complete: boolean; truncated: boolean; rows: number; materializedRows: number; ms: number };
export type TargetAnswer = ReturnType<ReturnType<typeof cachedWork>["target"]>;

/** Scalar indexing is incremental and time-retained. Every answer streams the
 * index in complete causal components into bounded per-project summaries.
 * Event rows are only ever added or pruned, and index.sync notices a prune by
 * count, so a write elsewhere in the database never discards the index: on a
 * live bus that would keep it from ever finishing (HOLOC-133). */
export function cachedWork(store: EventStore, opts: { untilComplete?: boolean; chunk?: number; maxRows?: number; scratchRoot?: string } = {}) {
  const index = new WorkIndex(store, opts.chunk, opts.maxRows, opts.scratchRoot);
  // The window slides with the clock: background steps ask for the window ending now,
  // not the one the last request saw, or a pruned-by-retention edge would look like a deletion.
  let seen: { fromMs: number; at: number } | undefined;
  const slid = () => new Date(seen!.fromMs + Date.now() - seen!.at).toISOString();
  return {
    get rebuilds() { return index.rebuilds; },
    answer(req: WorkRequest): WorkAnswer {
      const started = performance.now(); seen = { fromMs: Date.parse(req.fromIso), at: Date.now() };
      const state = index.sync(req.fromIso, opts.untilComplete ? Infinity : BACKFILL_SLICE_MS);
      const answer = index.summarize(req, Date.now() + REQUEST_TIMEOUT_MS - BACKFILL_SLICE_MS);
      return { ...answer, complete: state.complete, truncated: false, ms: Math.round(performance.now() - started) };
    },
    /** One fact, attributed from its own causal component on an index caught up to this moment. */
    target(req: WorkRequest, id: string) {
      const started = performance.now(); seen = { fromMs: Date.parse(req.fromIso), at: Date.now() };
      const state = index.sync(req.fromIso, opts.untilComplete ? Infinity : BACKFILL_SLICE_MS);
      const result = state.complete ? index.target(req, id) : { facts: [], rows: 0 };
      return { ...result, complete: state.complete, ms: Math.round(performance.now() - started), readerOps: { ...index.stats } };
    },
    step(): boolean { return seen !== undefined && !index.sync(slid(), 1).complete; },
    warm(from: string) { seen = { fromMs: Date.parse(from), at: Date.now() }; index.sync(from, 0); },
    close() { index.close(); }
  };
}

function spawnReader(path: string, scratchRoot: string): Worker {
  if (!import.meta.url.endsWith(".ts")) return new Worker(new URL("./project-activity-worker.js", import.meta.url), { workerData: { path, scratchRoot } });
  // Under tsx (tests) the thread does not inherit tsx's resolver: register it there first.
  const entry = JSON.stringify(new URL("./project-activity-worker.ts", import.meta.url).href);
  return new Worker(`import("tsx/esm/api").then((m) => { m.register(); return import(${entry}); })`, { eval: true, workerData: { path, scratchRoot } });
}

/** Client of the reader thread. One thread per store, started on first use (or `warm`), restarted after a crash. */
export function workerWork(path: string, opts: { scratchBase?: string } = {}) {
  let worker: Worker | undefined;
  let seq = 0;
  const pending = new Map<number, { resolve(a: WorkAnswer | TargetAnswer): void; reject(e: Error): void; timer: NodeJS.Timeout; worker: Worker }>();
  /** Fails the requests sent to `from` (every request when absent); a new thread's requests outlive an old one's exit. */
  const failAll = (error: Error, from?: Worker) => {
    for (const [id, p] of pending) if (!from || p.worker === from) { clearTimeout(p.timer); pending.delete(id); p.reject(error); }
  };
  const roots = new Set<string>();
  const dropRoot = (root: string) => { roots.delete(root); rmSync(root, { recursive: true, force: true }); };
  const start = () => {
    const scratchRoot = mkdtempSync(join(opts.scratchBase ?? tmpdir(), `${SCRATCH_PREFIX}reader-`));
    claimScratch(scratchRoot); roots.add(scratchRoot);
    const w = spawnReader(path, scratchRoot);
    w.once("exit", () => dropRoot(scratchRoot));
    w.unref();
    w.on("message", (m: { id: number; ok: boolean; answer?: WorkAnswer | TargetAnswer; expired?: boolean }) => {
      const p = pending.get(m.id); if (!p) return;
      pending.delete(m.id); clearTimeout(p.timer);
      if (m.ok && m.answer) p.resolve(m.answer); else p.reject(new Error(m.expired ? "work_reader_timeout" : "work_reader_failed"));
    });
    const gone = () => { if (worker === w) worker = undefined; failAll(new Error("work_reader_exited"), w); };
    w.on("error", gone); w.on("exit", gone);
    return w;
  };
  const send = (req: WorkRequest, eventId?: string): Promise<WorkAnswer | TargetAnswer> => {
    worker ??= start();
    const id = ++seq, w = worker;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id); reject(new Error("work_reader_timeout"));
        if (worker === w) worker = undefined;
        failAll(new Error("work_reader_timeout"), w); void w.terminate();
      }, REQUEST_TIMEOUT_MS);
      timer.unref(); pending.set(id, { resolve, reject, timer, worker: w });
      w.postMessage({ id, kind: eventId === undefined ? "answer" : "target", req, eventId, deadline: Date.now() + REQUEST_TIMEOUT_MS });
    });
  };
  return {
    request(req: WorkRequest): Promise<WorkAnswer> { return send(req) as Promise<WorkAnswer>; },
    target(req: WorkRequest, eventId: string): Promise<TargetAnswer> { return send(req, eventId) as Promise<TargetAnswer>; },
    /** Starts the thread and its backward read now, so the window is held before anyone asks. */
    warm(fromIso: string) { worker ??= start(); worker.postMessage({ id: 0, kind: "warm", fromIso }); },
    /** Ends the thread and removes every scratch directory this client created, whether or not an exit event ran. */
    async close() {
      const w = worker; worker = undefined; failAll(new Error("work_reader_closed"));
      try { await w?.terminate(); } finally { for (const root of [...roots]) dropRoot(root); }
    }
  };
}
