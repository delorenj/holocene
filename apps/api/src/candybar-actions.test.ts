import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import Fastify from "fastify";
import {
  localDate,
  parseFireTime,
  problemMessage,
  projectHistory,
  projectProfile,
  projectTask,
  readCandybars,
  registerCandybarRoutes,
  resetCandybarCache,
  summarizeTasks,
  type CandybarPayload,
  type SchedulePayload,
  type StewardFeed
} from "./candybar.js";

// Row actions, history, profiles, tasks and archive (HOLOC-24, steward-contract.md).
const NOW = Date.parse("2026-11-03T17:45:30Z");
const NY = "01a17938-961c-7581-b9c2-ec6f9e3a708a";
const UTC_ID = "01a176ae-bd0a-7b8f-8e20-08665b8beb9a";
const OLD = "01a17a00-0000-7000-8000-000000000009";
const def = (over: Record<string, unknown>) => ({
  id: UTC_ID, name: "deploy-smoke", description: "", tags: [], schedule: "0 9 * * *", timezone: "UTC", noise: false, enabled: true, archived: false,
  createdAt: "2026-10-26T05:28:45.578875+00:00", ...over
});
const DEFS = [
  def({}),
  def({ id: NY, name: "honda-hunt", timezone: "America/New_York" }),
  def({ id: OLD, name: "old-job", enabled: false, archived: true })
];

const inv = (result: string | null, i: number) => ({
  id: `i${i}`, candybarId: UTC_ID, trigger: "scheduled", result, errorMessage: result === "fail" ? "boom" : null, runtimeMs: 5,
  startedAt: new Date(NOW - i * 60_000).toISOString(), finishedAt: result ? new Date(NOW - i * 60_000 + 1000).toISOString() : null,
  stderrTail: "planted"
});
const task = (over: Record<string, unknown> = {}) => ({
  id: "t1", candybarId: UTC_ID, action: "enrich", status: "running", model: "automaticai/auto/fast", parentTaskId: null, sessionId: "ses_abc",
  outcome: null, summary: null, reportKey: null, invocationId: null, error: null, createdAt: "2026-11-03T17:40:00Z", startedAt: "2026-11-03T17:40:01Z", finishedAt: null, ...over
});
const PROFILE = {
  candybarId: UTC_ID,
  overview: {
    summary: "Smoke.", purpose: "p", behavior: ["a", "b"], inputs: [], outputs: [], sideEffects: [], dependencies: [], failureModes: [], verification: [], runbook: ["candybar show x"],
    source: { repo: "candybar", paths: ["deploy/smoke"], runner: "exec" }, cadenceNote: "fine"
  },
  templateVersion: 1,
  project: { id: "p1", name: "Candybar", confidence: 1, method: "ledger" },
  enrichedAt: "2026-11-03T17:00:00Z",
  evaluation: {
    outcome: "Drifted", summary: "s", axes: { efficacy: { rating: "poor", finding: "f" }, cost: { rating: "good", finding: "c" }, bogus: { rating: "good", finding: "x" } },
    recommendation: "r", followUp: "fix", reportKey: "2026-11-03/candybar-evaluate-x.md", evaluatedAt: "2026-11-03T17:10:00Z", taskId: "t2"
  },
  updatedAt: "2026-11-03T17:10:00Z"
};

