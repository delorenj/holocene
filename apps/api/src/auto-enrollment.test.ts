import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import Fastify from "fastify";
import { registerHttpPolicy } from "./http-policy.js";
import { enrollmentTranscript } from "./auto-enrollment-proof.js";
import { EnrollmentStore } from "./auto-enrollment-store.js";
import { registerAutoEnrollmentRoutes } from "./auto-enrollment-routes.js";
import { googleOperator } from "./auto-enrollment-auth.js";
import { pythonRegistry } from "./auto-enrollment-adapters.js";

const base = "/api/auto-enrollment/";
const origin = "https://holocene.example";
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...rsa.publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256", use: "sig" };
function token(claims: Record<string, unknown> = {}) {
  const encode = (x: unknown) => Buffer.from(JSON.stringify(x)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const data = `${encode({ alg: "RS256", kid: "fixture" })}.${encode({ iss: "https://accounts.google.com", aud: "test-client", email: "operator@example.test", email_verified: true, iat: now, exp: now + 600, ...claims })}`;
  return data + "." + sign("RSA-SHA256", Buffer.from(data), rsa.privateKey).toString("base64url");
}
test("Google JWT validation rejects wrong issuer, audience, identity, expiry and unavailable keys", async () => {
  const config = { audience: "test-client", operators: ["operator@example.test"], keys: async () => ({ keys: [jwk] }) };
  assert.equal(await googleOperator(token(), config), true);
  for (const claims of [{ aud: "other" }, { iss: "attacker" }, { email: "stranger@example.test" }, { exp: 1 }, { email_verified: false }])
    assert.equal(await googleOperator(token(claims), config), false);
  assert.equal(await googleOperator(token(), { ...config, keys: async () => { throw Error("offline"); } }), false);
  assert.equal(await googleOperator(token(), { ...config, operators: [] }), false);
});

const module104 = process.env.HOLOC104_FIXTURE_MODULE;

test("private real HTTP flow binds key and serializes issuance through actual HOLOC-104 registry", { skip: !module104 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "auto-enrollment-"));
  const store = new EnrollmentStore(join(dir, "state.sqlite"));
  const registry = pythonRegistry(module104!, join(dir, "registry.json"));
  let calls = 0; const secret = randomBytes(32).toString("base64url");
  const issuer = { async issue(id: string) { calls++; await new Promise(resolve => setTimeout(resolve, 30)); return { secret, reference: `op://DeLoSecrets/${id}/credential` }; } };
  const app = Fastify(); registerHttpPolicy(app);
  await registerAutoEnrollmentRoutes(app, { store, registry, issuer, operatorOrigin: origin, auth: { audience: "test-client", operators: ["operator@example.test"], keys: async () => ({ keys: [jwk] }) } });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address(); assert.ok(address && typeof address !== "string");
  const root = `http://127.0.0.1:${address.port}${base}`;
  async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(root + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: response.status, headers: response.headers, body: await response.json() as Record<string, string> };
  }
  try {
    const client = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const other = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const public_key = client.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
    const begin = await post("begin", { public_key }); assert.equal(begin.status, 200);
    const { request_id, challenge } = begin.body;
    const proof = (purpose: "create" | "redeem", key = client.privateKey, nonce = challenge) => sign("sha256", enrollmentTranscript(purpose, request_id, nonce), key).toString("base64url");
    assert.equal((await post("confirm", { request_id, proof: proof("create", other.privateKey) })).status, 400);
    const confirmed = await post("confirm", { request_id, proof: proof("create") }); assert.equal(confirmed.status, 200);
    const code = confirmed.body.code;
    assert.equal((await post("redeem", { request_id, proof: proof("redeem", client.privateKey, confirmed.body.challenge) })).status, 409);
    assert.equal((await post("approve", { code }, { origin, "x-forwarded-user": "operator@example.test" })).status, 403);
    assert.equal((await post("approve", { code }, { origin, authorization: `Bearer ${token({ email_verified: false })}` })).status, 403);
    assert.equal((await post("approve", { code }, { origin: "https://attacker.test", authorization: `Bearer ${token()}` })).status, 403);
    const approved = await post("approve", { code }, { origin, authorization: `Bearer ${token()}` }); assert.equal(approved.status, 200); assert.ok(!JSON.stringify(approved.body).includes(secret));
    assert.equal((await post("approve", { code }, { origin, authorization: `Bearer ${token()}` })).status, 409);
    const sig = proof("redeem", client.privateKey, confirmed.body.challenge);
    assert.equal((await post("redeem", { request_id, proof: proof("redeem", other.privateKey, confirmed.body.challenge) })).status, 400);
    const [a, b] = await Promise.all([post("redeem", { request_id, proof: sig }), post("redeem", { request_id, proof: sig })]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]); assert.equal(calls, 1);
    const winner = a.status === 200 ? a : b; assert.equal(winner.body.credential, secret);
    assert.equal(winner.headers.get("access-control-allow-origin"), null); assert.equal(winner.headers.get("cache-control"), "no-store");
    const registryJson = JSON.parse(readFileSync(join(dir, "registry.json"), "utf8"));
    assert.equal(registryJson.devices[`auto-${request_id}`].status, "enrolled");
    assert.ok(!readFileSync(join(dir, "state.sqlite")).includes(Buffer.from(secret)));
    assert.equal((await post("begin", { public_key }, { origin })).status, 403);
    const encoded = await fetch(root.replace("auto-enrollment/", "%61uto-enrollment/begin"), { method: "OPTIONS", headers: { origin } });
    assert.equal(encoded.headers.get("access-control-allow-origin"), null);
  } finally { await app.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("HTTP malformed bodies are rate-limited before parsing and namespace has no wildcard CORS", async () => {
  const store = new EnrollmentStore(":memory:"); const app = Fastify(); registerHttpPolicy(app);
  await registerAutoEnrollmentRoutes(app, { store, issuer: { issue: async () => { throw Error("no"); } }, registry: { enroll: async () => { throw Error("no"); } }, operatorOrigin: origin, auth: { audience: "test-client", operators: ["operator@example.test"], keys: async () => ({ keys: [jwk] }) } });
  try {
    for (let i = 0; i < 30; i++) {
      const r = await app.inject({ method: "POST", url: base + "approve", headers: { "content-type": "application/json", origin }, payload: "{" });
      assert.equal(r.statusCode, 400); assert.equal(r.headers["access-control-allow-origin"], undefined);
    }
    const limited = await app.inject({ method: "POST", url: base + "approve", headers: { "content-type": "application/json", origin }, payload: "{" });
    assert.equal(limited.statusCode, 429);
    for (const path of [base + "approve", "/api/%61uto-enrollment/approve", "/api/auto-enrollment/%zz"]) {
      const preflight = await app.inject({ method: "OPTIONS", url: path, headers: { origin } });
      assert.equal(preflight.headers["access-control-allow-origin"], undefined);
    }
  } finally { await app.close(); store.close(); }
});

test("concurrent stores persist issuance intent and refuse retry after registry failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "auto-enrollment-")), path = join(dir, "db");
  const first = new EnrollmentStore(path), second = new EnrollmentStore(path);
  const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const req = first.begin(keys.publicKey.export({ format: "der", type: "spki" }).toString("base64url"));
  const sig = (purpose: "create" | "redeem", challenge: string) => sign("sha256", enrollmentTranscript(purpose, req.request_id, challenge), keys.privateKey).toString("base64url");
  const confirmed = first.confirm(req.request_id, sig("create", req.challenge)); first.approve(confirmed.code);
  let resume!: () => void; const waiting = new Promise<void>(resolve => { resume = resolve; }); let calls = 0;
  const issuer = { issue: async () => { calls++; await waiting; return { secret: randomBytes(32).toString("base64url"), reference: "op://DeLoSecrets/fixture/credential" }; } };
  const registry = { enroll: async () => { throw Error("private adapter failure"); } };
  const firstCall = first.redeem(req.request_id, sig("redeem", confirmed.challenge), issuer, registry);
  assert.equal(second.status(req.request_id).status, "issuing");
  await assert.rejects(second.redeem(req.request_id, sig("redeem", confirmed.challenge), issuer, registry));
  resume(); await assert.rejects(firstCall); assert.equal(calls, 1);
  first.close(); second.close(); const reopened = new EnrollmentStore(path);
  assert.equal(reopened.status(req.request_id).status, "failed"); reopened.close(); rmSync(dir, { recursive: true, force: true });
});

