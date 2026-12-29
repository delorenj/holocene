import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { registerEvaluationRoutes } from "./evaluations.js";
import { isEvaluationPrivatePath, registerHttpPolicy } from "./http-policy.js";
import { EventStore } from "./event-store.js";

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const now = 1_800_000_000, origin = "https://operator.example";
const key = { ...rsa.publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256", use: "sig" };
const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const data = `${enc({ alg: "RS256", kid: "fixture" })}.${enc({ iss: "https://accounts.google.com", aud: "fixture", exp: now + 100, iat: now, email_verified: true, email: "operator@example.test" })}`;
const headers = { origin, authorization: `Bearer ${data}.${sign("RSA-SHA256", Buffer.from(data), rsa.privateKey).toString("base64url")}` };
const auth = { origin, auth: { audience: "fixture", operators: ["operator@example.test"], keys: async () => ({ keys: [key] }), now: () => now * 1000 } };
const id = "11111111-1111-4111-8111-111111111111";
const path = `/api/modules/evaluations/private/${id}`;

test("private authorization, alias policy, socket replay and safe failures", async () => {
  const dir = mkdtempSync(join(tmpdir(), "evaluation-test-")), socket = join(dir, "inspector.sock");
  let answer = 200, refusal = "", oversized = false;
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/evaluators") return res.end(JSON.stringify({ evaluators: [], prompt_text: "secret" }));
    if (req.method === "POST") { res.statusCode = answer; return res.end(JSON.stringify(refusal ? { error: refusal } : { assessment: { rationale: "private" }, duplicate: true, published: true })); }
    if (oversized) return res.end(JSON.stringify({ content: "x".repeat(8 * 1024 * 1024) }));
    res.end(JSON.stringify({ model_inputs: [{ request: "private" }] }));
  });
  await new Promise<void>(resolve => server.listen(socket, resolve));
  const oldCandy = process.env.CANDYSTORE_API_URL;
  const candy = createServer((_req, res) => { res.statusCode = 503; res.end(); });
  await new Promise<void>(resolve => candy.listen(0, "127.0.0.1", resolve));
  const address = candy.address(); if (!address || typeof address === "string") throw new Error("bad fixture address");
  process.env.CANDYSTORE_API_URL = `http://127.0.0.1:${address.port}`;
  const app = Fastify(); registerHttpPolicy(app); registerEvaluationRoutes(app, { socketPath: socket, auth });
  try {
    assert.equal((await app.inject({ url: path })).statusCode, 403);
    const detail = await app.inject({ url: path, headers }); assert.equal(detail.statusCode, 200); assert.match(detail.body, /private/); assert.equal(detail.headers["access-control-allow-origin"], undefined);
    for (const alias of ["/%61pi/modules/evaluations/private/" + id, "/api/modules/%65valuations/private/" + id, path + "%2f"]) {
      assert.equal(isEvaluationPrivatePath(alias), true); const res = await app.inject({ url: alias, method: "OPTIONS" }); assert.equal(res.headers["access-control-allow-origin"], undefined);
    }
    const body = { assessment_id: id, revision: 1, bucket_id: null, verdict: "valid", rationale: "private", supersedes: null };
    const result = await app.inject({ method: "POST", url: path + "/assessments", headers, payload: body }); assert.equal(result.statusCode, 200); assert.equal(result.json().duplicate, true);
    assert.equal((await app.inject({ method: "POST", url: path + "/assessments", headers, payload: body })).json().duplicate, true);
    const refused = async () => { const res = await app.inject({ method: "POST", url: path + "/assessments", headers, payload: body }); return [res.statusCode, res.json().error]; };
    answer = 400; refusal = "unknown_revision"; assert.deepEqual(await refused(), [400, "unknown_revision"]);
    refusal = "private words"; assert.deepEqual(await refused(), [400, "invalid_assessment"]);
    answer = 409; assert.deepEqual((await app.inject({ method: "POST", url: path + "/assessments", headers, payload: body })).json(), { error: "assessment_conflict" });
    oversized = true; assert.deepEqual((await app.inject({ url: path, headers })).json(), { error: "inspector_unavailable" });
    assert.equal((await app.inject({ method: "POST", url: path + "/assessments", headers, payload: { ...body, verdict: "bad" } })).statusCode, 400);
    const overview = await app.inject({ url: "/api/modules/evaluations/overview" }); assert.equal(overview.statusCode, 200); assert.doesNotMatch(overview.body, /secret/); assert.ok(overview.json().errors.some((e: { part: string }) => e.part === "list"));
  } finally { await app.close(); await new Promise<void>(resolve => server.close(() => resolve())); await new Promise<void>(resolve => candy.close(() => resolve())); if (oldCandy === undefined) delete process.env.CANDYSTORE_API_URL; else process.env.CANDYSTORE_API_URL = oldCandy; rmSync(dir, { recursive: true, force: true }); }
  const unavailable = Fastify(); registerEvaluationRoutes(unavailable, { socketPath: socket, auth });
  assert.deepEqual((await unavailable.inject({ url: path, headers })).json(), { error: "inspector_unavailable" }); await unavailable.close();
});

test("evaluation prefix replay and private event rejection", () => {
  const store = new EventStore(":memory:");
  try {
    const add = (sequence: number, type: string, data: unknown) => store.ingest({ stream: "test", sequence, subject: "test", data: new TextEncoder().encode(JSON.stringify({ id: String(sequence), type, data })) });
    add(1, "bloodbank.evaluation.run.recorded", { revision: 1 }); add(2, "bloodbank.other", {}); add(3, "bloodbank.evaluation.assessment.recorded", { prompt_text: "private" });
    assert.equal(store.events({ type: "bloodbank.evaluation." }).length, 1); assert.equal(store.events({ type: "bloodbank.evaluation.", after: 1 }).length, 0); assert.equal(store.rejectedCount, 1);
    const run = "bloodbank.evaluation.run.recorded";
    const refused: [string, unknown][] = [[run, { prior_reply: "private" }], [run, { results: [{ bucket_id: "a", answer: "private" }] }], [run, { usage: { note: { text: "private" } } }],
      [run, { reason: "x".repeat(513) }], [run, { reason: { text: "private" } }], [run, "private ".repeat(100)], ["bloodbank.evaluation.other.recorded", {}]];
    refused.forEach(([type, data], i) => add(10 + i, type, data));
    assert.equal(store.rejectedCount, 1 + refused.length); assert.equal(store.events({ type: "bloodbank.evaluation." }).length, 1);
    add(30, run, { evaluator: { id: "a", version: "1" }, taxonomy: null, source: { event_ids: ["x"] }, input: { gaps: ["a_gap"] }, results: [{ bucket_id: "a", probability: .5 }], attempts: [{ latency_ms: 1 }] });
    assert.equal(store.events({ type: "bloodbank.evaluation." }).length, 2);
  } finally { store.close(); }
});
