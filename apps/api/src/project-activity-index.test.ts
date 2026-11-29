import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { EventStore } from "./event-store.js";
import { pruneEvents, DEFAULT_RETENTION } from "./event-retention.js";
import { cachedWork, computeWork, MAX_HELD_ROWS, toWorkFact } from "./project-activity-work.js";
import { MAX_COMPONENT_ROWS, WORK_BATCH_ROWS, WORK_QUERY_CHUNK } from "./project-activity-index.js";
import { storeWork, storeEvents, createProjectActivity, registerProjectActivityRoutes } from "./project-activity.js";
import { WORK_FACT_TYPES, TIMELINE_WINDOW_MS } from "./project-activity-model.js";

const NOW = Date.parse("2026-11-29T14:00:00Z"), DAY = 86400000;
const iso = (ms: number) => new Date(ms).toISOString();
const projects = ["alpha", "beta", "gamma", "nested"].map(id => ({ id, name: id, repoPath: id === "nested" ? "/repos/alpha/nested" : `/repos/${id}`, indexed: true }));
let sequence = 0;
function insert(s: EventStore, id: string, at: number, data: Record<string, unknown>, extra: Record<string, unknown> = {}, collected = at) {
  const e = { id, type: "bloodbank.agent.tool.completed", time: iso(at), producer: "hermes-agent:director", data, ...extra };
  s.db.prepare("INSERT OR IGNORE INTO events(event_id,stream,sequence,subject,type,source,collected_at,envelope) VALUES (?,?,?,?,?,?,?,?)")
    .run(id, "PRIVATE_REPAIR", ++sequence, e.type, e.type, null, iso(collected), JSON.stringify(e));
}
function harness(s: EventStore, work = storeWork(s)) {
  let now = NOW;
  const app = Fastify();
  registerProjectActivityRoutes(app, createProjectActivity({ projects: async () => ({ projects }), crank: async () => "[]", declaration: async () => ({ commit: "a".repeat(40) }), events: storeEvents(s), work, now: () => now }));
  return { app, advance: () => { now += 6000; }, get: async (url = "/api/modules/project-activity") => {
    const r = await app.inject({ method: "GET", url }); assert.equal(r.statusCode, 200); return r.json();
  } };
}
const signature = (t: any) => ({ lastWorkAt: t.lastWorkAt, work: t.work, actors: t.actors, buckets: t.buckets, workCapped: t.workCapped });

