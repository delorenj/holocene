import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import type { ProjectRecord } from "./hub-model.js";
import { committedDeclaration } from "./products.js";
import { EventStore, type ActivityRow as StoreActivityRow } from "./event-store.js";
import { pruneEvents, DEFAULT_RETENTION } from "./event-retention.js";
import { getProjectActivityProjects, getRegisteredProjects } from "./hub.js";
import { cachedWork, workerWork } from "./project-activity-work.js";
import {
  createProjectActivity,
  defaultCrankReader,
  registerProjectActivityRoutes,
  storeEvents,
  storeWork,
  type EventRead,
  type ProjectActivityDeps
} from "./project-activity.js";

// Adapter and actual-GET coverage for HOLOC-77 phase A. IO is replaced by
// fakes except where the test proves the real bounded executable and the real
// pinned Git declaration reader; no network, no collectors, no mutations.

const T0 = Date.parse("2026-11-28T12:00:00Z");
const project = (id: string, repoPath: string): ProjectRecord => ({ id, name: id, repoPath, indexed: true });

const row = (over: Partial<StoreActivityRow> & { id: string; cursor: number }): StoreActivityRow => ({
  collectedAt: "2026-11-28T11:00:00Z",
  type: "bloodbank.conversation.turn.completed",
  time: "2026-11-28T10:00:00Z",
  ...over
});

type World = {
  projects: ProjectRecord[];
  registryDown?: string;
  crankStdout: string | Error;
  modes: Record<string, string | undefined>;
  declarationsDown?: string;
  rows: StoreActivityRow[];
  capped?: boolean;
  earliestCollectedAt?: string;
  lastEventAt?: string;
  historyGapAt?: string;
};

function setup(over: Partial<World> = {}) {
  const world: World = {
    projects: [project("alpha", "/repos/alpha"), project("beta", "/repos/beta"), project("gamma", "/repos/gamma")],
    crankStdout: "[]",
    modes: {},
    rows: [],
    ...over
  };
  const clock = { t: T0 };
  const deps: ProjectActivityDeps = {
    projects: async () => (world.registryDown ? { projects: [], down: world.registryDown } : { projects: world.projects }),
    crank: async () => {
      if (world.crankStdout instanceof Error) throw world.crankStdout;
      return world.crankStdout;
    },
    declaration: async (p) => {
      if (world.declarationsDown) throw new Error(world.declarationsDown);
      return { raw: world.modes[p.id], commit: "a".repeat(40) };
    },
    events: (_afterIso, limit) => ({
      rows: world.rows.slice(0, limit),
      capped: world.capped ?? false,
      earliestCollectedAt: world.earliestCollectedAt,
      lastEventAt: world.lastEventAt,
      historyGapAt: world.historyGapAt
    }),
    now: () => clock.t
  };
  const app = Fastify();
  registerProjectActivityRoutes(app, createProjectActivity(deps));
  const get = async (url: string) => {
    const response = await app.inject({ method: "GET", url });
    assert.equal(response.statusCode, 200, url);
    return response.json();
  };
  return { app, world, clock, get, deps };
}

const crankBinding = (name: string, over: Record<string, unknown> = {}) => ({ name, enabled: true, alive: true, ...over });

test("registered GET retains quiet/no-PM canonical projects beyond activity union and dates outages", async () => {
  const h = setup();
  const body = await h.get("/api/modules/project-activity/registered");
  assert.deepEqual(body.projects, [{ id: "alpha", name: "alpha" }, { id: "beta", name: "beta" }, { id: "gamma", name: "gamma" }]);
  assert.equal(body.source.state, "ok");
  assert.equal((await h.get("/api/modules/project-activity")).projects.length, 0);
  assert.equal(JSON.stringify(body).includes("/repos"), false);
  h.world.registryDown = "sensitive source failure"; h.clock.t += 6000;
  const stale = await h.get("/api/modules/project-activity/registered");
  assert.equal(stale.source.state, "stale"); assert.equal(stale.source.ageSeconds, 6);
  assert.deepEqual(stale.projects, body.projects);
  h.world.registryDown = undefined; h.clock.t += 6000;
  assert.equal((await h.get("/api/modules/project-activity/registered")).source.state, "ok");
  const timeline = await h.get("/api/modules/project-activity/alpha/timeline");
  assert.deepEqual(timeline.crank, { open: false, bindings: 0 });
  await h.app.close();
});

test("actual GET: the union is work-3d plus open Cranks, sorted by real work desc, unknown last, id tie-break; no PM required", async () => {
  const h = setup({
    rows: [
      row({ id: "w-beta", cursor: 1, time: "2026-11-28T09:00:00Z", cwd: "/repos/beta" }),
      row({ id: "w-alpha", cursor: 2, time: "2026-11-28T10:00:00Z", cwd: "/repos/alpha/apps" }),
      row({ id: "w-old", cursor: 3, time: "2026-11-20T10:00:00Z", cwd: "/repos/alpha" }) // outside 3d
    ],
    crankStdout: JSON.stringify([crankBinding("crank-gamma", { projectSlug: "gamma", projectRoot: "/repos/gamma" })])
  });
  const body = await h.get("/api/modules/project-activity");
  assert.deepEqual(
    body.projects.map((p: { id: string }) => p.id),
    ["alpha", "beta", "gamma"],
    "alpha worked most recently; gamma has no work but an open Crank"
  );
  const alpha = body.projects[0];
  assert.equal(alpha.lastWorkAt, "2026-11-28T10:00:00.000Z", "old facts outside the window do not order the row");
  assert.equal(alpha.crank.open, false);
  const gamma = body.projects[2];
  assert.equal(gamma.lastWorkAt, null);
  assert.equal(gamma.crank.open, true, "Crank presence is its own badge, never a fabricated timestamp");
  assert.equal(gamma.work, undefined);
  assert.equal(body.projects[1].lastWorkAt, "2026-11-28T09:00:00.000Z");
  assert.equal(body.generatedAt, "2026-11-28T12:00:00.000Z");
  assert.equal(body.workWindow.from, "2026-11-25T12:00:00.000Z");
});

test("actual GET: live, dead and disabled bindings resolve distinctly; failures become dated last-good, never a healthy empty", async () => {
  const h = setup({
    crankStdout: JSON.stringify([
      crankBinding("crank-live", { projectSlug: "alpha", projectRoot: "/repos/alpha", lastRuns: [{ startedAt: "2026-11-28T11:55:00Z" }] }),
      crankBinding("crank-dead", { alive: false, projectSlug: "beta" }),
      crankBinding("crank-disabled", { enabled: false, projectSlug: "beta" })
    ])
  });
  const good = await h.get("/api/modules/project-activity");
  const alpha = good.projects.find((p: { id: string }) => p.id === "alpha");
  assert.equal(alpha.crank.open, true);
  assert.equal(alpha.crank.lastCheckAt, "2026-11-28T11:55:00.000Z");
  assert.equal(good.projects.length, 1, "dead/disabled bindings are not open and create no rows");
  assert.equal(good.sources.crank.state, "ok");

  // Source down after a valid snapshot: dated last-good, still open.
  h.clock.t += 6000;
  h.world.crankStdout = new Error("ECONNREFUSED");
  const stale = await h.get("/api/modules/project-activity");
  assert.equal(stale.sources.crank.state, "stale");
  assert.equal(stale.sources.crank.ageSeconds, 6);
  assert.equal(stale.sources.crank.snapshotAt, "2026-11-28T12:00:00.000Z", "last-good snapshot keeps its observation time");
  assert.equal(stale.projects[0].crank.open, true, "an outage does not fabricate a closed Crank");

  // First-read failure is down, never a healthy empty inventory.
  const first = setup({ crankStdout: new Error("missing binary") });
  const down = await first.get("/api/modules/project-activity");
  assert.equal(down.sources.crank.state, "down");
  assert.equal(down.sources.crank.snapshotAt, undefined);
  assert.deepEqual(down.projects, []);
  await first.app.close();

  // Invalid inventory payload rejects instead of silently filtering.
  const malformed = setup({ crankStdout: JSON.stringify([{ name: "x", enabled: "yes", alive: true }]) });
  const invalid = await malformed.get("/api/modules/project-activity");
  assert.equal(invalid.sources.crank.state, "down");
  assert.match(invalid.sources.crank.detail, /invalid/);
  await malformed.app.close();

  // Recovery: the source comes back and the row re-derives from live data.
  h.clock.t += 6000;
  h.world.crankStdout = JSON.stringify([crankBinding("crank-live", { projectSlug: "alpha", projectRoot: "/repos/alpha" })]);
  const recovered = await h.get("/api/modules/project-activity");
  assert.equal(recovered.sources.crank.state, "ok");
  assert.equal(recovered.projects[0].crank.open, true);
});

test("actual GET: registry outage keeps dated last-good rows; a genuinely empty union is a healthy empty list", async () => {
  const h = setup({ rows: [row({ id: "w", cursor: 1, cwd: "/repos/alpha" })] });
  const good = await h.get("/api/modules/project-activity");
  assert.equal(good.sources.registry.state, "ok");
  h.clock.t += 6000;
  h.world.registryDown = "pjangler is not answering";
  const stale = await h.get("/api/modules/project-activity");
  assert.equal(stale.sources.registry.state, "stale");
  assert.equal(stale.sources.registry.ageSeconds, 6);
  assert.deepEqual(stale.projects.map((p: { id: string }) => p.id), ["alpha"], "last-good registry rows survive the outage");
  h.clock.t += 6000;
  h.world.registryDown = undefined;
  h.world.rows = [];
  h.world.projects = [project("alpha", "/repos/alpha")];
  const empty = await h.get("/api/modules/project-activity");
  assert.equal(empty.sources.registry.state, "ok");
  assert.deepEqual(empty.projects, [], "no work and no open Crank is a healthy empty union, not an outage");
});

test("actual GET: the read reveals no private bodies, transcripts, payloads or credential-bearing errors", async () => {
  const h = setup({
    rows: [
      row({
        id: "w",
        cursor: 1,
        cwd: "/repos/alpha",
        producer: "hermes-agent:alpha-pm",
        // @ts-expect-error: a raw envelope must never reach the projection even if present upstream
        payload: { secret: "op://vault/item" }
      })
    ],
    declarationsDown: "op://private buyer@example.com /home/delorenj/secret"
  });
  const body = await h.get("/api/modules/project-activity");
  const serialized = JSON.stringify(body);
  for (const leak of ["reply_text", "result", "payload", "op://", "key_ref", "buyer@example.com", "delorenj"]) {
    assert.ok(!serialized.includes(leak), `leaked ${leak}`);
  }
  assert.equal(body.projects[0].mode.state, "unavailable");
  assert.equal(body.projects[0].mode.reason, "Committed .launch.yaml could not be read.");
  assert.ok(!("repoPath" in body.projects[0]));

  // A failing registry's raw error text is scrubbed before it reaches the payload.
  h.clock.t += 6000;
  h.world.declarationsDown = undefined;
  h.world.registryDown = "op://private buyer@example.com /home/delorenj/secret";
  const scrubbed = await h.get("/api/modules/project-activity");
  const text = JSON.stringify(scrubbed);
  assert.equal(scrubbed.sources.registry.state, "stale");
  for (const leak of ["op://", "buyer@example.com", "delorenj", "/home/"]) {
    assert.ok(!text.includes(leak), `leaked ${leak}`);
  }
  assert.equal(scrubbed.sources.registry.detail, "Project registry unavailable.");
});