test("expiry, persistent rate limits and issuer failure stay fail closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "auto-enrollment-")); let now = Date.now();
  const path = join(dir, "db"); let store = new EnrollmentStore(path, () => now);
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const start = store.begin(key.publicKey.export({ format: "der", type: "spki" }).toString("base64url"));
  const p = sign("sha256", enrollmentTranscript("create", start.request_id, start.challenge), key.privateKey).toString("base64url");
  const confirmed = store.confirm(start.request_id, p); store.approve(confirmed.code);
  const redemption = sign("sha256", enrollmentTranscript("redeem", start.request_id, confirmed.challenge), key.privateKey).toString("base64url");
  await assert.rejects(store.redeem(start.request_id, redemption, { issue: async () => { throw Error("secret fixture"); } }, { enroll: async () => { throw Error("unexpected"); } }));
  assert.equal(store.status(start.request_id).status, "failed");
  await assert.rejects(store.redeem(start.request_id, redemption, { issue: async () => { throw Error("again"); } }, { enroll: async () => {} }));
  for (let i = 0; i < 30; i++) store.limit("approve"); store.close(); store = new EnrollmentStore(path, () => now);
  assert.throws(() => store.limit("approve")); now += 60001; store.limit("approve");
  const exp = store.begin(key.publicKey.export({ format: "der", type: "spki" }).toString("base64url")); now += 600001;
  assert.equal(store.status(exp.request_id).status, "expired");
  assert.throws(() => store.confirm(exp.request_id, sign("sha256", enrollmentTranscript("create", exp.request_id, exp.challenge), key.privateKey).toString("base64url")));
  store.close(); rmSync(dir, { recursive: true, force: true });
});
