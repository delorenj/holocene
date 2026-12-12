import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFile, readdir, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Writable } from "node:stream";
import Fastify from "fastify";
import { EnrollmentStore, enrollmentReference } from "./auto-enrollment-store.js";
import { pythonRegistry, routerIssuer } from "./auto-enrollment-adapters.js";
import { withEnrollmentFence } from "./auto-enrollment-fence.js";
import { enrollmentTranscript } from "./auto-enrollment-proof.js";
import { enrollmentSafeRequestLog } from "./auto-enrollment-log.js";
import { registerHttpPolicy } from "./http-policy.js";
import { registerAutoEnrollmentRoutes } from "./auto-enrollment-routes.js";
import { approved, deferred, launch, ownerAuthorize, ownerModule, syntheticVault, until } from "./auto-enrollment-fixtures.js";

test("installed router + final owner: HTTP PoP approval, usable bearer, socket loss, authenticated recovery and no leaks", async () => {
  const fixture = await syntheticVault();
  const store = new EnrollmentStore(fixture.db);
  const registry = pythonRegistry(ownerModule, fixture.registry, fixture.options);
  const issuer = routerIssuer(fixture.options);
  let logs = "";
  const sink = new Writable({ write(chunk, _encoding, cb) { logs += chunk.toString(); cb(); } });
  const app = Fastify({ logger: { stream: sink, serializers: { req: enrollmentSafeRequestLog } } });
  registerHttpPolicy(app);
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...rsa.publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256", use: "sig" };
  const enc = (x: unknown) => Buffer.from(JSON.stringify(x)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${enc({ alg: "RS256", kid: "fixture" })}.${enc({
    iss: "https://accounts.google.com", aud: "loopback", email: "operator@example.test", email_verified: true, iat: now, exp: now + 600,
  })}`;
  const jwt = unsigned + "." + sign("RSA-SHA256", Buffer.from(unsigned), rsa.privateKey).toString("base64url");
  const origin = "https://operator.example";
  const authHeaders = { origin, authorization: `Bearer ${jwt}` };
  await registerAutoEnrollmentRoutes(app, { store, registry, issuer, operatorOrigin: origin,
    auth: { audience: "loopback", operators: ["operator@example.test"], keys: async () => ({ keys: [jwk] }) } });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address(); assert.ok(address && typeof address !== "string");
  const root = `http://127.0.0.1:${address.port}/api/auto-enrollment/`;
  const post = async (path: string, payload: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(root + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(payload) });
    return { status: res.status, headers: res.headers, body: await res.json() as any };
  };
  const sensitive: string[] = [jwt];
  const request = async () => {
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const begin = await post("begin", { public_key: key.publicKey.export({ type: "spki", format: "der" }).toString("base64url") });
    assert.equal(begin.status, 200);
    const id = begin.body.request_id;
    const proof = (purpose: "create" | "redeem", challenge: string) => {
      const value = sign("sha256", enrollmentTranscript(purpose, id, challenge), key.privateKey).toString("base64url");
      sensitive.push(value); return value;
    };
    const confirm = await post("confirm", { request_id: id, proof: proof("create", begin.body.challenge) });
    assert.equal(confirm.status, 200);
    const payload = { request_id: id, proof: proof("redeem", confirm.body.challenge) };
    assert.equal((await post("redeem", payload)).status, 409);
    assert.equal((await post("approve", { code: confirm.body.code }, { origin, "x-forwarded-user": "operator@example.test" })).status, 403);
    assert.equal((await post("approve", { code: confirm.body.code }, authHeaders)).status, 200);
    const wrong = sign("sha256", enrollmentTranscript("redeem", id, confirm.body.challenge),
      generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey).toString("base64url");
    assert.equal((await post("redeem", { request_id: id, proof: wrong })).status, 400);
    return { id, payload };
  };
  try {
    const first = await request();
    const pair = await Promise.all([post("redeem", first.payload), post("redeem", first.payload)]);
    assert.deepEqual(pair.map(r => r.status).sort(), [200, 409]);
    const success = pair.find(r => r.status === 200)!;
    sensitive.push(success.body.credential);
    assert.equal(success.headers.get("cache-control"), "no-store");
    assert.equal(success.headers.get("access-control-allow-origin"), null);
    assert.equal(await ownerAuthorize(fixture.home, fixture.registry, success.body.credential), `auto-${first.id}`);
    assert.equal((await post("recover", { request_id: first.id })).status, 403);
    const recovered = await post("recover", { request_id: first.id }, authHeaders);
    assert.equal(recovered.status, 200); assert.equal(recovered.body.registry_disposition, "revoked");
    assert.equal((await post("recover", { request_id: first.id }, authHeaders)).status, 200);
    assert.equal(await ownerAuthorize(fixture.home, fixture.registry, success.body.credential), null);

    const lost = await request();
    const published = deferred(), release = deferred();
    const originalEnroll = registry.enroll;
    registry.enroll = async (...args) => { await originalEnroll(...args); published.resolve(); await release.promise; };
    const abort = new AbortController();
    const lostResponse = fetch(root + "redeem", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(lost.payload), signal: abort.signal }).then(() => "delivered", () => "disconnected");
    await published.promise;
    abort.abort();
    assert.equal(await lostResponse, "disconnected");
    release.resolve();
    await until(() => store.status(lost.id).status === "redeemed");
    assert.equal((await post("redeem", lost.payload)).status, 409);
    const reconciled = await post("recover", { request_id: lost.id }, authHeaders);
    assert.equal(reconciled.status, 200); assert.equal(reconciled.body.registry_disposition, "revoked");
    assert.equal(reconciled.body.vault_disposition, "quarantined_unregistered");
    const entries = JSON.parse(await readFile(fixture.registry, "utf8")).devices;
    assert.equal(entries[`auto-${lost.id}`].status, "revoked");
    for (const [key, value] of fixture.values) if (key.startsWith("items/")) sensitive.push(value.item.fields[0].value);
    for (const value of sensitive) assert.equal(logs.includes(value), false, "API log contains submitted/delivered material");
    // The router ledger is in synthetic HOME; scan all durable files, including
    // SQLite/WAL, registry and router diagnostics, not just JSON error bodies.
    for (const name of await readdir(fixture.home, { recursive: true })) {
      let bytes: Buffer;
      try { bytes = await readFile(join(fixture.home, name)); } catch { continue; }
      for (const value of sensitive) assert.equal(bytes.includes(Buffer.from(value)), false, "durable fixture file contains proof/credential");
    }
  } finally { await app.close(); store.close(); await fixture.close(); }
});

