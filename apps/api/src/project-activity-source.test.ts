import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import Fastify from "fastify";
import { EventStore } from "./event-store.js";
import { registerHttpPolicy } from "./http-policy.js";
import { createProjectActivity, registerProjectActivityRoutes, storeEvents, storeSourceRecord, storeWork } from "./project-activity.js";

const origin = "https://fixture.example";
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = { ...rsa.publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256", use: "sig" };
const now = Date.now();
const enc = (x: unknown) => Buffer.from(JSON.stringify(x)).toString("base64url");
const body = `${enc({ alg: "RS256", kid: "fixture" })}.${enc({ iss: "https://accounts.google.com", aud: "fixture", exp: Math.floor(now / 1000) + 300, iat: Math.floor(now / 1000), email_verified: true, email: "operator@example.test" })}`;
const token = `${body}.${sign("RSA-SHA256", Buffer.from(body), rsa.privateKey).toString("base64url")}`;
const auth = { origin, auth: { audience: "fixture", operators: ["operator@example.test"], keys: async () => ({ keys: [key] }) } };
const headers = { origin, authorization: `Bearer ${token}` };

test("source GET enforces identity, membership, freshness and strict metadata allowlist on real EventStore", async () => {
  const store = new EventStore(":memory:");
  const at = new Date(now - 10_000).toISOString();
  const envelope = { id: "event-1", type: "bloodbank.conversation.turn.completed", time: at, producer: "hermes-agent:director", source: "fixture", data: { working_directory: "/repos/alpha", prompt: "PRIVATE_PROMPT", reply_text: "PRIVATE_REPLY", tool_args: { secret: "PRIVATE_SECRET" }, context: { ticket_key: "TEST-1" } }, extra: "PRIVATE_EXTENSION" };
  store.ingest({ stream: "fixture", sequence: 1, subject: "fixture", data: new TextEncoder().encode(JSON.stringify(envelope)) });
  const observation = () => ({ state: "live", catching_up: false, pending: 0 });
  const work = storeWork(store, { observation });
  const deps = { projects: async () => ({ projects: [{ id: "alpha", name: "Alpha", repoPath: "/repos/alpha", indexed: true }, { id: "beta", name: "Beta", repoPath: "/repos/beta", indexed: true }] }), crank: async () => "[]", declaration: async () => ({ commit: "x" }), events: storeEvents(store, observation), work, sourceRecord: storeSourceRecord(store), collectionCursor: () => store.cursor, now: () => Date.now() };
  const app = Fastify(); registerProjectActivityRoutes(app, createProjectActivity(deps), auth); registerHttpPolicy(app);
  const path = "/api/modules/project-activity/alpha/source/24h/event-1";
  try {
    const anon = await app.inject({ url: path }); assert.equal(anon.statusCode, 403); assert.equal(anon.headers["access-control-allow-origin"], undefined);
    assert.equal((await app.inject({ url: path, headers: { ...headers, origin: "https://evil.example" } })).statusCode, 403);
    const ok = await app.inject({ url: path, headers }); assert.equal(ok.statusCode, 200, ok.body);
    const data = ok.json(); assert.deepEqual(Object.keys(data).sort(), ["actor", "at", "basis", "collectedAt", "cursor", "id", "kind", "outcome", "producer", "projectId", "source", "taskKey", "type"].sort());
    assert.equal(data.id, "event-1"); assert.equal(data.projectId, "alpha"); assert.equal(data.producer, "hermes-agent:director");
    assert.doesNotMatch(ok.body, /PRIVATE_|working_directory|tool_args|reply_text/);
    assert.equal((await app.inject({ url: path.replace("alpha", "beta"), headers })).statusCode, 404);
    assert.equal((await app.inject({ url: path.replace("event-1", "missing"), headers })).statusCode, 404);
    store.db.prepare("UPDATE events SET collected_at=? WHERE event_id=?").run(new Date(Date.now() - 180_000).toISOString(), "event-1");
    assert.equal((await app.inject({ url: path, headers })).statusCode, 503, "stale collection fails closed");
    store.db.prepare("UPDATE events SET collected_at=? WHERE event_id=?").run(new Date().toISOString(), "event-1");
    deps.collectionCursor = () => store.cursor + Math.random();
    assert.equal((await app.inject({ url: path, headers })).statusCode, 503, "changing collection fails closed");
    deps.collectionCursor = () => store.cursor;
    assert.notEqual((await app.inject({ url: path + "?x=1", headers })).statusCode, 200);
    store.db.prepare("DELETE FROM events WHERE event_id=?").run("event-1");
    assert.notEqual((await app.inject({ url: path, headers })).statusCode, 200);
  } finally { await app.close(); store.close(); }
});

test("source refuses registry remaps and sampled windows, coalescing concurrent reads", async () => {
  const store = new EventStore(":memory:");
  const ingest = (id: string, offset = 10_000) => {
    const envelope = { id, type: "bloodbank.conversation.turn.completed", time: new Date(Date.now() - offset).toISOString(), producer: "hermes-agent:director", source: "fixture", data: { working_directory: "/repos/alpha", prompt: "PRIVATE_PROMPT" } };
    store.ingest({ stream: "fixture", sequence: store.cursor + 1, subject: "fixture", data: new TextEncoder().encode(JSON.stringify(envelope)) });
  };
  ingest("event-1");
  const observation = () => ({ state: "live", catching_up: false, pending: 0 });
  const realWork = storeWork(store, { observation });
  let projects = [{ id: "alpha", name: "Alpha", repoPath: "/repos/alpha", indexed: true }, { id: "beta", name: "Beta", repoPath: "/repos/beta", indexed: true }];
  let gate: Promise<void> | undefined, entered: (() => void) | undefined, executions = 0;
  const deps = { projects: async () => ({ projects: projects.map(p => ({ ...p })) }), crank: async () => "[]", declaration: async () => ({ commit: "x" }), events: storeEvents(store, observation), work: async (...args: Parameters<typeof realWork>) => { executions++; entered?.(); await gate; return realWork(...args); }, sourceRecord: storeSourceRecord(store), collectionCursor: () => store.cursor, now: () => Date.now() };
  const app = Fastify(); registerProjectActivityRoutes(app, createProjectActivity(deps), auth); registerHttpPolicy(app);
  const path = "/api/modules/project-activity/alpha/source/24h/event-1";
  const request = (url = path) => app.inject({ url, headers });
  try {
    assert.equal((await request()).statusCode, 200);
    let release!: () => void; gate = new Promise(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const pending = request(); await started;
    projects = [{ id: "alpha", name: "Alpha", repoPath: "/repos/moved", indexed: true }, { id: "beta", name: "Beta", repoPath: "/repos/alpha", indexed: true }];
    release(); assert.notEqual((await pending).statusCode, 200); gate = undefined; entered = undefined;
    assert.equal((await request()).statusCode, 404);
    projects = [{ id: "alpha", name: "Alpha", repoPath: "/repos/alpha", indexed: true }, { id: "beta", name: "Beta", repoPath: "/repos/beta", indexed: true }];
    const startCount = executions;
    const results = await Promise.all([request(), request(), request()]);
    assert.ok(results.every(r => r.statusCode === 200)); assert.equal(executions - startCount, 1);
    for (let i = 0; i < 501; i++) ingest(`burst-${i}`, 20_000);
    const timeline = await app.inject({ url: "/api/modules/project-activity/alpha/timeline?window=24h" });
    assert.equal(timeline.statusCode, 200); assert.equal(timeline.json().workCapped, true);
    const selected = timeline.json().work[0].id as string;
    assert.equal((await request(path.replace("event-1", selected))).statusCode, 503);
  } finally { await app.close(); await realWork.close?.(); store.close(); }
});