test("actual GET: timeline serves the fixed axis, work facts with outcomes, actors, metadata lane and honest coverage", async () => {
  const h = setup({
    rows: [
      row({ id: "t1", cursor: 1, time: "2026-11-28T10:00:00Z", cwd: "/repos/alpha", producer: "hermes-agent:alpha-pm" }),
      row({ id: "t2", cursor: 2, time: "2026-11-28T10:30:00Z", type: "bloodbank.agent.invocation.failed", cwd: "/repos/alpha", outcome: "failed", producer: "hermes-agent:alpha-pm" }),
      row({ id: "t3", cursor: 3, time: "2026-11-28T11:00:00Z", cwd: "/repos/beta" })
    ],
    crankStdout: JSON.stringify([crankBinding("crank-alpha", { projectSlug: "alpha", lastRuns: [{ startedAt: "2026-11-28T11:55:00Z" }] })]),
    earliestCollectedAt: "2026-11-27T13:00:00Z",
    lastEventAt: "2026-11-28T11:59:00Z"
  });
  const body = await h.get("/api/modules/project-activity/alpha/timeline?window=24h");
  assert.equal(body.project.id, "alpha");
  assert.equal(body.project.href, "/projects/alpha");
  assert.equal(body.axis.from, "2026-11-27T12:00:00.000Z");
  assert.equal(body.axis.to, "2026-11-28T12:00:00.000Z");
  assert.deepEqual(
    body.work.map((f: { id: string }) => f.id),
    ["t1", "t2"],
    "beta's fact is not alpha's"
  );
  assert.equal(body.work[1].outcome, "failed", "explicit failure, distinct from quiet");
  assert.equal(body.work[0].basis, "path");
  assert.equal(body.work[0].cwd, undefined, "absolute evidence paths are internal only");
  assert.deepEqual(body.actors, [{ actor: "alpha-pm", facts: 2, lastAt: "2026-11-28T10:30:00.000Z" }]);
  assert.deepEqual(body.metadata.map((m: { kind: string }) => m.kind), ["crank-check", "crank-open"]);
  assert.equal(body.coverage.state, "incomplete", "retention begins after the window start");
  assert.match(body.coverage.detail, /unobserved, not quiet/);
  assert.equal(body.coverage.earliestCollectedAt, "2026-11-27T13:00:00Z", "source timestamps pass through unrewritten");
  assert.equal(body.lastWorkAt, "2026-11-28T10:30:00.000Z");
  assert.ok(!JSON.stringify(body).includes("reply_text"));

  const t1h = await h.get("/api/modules/project-activity/alpha/timeline?window=1h");
  assert.deepEqual(t1h.work, [], "both facts are outside 1h; quiet under observed coverage is not fabricated work");
  assert.equal(t1h.coverage.state, "incomplete", "display controls cannot establish collection continuity");
  assert.equal(t1h.axis.from, "2026-11-28T11:00:00.000Z");
});

test("actual GET: timeline validates identity and windows without guessing into another project", async () => {
  const h = setup();
  const badWindow = await h.app.inject({ method: "GET", url: "/api/modules/project-activity/alpha/timeline?window=1d" });
  assert.equal(badWindow.statusCode, 400);
  assert.match(badWindow.json().error, /1h, 24h or 3d/);
  const doubleEncoded = await h.app.inject({ method: "GET", url: "/api/modules/project-activity/%2525admin/timeline" });
  assert.equal(doubleEncoded.statusCode, 400);
  const unknown = await h.app.inject({ method: "GET", url: "/api/modules/project-activity/ghost/timeline" });
  assert.equal(unknown.statusCode, 404);
  assert.match(unknown.json().error, /ghost/);
  const dup = setup({ projects: [project("alpha", "/repos/a"), project("alpha", "/repos/b")] });
  const conflict = await dup.app.inject({ method: "GET", url: "/api/modules/project-activity/alpha/timeline" });
  assert.equal(conflict.statusCode, 409);
  await dup.app.close();
  const noStore = await h.app.inject({ method: "GET", url: "/api/modules/project-activity" });
  assert.equal(noStore.headers["cache-control"], "no-store");
  assert.equal((await h.app.inject({ method: "POST", url: "/api/modules/project-activity" })).statusCode, 404, "no write endpoint");
  assert.equal((await h.app.inject({ method: "POST", url: "/api/modules/project-activity/alpha/timeline" })).statusCode, 404);
});

test("actual GET: capped reads and collection gaps are coverage, never empty-quiet", async () => {
  const h = setup({ capped: true, historyGapAt: "2026-11-27T21:00:00Z", rows: [] });
  const list = await h.get("/api/modules/project-activity");
  assert.equal(list.coverage.capped, true);
  assert.equal(list.coverage.historyGapAt, "2026-11-27T21:00:00Z");
  assert.equal(list.sources.events.state, "stale");
  const timeline = await h.get("/api/modules/project-activity/alpha/timeline");
  assert.equal(timeline.coverage.state, "incomplete");
  assert.equal(timeline.coverage.capped, true);
  assert.match(timeline.coverage.detail, /row cap|collection gap/);
});

