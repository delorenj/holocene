import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { EventStore } from "./event-store.js";
import { cachedWork } from "./project-activity-work.js";
import { registerHttpPolicy } from "./http-policy.js";
import { createProjectActivity, defaultProjectActivityDeps, registerProjectActivityRoutes, storeEvents, storeSourceRecord, storeWork } from "./project-activity.js";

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
  const deps = { projects: async () => ({ projects: [{ id: "alpha", name: "Alpha", repoPath: "/repos/alpha", indexed: true }, { id: "beta", name: "Beta", repoPath: "/repos/beta", indexed: true }] }), crank: async () => "[]", declaration: async () => ({ commit: "x" }), events: storeEvents(store, observation), work, sourceTarget: work.target, sourceRecord: storeSourceRecord(store), now: () => Date.now() };
  const app = Fastify(); registerProjectActivityRoutes(app, createProjectActivity(deps), auth); registerHttpPolicy(app);
  const path = "/api/modules/project-activity/alpha/source/24h/event-1";
  try {
    const anon = await app.inject({ url: path }); assert.equal(anon.statusCode, 403); assert.equal(anon.headers["access-control-allow-origin"], undefined);
    assert.equal((await app.inject({ url: path, headers: { ...headers, origin: "https://evil.example" } })).statusCode, 403);
    assert.equal((await app.inject({ url: "/api/modules/project-activity/alpha/timeline?window=24h" })).statusCode, 200);
    const ok = await app.inject({ url: path, headers }); assert.equal(ok.statusCode, 200, ok.body);
    const data = ok.json(); assert.deepEqual(Object.keys(data).sort(), ["actor", "at", "basis", "collectedAt", "cursor", "id", "kind", "outcome", "producer", "projectId", "source", "taskKey", "type"].sort());
    assert.equal(data.id, "event-1"); assert.equal(data.projectId, "alpha"); assert.equal(data.producer, "hermes-agent:director");
    assert.doesNotMatch(ok.body, /PRIVATE_|working_directory|tool_args|reply_text/);
    assert.equal((await app.inject({ url: path.replace("alpha", "beta"), headers })).statusCode, 404);
    assert.equal((await app.inject({ url: path.replace("event-1", "missing"), headers })).statusCode, 404);
    store.db.prepare("UPDATE events SET collected_at=? WHERE event_id=?").run(new Date(Date.now() - 180_000).toISOString(), "event-1");
    assert.equal((await app.inject({ url: path, headers })).statusCode, 503, "stale collection fails closed");
    store.db.prepare("UPDATE events SET collected_at=? WHERE event_id=?").run(new Date().toISOString(), "event-1");
    store.setMeta("history_gap", JSON.stringify({ detected_at: new Date(Date.now() - 3600_000).toISOString() }));
    assert.equal((await app.inject({ url: path, headers })).statusCode, 503, "a gap inside the window fails closed");
    store.setMeta("history_gap", JSON.stringify({ detected_at: new Date(Date.now() - 5 * 86400_000).toISOString() }));
    assert.equal((await app.inject({ url: path, headers })).statusCode, 200, "a gap from before the window does not hide it");
    assert.notEqual((await app.inject({ url: path + "?x=1", headers })).statusCode, 200);
    store.db.prepare("DELETE FROM events WHERE event_id=?").run("event-1");
    assert.notEqual((await app.inject({ url: path, headers })).statusCode, 200);
  } finally { await app.close(); store.close(); }
});

