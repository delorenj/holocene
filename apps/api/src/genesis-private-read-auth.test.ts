import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { request as httpRequest } from "node:http";
import Fastify from "fastify";
import { isGenesisPrivatePath, registerHttpPolicy } from "./http-policy.js";
import { configuredPrivateReadAuth, genesisPrivateReadGuard, isCanonicalGenesisPrivateRead } from "./genesis-private-read-auth.js";

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const now = 1_800_000_000;
const key = { ...rsa.publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256", use: "sig" };
const origin = "https://operator.example";
const token = (claims: Record<string, unknown> = {}) => {
  const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const data = `${encode({ alg: "RS256", kid: "fixture" })}.${encode({ iss: "https://accounts.google.com", aud: "fixture-audience", exp: now + 100, iat: now, email_verified: true, email: "operator@example.test", ...claims })}`;
  return `${data}.${sign("RSA-SHA256", Buffer.from(data), rsa.privateKey).toString("base64url")}`;
};
const config = { origin, auth: { audience: "fixture-audience", operators: ["operator@example.test"], keys: async () => ({ keys: [key] }), now: () => now * 1000 } };
const path = "/api/modules/genesis/roster";

test("canonical raw targets are bounded to the two GET identities", () => {
  for (const target of [path, "/api/modules/genesis/clients/A:3-_.z/context"]) assert.equal(isCanonicalGenesisPrivateRead("GET", target), true, target);
  for (const target of [path + "?", path + "/", "/api/modules/genesis/%72oster", "/api/modules/genesis/clients/a%3Ab/context", "/api/modules/genesis/clients//context", "/api/modules/genesis/clients/" + "x".repeat(161) + "/context"]) assert.equal(isCanonicalGenesisPrivateRead("GET", target), false, target);
  assert.equal(isCanonicalGenesisPrivateRead("HEAD", path), false);
});

test("production global policy and guarded fixture deny before protected work in either registration order", async () => {
  for (const policyFirst of [true, false]) {
    const app = Fastify(); let reads = 0;
    if (policyFirst) registerHttpPolicy(app);
    const guard = genesisPrivateReadGuard(config);
    app.get(path, { onRequest: guard }, async () => { reads++; return { synthetic: true }; });
    app.get("/api/modules/genesis/clients/:clientId/context", { onRequest: guard }, async () => { reads++; return { synthetic: true }; });
    if (!policyFirst) registerHttpPolicy(app);
    const valid = { origin, authorization: `Bearer ${token()}` };
    const denied = [
      { url: path, headers: {} },
      { url: path, headers: { origin, "x-forwarded-user": "operator@example.test" } },
      { url: path, headers: { ...valid, authorization: "Bearer invalid" } },
      ...[token({ exp: now }), token({ aud: "wrong" }), token({ email: "other@example.test" }), token({ email_verified: false })].map(t => ({ url: path, headers: { origin, authorization: `Bearer ${t}` } })),
      { url: path, headers: { ...valid, origin: "null" } },
      { url: path, headers: { ...valid, origin: "https://evil.example" } },
      { url: path, headers: { authorization: valid.authorization } },
      { url: path + "?x=1", headers: valid },
      { url: "/api/modules/genesis/clients/a%3Ab/context", headers: valid },
      { url: path, method: "HEAD" as const, headers: valid },
      { url: path, method: "OPTIONS" as const, headers: valid },
    ];
    for (const request of denied) {
      const res = await app.inject(request);
      assert.notEqual(res.statusCode, 200, JSON.stringify(request));
      assert.equal(res.headers["access-control-allow-origin"], undefined, JSON.stringify(request));
      assert.equal(String(res.headers["cache-control"]), "private, no-store");
      assert.equal(reads, 0);
    }
    for (const url of [path, "/api/modules/genesis/clients/a:b/context"]) {
      const res = await app.inject({ url, headers: valid });
      assert.equal(res.statusCode, 200, res.body); assert.equal(String(res.headers["cache-control"]), "private, no-store");
      assert.equal(res.headers["access-control-allow-origin"], undefined);
    }
    assert.equal(reads, 2); await app.close();
  }
});

test("malformed and encoded aliases remain inside restricted CORS scope", async () => {
  const aliases = ["/api/modules/%67enesis/clients/%zz/context", "/api/modules/genesis/clients/a/%63ontext", "/api/modules/genesis/%72oster/", "/%61pi/modules/genesis/clients/a/context", "/api/modules/genesis/clients/a%2fb/context"];
  for (const alias of aliases) assert.equal(isGenesisPrivatePath(alias), true, alias);
  assert.equal(isGenesisPrivatePath("/api/modules/genesis/clients/a/reply"), false);
  const app = Fastify(); registerHttpPolicy(app);
  for (const alias of aliases) {
    const res = await app.inject({ method: "OPTIONS", url: alias, headers: { origin: "https://evil.example" } });
    assert.notEqual(res.statusCode, 204); assert.equal(res.headers["access-control-allow-origin"], undefined); assert.equal(String(res.headers["cache-control"]), "private, no-store");
  }
  await app.close();
});

test("empty context ID never receives wildcard CORS, including real socket methods and hook orders", async () => {
  for (const first of [true, false]) {
    const app = Fastify(); let reads = 0;
    if (first) registerHttpPolicy(app);
    app.get("/api/modules/genesis/clients/:clientId/context", { onRequest: genesisPrivateReadGuard(config) }, async () => { reads++; return {}; });
    if (!first) registerHttpPolicy(app);
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    try {
      for (const method of ["GET", "HEAD", "OPTIONS"]) {
        const res = await new Promise<{ status: number; cache: string | undefined; cors: string | undefined }>((resolve, reject) => {
          const req = httpRequest(address, { method, path: "/api/modules/genesis/clients//context", headers: { origin: "https://evil.example" } }, r => { r.resume(); resolve({ status: r.statusCode ?? 0, cache: r.headers["cache-control"], cors: r.headers["access-control-allow-origin"] }); });
          req.on("error", reject); req.end();
        });
        assert.equal(res.status, 404); assert.equal(res.cache, "private, no-store"); assert.equal(res.cors, undefined); assert.equal(reads, 0);
      }
    } finally { await app.close(); }
  }
});

test("empty query delimiter reaches the guard over a real socket", async () => {
  const app = Fastify(); registerHttpPolicy(app); let reads = 0;
  app.get(path, { onRequest: genesisPrivateReadGuard(config) }, async () => { reads++; return {}; });
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  try {
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(address, { method: "GET", path: path + "?", headers: { origin, authorization: `Bearer ${token()}` } }, res => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on("error", reject); req.end();
    });
    assert.equal(status, 404); assert.equal(reads, 0);
  } finally { await app.close(); }
});

test("missing configuration fails closed", async () => {
  assert.equal(configuredPrivateReadAuth({}), undefined);
  assert.deepEqual(configuredPrivateReadAuth({ HOLOCENE_AUTO_GOOGLE_AUDIENCE: "aud", HOLOCENE_AUTO_OPERATOR_EMAIL: "operator@example.test", HOLOCENE_AUTO_OPERATOR_ORIGIN: origin }), { auth: { audience: "aud", operators: ["operator@example.test"] }, origin });
  assert.equal(configuredPrivateReadAuth({ HOLOCENE_AUTO_GOOGLE_AUDIENCE: "aud", HOLOCENE_AUTO_OPERATOR_EMAIL: "operator@example.test", HOLOCENE_AUTO_OPERATOR_ORIGIN: origin + "/" }), undefined);
  const app = Fastify(); registerHttpPolicy(app); let reads = 0;
  app.get(path, { onRequest: genesisPrivateReadGuard(undefined) }, async () => { reads++; });
  const response = await app.inject({ url: path, headers: { origin, authorization: `Bearer ${token()}` } });
  assert.equal(response.statusCode, 403); assert.equal(reads, 0); await app.close();
});