test("bounded executable: the default crank reader calls pj with exactly the supported read-only argv and enforces timeout", async () => {
  const root = await mkdtemp(join(tmpdir(), "holoc77-crank-"));
  const log = join(root, "argv.log");
  const bin = join(root, "pj");
  try {
    await writeFile(
      bin,
      `#!/bin/sh\nprintf '%s\\n' "$@" >> "${log}"\nprintf '%s' '[{"name":"b","enabled":true,"alive":true,"projectSlug":"alpha"}]'\n`,
      "utf8"
    );
    await chmod(bin, 0o755);
    const out = await defaultCrankReader(bin)();
    assert.deepEqual(JSON.parse(out), [{ name: "b", enabled: true, alive: true, projectSlug: "alpha" }]);
    assert.deepEqual((await readFile(log, "utf8")).trim().split("\n"), ["crank", "list", "--all", "--json"], "only the supported read-only argv");
    // A sleepy binary proves the bounded timeout; the reader exposes no mutation verbs at all.
    const sleepy = join(root, "pj-sleep");
    await writeFile(sleepy, "#!/bin/sh\nsleep 30\n", "utf8");
    await chmod(sleepy, 0o755);
    let error: unknown;
    try {
      await defaultCrankReader(sleepy)();
    } catch (e) {
      error = e;
    }
    assert.ok(error, "a hanging inventory read must fail bounded, not hang the request");
    const e = error as { killed?: boolean; signal?: string; code?: unknown; message?: string };
    assert.ok(e.killed === true || e.code === "ETIMEDOUT" || /timed out|SIGTERM/i.test(e.message ?? ""), `unexpected error: ${e.message}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("actual GET: mode renders from the real pinned committed declaration; matrix, absence, dirty worktree and replacement refs", async () => {
  const root = await mkdtemp(join(tmpdir(), "holoc77-mode-"));
  const repo = join(root, "alpha");
  const neighbor = join(root, "beta");
  const gitAt = (path: string, ...args: string[]) => execFileSync("git", ["-C", path, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  try {
    for (const [path, raw] of [[repo, "mode: launch\n"], [neighbor, "mode: steady\n"]] as const) {
      await mkdir(path);
      gitAt(path, "init");
      gitAt(path, "config", "user.email", "fixture@example.invalid");
      gitAt(path, "config", "user.name", "Fixture");
      await writeFile(join(path, ".launch.yaml"), raw);
      gitAt(path, "add", ".launch.yaml");
      gitAt(path, "commit", "-m", "fixture");
    }
    const world = setup({
      projects: [project("alpha", repo), project("beta", neighbor)],
      rows: [row({ id: "a", cursor: 1, cwd: repo }), row({ id: "b", cursor: 2, cwd: neighbor, time: "2026-11-28T11:00:00Z" })]
    });
    world.deps.declaration = committedDeclaration;
    const declared = await world.get("/api/modules/project-activity");
    const rowFor = (body: { projects: Array<{ id: string; mode: { state: string; mode?: string; provenance?: string; legacyAlias?: string; reason?: string } }> }, id: string) => {
      const found = body.projects.find((p) => p.id === id);
      assert.ok(found, `row for ${id}`);
      return found!;
    };
    assert.deepEqual(
      { mode: rowFor(declared, "alpha").mode.mode, provenance: rowFor(declared, "alpha").mode.provenance },
      { mode: "launch", provenance: "declared" }
    );
    assert.deepEqual(
      { mode: rowFor(declared, "beta").mode.mode, alias: rowFor(declared, "beta").mode.legacyAlias },
      { mode: "develop", alias: "steady" },
      "legacy steady renders Develop with explicit provenance"
    );
    // A dirty worktree cannot move the committed mode.
    await writeFile(join(repo, ".launch.yaml"), "mode: live\n");
    world.clock.t += 6000;
    const dirty = await world.get("/api/modules/project-activity");
    assert.equal(dirty.projects.find((p: { id: string }) => p.id === "alpha").mode.mode, "launch");

    // Non-string modes are unavailable for the invalid repo and never reclassify the neighbor.
    for (const raw of ["mode: LIVE\n", "mode: ' live'\n", "mode: 'live '\n", "mode: [launch]\n", "mode: {value: live}\n", "mode: null\n", "mode: 123\n", "mode: true\n", "mode: ''\n"]) {
      await writeFile(join(repo, ".launch.yaml"), raw);
      gitAt(repo, "add", ".launch.yaml");
      gitAt(repo, "commit", "-m", "invalid mode");
      world.clock.t += 6000;
      const body = await world.get("/api/modules/project-activity");
      const alpha = body.projects.find((p: { id: string }) => p.id === "alpha");
      assert.equal(alpha.mode.state, "unavailable", raw);
      assert.match(alpha.mode.reason, /missing or unknown mode/, raw);
      const beta = body.projects.find((p: { id: string }) => p.id === "beta");
      assert.equal(beta.mode.mode, "develop", `neighbor isolated for ${raw.trim()}`);
    }
    await world.app.close();

    // Confirmed absence at a valid commit is Develop/default; replacement refs cannot rewrite it.
    gitAt(repo, "rm", "--cached", ".launch.yaml");
    gitAt(repo, "commit", "-m", "remove declaration");
    const absentCommit = gitAt(repo, "rev-parse", "HEAD");
    const tree = gitAt(repo, "write-tree");
    const replacement = gitAt(repo, "commit-tree", tree, "-p", "HEAD", "-m", "replacement");
    gitAt(repo, "replace", absentCommit, replacement);
    const fresh = setup({
      projects: [project("alpha", repo)],
      rows: [row({ id: "a", cursor: 1, cwd: repo })]
    });
    fresh.deps.declaration = committedDeclaration;
    const body = await fresh.get("/api/modules/project-activity");
    const alpha = body.projects[0];
    assert.equal(alpha.mode.state, "ok");
    assert.equal(alpha.mode.mode, "develop");
    assert.equal(alpha.mode.provenance, "default", "confirmed absence is the default, provenance distinct from declared");
    assert.equal(alpha.mode.commit, absentCommit);
    await fresh.app.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("actual GET: attribution ambiguity is flagged and never spread; replay and future facts are coverage", async () => {
  const h = setup({
    rows: [
      row({ id: "real", cursor: 1, cwd: "/repos/alpha" }),
      row({ id: "real", cursor: 2, time: "2026-11-28T10:01:00Z", cwd: "/repos/alpha" }),
      row({ id: "future", cursor: 3, time: "2026-11-28T13:00:00Z", cwd: "/repos/alpha" }),
      row({ id: "lone", cursor: 4, producer: "hermes-agent:unbound-director", correlationId: "solo" })
    ]
  });
  const body = await h.get("/api/modules/project-activity");
  assert.deepEqual(body.projects.map((p: { id: string }) => p.id), ["alpha"]);
  assert.equal(body.coverage.duplicates, 1);
  assert.equal(body.coverage.rejectedFutureTime, 1);
  assert.equal(body.coverage.unattributed.total, 1);
  assert.equal(body.coverage.unattributed.sample[0].actor, "unbound-director");
  assert.match(body.coverage.unattributed.sample[0].reason, /no verified path/);
  const unboundWork = body.unbound.find((u: { source: string }) => u.source === "work");
  assert.equal(unboundWork.name, "unbound-director", "flagged identity is visible, never fanned across projects");
});

// Review regressions: actual shared store + actual routes (never server.ts).
let sequence = 0;
function seed(store: EventStore, env: Record<string, unknown>, collected = String(env.time)) {
  const event: Record<string, unknown> = { type: "bloodbank.conversation.turn.completed", producer: "hermes-agent:director", ...env };
  store.ingest({ stream: "PRIVATE_TEST", sequence: ++sequence, subject: String(event.type), data: Buffer.from(JSON.stringify(event)) });
  store.db.prepare("UPDATE events SET collected_at=? WHERE event_id=?").run(collected, String(event.id));
}
function realHarness(store: EventStore, over: Partial<ProjectActivityDeps> = {}) {
  const clock = { t: T0 };
  const deps: ProjectActivityDeps = {
    projects: async () => ({ projects: [project("alpha", "/repos/alpha"), project("beta", "/repos/beta")] }),
    crank: async () => "[]", declaration: async () => ({ commit: "a".repeat(40) }),
    events: storeEvents(store), work: over.events ? undefined : storeWork(store), now: () => clock.t, ...over
  };
  const app = Fastify();
  registerProjectActivityRoutes(app, createProjectActivity(deps));
  const response = (url = "/api/modules/project-activity") => app.inject({ method: "GET", url });
  const get = async (url?: string) => { const r = await response(url); assert.equal(r.statusCode, 200, r.body); return r.json(); };
  return { app, deps, clock, get, response };
}

test("review Q2: inclusive singleton/boundary/no-match EventStore reads survive the GET adapter", async () => {
  const s = new EventStore(":memory:");
  seed(s, { id: "at-boundary", time: "2026-11-25T12:00:00.000Z", data: { working_directory: "/repos/alpha" } });
  const h = realHarness(s);
  try {
    assert.equal(storeEvents(s)("2026-11-25T12:00:00.000Z", 20).rows.length, 1);
    assert.equal(storeEvents(s)("2026-11-25T12:00:00.001Z", 20).rows.length, 0);
    assert.equal((await h.get()).projects[0].lastWorkAt, "2026-11-25T12:00:00.000Z");
    assert.deepEqual((await h.get("/api/modules/project-activity/alpha/timeline?window=3d")).work.map((f: { id: string }) => f.id), ["at-boundary"]);
  } finally { await h.app.close(); s.close(); }
  const empty = new EventStore(":memory:");
  assert.equal(storeEvents(empty)("2026-11-25T12:00:00Z", 20).rows.length, 0); empty.close();
});

test("review Q3/Q9: exact invocation anchors win over overlapping session work and display windows", async () => {
  const s = new EventStore(":memory:");
  seed(s, { id: "a-start", type: "bloodbank.agent.invocation.started", time: "2026-11-28T10:00:00Z", correlationid: "director-session", data: { working_directory: "/repos/alpha", invocation_id: "invoke-a" } });
  seed(s, { id: "b-start", type: "bloodbank.agent.invocation.started", time: "2026-11-28T10:05:00Z", correlationid: "director-session", data: { working_directory: "/repos/beta", invocation_id: "invoke-b" } });
  seed(s, { id: "a-end", type: "bloodbank.agent.invocation.completed", time: "2026-11-28T11:30:00Z", correlationid: "director-session", data: { invocation_id: "invoke-a" } });
  const h = realHarness(s);
  try {
    for (const window of ["1h", "24h", "3d"]) {
      const t = await h.get(`/api/modules/project-activity/alpha/timeline?window=${window}`);
      assert.equal(t.lastWorkAt, "2026-11-28T11:30:00.000Z");
      assert.ok(t.work.some((f: { id: string; basis: string }) => f.id === "a-end" && f.basis === "causal"));
    }
    const beta = await h.get("/api/modules/project-activity/beta/timeline");
    assert.ok(!beta.work.some((f: { id: string }) => f.id === "a-end"));
  } finally { await h.app.close(); s.close(); }
});

test("review Q3: missing session, unknown path, explicit missing cause and ended session never borrow stale ownership", async () => {
  const s = new EventStore(":memory:");
  const facts = [
    { id: "a", time: "2026-11-28T09:00:00Z", data: { working_directory: "/repos/alpha" } },
    { id: "no-session", time: "2026-11-28T09:01:00Z", data: {} },
    { id: "b", time: "2026-11-28T09:02:00Z", correlationid: "s", data: { working_directory: "/repos/alpha" } },
    { id: "outside", time: "2026-11-28T09:03:00Z", correlationid: "s", data: { working_directory: "/unregistered" } },
    { id: "after-outside", time: "2026-11-28T09:04:00Z", correlationid: "s", data: {} },
    { id: "c", time: "2026-11-28T09:05:00Z", correlationid: "s", data: { working_directory: "/repos/alpha" } },
    { id: "unknown-cause", time: "2026-11-28T09:06:00Z", correlationid: "s", data: { invocation_id: "not-observed" } },
    { id: "end", type: "bloodbank.agent.session.ended", time: "2026-11-28T09:07:00Z", correlationid: "s", data: {} },
    { id: "after-end", time: "2026-11-28T09:08:00Z", correlationid: "s", data: {} }
  ];
  for (const f of facts) seed(s, f);
  const h = realHarness(s);
  try {
    const t = await h.get("/api/modules/project-activity/alpha/timeline");
    for (const id of ["no-session", "outside", "after-outside", "unknown-cause", "after-end"]) assert.ok(!t.work.some((f: { id: string }) => f.id === id), id);
    assert.equal((await h.get()).coverage.unattributed.total, 5);
  } finally { await h.app.close(); s.close(); }
});

test("review Q4: gateway canonical context, exact turn/command/causation and repo changes are scalar work evidence", async () => {
  const s = new EventStore(":memory:");
  // Source-contract-shaped quartet: gateway turn events omit cwd/context;
  // invocation events carry context.repo and all four share command/turn ids.
  const data = { command_id: "cmd", turn_id: "cmd" };
  seed(s, { id: "turn-start", type: "bloodbank.conversation.turn.started", time: "2026-11-28T11:00:00Z", data: { ...data, prompt_text: "PRIVATE PROMPT" } });
  seed(s, { id: "invoke-start", type: "bloodbank.agent.invocation.started", time: "2026-11-28T11:00:00Z", causationid: "turn-start", data: { ...data, invocation_id: "cmd", context: { repo: "alpha", ticket_key: "A-1" } } });
  seed(s, { id: "invoke-end", type: "bloodbank.agent.invocation.completed", time: "2026-11-28T11:10:00Z", causationid: "invoke-start", data: { ...data, invocation_id: "cmd", context: { repo: "alpha", ticket_key: "A-1" } } });
  seed(s, { id: "turn-end", type: "bloodbank.conversation.turn.completed", time: "2026-11-28T11:10:00Z", causationid: "invoke-end", data });
  seed(s, { id: "task", type: "bloodbank.repo.task.completed", time: "2026-11-28T11:15:00Z", data: { repo: "alpha", task_id: "11111111-1111-4111-8111-111111111111", ticket_key: "A-1", title: "PRIVATE TITLE" } });
  seed(s, { id: "conflicting-identities", type: "bloodbank.repo.task.completed", time: "2026-11-28T11:20:00Z", data: { context: { repo: "alpha" }, repo: "beta", title: "PRIVATE CONFLICT" } });
  const h = realHarness(s, { boardUrl: () => "https://plane.example/33god/projects/board/issues/" });
  try {
    const t = await h.get("/api/modules/project-activity/alpha/timeline");
    assert.equal(t.work.length, 5);
    assert.equal(t.work.find((f: { id: string }) => f.id === "task").kind, "change");
    assert.equal(t.work.find((f: { id: string }) => f.id === "invoke-start").basis, "canonical");
    assert.equal(t.workLinks[0].key, "A-1");
    assert.ok(!JSON.stringify(t).includes("PRIVATE"));
    assert.ok(!JSON.stringify(t).includes("/repos/"));
    assert.ok(!("projectId" in s.activity(0, ["bloodbank.agent.invocation.started"])[0]), "legacy activity shape is unchanged");
  } finally { await h.app.close(); s.close(); }
});

test("review Q5: empty, stale, disconnected, catch-up and per-type retention are never observed-quiet", async () => {
  for (const observation of [undefined, { state: "stopped", pending: 0 }, { state: "live", pending: 2, catching_up: true }, { state: "live", pending: 0 }]) {
    const s = new EventStore(":memory:");
    const h = realHarness(s, { events: storeEvents(s, observation ? () => observation : undefined) });
    try {
      let t = await h.get("/api/modules/project-activity/alpha/timeline");
      assert.equal(t.coverage.state, "incomplete");
      assert.notEqual((await h.get()).sources.events.state, "ok");
      seed(s, { id: "old", type: "bloodbank.repo.task.completed", time: "2026-11-20T12:00:00Z", data: { repo: "alpha" } });
      h.clock.t += 6000;
      t = await h.get("/api/modules/project-activity/alpha/timeline");
      assert.equal(t.coverage.state, "incomplete");
      assert.equal(t.coverage.intervals[0].state, "unobserved");
      assert.notEqual((await h.get()).sources.events.state, "ok");
    } finally { await h.app.close(); s.close(); }
  }
  const s = new EventStore(":memory:");
  seed(s, { id: "durable", type: "bloodbank.repo.task.completed", time: "2026-11-20T12:00:00Z", data: { repo: "alpha" } });
  seed(s, { id: "tool-pruned", type: "bloodbank.agent.tool.completed", time: "2026-11-26T12:00:00Z", data: { working_directory: "/repos/alpha" } });
  const pruned = await pruneEvents(s, { ...DEFAULT_RETENTION, telemetryDays: 1 }, { now: T0, yieldBetweenBatches: false });
  assert.equal(pruned.telemetry, 1);
  const h = realHarness(s);
  try {
    const t = await h.get("/api/modules/project-activity/alpha/timeline?window=3d");
    assert.deepEqual(t.work, []); assert.equal(t.coverage.state, "incomplete");
    assert.equal(t.coverage.retention.length, 14, "bounds are per vocabulary type, not any-type oldest row");
  } finally { await h.app.close(); s.close(); }
});

test("review Q6: Hermes-shaped health NO_REPLY turn and children are excluded without exposing bodies", async () => {
  const s = new EventStore(":memory:");
  seed(s, { id: "health-start", type: "bloodbank.conversation.turn.started", time: "2026-11-28T11:00:00Z", correlationid: "health-session", data: { working_directory: "/repos/alpha", turn_id: "health-turn", prompt_text: "PRIVATE routine health only" } });
  seed(s, { id: "health-tool", type: "bloodbank.agent.tool.completed", time: "2026-11-28T11:01:00Z", correlationid: "health-session", data: { working_directory: "/repos/alpha", invocation_id: "health-session", tool_call_id: "health-tool", arguments: { command: "PRIVATE health command" }, result: "PRIVATE" } });
  seed(s, { id: "health-end", type: "bloodbank.conversation.turn.completed", time: "2026-11-28T11:02:00Z", correlationid: "health-session", data: { working_directory: "/repos/alpha", turn_id: "health-turn", reply_text: "NO_REPLY", payload: { platform: "cron", final_response: "NO_REPLY" } } });
  seed(s, { id: "real-work", time: "2026-11-28T11:10:00Z", correlationid: "health-session", data: { working_directory: "/repos/alpha" } });
  const h = realHarness(s);
  try {
    const t = await h.get("/api/modules/project-activity/alpha/timeline");
    assert.deepEqual(t.work.map((f: { id: string }) => f.id), ["real-work"]);
    assert.equal(t.coverage.ignoredRoutine, 3);
    assert.ok(!JSON.stringify(t).includes("PRIVATE"));
  } finally { await h.app.close(); s.close(); }
});

test("review Q7/Q8: mixed concurrent routes share executable reads; stale presence keeps original timestamp and failure sources", async () => {
  const root = await mkdtemp(join(tmpdir(), "holoc77-mixed-"));
  const bin = join(root, "pj"); const log = join(root, "calls");
  const s = new EventStore(":memory:");
  await writeFile(bin, `#!/bin/sh\nprintf x >> '${log}'\nsleep 0.1\nprintf '%s' '[{"name":"b","enabled":true,"alive":true,"projectSlug":"alpha"}]'\n`); await chmod(bin, 0o700);
  let broken = false;
  const reader = defaultCrankReader(bin);
  const h = realHarness(s, {
    crank: () => { if (broken) throw new Error("Bearer PRIVATE_CREDENTIAL"); return reader(); },
    projects: async () => broken ? { projects: [], down: "Bearer PRIVATE_CREDENTIAL" } : { projects: [project("alpha", "/repos/alpha")] }
  });
  try {
    await Promise.all(Array.from({ length: 16 }, (_, i) => h.get(i % 2 ? "/api/modules/project-activity/alpha/timeline?window=1h" : undefined)));
    assert.equal(await readFile(log, "utf8"), "x", "one executable for all list/detail/window fanout");
    broken = true; h.clock.t += 3600000;
    const t = await h.get("/api/modules/project-activity/alpha/timeline?window=3d");
    assert.equal(t.sources.registry.state, "stale"); assert.equal(t.sources.crank.state, "stale");
    assert.equal(t.sources.crank.ageSeconds, 3600);
    assert.equal(t.metadata.find((m: { kind: string }) => m.kind === "crank-open").at, "2026-11-28T12:00:00.000Z");
    assert.ok(!JSON.stringify(t).includes("PRIVATE_CREDENTIAL"));
    broken = false; h.clock.t += 6000;
    assert.equal((await h.get()).sources.crank.state, "ok");
    assert.equal(await readFile(log, "utf8"), "xx");
  } finally { await h.app.close(); s.close(); await rm(root, { recursive: true, force: true }); }
});

test("review concurrency: declarations coalesce per project and are globally bounded across list/detail", async () => {
  const s = new EventStore(":memory:");
  const projects = Array.from({ length: 12 }, (_, i) => project(`p${i}`, `/repos/p${i}`));
  for (const p of projects) seed(s, { id: p.id, time: "2026-11-28T11:00:00Z", data: { working_directory: p.repoPath } });
  let active = 0, max = 0, calls = 0;
  const h = realHarness(s, {
    projects: async () => ({ projects }),
    declaration: async () => {
      calls++; active++; max = Math.max(max, active);
      await new Promise((resolve) => setTimeout(resolve, 10)); active--;
      return { commit: "a".repeat(40) };
    }
  });
  try {
    await Promise.all([h.get(), ...projects.flatMap((p) => [h.get(`/api/modules/project-activity/${p.id}/timeline`), h.get(`/api/modules/project-activity/${p.id}/timeline?window=1h`)])]);
    assert.equal(calls, projects.length);
    assert.ok(max <= 4, `maximum declaration concurrency ${max}`);
  } finally { await h.app.close(); s.close(); }
});

test("review concurrency: a slow declaration stays single-flight beyond cache TTL", async () => {
  const s = new EventStore(":memory:");
  let entered!: () => void, release!: () => void, calls = 0;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const h = realHarness(s, { declaration: async () => { calls++; entered(); await gate; return { commit: "a".repeat(40) }; } });
  try {
    const first = h.get("/api/modules/project-activity/alpha/timeline");
    await started;
    h.clock.t += 6000;
    const second = h.get("/api/modules/project-activity/alpha/timeline?window=1h");
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(calls, 1);
    release(); await Promise.all([first, second]);
  } finally { release(); await h.app.close(); s.close(); }
});

test("review Q1: real executable stderr and all adapter failures have fixed classified response messages", async () => {
  const root = await mkdtemp(join(tmpdir(), "holoc77-private-error-")); const bin = join(root, "pj");
  await writeFile(bin, "#!/bin/sh\nprintf '%s' 'Authorization: Bearer PRIVATE_SENTINEL password=PRIVATE_BODY' >&2\nexit 1\n"); await chmod(bin, 0o700);
  const s = new EventStore(":memory:");
  const h = realHarness(s, { crank: defaultCrankReader(bin), events: () => { throw new Error("Authorization: Bearer PRIVATE_SENTINEL"); } });
  try {
    const list = await h.get(); const t = await h.get("/api/modules/project-activity/alpha/timeline");
    assert.equal(list.sources.crank.detail, "Crank inventory unavailable.");
    assert.equal(t.coverage.state, "unavailable");
    assert.ok(!JSON.stringify([list, t]).includes("PRIVATE"));
  } finally { await h.app.close(); s.close(); await rm(root, { recursive: true, force: true }); }
});

test("review Q10/F9: dot segments normalize to registry roots; lossless registry claims flag duplicate identity without changing legacy reader", async () => {
  const s = new EventStore(":memory:");
  seed(s, { id: "dot", time: "2026-11-28T11:00:00Z", data: { working_directory: "/repos/alpha/../beta" } });
  const h = realHarness(s);
  try { assert.deepEqual((await h.get()).projects.map((p: { id: string }) => p.id), ["beta"]); }
  finally { await h.app.close(); s.close(); }
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ projects: { one: { project_id: "alpha", repo_path: "/repos/alpha" }, two: { project_id: "alpha", repo_path: "/repos/beta" } } }));
  const empty = new EventStore(":memory:");
  const conflicting = realHarness(empty, { projects: getProjectActivityProjects });
  try {
    assert.equal((await getProjectActivityProjects()).projects.length, 2);
    assert.equal((await getRegisteredProjects()).projects.length, 1, "legacy Products/hub behavior unchanged");
    const list = await conflicting.get();
    assert.equal(list.sources.registry.state, "down"); assert.equal(list.unbound[0].source, "registry"); assert.deepEqual(list.projects, []);
    assert.equal((await conflicting.response("/api/modules/project-activity/alpha/timeline")).statusCode, 409);
  } finally { globalThis.fetch = original; await conflicting.app.close(); empty.close(); }
  const unavailable = new EventStore(":memory:");
  const down = realHarness(unavailable, { projects: async () => ({ projects: [], down: "private" }) });
  assert.equal((await down.response("/api/modules/project-activity/alpha/timeline")).statusCode, 503); await down.app.close(); unavailable.close();
});