type Call = { method: string; path: string; search: string; body?: unknown };
type Handler = (call: Call) => Response | Promise<Response>;
function fake(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const call: Call = { method: init?.method ?? "GET", path: url.pathname, search: url.search, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) };
    calls.push(call);
    const handler = routes[`${call.method} ${call.path}`];
    return handler ? handler(call) : new Response("not found", { status: 404 });
  }) as unknown as typeof import("undici").fetch;
  return { impl, calls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/problem+json" } });
const healthy = (): Record<string, Handler> => ({
  "GET /candybars": () => json(DEFS),
  "GET /schedule": () => json([]),
  [`GET /candybars/${UTC_ID}/invocations`]: () => json({ invocations: [inv("fail", 0), inv(null, 1), inv("success", 2)] }),
  [`GET /candybars/${NY}/invocations`]: () => json({ invocations: [] }),
  [`GET /candybars/${OLD}/invocations`]: () => json({ invocations: [] }),
  "GET /profiles": () => json({ profiles: [PROFILE] }),
  "GET /steward/tasks": () => json({ tasks: [task({ id: "t3", action: "evaluate", status: "succeeded", createdAt: "2026-11-03T17:20:00Z" }), task(), task({ id: "t0", createdAt: "2026-11-03T10:00:00Z", status: "failed", error: "x" })] })
});

beforeEach(() => resetCandybarCache());
// The PJangler registry as /v1/registry answers it: "dup" is claimed twice, so it is conflicting.
const REGISTRY = { projects: {
  holocene: { project_id: "holocene", project_name: "Holocene" },
  candy: { project_id: "candybar", project_name: "Candybar" },
  dupA: { project_id: "dup", project_name: "Dup A" }, dupB: { project_id: "dup", project_name: "Dup B" }
} };
const BASE = "http://candybar.test";

test("history is the last 30 results oldest first, with running for an unfinished one", () => {
  const many = Array.from({ length: 40 }, (_, i) => inv(i === 0 ? "fail" : "success", i));
  const h = projectHistory({ invocations: many });
  assert.equal(h?.length, 30);
  assert.equal(h?.at(-1), "fail", "the newest result is last");
  assert.equal(projectHistory({ invocations: [inv("fail", 0), inv(null, 1), inv("success", 2)] })?.join(), "success,running,fail");
  assert.deepEqual(projectHistory({ invocations: [] }), []);
  assert.equal(projectHistory({ nope: 1 }), undefined);
});

test("the list reads 30 invocations per candybar, keeps lastRun as the newest, and merges profile and tasks", async () => {
  const { impl, calls } = fake(healthy());
  const p = await readCandybars({ fetchImpl: impl, baseUrl: BASE, now: () => NOW });
  assert.ok(calls.some((c) => c.path === `/candybars/${UTC_ID}/invocations` && c.search === "?limit=30"));
  assert.equal(calls.filter((c) => c.path === "/profiles").length, 1, "one profiles call per refresh");
  assert.deepEqual(calls.filter((c) => c.path === "/steward/tasks").map((c) => c.search).sort(), ["?active=1&limit=200", "?limit=200"]);
  const row = p.candybars.find((c) => c.id === UTC_ID)!;
  assert.equal(row.lastRun?.result, "fail");
  assert.deepEqual(row.history, ["success", "running", "fail"]);
  assert.equal(row.profile?.project?.name, "Candybar");
  assert.equal(row.profile?.overview?.runbook[0], "candybar show x");
  assert.deepEqual(Object.keys(row.profile?.evaluation?.axes ?? {}).sort(), ["cost", "efficacy"], "an unknown axis is dropped");
  assert.equal("candybarId" in (row.profile ?? {}), false);
  assert.deepEqual(row.tasks?.active.map((t) => t.id), ["t1"]);
  assert.deepEqual(Object.fromEntries(Object.entries(row.tasks?.latest ?? {}).map(([k, t]) => [k, t.id])), { enrich: "t1", evaluate: "t3" });
  assert.equal(p.candybars.find((c) => c.id === NY)?.profile, null, "readable profiles, none for this candybar");
  assert.deepEqual(p.candybars.find((c) => c.id === NY)?.tasks, { active: [], latest: {} });
  assert.equal(JSON.stringify(p).includes("planted"), false);
});

test("an active task older than the newest 200 still shows; a failed active read leaves the newest list", async () => {
  const routes = healthy();
  const newest = routes["GET /steward/tasks"];
  const stuck = task({ id: "t-old", status: "queued", createdAt: "2026-10-01T00:00:00Z", startedAt: null });
  routes["GET /steward/tasks"] = (call) => call.search.includes("active=1") ? json({ tasks: [task(), stuck] }) : newest(call);
  let p = await readCandybars({ fetchImpl: fake(routes).impl, baseUrl: BASE, now: () => NOW });
  let row = p.candybars.find((c) => c.id === UTC_ID)!;
  assert.deepEqual(row.tasks?.active.map((t) => t.id).sort(), ["t-old", "t1"], "t1 is in both reads and shows once");
  resetCandybarCache();
  routes["GET /steward/tasks"] = (call) => call.search.includes("active=1") ? new Response("bad gateway", { status: 502 }) : newest(call);
  p = await readCandybars({ fetchImpl: fake(routes).impl, baseUrl: BASE, now: () => NOW });
  row = p.candybars.find((c) => c.id === UTC_ID)!;
  assert.deepEqual(row.tasks?.active.map((t) => t.id), ["t1"]);
  assert.equal(p.warnings.some((w) => /steward tasks/.test(w)), false);
});

test("archived candybars are counted on their own and left out of every other total", async () => {
  const { impl } = fake(healthy());
  const p = await readCandybars({ fetchImpl: impl, baseUrl: BASE, now: () => NOW });
  assert.deepEqual(p.counts, { total: 2, active: 2, inactive: 0, failing: 1, stuck: 0, archived: 1 });
  const old = p.candybars.find((c) => c.id === OLD)!;
  assert.equal(old.archived, true);
  assert.equal(old.nextFire, null);
});

test("profiles or tasks that cannot be read leave the field absent and warn; the list still loads", async () => {
  const routes = healthy();
  delete routes["GET /profiles"];
  routes["GET /steward/tasks"] = () => new Response("bad gateway", { status: 502 });
  const { impl } = fake(routes);
  const p = await readCandybars({ fetchImpl: impl, baseUrl: BASE, now: () => NOW });
  assert.equal(p.source.down, undefined);
  assert.equal(p.candybars.length, 3);
  for (const c of p.candybars) {
    assert.equal("profile" in c, false);
    assert.equal("tasks" in c, false);
  }
  assert.ok(p.warnings.some((w) => /profiles unavailable: HTTP 404/.test(w)));
  assert.ok(p.warnings.some((w) => /steward tasks unavailable: HTTP 502/.test(w)));
});

test("profiles and tasks are cached like the list, and a write invalidates them", async () => {
  const routes = healthy();
  routes[`POST /candybars/${UTC_ID}/noise`] = () => json({}, 200);
  routes[`PUT /candybars/${UTC_ID}/noise`] = () => json({}, 200);
  const { impl, calls } = fake(routes);
  const app = Fastify();
  registerCandybarRoutes(app, { fetchImpl: impl, baseUrl: BASE });
  const count = () => calls.filter((c) => c.path === "/profiles").length;
  await app.inject({ method: "GET", url: "/api/modules/candybar/list" });
  await app.inject({ method: "GET", url: "/api/modules/candybar/list" });
  assert.equal(count(), 1);
  const w = await app.inject({ method: "POST", url: `/api/modules/candybar/${UTC_ID}/noise`, payload: { noise: true } });
  assert.equal(w.statusCode, 200);
  await app.inject({ method: "GET", url: "/api/modules/candybar/list" });
  assert.equal(count(), 2, "the next list read goes back to Candybar");
  assert.equal(calls.filter((c) => c.path === "/candybars" && c.method === "GET").length, 2);
  await app.close();
});

test("a failed write does not invalidate the caches", async () => {
  const routes = healthy();
  routes[`PUT /candybars/${UTC_ID}/noise`] = () => json({ title: "Candybar not found", detail: "no candybar" }, 404);
  const { impl, calls } = fake(routes);
  const app = Fastify();
  registerCandybarRoutes(app, { fetchImpl: impl, baseUrl: BASE });
  await app.inject({ method: "GET", url: "/api/modules/candybar/list" });
  const w = await app.inject({ method: "POST", url: `/api/modules/candybar/${UTC_ID}/noise`, payload: { noise: true } });
  assert.equal(w.statusCode, 404);
  await app.inject({ method: "GET", url: "/api/modules/candybar/list" });
  assert.equal(calls.filter((c) => c.path === "/profiles").length, 1);
  await app.close();
});

async function post(routes: Record<string, Handler>, path: string, payload?: unknown, id = UTC_ID, registry: () => Promise<unknown> = async () => REGISTRY) {
  const { impl, calls } = fake(routes);
  const app = Fastify();
  registerCandybarRoutes(app, { fetchImpl: impl, baseUrl: BASE, registry });
  const res = await app.inject({ method: "POST", url: `/api/modules/candybar/${id}${path}`, ...(payload === undefined ? {} : { payload: payload as object }) });
  await app.close();
  return { res, calls, body: res.json() as Record<string, unknown> };
}

test("every write validates the id and its body before anything is forwarded", async () => {
  const cases: Array<[string, unknown]> = [
    ["/skip", {}], ["/skip", { fireTime: "tomorrow" }], ["/skip", { fireTime: "2026-11-04T09:00:30Z" }],
    ["/skip-rest-of-day", { fireTime: 5 }], ["/noise", { noise: "yes" }], ["/noise", {}], ["/enabled", { enabled: 1 }],
    ["/archived", {}], ["/steward", { action: "refactor" }], ["/steward", { action: "rm -rf" }], ["/steward", {}],
    ["/project", {}], ["/project", { projectId: 7 }], ["/project", { projectId: "Holocene/../x" }]
  ];
  for (const [path, payload] of cases) {
    const { res, calls } = await post(healthy(), path, payload);
    assert.equal(res.statusCode, 400, `${path} ${JSON.stringify(payload)}`);
    assert.equal(calls.length, 0);
  }
  const badId = await post(healthy(), "/noise", { noise: true }, "not-a-uuid");
  assert.equal(badId.res.statusCode, 400);
  assert.match(String(badId.body.error), /UUID/);
  assert.equal(badId.calls.length, 0);
  const notObject = await post(healthy(), "/noise", ["x"]);
  assert.equal(notObject.res.statusCode, 400);
});

test("skip forwards the whole-minute UTC fire time", async () => {
  const routes = { ...healthy(), [`POST /candybars/${UTC_ID}/skip`]: () => json({ skipped: true, fireTime: "x" }) };
  const { res, calls, body } = await post(routes, "/skip", { fireTime: "2026-11-04T09:00:00+00:00" });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls[0], { method: "POST", path: `/candybars/${UTC_ID}/skip`, search: "", body: { fireTime: "2026-11-04T09:00:00Z" } });
  assert.deepEqual(body, { ok: true, skipped: true, fireTime: "2026-11-04T09:00:00Z" });
});

