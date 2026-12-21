import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EventStore } from "./event-store.js";
import { attributeWorkFacts, workSummaryAccumulator, WORK_FACT_TYPES, WORK_WINDOW_MS, type WorkFact } from "./project-activity-model.js";
import { toWorkFact, type WorkRequest } from "./project-activity-work.js";
import { claimScratch, SCRATCH_PREFIX } from "./project-activity-scratch.js";

export const WORK_QUERY_CHUNK = 4_000;
export const MAX_COMPONENT_ROWS = 600_000;
export const WORK_BATCH_ROWS = 20_000;

/** A conservative partition: every relationship the attribution model can use
 * connects these components. Extra connections are safe; splitting a real edge
 * is not. Event causes, invocation/command aliases, child sessions and native
 * session continuity all stay together, including anchors arriving later. */
function evidenceKeys(f: WorkFact): string[] {
  const keys = [`e:${f.id}`];
  if (f.causationId) keys.push(`e:${f.causationId}`);
  for (const id of [f.invocationId, f.parentInvocationId, f.commandId]) if (id) keys.push(`i:${id}`);
  // Child inheritance can cross producers and compares both native and correlation ids.
  for (const id of [f.correlationId, f.threadId, f.nativeSessionId, f.childSessionId]) if (id) keys.push(`s:${id}`);
  if (f.session && f.pane !== undefined) keys.push(JSON.stringify(["pane", f.producer ?? f.actorAgent ?? f.cli ?? "agent", f.cli, f.session, f.pane]));
  return [...new Set(keys)];
}

/** Rebuildable, time-retained scalar index on scratch disk, never the source DB.
 * No global row eviction. Memory holds whole causal components only: many small
 * components share a batch of at most WORK_BATCH_ROWS, but a single connected
 * component is never split, so one shared pane or invocation tree materializes
 * entirely, up to maxRows (MAX_COMPONENT_ROWS). Oversized connected components
 * fail explicitly rather than silently changing purpose/ownership or dropping work. */