// Fields follow the validated gateway quartet preserved by the independent
// re-review. Private bodies stay fixture data, never classification evidence.
function gatewayFacts(n: string, repo?: string, reason?: string, ticket?: string) {
  const common = { command_id: `command-${n}`, turn_id: "turn:0", thread_id: `thread-${n}` };
  const context = { ...(repo ? { repo } : {}), ...(reason ? { reason } : {}), ...(ticket ? { ticket_id: ticket, ticket_key: "A-12" } : {}) };
  const base = { producer: "hermes-agent:worker", correlationid: `session-${n}` };
  return [
    { ...base, id: `${n}-turn-start`, type: "bloodbank.conversation.turn.started", time: "2026-11-28T11:00:00Z", data: { ...common, prompt_text: "PRIVATE_PROMPT" } },
    { ...base, id: `${n}-start`, type: "bloodbank.agent.invocation.started", time: "2026-11-28T11:00:00Z", causationid: `${n}-turn-start`, data: { ...common, invocation_id: `invocation-${n}`, context } },
    { ...base, id: `${n}-end`, type: "bloodbank.agent.invocation.completed", time: "2026-11-28T11:10:00Z", causationid: `${n}-start`, data: { ...common, invocation_id: `invocation-${n}`, context } },
    { ...base, id: `${n}-turn-end`, type: "bloodbank.conversation.turn.completed", time: "2026-11-28T11:10:00Z", causationid: `${n}-end`, data: common }
  ];
}

test("rereview actual GET R1: equal native turn ids in independent sessions neither borrow ownership nor erase genuine work", async () => {
  for (const monitoring of [false, true]) {
    const s = new EventStore(":memory:");
    for (const e of [...gatewayFacts("a", "alpha", "ticket-delegation"), ...gatewayFacts("b", monitoring ? "beta" : undefined, monitoring ? "health-check" : undefined)]) seed(s, e);
    const h = realHarness(s);
    try {
      const list = await h.get(), alpha = await h.get("/api/modules/project-activity/alpha/timeline");
      assert.deepEqual(list.projects.map((p: { id: string }) => p.id), ["alpha"]);
      assert.equal(alpha.work.length, 4);
      assert.ok(alpha.work.every((f: { id: string }) => f.id.startsWith("a-")));
      assert.equal(list.coverage.unattributed.total, monitoring ? 0 : 4);
      assert.equal(list.coverage.ignoredRoutine, monitoring ? 4 : 0);
    } finally { await h.app.close(); s.close(); }
  }
});

test("rereview actual GET SPEC R1: explicit health purpose follows invocation, parent and event cause despite direct anchors", async () => {
  const s = new EventStore(":memory:");
  seed(s, { id: "check", type: "bloodbank.agent.invocation.started", time: "2026-11-28T11:00:00Z", data: { working_directory: "/repos/alpha", invocation_id: "check", purpose: "health-check" } });
  seed(s, { id: "child", type: "bloodbank.agent.tool.completed", time: "2026-11-28T11:01:00Z", data: { working_directory: "/repos/alpha", parent_invocation_id: "check", tool_call_id: "tool" } });
  seed(s, { id: "end", type: "bloodbank.agent.invocation.completed", time: "2026-11-28T11:02:00Z", causationid: "check", data: { context: { repo: "alpha" }, invocation_id: "check" } });
  const h = realHarness(s);
  try {
    assert.deepEqual((await h.get()).projects, []);
    const t = await h.get("/api/modules/project-activity/alpha/timeline");
    assert.deepEqual(t.work, []); assert.equal(t.lastWorkAt, null); assert.equal(t.coverage.ignoredRoutine, 3);
  } finally { await h.app.close(); s.close(); }
});

test("rereview actual GET R2/R3: positive scheduled purpose survives; routine child session and unknown schedule remain excluded", async () => {
  for (const purpose of ["ticket-delegation", "monitoring", undefined, "PRIVATE_NOT_A_PURPOSE"]) {
    const s = new EventStore(":memory:");
    seed(s, { id: "parent", type: "bloodbank.conversation.turn.started", time: "2026-11-28T11:00:00Z", correlationid: "parent", data: { thread_id: "parent", turn_id: "turn:0", working_directory: "/repos/alpha", payload: { platform: "cron", purpose, user_message: "PRIVATE_BODY" } } });
    seed(s, { id: "spawn", type: "bloodbank.agent.invocation.started", time: "2026-11-28T11:01:00Z", correlationid: "parent", causationid: "parent", data: { invocation_id: "child", parent_invocation_id: "parent", working_directory: "/repos/alpha", payload: { child_session_id: "child" } } });
    seed(s, { id: "tool", type: "bloodbank.agent.tool.completed", time: "2026-11-28T11:02:00Z", correlationid: "child", data: { invocation_id: "child", tool_call_id: "tool:0", working_directory: "/repos/alpha", result: "PRIVATE_RESULT" } });
    seed(s, { id: "parent-end", type: "bloodbank.conversation.turn.completed", time: "2026-11-28T11:03:00Z", correlationid: "parent", data: { thread_id: "parent", turn_id: "turn:0", working_directory: "/repos/alpha", reply_text: "PRIVATE_REPLY" } });
    const h = realHarness(s);
    try {
      const t = await h.get("/api/modules/project-activity/alpha/timeline");
      assert.equal(t.work.length, purpose === "ticket-delegation" ? 4 : 0, String(purpose));
      assert.equal(t.coverage.ignoredRoutine, purpose === "monitoring" ? 4 : 0);
      assert.equal(t.coverage.unknownPurpose, purpose === "monitoring" || purpose === "ticket-delegation" ? 0 : 4);
      assert.ok(!JSON.stringify(t).includes("PRIVATE"));
      const legacy = s.activity(0, ["bloodbank.conversation.turn.started"])[0];
      for (const key of ["threadId", "childSessionId", "workPurpose", "taskId"]) assert.ok(!(key in legacy), key);
    } finally { await h.app.close(); s.close(); }
  }
});

test("rereview actual GET R4: gateway nested context ticket id forms a registry-owned work link", async () => {
  const s = new EventStore(":memory:");
  const ticket = "11111111-1111-4111-8111-111111111112";
  for (const e of gatewayFacts("ticket", "alpha", "ticket-delegation", ticket)) seed(s, e);
  const h = realHarness(s, { boardUrl: () => "https://plane.example/33god/projects/board/issues/" });
  try {
    const t = await h.get("/api/modules/project-activity/alpha/timeline");
    assert.equal(t.work.length, 4);
    assert.deepEqual(t.workLinks, [{ key: "A-12", href: `https://plane.example/33god/projects/board/issues/${ticket}/` }]);
    assert.ok(!JSON.stringify(t).includes("PRIVATE"));
  } finally { await h.app.close(); s.close(); }
});

test("rereview actual GET R5: adding later beta work preserves alpha's precise earlier cause and last work", async () => {
  const s = new EventStore(":memory:");
  seed(s, { id: "a-direct", type: "bloodbank.agent.invocation.started", time: "2026-11-28T09:00:00Z", data: { invocation_id: "same", working_directory: "/repos/alpha" } });
  seed(s, { id: "early-pathless", type: "bloodbank.agent.tool.completed", time: "2026-11-28T09:01:00Z", causationid: "a-direct", data: { invocation_id: "same" } });
  const h = realHarness(s);
  try {
    const before = await h.get("/api/modules/project-activity/alpha/timeline");
    seed(s, { id: "later-beta", type: "bloodbank.agent.tool.completed", time: "2026-11-28T09:05:00Z", causationid: "early-pathless", data: { invocation_id: "same", working_directory: "/repos/beta" } });
    h.clock.t += 6000;
    const after = await h.get("/api/modules/project-activity/alpha/timeline");
    assert.deepEqual(after.work, before.work);
    assert.equal(after.lastWorkAt, "2026-11-28T09:01:00.000Z");
    assert.deepEqual((await h.get("/api/modules/project-activity/beta/timeline")).work.map((f: { id: string }) => f.id), ["later-beta"]);
  } finally { await h.app.close(); s.close(); }
});

test("rereview actual GET A3: unknown supplied Crank identity is diagnosed even when its other field resolves", async () => {
  const s = new EventStore(":memory:");
  const h = realHarness(s, { crank: async () => JSON.stringify([
    crankBinding("bad-slug", { projectSlug: "unknown", projectRoot: "/repos/alpha" }),
    crankBinding("bad-root", { projectSlug: "beta", projectRoot: "/outside" })
  ]) });
  try {
    const list = await h.get();
    assert.deepEqual(list.projects, []);
    assert.equal(list.unbound.filter((u: { source: string }) => u.source === "crank").length, 2);
    assert.equal((await h.get("/api/modules/project-activity/alpha/timeline")).metadata.length, 0);
  } finally { await h.app.close(); s.close(); }
});

