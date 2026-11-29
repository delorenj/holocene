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
  }) as typeof fetch });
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

test("transport failure is 502 and no edit success is reported", async (t) => {
  const { app } = rig(() => { throw new Error("connection refused"); }); t.after(() => app.close());
  const res = await app.inject({ url: "/api/modules/candybar/definitions", method: "POST", payload: body });
  assert.equal(res.statusCode, 502); assert.match(res.json().error, /connection refused/);
});
