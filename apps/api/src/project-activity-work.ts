// HOLOC-81: project work over the whole 3-day window without a row cap.
//
// The live bus collects ~200k work facts in 3 days, almost all of them per-tool
// rows whose envelopes average ~9 KB. Reading them with json_extract costs about
// 0.4 ms a row, and attributing all of them about 3 s, so neither may run on the
// API's event loop per request. Instead one reader thread keeps the window's
// scalar rows in memory (each row is read once: new rows forward on every
// refresh, older rows backward in small chunks after a start) and runs the
// unchanged HOLOC-77 attribution there. The API thread gets back a per-project
// summary (counts, last work, the timeline selections and board links), never
// every attributed fact.
//
// Bounds (criterion 3):
// - Query: every read covers at most CHUNK_CURSORS cursors (one SQL statement,
//   at most that many rows); a request reads backward for at most
//   BACKFILL_SLICE_MS and then answers with the window marked warming.
// - Held rows: at most MAX_HELD_ROWS; past it the oldest are dropped and every
//   answer says truncated (coverage capped), never complete.
// - Output: per project and window at most TIMELINE_WORK_CAP facts and as many
//   buckets (exact totals; a sampled fact carries its slice's), plus at most
//   100 board links.
// - Concurrency: one reader thread per store answers requests one at a time; the
//   API keeps one in-flight snapshot (project-activity.ts), recomputes at most
//   every LIVE_SNAPSHOT_TTL_MS and serves the previous one meanwhile. A request
//   the reader does not answer in REQUEST_TIMEOUT_MS reports the source down, and
//   the thread skips it rather than attributing for a caller that has gone.
// - Cost: every answer reports its held rows and elapsed ms (coverage.reader).
// - Restart: nothing is persisted; a new process reads the window again (about a
//   minute at live volume), reporting it as warming until it is complete.
import { Worker } from "node:worker_threads";
import type { ProjectRecord } from "./hub-model.js";
import type { ActivityRow as StoreActivityRow, EventStore } from "./event-store.js";
import { attributeWorkFacts, summarizeWork, WORK_FACT_TYPES, WORK_WINDOW_MS, type WorkFact, type WorkSummary } from "./project-activity-model.js";

const TYPES = [...WORK_FACT_TYPES];
/** Cursor span per read. Work facts are ~30% of the bus, so a chunk is ~1,200 rows (~0.5 s). */
const CHUNK_CURSORS = 4_000;
/** A request waits this long for the reader before it reports the event source down. */
const REQUEST_TIMEOUT_MS = 60_000;
/** At most this long of backward reading per request; the rest continues between requests. */
const BACKFILL_SLICE_MS = 1_500;
/** Hard bound on held rows (~3x the live window in Nov 2026). Past it the oldest rows are dropped and
 * every answer reports the window as truncated, never as complete. */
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

/** The window's work rows, held in cursor order. Every work row with low <= cursor <= high is held. */
export class WorkRowCache {
  private cursors: number[] = [];
  private facts: WorkFact[] = [];
  private low = 0;
  private high = -1;
  /** The bound dropped rows inside the window. */
  private truncated = false;
  constructor(private readonly store: EventStore, private readonly chunk = CHUNK_CURSORS, private readonly maxRows = MAX_HELD_ROWS) {}

  private trim() {
    const over = this.facts.length - this.maxRows;
    if (over <= 0) return;
    this.cursors.splice(0, over); this.facts.splice(0, over);
    this.low = (this.cursors[0] ?? this.high + 1); this.truncated = true;
  }

  /** Reads every row collected since the last sync and drops rows collected before the window. */
  sync(fromIso: string): { complete: boolean; truncated: boolean; target: number } {
    const head = this.store.cursor;
    if (this.high < 0 || head < this.high) { // first sync, or the store was replaced
      this.cursors = []; this.facts = []; this.low = head + 1; this.high = head; this.truncated = false;
    }
    while (this.high < head) {
      const upTo = Math.min(head, this.high + this.chunk);
      for (const row of this.store.activity(this.high, TYPES, this.chunk, true, upTo + 1)) {
        this.cursors.push(row.cursor); this.facts.push(toWorkFact(row));
      }
      this.high = upTo;
      this.trim();
    }
    const target = this.store.cursorAtOrAfter(fromIso);
    if (target >= this.low) {
      let drop = 0;
      while (drop < this.cursors.length && this.cursors[drop] < target) drop++;
      this.cursors.splice(0, drop); this.facts.splice(0, drop); this.low = target; this.truncated = false;
    }
    return { complete: this.low <= target, truncated: this.truncated, target };
  }