// Scalar layout from schema-validated native Hermes helper envelopes: tool
// data intentionally omits turn/thread and uses the raw session as invocation.
function nativeHermesFacts(native: string, correlation: string, calls: [string, string]) {
  const common = { producer: "hermes-agent:alpha-pm", correlationid: correlation, actor: { cli: "hermes", type: "agent_cli" } };
  return [false, true].flatMap((monitoring, index) => {
    const n = index * 5, prefix = monitoring ? "monitor" : "work", turn = prefix;
    const time = (offset: number) => `2026-11-28T11:0${n + offset}:00Z`;
    const payload = { session_id: native, cwd: "/repos/alpha" };
    return [
      { ...common, id: `${prefix}-start`, type: "bloodbank.conversation.turn.started", time: time(0), causationid: monitoring ? "work-end" : correlation,
        data: { thread_id: native, turn_id: turn, working_directory: "/repos/alpha", prompt_text: "PRIVATE_PROMPT", payload: { ...payload, purpose: monitoring ? "monitoring" : "ticket-delegation" } } },
      { ...common, id: `${prefix}-tool`, type: "bloodbank.agent.tool.completed", time: time(1), causationid: `${prefix}-start`,
        data: { invocation_id: native, tool_call_id: calls[index], tool_name: "terminal", outcome: "success", working_directory: "/repos/alpha", result: "PRIVATE_RESULT", payload } },
      { ...common, id: `${prefix}-end`, type: "bloodbank.conversation.turn.completed", time: time(2), causationid: `${prefix}-tool`,
        data: { thread_id: native, turn_id: turn, working_directory: "/repos/alpha", reply_text: monitoring ? "NO_REPLY" : "PRIVATE_REPLY", payload } }
    ];
  });
}

for (const [name, native, correlation, calls] of [
  ["D1 non-UUID native session alias, distinct explicit calls", "20261128_130000_a1b2c3", "ff7ad6fc-d14a-55cc-8029-88a37b625134", ["unique-work-tool", "unique-monitor-tool"]],
  ["D2 UUID session, repeated supported fallback call", "88000000-0000-4000-8000-000000000001", "88000000-0000-4000-8000-000000000001", ["8427b5e117d526a6ef2a258c7424350b", "8427b5e117d526a6ef2a258c7424350b"]],
  ["control UUID session, distinct explicit calls", "88000000-0000-4000-8000-000000000001", "88000000-0000-4000-8000-000000000001", ["explicit-work-unique", "explicit-monitor-unique"]]
] as const) test(`temporal actual EventStore+GET: ${name} keeps three work facts after cache expiry`, async () => {
  const events = nativeHermesFacts(native, correlation, [...calls]);
  const s = new EventStore(":memory:");
  events.slice(0, 3).forEach(e => seed(s, e));
  const h = realHarness(s);
  try {
    const beforeList = await h.get(), before = await h.get("/api/modules/project-activity/alpha/timeline");
    assert.equal(before.work.length, 3);
    assert.equal(beforeList.projects[0].work.facts, 3);
    assert.equal(before.lastWorkAt, "2026-11-28T11:02:00.000Z");
    events.slice(3).forEach(e => seed(s, e));
    h.clock.t += 6000;
    const afterList = await h.get(), after = await h.get("/api/modules/project-activity/alpha/timeline");
    assert.deepEqual(after.work, before.work);
    assert.equal(after.lastWorkAt, before.lastWorkAt);
    assert.equal(afterList.projects[0].work.facts, 3);
    assert.equal(afterList.projects[0].lastWorkAt, beforeList.projects[0].lastWorkAt);
    assert.equal(afterList.coverage.ignoredRoutine, 3);
    assert.equal(afterList.coverage.unknownPurpose, 0);
    const type = ["bloodbank.agent.tool.completed"];
    assert.ok(!("nativeSessionId" in s.activity(0, type)[0]), "legacy readers retain their exact scalar shape");
    assert.equal(s.activity(0, type, 100, true)[0].nativeSessionId, native);
    assert.ok(!JSON.stringify([afterList, after]).includes("PRIVATE"));
    assert.ok(!JSON.stringify([afterList, after]).includes("/repos/alpha"));
  } finally { await h.app.close(); s.close(); }
});

// Returned-F1 regression shape: schema-valid native Hermes envelopes where a
// whole turn shares one source instant and event ids invert the causal order
// (tool < end < start). The projection must order each equal-time group by its
// explicit cause chain so the work run closes before the later monitoring
// turn; appending that turn and expiring the read cache must not erase the
// earlier facts. Tool data omits thread_id and reuses the raw session as
// invocation, exactly like the owner helpers.
function nativeEqualTimeFacts(native: string, correlation: string, callId: string) {
  const common = { producer: "hermes-agent:alpha-pm", correlationid: correlation, actor: { cli: "hermes", type: "agent_cli" } };
  const turn = (prefix: string, minute: number, purpose: string, cause?: string) => {
    const time = `2026-11-28T11:${String(minute).padStart(2, "0")}:00.000Z`;
    const payload = { session_id: native, cwd: "/repos/alpha" };
    return [
      { ...common, id: `${prefix}-zzz-start`, type: "bloodbank.conversation.turn.started", time, ...(cause ? { causationid: cause } : {}),
        data: { thread_id: native, turn_id: prefix, working_directory: "/repos/alpha", prompt_text: "PRIVATE_PROMPT", payload: { ...payload, purpose, user_message: "PRIVATE_PROMPT" } } },
      { ...common, id: `${prefix}-aaa-tool`, type: "bloodbank.agent.tool.completed", time, causationid: `${prefix}-zzz-start`,
        data: { invocation_id: native, tool_call_id: callId, tool_name: "terminal", outcome: "success", working_directory: "/repos/alpha", arguments: { command: "PRIVATE_COMMAND" }, result: "PRIVATE_RESULT", payload } },
      { ...common, id: `${prefix}-mmm-end`, type: "bloodbank.conversation.turn.completed", time, causationid: `${prefix}-aaa-tool`,
        data: { thread_id: native, turn_id: prefix, working_directory: "/repos/alpha", reply_text: purpose === "monitoring" ? "NO_REPLY" : "PRIVATE_REPLY", payload } }
    ];
  };
  return [...turn("work", 0, "ticket-delegation"), ...turn("check", 5, "monitoring", "work-mmm-end")];
}

for (const [name, native, correlation, callId] of [
  ["non-UUID native session alias, repeated call", "20261128_equal_time_a1b2c3", "cc7ad6fc-d14a-55cc-8029-88a37b6251aa", "da1487ff1ad1d74fc4a433342342bef5"],
  ["UUID native session, repeated supported fallback call", "88000000-0000-4000-8000-0000000000e1", "88000000-0000-4000-8000-0000000000e1", "8427b5e117d526a6ef2a258c7424350b"]
] as const) test(`temporal actual EventStore+GET equal-time: ${name} preserves earlier work after a later monitoring append and cache expiry`, async () => {
  const events = nativeEqualTimeFacts(native, correlation, callId);
  const expectedIds = ["work-zzz-start", "work-aaa-tool", "work-mmm-end"];
  const s = new EventStore(":memory:");
  events.slice(0, 3).forEach((e) => seed(s, e));
  const h = realHarness(s);
  try {
    const beforeList = await h.get(), before = await h.get("/api/modules/project-activity/alpha/timeline");
    assert.deepEqual(before.work.map((f: { id: string }) => f.id), expectedIds, "causal order inside one source instant");
    assert.equal(before.lastWorkAt, "2026-11-28T11:00:00.000Z");
    assert.equal(beforeList.projects.length, 1);
    assert.equal(beforeList.projects[0].work.facts, 3);
    events.slice(3).forEach((e) => seed(s, e));
    h.clock.t += 6000; // expire the shared snapshot cache so the append is re-read
    const afterList = await h.get(), after = await h.get("/api/modules/project-activity/alpha/timeline");
    assert.deepEqual(after.work, before.work, "the later monitoring turn must not rewrite earlier work facts");
    assert.equal(after.lastWorkAt, before.lastWorkAt);
    assert.equal(afterList.projects.length, 1, "the genuine recent project stays in the union");
    assert.equal(afterList.projects[0].work.facts, 3);
    assert.equal(afterList.projects[0].lastWorkAt, beforeList.projects[0].lastWorkAt);
    assert.equal(afterList.coverage.ignoredRoutine, 3);
    assert.equal(afterList.coverage.unknownPurpose, 0);
    assert.ok(!JSON.stringify([afterList, after]).includes("PRIVATE"));
    assert.ok(!JSON.stringify([afterList, after]).includes("/repos/alpha"));
  } finally { await h.app.close(); s.close(); }
});

const canonicalWork = (facts: Array<{ id: string }>) => [...facts].sort((a, b) => a.id.localeCompare(b.id));
type EpisodeEnvelope = { id: string; type: string; time: string; causationid?: string | null; correlationid: string; data: Record<string, unknown> };

// Owner-helper scalar shape, including the legal tool/terminal fork produced
// when both hook snapshots observe the same start. Neither tool has a turn id.
function forkedNativeFacts(): EpisodeEnvelope[] {
  const events: EpisodeEnvelope[] = nativeEqualTimeFacts("fork-native", "fork-correlation", "repeated-call");
  const ids = ["f0000000-0000-4000-8000-000000000001", "ff000000-0000-4000-8000-000000000002", "10000000-0000-4000-8000-000000000003", "20000000-0000-4000-8000-000000000004", "30000000-0000-4000-8000-000000000005", "fff00000-0000-4000-8000-000000000006"];
  events.forEach((e, i) => { e.id = ids[i]; e.time = "2026-11-28T11:00:00.000Z"; });
  events[1].causationid = ids[0]; events[1].data.outcome = "failed";
  events[2].causationid = ids[0]; // sibling, not tool -> terminal
  events[3].causationid = ids[2]; events[4].causationid = ids[3]; events[5].causationid = ids[4];
  return events;
}

for (const variant of ["fork", "tool-only-anchor", "delayed-tool", "late-old-terminal"] as const) {
  for (const reverse of [false, true]) test(`real store/GET causal membership: ${variant}, reverse=${reverse}, retained failed work after cache expiry`, async () => {
    const events = forkedNativeFacts();
    if (variant === "tool-only-anchor") events.forEach((e, i) => {
      if (i !== 1) { e.data.working_directory = "/unbound/scratch"; (e.data.payload as Record<string, unknown>).cwd = "/unbound/scratch"; }
    });
    if (variant === "delayed-tool") {
      events[1].time = "2026-11-28T11:05:00.000Z";
      events.slice(3).forEach((e) => { e.time = events[1].time; });
    }
    // A terminal from an older run arrives while a new run with the same native
    // turn id is active. It must not close the new run or change either purpose.
    if (variant === "late-old-terminal") {
      events[2].time = "2026-11-28T11:02:00.000Z";
      events[3].time = "2026-11-28T11:01:00.000Z"; events[3].causationid = events[0].id;
      events[3].data.turn_id = events[0].data.turn_id;
      events[4].time = "2026-11-28T11:03:00.000Z"; delete events[4].causationid;
      events[5].time = "2026-11-28T11:04:00.000Z"; events[5].data.turn_id = events[0].data.turn_id;
    }
    const s = new EventStore(":memory:"), h = realHarness(s);
    const ingest = (xs: EpisodeEnvelope[]) => (reverse ? [...xs].reverse() : xs).forEach((e) => seed(s, e, "2026-11-28T11:59:00Z"));
    try {
      ingest(events.slice(0, 3));
      const beforeList = await h.get(), before = await h.get("/api/modules/project-activity/alpha/timeline");
      const expectedIds = (variant === "tool-only-anchor" ? [events[1].id] : events.slice(0, 3).map((e) => e.id)).sort();
      assert.deepEqual(before.work.map((f: { id: string }) => f.id).sort(), expectedIds);
      assert.equal(before.work.find((f: { id: string }) => f.id === events[1].id).outcome, "failed");
      assert.equal(before.lastWorkAt, variant === "delayed-tool" ? "2026-11-28T11:05:00.000Z" : variant === "late-old-terminal" ? "2026-11-28T11:02:00.000Z" : "2026-11-28T11:00:00.000Z");
      ingest(events.slice(3));
      assert.deepEqual(await h.get("/api/modules/project-activity/alpha/timeline"), before, "unexpired cache");
      h.clock.t += 6000;
      const afterList = await h.get(), after = await h.get("/api/modules/project-activity/alpha/timeline");
      assert.deepEqual(canonicalWork(after.work), canonicalWork(before.work), "immutable fact objects by identity, not arbitrary equal-time order");
      assert.equal(after.lastWorkAt, before.lastWorkAt);
      assert.equal(afterList.projects[0].id, "alpha");
      assert.equal(afterList.projects[0].lastWorkAt, beforeList.projects[0].lastWorkAt);
      assert.equal(afterList.coverage.ignoredRoutine, 3);
      assert.equal(afterList.coverage.unknownPurpose, 0);
    } finally { await h.app.close(); s.close(); }
  });
}

