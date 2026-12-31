import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import { fetch } from "undici";
import { registerMobileDeployHubRoutes, ownHoldersFor, DEFAULT_OWN_HOLDERS, windowRange, TIMEOUT_MS } from "./mobile-deploy-hub.js";

const prefix = "/api/modules/mobile-deploy-hub/";
type Fetch = typeof import("undici").fetch;
const fake = (fn: (url: string, init: any) => Promise<Response>): Fetch => fn as unknown as Fetch;
function setup(fetchImpl: Fetch, baseUrl = "http://hub.test/") {
  const app = Fastify({ forceCloseConnections: true });
  registerMobileDeployHubRoutes(app, { fetchImpl, baseUrl });
  return app;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

test("identity describes the signed-in holder and configured own holders without contacting the hub", async () => {
  let calls = 0;
  const fetchImpl = fake(async () => { calls++; throw new Error("unexpected hub call"); });
  const app = setup(fetchImpl);
  const injected = Fastify();
  registerMobileDeployHubRoutes(injected, { fetchImpl, baseUrl: "http://hub.test", ownHolders: { x: ["y"], a: ["a", "b", "b"], "user@example": ["other"] } });
  try {
    const check = async (instance: typeof app, user: string | undefined, holder: string | null, own: string[]) => {
      const res = await instance.inject({ url: prefix + "identity", headers: user === undefined ? {} : { "x-forwarded-user": user } });
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers["cache-control"], "no-store");
      assert.deepEqual(res.json(), { holder, own });
    };
    await check(app, "jaradd@gmail.com", "jaradd@gmail.com", ["jaradd@gmail.com", "delorenj@big-chungus", "delorenj@mommymac.local"]);
    await check(app, "ops@delo.sh", "ops@delo.sh", ["ops@delo.sh"]);
    await check(app, undefined, null, []);
    await check(app, "  ", null, []);
    await check(injected, "User@Example", "User@Example", ["User@Example"]);
    await check(injected, "constructor", "constructor", ["constructor"]);
    await check(injected, "__proto__", "__proto__", ["__proto__"]);
    await check(injected, "a", "a", ["a", "b"]);
    await check(injected, "x", "x", ["x", "y"]);
    await check(injected, "jaradd@gmail.com", "jaradd@gmail.com", ["jaradd@gmail.com"]);
    await check(injected, " x ", " x ", [" x "]);
    assert.deepEqual(ownHoldersFor(null, DEFAULT_OWN_HOLDERS), []);
    assert.deepEqual(ownHoldersFor(4, DEFAULT_OWN_HOLDERS), []);
    assert.equal(calls, 0);
  } finally { await app.close(); await injected.close(); }
});

test("identity verification is explicit, authenticated and forwards only the supported readback contract", async () => {
  const sent: unknown[] = [];
  const app = setup(fake(async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return json({ outcome: "verified", verified: true, checked_at: "2026-12-31T00:00:00Z", observed: { serial: "ABC123", model: "Pixel 9", manufacturer: "private" } });
  }));
  try {
    const request = { method: "POST" as const, url: prefix + "identity/verify", payload: { platform: "android", serial: "ABC123", model: "Pixel 9" } };
    assert.equal((await app.inject(request)).statusCode, 403);
    assert.equal((await app.inject({ ...request, headers: { "x-forwarded-user": "operator" }, payload: { ...request.payload, pairing_code: "123456" } })).statusCode, 400);
    assert.equal(sent.length, 0);
    const result = await app.inject({ ...request, headers: { "x-forwarded-user": "operator" } });
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.json(), { outcome: "verified", verified: true, checked_at: "2026-12-31T00:00:00Z", observed: { serial: "ABC123", model: "Pixel 9" } });
    assert.deepEqual(sent, [request.payload]);
  } finally { await app.close(); }
});

test("registration rejects malformed ownHolders", async () => {
  for (const ownHolders of [null, [], { a: "b" }, { a: [""] }, { a: [1] }, { a: new Array(1) }, new Date(), Object.create({ a: ["b"] })]) {
    const app = Fastify();
    try {
      assert.throws(() => registerMobileDeployHubRoutes(app, { ownHolders: ownHolders as any, baseUrl: "http://hub.test", fetchImpl: fake(async () => { throw new Error("unexpected hub call"); }) }), { name: "TypeError", message: /ownHolders/ });
    } finally { await app.close(); }
  }
  const app = Fastify();
  const ownHolders = Object.assign(Object.create(null), { a: ["b"] });
  Object.defineProperty(ownHolders, "u", { value: 4 });
  try {
    registerMobileDeployHubRoutes(app, { ownHolders, baseUrl: "http://hub.test", fetchImpl: fake(async () => { throw new Error("unexpected hub call"); }) });
    ownHolders.a.push("changed");
    ownHolders.a = ["replaced"];
    ownHolders.newUser = ["new holder"];
    const identity = async (user: string) => (await app.inject({ url: prefix + "identity", headers: { "x-forwarded-user": user } })).json();
    assert.deepEqual(await identity("u"), { holder: "u", own: ["u"] });
    assert.deepEqual(await identity("a"), { holder: "a", own: ["a", "b"] });
    assert.deepEqual(await identity("newUser"), { holder: "newUser", own: ["newUser"] });
  } finally { await app.close(); }
});

