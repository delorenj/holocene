import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { registerSessionFocusRoutes, type FocusDeps } from "./session-focus.js";

// The fake pair stands in for the op:// item: tests must prove it reaches the upstream headers
// and nothing else (no response body, no error text, no log-shaped output).
const CLIENT_ID = "fake-client-id-for-tests";
const CLIENT_SECRET = "fake-credential-for-tests";

type Recorded = { url: string; method: string; headers: Record<string, string>; body: string | null };

function stubDeps(upstream: (call: Recorded) => { status: number; body?: unknown; etag?: string } | { throw: true }): { deps: FocusDeps; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const call: Recorded = {
      url: String(url),
      method: init?.method ?? "GET",
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])),
      body: typeof init?.body === "string" ? init.body : null
    };
    calls.push(call);
    const answer = upstream(call);
    if ("throw" in answer) throw new Error("connect ECONNREFUSED 127.0.0.1:8791");
    return new Response(answer.body === undefined ? "" : JSON.stringify(answer.body), {
      status: answer.status,
      headers: { "content-type": "application/json", ...(answer.etag ? { etag: answer.etag } : {}) }
    });
  }) as typeof fetch;
  return {
    calls,
    deps: {
      baseUrl: "http://127.0.0.1:8791/v1/session-focus",
      credentials: async () => ({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET }),
      fetchImpl
    }
  };
}

function build(deps: FocusDeps) {
  const app = Fastify();
  registerSessionFocusRoutes(app, deps);
  return app;
}

