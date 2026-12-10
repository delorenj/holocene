// Stuck-run detection (HOLOC-24 deferred): deterministic fixtures, since no stuck claim has been seen live.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import {
  RETRY_REDELIVERY_MS,
  STUCK_GRACE_MS,
  STUCK_HISTORY_FLOOR_MS,
  STUCK_NO_HISTORY_MS,
  projectLongestMs,
  readCandybars,
  resetCandybarCache,
  runnerLimitMs,
  stuckOf,
  type LastRun
} from "./candybar.js";

const NOW = Date.parse("2026-11-28T18:00:00Z");
const H = 3_600_000;
const MIN = 60_000;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const running = (startedMsAgo: number): LastRun => ({ result: "running", startedAt: ago(startedMsAgo) });

test("runnerLimitMs follows Candybar's executor: hermes and n8n default to 3600 s plus their grace; exec only with timeout_s", () => {
  assert.equal(runnerLimitMs({ runner: { kind: "hermes", profile: "p", job_id: "j" } }), (3600 + 60) * 1000);
  assert.equal(runnerLimitMs({ runner: { kind: "hermes", profile: "p", job_id: "j", timeout_s: 600 } }), 660_000);
  assert.equal(runnerLimitMs({ runner: { kind: "n8n", webhook: "x" } }), (3600 + 30) * 1000);
  assert.equal(runnerLimitMs({ runner: { kind: "n8n", webhook: "x", timeout_s: 120 } }), 150_000);
  assert.equal(runnerLimitMs({ runner: { kind: "exec", argv: ["x"], timeout_s: 900 } }), 900_000);
  assert.equal(runnerLimitMs({ runner: { argv: ["x"], timeout_s: 900 } }), 900_000, "a runner without kind is exec");
  assert.equal(runnerLimitMs({ runner: { kind: "exec", argv: ["x"] } }), null, "exec without timeout_s is never killed");
  assert.equal(runnerLimitMs({ runner: { kind: "systemd", unit: "a.service" } }), null);
  assert.equal(runnerLimitMs({ runner: null, entrypoint: "/bin/job" }), null, "a bare entrypoint has no timeout");
  assert.equal(runnerLimitMs({ runner: { kind: "teleport" } }), undefined, "an unknown kind is unreadable, not unlimited");
  assert.equal(runnerLimitMs({ runner: null, entrypoint: null }), undefined);
  assert.equal(runnerLimitMs("nope"), undefined);
});

test("projectLongestMs takes finished runs only", () => {
  assert.equal(projectLongestMs({ invocations: [
    { result: null, runtimeMs: 99 * H },
    { result: "success", runtimeMs: 10 * MIN },
    { result: "fail", runtimeMs: 25 * MIN },
    { result: "success" },
    "junk"
  ] }), 25 * MIN);
  assert.equal(projectLongestMs({ invocations: [{ result: null }] }), undefined);
  assert.equal(projectLongestMs({}), undefined);
});

test("stuckOf: a known kill-after decides alone, with a grace past it", () => {
  const limit = 3660_000;
  assert.equal(stuckOf(running(limit + STUCK_GRACE_MS), limit, undefined, NOW), undefined, "exactly at the grace is not yet stuck");
  assert.deepEqual(stuckOf(running(limit + STUCK_GRACE_MS + 1), limit, undefined, NOW), { basis: "timeout", limitMs: limit });
  assert.equal(stuckOf(running(30 * H), 48 * H, 1 * MIN, NOW), undefined, "inside its timeout, however unusual for its history");
  assert.equal(stuckOf({ result: "fail", startedAt: ago(99 * H) }, limit, undefined, NOW), undefined, "only a running run can be stuck");
  assert.equal(stuckOf({ result: "running", startedAt: "not a date" }, limit, undefined, NOW), undefined);
});

test("stuckOf: without a timeout, three times the longest recent run, never under 6 h; 24 h with no history", () => {
  // A 3 h backup that once took 3.5 h is fine at 7 h (bound 10.5 h) and stuck at 11 h.
  assert.equal(stuckOf(running(7 * H), null, 3.5 * H, NOW), undefined);
  assert.deepEqual(stuckOf(running(11 * H), null, 3.5 * H, NOW), { basis: "history", limitMs: 10.5 * H, runner: "none", longestMs: 3.5 * H });
  // A 10 s job is held to the 6 h floor, not to 30 s.
  assert.equal(stuckOf(running(5 * H), null, 10_000, NOW), undefined);
  assert.deepEqual(stuckOf(running(STUCK_HISTORY_FLOOR_MS + 1), null, 10_000, NOW), { basis: "history", limitMs: STUCK_HISTORY_FLOOR_MS, runner: "none", longestMs: 10_000 });
  // An unreadable runner (undefined) falls back the same way.
  assert.deepEqual(stuckOf(running(7 * H), undefined, 10_000, NOW), { basis: "history", limitMs: STUCK_HISTORY_FLOOR_MS, runner: "unread", longestMs: 10_000 });
  // A first run with nothing to compare with.
  assert.equal(stuckOf(running(20 * H), null, undefined, NOW), undefined);
  assert.deepEqual(stuckOf(running(STUCK_NO_HISTORY_MS + 1), null, undefined, NOW), { basis: "history", limitMs: STUCK_NO_HISTORY_MS, runner: "none" });
});

