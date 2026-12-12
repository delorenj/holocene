import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import Fastify from "fastify";
import { Writable } from "node:stream";
import { registerHttpPolicy } from "./http-policy.js";
import { enrollmentSafeRequestLog } from "./auto-enrollment-log.js";
import { enrollmentTranscript } from "./auto-enrollment-proof.js";
import { EnrollmentStore, enrollmentReference } from "./auto-enrollment-store.js";
import { registerConfiguredAutoEnrollment } from "./auto-enrollment-config.js";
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
test("production registration requires exact enable flag and complete config", async () => {
  const dir = mkdtempSync(join(tmpdir(), "enrollment-config-"));
  const env = { HOLOCENE_AUTO_ENROLLMENT_DB: join(dir, "db"), HOLOCENE_AUTO_REGISTRY_MODULE: "/missing", HOLOCENE_DEVICE_REGISTRY: "/missing", HOLOCENE_AUTO_GOOGLE_AUDIENCE: "fixture", HOLOCENE_AUTO_OPERATOR_EMAIL: "operator@example.test", HOLOCENE_AUTO_OPERATOR_ORIGIN: origin };
  try {
    for (const enabled of [undefined, "false", "TRUE", "true"]) {
      const app = Fastify();
      const result = await registerConfiguredAutoEnrollment(app, { ...env, HOLOCENE_AUTO_ENROLLMENT_ENABLED: enabled });
      const response = await app.inject({ method: "POST", url: base + "begin", payload: {} });
      assert.equal(result, enabled === "true"); assert.equal(response.statusCode, enabled === "true" ? 400 : 404);
      await app.close();
    }
    for (const db of [":memory:", "relative.sqlite"]) {
      const app = Fastify();
      assert.equal(await registerConfiguredAutoEnrollment(app, { ...env, HOLOCENE_AUTO_ENROLLMENT_ENABLED: "true", HOLOCENE_AUTO_ENROLLMENT_DB: db }), false);
      await app.close();
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Google JWT validation rejects wrong issuer, audience, identity, expiry and unavailable keys", async () => {
  const config = { audience: "test-client", operators: ["operator@example.test"], keys: async () => ({ keys: [jwk] }) };
  assert.equal(await googleOperator(token(), config), true);
  for (const claims of [{ aud: "other" }, { iss: "attacker" }, { email: "stranger@example.test" }, { exp: 1 }, { email_verified: false }])
    assert.equal(await googleOperator(token(claims), config), false);
  assert.equal(await googleOperator(token(), { ...config, keys: async () => { throw Error("offline"); } }), false);
  assert.equal(await googleOperator(token(), { ...config, operators: [] }), false);
});

test("real HTTP flow refuses a missing owner without invoking issuer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "auto-enrollment-"));
  const store = new EnrollmentStore(join(dir, "state.sqlite"));
  const registry = pythonRegistry(join(dir, "missing-owner-module.py"), join(dir, "registry.json"));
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
    const proof = (purpose: "create" | "redeem" | "status", key = client.privateKey, nonce = challenge) => sign("sha256", enrollmentTranscript(purpose, request_id, nonce), key).toString("base64url");
    assert.equal((await post("confirm", { request_id, proof: proof("create", other.privateKey) })).status, 400);
    const confirmed = await post("confirm", { request_id, proof: proof("create") }); assert.equal(confirmed.status, 200);
    const code = confirmed.body.code;
    assert.equal((await post("redeem", { request_id, proof: proof("redeem", client.privateKey, confirmed.body.challenge) })).status, 409);
    assert.equal((await post("approve", { code }, { origin, "x-forwarded-user": "operator@example.test" })).status, 403);
    assert.equal((await post("approve", { code }, { origin, authorization: `Bearer ${token({ email_verified: false })}` })).status, 403);
    assert.equal((await post("approve", { code }, { origin: "https://attacker.test", authorization: `Bearer ${token()}` })).status, 403);
    const approved = await post("approve", { code }, { origin, authorization: `Bearer ${token()}` }); assert.equal(approved.status, 200); assert.ok(!JSON.stringify(approved.body).includes(secret));
    assert.equal((await post("approve", { code }, { origin, authorization: `Bearer ${token()}` })).status, 409);
    const wrong = await post("redeem", { request_id, proof: proof("redeem", other.privateKey, confirmed.body.challenge) });
    assert.equal(wrong.status, 400);
    const sig = proof("redeem", client.privateKey, confirmed.body.challenge);
    const [a, b] = await Promise.all([post("redeem", { request_id, proof: sig }), post("redeem", { request_id, proof: sig })]);
    assert.deepEqual([a.status, b.status], [503, 503]); assert.equal(calls, 0);
    assert.equal(a.body.error, "registry_contract_unavailable");
    assert.equal((await post("status", { request_id, proof: proof("status", client.privateKey, confirmed.body.challenge) })).body.status, "approved");
    assert.equal(a.headers.get("access-control-allow-origin"), null); assert.equal(a.headers.get("cache-control"), "no-store");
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
      assert.equal(r.statusCode, 403); assert.equal(r.headers["access-control-allow-origin"], undefined);
    }
    const limited = await app.inject({ method: "POST", url: base + "approve", headers: { "content-type": "application/json", origin }, payload: "{" });
    assert.equal(limited.statusCode, 429);
    const authorized = await app.inject({ method: "POST", url: base + "approve", headers: { "content-type": "application/json", origin, authorization: `Bearer ${token()}` }, payload: { code: "12345678" } });
    assert.equal(authorized.statusCode, 409);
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
  const sig = (purpose: "create" | "redeem" | "status", challenge: string) => sign("sha256", enrollmentTranscript(purpose, req.request_id, challenge), keys.privateKey).toString("base64url");
  const confirmed = first.confirm(req.request_id, sig("create", req.challenge)); first.approve(confirmed.code);
  let resume!: () => void; const waiting = new Promise<void>(resolve => { resume = resolve; }); let calls = 0;
  const issuer = { issue: async () => { calls++; await waiting; return { secret: randomBytes(32).toString("base64url"), reference: enrollmentReference(req.request_id) }; } };
  const registry = { ready: async () => {}, enroll: async () => { throw Error("private adapter failure"); } };
  const firstCall = first.redeem(req.request_id, sig("redeem", confirmed.challenge), issuer, registry);
  const statusProof = sig("status", confirmed.challenge);
  while (second.status(req.request_id, statusProof).status === "approved") await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(second.status(req.request_id, statusProof).status, "issuing");
  await assert.rejects(second.redeem(req.request_id, sig("redeem", confirmed.challenge), issuer, registry));
  resume(); await assert.rejects(firstCall); assert.equal(calls, 1);
  first.close(); second.close(); const reopened = new EnrollmentStore(path);
  assert.equal(reopened.status(req.request_id, statusProof).status, "failed"); reopened.close(); rmSync(dir, { recursive: true, force: true });
});