test("source refuses registry remaps and answers a shown fact of a sampled, moving window", async () => {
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
  const deps = { projects: async () => ({ projects: projects.map(p => ({ ...p })) }), crank: async () => "[]", declaration: async () => ({ commit: "x" }), events: storeEvents(store, observation), work: async (...args: Parameters<typeof realWork>) => { executions++; return realWork(...args); }, sourceTarget: async (...args: Parameters<typeof realWork.target>) => { entered?.(); await gate; return realWork.target(...args); }, sourceRecord: storeSourceRecord(store), now: () => Date.now() };
  const app = Fastify(); registerProjectActivityRoutes(app, createProjectActivity(deps), auth); registerHttpPolicy(app);
  const path = "/api/modules/project-activity/alpha/source/24h/event-1";
  const request = (url = path) => app.inject({ url, headers });
  try {
    assert.equal((await app.inject({ url: "/api/modules/project-activity/alpha/timeline?window=24h" })).statusCode, 200);
    assert.equal((await request()).statusCode, 200);
    let release!: () => void; gate = new Promise(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const pending = request(); await started;
    projects = [{ id: "alpha", name: "Alpha", repoPath: "/repos/moved", indexed: true }, { id: "beta", name: "Beta", repoPath: "/repos/alpha", indexed: true }];
    release(); assert.notEqual((await pending).statusCode, 200); gate = undefined; entered = undefined;
    assert.notEqual((await request()).statusCode, 200);
    projects = [{ id: "alpha", name: "Alpha", repoPath: "/repos/alpha", indexed: true }, { id: "beta", name: "Beta", repoPath: "/repos/beta", indexed: true }];
    const startCount = executions;
    const results = await Promise.all([request(), request(), request()]);
    assert.ok(results.every(r => r.statusCode === 200)); assert.equal(executions - startCount, 0);
    for (let i = 0; i < 501; i++) ingest(`burst-${i}`, 20_000);
    assert.equal((await request()).statusCode, 200, "new events elsewhere do not refuse a selected fact");
    await new Promise(resolve => setTimeout(resolve, 5100));
    const timeline = await app.inject({ url: "/api/modules/project-activity/alpha/timeline?window=24h" });
    assert.equal(timeline.statusCode, 200); assert.equal(timeline.json().workCapped, true);
    const selected = timeline.json().work[0].id as string;
    assert.equal((await request(path.replace("event-1", selected))).statusCode, 200, "a fact the sampled timeline shows can be inspected");
  } finally { await app.close(); await realWork.close?.(); store.close(); }
});

test("targeted reader isolates the causal component amid unrelated indexed volume", async () => {
  const store = new EventStore(":memory:");
  const projects = [{ id: "alpha", name: "Alpha", repoPath: "/repos/alpha", indexed: true }, { id: "beta", name: "Beta", repoPath: "/repos/beta", indexed: true }];
  for (let i = 0; i < 2001; i++) {
    const envelope = { id: i === 0 ? "target" : `unrelated-${i}`, type: "bloodbank.conversation.turn.completed", time: new Date(Date.now() - 10_000).toISOString(), producer: "fixture", data: { working_directory: i === 0 ? "/repos/alpha" : "/repos/beta" } };
    store.ingest({ stream: "fixture", sequence: i + 1, subject: "fixture", data: new TextEncoder().encode(JSON.stringify(envelope)) });
  }
  const work = storeWork(store, { observation: () => ({ state: "live", catching_up: false, pending: 0 }) });
  try {
    const from = new Date(Date.now() - 3 * 86400_000).toISOString();
    await work(from, Date.now(), projects);
    const result = await work.target(from, Date.now(), projects, "target");
    assert.equal(result.complete, true); assert.equal(result.rows, 1);
    assert.equal(result.facts.length, 1); assert.equal(result.facts[0].projectId, "alpha");
    assert.equal((await work.target(from, Date.now(), projects, "missing")).facts.length, 0);
  } finally { await work.close?.(); store.close(); }
});

test("targeted source reader works through the file-backed reader thread", async () => {
  const dir = mkdtempSync(join(tmpdir(), "holoc133-target-"));
  const store = new EventStore(join(dir, "events.sqlite"));
  const envelope = { id: "thread-target", type: "bloodbank.conversation.turn.completed", time: new Date(Date.now() - 1000).toISOString(), producer: "fixture", data: { working_directory: "/repos/alpha" } };
  store.ingest({ stream: "fixture", sequence: 1, subject: "fixture", data: new TextEncoder().encode(JSON.stringify(envelope)) });
  const work = storeWork(store, { thread: true, scratchBase: dir, observation: () => ({ state: "live", catching_up: false, pending: 0 }) });
  try {
    const from = new Date(Date.now() - 3 * 86400_000).toISOString();
    const projects = [{ id: "alpha", name: "Alpha", repoPath: "/repos/alpha", indexed: true }];
    await work(from, Date.now(), projects);
    const answer = await work.target(from, Date.now(), projects, "thread-target");
    assert.equal(answer.complete, true); assert.equal(answer.rows, 1); assert.equal(answer.facts[0]?.projectId, "alpha");
  } finally { await work.close?.(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("file worker route keeps answering while unrelated events arrive, without summarizing the window", async () => {
  const dir = mkdtempSync(join(tmpdir(), "holoc133-route-")); const store = new EventStore(join(dir, "events.sqlite"));
  let seq = 0;
  const put = (id: string, type: string, data: object, extra: object = {}) => {
    const envelope = { id, type, time: new Date(now - 1000).toISOString(), producer: "hermes-agent:director", source: "fixture", data, ...extra };
    store.ingest({ stream: "fixture", sequence: ++seq, subject: "fixture", data: new TextEncoder().encode(JSON.stringify(envelope)) });
  };
  put("anchor", "bloodbank.agent.invocation.started", { working_directory: "/repos/alpha", invocation_id: "run-alpha" });
  put("child", "bloodbank.agent.tool.completed", { parent_invocation_id: "run-alpha", outcome: "success" }, { causationid: "anchor" });
  for (let i = 0; i < 2001; i++) put(`noise-${i}`, "bloodbank.conversation.turn.completed", { working_directory: "/repos/beta" });
  const projects = [{ id: "alpha", name: "Alpha", repoPath: "/repos/alpha", indexed: true }, { id: "beta", name: "Beta", repoPath: "/repos/beta", indexed: true }];
  const deps = defaultProjectActivityDeps({ projects: async () => ({ projects }), store, collection: () => ({ state: "live", catching_up: false, pending: 0 }) });
  deps.crank = async () => "[]"; deps.declaration = async () => ({ commit: "x" });
  const target = deps.sourceTarget!; const measurements: Awaited<ReturnType<typeof target>>[] = [];
  deps.sourceTarget = async (...args) => { const out = await target(...args); measurements.push(out); return out; };
  const app = Fastify(); registerProjectActivityRoutes(app, createProjectActivity(deps), auth); registerHttpPolicy(app);
  const timeline = "/api/modules/project-activity/alpha/timeline?window=24h", source = "/api/modules/project-activity/alpha/source/24h/child";
  const get = (url: string) => app.inject({ url, headers });
  try {
    assert.equal((await get(timeline)).statusCode, 200);
    assert.equal((await get(source)).statusCode, 200);
    const baseline = measurements.at(-1)!; assert.equal(baseline.rows, 2);
    const simultaneous = await Promise.all([get(source), get(source), get(source)]);
    assert.ok(simultaneous.every(r => r.statusCode === 200));
    for (const result of measurements.slice(-3)) {
      assert.equal(result.rows, 2); assert.equal(result.readerOps.summarize, baseline.readerOps.summarize);
    }
    for (let i = 0; i < 3; i++) {
      put(`extra-${i}`, "bloodbank.conversation.turn.completed", { working_directory: "/repos/beta" });
      const answered = await get(source); assert.equal(answered.statusCode, 200, answered.body);
      assert.equal(measurements.at(-1)!.readerOps.summarize, baseline.readerOps.summarize);
    }
    store.db.prepare("DELETE FROM events WHERE event_id=?").run("anchor");
    assert.notEqual((await get(source)).statusCode, 200);
    await get(timeline); assert.notEqual((await get(source)).statusCode, 200);
  } finally { await app.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("the reader finishes loading while another connection keeps writing, and never rebuilds", async () => {
  const dir = mkdtempSync(join(tmpdir(), "holoc133-live-")); const path = join(dir, "events.sqlite"); const store = new EventStore(path);
  let seq = 0;
  const put = () => { const id = `live-${++seq}`;
    store.ingest({ stream: "fixture", sequence: seq, subject: "fixture", data: new TextEncoder().encode(JSON.stringify({ id, type: "bloodbank.conversation.turn.completed", time: new Date(Date.now() - 1000).toISOString(), producer: "fixture", data: { working_directory: "/repos/alpha" } })) }); };
  for (let i = 0; i < 400; i++) put();
  const reader = new EventStore(path, { readOnly: true });
  const work = cachedWork(reader, { chunk: 20, scratchRoot: dir });
  const projects = [{ id: "alpha", name: "Alpha", repoPath: "/repos/alpha", indexed: true }];
  try {
    work.warm(new Date(Date.now() - 3 * 86400_000).toISOString());
    let steps = 0;
    do { put(); steps++; } while (work.step() && steps < 2000);
    assert.ok(steps < 2000, "the backward read completes on a moving store");
    put();
    const target = work.target({ fromIso: new Date(Date.now() - 3 * 86400_000).toISOString(), nowMs: Date.now(), projects }, "live-1");
    assert.equal(target.complete, true); assert.equal(target.facts[0]?.projectId, "alpha"); assert.equal(work.rebuilds, 0);
  } finally { work.close(); reader.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});