test("skip-rest-of-day computes the date in the candybar's own time zone", async () => {
  // 02:30 UTC on 2026-11-04 is still 9:30 PM on 2026-11-03 in New York.
  const routes = { ...healthy(), [`POST /candybars/${NY}/skip-rest-of-day`]: () => json({ skipped: true, date: "2026-11-03" }) };
  const ny = await post(routes, "/skip-rest-of-day", { fireTime: "2026-11-04T02:30:00Z" }, NY);
  assert.equal(ny.res.statusCode, 200);
  assert.deepEqual(ny.calls.find((c) => c.method === "POST")?.body, { date: "2026-11-03" });
  assert.deepEqual(ny.body, { ok: true, skipped: true, date: "2026-11-03", timezone: "America/New_York" });

  const routes2 = { ...healthy(), [`POST /candybars/${UTC_ID}/skip-rest-of-day`]: () => json({ skipped: true }) };
  const utc = await post(routes2, "/skip-rest-of-day", { fireTime: "2026-11-04T02:30:00Z" });
  assert.deepEqual(utc.calls.find((c) => c.method === "POST")?.body, { date: "2026-11-04" });
});

test("skip-rest-of-day for an unknown candybar is 404, and 502 when the list cannot be read", async () => {
  const unknown = await post(healthy(), "/skip-rest-of-day", { fireTime: "2026-11-04T02:30:00Z" }, "01a17a00-0000-7000-8000-0000000000ff");
  assert.equal(unknown.res.statusCode, 404);
  resetCandybarCache();
  const down = await post({}, "/skip-rest-of-day", { fireTime: "2026-11-04T02:30:00Z" });
  assert.equal(down.res.statusCode, 502);
});

test("noise is PUT to mark and DELETE to unmark", async () => {
  const routes = { ...healthy(), [`PUT /candybars/${UTC_ID}/noise`]: () => json({}), [`DELETE /candybars/${UTC_ID}/noise`]: () => json({}) };
  const on = await post(routes, "/noise", { noise: true });
  const off = await post(routes, "/noise", { noise: false });
  assert.equal(on.calls[0].method, "PUT");
  assert.equal(off.calls[0].method, "DELETE");
  assert.deepEqual(off.body, { ok: true, noise: false });
});

test("enabled and archived forward their flag, and the response never carries the detail shape", async () => {
  const routes = {
    ...healthy(),
    [`POST /candybars/${UTC_ID}/enabled`]: () => json({ id: UTC_ID, enabled: true, runner: { argv: ["/planted"] } }),
    [`POST /candybars/${UTC_ID}/archived`]: () => json({ id: UTC_ID, archived: true, enabled: false, runner: { argv: ["/planted"] } })
  };
  const en = await post(routes, "/enabled", { enabled: true });
  assert.deepEqual(en.calls[0].body, { enabled: true });
  assert.deepEqual(en.body, { ok: true, enabled: true });
  const ar = await post(routes, "/archived", { archived: true });
  assert.deepEqual(ar.calls[0].body, { archived: true });
  assert.deepEqual(ar.body, { ok: true, archived: true, enabled: false });
  assert.equal(JSON.stringify(ar.body).includes("planted"), false);
});

test("steward returns the queued task with 202, and a duplicate maps to 409 with the task id", async () => {
  const routes = { ...healthy(), [`POST /candybars/${UTC_ID}/steward`]: () => json(task({ id: "t9", status: "queued", action: "evaluate" }), 202) };
  const ok = await post(routes, "/steward", { action: "evaluate" });
  assert.equal(ok.res.statusCode, 202);
  assert.deepEqual(ok.calls[0].body, { action: "evaluate" });
  assert.equal((ok.body.task as { id: string }).id, "t9");

  const dup = { ...healthy(), [`POST /candybars/${UTC_ID}/steward`]: () => json({ title: "Task already active", detail: "enrich is already running", taskId: "t1" }, 409) };
  const conflict = await post(dup, "/steward", { action: "enrich" });
  assert.equal(conflict.res.statusCode, 409);
  assert.deepEqual(conflict.body, { error: "enrich is already running", taskId: "t1" });
});