test("ownership config never changes write actors or authorizes releases", async () => {
  const sent: any[] = [];
  const app = Fastify();
  registerMobileDeployHubRoutes(app, { baseUrl: "http://hub.test", ownHolders: { "jaradd@gmail.com": ["delorenj@big-chungus"] }, fetchImpl: fake(async (_url, init) => {
    if (!init.method) return json({ contract: 1 });
    sent.push(JSON.parse(init.body)); return json({ ok: true });
  }) });
  try {
    const release = await app.inject({ method: "POST", url: prefix + "leases/l-1/release", headers: { "x-forwarded-user": "ops@delo.sh" }, payload: { resource: "s24" } });
    assert.equal(release.statusCode, 200);
    assert.deepEqual(sent[0], { resource: "s24", actor: { holder: "ops@delo.sh", via: "control-surface" } });
    const take = await app.inject({ method: "POST", url: prefix + "leases", headers: { "x-forwarded-user": "jaradd@gmail.com" }, payload: { id: "l-0123456789ab", resource: "s24", why: "test" } });
    assert.equal(take.statusCode, 200);
    assert.equal(sent[1].holder, "jaradd@gmail.com");
    assert.deepEqual(sent[1].actor, { holder: "jaradd@gmail.com", via: "control-surface" });
    const verbatim = await app.inject({ method: "POST", url: prefix + "leases/l-1/release", headers: { "x-forwarded-user": " User@Example " }, payload: { resource: "s24" } });
    assert.equal(verbatim.statusCode, 200);
    assert.equal(sent[2].actor.holder, " User@Example ");
  } finally { await app.close(); }
});

test("lease and status reads preserve holders without mapping", async () => {
  const holder = "delorenj@big-chungus";
  const status = { contract: 1, format: 1, checked_at: "now", hosts: { linux: { locks: [{ holder }] } }, registry: {} };
  const app = setup(fake(async (url) => json(new URL(url).pathname === "/status" ? status : { lease_id: "l-1", holder })));
  try {
    assert.deepEqual((await app.inject(prefix + "status")).json().status, status);
    assert.equal((await app.inject(prefix + "leases/l-1")).json().lease.holder, holder);
  } finally { await app.close(); }
});

test("write routes build only their allowlisted fields and use their timeout class", async () => {
  const seen: { url: string; init: any; body: any }[] = [];
  const routes: string[] = [];
  const app = Fastify();
  app.addHook("onRoute", (route) => { if (route.method === "POST") routes.push(route.url); });
  const { agents } = registerMobileDeployHubRoutes(app, { baseUrl: "http://hub.test", fetchImpl: fake(async (url, init) => {
    if (!init.method) { assert.equal(init.dispatcher, agents.read); assert.equal(init.signal, undefined); return json({ contract: 1 }); }
    seen.push({ url, init, body: JSON.parse(init.body) }); return json({ ok: true });
  }) });
  const actor = { holder: "User@Example", via: "control-surface" };
  const cases: [string, object, object][] = [
    ["leases", { id: "l-0123456789ab", resource: "s24", why: "qa", host: "mac", holder: "evil", wait_ms: 1, require_reachable: true, junk: 1 }, { id: "l-0123456789ab", resource: "s24", for_ms: 3600000, why: "qa", holder: actor.holder, claimant_kind: "person", actor }],
    ["leases/l-1/extend", { resource: "phone", for_ms: 1, override: { why: "", actor: "evil" } }, { resource: "phone", for_ms: 1, override: { why: "" }, actor }],
    ["leases/l-1/release", { resource: "phone", host: "mac" }, { resource: "phone", actor }],
    ["leases/l-1/force-release", { resource: "phone", why: "" }, { resource: "phone", why: "", actor }],
    ["leases/emulator-2/force-release", { resource: "bad", why: "" }, { why: "", actor }],
    ["reservations/owner--app--123/force-release", { name: "mac-ios", why: "", host: "mac" }, { name: "mac-ios", why: "", actor }],
    ["requests/l-1/cancel", { resource: "phone", pool: "phone", host: "mac" }, { resource: "phone", pool: "phone", actor }],
    ["registry/resources", { kind: "phone", name: "pixel", host: "linux", identity: { model: "P8" }, capabilities: { nfc: true }, if_rev: 3, rev: 9 }, { kind: "phone", name: "pixel", host: "linux", identity: { model: "P8" }, capabilities: { nfc: true }, if_rev: 3, actor }],
    ["registry/resources/res-pixel", { if_rev: 4, name: "p2", kind: "x", identity: { model: "P9" }, host: "mac", capabilities: { foo: null } }, { if_rev: 4, name: "p2", identity: { model: "P9" }, capabilities: { foo: null }, actor }],
    ["registry/resources/res-pixel/retire", { if_rev: 4, why: "", host: "mac" }, { if_rev: 4, why: "", actor }],
    ["leases", { id: "e-0123456789ab", resource: "emulator", why: "qa" }, { id: "e-0123456789ab", resource: "emulator", for_ms: 3600000, why: "qa", holder: actor.holder, claimant_kind: "person", actor }],
    ["leases", { id: "l-0123456789ab", match: "kind=phone", why: "qa", for_ms: 120000 }, { id: "l-0123456789ab", match: "kind=phone", for_ms: 120000, why: "qa", holder: actor.holder, claimant_kind: "person", actor }],
    ["leases", { id: "e-0123456789ab", match: "profile=playstore", why: "qa" }, { id: "e-0123456789ab", match: "profile=playstore", for_ms: 3600000, why: "qa", holder: actor.holder, claimant_kind: "person", actor }]
  ];
  try {
    assert.deepEqual(routes.sort(), ["identity/verify", "leases", "leases/:id/extend", "leases/:id/release", "leases/:id/force-release", "reservations/:runKey/force-release", "requests/:id/cancel", "registry/resources", "registry/resources/:id", "registry/resources/:id/retire"].map((p) => prefix + p).sort());
    for (const [path, payload, expected] of cases) {
      const res = await app.inject({ method: "POST", url: prefix + path, headers: { "x-forwarded-user": actor.holder }, payload });
      assert.equal(res.statusCode, 200, path); assert.equal(res.headers["cache-control"], "no-store"); assert.deepEqual(res.json(), { ok: true });
      const sent = seen.at(-1)!; assert.equal(sent.url, `http://hub.test/${path}`); assert.equal(sent.init.method, "POST"); assert.equal(sent.init.headers["content-type"], "application/json"); assert.equal(sent.init.signal, undefined); assert.equal(sent.init.redirect, "manual"); assert.deepEqual(sent.body, expected);
      const expectedClass = path === "leases/emulator-2/force-release" ? "slotForceRelease" : (payload as any).id?.startsWith("e-") ? "emulatorTake" : "write";
      assert.equal(sent.init.dispatcher, agents[expectedClass]);
    }
    assert.equal((await app.inject({ method: "POST", url: prefix + "agent/push", payload: {} })).statusCode, 404);
  } finally { mock.restoreAll(); await app.close(); }
});