test("stuckOf: a retry-on-abandon candybar's timeout bound allows for a redelivered re-run under the first startedAt", () => {
  const limit = 150_000; // n8n timeout_s 120 + 30 s
  // Lost at T0 + 10 min, re-run from T0 + 60 min under the same row: still healthy at T0 + 62 min.
  assert.deepEqual(stuckOf(running(62 * MIN), limit, undefined, NOW), { basis: "timeout", limitMs: limit }, "without the tag it would read stuck");
  assert.equal(stuckOf(running(62 * MIN), limit, undefined, NOW, { retryOnAbandon: true }), undefined);
  assert.equal(stuckOf(running(limit + STUCK_GRACE_MS + RETRY_REDELIVERY_MS), limit, undefined, NOW, { retryOnAbandon: true }), undefined);
  assert.deepEqual(stuckOf(running(limit + STUCK_GRACE_MS + RETRY_REDELIVERY_MS + 1), limit, undefined, NOW, { retryOnAbandon: true }), { basis: "timeout", limitMs: limit });
});

// ---- through readCandybars, against a fake Candybar ----

const ID = {
  hermes: "01a20000-0000-7000-8000-000000000001",
  backup: "01a20000-0000-7000-8000-000000000002",
  fresh: "01a20000-0000-7000-8000-000000000003",
  done: "01a20000-0000-7000-8000-000000000004",
  off: "01a20000-0000-7000-8000-000000000005",
  lost: "01a20000-0000-7000-8000-000000000006",
  retry: "01a20000-0000-7000-8000-000000000007"
};
const def = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, name, description: "", tags: [], schedule: "0 3 * * *", timezone: "UTC", noise: false, enabled: true, archived: false,
  createdAt: "2026-10-01T00:00:00Z", ...over
});
const finished = (i: number, runtimeMs: number) => ({
  id: `f${i}`, trigger: "scheduled", result: "success", runtimeMs, startedAt: ago((i + 1) * 24 * H), finishedAt: ago((i + 1) * 24 * H - runtimeMs)
});
const open = (startedMsAgo: number) => ({ id: "open", trigger: "scheduled", result: null, runtimeMs: null, startedAt: ago(startedMsAgo), finishedAt: null });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function candybar(runnerStatus = 200) {
  const calls: string[] = [];
  const invocations: Record<string, unknown[]> = {
    // hermes, default timeout: 3600 + 60 s; open 2 h ago, so stuck on its timeout.
    [ID.hermes]: [open(2 * H), finished(0, 20 * MIN)],
    // exec without timeout_s, usually 3 h: open 4 h, fine.
    [ID.backup]: [open(4 * H), finished(0, 3 * H), finished(1, 3.5 * H)],
    // n8n with timeout_s 600 (kill after 630 s): open 5 min, fine.
    [ID.fresh]: [open(5 * MIN)],
    // finished: no runner read at all.
    [ID.done]: [finished(0, 1000)],
    // disabled, open for days: stuck, but not counted with the active ones.
    [ID.off]: [open(30 * H)],
    // systemd, no timeout, no finished history: open 25 h, stuck on the 24 h bound.
    [ID.lost]: [open(25 * H)],
    // hermes with retry-on-abandon, open 2 h under its first startedAt: a re-run may still be healthy.
    [ID.retry]: [open(2 * H), finished(0, 20 * MIN)]
  };
  const runners: Record<string, unknown> = {
    [ID.hermes]: { runner: { kind: "hermes", profile: "p", job_id: "j" }, entrypoint: null },
    [ID.backup]: { runner: { kind: "exec", argv: ["restic"] }, entrypoint: null },
    [ID.fresh]: { runner: { kind: "n8n", webhook: "w", timeout_s: 600 }, entrypoint: null },
    [ID.off]: { runner: null, entrypoint: "/bin/x" },
    [ID.lost]: { runner: { kind: "systemd", unit: "lost.service" }, entrypoint: null },
    [ID.retry]: { runner: { kind: "hermes", profile: "p", job_id: "j" }, entrypoint: null }
  };
  const impl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    const m = url.pathname.match(/^\/candybars\/([^/]+)\/(invocations|runner)$/);
    if (url.pathname === "/candybars") {
      return json([def(ID.hermes, "agent-digest"), def(ID.backup, "restic-dbdumps"), def(ID.fresh, "n8n-sync"), def(ID.done, "quick"), def(ID.off, "parked", { enabled: false }), def(ID.lost, "lost-unit"), def(ID.retry, "retried", { tags: ["retry-on-abandon"] })]);
    }
    if (m?.[2] === "invocations") return json({ invocations: invocations[m[1]] ?? [] });
    if (m?.[2] === "runner") return runnerStatus === 200 ? json(runners[m[1]]) : new Response("down", { status: runnerStatus });
    if (url.pathname === "/schedule") return json([]);
    if (url.pathname === "/profiles") return json({ profiles: [] });
    if (url.pathname === "/steward/tasks") return json({ tasks: [] });
    return new Response("not found", { status: 404 });
  }) as unknown as typeof import("undici").fetch;
  return { impl, calls };
}