test("projects and session reads are proxied with the scope's service headers and no-store", async () => {
  const { deps, calls } = stubDeps(() => ({ status: 200, body: { projects: [{ project_id: "holocene", name: "Holocene" }], source: "pjangler_registry" } }));
  const app = build(deps);
  try {
    const res = await app.inject({ method: "GET", url: "/api/session-focus/projects" });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.deepEqual(res.json(), { projects: [{ project_id: "holocene", name: "Holocene" }], source: "pjangler_registry" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://127.0.0.1:8791/v1/session-focus/projects");
    assert.equal(calls[0].headers["cf-access-client-id"], CLIENT_ID);
    assert.equal(calls[0].headers["cf-access-client-secret"], CLIENT_SECRET);
    assert.equal(calls[0].body, null);

    const list = await app.inject({ method: "GET", url: "/api/session-focus/sessions" });
    assert.equal(list.statusCode, 200);
    assert.equal(list.headers["cache-control"], "no-store");
  } finally { await app.close(); }
});

test("create forwards the body verbatim and returns the upstream 201 with its ETag", async () => {
  const session = { session_id: "11111111-1111-5111-8111-111111111111", revision: 1, intent: "monitoring_only", action_authorized: false };
  const { deps, calls } = stubDeps(() => ({ status: 201, body: { session, monitoring: { status: "off_duty" } }, etag: "\"1\"" }));
  const app = build(deps);
  try {
    const res = await app.inject({
      method: "POST",
      url: "/api/session-focus/sessions",
      headers: { "content-type": "application/json" },
      payload: { session_id: session.session_id, text: "watch the build and the docs", projects: [{ mention: "Holocene", project_id: "holocene" }, { mention: "unclear" }] }
    });
    assert.equal(res.statusCode, 201);
    assert.equal(res.headers.etag, "\"1\"");
    assert.equal(res.headers["cache-control"], "no-store");
    assert.deepEqual(res.json(), { session, monitoring: { status: "off_duty" } });
    assert.equal(calls[0].method, "POST");
    assert.deepEqual(JSON.parse(calls[0].body!), {
      session_id: session.session_id,
      text: "watch the build and the docs",
      projects: [{ mention: "Holocene", project_id: "holocene" }, { mention: "unclear" }]
    });
  } finally { await app.close(); }
});

test("mutations forward If-Match, and 428/412 pass through so the client re-reads and re-confirms", async () => {
  const { deps, calls } = stubDeps((call) => {
    if (call.method === "PATCH" && call.headers["if-match"] === "\"3\"") {
      return { status: 412, body: { error: "changed revision" } };
    }
    if (call.method === "PATCH") return { status: 428, body: { error: "If-Match: \"<revision>\" required" } };
    if (call.method === "PUT") return { status: 200, body: { session: { revision: 4 } }, etag: "\"4\"" };
    return { status: 200, body: { session: { revision: 5, ended_at: "2026-11-29T12:00:00Z" } }, etag: "\"5\"" };
  });
  const app = build(deps);
  try {
    const id = "11111111-1111-5111-8111-111111111111";
    const missing = await app.inject({ method: "PATCH", url: `/api/session-focus/sessions/${id}`, headers: { "content-type": "application/json" }, payload: { text: "amendment" } });
    assert.equal(missing.statusCode, 428, "a missing precondition is the contract's 428, not a generic error");
    assert.deepEqual(missing.json(), { error: "If-Match: \"<revision>\" required" });
    assert.equal(calls.at(-1)!.headers["if-match"], undefined);

    const stale = await app.inject({ method: "PATCH", url: `/api/session-focus/sessions/${id}`, headers: { "content-type": "application/json", "if-match": "\"3\"" }, payload: { text: "amendment" } });
    assert.equal(stale.statusCode, 412);
    assert.deepEqual(stale.json(), { error: "changed revision" });
    assert.equal(calls.at(-1)!.headers["if-match"], "\"3\"");

    const put = await app.inject({ method: "PUT", url: `/api/session-focus/sessions/${id}`, headers: { "content-type": "application/json", "if-match": "\"3\"" }, payload: { text: "replacement", projects: [] } });
    assert.equal(put.statusCode, 200);
    assert.equal(put.headers.etag, "\"4\"");
    assert.equal(calls.at(-1)!.method, "PUT");
    assert.deepEqual(JSON.parse(calls.at(-1)!.body!), { text: "replacement", projects: [] });

    const del = await app.inject({ method: "DELETE", url: `/api/session-focus/sessions/${id}`, headers: { "if-match": "\"4\"" } });
    assert.equal(del.statusCode, 200);
    assert.equal(del.headers.etag, "\"5\"");
    assert.equal(calls.at(-1)!.method, "DELETE");
    assert.equal(calls.at(-1)!.body, null, "end carries no body");
  } finally { await app.close(); }
});

test("upstream 5xx and an unreachable upstream are a generic 503 with no internals", async () => {
  for (const answer of [{ status: 500, body: { error: "sqlite3.OperationalError: database is locked at /private/state/session-focus.sqlite3" } }, { throw: true } as const]) {
    const { deps } = stubDeps(() => answer as { status: number; body: unknown });
    const app = build(deps);
    try {
      const res = await app.inject({ method: "GET", url: "/api/session-focus/sessions/11111111-1111-5111-8111-111111111111" });
      assert.equal(res.statusCode, 503);
      assert.equal(res.headers["cache-control"], "no-store");
      assert.deepEqual(res.json(), { error: "focus_unavailable" });
      assert.doesNotMatch(res.body, /sqlite|private|ECONNREFUSED|127\.0\.0\.1/);
    } finally { await app.close(); }
  }
});

test("unavailable credentials fail closed: no upstream call, a generic 503, and no credential material anywhere", async () => {
  const deps: FocusDeps = {
    baseUrl: "http://127.0.0.1:8791/v1/session-focus",
    credentials: async () => undefined,
    fetchImpl: (async () => { throw new Error("must never be called"); }) as typeof fetch
  };
  const app = build(deps);
  try {
    const res = await app.inject({ method: "GET", url: "/api/session-focus/projects" });
    assert.equal(res.statusCode, 503);
    assert.deepEqual(res.json(), { error: "focus_unavailable" });
  } finally { await app.close(); }
});

test("credential values never appear in any response, and a browser Origin is never forwarded upstream", async () => {
  const { deps, calls } = stubDeps(() => ({ status: 200, body: { session: { revision: 2 } }, etag: "\"2\"" }));
  const app = build(deps);
  try {
    const id = "11111111-1111-5111-8111-111111111111";
    for (const res of [
      await app.inject({ method: "GET", url: `/api/session-focus/sessions/${id}`, headers: { origin: "https://agent-pad.delo.sh" } }),
      await app.inject({ method: "POST", url: "/api/session-focus/sessions", headers: { "content-type": "application/json", origin: "https://agent-pad.delo.sh" }, payload: { text: "x", projects: [] } })
    ]) {
      assert.equal(res.statusCode, 200);
      assert.doesNotMatch(JSON.stringify({ body: res.body, headers: res.headers }), new RegExp(`${CLIENT_ID}|${CLIENT_SECRET}`));
      assert.equal(res.headers["access-control-allow-origin"], undefined, "these routes add no CORS/browser exposure");
    }
    for (const call of calls) assert.equal(call.headers.origin, undefined);
  } finally { await app.close(); }
});