test("operator recovery revokes a lost response without issuing again; mismatched digest fails before publication", async () => {
  const dir = mkdtempSync(join(tmpdir(), "auto-enrollment-")), path = join(dir, "db"); let store = new EnrollmentStore(path);
  const vault = new Map<string, string>(); const entries = new Map<string, { ref: string; status: string }>(); let issued = 0;
  const registry = {
    ready: async () => {},
    enroll: async (id: string, ref: string, digest: string) => {
      const value = vault.get(ref); if (!value || createHash("sha256").update(value).digest("hex") !== digest || entries.has(id)) throw Error("mismatch");
      entries.set(id, { ref, status: "enrolled" });
    },
    revokeMatching: async (id: string, ref: string) => { const row = entries.get(id); if (row && row.ref !== ref) throw Error("identity mismatch"); if (row) row.status = "revoked"; return row ? "revoked" as const : "absent" as const; },
  };
  const client = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const make = () => { const req = store.begin(client.publicKey.export({ type: "spki", format: "der" }).toString("base64url"));
    const proof = (purpose: "create" | "redeem", challenge: string) => sign("sha256", enrollmentTranscript(purpose, req.request_id, challenge), client.privateKey).toString("base64url");
    const confirmed = store.confirm(req.request_id, proof("create", req.challenge)); store.approve(confirmed.code);
    return { id: req.request_id, proof: proof("redeem", confirmed.challenge) }; };
  const issuer = { issue: async (id: string) => { issued++; const secret = randomBytes(32).toString("base64url"); const ref = enrollmentReference(id.slice(5)); vault.set(ref, secret); return { secret, reference: ref }; } };
  try {
    const a = make(); await store.redeem(a.id, a.proof, issuer, registry); store.close(); store = new EnrollmentStore(path);
    assert.equal((await store.recover(a.id, registry)).status, "recovered"); assert.equal((await store.recover(a.id, registry)).status, "recovered");
    assert.equal(entries.get(`auto-${a.id}`)?.status, "revoked");
    await assert.rejects(store.redeem(a.id, a.proof, issuer, registry)); assert.equal(issued, 1);
    const b = make(); const badIssuer = { issue: async (id: string) => { const result = await issuer.issue(id); vault.set(result.reference, randomBytes(32).toString("base64url")); return result; } };
    await assert.rejects(store.redeem(b.id, b.proof, badIssuer, registry)); assert.equal(entries.has(`auto-${b.id}`), false);
    assert.equal((await store.recover(b.id, registry)).registry_disposition, "absent");
    assert.ok(vault.has(enrollmentReference(b.id)));
    assert.ok(!readFileSync(path).includes(Buffer.from([...vault.values()][0])));
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("production request serializer and route errors do not log or echo submitted material", async () => {
  let logs = ""; const sink = new Writable({ write(chunk, _encoding, cb) { logs += chunk.toString(); cb(); } });
  const app = Fastify({ logger: { stream: sink, serializers: { req: enrollmentSafeRequestLog } } });
  const store = new EnrollmentStore(":memory:"); registerHttpPolicy(app);
  await registerAutoEnrollmentRoutes(app, { store, issuer: { issue: async () => { throw Error("never"); } }, registry: { enroll: async () => {} }, operatorOrigin: origin, auth: { audience: "fixture", operators: ["operator@example.test"] } });
  try {
    const marker = "PRIVATE_PROOF_FIXTURE_9f23";
    const r = await app.inject({ method: "POST", url: `${base}confirm?proof=${marker}`, payload: { request_id: marker, proof: marker } });
    assert.equal(r.statusCode, 400); assert.equal(r.body.includes(marker), false);
    await app.inject({ method: "POST", url: `/api/%61uto-enrollment/${marker}`, payload: { proof: marker } });
    assert.equal(logs.includes(marker), false);
  } finally { await app.close(); store.close(); }
});

test("operator recovery endpoint rejects anonymous callers and is idempotent after lost delivery", async () => {
  const store = new EnrollmentStore(":memory:"); const app = Fastify(); registerHttpPolicy(app);
  let active = false; let issues = 0; const secret = randomBytes(32).toString("base64url");
  const registry = { ready: async () => {}, enroll: async (_id: string, _ref: string, digest: string) => { assert.equal(digest, createHash("sha256").update(secret).digest("hex")); active = true; }, revokeMatching: async () => { active = false; return "revoked" as const; } };
  const issuer = { issue: async (id: string) => { issues++; return { secret, reference: enrollmentReference(id.slice(5)) }; } };
  await registerAutoEnrollmentRoutes(app, { store, issuer, registry, operatorOrigin: origin, auth: { audience: "test-client", operators: ["operator@example.test"], keys: async () => ({ keys: [jwk] }) } });
  try {
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const req = store.begin(key.publicKey.export({ type: "spki", format: "der" }).toString("base64url"));
    const signFor = (purpose: "create" | "redeem", challenge: string) => sign("sha256", enrollmentTranscript(purpose, req.request_id, challenge), key.privateKey).toString("base64url");
    const pending = store.confirm(req.request_id, signFor("create", req.challenge)); store.approve(pending.code);
    await store.redeem(req.request_id, signFor("redeem", pending.challenge), issuer, registry); assert.equal(active, true);
    const request = { method: "POST" as const, url: base + "recover", payload: { request_id: req.request_id }, headers: { origin } };
    assert.equal((await app.inject(request)).statusCode, 403); assert.equal(active, true);
    const authorized = { ...request, headers: { origin, authorization: `Bearer ${token()}` } };
    assert.equal((await app.inject(authorized)).statusCode, 200); assert.equal((await app.inject(authorized)).statusCode, 200);
    assert.equal(active, false); assert.equal(issues, 1);
  } finally { await app.close(); store.close(); }
});

test("expiry while issuer is outstanding refuses publication", async () => {
  let now = Date.now(); const store = new EnrollmentStore(":memory:", () => now); let writes = 0;
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const req = store.begin(key.publicKey.export({ type: "spki", format: "der" }).toString("base64url"));
  const signFor = (purpose: "create" | "redeem" | "status", challenge: string) => sign("sha256", enrollmentTranscript(purpose, req.request_id, challenge), key.privateKey).toString("base64url");
  const p = store.confirm(req.request_id, signFor("create", req.challenge)); store.approve(p.code);
  await assert.rejects(store.redeem(req.request_id, signFor("redeem", p.challenge), { issue: async () => { now += 600001; return { secret: randomBytes(32).toString("base64url"), reference: enrollmentReference(req.request_id) }; } }, { ready: async () => {}, enroll: async () => { writes++; } }));
  assert.equal(writes, 0); assert.equal(store.status(req.request_id, signFor("status", p.challenge)).status, "failed"); store.close();
});

test("expiry, persistent rate limits and issuer failure stay fail closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "auto-enrollment-")); let now = Date.now();
  const path = join(dir, "db"); let store = new EnrollmentStore(path, () => now);
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const start = store.begin(key.publicKey.export({ format: "der", type: "spki" }).toString("base64url"));
  const p = sign("sha256", enrollmentTranscript("create", start.request_id, start.challenge), key.privateKey).toString("base64url");
  const confirmed = store.confirm(start.request_id, p); store.approve(confirmed.code);
  const redemption = sign("sha256", enrollmentTranscript("redeem", start.request_id, confirmed.challenge), key.privateKey).toString("base64url");
  await assert.rejects(store.redeem(start.request_id, redemption, { issue: async () => { throw Error("secret fixture"); } }, { ready: async () => {}, enroll: async () => { throw Error("unexpected"); } }));
  assert.equal(store.status(start.request_id, sign("sha256", enrollmentTranscript("status", start.request_id, confirmed.challenge), key.privateKey).toString("base64url")).status, "failed");
  await assert.rejects(store.redeem(start.request_id, redemption, { issue: async () => { throw Error("again"); } }, { enroll: async () => {} }));
  for (let i = 0; i < 30; i++) store.limit("approve"); store.close(); store = new EnrollmentStore(path, () => now);
  assert.throws(() => store.limit("approve")); now += 60001; store.limit("approve");
  const exp = store.begin(key.publicKey.export({ format: "der", type: "spki" }).toString("base64url")); now += 600001;
  assert.equal(store.status(exp.request_id, sign("sha256", enrollmentTranscript("status", exp.request_id, exp.challenge), key.privateKey).toString("base64url")).status, "expired");
  assert.throws(() => store.confirm(exp.request_id, sign("sha256", enrollmentTranscript("create", exp.request_id, exp.challenge), key.privateKey).toString("base64url")));
  store.close(); rmSync(dir, { recursive: true, force: true });
});

test("concurrent forged-bearer verification cannot reserve slots or debit the trusted operator budget", async () => {
  const store = new EnrollmentStore(":memory:"); const app = Fastify(); registerHttpPolicy(app);
  let ready!: () => void;
  const gate = new Promise<void>(resolve => { ready = resolve; });
  const auth = { audience: "test-client", operators: ["operator@example.test"], keys: async () => { await gate; return { keys: [jwk] }; } };
  await registerAutoEnrollmentRoutes(app, { store, issuer: { issue: async () => { throw Error(); } }, registry: { enroll: async () => {} }, auth, operatorOrigin: origin });
  const valid = token();
  // Same plausible claims and key ID, but an invalid signature: all reach crypto.
  const parts = valid.split("."); const signature = Buffer.from(parts[2], "base64url"); signature[0] ^= 1;
  const invalid = `${parts[0]}.${parts[1]}.${signature.toString("base64url")}`;
  const request = (bearer: string) => app.inject({ method: "POST", url: base + "approve",
    headers: { origin, authorization: `Bearer ${bearer}` }, payload: { code: "12345678" } });
  try {
    const flood = Array.from({ length: 100 }, () => request(invalid));
    const operator = request(valid);
    ready();
    const responses = await Promise.all(flood);
    assert.ok(responses.every(r => r.statusCode === 403 || r.statusCode === 429));
    assert.equal((await operator).statusCode, 409); // reached approve, not pool/quota rejection
    assert.equal((await request(valid)).statusCode, 409);
  } finally { await app.close(); store.close(); }
});
