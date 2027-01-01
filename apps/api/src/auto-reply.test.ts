import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { registerAutoReplyRoutes } from "./auto-reply.js";
import { registerHttpPolicy } from "./http-policy.js";

test("auth precedes parsing and the namespace has no CORS", async () => {
  const app = Fastify();
  await registerHttpPolicy(app);
  let calls = 0;
  registerAutoReplyRoutes(app, async () => { calls++; return { status_code: 202, body: { status: "accepted" } }; }, async () => ["x".repeat(32)]);
  const unauth = await app.inject({ method: "POST", url: "/api/auto-reply/memos", headers: { "content-type": "application/json", origin: "https://example.test" }, payload: "{" });
  assert.equal(unauth.statusCode, 401);
  assert.equal(unauth.headers["cache-control"], "no-store");
  assert.equal(unauth.headers["access-control-allow-origin"], undefined);
  assert.equal(calls, 0);
  const ok = await app.inject({ method: "POST", url: "/api/auto-reply/memos", headers: { authorization: `Bearer ${"x".repeat(32)}` }, payload: {} });
  assert.equal(ok.statusCode, 202);
  const invalid = await app.inject({ method: "POST", url: "/api/auto-reply/memos", headers: { authorization: `Bearer ${"x".repeat(32)}`, "content-type": "application/json" }, payload: "{" });
  assert.equal(invalid.statusCode, 400);
  const alias = await app.inject({ method: "POST", url: "/api/%61uto-reply/memos", headers: { origin: "https://example.test" }, payload: {} });
  assert.equal(alias.statusCode, 401);
  assert.equal(alias.headers["access-control-allow-origin"], undefined);
  await app.close();
});
