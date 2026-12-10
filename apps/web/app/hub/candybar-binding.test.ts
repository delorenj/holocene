import assert from "node:assert/strict";
import { test } from "node:test";
import { STREAM_EVENTS, subscribeSchedule } from "../candybar/schedule-stream";
import { createScheduleSync } from "../candybar/schedule-sync";
import { emptyModel, fireKey, type Model } from "../candybar/schedule-model";
import type { SchedulePayload } from "../candybar/types";

// Candybar is the shared client's first caller. Its own tests live beside it and stay unchanged; these pin what its
// bindings hand the shared modules: the stream URL and window, every Candybar frame name, and the archived carry-over.

class Source extends EventTarget {
  closed = false;
  constructor(readonly url: string) {
    super();
  }
  close() {
    this.closed = true;
  }
}

test("the schedule stream subscribes to Candybar's route with its window and delivers every Candybar frame", () => {
  const sources: Source[] = [];
  const got: string[] = [];
  const close = subscribeSchedule({
    from: "2026-11-03T05:00:00.000Z",
    to: "2026-11-04T05:00:00.000Z",
    createSource: (url) => (sources.push(new Source(url)), sources.at(-1)! as unknown as EventSource),
    onEvent: (name) => got.push(name),
    onStatus: () => undefined
  });
  const url = new URL(sources[0].url, "http://x");
  assert.equal(url.pathname, "/api/modules/candybar/schedule/stream");
  assert.equal(url.searchParams.get("from"), "2026-11-03T05:00:00.000Z");
  assert.equal(url.searchParams.get("to"), "2026-11-04T05:00:00.000Z");
  assert.deepEqual(
    [...STREAM_EVENTS],
    ["ready", "invocation.started", "invocation.completed", "skip.applied", "definition.changed", "current.advanced", "reset"]
  );
  for (const name of STREAM_EVENTS) sources[0].dispatchEvent(new MessageEvent(name, { data: "{}" }));
  assert.deepEqual(got, [...STREAM_EVENTS]);
  close();
});

test("a candybar the stream archived stays out of a later snapshot that still lists it", async () => {
  const ID = "01a1794f-e281-7276-ba6a-cd58a1050dd5";
  const T1 = "2026-11-03T21:30:00+00:00";
  const snapshot: SchedulePayload = {
    generated_at: "2026-11-03T21:28:30.000Z",
    from: "2026-11-03T05:00:00.000Z",
    to: "2026-11-04T05:00:00.000Z",
    candybars: [{ id: ID, name: "sync-jim-dropbox", schedule: "*/10 * * * *", noise: false }],
    rows: [[0, T1, "upcoming", null, 0]]
  };
  let model: Model = emptyModel();
  const sync = createScheduleSync({
    fetchSnapshot: async () => snapshot,
    getModel: () => model,
    setModel: (m) => void (model = m),
    onLoad: () => undefined,
    bump: () => undefined,
    retryMs: 5_000,
    after: () => 0,
    cancelAfter: () => undefined
  });
  await sync.read();
  assert.ok(model.fires.has(fireKey(ID, T1)));
  sync.event("definition.changed", { candybarId: ID, definition: { archived: true } });
  assert.equal(model.fires.has(fireKey(ID, T1)), false);
  sync.refetch();
  await new Promise<void>((r) => setImmediate(r));
  assert.equal(sync.loaded, true);
  assert.equal(model.fires.has(fireKey(ID, T1)), false, "the archived candybar carried over the snapshot read");
  sync.dispose();
});