for (const causeMode of ["intact", "null", "absent"] as const) {
  for (const sameTime of [false, true]) {
    for (const reverse of [false, true]) test(`real store/GET F3 no-cause boundary: ${causeMode}, sameTime=${sameTime}, reverse=${reverse}`, async () => {
      const events = forkedNativeFacts();
      events.slice(3).forEach((e, i) => { e.time = `2026-11-28T11:0${5 + (sameTime ? 0 : i)}:00.000Z`; });
      events[5].causationid = events[3].id; // terminal is a sibling, not evidence of the tool's cause
      if (causeMode === "null") events[4].causationid = null;
      if (causeMode === "absent") delete events[4].causationid;
      const s = new EventStore(":memory:"); let reads = 0;
      const real = storeEvents(s), h = realHarness(s, { events: (...args) => { reads++; return real(...args); } });
      const ingest = (xs: EpisodeEnvelope[]) => (reverse ? [...xs].reverse() : xs).forEach(e => seed(s, e, "2026-11-28T11:59:00Z"));
      try {
        ingest(events.slice(0, 3));
        const beforeList = await h.get(), before = await h.get("/api/modules/project-activity/alpha/timeline");
        assert.deepEqual(before.work.map((f: { id: string }) => f.id).sort(), events.slice(0, 3).map(e => e.id).sort());
        assert.equal(before.lastWorkAt, "2026-11-28T11:00:00.000Z");
        assert.equal(before.work.find((f: { id: string }) => f.id === events[1].id).outcome, "failed");
        ingest(events.slice(3));
        assert.deepEqual(await h.get("/api/modules/project-activity/alpha/timeline"), before, "unexpired snapshot");
        assert.equal(reads, 1);
        h.clock.t += 6000;
        const afterList = await h.get(), after = await h.get("/api/modules/project-activity/alpha/timeline");
        assert.equal(reads, 2, "list and timeline share the expired snapshot read");
        assert.deepEqual(canonicalWork(after.work), canonicalWork(before.work), "same-time monitoring cannot add work or rewrite retained facts");
        assert.equal(after.lastWorkAt, before.lastWorkAt);
        assert.deepEqual(afterList.projects, beforeList.projects, "Recent ordering and last work stay unchanged");
        assert.equal(afterList.coverage.ignoredRoutine, 3);
        assert.equal(afterList.coverage.unknownPurpose, 0);
      } finally { await h.app.close(); s.close(); }
    });
  }
}

// Check the other side of the same coarse terminal instant without treating
// its arbitrary id order as evidence. Positive scheduled work still counts.
for (const causeMode of ["null", "absent"] as const) {
  for (const positive of [false, true]) {
    for (const reverse of [false, true]) test(`real store/GET F3 closed-boundary control: ${causeMode}, positive=${positive}, reverse=${reverse}`, async () => {
      const events = forkedNativeFacts();
      events.slice(3).forEach(e => { e.time = "2026-11-28T11:05:00.000Z"; });
      events[4].id = "ffff0000-0000-4000-8000-000000000005"; // after the terminal
      events[5].causationid = events[3].id;
      if (causeMode === "null") events[4].causationid = null; else delete events[4].causationid;
      if (positive) events.slice(3).forEach(e => {
        const payload = e.data.payload as Record<string, unknown>;
        payload.platform = "cron"; payload.purpose = "ticket-delegation";
      });
      const s = new EventStore(":memory:"), h = realHarness(s);
      const ingest = (xs: EpisodeEnvelope[]) => (reverse ? [...xs].reverse() : xs).forEach(e => seed(s, e, "2026-11-28T11:59:00Z"));
      try {
        ingest(events.slice(0, 3));
        const before = await h.get("/api/modules/project-activity/alpha/timeline");
        ingest(events.slice(3));
        assert.deepEqual(await h.get("/api/modules/project-activity/alpha/timeline"), before);
        h.clock.t += 6000;
        const after = await h.get("/api/modules/project-activity/alpha/timeline"), list = await h.get();
        const earlier = after.work.filter((f: { id: string }) => events.slice(0, 3).some(e => e.id === f.id));
        assert.deepEqual(canonicalWork(earlier), canonicalWork(before.work));
        assert.deepEqual(after.work.map((f: { id: string }) => f.id).sort(), (positive ? events : events.slice(0, 3)).map(e => e.id).sort());
        assert.equal(after.lastWorkAt, positive ? "2026-11-28T11:05:00.000Z" : "2026-11-28T11:00:00.000Z");
        assert.equal(list.projects[0].lastWorkAt, after.lastWorkAt);
        assert.equal(list.coverage.ignoredRoutine, positive ? 0 : 2);
        assert.equal(list.coverage.unknownPurpose, positive ? 0 : 1);
      } finally { await h.app.close(); s.close(); }
    });
  }
}

// Exact gateway invocation/command peers must not be united with an unrelated
// native monitoring run merely because an uncaused tool shares its coarse time.
for (const join of ["invocation-own-purpose", "invocation-inherited-purpose", "command-inherited-purpose", "known-monitoring"] as const) {
  for (const causeMode of ["null", "absent"] as const) {
    for (const beforeTerminal of [false, true]) {
      for (const reverse of [false, true]) test(`real store/GET exact evidence priority: ${join}, ${causeMode}, beforeTerminal=${beforeTerminal}, reverse=${reverse}`, async () => {
        const events = forkedNativeFacts(), native = "fork-native";
        events.slice(3).forEach(e => { e.time = "2026-11-28T11:05:00.000Z"; });
        events[5].causationid = events[3].id;
        const invocation = "85a14492-29c1-50ab-9141-50f574af0545";
        const own = {
          producer: "hermes-agent:alpha-pm", actor: { cli: "hermes", type: "agent_api" },
          id: "40000000-0000-4000-8000-000000000007", type: "bloodbank.agent.invocation.started", time: "2026-11-28T11:04:00.000Z",
          correlationid: "independent-gateway-session",
          data: { invocation_id: invocation, command_id: invocation, turn_id: "turn:0", thread_id: "gateway-thread", platform: "cron",
            context: { repo: "alpha", reason: join === "known-monitoring" ? "monitoring" : "ticket-delegation", ticket_key: "A-77" } }
        };
        const tool = events[4];
        tool.id = beforeTerminal ? "30000000-0000-4000-8000-000000000005" : "ffff0000-0000-4000-8000-000000000005";
        if (causeMode === "null") tool.causationid = null; else delete tool.causationid;
        tool.data.invocation_id = join === "command-inherited-purpose" ? native : invocation;
        if (join === "command-inherited-purpose") tool.data.command_id = invocation;
        if (join === "invocation-own-purpose") Object.assign(tool.data.payload as object, { purpose: "ticket-delegation", platform: "cron" });
        const initial = [...events.slice(0, 3), own], appended = events.slice(3);
        const s = new EventStore(":memory:"); let reads = 0;
        const reader = storeEvents(s), h = realHarness(s, { events: (...args) => { reads++; return reader(...args); } });
        const ingest = (xs: EpisodeEnvelope[]) => (reverse ? [...xs].reverse() : xs).forEach(e => seed(s, e, "2026-11-28T11:59:00Z"));
        try {
          ingest(initial);
          const beforeList = await h.get(), before = await h.get("/api/modules/project-activity/alpha/timeline");
          const positive = join !== "known-monitoring";
          assert.deepEqual(before.work.map((f: { id: string }) => f.id).sort(), (positive ? initial : initial.slice(0, 3)).map(e => e.id).sort());
          assert.equal(before.lastWorkAt, positive ? "2026-11-28T11:04:00.000Z" : "2026-11-28T11:00:00.000Z");
          assert.equal(beforeList.projects[0].lastWorkAt, before.lastWorkAt);
          ingest(appended);
          assert.deepEqual(await h.get("/api/modules/project-activity/alpha/timeline"), before);
          assert.equal(reads, 1);
          h.clock.t += 6000;
          const afterList = await h.get(), after = await h.get("/api/modules/project-activity/alpha/timeline");
          assert.equal(reads, 2);
          assert.deepEqual(canonicalWork(after.work.filter((f: { id: string }) => initial.some(e => e.id === f.id))), canonicalWork(before.work), "exact earlier invocation and immutable facts survive monitoring append");
          assert.deepEqual(after.work.map((f: { id: string }) => f.id).sort(), (positive ? [...initial.map(e => e.id), tool.id] : initial.slice(0, 3).map(e => e.id)).sort());
          assert.equal(after.lastWorkAt, positive ? "2026-11-28T11:05:00.000Z" : before.lastWorkAt);
          assert.equal(afterList.projects[0].lastWorkAt, after.lastWorkAt);
          assert.equal(afterList.coverage.ignoredRoutine, positive ? 2 : 4);
          assert.equal(afterList.coverage.unknownPurpose, 0);
          assert.ok(!JSON.stringify([afterList, after]).includes("PRIVATE"));
        } finally { await h.app.close(); s.close(); }
      });
    }
  }
}

for (const reverse of [false, true]) test(`real store/GET unrelated late cycles isolate their component, reverse=${reverse}`, async () => {
  const events = nativeEqualTimeFacts("isolated", "isolated-correlation", "repeat");
  const s = new EventStore(":memory:"), h = realHarness(s);
  const ingest = (xs: Array<Record<string, unknown>>) => (reverse ? [...xs].reverse() : xs).forEach((e) => seed(s, e, "2026-11-28T11:59:00Z"));
  try {
    ingest(events);
    const beforeList = await h.get(), before = await h.get("/api/modules/project-activity/alpha/timeline");
    assert.equal(before.work.length, 3);
    const cycles = ["2026-11-28T11:00:00Z", "2026-11-28T11:05:00Z"].flatMap((time, t) => [0, 1].map((n) => ({
      id: `cycle-${t}-${n}`, type: "bloodbank.agent.tool.completed", time,
      producer: "hermes-agent:unrelated", correlationid: "unrelated", causationid: `cycle-${t}-${1 - n}`,
      data: { invocation_id: "other-native", working_directory: "/repos/beta", payload: { session_id: "other-native" } }
    })));
    ingest(cycles);
    assert.deepEqual(await h.get("/api/modules/project-activity/alpha/timeline"), before);
    h.clock.t += 6000;
    const after = await h.get("/api/modules/project-activity/alpha/timeline"), list = await h.get();
    assert.deepEqual(canonicalWork(after.work), canonicalWork(before.work));
    assert.equal(after.lastWorkAt, before.lastWorkAt);
    assert.deepEqual(list.projects, beforeList.projects, "cycles in another project cannot add work or remove Recent rows");
    assert.equal(list.coverage.ignoredRoutine, 3);
    assert.equal(list.coverage.unknownPurpose, 4, "cyclic purpose evidence is explicitly unknown");
  } finally { await h.app.close(); s.close(); }
});