test("upstream problem+json detail becomes { error } with the upstream status; unreachable is 502", async () => {
  const refuse = { ...healthy(), [`POST /candybars/${UTC_ID}/enabled`]: () => json({ title: "Archived", detail: "unarchive it first" }, 409) };
  const r = await post(refuse, "/enabled", { enabled: true });
  assert.equal(r.res.statusCode, 409);
  assert.deepEqual(r.body, { error: "unarchive it first" });

  const text = { ...healthy(), [`POST /candybars/${UTC_ID}/archived`]: () => new Response("upstream sad", { status: 503 }) };
  const t = await post(text, "/archived", { archived: true });
  assert.equal(t.res.statusCode, 503);
  assert.match(String(t.body.error), /HTTP 503: upstream sad/);

  const gone = Fastify();
  registerCandybarRoutes(gone, { fetchImpl: (async () => { throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } }); }) as unknown as typeof import("undici").fetch, baseUrl: BASE });
  const res = await gone.inject({ method: "POST", url: `/api/modules/candybar/${UTC_ID}/archived`, payload: { archived: true } });
  assert.equal(res.statusCode, 502);
  assert.match(res.json().error, /ECONNREFUSED/);
  await gone.close();
});

test("GET tasks proxies with limit 20 by default, validates the limit, and allowlists the shape", async () => {
  const routes = { ...healthy(), [`GET /candybars/${UTC_ID}/steward/tasks`]: () => json({ candybarId: UTC_ID, tasks: [{ ...task(), planted: "x" }, { junk: true }] }) };
  const { impl, calls } = fake(routes);
  const app = Fastify();
  registerCandybarRoutes(app, { fetchImpl: impl, baseUrl: BASE });
  const res = await app.inject({ method: "GET", url: `/api/modules/candybar/${UTC_ID}/tasks` });
  assert.equal(res.statusCode, 200);
  assert.equal(calls[0].search, "?limit=20");
  const body = res.json() as { tasks: Array<Record<string, unknown>> };
  assert.equal(body.tasks.length, 1);
  assert.equal("planted" in body.tasks[0], false);
  assert.equal(body.tasks[0].sessionId, "ses_abc");
  assert.equal((await app.inject({ method: "GET", url: `/api/modules/candybar/${UTC_ID}/tasks?limit=500` })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/modules/candybar/nope/tasks" })).statusCode, 400);
  const missing = Fastify();
  registerCandybarRoutes(missing, { fetchImpl: fake({}).impl, baseUrl: BASE });
  assert.equal((await missing.inject({ method: "GET", url: `/api/modules/candybar/${UTC_ID}/tasks` })).statusCode, 404);
  await app.close();
  await missing.close();
});

test("the schedule snapshot drops fires of archived candybars", async () => {
  const rows = [
    { candybarId: UTC_ID, name: "deploy-smoke", schedule: "0 9 * * *", fireTime: "2026-11-03T21:30:00+00:00", state: "upcoming", skipped: false, noise: false },
    { candybarId: OLD, name: "old-job", schedule: "0 9 * * *", fireTime: "2026-11-03T21:31:00+00:00", state: "upcoming", skipped: false, noise: false }
  ];
  const { impl } = fake({ ...healthy(), "GET /schedule": () => json(rows) });
  const app = Fastify();
  registerCandybarRoutes(app, { fetchImpl: impl, baseUrl: BASE });
  const q = new URLSearchParams({ from: "2026-11-03T05:00:00Z", to: "2026-11-04T05:00:00Z" });
  const res = await app.inject({ method: "GET", url: `/api/modules/candybar/schedule?${q}` });
  const body = res.json() as SchedulePayload;
  assert.deepEqual(body.candybars.map((c) => c.id), [UTC_ID]);
  assert.equal(body.rows.length, 1);
  await app.close();
});

test("pure helpers: local date, fire time, problem message, task summary, profile projection", () => {
  assert.equal(localDate(Date.parse("2026-11-04T02:30:00Z"), "America/New_York"), "2026-11-03");
  assert.equal(localDate(Date.parse("2026-11-04T02:30:00Z"), "Asia/Tokyo"), "2026-11-04");
  assert.equal(localDate(Date.parse("2026-11-04T02:30:00Z"), "Not/AZone"), undefined);
  assert.equal(parseFireTime("2026-11-04T09:00:00-05:00"), "2026-11-04T14:00:00Z");
  assert.equal(parseFireTime("2026-11-04T09:00:01Z"), undefined);
  assert.equal(parseFireTime(undefined), undefined);
  assert.equal(problemMessage(JSON.stringify({ title: "T", detail: "D" }), 409), "D");
  assert.equal(problemMessage(JSON.stringify({ title: "T" }), 409), "T");
  assert.equal(problemMessage("", 500), "HTTP 500");
  const tasks = [projectTask(task({ id: "a", createdAt: "2026-11-03T01:00:00Z", status: "succeeded" }))!, projectTask(task({ id: "b", createdAt: "2026-11-03T02:00:00Z", status: "queued", action: "fix" }))!, projectTask(task({ id: "c", candybarId: NY }))!];
  const s = summarizeTasks(tasks, UTC_ID);
  assert.deepEqual(s.active.map((t) => t.id), ["b"]);
  assert.deepEqual({ enrich: s.latest.enrich?.id, fix: s.latest.fix?.id }, { enrich: "a", fix: "b" });
  assert.equal(projectTask({ id: "x" }), undefined);
  assert.equal(projectProfile({ nope: 1 }), undefined);
  assert.equal(projectProfile({ candybarId: UTC_ID })?.overview, null);
  assert.equal(projectProfile({ candybarId: UTC_ID, evaluation: { outcome: "Great" } })?.evaluation, null, "an unknown outcome is not rendered");
});

test("a profile read begun before a write does not repopulate the caches the write invalidated", async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  let slow = true;
  const routes = healthy();
  const profiles = routes["GET /profiles"];
  routes["GET /profiles"] = async (c) => {
    if (slow) {
      slow = false;
      await gate;
    }
    return profiles(c);
  };
  routes[`PUT /candybars/${UTC_ID}/noise`] = () => json({});
  const { impl, calls } = fake(routes);
  const app = Fastify();
  registerCandybarRoutes(app, { fetchImpl: impl, baseUrl: BASE });
  const first = app.inject({ method: "GET", url: "/api/modules/candybar/list" });
  await new Promise((r) => setTimeout(r, 30));
  await app.inject({ method: "POST", url: `/api/modules/candybar/${UTC_ID}/noise`, payload: { noise: true } });
  release();
  await first;
  await app.inject({ method: "GET", url: "/api/modules/candybar/list" });
  assert.equal(calls.filter((c) => c.path === "/profiles").length, 2, "the stale read was not cached");
  await app.close();
  void ({} as CandybarPayload);
});

test("a schedule-window read begun before a skip does not repopulate the window cache (the skipped fire stays gone)", async () => {
  // A list poll is still reading the window when the operator skips the next fire. The reload right after the skip
  // reads a fresh window; the older read then lands and must not be cached over it.
  const t0 = Math.ceil(Date.now() / 60_000) * 60_000 + 5 * 60_000;
  const fireIso = (t: number) => new Date(t).toISOString().replace(".000Z", "+00:00");
  let skipped = false;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  let firstRead = true;
  const routes = healthy();
  routes["GET /schedule"] = async (c) => {
    const from = Date.parse(new URLSearchParams(c.search).get("from") ?? "");
    // Only the slice holding the fires answers rows; the stale read is the one that saw them unskipped.
    const rows = from <= t0 && t0 < from + 5 * 3_600_000
      ? [
          { candybarId: UTC_ID, name: "deploy-smoke", schedule: "* * * * *", fireTime: fireIso(t0), state: "upcoming", skipped, noise: false },
          { candybarId: UTC_ID, name: "deploy-smoke", schedule: "* * * * *", fireTime: fireIso(t0 + 60_000), state: "upcoming", skipped: false, noise: false }
        ]
      : [];
    if (firstRead) await gate;
    return json(rows);
  };
  routes[`POST /candybars/${UTC_ID}/skip`] = () => {
    skipped = true;
    return json({ skipped: true });
  };
  const { impl, calls } = fake(routes);
  const app = Fastify();
  registerCandybarRoutes(app, { fetchImpl: impl, baseUrl: BASE });
  const next = async () => ((await app.inject({ method: "GET", url: "/api/modules/candybar/list" })).json() as CandybarPayload).candybars.find((c) => c.id === UTC_ID)?.nextFire;

  const stale = app.inject({ method: "GET", url: "/api/modules/candybar/list" });
  await new Promise((r) => setTimeout(r, 30));
  firstRead = false;
  const skip = await app.inject({ method: "POST", url: `/api/modules/candybar/${UTC_ID}/skip`, payload: { fireTime: new Date(t0).toISOString() } });
  assert.equal(skip.statusCode, 200);
  assert.equal(await next(), new Date(t0 + 60_000).toISOString(), "the reload after the skip shows the fire after it");
  release();
  await stale;
  assert.equal(await next(), new Date(t0 + 60_000).toISOString(), "the older read did not bring the skipped fire back");
  assert.equal(calls.filter((c) => c.path === "/schedule").length, 10, "two window reads, the third list served from the fresh one");
  await app.close();
});

test("skip-rest-of-day refuses a date the operator did not confirm, and answers the date and zone it skipped", async () => {
  const routes = { ...healthy(), [`POST /candybars/${UTC_ID}/skip-rest-of-day`]: () => json({ skipped: true }) };
  const wrong = await post(routes, "/skip-rest-of-day", { fireTime: "2026-11-04T03:07:00Z", expectDate: "2026-11-03" });
  assert.equal(wrong.res.statusCode, 409);
  assert.match(String(wrong.body.error), /falls on 2026-11-04 in UTC, not 2026-11-03; nothing was skipped/);
  assert.equal(wrong.calls.some((c) => c.method === "POST"), false, "nothing reached Candybar");
  const right = await post(routes, "/skip-rest-of-day", { fireTime: "2026-11-04T03:07:00Z", expectDate: "2026-11-04" });
  assert.equal(right.res.statusCode, 200);
  assert.deepEqual(right.body, { ok: true, skipped: true, date: "2026-11-04", timezone: "UTC" });
  const junk = await post(routes, "/skip-rest-of-day", { fireTime: "2026-11-04T03:07:00Z", expectDate: "Nov 4" });
  assert.equal(junk.res.statusCode, 400);
});

test("a steward 409 for a twin task carries the twin, read back from Candybar", async () => {
  const twin = task({ id: "01a1a47d-8eb9-73fc-b3e5-bd780154a482", action: "evaluate", status: "running", startedAt: "2026-11-03T17:42:00Z" });
  const routes = {
    ...healthy(),
    [`POST /candybars/${UTC_ID}/steward`]: () => json({ title: "Steward task already active", detail: "deploy-smoke already has a running evaluate task", taskId: twin.id }, 409),
    [`GET /candybars/${UTC_ID}/steward/tasks`]: () => json({ candybarId: UTC_ID, tasks: [twin, task()] })
  };
  const r = await post(routes, "/steward", { action: "evaluate" });
  assert.equal(r.res.statusCode, 409);
  assert.equal(r.body.taskId, twin.id);
  assert.deepEqual((r.body.task as { id: string; status: string; startedAt: string }), projectTask(twin));
  // An archived-fix 409 names no task: it stays a plain refusal.
  const archived = { ...healthy(), [`POST /candybars/${UTC_ID}/steward`]: () => json({ title: "Candybar is archived", detail: "archived candybars may be enriched and evaluated, not fixed" }, 409) };
  const a = await post(archived, "/steward", { action: "fix" });
  assert.deepEqual(a.body, { error: "archived candybars may be enriched and evaluated, not fixed" });
  assert.equal(a.calls.filter((c) => c.method === "GET" && c.path.endsWith("/steward/tasks")).length, 0);
});

test("the schedule snapshot names each candybar's own time zone", async () => {
  const rows = [
    { candybarId: NY, name: "honda-hunt", schedule: "0 9 * * *", fireTime: "2026-11-03T21:30:00+00:00", state: "upcoming", skipped: false, noise: false },
    { candybarId: "01a17a00-0000-7000-8000-0000000000ee", name: "unlisted", schedule: "0 9 * * *", fireTime: "2026-11-03T21:31:00+00:00", state: "upcoming", skipped: false, noise: false }
  ];
  const { impl } = fake({ ...healthy(), "GET /schedule": () => json(rows) });
  const app = Fastify();
  registerCandybarRoutes(app, { fetchImpl: impl, baseUrl: BASE });
  const q = new URLSearchParams({ from: "2026-11-03T05:00:00Z", to: "2026-11-04T05:00:00Z" });
  const body = (await app.inject({ method: "GET", url: `/api/modules/candybar/schedule?${q}` })).json() as SchedulePayload;
  assert.deepEqual(body.candybars.map((c) => [c.name, c.timezone]), [["honda-hunt", "America/New_York"], ["unlisted", undefined]]);
  await app.close();
});

test("the new steward fields pass the allowlist: follow-up status, task outcomes, cost and tokens", () => {
  const t = projectTask(task({ status: "succeeded", action: "refactor", outcome: "done_not_proven", costUsd: 0.4213, tokens: { input: 1200, output: 340, cache_read: 50, planted: 9, reasoning: "x" } }))!;
  assert.equal(t.outcome, "done_not_proven");
  assert.equal(t.costUsd, 0.4213);
  assert.deepEqual(t.tokens, { input: 1200, output: 340, cacheRead: 50 });
  assert.deepEqual(projectTask(task({ tokens: 1540 }))?.tokens, { total: 1540 });
  assert.deepEqual(projectTask(task({ tokens: { input: 10, output: 2, reasoning: 1, cache: { read: 7, write: 0 } } }))?.tokens, { input: 10, output: 2, reasoning: 1, cacheRead: 7, cacheWrite: 0 }, "OpenCode's nested cache counts");
  assert.equal(projectTask(task({ costUsd: -1, tokens: {} }))?.costUsd, undefined);
  assert.equal(projectTask(task({ outcome: "rm -rf /; echo" }))?.outcome, undefined, "an outcome is a word, never free text");
  const p = projectProfile({ ...PROFILE, evaluation: { ...PROFILE.evaluation, outcome: "Orphaned", followUp: "archive", followUpStatus: "flagged", followUpTaskId: null } })!;
  assert.equal(p.evaluation?.followUpStatus, "flagged");
  assert.equal("followUpTaskId" in (p.evaluation ?? {}), false);
  const q = projectProfile({ ...PROFILE, evaluation: { ...PROFILE.evaluation, followUpStatus: "queued", followUpTaskId: "01a1a480-3dd5-753c-83d4-9c27eeec79d1" } })!;
  assert.equal(q.evaluation?.followUpTaskId, "01a1a480-3dd5-753c-83d4-9c27eeec79d1");
});

// ---------- round 3: stale profiles and tasks (N4), cancel (N2) ----------

/** A flaky Candybar: `/profiles` and `/steward/tasks` answer from `mode`, which a test flips between reads. */
function flaky(mode: { current: "good" | "timeout" | "gone" | "bad" }) {
  const routes = healthy();
  const answer = (good: () => Response) => () => {
    if (mode.current === "good") return good();
    if (mode.current === "gone") return new Response("not found", { status: 404 });
    if (mode.current === "bad") return json({ nope: true });
    return new Response("gateway timeout", { status: 504 });
  };
  const profiles = routes["GET /profiles"];
  const tasks = routes["GET /steward/tasks"];
  routes["GET /profiles"] = answer(() => profiles({} as Call) as Response);
  routes["GET /steward/tasks"] = answer(() => tasks({} as Call) as Response);
  return fake(routes);
}

test("a transient failure keeps the last good profiles and tasks, marked stale with their age (N4)", async () => {
  const mode = { current: "good" as "good" | "timeout" | "gone" | "bad" };
  const { impl } = flaky(mode);
  let now = NOW;
  const read = () => readCandybars({ fetchImpl: impl, baseUrl: BASE, now: () => now });
  const fresh = await read();
  assert.equal(fresh.stale, undefined, "fresh reads carry no stale marker");
  mode.current = "timeout";
  now = NOW + 40_000;
  const p = await read();
  const row = p.candybars.find((c) => c.id === UTC_ID)!;
  assert.equal(row.profile?.project?.name, "Candybar", "the last good profile stands");
  assert.deepEqual(row.tasks?.active.map((t) => t.id), ["t1"], "and the last good tasks");
  assert.deepEqual(p.stale, { profiles: 40, tasks: 40 });
  assert.ok(p.warnings.some((w) => /profiles from an older read \(40s ago\): HTTP 504/.test(w)));
  assert.ok(p.warnings.some((w) => /steward tasks from an older read \(40s ago\): HTTP 504/.test(w)));
  assert.equal(p.warnings.some((w) => /unavailable/.test(w)), false);
  // Another cycle that also fails: still the first good read, now older.
  now = NOW + 75_000;
  assert.deepEqual((await read()).stale, { profiles: 75, tasks: 75 });
  // It recovers: fresh again, no marker.
  mode.current = "good";
  now = NOW + 90_000;
  const back = await read();
  assert.equal(back.stale, undefined);
  assert.equal(back.warnings.some((w) => /older read/.test(w)), false);
});

test("a 404 on profiles or tasks is not stale-served, and a read that never worked has nothing to serve (N4)", async () => {
  const mode = { current: "good" as "good" | "timeout" | "gone" | "bad" };
  const { impl } = flaky(mode);
  let now = NOW;
  const read = () => readCandybars({ fetchImpl: impl, baseUrl: BASE, now: () => now });
  await read();
  mode.current = "gone";
  now = NOW + 30_000;
  const p = await read();
  for (const c of p.candybars) {
    assert.equal("profile" in c, false, "an older Candybar without the route: the buttons stay off");
    assert.equal("tasks" in c, false);
  }
  assert.equal(p.stale, undefined);
  assert.ok(p.warnings.some((w) => /profiles unavailable: HTTP 404/.test(w)));
  // Never readable: the first read times out.
  resetCandybarCache();
  mode.current = "timeout";
  const never = await read();
  assert.equal("profile" in never.candybars[0], false);
  assert.equal(never.stale, undefined);
  assert.ok(never.warnings.some((w) => /steward tasks unavailable: HTTP 504/.test(w)));
});

test("with Candybar's list down, the last good profiles and tasks stand in, marked stale (N4)", async () => {
  const routes = healthy();
  const { impl } = fake(routes);
  let now = NOW;
  await readCandybars({ fetchImpl: impl, baseUrl: BASE, now: () => now });
  const down = fake({ ...routes, "GET /candybars": () => new Response("down", { status: 503 }) });
  now = NOW + 20_000; // past the 10 s list cache, so the read goes back to Candybar
  const p = await readCandybars({ fetchImpl: down.impl, baseUrl: BASE, now: () => now });
  assert.equal(p.source.down, true);
  assert.equal(p.candybars.find((c) => c.id === UTC_ID)?.profile?.project?.name, "Candybar");
  assert.deepEqual(p.stale, { profiles: 20, tasks: 20 });
  assert.equal(down.calls.some((c) => c.path === "/profiles" || c.path === "/steward/tasks"), false, "no further reads while the list is down");
});

const TASK_ID = "01a1a47d-8eb9-73fc-b3e5-bd780154a482";

test("cancel forwards to Candybar's cancel route and answers the cancelled task (N2)", async () => {
  const cancelled = task({ id: TASK_ID, action: "enrich", status: "failed", error: "cancelled by operator", finishedAt: "2026-11-03T17:46:00Z" });
  const routes = { ...healthy(), [`POST /steward/tasks/${TASK_ID}/cancel`]: () => json(cancelled) };
  const { impl, calls } = fake(routes);
  const app = Fastify();
  registerCandybarRoutes(app, { fetchImpl: impl, baseUrl: BASE });
  await app.inject({ method: "GET", url: "/api/modules/candybar/list" });
  const res = await app.inject({ method: "POST", url: `/api/modules/candybar/tasks/${TASK_ID.toUpperCase()}/cancel`, payload: {} });
  assert.equal(res.statusCode, 200);
  const body = res.json() as { ok: boolean; task: { id: string; status: string; error: string } };
  assert.deepEqual([body.ok, body.task.id, body.task.status, body.task.error], [true, TASK_ID, "failed", "cancelled by operator"]);
  assert.equal(calls.filter((c) => c.path === `/steward/tasks/${TASK_ID}/cancel`).length, 1, "the id is lowercased and forwarded once");
  // The write dropped the caches: the next list goes back to Candybar.
  await app.inject({ method: "GET", url: "/api/modules/candybar/list" });
  assert.equal(calls.filter((c) => c.path === "/steward/tasks" && c.search === "?limit=200").length, 2);
  await app.close();
});

test("cancel validates the task id, and Candybar's 409 and 404 come back as { error } with that status (N2)", async () => {
  const app = Fastify();
  const { impl, calls } = fake({
    [`POST /steward/tasks/${TASK_ID}/cancel`]: () => json({ title: "Steward task already finished", detail: `task ${TASK_ID} is already succeeded` }, 409),
    "POST /steward/tasks/01a1a47d-0000-7000-8000-000000000000/cancel": () => json({ title: "Steward task not found", detail: "no steward task with that id" }, 404)
  });
  registerCandybarRoutes(app, { fetchImpl: impl, baseUrl: BASE });
  for (const id of ["not-a-uuid", "..%2F..%2Fcandybars", `${TASK_ID}x`]) {
    const res = await app.inject({ method: "POST", url: `/api/modules/candybar/tasks/${id}/cancel`, payload: {} });
    assert.equal(res.statusCode, 400, id);
  }
  assert.equal(calls.length, 0, "nothing invalid reaches Candybar");
  const finished = await app.inject({ method: "POST", url: `/api/modules/candybar/tasks/${TASK_ID}/cancel`, payload: {} });
  assert.equal(finished.statusCode, 409);
  assert.deepEqual(finished.json(), { error: `task ${TASK_ID} is already succeeded` });
  const unknown = await app.inject({ method: "POST", url: "/api/modules/candybar/tasks/01a1a47d-0000-7000-8000-000000000000/cancel", payload: {} });
  assert.equal(unknown.statusCode, 404);
  assert.deepEqual(unknown.json(), { error: "no steward task with that id" });
  // Unreachable Candybar: 502.
  const down = Fastify();
  registerCandybarRoutes(down, { fetchImpl: (async () => { throw new Error("connect ECONNREFUSED"); }) as unknown as typeof import("undici").fetch, baseUrl: BASE });
  const r = await down.inject({ method: "POST", url: `/api/modules/candybar/tasks/${TASK_ID}/cancel`, payload: {} });
  assert.equal(r.statusCode, 502);
  await app.close();
  await down.close();
});

test("project sets the operator's canonical project, resolved from the registry and written as manual", async () => {
  let put: unknown;
  const routes = { ...healthy(), [`PUT /candybars/${UTC_ID}/profile`]: (c: Call) => { put = c.body; return json({ ...PROFILE, project: (c.body as { project: unknown }).project }); } };
  const { res, body } = await post(routes, "/project", { projectId: "holocene" });
  assert.equal(res.statusCode, 200);
  const project = { id: "holocene", name: "Holocene", confidence: 1, method: "manual" };
  assert.deepEqual(put, { project }, "the registry's own name goes upstream, never the client's");
  assert.deepEqual(body, { ok: true, project });
});

test("project null clears it; an unknown, conflicting or unreadable project writes nothing", async () => {
  let put: unknown;
  const routes = { ...healthy(), [`PUT /candybars/${UTC_ID}/profile`]: (c: Call) => { put = c.body; return json(PROFILE); } };
  const cleared = await post(routes, "/project", { projectId: null });
  assert.equal(cleared.res.statusCode, 200);
  assert.deepEqual(put, { project: null });
  assert.deepEqual(cleared.body, { ok: true, project: null });

  const unknown = await post(routes, "/project", { projectId: "nope" });
  assert.equal(unknown.res.statusCode, 422);
  assert.match(String(unknown.body.error), /No PJangler project/);
  assert.equal(unknown.calls.length, 0);
  const dup = await post(routes, "/project", { projectId: "dup" });
  assert.equal(dup.res.statusCode, 409);
  assert.equal(dup.calls.length, 0);
  const down = await post(routes, "/project", { projectId: "holocene" }, UTC_ID, async () => { throw Error("down"); });
  assert.equal(down.res.statusCode, 503);
  assert.equal(down.calls.length, 0);
});

test("a Candybar refusal of the profile write comes back with its status and keeps the caches", async () => {
  const routes = { ...healthy(), [`PUT /candybars/${UTC_ID}/profile`]: () => json({ title: "Candybar not found", detail: "no candybar registered with id x" }, 404) };
  const { res, body } = await post(routes, "/project", { projectId: "candybar" });
  assert.equal(res.statusCode, 404);
  assert.match(String(body.error), /no candybar registered/);
});

test("the project list offers every canonical project A to Z and leaves out a conflicting id", async () => {
  const { listProjects, registerProjectListRoute } = await import("./project-identity.js");
  assert.deepEqual(listProjects(REGISTRY), [{ id: "candybar", name: "Candybar" }, { id: "holocene", name: "Holocene" }]);
  assert.equal(listProjects({ nope: 1 }), undefined);
  const app = Fastify();
  registerProjectListRoute(app, async () => REGISTRY);
  const ok = await app.inject({ method: "GET", url: "/api/modules/projects" });
  assert.equal(ok.statusCode, 200);
  assert.equal((ok.json() as { projects: unknown[] }).projects.length, 2);
  await app.close();
  const down = Fastify();
  registerProjectListRoute(down, async () => { throw Error("x"); });
  assert.equal((await down.inject({ method: "GET", url: "/api/modules/projects" })).statusCode, 503);
  await down.close();
});

// ---- live steward tasks ----
const fact = (cursor: number, kind: string, over: Record<string, unknown> = {}) => ({
  cursor,
  envelope: { type: `bloodbank.cron.steward_task.${kind}`, time: "2026-11-28T17:00:00Z", data: { task_id: `t${cursor}`, candybar_id: UTC_ID, action: "enrich", ...over } }
});
type FeedRow = ReturnType<StewardFeed["since"]>[number];
function fakeFeed(rows: FeedRow[] = []) {
  const listeners = new Set<(c: { kind: string }) => void>();
  return {
    rows,
    feed: {
      subscribe: (l: (c: { kind: string }) => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
      latest: () => rows.at(-1)?.cursor ?? 0,
      since: (after: number, limit: number) => rows.filter((r) => r.cursor > after).slice(0, limit)
    },
    push(row: FeedRow) { rows.push(row); for (const l of listeners) l({ kind: "event" }); },
    listeners
  };
}
async function readFrames(url: string, want: number, headers: Record<string, string> = {}) {
  const ctl = new AbortController();
  const res = await fetch(url, { headers, signal: ctl.signal });
  const reader = res.body!.getReader();
  let text = "";
  const frames: Array<{ id?: string; event?: string; data?: unknown }> = [];
  while (frames.length < want) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
    let end: number;
    while ((end = text.indexOf("\n\n")) >= 0) {
      const block = text.slice(0, end); text = text.slice(end + 2);
      const f: { id?: string; event?: string; data?: unknown } = {};
      for (const line of block.split("\n")) {
        const [k, ...v] = line.split(": "); const val = v.join(": ");
        if (k === "id") f.id = val; else if (k === "event") f.event = val; else if (k === "data") f.data = JSON.parse(val);
      }
      if (f.event) frames.push(f);
    }
  }
  ctl.abort();
  return { status: res.status, type: res.headers.get("content-type"), frames };
}

test("taskMove reads a steward fact into a task move and skips anything malformed", async () => {
  const { taskMove } = await import("./candybar.js");
  assert.deepEqual(taskMove(fact(4, "started")), { taskId: "t4", candybarId: UTC_ID, action: "enrich", status: "running", at: "2026-11-28T17:00:00Z" });
  assert.equal(taskMove(fact(5, "completed"))?.status, "succeeded");
  assert.equal(taskMove(fact(6, "exploded")), undefined);
  assert.equal(taskMove(fact(7, "queued", { task_id: 9 })), undefined);
  assert.equal(taskMove({ cursor: 8, envelope: { type: "bloodbank.cron.candybar.invoked", data: {} } }), undefined);
});

test("the task stream sends ready, then each new steward move as it is collected, with the cursor as its id", async () => {
  const f = fakeFeed([fact(3, "queued")]);
  const app = Fastify();
  registerCandybarRoutes(app, { fetchImpl: fake(healthy()).impl, baseUrl: BASE, steward: f.feed, pingMs: 60_000 });
  const base = await app.listen({ port: 0, host: "127.0.0.1" });
  const reading = readFrames(`${base}/api/modules/candybar/tasks/stream`, 3);
  await new Promise((r) => setTimeout(r, 100));
  f.push(fact(9, "started"));
  f.push({ cursor: 10, envelope: { type: "bloodbank.cron.steward_task.started", data: {} } }); // malformed: skipped
  f.push(fact(11, "failed"));
  const { status, type, frames } = await reading;
  assert.equal(status, 200);
  assert.match(String(type), /text\/event-stream/);
  assert.deepEqual(frames[0], { event: "ready", data: { cursor: 3 } }, "a fresh viewer starts after what already happened");
  assert.deepEqual(frames.slice(1).map((x) => [x.id, (x.data as { status: string }).status]), [["9", "running"], ["11", "failed"]]);
  await app.close();
  assert.equal(f.listeners.size, 0, "every subscription is released on close");
});

test("Last-Event-ID replays the moves a dropped viewer missed; a bad cursor is 400; no feed is 503", async () => {
  const f = fakeFeed([fact(3, "queued"), fact(4, "started"), fact(5, "completed")]);
  const app = Fastify();
  registerCandybarRoutes(app, { fetchImpl: fake(healthy()).impl, baseUrl: BASE, steward: f.feed, pingMs: 60_000 });
  const base = await app.listen({ port: 0, host: "127.0.0.1" });
  const { frames } = await readFrames(`${base}/api/modules/candybar/tasks/stream`, 3, { "last-event-id": "3" });
  assert.deepEqual(frames.slice(1).map((x) => x.id), ["4", "5"]);
  assert.equal((await fetch(`${base}/api/modules/candybar/tasks/stream?after=x1`)).status, 400);
  await app.close();
  const bare = Fastify();
  registerCandybarRoutes(bare, { fetchImpl: fake(healthy()).impl, baseUrl: BASE });
  assert.equal((await bare.inject({ method: "GET", url: "/api/modules/candybar/tasks/stream" })).statusCode, 503);
  await bare.close();
});

test("a steward fact drops the cached tasks, so the next list read has the move", async () => {
  let reads = 0;
  const routes = { ...healthy(), "GET /steward/tasks": (call: Call) => { if (!call.search.includes("active=1")) reads += 1; return json({ tasks: [task({ status: reads > 1 ? "succeeded" : "running" })] }); } };
  const f = fakeFeed();
  const app = Fastify();
  registerCandybarRoutes(app, { fetchImpl: fake(routes).impl, baseUrl: BASE, steward: f.feed });
  const list = async () => (await app.inject({ method: "GET", url: "/api/modules/candybar/list" })).json() as CandybarPayload;
  assert.equal((await list()).candybars.find((c) => c.id === UTC_ID)?.tasks?.latest.enrich?.status, "running");
  await list();
  assert.equal(reads, 1, "cached between polls");
  f.push(fact(12, "completed", { task_id: "t1" }));
  assert.equal((await list()).candybars.find((c) => c.id === UTC_ID)?.tasks?.latest.enrich?.status, "succeeded");
  assert.equal(reads, 2);
  await app.close();
});