test("an empty why is forwarded and the hub's own refusal reaches the caller unchanged", async () => {
  const sent: any[] = [];
  const refusals: Record<string, object> = {
    "leases/l-1/force-release": { code: "HUB_USAGE", reason: "bad-why", exit: 2, detail: "why must be a non-empty string" },
    "reservations/owner--app--123/force-release": { code: "HUB_USAGE", reason: "bad-why", exit: 2, detail: "why must be a non-empty string" },
    "leases/l-1/extend": { code: "HUB_USAGE", reason: "bad-override", exit: 2, detail: "an override needs a why" }
  };
  const app = setup(fake(async (url, init) => {
    if (!init.method) return json({ contract: 1 });
    sent.push(JSON.parse(init.body));
    return json(refusals[new URL(url).pathname.slice(1)], 400);
  }));
  try {
    for (const [path, payload] of [["leases/l-1/force-release", { resource: "s24", why: "" }], ["reservations/owner--app--123/force-release", { name: "adb", why: "" }], ["leases/l-1/extend", { resource: "s24", for_ms: 60000, override: { why: "" } }]] as const) {
      const res = await app.inject({ method: "POST", url: prefix + path, headers: { "x-forwarded-user": "a" }, payload });
      assert.equal(res.statusCode, 400, path);
      assert.match(String(res.headers["content-type"]), /^application\/problem\+json/);
      assert.deepEqual(res.json(), refusals[path]);
      const body = sent.at(-1);
      assert.equal(path.endsWith("extend") ? body.override.why : body.why, "");
    }
  } finally { await app.close(); }
});

test("write identity and validation refuse before the gate", async () => {
  let calls = 0;
  const app = setup(fake(async () => { calls++; return json({ contract: 1 }); }));
  try {
    for (const identity of [undefined, "   "]) {
      const res = await app.inject({ method: "POST", url: prefix + "leases", headers: identity === undefined ? {} : { "x-forwarded-user": identity }, payload: {} });
      assert.equal(res.statusCode, 403); assert.equal(res.json().code, "MDH_NO_IDENTITY");
    }
    const cases: [string, object, string][] = [
      ["leases", [], "bad-body"], ["leases", { resource: "x", why: "x" }, "bad-id"],
      ["leases", { id: "L-1", resource: "x", why: "x" }, "bad-id"], ...["l-ABC", "x-0123456789ab", "l-0123456789abc"].map((id): [string, object, string] => ["leases", { id, resource: "x", why: "x" }, "bad-id"]), ["leases", { id: "l-0123456789ab", resource: "emulator", why: "x" }, "bad-id"], ["leases", { id: "l-0123456789ab", match: "profile=playstore", why: "x" }, "bad-id"], ["leases", { id: "l-0123456789ab", match: "kind=emulator-pool", why: "x" }, "bad-id"],
      ["leases", { id: "l-0123456789ab", resource: "x", match: "x", why: "x" }, "bad-target"],
      ["leases/bad%20id/release", { resource: "x" }, "bad-id"], ["reservations/a%20b/force-release", { name: "x", why: "x" }, "bad-id"],
      ["leases/l-1/extend", { resource: "x", for_ms: 0 }, "bad-for-ms"], ["leases/l-1/extend", { resource: "x", for_ms: 1, override: { why: 3 } }, "bad-override"],
      ["registry/resources", { kind: "phone", name: "x", host: "linux", capabilities: { x: {} } }, "bad-capabilities"],
      ["registry/resources", { kind: "phone", name: "x", host: "linux", identity: { x: 1 } }, "bad-identity"],
      ["registry/resources/x/retire", {}, "bad-if-rev"]
    ];
    for (const [path, payload, reason] of cases) {
      const res = await app.inject({ method: "POST", url: prefix + path, headers: { "x-forwarded-user": "a" }, payload });
      assert.equal(res.statusCode, 400, path); assert.equal(res.json().reason, reason, path);
    }
    const malformed = { method: "POST" as const, url: prefix + "leases", headers: { "content-type": "application/json" }, payload: "{" };
    let invalid = await app.inject(malformed);
    assert.equal(invalid.statusCode, 403); assert.equal(invalid.json().code, "MDH_NO_IDENTITY");
    invalid = await app.inject({ ...malformed, headers: { ...malformed.headers, "x-forwarded-user": "a" } });
    assert.equal(invalid.statusCode, 400); assert.equal(invalid.json().reason, "bad-body");
    assert.equal(calls, 0);
  } finally { await app.close(); }
});