test("two OS processes redeem one durable request exactly once; restart and lost delivery revoke through final owner", async () => {
  const fixture = await syntheticVault(); const store = new EnrollmentStore(fixture.db);
  try {
    const req = approved(store);
    const args = { db: fixture.db, registry: fixture.registry, ...req };
    const processes = [launch(fixture.home, args), launch(fixture.home, args)];
    const results = await Promise.all(processes.map(p => p.result()));
    assert.deepEqual(results.map(r => r.result).sort(), ["ok", "unavailable"]);
    const credential = results.find(r => r.result === "ok")!.value.credential;
    assert.equal(await ownerAuthorize(fixture.home, fixture.registry, credential), `auto-${req.id}`);
    assert.equal(fixture.operations.filter(o => o.method === "POST" && o.key.startsWith("items/")).length, 1);
    const recovery = await launch(fixture.home, { ...args, recover: true }).result();
    assert.equal(recovery.result, "ok"); assert.equal(recovery.value.registry_disposition, "revoked");
    assert.equal(await ownerAuthorize(fixture.home, fixture.registry, credential), null);
    const replay = await launch(fixture.home, args).result(); assert.equal(replay.result, "unavailable");
  } finally { store.close(); await fixture.close(); }
});

test("rate budgets are atomic across OS processes and persistent across restart", async () => {
  const fixture = await syntheticVault();
  try {
    const args = { db: fixture.db, now: Date.now(), limits: true };
    const pair = await Promise.all([launch(fixture.home, args).result(), launch(fixture.home, args).result()]);
    assert.ok(pair.every(p => p.result === "ok"));
    assert.equal(pair.reduce((n, p) => n + p.allowed, 0), 30);
    assert.equal((await launch(fixture.home, args).result()).allowed, 0);
    const store = new EnrollmentStore(fixture.db, () => args.now);
    try { store.limit("recover"); assert.throws(() => store.limit("approve")); } finally { store.close(); }
  } finally { await fixture.close(); }
});

