import { test } from "node:test";
import assert from "node:assert/strict";
import { createPoolsReader, readModule } from "./board-read";

test("No data problem response retains code and detail", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        code: "MDH_HUB_DOWN",
        reason: "hub-down",
        detail: "connect ECONNREFUSED",
      }),
      { status: 502, headers: { "content-type": "application/problem+json" } },
    );
  await assert.rejects(
    readModule("/status", new AbortController().signal, fetchImpl),
    /MDH_HUB_DOWN.*connect ECONNREFUSED/,
  );
});

test("Rev change reads once per requested revision and retries only failures", async () => {
  let count = 0;
  let fail = false;
  const scheduled: { fn: () => void; ms: number }[] = [];
  const cancelled: unknown[] = [];
  const reader = createPoolsReader({
    read: async () => {
      count++;
      if (fail) throw Error("offline");
      return { pools: { pools: [] } };
    },
    after: (fn, ms) => {
      const timer = { fn, ms };
      scheduled.push(timer);
      return timer;
    },
    cancelAfter: (timer) => cancelled.push(timer),
    onPools() {},
    onSource() {},
  });
  reader.want(7);
  await Promise.resolve();
  reader.want(7);
  assert.equal(count, 1);
  reader.want(8);
  await Promise.resolve();
  assert.equal(count, 2);
  fail = true;
  reader.want(9);
  await Promise.resolve();
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 5000);
  scheduled[0].fn();
  await Promise.resolve();
  assert.equal(count, 4);
  assert.equal(scheduled.length, 2);
  reader.dispose();
  assert.deepEqual(cancelled, [scheduled[1]]);
});

test("a cached pools answer served while the hub is away is shown and read again after 5 s", async () => {
  let count = 0;
  const scheduled: { fn: () => void; ms: number }[] = [];
  const sources: { down?: boolean }[] = [];
  const reader = createPoolsReader({
    read: async () => {
      count++;
      return count === 1
        ? { source: { name: "mobile-deploy-hub/pools", value: "stale", down: true }, pools: { pools: [] } }
        : { source: { name: "mobile-deploy-hub/pools", value: "live", down: false }, pools: { pools: [] } };
    },
    after: (fn, ms) => {
      const timer = { fn, ms };
      scheduled.push(timer);
      return timer;
    },
    cancelAfter() {},
    onPools() {},
    onSource: (source) => sources.push(source),
  });
  reader.want(7);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(sources.at(-1)?.down, true);
  assert.deepEqual(scheduled.map((t) => t.ms), [5000]);
  scheduled[0].fn();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(count, 2);
  assert.equal(sources.at(-1)?.down, false);
  assert.equal(scheduled.length, 1);
  reader.dispose();
});