test("writes gate first and preserve hub answers and ambiguous failures", async () => {
  let mode = "contract"; let writes = 0;
  const app = setup(fake(async (_url, init) => {
    if (!init.method) { if (mode === "gate-down") throw new Error("down"); return json({ contract: mode === "contract" ? 2 : 1 }); }
    writes++;
    if (mode === "down") throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    if (mode === "connect-timeout") throw Object.assign(new Error("fetch failed"), { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } });
    if (mode === "headers-timeout" || mode === "body-timeout") throw Object.assign(new Error("fetch failed"), { cause: { code: mode === "headers-timeout" ? "UND_ERR_HEADERS_TIMEOUT" : "UND_ERR_BODY_TIMEOUT" } });
    if (mode === "reset") throw Object.assign(new Error("reset"), { cause: { code: "ECONNRESET" } });
    if (mode === "timeout") throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
    if (mode === "bad-json") return new Response("oops");
    if (mode === "array") return json([]);
    return json(mode === "job" ? { code: "HUB_FORCE_RELEASE_JOB", repo: "r", run: "1", job: "j" } : { code: "HUB_REGISTRY_CONFLICT", rev: 7 }, 409);
  }));
  try {
    const post = () => app.inject({ method: "POST", url: prefix + "registry/resources/x", headers: { "x-forwarded-user": "a" }, payload: { if_rev: 4 } });
    assert.equal((await post()).json().code, "MDH_CONTRACT"); mode = "gate-down"; assert.equal((await post()).json().code, "MDH_HUB_DOWN"); assert.equal(writes, 0);
    mode = "conflict"; let res = await post(); assert.equal(res.statusCode, 409); assert.match(String(res.headers["content-type"]), /^application\/problem\+json/); assert.deepEqual(res.json(), { code: "HUB_REGISTRY_CONFLICT", rev: 7 });
    mode = "job"; res = await post(); assert.deepEqual(res.json(), { code: "HUB_FORCE_RELEASE_JOB", repo: "r", run: "1", job: "j" });
    mode = "down"; assert.equal((await post()).json().code, "MDH_HUB_DOWN");
    mode = "connect-timeout"; assert.equal((await post()).json().code, "MDH_HUB_DOWN");
    for (mode of ["headers-timeout", "body-timeout"]) { res = await post(); assert.equal(res.statusCode, 504); assert.equal(res.json().detail, "the write may have applied; timed out after 25000ms"); }
    for (mode of ["reset", "timeout", "bad-json", "array"]) { res = await post(); assert.equal(res.statusCode, 504); assert.equal(res.json().code, "MDH_UNKNOWN"); assert.match(res.json().detail, /^the write may have applied;/); }
    assert.equal(writes, 10);
  } finally { await app.close(); }
});