test("schema upgrade never certifies old unfenced effects as quiescent", async () => {
  const fixture = await syntheticVault();
  const id = randomBytes(16).toString("hex");
  const db = new DatabaseSync(fixture.db);
  db.exec(`CREATE TABLE enrollment (id TEXT PRIMARY KEY, key TEXT NOT NULL, challenge TEXT NOT NULL, code TEXT NOT NULL UNIQUE, state TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE enrollment_effects (id TEXT PRIMARY KEY, reference TEXT NOT NULL, progress TEXT NOT NULL);`);
  db.prepare("INSERT INTO enrollment VALUES(?,?,?,?,?,?)").run(id, "unused-public-key", "unused-challenge", "00000000", "issuing", Date.now());
  db.prepare("INSERT INTO enrollment_effects VALUES(?,?,?)").run(id, enrollmentReference(id), "intent");
  db.close();
  const store = new EnrollmentStore(fixture.db);
  try {
    await assert.rejects(store.recover(id, pythonRegistry(ownerModule, fixture.registry, fixture.options)),
      (e: any) => e.code === "legacy_effects_unfenced" && e.status === 409);
    assert.equal(store.status(id).status, "issuing");
    assert.equal(fixture.operations.length, 0);
  } finally { store.close(); await fixture.close(); }
});

for (const pause of ["intent", "issued", "published"]) {
  test(`SIGKILL after ${pause}: restart recovers actual effects idempotently without minting/reusing`, async () => {
    const fixture = await syntheticVault(); const store = new EnrollmentStore(fixture.db);
    let process: ReturnType<typeof launch> | undefined;
    try {
      const req = approved(store); const args = { db: fixture.db, registry: fixture.registry, ...req };
      process = launch(fixture.home, { ...args, pause });
      await process.stage(pause); await process.kill(); process = undefined;
      assert.equal(store.status(req.id).status, "issuing");
      const before = fixture.operations.filter(o => o.method === "POST").length;
      const recovery = await launch(fixture.home, { ...args, recover: true }).result();
      assert.equal(recovery.result, "ok");
      assert.equal(recovery.value.registry_disposition, pause === "published" ? "revoked" : "absent");
      assert.equal(recovery.value.vault_disposition, "quarantined_unregistered");
      assert.equal((await launch(fixture.home, { ...args, recover: true }).result()).result, "ok");
      assert.equal((await launch(fixture.home, args).result()).result, "unavailable");
      assert.equal(fixture.operations.filter(o => o.method === "POST").length, before);
      assert.equal(store.status(req.id).status, "recovered");
    } finally { if (process) await process.kill(); store.close(); await fixture.close(); }
  });
}

test("a surviving late registry child retains the OS fence across parent SIGKILL; recovery waits then revokes it", async () => {
  const fixture = await syntheticVault(); const store = new EnrollmentStore(fixture.db);
  let process: ReturnType<typeof launch> | undefined; let latePid: number | undefined;
  try {
    const req = approved(store); const args = { db: fixture.db, registry: fixture.registry, ...req };
    process = launch(fixture.home, { ...args, pause: "late-publication" });
    latePid = (await process.stage("late-publication")).pid;
    await process.kill(); process = undefined;
    const busy = await launch(fixture.home, { ...args, recover: true }).result();
    assert.equal(busy.result, "effects_busy"); assert.equal(store.status(req.id).status, "recovering");
    await writeFile(join(fixture.home, "release-child"), "");
    const registry = pythonRegistry(ownerModule, fixture.registry, fixture.options);
    const result = await store.recover(req.id, registry);
    assert.equal(result.registry_disposition, "revoked");
    assert.equal(store.status(req.id).status, "recovered");
    assert.equal(JSON.parse(await readFile(fixture.registry, "utf8")).devices[`auto-${req.id}`].status, "revoked");
    assert.equal((await launch(fixture.home, args).result()).result, "unavailable");
  } finally {
    if (process) await process.kill();
    if (latePid) { try { globalThis.process.kill(latePid, "SIGKILL"); } catch { /* exited */ } }
    store.close(); await fixture.close();
  }
});

