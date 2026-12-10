import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BOARD_EVENTS,
  BOARD_STREAM_URL,
  createBoardSync,
  subscribeBoard,
} from "./board-live";
import { emptyModel } from "./board-model";
import { live, snapshot } from "./fixtures";
test("binding subscribes only to board events", () => {
  let url = "";
  const names: string[] = [];
  const close = subscribeBoard({
    onEvent() {},
    onStatus() {},
    createSource: (u) => {
      url = u;
      return {
        addEventListener: (n: string) => {
          names.push(n);
        },
        removeEventListener() {},
        close() {},
      };
    },
  });
  assert.equal(url, BOARD_STREAM_URL);
  for (const name of BOARD_EVENTS) assert.ok(names.includes(name));
  close();
});
test("sync applies reset and deduplicates events", async () => {
  let model = emptyModel();
  let resets = 0,
    bumps = 0;
  const sync = createBoardSync({
    fetchSnapshot: async () => snapshot,
    getModel: () => model,
    setModel: (m) => {
      model = m;
    },
    onLoad() {},
    bump: () => {
      bumps++;
    },
    retryMs: 5000,
    after: () => 0,
    cancelAfter() {},
    onHistoryReset: () => {
      resets++;
    },
  });
  await sync.read();
  sync.event("reset", {
    status: { ...live, registry: { ...live.registry, rev: 8 } },
  });
  assert.equal(model.status?.registry.rev, 8);
  assert.equal(resets, 1);
  sync.event("event", { event_id: "x" });
  sync.event("event", { event_id: "x" });
  assert.equal(bumps, 4);
  sync.dispose();
});

test("No data reports problem and schedules snapshot retry", async () => {
  let model = emptyModel();
  const loads: { status: string; error?: string }[] = [];
  const delays: number[] = [];
  const sync = createBoardSync({
    fetchSnapshot: async () => {
      throw new Error("MDH_HUB_DOWN: connect ECONNREFUSED");
    },
    getModel: () => model,
    setModel: (value) => {
      model = value;
    },
    onLoad: (value) => loads.push(value),
    bump() {},
    retryMs: 5000,
    after: (_fn, ms) => {
      delays.push(ms);
      return 1;
    },
    cancelAfter() {},
  });
  await sync.read();
  assert.deepEqual(loads.at(-1), {
    status: "error",
    error: "MDH_HUB_DOWN: connect ECONNREFUSED",
  });
  assert.deepEqual(delays, [5000]);
  sync.dispose();
});
