import assert from "node:assert/strict";
import { test } from "node:test";
import { forwardPrivateRead } from "./forward";

const path = "/api/modules/genesis/clients/a:b/context";
const origin = "https://operator.example";
const env = { HOLOCENE_AUTO_OPERATOR_ORIGIN: origin, HOLOCENE_AUTO_GOOGLE_AUDIENCE: "audience", HOLOCENE_AUTO_OPERATOR_EMAIL: "operator@example.test", HOLOCENE_API_INTERNAL_URL: "http://127.0.0.1:1" };
const make = (body: unknown, headers: Record<string, string> = {}, url = "https://operator.example/api/operator-private-read") => new Request(url, { method: "POST", headers: { origin, "content-type": "application/json", authorization: "Bearer fixture", ...headers }, body: JSON.stringify(body) });

test("forwarder has an exact origin, body and semantic path boundary before upstream", async () => {
  const originalEnv = { ...process.env }; const originalFetch = globalThis.fetch; let calls = 0; let destination = ""; let forwarded: RequestInit | undefined;
  Object.assign(process.env, env);
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => { calls++; destination = String(url); forwarded = init; return Response.json({ fixture: true }); }) as typeof fetch;
  try {
    for (const request of [make({ path }, { origin: "null" }), make({ path }, { origin: "https://evil.example" }), make({ path }, { origin: "" }), make({ path }, { authorization: "" }), make({ path }, { "sec-fetch-site": "cross-site" }), make({ path }, { "content-type": "text/plain" }), make({ path: path + "?" }), make({ path: path + "/" }), make({ path: "/api/modules/genesis/clients/a%3Ab/context" }), make({ path, extra: true }), make({ path }, {}, "https://operator.example/api/operator-private-read?x=1")]) {
      const result = await forwardPrivateRead(request); assert.notEqual(result.status, 200); assert.equal(calls, 0); assert.match(result.headers.get("cache-control") ?? "", /no-store/);
    }
    const evaluation = "/api/modules/evaluations/private/01234567-89ab-cdef-0123-456789abcdef";
    assert.equal((await forwardPrivateRead(make({ path: evaluation + "/assessments" }))).status, 400);
    assert.equal((await forwardPrivateRead(make({ path: evaluation }))).status, 200);
    calls = 0;
    const result = await forwardPrivateRead(make({ path }));
    assert.equal(result.status, 200); assert.equal(calls, 1); assert.equal(destination, `http://127.0.0.1:1${path}`); assert.equal((forwarded?.headers as Record<string, string>).origin, origin);
    for (const media of ["application/jsonp", "application/json-anything", "text/html"]) {
      globalThis.fetch = (async () => new Response("html", { headers: { "content-type": media } })) as typeof fetch;
      assert.equal((await forwardPrivateRead(make({ path }))).status, 503);
    }
    globalThis.fetch = (async () => new Response('{"ok":true}', { headers: { "content-type": "application/json; charset=utf-8" } })) as typeof fetch;
    assert.equal((await forwardPrivateRead(make({ path }))).status, 200);
    globalThis.fetch = (async () => new Response("not json", { headers: { "content-type": "application/json" } })) as typeof fetch;
    assert.equal((await forwardPrivateRead(make({ path }))).status, 503);
    globalThis.fetch = (async () => new Response(" ".repeat(1048577), { headers: { "content-type": "application/json" } })) as typeof fetch;
    assert.equal((await forwardPrivateRead(make({ path }))).status, 503);
    let effects = 0, cancelled = false;
    globalThis.fetch = (async () => { effects++; return Response.json({}); }) as typeof fetch;
    const controller = new AbortController();
    const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("{")); }, cancel() { cancelled = true; } });
    const request = new Request(`${origin}/api/operator-private-read`, { method: "POST", headers: { origin, "content-type": "application/json", authorization: "Bearer fixture" }, body, signal: controller.signal, duplex: "half" } as RequestInit);
    const pending = forwardPrivateRead(request); controller.abort(); await pending;
    assert.equal(effects, 0); assert.equal(cancelled, true);
    delete process.env.HOLOCENE_AUTO_OPERATOR_EMAIL;
    assert.equal((await forwardPrivateRead(make({ path }))).status, 503); assert.equal(calls, 1);
  } finally { process.env = originalEnv; globalThis.fetch = originalFetch; }
});
