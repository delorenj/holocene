import assert from "node:assert/strict";
import { test } from "node:test";
import { createLiveSync } from "./live-sync";

type Model = { status: string; events: string[] };
test("hub snapshots, absolute statuses, event deduplication and both reset paths", async () => {
  let model: Model = { status: "initial", events: [] };
  let resolve!: (m: Model) => void;
  let reads = 0;
  const sync = createLiveSync({
    fetchSnapshot: () => { reads++; return new Promise<Model>(r => { resolve = r; }); },
    getModel: () => model, setModel: m => { model = m; }, fromSnapshot: m => m,
    apply: (m, name, data) => { const d = data as { status?: string; event_id?: string }; if (name === "status" || name === "ready") m.status = d.status!; if (name === "event") m.events.push(d.event_id!); return "ok"; },
    onReset: (m, data) => { m.status = (data as { status: string }).status; return "ok"; },
    dedupeKey: (name, data) => name === "event" ? (data as { event_id: string }).event_id : undefined,
    onLoad: () => {}, bump: () => {}, retryMs: 1, after: () => 0, cancelAfter: () => {}
  });
  const read = sync.read();
  sync.event("status", { status: "discard" });
  sync.event("reset", { status: "reset" });
  sync.event("event", { event_id: "e1" });
  sync.event("event", { event_id: "e1" });
  resolve({ status: "snapshot", events: [] }); await read;
  assert.deepEqual(model, { status: "reset", events: ["e1"] });
  sync.event("status", { status: "first" }); sync.event("status", { status: "second" });
  assert.equal(model.status, "second");
  sync.event("reset", { status: "live reset" });
  assert.equal(model.status, "live reset"); assert.equal(reads, 1);
  sync.dispose();
});

test("failed snapshots retry only on the supplied timer and disposal cancels it", async () => {
  let reads = 0, cancelled = false, timer: (() => void) | undefined;
  const loads: string[] = [];
  const sync = createLiveSync({
    fetchSnapshot: async () => { reads++; throw new Error("offline"); }, getModel: () => ({}), setModel: () => {},
    fromSnapshot: () => ({}), apply: () => "ok", onLoad: load => loads.push(load.status), bump: () => {}, retryMs: 5000,
    after: (fn, ms) => { assert.equal(ms, 5000); timer = fn; return 1; }, cancelAfter: () => { cancelled = true; }
  });
  await sync.read(); assert.equal(reads, 1); assert.deepEqual(loads, ["error"]);
  timer!(); await new Promise<void>(r => setImmediate(r)); assert.equal(reads, 2);
  sync.dispose(); assert.equal(cancelled, true);
});

// DW-33: without onReset, a reset heard during a read means that read's snapshot may predate the cursor loss.
test("a reset during a read queues exactly one more read; a reset while waiting on a retry adds none", async () => {
  type M = { v: number };
  let model: M = { v: 0 };
  const reads: Array<{ resolve: (m: M) => void; reject: (e: Error) => void }> = [];
  let timer: (() => void) | undefined;
  const sync = createLiveSync<M, M>({
    fetchSnapshot: () => new Promise<M>((resolve, reject) => void reads.push({ resolve, reject })),
    getModel: () => model, setModel: (m) => void (model = m), fromSnapshot: (m) => m,
    apply: (m, name, data) => { if (name === "set") m.v = data as number; return "ok"; },
    onLoad: () => {}, bump: () => {}, retryMs: 1, after: (fn) => { timer = fn; return 1; }, cancelAfter: () => {}
  });
  const settle = () => new Promise<void>((r) => setImmediate(r));
  void sync.read();
  sync.event("reset", null); sync.event("reset", null); sync.event("set", 7);
  reads[0].resolve({ v: 1 }); await settle();
  assert.equal(model.v, 7, "frames after the reset still land on the snapshot");
  assert.equal(sync.loaded, false, "still buffering for the read the reset queued");
  assert.equal(reads.length, 2, "two resets during one read: one more read, not two");
  sync.event("set", 8);
  reads[1].resolve({ v: 2 }); await settle();
  assert.equal(reads.length, 2); assert.equal(sync.loaded, true); assert.equal(model.v, 8, "a frame heard during the queued read is newer than its snapshot");
  // A failed read waits on its retry; a reset heard then needs nothing more: the retry is the newer read.
  sync.refetch(); assert.equal(reads.length, 3);
  reads[2].reject(new Error("offline")); await settle();
  sync.event("reset", null); await settle();
  assert.equal(reads.length, 3, "no read beyond the scheduled retry");
  timer!(); await settle(); assert.equal(reads.length, 4);
  reads[3].resolve({ v: 3 }); await settle();
  assert.equal(sync.loaded, true); assert.equal(reads.length, 4); assert.equal(model.v, 3);
  sync.dispose();
});

// A hub-shaped harness: status frames carry the whole document, event frames carry `event_id`, reset carries status.
function hubHarness() {
  let model: Model = { status: "initial", events: [] };
  const reads: Array<(m: Model) => void> = [];
  const sync = createLiveSync<Model, Model>({
    fetchSnapshot: () => new Promise<Model>((r) => void reads.push(r)),
    getModel: () => model,
    setModel: (m) => void (model = m),
    fromSnapshot: (m) => ({ status: m.status, events: [...m.events] }),
    apply: (m, name, data) => {
      const d = data as { status?: string; event_id?: string };
      if (name === "status" || name === "ready") m.status = d.status!;
      else if (name === "event") m.events.push(d.event_id!);
      else return "ignored";
      return "ok";
    },
    onReset: (m, data) => ((m.status = (data as { status: string }).status), "ok"),
    dedupeKey: (name, data) => (name === "event" ? (data as { event_id: string }).event_id : undefined),
    onLoad: () => undefined,
    bump: () => undefined,
    retryMs: 1,
    after: () => 0,
    cancelAfter: () => undefined
  });
  return { sync, reads, model: () => model };
}

test("a status frame heard during the snapshot read lands on top of the snapshot", async () => {
  const h = hubHarness();
  const read = h.sync.read();
  h.sync.event("status", { status: "newer than the snapshot" });
  assert.equal(h.sync.loaded, false);
  h.reads[0]({ status: "snapshot", events: ["e0"] });
  await read;
  assert.deepEqual(h.model(), { status: "newer than the snapshot", events: ["e0"] });
});

test("an event replayed on a current model (a resume after reconnect) is applied once", async () => {
  const h = hubHarness();
  const read = h.sync.read();
  h.reads[0]({ status: "snapshot", events: [] });
  await read;
  h.sync.event("event", { event_id: "e7" }, "b-7");
  h.sync.event("event", { event_id: "e7" }, "c-1");
  h.sync.event("event", { event_id: "e8" }, "c-2");
  assert.deepEqual(h.model().events, ["e7", "e8"]);
});
