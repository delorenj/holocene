import assert from "node:assert/strict";
import { test } from "node:test";
import { swr, swrPer } from "./swr.js";

function harness() {
  let t = 0;
  let n = 0;
  const pending: Array<{ resolve: (v: number) => void; reject: (e: Error) => void }> = [];
  const build = () => {
    n++;
    return new Promise<number>((resolve, reject) => pending.push({ resolve, reject }));
  };
  return {
    now: () => t,
    advance: (ms: number) => (t += ms),
    builds: () => n,
    build,
    settle: async (v: number) => {
      pending.shift()!.resolve(v);
      await new Promise((r) => setImmediate(r));
    },
    fail: async () => {
      pending.shift()!.reject(new Error("boom"));
      await new Promise((r) => setImmediate(r));
    }
  };
}

test("a cold cache waits once for a build every caller shares", async () => {
  const h = harness();
  const c = swr(h.build, { freshMs: 100, maxStaleMs: 1000, now: h.now });
  const a = c.get();
  const b = c.get();
  assert.equal(h.builds(), 1);
  await h.settle(1);
  assert.deepEqual(await Promise.all([a, b]), [1, 1]);
});

test("a fresh value is served without a build; a stale one is served while one rebuild runs", async () => {
  const h = harness();
  const c = swr(h.build, { freshMs: 100, maxStaleMs: 1000, now: h.now });
  const first = c.get();
  await h.settle(1);
  await first;
  h.advance(50);
  assert.equal(await c.get(), 1);
  assert.equal(h.builds(), 1);
  h.advance(100);
  assert.equal(await c.get(), 1, "stale value comes back at once");
  assert.equal(await c.get(), 1);
  assert.equal(h.builds(), 2, "one background rebuild, however many callers");
  await h.settle(2);
  assert.equal(await c.get(), 2);
});

test("past maxStale the caller waits for a new build", async () => {
  const h = harness();
  const c = swr(h.build, { freshMs: 100, maxStaleMs: 1000, now: h.now });
  const first = c.get();
  await h.settle(1);
  await first;
  h.advance(2000);
  const p = c.get();
  await h.settle(7);
  assert.equal(await p, 7);
});

test("a failed background rebuild keeps the last value; a failed cold build rejects", async () => {
  const h = harness();
  const c = swr(h.build, { freshMs: 100, maxStaleMs: 1000, now: h.now });
  const cold = assert.rejects(c.get(), /boom/);
  await h.fail();
  await cold;
  const again = c.get();
  await h.settle(1);
  await again;
  h.advance(200);
  assert.equal(await c.get(), 1);
  await h.fail();
  assert.equal(await c.get(), 1, "last value survives a failed rebuild");
});

test("invalidate drops the value and an older in-flight build cannot store over it", async () => {
  const h = harness();
  const c = swr(h.build, { freshMs: 100, maxStaleMs: 1000, now: h.now });
  const first = c.get();
  await h.settle(1);
  await first;
  h.advance(200);
  await c.get(); // starts a background rebuild (build #2)
  c.invalidate();
  await h.settle(99); // the pre-invalidate build answers late
  const p = c.get();
  assert.equal(h.builds(), 3, "invalidated cache builds again rather than trusting the old answer");
  await h.settle(3);
  assert.equal(await p, 3);
});

test("a get right after invalidate does not join a build that began before it", async () => {
  const h = harness();
  const c = swr(h.build, { freshMs: 100, maxStaleMs: 1000, now: h.now });
  const old = c.get(); // build #1, still running
  c.invalidate();
  const fresh = c.get(); // must be build #2, not #1
  assert.equal(h.builds(), 2);
  await h.settle(1);
  await h.settle(2);
  assert.equal(await old, 1);
  assert.equal(await fresh, 2);
  assert.equal(await c.get(), 2, "the post-invalidate build is the one stored");
  assert.equal(h.builds(), 2);
});

test("warm builds ahead of the first get and is a no-op while fresh", async () => {
  const h = harness();
  const c = swr(h.build, { freshMs: 100, maxStaleMs: 1000, now: h.now });
  c.warm();
  assert.equal(h.builds(), 1);
  await h.settle(5);
  c.warm();
  assert.equal(h.builds(), 1);
  assert.equal(await c.get(), 5);
});

test("swrPer keeps one cache per key", async () => {
  const h = harness();
  const per = swrPer((k: { id: number }) => h.build().then((v) => v + k.id), { freshMs: 100, maxStaleMs: 1000, now: h.now });
  const a = { id: 10 };
  const b = { id: 20 };
  assert.equal(per(a), per(a));
  const pa = per(a).get();
  const pb = per(b).get();
  await h.settle(1);
  await h.settle(1);
  assert.deepEqual(await Promise.all([pa, pb]), [11, 21]);
});