test("HOLOC-81 repair: bounded components match uncapped attribution across late merges, purpose changes, replay, retention and restart", async () => {
  const s = new EventStore(":memory:");
  const work = storeWork(s, { maxRows: 7 });
  const h = harness(s, work);
  try {
    // Components straddle tiny batch boundaries; a late anchor merges two
    // previously independent components and changes purpose retroactively.
    insert(s, "work", NOW - 2 * DAY, { working_directory: "/repos/alpha", invocation_id: "run-a" });
    insert(s, "pathless", NOW - DAY, { parent_invocation_id: "run-a" });
    for (let i = 0; i < 31; i++) insert(s, `tool-${i}`, NOW - (31 - i) * 1000, { working_directory: "/repos/beta" });
    insert(s, "purpose-child", NOW - 5000, { working_directory: "/repos/beta", invocation_id: "late-run" });
    const before = await h.get();
    assert.equal(before.projects.find((p: any) => p.id === "alpha").work.facts, 2);
    const alphaBefore = signature(await h.get("/api/modules/project-activity/alpha/timeline?window=3d"));
    insert(s, "late-purpose", NOW - 6000, { invocation_id: "late-run", parent_invocation_id: "bridge", purpose: "monitoring" }, {}, NOW);
    insert(s, "late-bridge", NOW - 7000, { invocation_id: "bridge", working_directory: "/repos/gamma" }, {}, NOW);
    insert(s, "late-old", NOW - 1.8 * DAY, { working_directory: "/repos/alpha/nested/subdir" }, {}, NOW);
    const count = s.count; insert(s, "work", NOW - 100, { working_directory: "/repos/beta" }); assert.equal(s.count, count, "replay is source-idempotent");
    h.advance();
    const actual = await work(iso(NOW - 3 * DAY), NOW, projects);
    const reference = computeWork(s.activity(0, [...WORK_FACT_TYPES], 60000, true).map(toWorkFact), projects, NOW);
    for (const [id, p] of reference.byProject) {
      const a = actual.summary.byProject.get(id)!;
      assert.equal(a.facts, p.facts, id); assert.equal(a.lastWorkAtMs, p.lastWorkAtMs, id);
      for (const w of ["1h", "24h", "3d"] as const) {
        assert.deepEqual(a.windows[w].buckets, p.windows[w].buckets, `${id}:${w}`);
        assert.deepEqual(a.windows[w].actors, p.windows[w].actors, `${id}:${w}`);
      }
    }
    assert.equal(actual.summary.ignoredRoutine, reference.ignoredRoutine);
    assert.equal(actual.summary.ignoredRoutine, 2, "parent-to-child purpose is directed, not propagated into the parent");
    assert.ok(actual.reader!.materializedRows! <= 7);
    assert.deepEqual(signature(await h.get("/api/modules/project-activity/alpha/timeline?window=3d")), alphaBefore);
    // Remove an in-window tool and its ownership anchor using a deliberately
    // shorter policy. Same reader and rebuilt reader must agree, not resurrect it.
    const pruned = await pruneEvents(s, { ...DEFAULT_RETENTION, telemetryDays: 1.5 }, { now: NOW, yieldBetweenBatches: false });
    assert.ok(pruned.telemetry >= 1);
    const after = await work(iso(NOW - 3 * DAY), NOW, projects);
    const restarted = storeWork(s, { maxRows: 7 });
    assert.deepEqual(after.summary, (await restarted(iso(NOW - 3 * DAY), NOW, projects)).summary);
    assert.equal(after.summary.byProject.has("alpha"), false, "pruned anchor must not remain available for the pathless fact");
    await restarted.close!();
  } finally { await h.app.close(); await work.close!(); s.close(); }
});

test("HOLOC-81 repair: an oversized connected component is unavailable, never a global capped partial aggregate", async () => {
  const s = new EventStore(":memory:");
  for (let i = 0; i < 9; i++) insert(s, `t-${i}`, NOW - 1000, { working_directory: "/repos/beta", invocation_id: "one-connected-run" });
  const work = storeWork(s, { maxRows: 8 }); const h = harness(s, work);
  try {
    const l = await h.get(); assert.equal(l.sources.events.state, "down"); assert.equal(l.coverage.state, "unavailable"); assert.deepEqual(l.projects, []);
    const index = cachedWork(s, { untilComplete: true, maxRows: 8 });
    assert.throws(() => index.answer({ fromIso: iso(NOW - 3 * DAY), nowMs: NOW, projects }), /work_component_limit/); index.close();
  } finally { await h.app.close(); await work.close!(); s.close(); }
});