  /** Reads one chunk further back toward `target`. False once the window is fully held. */
  backfill(target: number): boolean {
    if (this.low <= target || this.truncated) return false;
    const from = Math.max(target, this.low - this.chunk);
    const rows = this.store.activity(from - 1, TYPES, this.chunk, true, this.low);
    this.cursors.unshift(...rows.map((r) => r.cursor)); this.facts.unshift(...rows.map(toWorkFact));
    this.low = from;
    this.trim();
    return this.low > target && !this.truncated;
  }

  held(): WorkFact[] { return this.facts; }
}

export type WorkRequest = { fromIso: string; nowMs: number; projects: ProjectRecord[] };
/** `complete`: every work row of the window is held. Otherwise `truncated` says the row bound
 * dropped the oldest rows; when it is false, older rows are still being read after a start. */
export type WorkAnswer = { summary: WorkSummary; complete: boolean; truncated: boolean; rows: number; ms: number };

/** In-process reader over a store (tests, and the body of the reader thread). `untilComplete` reads the
 * whole window before answering; otherwise a request reads backward for at most BACKFILL_SLICE_MS. */
export function cachedWork(store: EventStore, opts: { untilComplete?: boolean; chunk?: number; maxRows?: number } = {}) {
  const cache = new WorkRowCache(store, opts.chunk, opts.maxRows);
  let target: number | undefined;
  const fill = (budgetMs: number) => {
    if (target === undefined) return;
    const stop = Date.now() + budgetMs;
    while (cache.backfill(target)) if (Date.now() >= stop) return;
  };
  return {
    answer(req: WorkRequest): WorkAnswer {
      const started = performance.now();
      let state = cache.sync(req.fromIso);
      target = state.target;
      if (!state.complete && !state.truncated) { fill(opts.untilComplete ? Infinity : BACKFILL_SLICE_MS); state = cache.sync(req.fromIso); }
      const facts = cache.held();
      const summary = computeWork(facts, req.projects, req.nowMs);
      return { summary, complete: state.complete, truncated: state.truncated, rows: facts.length, ms: Math.round(performance.now() - started) };
    },
    /** One backward chunk; false when there is nothing left to read. */
    step(): boolean { return target !== undefined && cache.backfill(target); },
    warm(fromIso: string) { target = cache.sync(fromIso).target; }
  };
}

function spawnReader(path: string): Worker {
  if (!import.meta.url.endsWith(".ts")) return new Worker(new URL("./project-activity-worker.js", import.meta.url), { workerData: { path } });
  // Under tsx (tests) the thread does not inherit tsx's resolver: register it there first.
  const entry = JSON.stringify(new URL("./project-activity-worker.ts", import.meta.url).href);
  return new Worker(`import("tsx/esm/api").then((m) => { m.register(); return import(${entry}); })`, { eval: true, workerData: { path } });
}

/** Client of the reader thread. One thread per store, started on first use (or `warm`), restarted after a crash. */
export function workerWork(path: string) {
  let worker: Worker | undefined;
  let seq = 0;
  const pending = new Map<number, { resolve(a: WorkAnswer): void; reject(e: Error): void; timer: NodeJS.Timeout; worker: Worker }>();
  /** Fails the requests sent to `from` (every request when absent); a new thread's requests outlive an old one's exit. */
  const failAll = (error: Error, from?: Worker) => {
    for (const [id, p] of pending) if (!from || p.worker === from) { clearTimeout(p.timer); pending.delete(id); p.reject(error); }
  };
  const start = () => {
    const w = spawnReader(path);
    w.unref();
    w.on("message", (m: { id: number; ok: boolean; answer?: WorkAnswer; expired?: boolean }) => {
      const p = pending.get(m.id); if (!p) return;
      pending.delete(m.id); clearTimeout(p.timer);
      if (m.ok && m.answer) p.resolve(m.answer); else p.reject(new Error(m.expired ? "work_reader_timeout" : "work_reader_failed"));
    });
    const gone = () => { if (worker === w) worker = undefined; failAll(new Error("work_reader_exited"), w); };
    w.on("error", gone); w.on("exit", gone);
    return w;
  };
  return {
    request(req: WorkRequest): Promise<WorkAnswer> {
      worker ??= start();
      const id = ++seq, w = worker;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error("work_reader_timeout")); }, REQUEST_TIMEOUT_MS);
        timer.unref();
        pending.set(id, { resolve, reject, timer, worker: w });
        // The thread skips a request whose caller already gave up, so a slow catch-up never queues attributions.
        w.postMessage({ id, kind: "answer", req, deadline: Date.now() + REQUEST_TIMEOUT_MS });
      });
    },
    /** Starts the thread and its backward read now, so the window is held before anyone asks. */
    warm(fromIso: string) { worker ??= start(); worker.postMessage({ id: 0, kind: "warm", fromIso }); },
    async close() { const w = worker; worker = undefined; failAll(new Error("work_reader_closed")); await w?.terminate(); }
  };
}