for (const [purpose, scheduled, missing] of [
  ["monitoring", false, true], ["monitoring", true, true], ["ticket-delegation", true, false], [undefined, true, false]
] as const) test(`real store/GET partial cause no-op vs scheduled work: purpose=${purpose}, cron=${scheduled}, missing=${missing}`, async () => {
  const events: EpisodeEnvelope[] = nativeEqualTimeFacts("partial-native", "partial-correlation", "reused");
  events.slice(3).forEach((e) => {
    const payload = e.data.payload as Record<string, unknown>;
    if (scheduled) payload.platform = "cron";
    if (e.type.endsWith("turn.started")) {
      if (purpose) payload.purpose = purpose; else delete payload.purpose;
    }
    if (missing) e.causationid = `absent-${e.id}`;
  });
  const s = new EventStore(":memory:"), h = realHarness(s);
  try {
    events.slice(0, 3).forEach((e) => seed(s, e));
    const before = await h.get("/api/modules/project-activity/alpha/timeline");
    events.slice(3).reverse().forEach((e) => seed(s, e)); h.clock.t += 6000;
    const after = await h.get("/api/modules/project-activity/alpha/timeline"), list = await h.get();
    if (purpose === "ticket-delegation") {
      assert.equal(after.work.length, 6, "positive structured purpose counts even scheduled NO_REPLY work");
      assert.equal(after.lastWorkAt, "2026-11-28T11:05:00.000Z");
      assert.equal(list.coverage.unknownPurpose, 0); assert.equal(list.coverage.ignoredRoutine, 0);
    } else if (missing && !scheduled) {
      // HOLOC-84: the orphaned no-op tool carries verified cwd and no routine,
      // scheduled or silent scalar of its own, so the absent cause alone no
      // longer blanks it. It stands on its own direct evidence at its source
      // instant; it never borrows the prior WORK episode or invents a resolved
      // cause. The routine monitoring start and the silent terminal keep
      // their exclusions.
      assert.equal(after.work.length, before.work.length + 1);
      const orphan = after.work.find((f: { id: string }) => f.id === "check-aaa-tool");
      assert.equal(orphan.basis, "path");
      assert.equal(orphan.at, "2026-11-28T11:05:00.000Z");
      assert.equal(after.lastWorkAt, "2026-11-28T11:05:00.000Z");
      assert.equal(list.projects[0].lastWorkAt, after.lastWorkAt);
      // The silent terminal carries the monitoring turn id, so it joins the
      // routine episode through exact turn evidence rather than falling to
      // unknown; both excluded facts stay routine, never work.
      assert.equal(list.coverage.ignoredRoutine, 2, "the monitoring turn start and its silent terminal stay routine");
      assert.equal(list.coverage.unknownPurpose, 0);
    } else {
      assert.deepEqual(canonicalWork(after.work), canonicalWork(before.work), "no-op tool with absent cause must not borrow prior WORK");
      assert.equal(after.lastWorkAt, before.lastWorkAt);
      assert.equal(list.projects[0].lastWorkAt, before.lastWorkAt);
      assert.equal(list.coverage.ignoredRoutine + list.coverage.unknownPurpose, 3);
      if (missing) assert.ok(list.coverage.unknownPurpose >= 1, "missing tool purpose is unknown, not invented work");
    }
  } finally { await h.app.close(); s.close(); }
});

// HOLOC-84 AC2/AC5: external webhook causes on repo task facts are not stored
// events. Through the actual store and the registered GET (HOLOC-81 reader),
// each change attributes to its canonical project at its source instant, the
// list and every timeline window agree, and a replayed delivery counts once.
test("HOLOC-84 actual GET: external webhook repo task changes attribute, recency and windows agree, replay counts once", async () => {
  const s = new EventStore(":memory:");
  const h = realHarness(s, { boardUrl: () => "https://plane.example/33god/projects/board/issues/" });
  const webhook = (id: string, type: string, time: string) => ({
    id, type, time, producer: "n8n-plane-webhook", causationid: `plane-delivery-${id}`,
    data: { repo: "alpha", task_id: "11111111-1111-4111-8111-111111111111", ticket_key: "HOLOC-84", title: "PRIVATE TITLE" }
  });
  const envelopes = [
    webhook("created", "bloodbank.repo.task.created", "2026-11-26T12:00:00.000Z"), // 2 days before T0: only the 3d window
    webhook("updated", "bloodbank.repo.task.updated", "2026-11-28T11:30:00.000Z")  // newest: every window, drives recency
  ];
  try {
    for (const e of envelopes) seed(s, e);
    const list = await h.get();
    assert.deepEqual(list.projects.map((p: { id: string }) => p.id), ["alpha"], "canonical project evidence ranks even without any stored cause");
    assert.equal(list.projects[0].lastWorkAt, "2026-11-28T11:30:00.000Z", "the newest external-cause change advances lastWorkAt");
    assert.deepEqual(list.projects[0].work, { facts: 2, basis: "canonical" });
    assert.equal(list.coverage.unknownPurpose, 0);
    assert.equal(list.coverage.unattributedCount, 0);
    for (const window of ["1h", "24h", "3d"]) {
      const t = await h.get(`/api/modules/project-activity/alpha/timeline?window=${window}`);
      assert.equal(t.lastWorkAt, list.projects[0].lastWorkAt, `list and ${window} timeline agree on recency`);
      const expected = window === "3d" ? ["created", "updated"] : ["updated"];
      assert.deepEqual(t.work.map((f: { id: string }) => f.id), expected, `${window} shows each change exactly once`);
      assert.equal(t.work.reduce((n: number, f: { represents?: { facts: number } }) => n + (f.represents?.facts ?? 1), 0), expected.length);
      assert.equal(t.buckets.reduce((n: number, b: { facts: number }) => n + b.facts, 0), expected.length, `${window} bucket totals count each change once`);
      assert.ok(t.work.every((f: { kind: string; basis: string }) => f.kind === "change" && f.basis === "canonical"));
      assert.equal(t.workLinks[0].key, "HOLOC-84");
      assert.ok(!JSON.stringify(t).includes("PRIVATE"), "no private bodies leak");
    }
    // A redelivered (replayed) delivery is deduplicated at ingest: identical
    // event ids hold one row, so recency and counts never double.
    for (const e of envelopes) seed(s, e);
    h.clock.t += 6000;
    const listAfter = await h.get();
    assert.deepEqual(listAfter.projects, list.projects);
    assert.equal(listAfter.coverage.duplicates, 0);
    const t3d = await h.get("/api/modules/project-activity/alpha/timeline?window=3d");
    assert.deepEqual(t3d.work.map((f: { id: string }) => f.id), ["created", "updated"], "replayed facts contribute once");
    assert.equal(t3d.lastWorkAt, list.projects[0].lastWorkAt);
  } finally { await h.app.close(); s.close(); }
});

// HOLOC-84 AC3: a first tool.requested names its invocation as cause; that id
// is absent from the store. Both owner dialects count on direct cwd evidence
// through the actual store and registered GET.
for (const [name, envelope, projectId] of [
  ["Claude Code", {
    id: "claude-first-tool", type: "bloodbank.agent.tool.requested", time: "2026-11-28T11:50:00.000Z",
    actor: { cli: "claude", type: "agent_cli" }, correlationid: "c2a5e3f4-1111-4000-8000-00000000000a",
    causationid: "claude-invocation-absent-from-store",
    data: { session_id: "c2a5e3f4-1111-4000-8000-00000000000a", working_directory: "/repos/alpha", tool_use_id: "toolu_012q8oV85YEa2ACbkbuW9aRp", tool_name: "Bash" }
  }, "alpha"],
  ["Hermes", {
    id: "hermes-first-tool", type: "bloodbank.agent.tool.requested", time: "2026-11-28T11:55:00.000Z",
    producer: "hermes-agent:beta-pm", actor: { cli: "hermes", type: "agent_cli" }, correlationid: "hermes-corr",
    causationid: "hermes-invocation-absent-from-store",
    data: { thread_id: "hermes-native", invocation_id: "hermes-native", working_directory: "/repos/beta", tool_call_id: "call-84", payload: { session_id: "hermes-native", cwd: "/repos/beta" } }
  }, "beta"]
] as const) test(`HOLOC-84 actual GET: first tool.requested with an absent invocation cause counts as work (${name} shape)`, async () => {
  const s = new EventStore(":memory:");
  const h = realHarness(s);
  try {
    seed(s, envelope);
    const list = await h.get();
    assert.deepEqual(list.projects.map((p: { id: string }) => p.id), [projectId]);
    assert.equal(list.projects[0].lastWorkAt, String(envelope.time));
    assert.deepEqual(list.projects[0].work, { facts: 1, basis: "path" });
    assert.equal(list.coverage.unknownPurpose, 0);
    for (const window of ["1h", "24h", "3d"]) {
      const t = await h.get(`/api/modules/project-activity/${projectId}/timeline?window=${window}`);
      assert.equal(t.lastWorkAt, String(envelope.time), `${window} timeline agrees with the list`);
      assert.deepEqual(t.work.map((f: { id: string }) => f.id), [String(envelope.id)]);
      assert.equal(t.work[0].kind, "tool");
      assert.equal(t.work[0].outcome, "started");
      assert.equal(t.work[0].basis, "path");
      assert.equal(t.buckets.reduce((n: number, b: { facts: number }) => n + b.facts, 0), 1);
      assert.ok(!JSON.stringify(t).includes("/repos/"), "the serializer never returns absolute paths");
    }
  } finally { await h.app.close(); s.close(); }
});

// HOLOC-84 AC4 controls through the actual store and GET: an absent cause does
// not rescue evidence-less, routine, scheduled/silent or contradictory facts,
// and a cause retained at a future time stays unknown.
test("HOLOC-84 actual GET: absent-cause promotion never promotes routine, uncertain, evidence-less or contradictory facts", async () => {
  const s = new EventStore(":memory:");
  const h = realHarness(s);
  const tool = (id: string, time: string, extra: Record<string, unknown> = {}) => ({
    id, type: "bloodbank.agent.tool.completed", time, producer: "hermes-agent:alpha-pm", correlationid: "holoc84-controls",
    causationid: `absent-${id}`, data: { working_directory: "/repos/alpha", ...extra }
  });
  try {
    seed(s, tool("routine-check", "2026-11-28T11:00:00.000Z", { purpose: "monitoring" }));
    seed(s, tool("scheduled-tick", "2026-11-28T11:01:00.000Z", { platform: "cron" }));
    seed(s, tool("silent", "2026-11-28T11:02:00.000Z", { reply_text: "NO_REPLY" }));
    seed(s, { id: "no-evidence", type: "bloodbank.agent.tool.completed", time: "2026-11-28T11:03:00.000Z", producer: "hermes-agent:alpha-pm", correlationid: "holoc84-controls", causationid: "absent-no-evidence", data: {} });
    seed(s, { id: "contradictory", type: "bloodbank.repo.task.created", time: "2026-11-28T11:04:00.000Z", producer: "n8n-plane-webhook", causationid: "absent-contradictory", data: { context: { repo: "alpha" }, repo: "beta", title: "PRIVATE CONFLICT" } });
    // A cause retained at a future time is a genuine ordering violation, not an external id.
    seed(s, { id: "future-cause", type: "bloodbank.agent.tool.completed", time: "2026-11-28T11:05:00.000Z", producer: "hermes-agent:alpha-pm", correlationid: "holoc84-controls", causationid: "retained-later", data: { working_directory: "/repos/alpha" } });
    seed(s, { id: "retained-later", type: "bloodbank.agent.tool.completed", time: "2026-11-28T11:06:00.000Z", producer: "hermes-agent:alpha-pm", correlationid: "holoc84-controls", data: { working_directory: "/repos/alpha" } });
    // The positive control: verified cwd evidence alone counts.
    seed(s, tool("control", "2026-11-28T11:07:00.000Z"));
    const list = await h.get();
    assert.deepEqual(list.projects.map((p: { id: string }) => p.id), ["alpha"]);
    assert.equal(list.projects[0].lastWorkAt, "2026-11-28T11:07:00.000Z", "only the positive control advances recency");
    assert.deepEqual(list.projects[0].work, { facts: 2, basis: "path" }, "the control and the valid retained-later fact count; nothing else is promoted");
    assert.equal(list.coverage.ignoredRoutine, 1, "routine purpose stays excluded");
    assert.equal(list.coverage.unknownPurpose, 5, "scheduled, silent, evidence-less, contradictory and future-cause stay unknown");
    const t = await h.get("/api/modules/project-activity/alpha/timeline");
    assert.deepEqual(t.work.map((f: { id: string }) => f.id), ["retained-later", "control"]);
    assert.equal(t.lastWorkAt, list.projects[0].lastWorkAt);
  } finally { await h.app.close(); s.close(); }
});

test("live: an event collected while the source reads were in flight is fresh, not a future time", async () => {
  const h = setup({ lastEventAt: new Date(T0 + 1500).toISOString() });
  const events = h.deps.events;
  h.deps.events = (after, limit) => { h.clock.t = T0 + 2000; return { ...events(after, limit), collection: { state: "live", pending: 0, catching_up: false } }; };
  const body = await h.get("/api/modules/project-activity");
  assert.equal(body.sources.events.state, "ok");
  assert.equal(body.sources.events.snapshotAt, new Date(T0 + 1500).toISOString());
  assert.equal(body.sources.events.ageSeconds, 0);
  await h.app.close();
});

