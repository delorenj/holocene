import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import Fastify from "fastify";
import {
  composePayload,
  localDate,
  parseFireTime,
  problemMessage,
  projectDefinition,
  projectHistory,
  projectLastRun,
  projectProfile,
  projectTask,
  summarizeTasks,
  readCandybars,
  registerCandybarRoutes,
  resetCandybarCache,
  type CandybarPayload
} from "./candybar.js";

// Shapes trimmed from the live https://candybar.delo.sh on 2026-11-03.
const NOW = Date.parse("2026-11-03T17:45:30Z");
const SMOKE = {
  id: "01a176ae-bd0a-7b8f-8e20-08665b8beb9a",
  name: "deploy-smoke",
  description: "story 1.9 deployment smoke",
  tags: ["smoke"],
  schedule: "* * * * *",
  timezone: "UTC",
  noise: true,
  enabled: true,
  createdAt: "2026-10-26T05:28:45.578875+00:00",
  nextFire: "2026-11-03T17:46:00+00:00"
};
const HONDA = {
  id: "01a17938-961c-7581-b9c2-ec6f9e3a708a",
  name: "honda-hunt-daily-check",
  description: "Daily Civic Si negotiation inbox check",
  tags: ["migrated", "llm"],
  schedule: "0 9 * * *",
  timezone: "America/New_York",
  noise: false,
  enabled: false,
  createdAt: "2026-10-26T17:18:34.013518+00:00",
  nextFire: null
};
const BACKUP = { ...SMOKE, id: "01a17a00-0000-7000-8000-000000000003", name: "backup-drill", schedule: "30 4 * * *", noise: false, tags: ["backups"], nextFire: "2026-11-05T04:30:00+00:00" };

const invocation = (over: Record<string, unknown> = {}) => ({
  id: "2ea57741-2051-5152-b83c-d1ba1c537a49",
  candybarId: SMOKE.id,
  trigger: "scheduled",
  tickId: "tick:29895466",
  idempotencyKey: "secret-ish",
  result: "success",
  exitCode: 0,
  errorMessage: null,
  stderrTail: "planted stderr",
  runtimeMs: 24,
  memoryPeakBytes: 524288,
  startedAt: "2026-11-03T17:45:00.039092+00:00",
  finishedAt: "2026-11-03T17:45:00.063509+00:00",
  ...over
});