test("route set and all mirrored bodies", async () => {
  const seen: string[] = [];
  const routes: string[] = [];
  const app = Fastify();
  app.addHook("onRoute", (route) => { if (route.method === "GET") routes.push(route.url); });
  registerMobileDeployHubRoutes(app, { baseUrl: "http://hub.test/", fetchImpl: fake(async (url) => {
    seen.push(url);
    const key = new URL(url).pathname.split("/")[1];
    const bodies: Record<string, unknown> = { health: { contract: 1 }, status: { contract: 1, format: 1, checked_at: "now", hosts: {}, registry: {}, extra: 7 }, discovery: { devices: [] }, resources: { resources: [] }, pools: { pools: [] }, capacity: { targets: [] }, utilisation: { resources: [] }, history: { events: [] }, leases: { lease_id: "l-0123456789ab" } };
    return json({ ...(bodies[key] as object), extra: 7 });
  }) });
  try {
    assert.deepEqual(routes.sort(), ["identity", "health", "status", "stream", "discovery", "resources", "pools", "capacity", "utilisation", "history", "leases/:id"].map((s) => prefix + s).sort());
    for (const [route, key] of [["health", "health"], ["status", "status"], ["discovery", "discovery"], ["resources", "resources"], ["pools", "pools"], ["capacity?window=7", "capacity"], ["utilisation?window=1", "utilisation"], ["history", "history"], ["leases/l-0123456789ab", "lease"]]) {
      const res = await app.inject(prefix + route);
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers["cache-control"], "no-store");
      assert.deepEqual(res.json().source, { name: `mobile-deploy-hub/${key}`, value: "live", ageSeconds: 0, maxSeconds: 60, down: false });
      assert.equal(res.json()[key].extra, key === "status" ? 7 : undefined);
      if (key !== "status") assert.deepEqual(res.json().predates, []);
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

// This test deliberately exercises URL resolution; its recording fetch never uses the network.
test("registration resolves environment once and defaults without network", async () => {
  const previous = process.env.MOBILE_DEPLOY_HUB_API_URL;
  const urls: string[] = [];
  const fetchImpl = fake(async (url, init) => { urls.push(url); assert.equal(init.signal, undefined); assert.ok(init.dispatcher); return json({}); });
  try {
    delete process.env.MOBILE_DEPLOY_HUB_API_URL;
    const fallback = Fastify(); registerMobileDeployHubRoutes(fallback, { fetchImpl });
    await fallback.inject(prefix + "health"); await fallback.close();
    process.env.MOBILE_DEPLOY_HUB_API_URL = "http://a.test/";
    const app = Fastify(); registerMobileDeployHubRoutes(app, { fetchImpl });
    process.env.MOBILE_DEPLOY_HUB_API_URL = "http://b.test";
    await app.inject(prefix + "health"); await app.close();
    assert.deepEqual(urls, ["http://127.0.0.1:8794/health", "http://a.test/health"]);
    assert.deepEqual(TIMEOUT_MS, { read: 4000, history: 10000, write: 25000, slotForceRelease: 210000, emulatorTake: 900000, streamConnect: 10000, streamBody: 45000 });
  } finally { if (previous === undefined) delete process.env.MOBILE_DEPLOY_HUB_API_URL; else process.env.MOBILE_DEPLOY_HUB_API_URL = previous; }
});

test("projection, required rows and optional reachability", async () => {
  const docs: Record<string, unknown> = {
    health: { contract: 1, ok: true, ports: { hub_api: 8794, other: 1 }, extra: 1 },
    discovery: { devices: [{ id: "d", serial: "serial", state: "device", model: 5, extra: 1 }, { state: "device" }] },
    resources: { resources: [{ id: "r", junk: 1, identity: { serial: "x", nested: {}, count: 3 }, capabilities: { ok: true, nested: [] }, reachability: { state: "unknown", checked_at: null } }, { id: "s", reachability: { since: null } }, {}] },
    pools: { pools: [{ name: "p", members: ["r", 4], extra: 1 }, {}] },
    capacity: { targets: [{ target: { kind: "pool", id: "p", extra: 1 }, low_data: true, pinned_share: 0.35, measured: { wait_mean_ms: "bad", extra: 1 }, replay: { c: { wait_mean_ms: { lo: 1, hi: 2, extra: 1 }, extra: 1 }, extra: 1 }, savings_hours_per_week: { lo: 3, hi: 4, extra: 1 }, model: { name: "erlang", stable: true, extra: 1 }, series: [{ start: "2026-12-01T00:00:00Z", arrivals: 2, extra: 1 }], starved: [{ host: "linux", claimant: { kind: "person", extra: 1 }, extra: 1 }], pending: [{ lock: "adb", holds: [{ role: "holder", holder: "a", extra: 1 }], extra: 1 }], extra: 1 }, { target: { id: "missing" } }] },
    utilisation: { resources: [{ id: "r", ms: { held: 4, other: 8 } }, {}], slots: [{ slot: "s", extra: 1 }, {}] },
    history: { events: [{ id: "e", event: { type: "timeout", unknown: { nested: 1 } }, extra: 1 }, {}] },
    leases: { lease_id: "l-1", env: { A: "x", B: null, C: {} }, emulator: null, extra: 1 }
  };
  const app = setup(fake(async (url) => json(docs[new URL(url).pathname.split("/")[1]])));
  try {
    const get = async (path: string) => (await app.inject(prefix + path)).json();
    assert.deepEqual((await get("health")).health, { contract: 1, ok: true, ports: { hub_api: 8794 } });
    assert.deepEqual((await get("discovery")).discovery.devices, [{ id: "d", serial: "serial", model: null, state: "device" }]);
    const resources = await get("resources");
    assert.deepEqual(resources.predates, ["reachability.since"]);
    assert.deepEqual(resources.resources.resources, [{ id: "r", identity: { serial: "x", count: 3 }, capabilities: { ok: true }, reachability: { state: "unknown", checked_at: null } }, { id: "s", reachability: { since: null } }]);
    assert.deepEqual((await get("pools")).pools.pools, [{ name: "p", members: ["r"] }]);
    assert.deepEqual((await get("capacity?window=7")).capacity.targets, [{ target: { kind: "pool", id: "p" }, low_data: true, pinned_share: 0.35, measured: { wait_mean_ms: null }, replay: { c: { wait_mean_ms: { lo: 1, hi: 2 } } }, savings_hours_per_week: { lo: 3, hi: 4 }, model: { name: "erlang", stable: true }, series: [{ start: "2026-12-01T00:00:00Z", arrivals: 2 }], starved: [{ host: "linux", claimant: { kind: "person" } }], pending: [{ lock: "adb", holds: [{ role: "holder", holder: "a" }] }] }]);
    assert.deepEqual((await get("utilisation?window=1")).utilisation, { resources: [{ id: "r", ms: { held: 4 } }], slots: [{ slot: "s" }] });
    assert.deepEqual((await get("history")).history.events, [{ id: "e", event: { type: "timeout", unknown: { nested: 1 } } }]);
    assert.deepEqual((await get("leases/l-1")).lease, { lease_id: "l-1", env: { A: "x", B: null }, emulator: null });
  } finally { await app.close(); }
});

test("last good ages, isolates inputs, and handles hub failures", async () => {
  mock.timers.enable({ apis: ["Date"], now: 0 });
  let mode = "ok";
  const app = setup(fake(async (url) => {
    const path = new URL(url).pathname;
    if (mode === "down") throw new Error("connection refused");
    if (mode === "bad") return json({ targets: 3 });
    if (mode === "server") return json({ code: "HUB_API_RESTARTING", status: 503 }, 503);
    if (mode === "missing") return json({ code: "HUB_LEASE_NOT_FOUND", status: 404 }, 404);
    if (mode === "no-route") return json({ code: "HUB_NO_ROUTE", reason: "no-route" }, 404);
    return json(path === "/capacity" ? { targets: [] } : path === "/history" ? { events: [] } : path === "/resources" ? { resources: [{ id: "r", reachability: { state: "unknown" }, extra: true }] } : path === "/utilisation" ? { resources: [] } : path === "/leases/l-1" ? { lease_id: "l-1" } : path === "/status" ? { contract: 1, format: 1, checked_at: "2026-12-09T00:00:00Z", hosts: {}, registry: {}, stale: { mac: null } } : { contract: 1 });
  }));
  try {
    await app.inject(prefix + "health");
    await app.inject(prefix + "capacity?window=7");
    await app.inject(prefix + "capacity?window=7&pool=a");
    await app.inject(prefix + "history?resource=a");
    await app.inject(prefix + "utilisation?window=7&pool=a");
    const goodResources = (await app.inject(prefix + "resources")).json();
    assert.deepEqual(goodResources.predates, ["reachability.since"]);
    await app.inject(prefix + "leases/l-1");
    const goodStatus = (await app.inject(prefix + "status")).json();
    assert.equal(goodStatus.source.value, "live");
    mock.timers.tick(30_000);
    mode = "down";
    const health = (await app.inject(prefix + "health")).json();
    assert.equal(health.source.value, "stale"); assert.equal(health.source.ageSeconds, 30); assert.equal(health.source.down, true);
    assert.equal((await app.inject(prefix + "capacity?window=7")).json().source.value, "stale");
    assert.equal((await app.inject(prefix + "capacity?window=14")).statusCode, 502);
    const staleResources = (await app.inject(prefix + "resources")).json();
    assert.equal(staleResources.source.value, "stale");
    assert.deepEqual(staleResources.resources, goodResources.resources);
    assert.deepEqual(staleResources.predates, ["reachability.since"]);
    assert.equal((await app.inject(prefix + "capacity?window=7&pool=a")).json().source.value, "stale");
    assert.equal((await app.inject(prefix + "capacity?window=7&pool=b")).statusCode, 502);
    assert.equal((await app.inject(prefix + "history?resource=a")).json().source.value, "stale");
    assert.equal((await app.inject(prefix + "history?resource=b")).statusCode, 502);
    assert.equal((await app.inject(prefix + "utilisation?window=7&resource=b")).json().source.value, "stale");
    mode = "no-route";
    assert.deepEqual((await app.inject(prefix + "capacity?window=7&pool=a")).json().predates, ["route"]);
    mode = "down";
    assert.equal((await app.inject(prefix + "capacity?window=7&pool=a")).statusCode, 502);
    mode = "bad"; assert.equal((await app.inject(prefix + "capacity?window=7")).json().source.value, "stale");
    mode = "server"; assert.match((await app.inject(prefix + "health")).json().source.detail, /HUB_API_RESTARTING/);
    const staleStatus = (await app.inject(prefix + "status")).json();
    assert.deepEqual([staleStatus.source.value, staleStatus.source.down, staleStatus.status], ["stale", true, goodStatus.status]);
    assert.match(staleStatus.source.detail, /503 HUB_API_RESTARTING/);
    mode = "missing"; assert.equal((await app.inject(prefix + "leases/l-1")).statusCode, 404);
    mode = "down"; assert.equal((await app.inject(prefix + "leases/l-1")).statusCode, 502);
  } finally { await app.close(); mock.timers.reset(); }
});

test("last-good cache evicts the oldest of 100 keys", async () => {
  let unavailable = false;
  const app = setup(fake(async (url) => {
    if (unavailable) throw new Error("down");
    return json({ lease_id: new URL(url).pathname.split("/").pop() });
  }));
  try {
    for (let i = 0; i < 101; i++) assert.equal((await app.inject(prefix + `leases/l-${i}`)).statusCode, 200);
    unavailable = true;
    assert.equal((await app.inject(prefix + "leases/l-0")).statusCode, 502);
    assert.equal((await app.inject(prefix + "leases/l-1")).json().source.value, "stale");
  } finally { await app.close(); }
});

test("contract, absent routes, write gate, and Mac status", async () => {
  let body: unknown = { contract: 1 };
  let status = 200;
  let calls = 0;
  const app = Fastify();
  const { writeGate } = registerMobileDeployHubRoutes(app, { baseUrl: "http://hub.test", fetchImpl: fake(async () => { calls++; if (status === 0) throw new Error("down"); return json(body, status); }) });
  try {
    assert.equal(await writeGate(), undefined); assert.equal(calls, 1);
    await app.inject(prefix + "health");
    body = { contract: 2 }; const invalid = await app.inject(prefix + "health");
    assert.equal(invalid.statusCode, 502); assert.equal(invalid.json().detail, "hub serves contract 2; this module reads contract 1");
    assert.equal((await writeGate())?.reason, "unsupported-contract");
    body = {}; assert.equal((await writeGate())?.reason, "bad-document");
    status = 0; assert.equal((await writeGate())?.code, "MDH_HUB_DOWN");
    assert.equal((await app.inject(prefix + "health")).statusCode, 502);
    status = 404; body = { code: "HUB_NO_ROUTE", reason: "no-route" };
    const absent = (await app.inject(prefix + "capacity?window=7")).json();
    assert.deepEqual(absent.predates, ["route"]); assert.equal(absent.capacity, null); assert.equal(absent.source.detail, "hub predates /capacity");
    status = 405; body = { code: "HUB_NO_ROUTE", reason: "method" };
    const method = await app.inject(prefix + "capacity?window=7");
    assert.equal(method.statusCode, 405); assert.deepEqual(method.json(), body);
    status = 404; body = { code: "HUB_NO_ROUTE", reason: "other" };
    const other = await app.inject(prefix + "capacity?window=7");
    assert.equal(other.statusCode, 404); assert.deepEqual(other.json(), body);
    status = 200; body = { contract: 1, format: 1, checked_at: "now", hosts: {}, registry: {}, stale: { mac: { since: "old", unreachable: { reason: "timeout" } } } };
    const mac = (await app.inject(prefix + "status")).json();
    assert.deepEqual(mac.status, body); assert.equal(mac.source.down, false); assert.equal(mac.source.value, "live");
  } finally { await app.close(); }
});

test("first-read failures answer the hub's problem or the module's, and writeGate never uses the cache", async () => {
  let reply: () => Promise<Response> = async () => json({ resources: [{ id: "r", reachability: { state: "reachable", since: null } }] });
  let calls = 0;
  const app = Fastify();
  const { writeGate } = registerMobileDeployHubRoutes(app, { baseUrl: "http://hub.test", fetchImpl: fake(async () => { calls++; return reply(); }) });
  try {
    const since = (await app.inject(prefix + "resources")).json();
    assert.deepEqual(since.predates, []); assert.equal(since.resources.resources[0].reachability.since, null);
    reply = async () => json({ code: "HUB_API_RESTARTING", reason: "stopping", retry: "requeue" }, 503);
    const restarting = await app.inject(prefix + "pools");
    assert.equal(restarting.statusCode, 503); assert.deepEqual(restarting.json(), { code: "HUB_API_RESTARTING", reason: "stopping", retry: "requeue" });
    reply = async () => json({ devices: 3 });
    const bad = await app.inject(prefix + "discovery");
    assert.equal(bad.statusCode, 502); assert.equal(bad.json().code, "MDH_CONTRACT"); assert.equal(bad.json().reason, "bad-document");
    reply = async () => json({ contract: 1 });
    await app.inject(prefix + "health");
    reply = async () => { throw new Error("connection refused"); };
    assert.equal((await app.inject(prefix + "health")).json().source.down, true);
    const before = calls;
    assert.equal((await writeGate())?.code, "MDH_HUB_DOWN"); assert.equal(calls, before + 1);
  } finally { await app.close(); }
});

test("dispatchers follow every read class", async () => {
  const calls: any[] = [];
  const app = Fastify();
  const { agents, writeGate } = registerMobileDeployHubRoutes(app, { baseUrl: "http://hub.test", fetchImpl: fake(async (_url, init) => { calls.push(init); return json({ contract: 1, resources: [], targets: [], events: [] }); }) });
  try {
    for (const [route, cls] of [["resources", "read"], ["capacity?window=1", "history"], ["utilisation?window=1", "history"], ["history", "history"]] as const) {
      await app.inject(prefix + route);
      assert.equal(calls.at(-1).dispatcher, agents[cls]);
      assert.equal(calls.at(-1).signal, undefined);
    }
    await writeGate();
    assert.equal(calls.at(-1).dispatcher, agents.read);
    assert.equal(calls.at(-1).signal, undefined);
  } finally { await app.close(); }
});

test("real transport enforces class bounds and survives browser disconnect", async () => {
  let finished!: () => void;
  const upstreamFinished = new Promise<void>((resolve) => { finished = resolve; });
  let aborted = false;
  const hub = createServer((req, res) => {
    if (req.url === "/health") { res.end(JSON.stringify({ contract: 1 })); return; }
    if (req.url === "/resources") return;
    req.resume();
    req.on("end", () => {
      if (req.url === "/leases/l-0123456789ab/release") return;
      req.on("aborted", () => { aborted = true; });
      res.on("close", () => { if (!res.writableFinished) aborted = true; });
      if (req.url === "/leases/emulator-3/force-release") res.on("finish", finished);
      setTimeout(() => res.end(JSON.stringify({ ok: true })), req.url === "/leases" ? 900 : 300);
    });
  });
  await new Promise<void>((resolve) => hub.listen(0, "127.0.0.1", resolve));
  const app = Fastify({ forceCloseConnections: true });
  registerMobileDeployHubRoutes(app, { fetchImpl: fetch, baseUrl: `http://127.0.0.1:${(hub.address() as AddressInfo).port}`, timeoutMs: { read: 150, write: 150, emulatorTake: 3000, slotForceRelease: 3000 } });
  try {
    const start = Date.now();
    const read = await app.inject(prefix + "resources");
    assert.equal(read.statusCode, 502); assert.equal(read.json().detail, "timed out after 150ms"); assert.ok(Date.now() - start < 2500);
    const post = (path: string, payload: object) => app.inject({ method: "POST", url: prefix + path, headers: { "x-forwarded-user": "test" }, payload });
    const take = await post("leases", { id: "e-0123456789ab", resource: "emulator", why: "test" });
    assert.equal(take.statusCode, 200); assert.deepEqual(take.json(), { ok: true });
    const cut = await post("leases/l-0123456789ab/release", { resource: "s24" });
    assert.equal(cut.statusCode, 504); assert.equal(cut.json().code, "MDH_UNKNOWN"); assert.match(cut.json().detail, /^the write may have applied; timed out after 150ms/);
    await app.listen({ host: "127.0.0.1", port: 0 });
    let bodyReceived!: () => void;
    const received = new Promise<void>((resolve) => { bodyReceived = resolve; });
    hub.on("request", (req) => { if (req.url === "/leases/emulator-3/force-release") req.on("end", bodyReceived); });
    const req = httpRequest({ host: "127.0.0.1", port: (app.server.address() as AddressInfo).port, path: prefix + "leases/emulator-3/force-release", method: "POST", headers: { "x-forwarded-user": "test", "content-type": "application/json" } });
    req.on("error", () => {}); req.end(JSON.stringify({ why: "test" }));
    await received; req.destroy();
    await upstreamFinished;
    assert.equal(aborted, false);
  } finally { await app.close(); hub.closeAllConnections(); await new Promise<void>((resolve) => hub.close(() => resolve())); }
});

test("long write classes time out against a silent upstream", async () => {
  const hub = createServer((req, res) => {
    if (req.url === "/health") { res.end(JSON.stringify({ contract: 1 })); return; }
    req.resume();
    const watchdog = setTimeout(() => res.destroy(), 8000);
    res.on("close", () => clearTimeout(watchdog));
  });
  await new Promise<void>((resolve) => hub.listen(0, "127.0.0.1", resolve));
  const app = Fastify({ forceCloseConnections: true });
  registerMobileDeployHubRoutes(app, { fetchImpl: fetch, baseUrl: `http://127.0.0.1:${(hub.address() as AddressInfo).port}`, timeoutMs: { emulatorTake: 400, slotForceRelease: 400 } });
  try {
    for (const [path, payload] of [["leases", { id: "e-0123456789ab", resource: "emulator", why: "test" }], ["leases/emulator-3/force-release", { why: "test" }]] as const) {
      const res = await app.inject({ method: "POST", url: prefix + path, headers: { "x-forwarded-user": "test" }, payload });
      assert.equal(res.statusCode, 504);
      assert.equal(res.json().code, "MDH_UNKNOWN");
      assert.match(res.json().detail, /^the write may have applied; timed out after 400ms/);
    }
  } finally { await app.close(); hub.closeAllConnections(); await new Promise<void>((resolve) => hub.close(() => resolve())); }
});

// DW-36 (MOBI-78): undici's default dispatcher cuts a call whose headers or body take longer than its own 300 s, so a call class
// longer than that (the 900 s emulator take) is only as long as its own Agent. Every class answers through its own Agent, never the
// process-wide default: with a global dispatcher far shorter than every class, each class still waits for a slow upstream.
test("a write class's own bound also cuts an upstream that goes silent after its headers", async () => {
  // bodyTimeout is the half of a class bound that a hub answering headers first and then stalling meets; an agent without it falls back
  // to undici's 300 s default, so the hub's watchdog (8 s) would close the socket first and the error would not name the class bound.
  const hub = createServer((req, res) => {
    if (req.url === "/health") { res.end(JSON.stringify({ contract: 1 })); return; }
    req.resume();
    req.on("end", () => { res.writeHead(200, { "content-type": "application/json" }); res.flushHeaders(); res.write("{"); });
    const watchdog = setTimeout(() => res.destroy(), 8000);
    res.on("close", () => clearTimeout(watchdog));
  });
  const app = Fastify({ forceCloseConnections: true });
  try {
    await new Promise<void>((resolve) => hub.listen(0, "127.0.0.1", resolve));
    registerMobileDeployHubRoutes(app, { fetchImpl: fetch, baseUrl: `http://127.0.0.1:${(hub.address() as AddressInfo).port}`, timeoutMs: { emulatorTake: 400, slotForceRelease: 400, write: 400 } });
    for (const [path, payload] of [["leases", { id: "e-0123456789ab", resource: "emulator", why: "test" }], ["leases/emulator-3/force-release", { why: "test" }], ["leases/l-0123456789ab/release", { resource: "s24" }]] as const) {
      const start = Date.now();
      const res = await app.inject({ method: "POST", url: prefix + path, headers: { "x-forwarded-user": "test" }, payload });
      assert.equal(res.statusCode, 504, path);
      assert.equal(res.json().code, "MDH_UNKNOWN");
      assert.match(res.json().detail, /^the write may have applied; timed out after 400ms/, path);
      assert.ok(Date.now() - start < 5000, `${path} waited for the hub's watchdog, not its own bound`);
    }
  } finally { await app.close(); hub.closeAllConnections(); await new Promise<void>((resolve) => hub.close(() => resolve())); }
});

test("every call class is bounded by its own agent, never undici's default dispatcher", async () => {
  const { Agent, getGlobalDispatcher, setGlobalDispatcher } = await import("undici");
  // undici's fast timers fire a sub-second timeout at about one second, so the upstream stays silent well past that: first before its
  // headers (headersTimeout), then again between its headers and its body (bodyTimeout).
  const silence = 1800;
  const hub = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const body = JSON.stringify({ contract: 1, ok: true, resources: [], targets: [], events: [] });
      if (req.url === "/health") { res.end(body); return; }
      setTimeout(() => { res.writeHead(200, { "content-type": "application/json" }); res.flushHeaders(); setTimeout(() => res.end(body), silence); }, silence);
    });
  });
  const previous = getGlobalDispatcher();
  const tight = new Agent({ headersTimeout: 100, bodyTimeout: 100 });
  const app = Fastify({ forceCloseConnections: true });
  try {
    await new Promise<void>((resolve) => hub.listen(0, "127.0.0.1", resolve));
    setGlobalDispatcher(tight);
    const used = new Map<string, unknown>();
    const recording: Fetch = ((url: string, init: any) => { used.set(new URL(url).pathname, init?.dispatcher); return fetch(url, init); }) as unknown as Fetch;
    // Distinct bounds, each far past the silences, so a call that borrowed another class's agent is caught by identity below.
    const { agents } = registerMobileDeployHubRoutes(app, { fetchImpl: recording, baseUrl: `http://127.0.0.1:${(hub.address() as AddressInfo).port}`,
      timeoutMs: { read: 9001, history: 9002, write: 9003, slotForceRelease: 9004, emulatorTake: 9005 } });
    const post = (path: string, payload: object) => app.inject({ method: "POST", url: prefix + path, headers: { "x-forwarded-user": "test" }, payload });
    const calls = [
      ["read", "/resources", app.inject(prefix + "resources")],
      ["history", "/history", app.inject(prefix + "history")],
      ["emulatorTake", "/leases", post("leases", { id: "e-0123456789ab", resource: "emulator", why: "test" })],
      ["slotForceRelease", "/leases/emulator-3/force-release", post("leases/emulator-3/force-release", { why: "test" })],
      ["write", "/leases/l-0123456789ab/release", post("leases/l-0123456789ab/release", { resource: "s24" })]
    ] as const;
    for (const [cls, path, pending] of calls) {
      const res = await pending;
      assert.equal(res.statusCode, 200, `${cls} class was cut by the default dispatcher: ${res.body}`);
      assert.equal(used.get(path), agents[cls], `${cls} class did not use its own agent`);
    }
  } finally {
    setGlobalDispatcher(previous);
    await app.close(); await tight.close(); hub.closeAllConnections(); await new Promise<void>((resolve) => hub.close(() => resolve()));
  }
});