export class WorkIndex {
  private readonly dir: string;
  private readonly db: DatabaseSync;
  /** The index holds every work row with low <= cursor <= high that the source retained when it was read. */
  private low = 0;
  private high = -1;
  stats = { sync: 0, summarize: 0, target: 0 };
  /** Full rebuilds so far. A healthy collection never adds to it; only a real in-window deletion does. */
  rebuilds = 0;
  private readonly pick;
  private readonly putKey;
  private readonly mergeKeys;
  private readonly mergeRows;
  private readonly insert;
  constructor(private readonly store: EventStore, private readonly chunk = WORK_QUERY_CHUNK, private readonly maxRows = MAX_COMPONENT_ROWS, scratchRoot = tmpdir()) {
    this.dir = mkdtempSync(join(scratchRoot, `${SCRATCH_PREFIX}index-`));
    claimScratch(this.dir);
    this.db = new DatabaseSync(join(this.dir, "scalars.sqlite3"));
    const index = this;
    store.onClose(() => index.close());
    this.db.exec(`PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-4096; PRAGMA temp_store=FILE; PRAGMA max_page_count=524288;
      CREATE TABLE facts(cursor INTEGER PRIMARY KEY, component INTEGER NOT NULL, fact TEXT NOT NULL);
      CREATE INDEX facts_component ON facts(component,cursor);
      CREATE TABLE keys(key TEXT PRIMARY KEY, component INTEGER NOT NULL, last_cursor INTEGER NOT NULL);
      CREATE INDEX keys_component ON keys(component);`);
    this.pick = this.db.prepare("SELECT component FROM keys WHERE key=?");
    this.putKey = this.db.prepare("INSERT INTO keys VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET last_cursor=MAX(last_cursor,excluded.last_cursor)");
    this.mergeKeys = this.db.prepare("UPDATE keys SET component=? WHERE component=?");
    this.mergeRows = this.db.prepare("UPDATE facts SET component=? WHERE component=?");
    this.insert = this.db.prepare("INSERT OR IGNORE INTO facts VALUES (?,?,?)");
  }
  private closed = false;
  close() { if (this.closed) return; this.closed = true; this.db.close(); rmSync(this.dir, { recursive: true, force: true }); }
  private add(after: number, before: number) {
    const rows = this.store.activity(after, [...WORK_FACT_TYPES], this.chunk, true, before);
    this.db.exec("BEGIN");
    try {
      for (const row of rows) {
        const fact = toWorkFact(row), keys = evidenceKeys(fact);
        const components = new Set(keys.map(k => this.pick.get(k)?.component).filter((v): v is number => typeof v === "number"));
        const component = components.size ? Math.min(...components) : row.cursor;
        for (const prior of components) if (prior !== component) { this.mergeRows.run(component, prior); this.mergeKeys.run(component, prior); }
        for (const key of keys) this.putKey.run(key, component, row.cursor);
        this.insert.run(row.cursor, component, JSON.stringify(fact));
      }
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  invalidate() { this.reset(this.store.cursor); this.rebuilds++; }
  private reset(head: number) {
    this.db.exec("DELETE FROM facts; DELETE FROM keys"); this.low = head + 1; this.high = head;
  }
  private indexed() {
    return Number(this.db.prepare("SELECT COUNT(*) AS n FROM facts WHERE cursor>=? AND cursor<=?").get(this.low, this.high)!.n);
  }
  sync(fromIso: string, budgetMs: number) {
    this.stats.sync++;
    const head = this.store.cursor;
    if (this.high < 0) this.reset(head);
    else if (head < this.high) {
      // The newest rows are gone. If any were indexed the held set is wrong; if none were
      // (deleted noise) the held range just ends earlier.
      const lost = Number(this.db.prepare("SELECT COUNT(*) AS n FROM facts WHERE cursor>?").get(head)!.n);
      if (lost) { this.rebuilds++; this.reset(head); } else this.high = head;
    }
    const target = this.store.windowStartCursor(fromIso);
    // The window start moving forward is how retention normally looks: rows (and the anchors
    // that only they supplied) fall out of the window. Expire them before judging deletions.
    if (target > this.low) {
      this.db.prepare("DELETE FROM facts WHERE cursor<?").run(target);
      this.db.prepare("DELETE FROM keys WHERE last_cursor<?").run(target);
      this.low = target;
      this.high = Math.max(this.high, target - 1);
    }
    // A deletion inside the held range invalidates anchors as well as detail, so the index is
    // rebuilt from the retained source rather than resurrecting a pruned fact. The test compares
    // the retained work rows in [low, high] with the indexed ones: a row appended after the head
    // read, a cursor hole left by a redelivered duplicate, and a prune older than the window
    // start all leave that equality intact.
    if (this.countHeld() !== this.indexed()) { this.rebuilds++; this.reset(head); }
    const stop = Date.now() + budgetMs;
    // Forward catch-up is sliced too; a live flood must not monopolise a request.
    while (this.high < head && Date.now() < stop) {
      const to = Math.min(head, this.high + this.chunk);
      this.add(this.high, to + 1); this.high = to;
    }
    while (this.low > target && Date.now() < stop) this.backfill(target);
    return { complete: this.low <= target && this.high === head, target };
  }
  private countHeld() { return this.store.countTypesBetween([...WORK_FACT_TYPES], this.low, this.high); }
  backfill(target: number): boolean {
    if (this.low <= target) return false;
    const from = Math.max(target, this.low - this.chunk);
    this.add(from - 1, this.low); this.low = from;
    return this.low > target;
  }
  /** Inspect only the causal component containing this event; oversized components fail closed. */
  target(req: WorkRequest, id: string) {
    this.stats.target++;
    const component = this.pick.get(`e:${id}`)?.component;
    if (typeof component !== "number") return { facts: [], rows: 0 };
    const facts: WorkFact[] = [];
    for (const row of this.db.prepare("SELECT fact FROM facts WHERE component=? ORDER BY cursor").iterate(component)) {
      if (facts.length >= WORK_BATCH_ROWS) throw new Error("source_component_limit");
      facts.push(JSON.parse(String(row.fact)) as WorkFact);
    }
    const result = attributeWorkFacts(facts, req.projects, req.nowMs, req.nowMs - WORK_WINDOW_MS);
    return { facts: [...result.byProject].flatMap(([projectId, work]) => work.facts.filter(f => f.id === id).map(fact => ({ projectId, fact }))), rows: facts.length };
  }
  summarize(req: WorkRequest, deadline: number) {
    this.stats.summarize++;
    const fold = workSummaryAccumulator(req.nowMs);
    let facts: WorkFact[] = [], batch: WorkFact[] = [], previous = -1, peak = 0, scanned = 0;
    const flush = () => {
      if (Date.now() > deadline) throw new Error("work_reader_timeout");
      if (!batch.length) return;
      peak = Math.max(peak, batch.length);
      fold.add(attributeWorkFacts(batch, req.projects, req.nowMs, req.nowMs - WORK_WINDOW_MS)); batch = [];
    };
    const component = () => {
      if (batch.length + facts.length > Math.min(this.maxRows, WORK_BATCH_ROWS)) flush();
      if (facts.length > WORK_BATCH_ROWS) { batch = facts; facts = []; flush(); }
      else { batch.push(...facts); facts = []; }
    };
    // iterate(), not all(): SQLite's index supplies component order without a
    // global JS array or global sort. Complete components alone are batched.
    for (const row of this.db.prepare("SELECT component,fact FROM facts ORDER BY component,cursor").iterate()) {
      if (row.component !== previous) { component(); previous = Number(row.component); }
      if (facts.length >= this.maxRows) throw new Error("work_component_limit");
      if (facts.length + batch.length >= Math.min(this.maxRows, WORK_BATCH_ROWS)) flush();
      facts.push(JSON.parse(String(row.fact)) as WorkFact); scanned++;
      peak = Math.max(peak, facts.length + batch.length);
      if (scanned % this.chunk === 0 && Date.now() > deadline) throw new Error("work_reader_timeout");
    }
    component(); flush();
    return { summary: fold.finish(), rows: scanned, materializedRows: peak };
  }
}