// HOLOC-81: the live bus holds ~200k work facts in 3 days; a project worked two days ago
// must still rank, and its 3d timeline must place that work where it happened.
function bulkSeed(store: EventStore, envelopes: Array<Record<string, unknown>>) {
  const insert = store.db.prepare("INSERT INTO events(event_id,stream,sequence,subject,type,source,collected_at,envelope) VALUES (?,?,?,?,?,?,?,?)");
  store.db.exec("BEGIN");
  for (const e of envelopes) {
    const event: Record<string, unknown> = { type: "bloodbank.agent.tool.completed", producer: "hermes-agent:beta-pm", ...e };
    insert.run(String(event.id), "PRIVATE_TEST", ++sequence, String(event.type), String(event.type), null, String(event.time), JSON.stringify(event));
  }
  store.db.exec("COMMIT");
}
const TWO_DAYS_AGO = new Date(T0 - 2 * 86_400_000).toISOString();
function busyStore(path = ":memory:", tools = 21_000) {
  const s = new EventStore(path);
  const span = 3 * 86_400_000 - 600_000; // the busy project's tool flood spans the whole 3-day window
  bulkSeed(s, [
    { id: "alpha-old", type: "bloodbank.conversation.turn.completed", producer: "hermes-agent:alpha-pm", time: TWO_DAYS_AGO, data: { working_directory: "/repos/alpha" } },
    // A causal anchor far behind the newest 20,000 rows, and the path-less fact it anchors near now.
    { id: "gamma-anchor", type: "bloodbank.agent.invocation.started", producer: "hermes-agent:gamma-pm", time: new Date(T0 - 2.5 * 86_400_000).toISOString(),
      data: { working_directory: "/repos/gamma", invocation_id: "gamma-run" } },
    ...Array.from({ length: tools }, (_, i) => ({ id: `beta-tool-${i}`, time: new Date(T0 - span + Math.floor(i * (span - 120_000) / tools)).toISOString(),
      data: { working_directory: "/repos/beta", invocation_id: `beta-run-${Math.floor(i / 50)}`, tool_call_id: `call-${i}` } })),
    { id: "gamma-late", type: "bloodbank.agent.invocation.completed", producer: "hermes-agent:gamma-pm", time: new Date(T0 - 60_000).toISOString(),
      data: { invocation_id: "gamma-run" } }
  ]);
  return s;
}
const THREE = () => [project("alpha", "/repos/alpha"), project("beta", "/repos/beta"), project("gamma", "/repos/gamma")];

test("HOLOC-81: past the old 20k row cap, a project worked two days ago still ranks and sits at the right x", async () => {
  const s = busyStore();
  try {
    const projects = async () => ({ projects: THREE() });
    const capped = realHarness(s, { projects, work: undefined }); // the plain reader: the newest 20,000 rows only
    const before = await capped.get();
    assert.equal(before.coverage.capped, true, "the fixture really exceeds the plain reader's cap");
    assert.ok(!before.projects.some((p: { id: string }) => p.id === "alpha"), "and the plain reader loses alpha");
    assert.ok(!before.projects.some((p: { id: string }) => p.id === "gamma"), "and the late fact whose anchor it cut off");
    await capped.app.close();

    const h = realHarness(s, { projects, work: storeWork(s) });
    const list = await h.get();
    assert.equal(list.coverage.capped, false);
    assert.equal(list.coverage.detail.includes("row cap"), false);
    assert.deepEqual(list.projects.map((p: { id: string }) => p.id), ["gamma", "beta", "alpha"]);
    const alpha = list.projects.find((p: { id: string }) => p.id === "alpha");
    assert.equal(alpha.lastWorkAt, new Date(Date.parse(TWO_DAYS_AGO)).toISOString());
    assert.deepEqual(alpha.crank, { open: false, bindings: 0 }, "listed without an open Crank");
    assert.deepEqual(list.projects[0].work, { facts: 2, basis: "mixed" }, "the late path-less fact joins its anchor from 2.5 days ago");
    assert.equal(list.projects[1].work.facts, 21_000);

    const t = await h.get("/api/modules/project-activity/alpha/timeline?window=3d");
    assert.equal(t.coverage.capped, false);
    assert.deepEqual(t.work.map((f: { id: string }) => f.id), ["alpha-old"]);
    const x = (Date.parse(t.work[0].at) - Date.parse(t.axis.from)) / (Date.parse(t.axis.to) - Date.parse(t.axis.from));
    assert.ok(Math.abs(x - 1 / 3) < 1e-9, `two days ago is a third of the way along the 3d axis, got ${x}`);

    const busy = await h.get("/api/modules/project-activity/beta/timeline?window=3d");
    assert.equal(busy.workCapped, true);
    assert.ok(busy.work.length <= 500);
    assert.equal(busy.buckets.reduce((n: number, b: { facts: number }) => n + b.facts, 0), 21_000, "bucket totals match the uncapped count");
    const xs = busy.work.map((f: { at: string }) => (Date.parse(f.at) - Date.parse(busy.axis.from)) / (Date.parse(busy.axis.to) - Date.parse(busy.axis.from)));
    assert.ok(xs[0] < 0.01 && xs.at(-1) > 0.99, "the busy project's markers span the whole axis, not its last 8%");
    await h.app.close();
  } finally { s.close(); }
});

test("HOLOC-81: the row cache reads forward and backward in chunks and holds exactly the window", () => {
  const s = busyStore(":memory:", 3_000);
  try {
    const window = new Date(T0 - 3 * 86_400_000).toISOString();
    const full = storeEvents(s)(window, 60_000).rows.map((r) => r.id);
    const work = cachedWork(s, { chunk: 97 });
    const partial = work.answer({ fromIso: window, nowMs: T0, projects: [project("alpha", "/repos/alpha"), project("beta", "/repos/beta")] });
    while (work.step()) { /* read the rest backward */ }
    bulkSeed(s, [{ id: "beta-late", time: new Date(T0 - 1000).toISOString(), data: { working_directory: "/repos/beta" } }]);
    const answer = work.answer({ fromIso: window, nowMs: T0, projects: [project("alpha", "/repos/alpha"), project("beta", "/repos/beta")] });
    assert.equal(answer.complete, true);
    assert.equal(answer.rows, full.length + 1);
    assert.ok(partial.rows <= answer.rows);
    assert.equal(answer.summary.byProject.get("beta")!.facts, 3_001);
    assert.equal(answer.summary.byProject.get("alpha")!.lastWorkAtMs, Date.parse(TWO_DAYS_AGO));
    // The window moves past alpha's fact: it is dropped from the cache.
    const dayAgo = new Date(T0 - 86_400_000).toISOString();
    const later = work.answer({ fromIso: dayAgo, nowMs: T0, projects: [project("alpha", "/repos/alpha"), project("beta", "/repos/beta")] });
    assert.equal(later.rows, storeEvents(s)(dayAgo, 60_000).rows.length);
    assert.ok(later.rows < answer.rows);
    assert.equal(later.summary.byProject.has("alpha"), false);
  } finally { s.close(); }
});

test("HOLOC-81: the reader thread answers what the in-process reader answers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "holoc81-"));
  const path = join(dir, "events.sqlite3");
  const s = busyStore(path, 2_000);
  const reader = workerWork(path);
  try {
    const projects = [project("alpha", "/repos/alpha"), project("beta", "/repos/beta")];
    const req = { fromIso: new Date(T0 - 3 * 86_400_000).toISOString(), nowMs: T0, projects };
    reader.warm(req.fromIso);
    let answer = await reader.request(req);
    for (let i = 0; i < 50 && !answer.complete; i++) answer = await reader.request(req);
    const local = cachedWork(s, { untilComplete: true }).answer(req);
    assert.equal(answer.complete, true);
    assert.equal(answer.rows, local.rows);
    assert.deepEqual(answer.summary, local.summary);
  } finally { await reader.close(); s.close(); await rm(dir, { recursive: true, force: true }); }
});

test("HOLOC-81: the production path: reader thread through GET, freshness judged after the read, cost and stale-while-revalidate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "holoc81-prod-"));
  const path = join(dir, "events.sqlite3");
  const s = busyStore(path, 2_000);
  let collectDuringRead = false;
  const work = storeWork(s, { thread: true, observation: () => ({ state: "live", pending: 0, catching_up: false }) });
  const fromIso = new Date(T0 - 3 * 86_400_000).toISOString();
  work.warm!(fromIso);
  for (let i = 0; i < 100 && (await work(fromIso, T0, THREE())).capped; i++) await new Promise((r) => setTimeout(r, 20));
  const h = realHarness(s, { work, serveStaleMs: 60_000, snapshotTtlMs: 15_000, projects: async () => {
    // An event collected while the source reads ran: later than the snapshot's now, read by the thread, still fresh.
    if (collectDuringRead) { bulkSeed(s, [{ id: `in-flight-${h.clock.t}`, time: new Date(h.clock.t + 1500).toISOString(), data: { working_directory: "/repos/beta" } }]); h.clock.t += 2000; }
    return { projects: THREE() };
  } });
  try {
    collectDuringRead = true;
    const list = await h.get();
    assert.equal(list.coverage.capped, false);
    assert.deepEqual(list.projects.map((p: { id: string }) => p.id), ["gamma", "beta", "alpha"]);
    assert.equal(list.projects[2].lastWorkAt, TWO_DAYS_AGO);
    assert.equal(list.sources.events.state, "ok", "freshness is judged after the thread's answer");
    assert.equal(list.sources.events.ageSeconds, 0);
    assert.equal(list.coverage.reader.heldRows, 2_004);
    assert.equal(typeof list.coverage.reader.ms, "number");
    collectDuringRead = false;
    // Past the TTL but inside serveStaleMs: the previous snapshot answers at once while the next one is read.
    const first = list.generatedAt;
    h.clock.t += 20_000;
    assert.equal((await h.get()).generatedAt, first);
    let next = first;
    for (let i = 0; i < 200 && next === first; i++) { await new Promise((r) => setTimeout(r, 20)); next = (await h.get()).generatedAt; }
    assert.notEqual(next, first, "the background refresh replaces it");
    // Past serveStaleMs a request waits for a fresh snapshot.
    h.clock.t += 120_000;
    assert.equal((await h.get()).generatedAt, new Date(h.clock.t).toISOString());
    const timeline = await h.get("/api/modules/project-activity/alpha/timeline?window=3d");
    assert.deepEqual(timeline.work.map((f: { id: string }) => f.id), ["alpha-old"]);
  } finally { await h.app.close(); await work.close?.(); s.close(); await rm(dir, { recursive: true, force: true }); }
});

test("HOLOC-81: the row bound and a failing reader are explicit, never healthy or empty-quiet", async () => {
  const s = busyStore(":memory:", 3_000);
  try {
    const bounded = realHarness(s, { projects: async () => ({ projects: THREE() }), work: storeWork(s, { maxRows: 1_000 }) });
    const list = await bounded.get();
    assert.equal(list.coverage.capped, false, "detail batching no longer truncates global aggregates");
    assert.ok(list.coverage.reader.materializedRows <= 1_000);
    assert.equal(list.projects.find((p: { id: string }) => p.id === "alpha").work.facts, 1);
    assert.equal(list.projects.find((p: { id: string }) => p.id === "beta").work.facts, 3_000);
    await bounded.app.close();

    const down = realHarness(s, { work: async () => { throw new Error("Authorization: Bearer PRIVATE_SENTINEL"); } });
    const response = await down.response();
    assert.equal(response.statusCode, 200);
    assert.ok(!response.body.includes("PRIVATE_SENTINEL"));
    const body = response.json();
    assert.equal(body.sources.events.state, "down");
    assert.equal(body.coverage.state, "unavailable");
    assert.deepEqual(body.projects, []);
    await down.app.close();
  } finally { s.close(); }
});

// Live-scale evidence (criterion 3): HOLOC81_LIVE_SCALE=1 seeds the reported ~203k facts.
test("HOLOC-81: live-scale fixture through the real store and GET", { skip: !process.env.HOLOC81_LIVE_SCALE }, async () => {
  const s = busyStore(":memory:", 203_000);
  try {
    const h = realHarness(s, { projects: async () => ({ projects: THREE() }), work: storeWork(s) });
    let started = performance.now();
    const list = await h.get();
    const first = performance.now() - started;
    h.clock.t += 6_000;
    started = performance.now();
    await h.get();
    const refresh = performance.now() - started;
    started = performance.now();
    const t = await h.get("/api/modules/project-activity/alpha/timeline?window=3d");
    const timeline = performance.now() - started;
    assert.deepEqual(list.projects.map((p: { id: string }) => p.id), ["gamma", "beta", "alpha"]);
    assert.equal(list.coverage.capped, false);
    assert.equal(t.work[0].id, "alpha-old");
    console.log(`HOLOC-81 live scale: ${list.projects[1].work.facts} beta facts; first GET ${Math.round(first)} ms (reads + attribution), refresh ${Math.round(refresh)} ms, cached timeline ${Math.round(timeline)} ms`);
    await h.app.close();
  } finally { s.close(); }
});
