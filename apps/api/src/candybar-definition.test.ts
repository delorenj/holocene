import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { registerCandybarRoutes, resetCandybarCache } from "./candybar.js";

const id = "01a176ae-bd0a-7b8f-8e20-08665b8beb9a";
const row = { id, name: "proof-job", description: "", tags: ["qa"], schedule: "0 9 * * *", timezone: "UTC", noise: false, enabled: false, archived: false, createdAt: "2026-11-28T00:00:00Z" };
const base = "http://candybar.test";
const body = { name: "proof-job", tags: ["qa"], schedule: "0 9 * * *", timezone: "UTC", runner: { kind: "exec", argv: ["/usr/bin/true"] }, enabled: false };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
type Call = { method: string; path: string; body?: unknown };
function rig(handler: (call: Call) => Response | Promise<Response>) {
  resetCandybarCache();
  const calls: Call[] = [];
  const app = Fastify();
  registerCandybarRoutes(app, { baseUrl: base, fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
    const call = { method: init?.method ?? "GET", path: new URL(String(url)).pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call); return handler(call);
  }) as unknown as typeof import("undici").fetch });
  return { app, calls };
}

test("registration forwards a paused supported runner and refreshes the list cache", async (t) => {
  let name = "old";
  const { app, calls } = rig((call) => {
    if (call.path === "/candybars" && call.method === "GET") return json([{ ...row, name }]);
    if (call.path === "/candybars" && call.method === "POST") { name = "proof-job"; return json(row, 201); }
    return json({ invocations: [] });
  }); t.after(() => app.close());
  await app.inject("/api/modules/candybar/list");
  const res = await app.inject({ url: "/api/modules/candybar/definitions", method: "POST", payload: body });
  assert.equal(res.statusCode, 201);
  assert.equal(res.json().candybar.enabled, false);
  assert.deepEqual(calls.filter((c) => c.method === "POST").map((c) => c.body), [body]);
  await app.inject("/api/modules/candybar/list");
  assert.equal(calls.filter((c) => c.path === "/candybars" && c.method === "GET").length, 2);
});

test("runner read exposes the actual execution and PATCH forwards only changed fields without lifecycle", async (t) => {
  const { app, calls } = rig((call) => call.path.endsWith("/runner") ? json({ runner: { kind: "hermes", profile: "holocene-pm", job_id: "a1b2c3" }, entrypoint: null }) : json(row));
  t.after(() => app.close());
  const read = await app.inject(`/api/modules/candybar/${id}/runner`);
  assert.deepEqual(read.json(), { runner: { kind: "hermes", profile: "holocene-pm", job_id: "a1b2c3" } });
  const detail = await app.inject(`/api/modules/candybar/${id}/definition`);
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.json().schedule, row.schedule);
  const patch = { schedule: "15 9 * * *", entrypoint: "/usr/bin/true" };
  const res = await app.inject({ url: `/api/modules/candybar/${id}/definition`, method: "PATCH", payload: patch });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.filter((c) => c.method === "PATCH").map((c) => c.body), [patch]);
  assert.equal(calls.some((c) => c.path.endsWith("/enabled")), false);
});

test("invalid bodies never reach upstream, including dual execution and lifecycle fields", async (t) => {
  const { app, calls } = rig(() => json(row)); t.after(() => app.close());
  for (const payload of [{ ...body, enabled: true }, { ...body, name: "proof-" }, { ...body, entrypoint: "/usr/bin/true" }, { ...body, timezone: "Nowhere/Here" }, { ...body, runner: { kind: "exec", argv: [] } }]) {
    const res = await app.inject({ url: "/api/modules/candybar/definitions", method: "POST", payload });
    assert.equal(res.statusCode, 422);
  }
  assert.equal((await app.inject({ url: `/api/modules/candybar/${id}/definition`, method: "PATCH", payload: { enabled: true } })).statusCode, 422);
  assert.equal(calls.length, 0);
});

