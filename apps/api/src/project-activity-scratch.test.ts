import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { EventStore } from "./event-store.js";
import { claimScratch, sweepStaleScratch } from "./project-activity-scratch.js";
import { createProjectActivity, defaultProjectActivityDeps, registerProjectActivityRoutes, storeEvents, storeWork } from "./project-activity.js";

const NOW = Date.now();
const projects = [{ id: "beta", name: "beta", repoPath: "/repos/beta", indexed: true }];
const scratch = () => mkdtempSync(join(tmpdir(), "holoc81-scratch-test-"));
const deadPid = () => { const p = spawnSync(process.execPath, ["-e", ""]).pid!; return p; };
function dir(root: string, name: string, owner?: { pid: number; start?: string | null }, ageMs = 0) {
  const path = join(root, name); mkdirSync(path);
  writeFileSync(join(path, "scalars.sqlite3"), "x");
  if (owner) writeFileSync(join(path, "owner.json"), JSON.stringify(owner));
  if (ageMs) { const t = new Date(Date.now() - ageMs); utimesSync(path, t, t); }
  return path;
}
function fileStore(root: string) {
  const s = new EventStore(join(root, "events.sqlite3"));
  const e = { id: "t1", type: "bloodbank.agent.tool.completed", time: new Date(NOW - 1000).toISOString(), producer: "hermes-agent:director", data: { working_directory: "/repos/beta" } };
  s.ingest({ stream: "PRIVATE_TEST", sequence: 1, subject: e.type, data: Buffer.from(JSON.stringify(e)) });
  return s;
}

test("HOLOC-81 scratch sweep removes only directories no live process owns", () => {
  const root = scratch(), fd: number[] = [];
  try {
    dir(root, "holocene-work-reader-dead", { pid: deadPid() });
    dir(root, "holocene-work-reader-recycled", { pid: process.pid, start: "1" });
    dir(root, "holocene-work-reader-legacy-old", undefined, 3600_000);
    const held = dir(root, "holocene-work-reader-legacy-open", undefined, 3600_000);
    fd.push(openSync(join(held, "scalars.sqlite3"), "r"));
    dir(root, "holocene-work-reader-legacy-young");
    const mine = dir(root, "holocene-work-index-mine", undefined, 3600_000); claimScratch(mine);
    dir(root, "unrelated-cache", undefined, 3600_000);
    assert.deepEqual(sweepStaleScratch(root).sort(), ["holocene-work-reader-dead", "holocene-work-reader-legacy-old", "holocene-work-reader-recycled"]);
    assert.deepEqual(readdirSync(root).sort(), ["holocene-work-index-mine", "holocene-work-reader-legacy-open", "holocene-work-reader-legacy-young", "unrelated-cache"]);
    assert.deepEqual(sweepStaleScratch(root), [], "a second sweep finds nothing");
  } finally { for (const f of fd) closeSync(f); rmSync(root, { recursive: true, force: true }); }
});

test("HOLOC-81 scratch sweep tolerates a missing root", () => {
  assert.deepEqual(sweepStaleScratch(join(tmpdir(), "holoc81-no-such-root")), []);
});

test("HOLOC-81 shutdown: app.close ends the reader thread and removes its scratch index", async () => {
  const root = scratch(), base = join(root, "tmp"); mkdirSync(base);
  const s = fileStore(root), work = storeWork(s, { thread: true, scratchBase: base });
  const app = Fastify();
  registerProjectActivityRoutes(app, createProjectActivity({ projects: async () => ({ projects }), crank: async () => "[]", declaration: async () => ({ commit: "a".repeat(40) }), events: storeEvents(s), work, close: () => work.close!(), now: () => NOW }));
  try {
    let answer = await work(new Date(NOW - 3 * 86400000).toISOString(), NOW, projects);
    while (answer.warming) answer = await work(new Date(NOW - 3 * 86400000).toISOString(), NOW, projects);
    const [reader] = readdirSync(base);
    assert.match(reader, /^holocene-work-reader-/);
    assert.ok(readdirSync(join(base, reader)).some((n) => n.startsWith("holocene-work-index-")), "the worker built its index under the reader directory");
    await app.close();
    assert.deepEqual(readdirSync(base), [], "shutdown left no scratch directory behind");
  } finally { await app.close(); s.close(); rmSync(root, { recursive: true, force: true }); }
});

test("HOLOC-81 startup: default deps sweep stale scratch dirs, and their close removes the new one", async () => {
  const root = scratch(), saved = process.env.TMPDIR; process.env.TMPDIR = root;
  const stale = dir(root, "holocene-work-reader-stale", { pid: deadPid() });
  const live = dir(root, "holocene-work-reader-live", { pid: process.pid, start: undefined });
  claimScratch(live);
  const s = fileStore(root);
  try {
    const deps = defaultProjectActivityDeps({ projects: async () => ({ projects }), store: s });
    assert.equal(existsSync(stale), false, "a dead owner's directory is swept at startup");
    assert.equal(existsSync(live), true, "a live owner's directory is kept");
    const fresh = readdirSync(root).filter((n) => n.startsWith("holocene-work-reader-") && join(root, n) !== live);
    assert.equal(fresh.length, 1, "the warming reader owns one new directory");
    await deps.close!();
    assert.deepEqual(readdirSync(root).filter((n) => n.startsWith("holocene-work-")), ["holocene-work-reader-live"]);
  } finally { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; s.close(); rmSync(root, { recursive: true, force: true }); }
});
