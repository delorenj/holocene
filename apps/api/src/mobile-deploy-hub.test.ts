import assert from "node:assert/strict";
import { test } from "node:test";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import { registerMobileDeployHubRoutes, windowRange, READ_TIMEOUT_MS } from "./mobile-deploy-hub.js";

const prefix = "/api/modules/mobile-deploy-hub/";
type Fetch = typeof import("undici").fetch;
const fake = (fn: (url: string, init: any) => Promise<Response>): Fetch => fn as unknown as Fetch;
function setup(fetchImpl: Fetch, baseUrl = "http://hub.test/") {
  const app = Fastify({ forceCloseConnections: true });
  registerMobileDeployHubRoutes(app, { fetchImpl, baseUrl });
  return app;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

test("route set and all mirrored bodies", async () => {
  const seen: string[] = [];
  const routes: string[] = [];
  const app = Fastify();
  app.addHook("onRoute", (route) => { if (route.method === "GET") routes.push(route.url); });
  registerMobileDeployHubRoutes(app, { baseUrl: "http://hub.test/", fetchImpl: fake(async (url) => {
    seen.push(url);
    return json(url.endsWith("/status") ? { contract: 1, format: 1, checked_at: "now", hosts: {}, registry: {}, extra: 7 } : { extra: 7 });
  }) });
  try {
    assert.deepEqual(routes.sort(), ["health", "status", "stream", "discovery", "resources", "pools", "capacity", "utilisation", "history", "leases/:id"].map((s) => prefix + s).sort());
    for (const [route, key] of [["health", "health"], ["status", "status"], ["discovery", "discovery"], ["resources", "resources"], ["pools", "pools"], ["capacity?window=7", "capacity"], ["utilisation?window=1", "utilisation"], ["history", "history"], ["leases/l-0123456789ab", "lease"]]) {
      const res = await app.inject(prefix + route);
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers["cache-control"], "no-store");
      assert.deepEqual(res.json().source, { name: `mobile-deploy-hub/${key}`, value: "live", ageSeconds: 0, down: false });
      assert.equal(res.json()[key].extra, 7);
      if (key === "status") assert.deepEqual(res.json().status, { contract: 1, format: 1, checked_at: "now", hosts: {}, registry: {}, extra: 7 });
    }
    assert.deepEqual(seen.map((url) => new URL(url).pathname), ["/health", "/status", "/discovery", "/resources", "/pools", "/capacity", "/utilisation", "/history", "/leases/l-0123456789ab"]);
    assert.ok(seen.every((url) => url.startsWith("http://hub.test/")));
  } finally { await app.close(); }
});

test("window range and query validation", async () => {
  assert.deepEqual(windowRange(7, Date.parse("2026-12-09T12:34:56.789Z")), { from: "2026-12-02T12:34:00.000Z", to: "2026-12-09T12:34:00.000Z" });
  const urls: string[] = [];
  const app = setup(fake(async (url) => { urls.push(url); return json({}); }));
  try {
    for (const route of ["capacity", "capacity?window=3", "utilisation?window=7&window=7", "leases/BAD%20ID", "history?resource=a&resource=b", "history?limit=", "capacity?window=1&pool=a&resource=b", `capacity?window=1&pool=${"a".repeat(65)}`]) {
      const res = await app.inject(prefix + route);
      assert.equal(res.statusCode, 400, route);
      assert.equal(res.json().code, "MDH_USAGE");
    }
    assert.equal(urls.length, 0);
    await app.inject(prefix + "capacity?window=7&pool=phone&junk=yes");
    const capacity = new URL(urls[0]);
    assert.equal(capacity.searchParams.get("pool"), "phone");
    assert.equal(capacity.searchParams.has("junk"), false);
    assert.equal(Date.parse(capacity.searchParams.get("to")!) - Date.parse(capacity.searchParams.get("from")!), 7 * 86_400_000);
    assert.equal(Date.parse(capacity.searchParams.get("to")!) % 60_000, 0);
    await app.inject(prefix + "history?resource=s26&junk=1");
    assert.equal(new URL(urls[1]).search, "?resource=s26");
  } finally { await app.close(); }
});

