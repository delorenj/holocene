import assert from "node:assert/strict";
import { test } from "node:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { connect } from "node:net";
import { registerHttpPolicy } from "./http-policy.js";
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: "jwk" }), kid: "test", alg: "RS256", use: "sig" };
const enc = (x: unknown) => Buffer.from(JSON.stringify(x)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const unsigned = `${enc({ alg: "RS256", kid: "test" })}.${enc({ iss: "https://accounts.google.com", aud: "synthetic", exp: now + 300, iat: now, email: "operator@example.test", email_verified: true })}`;
const token = `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), pair.privateKey).toString("base64url")}`;
const headers = { origin: "https://operator.example", authorization: `Bearer ${token}` };
import Fastify from "fastify";
import { EventStore } from "./event-store.js";
import { EventCollector } from "./event-collector.js";
import { GenesisOperatorClient, PASSIVE_RESPONSE_BYTES, registerGenesisRoutes } from "./genesis-routes.js";

const data: Record<string, unknown> = {
  "/api/operator/clients": [{ id: "a", name: "A", kind: "test", employee: null, note: "SECRET" }, { id: "b", name: "B" }],
  "/api/operator/overview": { checked: "2026-01-01T00:00:00Z", clients: [] },
  guidance: { tone: "direct", detail: "concise", capability: "disabled", note: "SECRET" },
  walkthrough: { steps: [], answers: {}, charter: { version: null, charter: null } }, setup: { outcomes: [] }, friction: { items: [] },
  digest: { body: null, created: null, generated_by: null, stale: true },
  chat: { messages: [{ id: "1", role: "note", content: "SECRET", created: "2026-01-01T00:00:00Z" }, { id: "2", role: "client", content: "hello", created: "2026-01-01T00:00:00Z" }] },
};
function fixture(transport?: typeof fetch, noConfig = false) {
  const app = Fastify(); registerHttpPolicy(app); const store = new EventStore(":memory:"); const calls: string[] = []; let secretReads = 0;
  registerGenesisRoutes(app, new EventCollector(store), { operatorAuth: noConfig ? null : { origin: headers.origin, auth: { audience: "synthetic", operators: ["operator@example.test"], keys: async () => ({ keys: [jwk] }) } }, baseUrl: "https://example.invalid", secrets: async () => { secretReads++; return "synthetic"; }, http: async (input, init) => {
    const url = new URL(String(input)); calls.push(`${init?.method} ${url.pathname}${url.search}`);
    if (transport) return transport(input, init);
    const value = data[url.pathname] ?? data[url.pathname.split("/").at(-1)!];
    return new Response(JSON.stringify(value ?? { error: "SECRET" }), { status: value ? 200 : 404 });
  } });
  return { app, calls, secretReads: () => secretReads };
}
test("passive routes use only supported GET paths and strip private content", async t => {
  const { app, calls } = fixture(); t.after(() => app.close());
  const roster = await app.inject({ url: "/api/modules/genesis/roster", headers }); assert.equal(roster.statusCode, 200);
  assert.equal(roster.json().clients.length, 2); assert.equal(roster.json().overview, "partial");
  const detail = await app.inject({ url: "/api/modules/genesis/clients/a/context", headers }); assert.equal(detail.statusCode, 200);
  assert.equal(detail.json().client_id, "a"); assert.doesNotMatch(detail.body + roster.body, /SECRET/);
  assert.deepEqual(detail.json().parts.chat.data.messages.map((m: { role: string }) => m.role), ["client"]);
  assert.deepEqual(calls.sort(), ["GET /api/operator/clients", "GET /api/operator/overview", ...["guidance", "walkthrough", "setup", "friction", "digest", "chat"].map(p => `GET /api/operator/clients/a/${p}`)].sort());
});
test("invalid client ids do not reach owner", async t => {
  const { app, calls } = fixture(); t.after(() => app.close());
  const bad = await app.inject({ url: "/api/modules/genesis/clients/a%2Fb/context", headers });
  assert.ok([400, 404].includes(bad.statusCode)); assert.equal(calls.length, 0);
});

test("unauthorized, wrong origin and query strings stop before credentials and upstream", async t => {
  const { app, calls, secretReads } = fixture(); t.after(() => app.close());
  for (const h of [{}, { ...headers, authorization: "Bearer invalid" }, { ...headers, origin: "https://other.invalid" }]) {
    const res = await app.inject({ url: "/api/modules/genesis/clients/a/context", headers: h });
    assert.equal(res.statusCode, 403); assert.equal(res.headers["access-control-allow-origin"], undefined);
  }
  for (const url of ["/api/modules/genesis/roster?x=1", "/api/modules/genesis/clients/a/context?%78=1"]) {
    const res = await app.inject({ url, headers }); assert.equal(res.statusCode, 404);
  }
  assert.equal(calls.length, 0); assert.equal(secretReads(), 0);
});

test("real Genesis client boundary denies invalid identities and aliases before secret and transport", async t => {
  const configured = fixture(), missing = fixture(undefined, true);
  t.after(async () => { await configured.app.close(); await missing.app.close(); });
  const signed = (overrides: Record<string, unknown>) => {
    const payload = { iss: "https://accounts.google.com", aud: "synthetic", exp: now + 300, iat: now, email: "operator@example.test", email_verified: true, ...overrides };
    const value = `${enc({ alg: "RS256", kid: "test" })}.${enc(payload)}`;
    return `${value}.${sign("RSA-SHA256", Buffer.from(value), pair.privateKey).toString("base64url")}`;
  };
  for (const url of ["/api/modules/genesis/roster", "/api/modules/genesis/clients/a/context"]) {
    for (const h of [
      {}, { authorization: headers.authorization }, { ...headers, origin: "null" }, { ...headers, origin: "https://wrong.invalid" },
      { ...headers, authorization: "Bearer invalid" }, ...[{ exp: now - 60 }, { aud: "wrong" }, { email: "other@example.test" }].map(claims => ({ ...headers, authorization: `Bearer ${signed(claims)}` })),
    ]) {
      const res = await configured.app.inject({ url, headers: h });
      assert.equal(res.statusCode, 403); assert.equal(res.headers["cache-control"], "private, no-store"); assert.equal(res.headers["access-control-allow-origin"], undefined);
      assert.deepEqual(res.json(), { error: "forbidden" });
    }
    const res = await missing.app.inject({ url, headers }); assert.equal(res.statusCode, 403); assert.equal(res.headers["cache-control"], "private, no-store");
  }
  for (const url of ["/api/modules/genesis/roster?x=1", "/api/modules/genesis/roster/", "/api/modules/genesis/clients/a%3Ab/context", "/api/modules/genesis/clients/a%2Fb/context", "/api/modules/genesis/clients/a/context?x=1"]) {
    const res = await configured.app.inject({ url, headers }); assert.ok(res.statusCode >= 400, url); assert.equal(res.headers["access-control-allow-origin"], undefined, url); assert.equal(res.headers["cache-control"], "private, no-store", url);
  }
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS"] as const) {
    for (const url of ["/api/modules/genesis/roster", "/api/modules/genesis/clients/a/context"]) {
      const res = await configured.app.inject({ method, url, headers }); assert.ok(res.statusCode >= 400); assert.equal(res.headers["cache-control"], "private, no-store"); assert.equal(res.headers["access-control-allow-origin"], undefined);
    }
  }
  const address = await configured.app.listen({ port: 0, host: "127.0.0.1" });
  const port = Number(new URL(address).port);
  for (const path of ["/api/modules/genesis/roster?", "/api/modules/genesis/clients/a/context?"]) {
    const result = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, "127.0.0.1", () => socket.end(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nOrigin: ${headers.origin}\r\nAuthorization: ${headers.authorization}\r\nConnection: close\r\n\r\n`));
      let text = ""; socket.on("data", chunk => { text += chunk; }); socket.on("end", () => resolve(text)); socket.on("error", reject);
    });
    assert.match(result, /^HTTP\/1\.1 404 /); assert.match(result, /cache-control: private, no-store/i); assert.doesNotMatch(result, /access-control-allow-origin/i);
  }
  assert.equal(configured.secretReads(), 0); assert.deepEqual(configured.calls, []); assert.equal(missing.secretReads(), 0); assert.deepEqual(missing.calls, []);
});

test("passive owner refusals and transport errors do not disclose bodies or call action endpoints", async t => {
  const { app, calls } = fixture(async input => {
    const part = new URL(String(input)).pathname.split("/").at(-1);
    if (part === "chat") return new Response(JSON.stringify({ error: "SECRET" }), { status: 403 });
    if (part === "setup") throw new Error("SECRET");
    return new Response(JSON.stringify(data[part!] ?? {}));
  });
  t.after(() => app.close());
  const res = await app.inject({ url: "/api/modules/genesis/clients/a/context", headers });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().parts.chat.state, "unauthorized");
  assert.equal(res.json().parts.setup.state, "unavailable");
  assert.doesNotMatch(res.body, /SECRET/);
  assert.deepEqual(calls.sort(), ["guidance", "walkthrough", "setup", "friction", "digest", "chat"].map(p => `GET /api/operator/clients/a/${p}`).sort());
});

test("malformed owner sections remain explicitly malformed", async t => {
  const oldChat = data.chat, oldSetup = data.setup;
  data.chat = { messages: [{ id: "1", role: "client", content: 42, created: "2026-01-01T00:00:00Z" }] };
  data.setup = { outcomes: [{}] };
  const { app, calls } = fixture();
  t.after(async () => { data.chat = oldChat; data.setup = oldSetup; await app.close(); });
  const res = await app.inject({ url: "/api/modules/genesis/clients/a/context", headers });
  assert.equal(res.statusCode, 200); assert.equal(res.json().parts.chat.state, "malformed"); assert.equal(res.json().parts.setup.state, "malformed");
  assert.equal(calls.length, 6); assert.ok(calls.every(c => c.startsWith("GET ")));
});

test("real context route projects exact conversational roles and rejects malformed roles without leaking notes", async t => {
  let malformed = false;
  const { app } = fixture(async input => {
    const part = new URL(String(input)).pathname.split("/").at(-1)!;
    if (part !== "chat") return new Response(JSON.stringify(data[part]));
    const row = (role: unknown, content: string) => ({ id: role === "client" ? "c" : "x", role, content, created: "2026-01-01T00:00:00Z" });
    return new Response(JSON.stringify({ messages: [row("client", "hello"), row("assistant", "welcome"), row(malformed ? ["note"] : "note", "fixture-private-note")] }));
  });
  t.after(() => app.close());
  const good = await app.inject({ url: "/api/modules/genesis/clients/a/context", headers });
  assert.equal(good.json().parts.chat.state, "available");
  assert.deepEqual(good.json().parts.chat.data.messages.map((m: { role: string }) => m.role), ["client", "assistant"]);
  assert.doesNotMatch(good.body, /fixture-private-note/);
  malformed = true;
  const bad = await app.inject({ url: "/api/modules/genesis/clients/a/context", headers });
  assert.deepEqual(bad.json().parts.chat, { state: "malformed", data: null });
  assert.doesNotMatch(bad.body, /fixture-private-note/);
});

test("passive client bounds streamed bytes and deadline, cancelling unsafe or stalled streams", async () => {
  const makeClient = (http: typeof fetch) => new GenesisOperatorClient({ secrets: async () => "synthetic", http, baseUrl: "https://example.invalid", tokenRef: "fixture" });
  const encoder = new TextEncoder();
  const small = makeClient(async () => new Response(new ReadableStream({ start(c) { c.enqueue(encoder.encode('{"ok":')); c.enqueue(encoder.encode('true}')); c.close(); } })));
  assert.deepEqual(await small.callPassive("/fixture", { timeoutMs: 500 }), { ok: true, status: 200, body: { ok: true } });

  for (const scenario of ["oversized", "stalled", "invalid-utf8", "invalid-json", "external-abort"] as const) {
    let cancelled = false;
    const client = makeClient(async () => new Response(new ReadableStream<Uint8Array>({
      start(c) {
        if (scenario === "oversized") { c.enqueue(new Uint8Array(PASSIVE_RESPONSE_BYTES)); c.enqueue(new Uint8Array(1)); }
        if (scenario === "invalid-utf8") { c.enqueue(new Uint8Array([0xff])); c.close(); }
        if (scenario === "invalid-json") { c.enqueue(encoder.encode('{')); c.close(); }
      },
      cancel() { cancelled = true; },
    }), { headers: { "content-length": "1" } }));
    const controller = new AbortController();
    if (scenario === "external-abort") setTimeout(() => controller.abort(), 10);
    const result = await client.callPassive("/fixture", { timeoutMs: 50, signal: controller.signal });
    assert.deepEqual(result, { ok: false, status: 503, error: "unavailable" }, scenario);
    if (["oversized", "stalled", "external-abort"].includes(scenario)) assert.equal(cancelled, true, scenario);
  }
  const action = makeClient(async () => new Response(JSON.stringify({ content: "x".repeat(PASSIVE_RESPONSE_BYTES + 1) })));
  assert.equal((await action.call("GET", "/existing-action")).ok, true);
});

test("direct roster client disconnect cancels both pending owner streams", async t => {
  let started = 0, cancelled = 0;
  let allStarted!: () => void, allCancelled!: () => void;
  const starts = new Promise<void>(resolve => { allStarted = resolve; });
  const cancels = new Promise<void>(resolve => { allCancelled = resolve; });
  const { app } = fixture(async () => new Response(new ReadableStream<Uint8Array>({
    start() { if (++started === 2) allStarted(); },
    cancel() { if (++cancelled === 2) allCancelled(); },
  })));
  t.after(() => app.close());
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const controller = new AbortController();
  const request = fetch(`${address}/api/modules/genesis/roster`, { headers, signal: controller.signal }).catch(() => undefined);
  const limit = AbortSignal.timeout(2000);
  const bounded = <T>(promise: Promise<T>) => Promise.race([promise, new Promise<never>((_, reject) => limit.addEventListener("abort", () => reject(new Error("fixture timeout")), { once: true }))]);
  try { await bounded(starts); controller.abort(); await bounded(cancels); await request; assert.equal(cancelled, 2); }
  finally { controller.abort(); }
});

test("direct roster API rejects oversized owner streams without response data", async t => {
  let cancelled = false;
  const { app } = fixture(async input => {
    if (new URL(String(input)).pathname.endsWith("overview")) return new Response(JSON.stringify(data["/api/operator/overview"]));
    return new Response(new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new Uint8Array(PASSIVE_RESPONSE_BYTES)); c.enqueue(new TextEncoder().encode("fixture-private")); },
      cancel() { cancelled = true; },
    }));
  });
  t.after(() => app.close());
  const result = await app.inject({ url: "/api/modules/genesis/roster", headers });
  assert.equal(result.statusCode, 502);
  assert.deepEqual(result.json(), { error: "unavailable" });
  assert.equal(cancelled, true);
});