test("router timeout can commit a remote orphan AFTER recovery: permanently quarantined, never registered or retried", async () => {
  const fixture = await syntheticVault(); const store = new EnrollmentStore(fixture.db);
  const held = deferred(), release = deferred();
  fixture.beforeWrite(async key => { if (key.startsWith("items/")) { held.resolve(); await release.promise; } });
  try {
    const req = approved(store);
    const issuer = routerIssuer({ home: fixture.home, timeoutMs: 500 });
    const registry = pythonRegistry(ownerModule, fixture.registry, fixture.options);
    const redeem = store.redeem(req.id, req.proof, issuer, registry);
    const failed = assert.rejects(redeem, (e: any) => e.code === "issuance_failed");
    await held.promise; await failed;
    assert.equal(store.status(req.id).status, "failed");
    assert.equal(fixture.values.size, 0);
    const result = await store.recover(req.id, registry);
    assert.equal(result.registry_disposition, "absent");
    release.resolve();
    await until(() => fixture.values.size === 1);
    assert.equal(store.status(req.id).status, "recovered");
    assert.equal((await store.recover(req.id, registry)).registry_disposition, "absent");
    await assert.rejects(store.redeem(req.id, req.proof, routerIssuer(fixture.options), registry));
    assert.equal(fixture.operations.filter(o => o.method === "POST").length, 1);
    const orphan = [...fixture.values.values()][0].item.fields[0].value;
    assert.equal(await ownerAuthorize(fixture.home, fixture.registry, orphan), null);
  } finally { release.resolve(); store.close(); await fixture.close(); }
});

test("SIGKILL after owner revocation before recovery commit resumes idempotently; missing registry is not absence", async () => {
  const fixture = await syntheticVault(); const store = new EnrollmentStore(fixture.db);
  const registry = pythonRegistry(ownerModule, fixture.registry, fixture.options);
  let process: ReturnType<typeof launch> | undefined;
  try {
    const req = approved(store); const args = { db: fixture.db, registry: fixture.registry, ...req };
    const credential = await store.redeem(req.id, req.proof, routerIssuer(fixture.options), registry);
    // A disappearing mount/file must not turn an active installation into a
    // synthetic recovery success. Restore ONLY these synthetic fixture bytes.
    await rename(fixture.registry, fixture.registry + ".unavailable");
    await assert.rejects(store.recover(req.id, registry), (e: any) => e.code === "recovery_failed");
    assert.equal(store.status(req.id).status, "recovering");
    await rename(fixture.registry + ".unavailable", fixture.registry);
    process = launch(fixture.home, { ...args, recover: true, pause: "revoked" });
    await process.stage("revoked"); await process.kill(); process = undefined;
    assert.equal(store.status(req.id).status, "recovering");
    assert.equal(await ownerAuthorize(fixture.home, fixture.registry, credential.credential), null);
    assert.equal((await store.recover(req.id, registry)).registry_disposition, "revoked");
    assert.equal(store.status(req.id).status, "recovered");
  } finally { if (process) await process.kill(); store.close(); await fixture.close(); }
});

