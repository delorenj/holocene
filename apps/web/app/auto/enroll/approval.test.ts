import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { generateKeyPairSync, sign } from "node:crypto";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { approveCode } from "./approval";

test("approval sends only the code and the ephemeral Google ID token", async () => {
  let calls = 0;
  const send: typeof fetch = async (input, init) => {
    calls++;
    assert.equal(input, "/api/auto-enrollment/approve");
    assert.equal(init?.method, "POST");
    assert.equal(init?.cache, "no-store");
    assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer synthetic-id-token");
    assert.deepEqual(JSON.parse(String(init?.body)), { code: "01234567" });
    return Response.json({ status: "approved" });
  };
  assert.equal(await approveCode("01234567", "synthetic-id-token", send), "approved");
  assert.equal(calls, 1);
  assert.equal(await approveCode("123", "synthetic-id-token", send), "invalid");
  assert.equal(await approveCode("01234567", "", send), "sign-in");
  assert.equal(calls, 1);
});

test("denials, ambiguous replies, redirects and network errors never report approval", async () => {
  for (const [status, expected] of [[400, "invalid"], [409, "invalid"], [401, "sign-in"], [403, "sign-in"], [429, "rate-limit"], [503, "unavailable"], [404, "unavailable"], [302, "unavailable"]] as const) {
    assert.equal(await approveCode("01234567", "synthetic-id-token", async () => new Response(null, { status })), expected);
  }
  assert.equal(await approveCode("01234567", "synthetic-id-token", async () => Response.json({ status: "pending" })), "unavailable");
  assert.equal(await approveCode("01234567", "synthetic-id-token", async () => new Response("oops")), "unavailable");
  assert.equal(await approveCode("01234567", "synthetic-id-token", async () => { throw new Error("offline"); }), "unavailable");
});

test("web approval joins actual HOLOC-105 HTTP routes with synthetic signed operator identity", { timeout: 10000 }, async () => {
  const requireApi = createRequire(new URL("../../../../api/package.json", import.meta.url));
  const Fastify = requireApi("fastify");
  const { EnrollmentStore } = requireApi("./src/auto-enrollment-store.ts");
  const { enrollmentTranscript } = requireApi("./src/auto-enrollment-proof.ts");
  const { registerAutoEnrollmentRoutes } = requireApi("./src/auto-enrollment-routes.ts");
  const { registerHttpPolicy } = requireApi("./src/http-policy.ts");
  const app = Fastify();
  let clock = Date.now();
  const store = new EnrollmentStore(":memory:", () => clock);
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...rsa.publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256", use: "sig" };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = (email: string, exp: number) => {
    const now = Math.floor(Date.now() / 1000);
    const data = `${encode({ alg: "RS256", kid: "fixture" })}.${encode({ iss: "https://accounts.google.com", aud: "synthetic-audience", email, email_verified: true, iat: now, exp })}`;
    return `${data}.${sign("RSA-SHA256", Buffer.from(data), rsa.privateKey).toString("base64url")}`;
  };
  const origin = "https://operator.example.test";
  registerHttpPolicy(app);
  await registerAutoEnrollmentRoutes(app, {
    store, issuer: { issue: async () => { throw new Error("unexpected issuance"); } },
    registry: { enroll: async () => { throw new Error("unexpected enrollment"); } },
    operatorOrigin: origin, auth: { audience: "synthetic-audience", operators: ["operator@example.test"], keys: async () => ({ keys: [jwk] }) }
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const now = Math.floor(Date.now() / 1000);
  const operator = token("operator@example.test", now + 600);
  let calls = 0;
  let responseBody: Promise<string> = Promise.resolve("");
  const sender = (requestOrigin: string): typeof fetch => async (input, init) => {
    calls++;
    const response = await fetch(new URL(String(input), base), { ...init, headers: { ...init?.headers, origin: requestOrigin } });
    responseBody = response.clone().text();
    return response;
  };
  const createCode = () => {
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const begin = store.begin(key.publicKey.export({ type: "spki", format: "der" }).toString("base64url"));
    const proof = sign("sha256", enrollmentTranscript("create", begin.request_id, begin.challenge), key.privateKey).toString("base64url");
    return store.confirm(begin.request_id, proof).code;
  };
  try {
    const code = createCode();
    const anonymous = await fetch(`${base}/api/auto-enrollment/approve`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ code }) });
    assert.equal(anonymous.status, 403);
    assert.equal(await approveCode(code, "not-a-jwt", sender(origin)), "sign-in");
    assert.equal(await approveCode(code, token("other@example.test", now + 600), sender(origin)), "sign-in");
    assert.equal(await approveCode(code, token("operator@example.test", now - 1), sender(origin)), "sign-in");
    assert.equal(await approveCode(code, operator, sender("https://wrong.example.test")), "sign-in");
    assert.equal(await approveCode(code, operator, sender(origin)), "approved");
    assert.deepEqual(JSON.parse(await responseBody), { status: "approved" });
    assert.equal(await approveCode(code, operator, sender(origin)), "invalid");
    assert.equal(await approveCode(code === "99999999" ? "00000000" : "99999999", operator, sender(origin)), "invalid");
    const expired = createCode(); clock += 600001;
    assert.equal(await approveCode(expired, operator, sender(origin)), "invalid");
    assert.equal(calls, 8);
  } finally { await app.close(); store.close(); }
});

test("a stalled HTTP response body is aborted and remains unconfirmed, without retry", { timeout: 5000 }, async () => {
  let requests = 0;
  let disconnected = false;
  const server = createServer((_req, res) => {
    requests++;
    res.on("close", () => { disconnected = true; });
    res.writeHead(200, { "content-type": "application/json" });
    res.write('{"status":');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send: typeof fetch = (input, init) => fetch(new URL(String(input), base), init);
  try {
    const start = Date.now();
    assert.equal(await approveCode("01234567", "synthetic-id-token", send, 300), "unavailable");
    assert.ok(Date.now() - start < 3000, "stalled body must not hang");
    assert.equal(requests, 1, "no automatic retry");
    for (let i = 0; i < 20 && !disconnected; i++) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(disconnected, true, "request aborted");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("deadline bounds a sender that never returns headers, even if it ignores abort", { timeout: 3000 }, async () => {
  let calls = 0;
  let signal: AbortSignal | null | undefined;
  const send: typeof fetch = async (_input, init) => { calls++; signal = init?.signal; return new Promise<Response>(() => {}); };
  assert.equal(await approveCode("01234567", "synthetic-id-token", send, 50), "unavailable");
  assert.equal(calls, 1);
  assert.equal(signal?.aborted, true);
});