// Includes the exact prior independent reproduction: alpha two days ago then
// 600001 unrelated beta tools. Additional timestamps exercise every window.
// Opt in because this writes a 600k-row disposable file and restarts the reader.
test("HOLOC-81 repair: above actual 600k retired bound, production worker plus real GET preserve all windows", { skip: !process.env.HOLOC81_OVERFLOW }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "holoc81-overflow-repair-")); const s = new EventStore(join(dir, "events.sqlite3"));
  let work = storeWork(s, { thread: true, observation: () => ({ state: "live", pending: 0, catching_up: false }) });
  const h = harness(s, work);
  const tools = MAX_HELD_ROWS + 1;
  try {
    s.db.exec("BEGIN");
    insert(s, "alpha-only-two-days", NOW - 2 * DAY, { working_directory: "/repos/alpha" });
    insert(s, "gamma-anchor", NOW - 2.5 * DAY, { working_directory: "/repos/gamma", invocation_id: "old-run" }, { type: "bloodbank.agent.invocation.started" });
    const stmt = s.db.prepare("INSERT INTO events(event_id,stream,sequence,subject,type,source,collected_at,envelope) VALUES (?,?,?,?,?,?,?,?)");
    const refs = new Map<string, { facts: number; failed: number; buckets: Map<number, { facts: number; failed: number }>; actors: Map<string, number> }>();
    for (const w of ["1h", "24h", "3d"]) refs.set(w, { facts: 0, failed: 0, buckets: new Map(), actors: new Map() });
    for (let i = 0; i < tools; i++) {
      // Most volume shares the prior review's recent instant; a spread subset
      // checks exact full-axis buckets and the window boundaries independently.
      const at = i < 21017 ? NOW - 3 * DAY + 60000 + Math.floor(i * (3 * DAY - 120000) / 21017) : NOW - 1000;
      const id = `beta-${i}`, type = "bloodbank.agent.tool.completed", actor = `actor-${i % 4}`, failed = i % 17 === 0;
      stmt.run(id, "PRIVATE_REPAIR", ++sequence, type, type, null, iso(at), JSON.stringify({ id, type, time: iso(at), producer: `hermes-agent:${actor}`, data: { working_directory: "/repos/beta", outcome: failed ? "failed" : "success" } }));
      for (const w of ["1h", "24h", "3d"] as const) if (at >= NOW - TIMELINE_WINDOW_MS[w]) {
        const r = refs.get(w)!; r.facts++; r.failed += Number(failed); r.actors.set(actor, (r.actors.get(actor) ?? 0) + 1);
        const index = Math.floor(at / (TIMELINE_WINDOW_MS[w] / 499)), b = r.buckets.get(index) ?? { facts: 0, failed: 0 }; b.facts++; b.failed += Number(failed); r.buckets.set(index, b);
      }
    }
    insert(s, "gamma-late", NOW - 100000, { invocation_id: "old-run" }, { type: "bloodbank.agent.invocation.completed" });
    s.db.exec("COMMIT");
    const from = iso(NOW - 3 * DAY), started = performance.now(); work.warm!(from);
    let ready = await work(from, NOW, projects);
    const limit = Date.now() + 240000;
    while (ready.warming && Date.now() < limit) ready = await work(from, NOW, projects);
    assert.equal(ready.capped, false, "reader finished its bounded warm-up");
    const l = await h.get();
    assert.equal(l.coverage.capped, false); assert.equal(l.sources.events.state, "ok");
    assert.equal(l.projects.find((p: any) => p.id === "alpha").lastWorkAt, iso(NOW - 2 * DAY));
    assert.deepEqual(l.projects.find((p: any) => p.id === "alpha").crank, { open: false, bindings: 0 });
    assert.equal(l.projects.find((p: any) => p.id === "beta").work.facts, tools);
    assert.equal(l.projects.find((p: any) => p.id === "gamma").work.facts, 2);
    assert.ok(l.coverage.reader.materializedRows <= WORK_BATCH_ROWS);
    const alpha = await h.get("/api/modules/project-activity/alpha/timeline?window=3d");
    assert.equal(alpha.work[0].id, "alpha-only-two-days");
    const windows = [];
    for (const w of ["1h", "24h", "3d"] as const) {
      const t = await h.get(`/api/modules/project-activity/beta/timeline?window=${w}`), r = refs.get(w)!;
      const span = TIMELINE_WINDOW_MS[w] / 499;
      assert.deepEqual(t.buckets, [...r.buckets].sort(([a], [b]) => a - b).map(([index, b]) => ({ at: iso(Math.max(NOW - TIMELINE_WINDOW_MS[w], Math.ceil(index * span))), ...b })));
      assert.deepEqual(new Map(t.actors.map((a: any) => [a.actor, a.facts])), r.actors);
      assert.equal(t.work.reduce((n: number, f: any) => n + f.represents.facts, 0), r.facts);
      assert.equal(t.work.reduce((n: number, f: any) => n + f.represents.failed, 0), r.failed);
      assert.ok(t.work.length <= 500 && t.buckets.length <= 500);
      windows.push({ window: w, facts: r.facts, failures: r.failed, markers: t.work.length, buckets: t.buckets.length });
    }
    const warmMs = Math.round(performance.now() - started);
    await work.close!();
    work = storeWork(s, { thread: true }); work.warm!(from);
    let restart = await work(from, NOW, projects);
    while (restart.warming && Date.now() < limit + 240000) restart = await work(from, NOW, projects);
    assert.equal(restart.capped, false); assert.deepEqual(restart.summary, ready.summary);
    console.log(JSON.stringify({ probe: "HOLOC81_OVERFLOW", storeRows: s.count, scalarRows: ready.reader!.heldRows, peakMaterializedRows: ready.reader!.materializedRows, maxComponentRows: MAX_COMPONENT_ROWS, queryChunk: WORK_QUERY_CHUNK, warmAndGETMs: warmMs, readerAnswerMs: ready.reader!.ms, returnedProjects: l.projects.length, alphaLastWorkAt: alpha.lastWorkAt, windows, restart: "identical" }));
  } finally { await h.app.close(); await work.close!(); s.close(); await rm(dir, { recursive: true, force: true }); }
});