type Routes = Record<string, () => Response | Promise<Response>>;
function fakeFetch(routes: Routes) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const key = url.pathname;
    calls.push(`${url.pathname}${url.search}`);
    const handler = routes[key];
    if (!handler) return new Response("not found", { status: 404 });
    return handler();
  }) as unknown as typeof import("undici").fetch;
  return { impl, calls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const healthy = (): Routes => ({
  "/candybars": () => json([{ ...SMOKE, runner: { kind: "exec", argv: ["/planted"] } }, HONDA, BACKUP]),
  [`/candybars/${SMOKE.id}/invocations`]: () => json({ candybarId: SMOKE.id, invocations: [invocation()] }),
  [`/candybars/${HONDA.id}/invocations`]: () => json({ candybarId: HONDA.id, invocations: [] }),
  [`/candybars/${BACKUP.id}/invocations`]: () => json({ candybarId: BACKUP.id, invocations: [invocation({ candybarId: BACKUP.id, result: "fail", exitCode: 1, errorMessage: "restic:\n  repository locked" })] }),
  "/profiles": () => json({ profiles: [] }),
  "/steward/tasks": () => json({ tasks: [] })
});

beforeEach(() => resetCandybarCache());

test("projectDefinition keeps only contract fields and rejects rows without identity", () => {
  const d = projectDefinition({ ...SMOKE, runner: { kind: "exec" }, entrypoint: "/x" });
  assert.deepEqual(Object.keys(d ?? {}).sort(), ["archived", "createdAt", "description", "enabled", "id", "name", "nextFire", "noise", "schedule", "tags", "timezone"]);
  assert.equal(projectDefinition({ ...SMOKE, nextFire: null })?.nextFire, null, "null: it never fires again");
  for (const nextFire of [undefined, "soon", 5]) assert.equal("nextFire" in projectDefinition({ ...SMOKE, nextFire })!, false, "unsaid is absent, not never");
  assert.equal(projectDefinition({ ...SMOKE, enabled: "yes" }), undefined);
  assert.equal(projectDefinition({ name: "x", schedule: "* * * * *", enabled: true }), undefined);
  assert.equal(projectDefinition({ ...SMOKE, timezone: undefined })?.timezone, "UTC");
});

test("projectLastRun maps never-run, running, and failed invocations", () => {
  assert.equal(projectLastRun({ invocations: [] }), null);
  assert.equal(projectLastRun({ nope: true }), undefined);
  assert.equal(projectLastRun({ invocations: [invocation({ result: null, finishedAt: null })] })?.result, "running");
  const failed = projectLastRun({ invocations: [invocation({ result: "fail", errorMessage: "a\n\n b" })] });
  assert.equal(failed?.result, "fail");
  assert.equal(failed?.errorMessage, "a b");
  assert.equal("stderrTail" in (failed ?? {}), false);
  assert.equal("idempotencyKey" in (failed ?? {}), false);
});

test("composePayload counts active, inactive and failing", () => {
  const p = composePayload({
    now: NOW,
    definitions: [SMOKE, HONDA, BACKUP].map((d) => projectDefinition(d)!),
    listAt: NOW,
    lastRuns: new Map([[BACKUP.id, { result: "fail", startedAt: "2026-11-03T04:30:00Z" }]]),
    lastRunErrors: 0
  });
  assert.deepEqual(p.counts, { total: 3, active: 2, inactive: 1, failing: 1, stuck: 0, archived: 0 });
  assert.deepEqual(p.candybars.map((c) => c.name), ["backup-drill", "deploy-smoke", "honda-hunt-daily-check"]);
  assert.equal(p.candybars.find((c) => c.id === HONDA.id)?.nextFire, null);
  assert.equal("lastRun" in p.candybars.find((c) => c.id === SMOKE.id)!, false, "an unread last run is absent, not null");
});

test("readCandybars composes list, next fire and last run from the live shapes", async () => {
  const { impl } = fakeFetch(healthy());
  const p = await readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => NOW });
  assert.equal(p.source.down, undefined);
  assert.deepEqual(p.counts, { total: 3, active: 2, inactive: 1, failing: 1, stuck: 0, archived: 0 });
  assert.deepEqual(p.warnings, []);
  const smoke = p.candybars.find((c) => c.id === SMOKE.id)!;
  assert.equal(smoke.nextFire, "2026-11-03T17:46:00+00:00");
  assert.equal(smoke.lastRun?.result, "success");
  assert.equal(p.candybars.find((c) => c.id === HONDA.id)?.lastRun, null);
  assert.equal(p.candybars.find((c) => c.id === BACKUP.id)?.lastRun?.errorMessage, "restic: repository locked");
  assert.equal(JSON.stringify(p).includes("planted"), false, "runner and stderr never leave the API");
});

test("a Candybar outage serves the last good list, marked down", async () => {
  let up = true;
  const routes = healthy();
  const list = routes["/candybars"];
  routes["/candybars"] = () => (up ? list() : new Response("bad gateway", { status: 502 }));
  const { impl } = fakeFetch(routes);
  let now = NOW;
  await readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => now });
  up = false;
  now += 60_000;
  const p = await readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => now });
  assert.equal(p.source.down, true);
  assert.equal(p.source.value, "stale");
  assert.match(p.source.detail ?? "", /HTTP 502: bad gateway/);
  assert.equal(p.counts.total, 3);
  assert.equal(p.source.ageSeconds, 60);
});

test("a Candybar that never answered is an empty list marked down, not a healthy zero", async () => {
  const { impl } = fakeFetch({});
  const p = await readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => NOW });
  assert.equal(p.source.down, true);
  assert.equal(p.candybars.length, 0);
});