test("closed loopback port is hub down", async () => {
  const hub = createServer();
  await new Promise<void>((resolve) => hub.listen(0, "127.0.0.1", resolve));
  const port = (hub.address() as AddressInfo).port;
  await new Promise<void>((resolve) => hub.close(() => resolve()));
  const app = Fastify(); registerMobileDeployHubRoutes(app, { fetchImpl: fetch, baseUrl: `http://127.0.0.1:${port}` });
  try {
    const res = await app.inject({ method: "POST", url: prefix + "leases/l-0123456789ab/release", headers: { "x-forwarded-user": "test" }, payload: { resource: "s24" } });
    assert.equal(res.statusCode, 502); assert.equal(res.json().code, "MDH_HUB_DOWN");
  } finally { await app.close(); }
});

test("stream forwards frames, translates keepalive and forwards resume id", async () => {
  let seen: any;
  const app = Fastify();
  const { agents } = registerMobileDeployHubRoutes(app, { baseUrl: "http://hub.test", fetchImpl: fake(async (url, init) => { seen = { url, init }; return new Response("id: abc-1\nevent: status\ndata: {}\n\n: keepalive\n\n"); }) });
  await app.listen({ host: "127.0.0.1", port: 0 });
  try {
    const port = (app.server.address() as AddressInfo).port;
    const body = await new Promise<string>((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path: prefix + "stream?after=query-2", headers: { "Last-Event-ID": "abc-1" } }, (res) => {
        let text = ""; res.setEncoding("utf8"); res.on("data", (chunk) => { text += chunk; }); res.on("end", () => resolve(text)); res.on("error", reject);
      }); req.on("error", reject); req.end();
    });
    assert.equal(body, "id: abc-1\nevent: status\ndata: {}\n\nevent: ping\ndata: {}\n\n");
    assert.equal(seen.url, "http://hub.test/stream"); assert.equal(seen.init.headers["last-event-id"], "abc-1"); assert.equal(seen.init.dispatcher, agents.stream);
  } finally { await app.close(); }
  const failed = setup(fake(async () => { throw new Error("connection refused"); }));
  try { const res = await failed.inject(prefix + "stream"); assert.equal(res.statusCode, 502); assert.equal(res.json().reason, "hub-down"); assert.match(res.json().detail, /connection refused/); } finally { await failed.close(); }
});
