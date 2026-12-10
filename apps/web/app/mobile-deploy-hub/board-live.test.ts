import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BOARD_EVENTS,
  BOARD_STREAM_URL,
  createBoardSync,
  startBoard,
  subscribeBoard,
} from "./board-live";
import { emptyModel, type Pool } from "./board-model";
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
  assert.equal(url, "/api/modules/mobile-deploy-hub/stream");
  assert.equal(BOARD_STREAM_URL, url);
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

class FakeSource extends EventTarget {
  closed = false;
  constructor(readonly url: string) {
    super();
  }
  close() {
    this.closed = true;
  }
  emit(name: string, data: unknown, id = "") {
    this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data), lastEventId: id }));
  }
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("the page's board reads the status snapshot, applies stream frames and re-reads pools on a new rev", async () => {
  const requests: string[] = [];
  const sources: FakeSource[] = [];
  const pools: Pool[][] = [];
  let renders = 0;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    const body = url.endsWith("/status")
      ? snapshot
      : { source: { name: "mobile-deploy-hub/pools", value: "live", down: false }, pools: { rev: 7, pools: [{ name: `p${requests.length}`, kind: "named", members: [], gate: null }] } };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  const board = startBoard({
    fetchImpl,
    createSource: (url) => {
      const source = new FakeSource(url);
      sources.push(source);
      return source as unknown as EventSource;
    },
    after: () => 0,
    cancelAfter() {},
    render: () => {
      renders++;
    },
    onLoad() {},
    onStream() {},
    onPools: (value) => pools.push(value),
    onPoolSource() {},
  });
  await settle();
  assert.equal(sources[0].url, "/api/modules/mobile-deploy-hub/stream");
  assert.deepEqual(requests, ["/api/modules/mobile-deploy-hub/status", "/api/modules/mobile-deploy-hub/pools"]);
  assert.equal(board.model().status?.registry.rev, 7);
  assert.equal(pools.length, 1);
  const rendersAfterLoad = renders;

  // A status frame is the whole document: the S26 is gone, the rev moves, and the pools are read again.
  const next = { ...live, registry: { rev: 8, resources: [live.registry.resources[1]] } };
  sources[0].emit("status", { type: "status", seq: 2, status: next }, "b-2");
  await settle();
  assert.equal(board.model().status?.registry.rev, 8);
  assert.deepEqual(board.model().status?.registry.resources.map((r) => r.id), ["emu"]);
  assert.ok(renders > rendersAfterLoad);
  assert.deepEqual(requests.slice(2), ["/api/modules/mobile-deploy-hub/pools"]);
  assert.equal(pools.length, 2);

  // The same rev again reads nothing more.
  sources[0].emit("status", { type: "status", seq: 3, status: { ...next, checked_at: "2026-12-10T12:01:00Z" } }, "b-3");
  await settle();
  assert.equal(requests.length, 3);
  board.close();
  assert.equal(sources[0].closed, true);
});