test("duplicate, missing id, upstream refusal and unavailable runner are actionable", async (t) => {
  const { app } = rig((call) => {
    if (call.method === "POST") return json({ detail: "name is already taken" }, 409);
    if (call.method === "PATCH") return json({ detail: "no candybar with that id" }, 404);
    return json({ detail: "upstream offline" }, 503);
  }); t.after(() => app.close());
  const create = await app.inject({ url: "/api/modules/candybar/definitions", method: "POST", payload: body });
  assert.equal(create.statusCode, 409); assert.match(create.json().error, /already taken/);
  const edit = await app.inject({ url: `/api/modules/candybar/${id}/definition`, method: "PATCH", payload: { schedule: "1 9 * * *" } });
  assert.equal(edit.statusCode, 404); assert.match(edit.json().error, /no candybar/);
  assert.equal((await app.inject(`/api/modules/candybar/${id}/runner`)).statusCode, 503);
});

test("runner read refuses malformed and unavailable execution without treating it as an empty replacement", async (t) => {
  const { app, calls } = rig((call) => call.path.endsWith("/runner") ? json({ runner: null, entrypoint: null }) : json(row));
  t.after(() => app.close());
  const res = await app.inject(`/api/modules/candybar/${id}/runner`);
  assert.equal(res.statusCode, 502);
  assert.match(res.json().error, /unreadable runner/);
  assert.equal(calls.some((call) => call.method === "PATCH"), false);
  const dual = rig(() => json({ runner: { kind: "unknown" }, entrypoint: "/usr/bin/true" }));
  t.after(() => dual.app.close());
  assert.equal((await dual.app.inject(`/api/modules/candybar/${id}/runner`)).statusCode, 502, "an unreadable present runner is not replaced with the other field");
});

test("all supported runner kinds use the same narrow registration adapter", async (t) => {
  const { app, calls } = rig(() => json(row, 201)); t.after(() => app.close());
  const executions = [
    { runner: { kind: "systemd", unit: "safe.service" } },
    { runner: { kind: "hermes", profile: "holocene-pm", job_id: "a1b2c3" } },
    { runner: { kind: "n8n", webhook: "candybar/proof" } },
    { entrypoint: "/usr/bin/true" }
  ];
  for (const execution of executions) {
    const res = await app.inject({ url: "/api/modules/candybar/definitions", method: "POST", payload: { ...body, runner: undefined, ...execution } });
    assert.equal(res.statusCode, 201, res.body);
  }
  assert.equal(calls.filter((call) => call.method === "POST").length, executions.length);
});

test("old in-flight runner read cannot repopulate the cache invalidated by PATCH", async (t) => {
  let release!: () => void, announce!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const seen = new Promise<void>((resolve) => { announce = resolve; });
  let runner = { kind: "exec", argv: ["/usr/bin/true"], timeout_s: 60 };
  let reads = 0;
  const { app } = rig(async (call) => {
    if (call.method === "PATCH") { runner = (call.body as { runner: typeof runner }).runner; return json(row); }
    if (call.path.endsWith("/runner")) {
      const snapshot = runner;
      if (++reads === 1) { announce(); await gate; }
      return json({ runner: snapshot, entrypoint: null });
    }
    if (call.path === "/candybars") return json([{ ...row, enabled: true }]);
    if (call.path.endsWith("/invocations")) return json({ invocations: [{ startedAt: new Date(Date.now() - 2 * 3600_000).toISOString(), result: null }] });
    if (call.path.startsWith("/schedule") || call.path === "/profiles") return json([]);
    if (call.path === "/steward/tasks") return json({ tasks: [] });
    return json({});
  }); t.after(() => app.close());
  const old = app.inject("/api/modules/candybar/list");
  await seen;
  const write = await app.inject({ url: `/api/modules/candybar/${id}/definition`, method: "PATCH", payload: { runner: { ...runner, timeout_s: 20000 } } });
  assert.equal(write.statusCode, 200);
  release(); await old;
  const after = await app.inject("/api/modules/candybar/list");
  assert.equal(reads, 2);
  assert.equal(after.json().candybars[0].lastRun.stuck, undefined);
});