test("a last-run failure degrades its column without failing the list", async () => {
  const routes = healthy();
  delete routes[`/candybars/${SMOKE.id}/invocations`];
  const { impl } = fakeFetch(routes);
  const p = await readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => NOW });
  assert.equal(p.source.down, undefined);
  assert.equal("lastRun" in p.candybars.find((c) => c.id === SMOKE.id)!, false);
  assert.equal(p.warnings.length, 1);
  assert.match(p.warnings[0], /1 of 3/);
});

test("reads are cached: a second call inside the TTLs makes no upstream request", async () => {
  const { impl, calls } = fakeFetch(healthy());
  await readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => NOW });
  const first = calls.length;
  await readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => NOW + 5_000 });
  assert.equal(calls.length, first);
});

test("GET /api/modules/candybar/list serves the payload with no-store", async () => {
  const { impl } = fakeFetch(healthy());
  const app = Fastify();
  registerCandybarRoutes(app, { fetchImpl: impl, baseUrl: "http://candybar.test" });
  const res = await app.inject({ method: "GET", url: "/api/modules/candybar/list" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["cache-control"], "no-store");
  const body = res.json() as CandybarPayload;
  assert.equal(body.counts.total, 3);
  await app.close();
});

test("unparseable timestamps are dropped in the projection, never passed to the browser", () => {
  assert.equal(projectDefinition({ ...SMOKE, createdAt: "yesterday" })?.createdAt, "");
  assert.equal(projectLastRun({ invocations: [invocation({ startedAt: "soon" })] }), undefined);
  assert.equal(projectLastRun({ invocations: [invocation({ finishedAt: "later" })] })?.finishedAt, undefined);
});

test("a next fire weeks away is passed on, and the list read never asks for a schedule window", async () => {
  const routes = healthy();
  const far = "2027-02-01T14:00:00+00:00";
  routes["/candybars"] = () => json([SMOKE, HONDA, { ...BACKUP, nextFire: far }]);
  const { impl, calls } = fakeFetch(routes);
  const p = await readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => NOW });
  assert.equal(p.candybars.find((c) => c.id === BACKUP.id)?.nextFire, far);
  assert.equal(calls.some((c) => c.startsWith("/schedule")), false);
});

test("while Candybar is down a fire that has passed is unknown, and one still ahead is kept", async () => {
  let up = true;
  const routes = healthy();
  const list = routes["/candybars"];
  routes["/candybars"] = () => (up ? list() : new Response("bad gateway", { status: 502 }));
  const { impl } = fakeFetch(routes);
  let now = NOW;
  const read = () => readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => now });
  await read();
  now += 31_000; // past SMOKE's 17:46 with Candybar up: the page says "due now" until the next list read moves it on
  assert.equal((await read()).candybars.find((c) => c.id === SMOKE.id)?.nextFire, SMOKE.nextFire);
  up = false;
  now += 60_000;
  const p = await read();
  assert.equal(p.source.down, true);
  assert.equal("nextFire" in p.candybars.find((c) => c.id === SMOKE.id)!, false);
  assert.equal(p.candybars.find((c) => c.id === BACKUP.id)?.nextFire, BACKUP.nextFire);
  assert.equal(p.candybars.find((c) => c.id === HONDA.id)?.nextFire, null);
});

test("a last run that cannot be refreshed keeps its older value and is still counted in the warning", async () => {
  let up = true;
  const routes = healthy();
  const smoke = routes[`/candybars/${SMOKE.id}/invocations`];
  routes[`/candybars/${SMOKE.id}/invocations`] = () => (up ? smoke() : new Response("nope", { status: 503 }));
  const { impl } = fakeFetch(routes);
  let now = NOW;
  await readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => now });
  up = false;
  now += 31_000;
  const p = await readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => now });
  assert.equal(p.candybars.find((c) => c.id === SMOKE.id)?.lastRun?.result, "success");
  assert.ok(p.warnings.some((w) => /could not be refreshed for 1 of 3/.test(w)));
});

test("a never-loaded list reports no age", async () => {
  const { impl } = fakeFetch({});
  const p = await readCandybars({ fetchImpl: impl, baseUrl: "http://candybar.test", now: () => NOW });
  assert.equal(p.source.ageSeconds, undefined);
});