// Index sync: deletion detection compares the retained set, not cursor arithmetic.
const REQUEST = (nowMs: number) => ({ fromIso: iso(nowMs - 3 * DAY), nowMs, projects });
function row(s: EventStore, cursor: number | null, id: string, at: number, cwd?: string, extra: Record<string, unknown> = {}) {
  const e = { id, type: "bloodbank.agent.tool.completed", time: iso(at), producer: "hermes-agent:director", data: { ...(cwd === "" ? {} : { working_directory: cwd ?? "/repos/beta" }), ...extra } };
  s.db.prepare("INSERT INTO events(cursor,event_id,stream,sequence,subject,type,source,collected_at,envelope) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(cursor, id, "PRIVATE_REPAIR", ++sequence, e.type, e.type, null, iso(at), JSON.stringify(e));
}
const reference = (s: EventStore, nowMs: number) => computeWork(s.activity(0, [...WORK_FACT_TYPES], 60000, true).map(toWorkFact), projects, nowMs);
const factsOf = (summary: { byProject: Map<string, { facts: number }> }, id: string) => summary.byProject.get(id)?.facts ?? 0;

test("HOLOC-81 sync: cursor holes and appends never rebuild the index", () => {
  const s = new EventStore(":memory:"), index = cachedWork(s, { untilComplete: true });
  try {
    row(s, 10, "a", NOW - 2 * DAY); row(s, 20, "b", NOW - DAY); row(s, 35, "c", NOW - 3600_000);
    assert.equal(factsOf(index.answer(REQUEST(NOW)).summary, "beta"), 3);
    // Redelivered duplicates are ignored by the store but leave gaps in the cursor sequence.
    const delivery = (id: string, sequence: number) => ({ stream: "PRIVATE_REPAIR", sequence, subject: "bloodbank.agent.tool.completed", data: Buffer.from(JSON.stringify({ id, type: "bloodbank.agent.tool.completed", time: iso(NOW - 1000), data: { working_directory: "/repos/beta" } })) });
    s.ingest(delivery("d", 900)); for (let i = 0; i < 5; i++) s.ingest(delivery("d", 900)); s.ingest(delivery("e", 901));
    row(s, 500, "f", NOW - 500);
    const answer = index.answer(REQUEST(NOW));
    assert.equal(factsOf(answer.summary, "beta"), 6);
    assert.equal(index.rebuilds, 0, "holes and appends are not deletions");
    assert.equal(answer.complete, true);
    assert.equal(factsOf(answer.summary, "beta"), factsOf(reference(s, NOW), "beta"));
  } finally { index.close(); s.close(); }
});

test("HOLOC-81 sync: a row committed between the cursor read and the count read is not a deletion", () => {
  const s = new EventStore(":memory:"), index = cachedWork(s, { untilComplete: true });
  try {
    row(s, null, "a", NOW - DAY); row(s, null, "b", NOW - 3600_000);
    index.answer(REQUEST(NOW));
    const read = Object.getOwnPropertyDescriptor(EventStore.prototype, "cursor")!.get!;
    let late = 0;
    Object.defineProperty(s, "cursor", { configurable: true, get() { const head = read.call(s); row(s, null, `late-${++late}`, NOW - 1000); return head; } });
    const raced = index.answer(REQUEST(NOW));
    assert.equal(index.rebuilds, 0, "an append after the head read is not a deletion");
    assert.ok(raced.complete, "caught up to the head it read");
    delete (s as any).cursor;
    const settled = index.answer(REQUEST(NOW));
    assert.equal(settled.complete, true);
    assert.equal(index.rebuilds, 0);
    assert.equal(factsOf(settled.summary, "beta"), 2 + late);
    assert.deepEqual(settled.summary.byProject.get("beta")!.windows, reference(s, NOW).byProject.get("beta")!.windows);
  } finally { index.close(); s.close(); }
});

test("HOLOC-81 sync: the hourly prune of telemetry older than the window expires rows without a rebuild", async () => {
  const s = new EventStore(":memory:"), index = cachedWork(s, { untilComplete: true });
  try {
    row(s, null, "old", NOW - 2.9 * DAY); row(s, null, "mid", NOW - 1.5 * DAY); row(s, null, "recent", NOW - 3600_000);
    assert.equal(factsOf(index.answer(REQUEST(NOW)).summary, "beta"), 3);
    const later = NOW + DAY;
    row(s, null, "fresh", later - 3600_000);
    const pruned = await pruneEvents(s, DEFAULT_RETENTION, { now: later, yieldBetweenBatches: false });
    assert.equal(pruned.telemetry, 1, "only the row older than three days at prune time is deleted");
    const answer = index.answer(REQUEST(later));
    assert.equal(index.rebuilds, 0, "an out-of-window prune expires from the index");
    assert.equal(answer.complete, true);
    assert.equal(factsOf(answer.summary, "beta"), 3);
    assert.deepEqual(answer.summary.byProject.get("beta")!.windows, reference(s, later).byProject.get("beta")!.windows);
  } finally { index.close(); s.close(); }
});

test("HOLOC-81 sync: a prune that leaves a hole at the window start does not rebuild", async () => {
  const s = new EventStore(":memory:"), index = cachedWork(s, { untilComplete: true });
  try {
    // Durable (non-telemetry) history below the window survives the prune, so the oldest row is
    // not the pruned one. The telemetry row just inside the window start is deleted once it ages out.
    const durable = "bloodbank.conversation.turn.completed", MIN = 60_000;
    const typed = (id: string, type: string, at: number) => s.db.prepare("INSERT INTO events(event_id,stream,sequence,subject,type,source,collected_at,envelope) VALUES (?,?,?,?,?,?,?,?)")
      .run(id, "PRIVATE_REPAIR", ++sequence, type, type, null, iso(at), JSON.stringify({ id, type, time: iso(at), producer: "hermes-agent:director", data: { working_directory: "/repos/beta" } }));
    typed("turn-older", durable, NOW - 3 * DAY - 60 * MIN);
    row(s, null, "tool-edge", NOW - 3 * DAY + 10 * MIN); row(s, null, "tool-mid", NOW - 2 * DAY); row(s, null, "tool-recent", NOW - 60 * MIN);
    assert.equal(factsOf(index.answer(REQUEST(NOW)).summary, "beta"), 3);
    const pruned = await pruneEvents(s, DEFAULT_RETENTION, { now: NOW + 20 * MIN, yieldBetweenBatches: false });
    assert.equal(pruned.telemetry, 1, "the edge tool row is deleted");
    assert.ok(s.cursorAtOrAfter(iso(NOW + 25 * MIN - 3 * DAY)) < s.windowStartCursor(iso(NOW + 25 * MIN - 3 * DAY)), "the window start lands on a hole before the first retained row");
    const later = NOW + 25 * MIN, answer = index.answer(REQUEST(later));
    assert.equal(index.rebuilds, 0, "pruning rows older than the window never rebuilds");
    assert.equal(answer.complete, true);
    assert.equal(factsOf(answer.summary, "beta"), factsOf(reference(s, later), "beta"));
    assert.equal(factsOf(answer.summary, "beta"), 2, "tool-mid and tool-recent");
    assert.deepEqual(answer.summary.byProject.get("beta")!.windows, reference(s, later).byProject.get("beta")!.windows);
  } finally { index.close(); s.close(); }
});

test("HOLOC-81 sync: a real in-window deletion still rebuilds and does not resurrect its anchor", () => {
  const s = new EventStore(":memory:"), index = cachedWork(s, { untilComplete: true });
  try {
    row(s, null, "first", NOW - 2.5 * DAY);
    row(s, null, "anchor", NOW - 2 * DAY, "/repos/alpha", { invocation_id: "run-a" });
    row(s, null, "pathless", NOW - DAY, "", { parent_invocation_id: "run-a" });
    row(s, null, "recent", NOW - 3600_000);
    assert.equal(factsOf(index.answer(REQUEST(NOW)).summary, "alpha"), 2);
    s.db.prepare("DELETE FROM events WHERE event_id=?").run("anchor");
    const answer = index.answer(REQUEST(NOW));
    assert.equal(index.rebuilds, 1);
    assert.equal(factsOf(answer.summary, "alpha"), 0, "the pathless fact lost its anchor");
    assert.equal(factsOf(answer.summary, "beta"), 2);
    assert.equal(answer.complete, true);
    assert.deepEqual(answer.summary.byProject.get("beta")!.windows, reference(s, NOW).byProject.get("beta")!.windows);
    index.answer(REQUEST(NOW));
    assert.equal(index.rebuilds, 1, "one deletion rebuilds once");
  } finally { index.close(); s.close(); }
});

test("HOLOC-81 sync: deleting the oldest rows only moves the window start", () => {
  const s = new EventStore(":memory:"), index = cachedWork(s, { untilComplete: true });
  try {
    row(s, null, "anchor", NOW - 2 * DAY, "/repos/alpha", { invocation_id: "run-a" });
    row(s, null, "pathless", NOW - DAY, "", { parent_invocation_id: "run-a" });
    row(s, null, "recent", NOW - 3600_000);
    assert.equal(factsOf(index.answer(REQUEST(NOW)).summary, "alpha"), 2);
    s.db.prepare("DELETE FROM events WHERE event_id=?").run("anchor");
    const answer = index.answer(REQUEST(NOW));
    assert.equal(index.rebuilds, 0, "a pruned prefix expires from the index");
    assert.equal(factsOf(answer.summary, "alpha"), 0);
    assert.deepEqual([...answer.summary.byProject.keys()], [...reference(s, NOW).byProject.keys()]);
  } finally { index.close(); s.close(); }
});

test("HOLOC-81 sync: a deletion of a non-work event never rebuilds", () => {
  const s = new EventStore(":memory:"), index = cachedWork(s, { untilComplete: true });
  try {
    row(s, null, "work", NOW - 3600_000);
    s.db.prepare("INSERT INTO events(event_id,stream,sequence,subject,type,collected_at,envelope) VALUES ('noise','S',1,'x','bloodbank.llm.allowance.observed',?,'{}')").run(iso(NOW - 1000));
    index.answer(REQUEST(NOW)); s.db.prepare("DELETE FROM events WHERE event_id='noise'").run(); index.answer(REQUEST(NOW));
    assert.equal(index.rebuilds, 0);
  } finally { index.close(); s.close(); }
});

test("HOLOC-81 ceiling: one connected component materializes whole, past the 20k batch, up to the 600k bound", () => {
  const s = new EventStore(":memory:");
  try {
    // Independent tools batch at WORK_BATCH_ROWS; one long-lived pane links all of its rows into one component.
    const total = WORK_BATCH_ROWS + 500;
    s.db.exec("BEGIN");
    const stmt = s.db.prepare("INSERT INTO events(event_id,stream,sequence,subject,type,source,collected_at,envelope) VALUES (?,?,?,?,?,?,?,?)");
    for (let i = 0; i < total; i++) {
      const at = NOW - 3600_000 + i, e = { id: `pane-${i}`, type: "bloodbank.agent.tool.completed", time: iso(at), producer: "hermes-agent:director", data: { working_directory: "/repos/beta", zellij_session_name: "main", zellij_pane_id: "7" } };
      stmt.run(e.id, "PRIVATE_REPAIR", ++sequence, e.type, e.type, null, iso(at), JSON.stringify(e));
    }
    s.db.exec("COMMIT");
    const index = cachedWork(s, { untilComplete: true });
    const answer = index.answer(REQUEST(NOW));
    assert.equal(factsOf(answer.summary, "beta"), total);
    assert.equal(answer.materializedRows, total, "the whole shared-pane component is in memory at once");
    assert.ok(answer.materializedRows > WORK_BATCH_ROWS && answer.materializedRows <= MAX_COMPONENT_ROWS);
    index.close();
    const small = cachedWork(s, { untilComplete: true, maxRows: WORK_BATCH_ROWS });
    assert.throws(() => small.answer(REQUEST(NOW)), /work_component_limit/, "a component over the configured bound fails, it is never truncated");
    small.close();
  } finally { s.close(); }
});
