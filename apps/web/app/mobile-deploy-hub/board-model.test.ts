import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyFrame,
  boardFreshness,
  buildBoard,
  eventKey,
  fromSnapshot,
  hostView,
  needsPoolsRead,
  parsePools,
  parseStatus,
  resetFrame,
} from "./board-model";
import {
  asleep,
  checked,
  down,
  live,
  older,
  poolAnswer,
  snapshot,
  unreachable,
} from "./fixtures";
const now = Date.parse(checked);
function parsed(doc: unknown) {
  const result = parseStatus(doc);
  assert.ok(result.ok);
  return result.status;
}
test("one decoder validates required fields and tolerates old hubs", () => {
  assert.equal(parseStatus({ ...live, registry: undefined }).ok, false);
  assert.equal(parsed(older).signals, null);
  assert.equal(
    parsed({ ...live, hosts: { linux: {} } }).hosts.linux.waiters.length,
    0,
  );
});
test("absolute frames recover a down snapshot and reset validates", () => {
  const model = fromSnapshot(down);
  assert.equal(boardFreshness({ model, stream: "live", now }).state, "down");
  assert.equal(
    applyFrame(model, "status", {
      status: { ...live, registry: { ...live.registry, rev: 8 } },
    }),
    "ok",
  );
  assert.equal(model.status?.registry.rev, 8);
  assert.equal(boardFreshness({ model, stream: "live", now }).writable, true);
  assert.equal(
    boardFreshness({ model, stream: "reconnecting", now }).writable,
    false,
  );
  assert.equal(resetFrame(model, { status: {} }), "refetch");
  assert.equal(eventKey("event", { event_id: "one" }), "one");
  assert.equal(needsPoolsRead(8, 7), true);
  assert.equal(needsPoolsRead(8, 8), false);
});
test("host view preserves age and reachability separately", () => {
  assert.deepEqual(hostView("mac", parsed(asleep), now), {
    kind: "old",
    sinceAgeS: 10800,
    approximate: false,
  });
  assert.equal(hostView("mac", parsed(unreachable), now).kind, "unreachable");
  assert.equal(hostView("mac", parsed(live), now + 61000).kind, "old");
});
test("board carries holds, queue and pool request without duplication", () => {
  const board = buildBoard(
    parsed(snapshot.status),
    parsePools(poolAnswer),
    now,
  );
  const linux = board[0];
  assert.equal(linux.resources[0].holds.length, 2);
  assert.equal(linux.resources[0].queue[0].position, 1);
  assert.equal(linux.pools[0].queue.length, 1);
});

test("Live matrix: resource details, reservation and pool placement", () => {
  const model = fromSnapshot(snapshot);
  const freshness = boardFreshness({ model, stream: "live", now });
  assert.equal(freshness.state, "live");
  assert.equal(freshness.writable, true);
  const linux = buildBoard(model.status!, parsePools(poolAnswer), now)[0];
  const s26 = linux.resources.find((row) => row.resource.id === "s26")!;
  assert.equal(s26.reachability?.state, "reachable");
  assert.equal(s26.resource.deployTarget, true);
  assert.equal(s26.holds[0].holder, "agent");
  assert.equal(s26.holds[0].why, "test");
  assert.equal(s26.holds[0].startedAt, "2026-12-10T11:48:00Z");
  assert.equal(s26.holds[0].expectedEnd, "2026-12-10T12:05:00Z");
  assert.equal(s26.holds[1].blocking, true);
  assert.equal(s26.holds[1].repo, "app");
  assert.equal(s26.queue[0].holder, "runner");
  assert.equal(s26.queue[0].position, 1);
  assert.deepEqual(s26.queue[0].eta, {
    loMs: 1000,
    hiMs: 2000,
    lowData: false,
  });
  assert.deepEqual(linux.pools[0].pool.members, ["emu"]);
  assert.deepEqual(linux.pools[0].queue[0].positions, { emu: 1 });
});

test("Frame replaces rather than merges and bad status requests refetch", () => {
  const model = fromSnapshot(down);
  const next = {
    ...live,
    registry: { ...live.registry, resources: live.registry.resources.slice(1) },
  };
  assert.equal(applyFrame(model, "status", { status: next }), "ok");
  assert.deepEqual(model.status, parsed(next));
  assert.ok(
    !model.status?.registry.resources.some((resource) => resource.id === "s26"),
  );
  assert.equal(
    applyFrame(model, "status", { status: { ...live, registry: undefined } }),
    "refetch",
  );
  assert.equal(
    resetFrame(model, { status: { ...live, registry: undefined } }),
    "refetch",
  );
});

test("Hub down and stale freshness retain checked time", () => {
  const model = fromSnapshot(down);
  const freshness = boardFreshness({ model, stream: "live", now: now + 90000 });
  assert.equal(freshness.state, "down");
  assert.equal(freshness.lastGoodAt, checked);
  assert.equal(freshness.lastGoodAgeSeconds, 90);
  assert.equal(freshness.writable, false);
  const stale = boardFreshness({
    model: fromSnapshot(snapshot),
    stream: "reconnecting",
    now,
  });
  assert.equal(stale.state, "reconnecting");
  assert.equal(stale.writable, false);
});

test("Mac unreachable preserves mark and view ages", () => {
  assert.deepEqual(hostView("mac", parsed(unreachable), now + 120000), {
    kind: "unreachable",
    reason: "timeout",
    markAgeS: 120,
    viewAgeS: null,
  });
  const withView = {
    ...unreachable,
    stale: { mac: { ...unreachable.stale.mac, since: "2026-12-10T09:00:00Z" } },
  };
  assert.deepEqual(hostView("mac", parsed(withView), now), {
    kind: "unreachable",
    reason: "timeout",
    markAgeS: 0,
    viewAgeS: 10800,
  });
});

test("a gate pool sits with its gate's host and an unnamed pool request is never hidden", () => {
  const status = {
    ...live,
    hosts: {
      ...live.hosts,
      mac: { waiters: [{ pool: "ios-unlisted", holder: "mac request", positions: { "mac-ios": 1 } }] },
    },
    registry: {
      ...live.registry,
      resources: [
        ...live.registry.resources,
        { id: "ipad", lock: "mac-ios", name: "iPad", kind: "ios-lane", host: "mac" },
      ],
    },
  };
  const board = buildBoard(
    parsed(status),
    [...parsePools(poolAnswer), { name: "ios", kind: "gate", members: [], gate: "mac-ios" }],
    now,
  );
  const mac = board.find((host) => host.key === "mac")!;
  const linux = board.find((host) => host.key === "linux")!;
  assert.deepEqual(mac.pools.map((p) => p.pool.name), ["ios", "ios-unlisted"]);
  assert.equal(linux.pools.some((p) => p.pool.name === "ios"), false);
  assert.equal(mac.pools[1].queue[0].holder, "mac request");
});