beforeEach(() => resetCandybarCache());

test("the list marks stuck runs, counts them as failing, and reads runners only for running rows", async () => {
  const { impl, calls } = candybar();
  const p = await readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => NOW });
  const row = (id: string) => p.candybars.find((c) => c.id === id)!;
  assert.deepEqual(row(ID.hermes).lastRun?.stuck, { basis: "timeout", limitMs: 3660_000 });
  assert.equal(row(ID.backup).lastRun?.stuck, undefined, "4 h of a usual 3-3.5 h backup is not stuck");
  assert.equal(row(ID.fresh).lastRun?.stuck, undefined);
  assert.equal(row(ID.done).lastRun?.stuck, undefined);
  assert.deepEqual(row(ID.lost).lastRun?.stuck, { basis: "history", limitMs: STUCK_NO_HISTORY_MS, runner: "none" });
  assert.deepEqual(row(ID.off).lastRun?.stuck, { basis: "history", limitMs: STUCK_NO_HISTORY_MS, runner: "none" });
  assert.equal(row(ID.retry).lastRun?.stuck, undefined, "the same run with retry-on-abandon is allowed the redelivery hour");
  assert.equal(row(ID.hermes).lastRun?.result, "running", "the result stays what Candybar said");
  assert.equal(p.counts.stuck, 2, "the disabled one is not counted");
  assert.equal(p.counts.failing, 2, "a stuck run counts as failing");
  const runnerReads = calls.filter((c) => c.endsWith("/runner")).sort();
  assert.deepEqual(runnerReads, [ID.hermes, ID.backup, ID.fresh, ID.off, ID.lost, ID.retry].map((id) => `/candybars/${id}/runner`).sort());
});

test("runners are cached; the stuck flag is computed afresh on each read and never written into the cached run", async () => {
  const { impl, calls } = candybar();
  const read = (at: number) => readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => at });
  const hermes = async (at: number) => (await read(at)).candybars.find((c) => c.id === ID.hermes)?.lastRun?.stuck;
  const runnerReads = () => calls.filter((c) => c === `/candybars/${ID.hermes}/runner`).length;
  // The hermes run opened at NOW - 2 h; its bound is 61 min + 15 min of grace, so it turns stuck at NOW - 44 min.
  const t1 = NOW - 50 * MIN;
  assert.equal(await hermes(t1), undefined);
  assert.equal(runnerReads(), 1);
  const t2 = NOW - 50 * MIN + 45_000; // the last runs are read again (30 s TTL), the runner is not (60 s TTL)
  assert.equal(await hermes(t2), undefined);
  assert.equal(runnerReads(), 1);
  const t3 = NOW - 43 * MIN; // past the 76 min bound; the runner is read again (TTL over) and the run is stuck
  assert.deepEqual(await hermes(t3), { basis: "timeout", limitMs: 3660_000 });
  assert.equal(runnerReads(), 2);
  // The same cached run composed at an earlier clock is not stuck: the flag was never stored on it.
  assert.equal(await hermes(t1), undefined);
});

test("an unreadable runner falls back to history and is asked again next time", async () => {
  const { impl, calls } = candybar(502);
  const p = await readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => NOW });
  // hermes is open 2 h with a 20 min history: under the 6 h floor, so not stuck without its runner.
  assert.equal(p.candybars.find((c) => c.id === ID.hermes)?.lastRun?.stuck, undefined);
  assert.equal(p.warnings.some((w) => /runner/.test(w)), false, "a runner read is a refinement, not a warning");
  await readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => NOW + 31_000 });
  assert.equal(calls.filter((c) => c === `/candybars/${ID.hermes}/runner`).length, 2);
});