test("nullable supported optionals and control-character exec paths survive reads and writes", async (t) => {
  let runner: Record<string, unknown>;
  const { app, calls } = rig((call) => call.method === "GET" ? json({ runner, entrypoint: null }) : json(row, call.method === "POST" ? 201 : 200));
  t.after(() => app.close());
  const cases = [
    { kind: "exec", argv: ["/home/proof/a\nb", "\t", "😀"], workdir: "/home/proof/a\tb", timeout_s: null, on_failure: null },
    { kind: "exec", argv: ["/usr/bin/true"], workdir: null },
    { kind: "systemd", unit: "proof.service", on_failure: null },
    { kind: "hermes", profile: "holocene-pm", job_id: "a1b2", on_failure: null },
    { kind: "n8n", webhook: "proof", url: null, on_failure: null },
    { kind: "n8n", url: "https://example.test/proof", webhook: null }
  ];
  for (const value of cases) {
    runner = value;
    assert.equal((await app.inject(`/api/modules/candybar/${id}/runner`)).statusCode, 200);
    const create = await app.inject({ url: "/api/modules/candybar/definitions", method: "POST", payload: { ...body, runner } });
    assert.equal(create.statusCode, 201, create.body);
    const patch = await app.inject({ url: `/api/modules/candybar/${id}/definition`, method: "PATCH", payload: { runner } });
    assert.equal(patch.statusCode, 200, patch.body);
    assert.deepEqual(calls.at(-1)?.body, { runner });
  }
});

test("entrypoint paths preserve control characters but never accept NUL or lone surrogate", async (t) => {
  let entrypoint = "/proof/a\tb\n ";
  const { app, calls } = rig((call) => call.method === "GET" ? json({ runner: null, entrypoint }) : json(row, call.method === "POST" ? 201 : 200));
  t.after(() => app.close());
  assert.deepEqual((await app.inject(`/api/modules/candybar/${id}/runner`)).json(), { entrypoint });
  const create = await app.inject({ url: "/api/modules/candybar/definitions", method: "POST", payload: { ...body, runner: undefined, entrypoint } });
  assert.equal(create.statusCode, 201);
  assert.equal((calls.at(-1)?.body as { entrypoint: string }).entrypoint, entrypoint);
  assert.equal((await app.inject({ url: `/api/modules/candybar/${id}/definition`, method: "PATCH", payload: { entrypoint } })).statusCode, 200);
  for (const value of ["/proof\0", "/proof\ud800"]) {
    entrypoint = value;
    assert.equal((await app.inject(`/api/modules/candybar/${id}/runner`)).statusCode, 502);
    const before = calls.length;
    assert.equal((await app.inject({ url: `/api/modules/candybar/${id}/definition`, method: "PATCH", payload: { entrypoint } })).statusCode, 422);
    assert.equal(calls.length, before);
  }
});

test("strict local exec safety remains; nuanced n8n validation refuses upstream with its 422", async (t) => {
  const { app, calls } = rig(() => json({ detail: "canonical runner rejected unsafe data or URL" }, 422));
  t.after(() => app.close());
  for (const runner of [
    { kind: "exec", argv: ["/proof\0path"] },
    { kind: "exec", argv: ["printf", "\ud800"] },
    { kind: "exec", argv: ["true"], env: { BAD: "\udfff" } },
    { kind: "exec", argv: ["true"], env: null },
    { kind: "hermes", profile: "holocene-pm", job_id: "a1b2", timeout_s: null },
    { kind: "n8n", webhook: "proof", timeout_s: null },
    { kind: "n8n", webhook: "proof", data: null }
  ]) {
    const before = calls.length;
    assert.equal((await app.inject({ url: `/api/modules/candybar/${id}/definition`, method: "PATCH", payload: { runner } })).statusCode, 422);
    assert.equal(calls.length, before);
  }
  for (const runner of [
    { kind: "n8n", url: "https://example.test:99999/proof" },
    { kind: "n8n", webhook: "proof", data: { text: "é".repeat(12000) } },
    { kind: "n8n", webhook: "proof", data: { nested: [{ text: "\0" }] } },
    { kind: "n8n", webhook: "proof", data: { nested: [{ text: "\ud800" }] } }
  ]) {
    for (const method of ["POST", "PATCH"] as const) {
      const before = calls.length;
      const res = await app.inject({ url: method === "POST" ? "/api/modules/candybar/definitions" : `/api/modules/candybar/${id}/definition`, method, payload: method === "POST" ? { ...body, runner } : { runner } });
      assert.equal(res.statusCode, 422);
      assert.match(res.json().error, /canonical runner rejected/);
      assert.equal(res.json().ok, undefined);
      assert.equal(calls.length, before + 1);
    }
  }
});

test("transport failure is 502 and no edit success is reported", async (t) => {
  const { app } = rig(() => { throw new Error("connection refused"); }); t.after(() => app.close());
  const res = await app.inject({ url: "/api/modules/candybar/definitions", method: "POST", payload: body });
  assert.equal(res.statusCode, 502); assert.match(res.json().error, /connection refused/);
});