test("contract errors, upstream problems, invalid responses and failures", async () => {
  const replies: (() => Promise<Response>)[] = [
    async () => json({ contract: 2 }), async () => json({ contract: 1, format: 1, checked_at: "now", registry: {} }),
    async () => json({ code: "HUB_LEASE_NOT_FOUND", reason: "unknown", extension: 1 }, 404),
    async () => new Response("bad"), async () => json([]), async () => { throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } }); },
    async () => { throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); }
  ];
  const app = setup(fake(async () => replies.shift()!()));
  try {
    for (const [route, status, code, reason] of [["status", 502, "MDH_CONTRACT", "unsupported-contract"], ["status", 502, "MDH_CONTRACT", "bad-document"], ["leases/l-1", 404, "HUB_LEASE_NOT_FOUND", "unknown"], ["health", 502, "MDH_HUB_DOWN", "hub-down"], ["health", 502, "MDH_HUB_DOWN", "hub-down"], ["health", 502, "MDH_HUB_DOWN", "hub-down"], ["history", 502, "MDH_HUB_DOWN", "hub-down"]] as const) {
      const res = await app.inject(prefix + route);
      assert.equal(res.statusCode, status);
      assert.match(String(res.headers["content-type"]), /^application\/problem\+json/);
      assert.equal(res.json().code, code); assert.equal(res.json().reason, reason);
      if (status === 404) assert.deepEqual(res.json(), { code, reason, extension: 1 });
      if (route === "health" && res.json().detail.includes("ECONNREFUSED")) assert.match(res.json().detail, /ECONNREFUSED/);
      if (route === "history") assert.match(res.json().detail, /10000ms/);
    }
  } finally { await app.close(); }
});

test("read timeout classes are reported for each route", async () => {
  const app = setup(fake(async () => { throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); }));
  try {
    for (const [route, timeout] of [["health", 4000], ["capacity?window=7", 10000], ["utilisation?window=7", 10000], ["history", 10000]] as const) {
      const res = await app.inject(prefix + route);
      assert.equal(res.statusCode, 502);
      assert.equal(res.json().code, "MDH_HUB_DOWN");
      assert.equal(res.json().detail, `timed out after ${timeout}ms`);
    }
  } finally { await app.close(); }
});

test("registration resolves environment once and defaults without network", async () => {
  const previous = process.env.MOBILE_DEPLOY_HUB_API_URL;
  const urls: string[] = [];
  const fetchImpl = fake(async (url, init) => { urls.push(url); assert.ok(init.signal instanceof AbortSignal); return json({}); });
  try {
    delete process.env.MOBILE_DEPLOY_HUB_API_URL;
    const fallback = Fastify(); registerMobileDeployHubRoutes(fallback, { fetchImpl });
    await fallback.inject(prefix + "health"); await fallback.close();
    process.env.MOBILE_DEPLOY_HUB_API_URL = "http://a.test/";
    const app = Fastify(); registerMobileDeployHubRoutes(app, { fetchImpl });
    process.env.MOBILE_DEPLOY_HUB_API_URL = "http://b.test";
    await app.inject(prefix + "health"); await app.close();
    assert.deepEqual(urls, ["http://127.0.0.1:8794/health", "http://a.test/health"]);
    assert.deepEqual(READ_TIMEOUT_MS, { read: 4000, history: 10000 });
  } finally { if (previous === undefined) delete process.env.MOBILE_DEPLOY_HUB_API_URL; else process.env.MOBILE_DEPLOY_HUB_API_URL = previous; }
});

test("stream forwards frames, translates keepalive and forwards resume id", async () => {
  let seen: any;
  const app = setup(fake(async (url, init) => { seen = { url, init }; return new Response("id: abc-1\nevent: status\ndata: {}\n\n: keepalive\n\n"); }));
  await app.listen({ host: "127.0.0.1", port: 0 });
  try {
    const port = (app.server.address() as AddressInfo).port;
    const body = await new Promise<string>((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path: prefix + "stream?after=query-2", headers: { "Last-Event-ID": "abc-1" } }, (res) => {
        let text = ""; res.setEncoding("utf8"); res.on("data", (chunk) => { text += chunk; }); res.on("end", () => resolve(text)); res.on("error", reject);
      }); req.on("error", reject); req.end();
    });
    assert.equal(body, "id: abc-1\nevent: status\ndata: {}\n\nevent: ping\ndata: {}\n\n");
    assert.equal(seen.url, "http://hub.test/stream"); assert.equal(seen.init.headers["last-event-id"], "abc-1");
  } finally { await app.close(); }
  const failed = setup(fake(async () => { throw new Error("connection refused"); }));
  try { const res = await failed.inject(prefix + "stream"); assert.equal(res.statusCode, 502); assert.equal(res.json().reason, "hub-down"); assert.match(res.json().detail, /connection refused/); } finally { await failed.close(); }
});