test("recovery intent fences an outstanding issuer; expiry after registry publication is recoverable", async () => {
  const fixture = await syntheticVault(); let now = Date.now();
  const store = new EnrollmentStore(fixture.db, () => now);
  const registry = pythonRegistry(ownerModule, fixture.registry, fixture.options);
  const issuer = routerIssuer(fixture.options);
  const issued = deferred(), release = deferred();
  try {
    const req = approved(store);
    const actualIssue = issuer.issue;
    const issuing = store.redeem(req.id, req.proof, { issue: async (...args) => {
      const credential = await actualIssue(...args); issued.resolve(); await release.promise; return credential;
    } }, registry);
    const failed = assert.rejects(issuing, (e: any) => e.code === "issuance_failed");
    await issued.promise;
    const recovery = store.recover(req.id, registry);
    assert.equal(store.status(req.id).status, "recovering");
    release.resolve(); await failed;
    assert.equal((await recovery).registry_disposition, "absent");
    assert.deepEqual(JSON.parse(await readFile(fixture.registry, "utf8")).devices, {});
    const next = approved(store);
    const actualEnroll = registry.enroll;
    registry.enroll = async (...args) => { await actualEnroll(...args); now += 600001; };
    await assert.rejects(store.redeem(next.id, next.proof, issuer, registry));
    assert.equal(store.status(next.id).status, "failed");
    assert.equal((await store.recover(next.id, registry)).registry_disposition, "revoked");
    // Expiry must not turn completed recovery into "expired".
    assert.equal(store.status(next.id).status, "recovered");
  } finally { release.resolve(); store.close(); await fixture.close(); }
});

test("actual owner rejects wrong resolved credential, preserves revocation and refuses recovery reference conflict", async () => {
  const fixture = await syntheticVault(); const store = new EnrollmentStore(fixture.db);
  const registry = pythonRegistry(ownerModule, fixture.registry, fixture.options);
  const issuer = routerIssuer(fixture.options);
  try {
    const req = approved(store);
    const originalRegistry = await readFile(fixture.registry);
    fixture.distortRead((key, value) => {
      if (key.startsWith("items/")) value.item.fields[0].value = randomBytes(32).toString("base64url");
      return value;
    });
    await assert.rejects(store.redeem(req.id, req.proof, issuer, registry), (e: any) => e.code === "issuance_failed");
    assert.deepEqual(await readFile(fixture.registry), originalRegistry);
    assert.equal((await store.recover(req.id, registry)).registry_disposition, "absent");
    fixture.distortRead(undefined);
    const next = approved(store);
    const credential = await store.redeem(next.id, next.proof, issuer, registry);
    assert.equal(await ownerAuthorize(fixture.home, fixture.registry, credential.credential), credential.install_id);
    const digest = createHash("sha256").update(credential.credential).digest("hex");
    await store.recover(next.id, registry);
    await withEnrollmentFence(`${fixture.db}.effects`, next.id, async fence => {
      await assert.rejects(registry.enroll(credential.install_id, enrollmentReference(next.id), digest, fence));
      const before = await readFile(fixture.registry);
      await assert.rejects(registry.revokeMatching!(credential.install_id, "op://DeLoSecrets/conflict/credential", fence));
      assert.deepEqual(await readFile(fixture.registry), before);
    });
    assert.equal(await ownerAuthorize(fixture.home, fixture.registry, credential.credential), null);

    // An existing different ref (including an existing tombstone) must NOT be
    // reported as recovered merely because revoke_matching returned False.
    const conflict = approved(store);
    const data = JSON.parse(await readFile(fixture.registry, "utf8"));
    data.devices[`auto-${conflict.id}`] = {
      status: "revoked", credential_ref: "op://DeLoSecrets/foreign/credential",
      credential_digest: createHash("sha256").update(randomBytes(32)).digest("hex"),
    };
    await writeFile(fixture.registry, JSON.stringify(data));
    const before = await readFile(fixture.registry);
    await assert.rejects(store.redeem(conflict.id, conflict.proof, issuer, registry));
    await assert.rejects(store.recover(conflict.id, registry), (e: any) => e.code === "recovery_conflict" && e.status === 409);
    assert.equal(store.status(conflict.id).status, "recovering");
    assert.deepEqual(await readFile(fixture.registry), before);
  } finally { store.close(); await fixture.close(); }
});
