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
