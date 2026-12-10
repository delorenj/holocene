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
