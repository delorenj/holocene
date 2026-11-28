import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import type { ProjectRecord } from "./hub-model.js";
import { committedDeclaration } from "./products.js";
import type { ActivityRow as StoreActivityRow } from "./event-store.js";
import {
  createProjectActivity,
  defaultCrankReader,
  registerProjectActivityRoutes,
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
  assert.match(scrubbed.sources.registry.detail, /<ref>/);
  assert.match(scrubbed.sources.registry.detail, /<email>/);
  assert.match(scrubbed.sources.registry.detail, /<path>/);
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
  assert.equal(body.work[0].cwd, "/repos/alpha");
  assert.deepEqual(body.actors, [{ actor: "alpha-pm", facts: 2, lastAt: "2026-11-28T10:30:00.000Z" }]);
  assert.deepEqual(body.metadata.map((m: { kind: string }) => m.kind), ["crank-check", "crank-open"]);
  assert.equal(body.coverage.state, "incomplete", "retention begins after the window start");
  assert.match(body.coverage.detail, /unobserved, not quiet/);
  assert.equal(body.coverage.earliestCollectedAt, "2026-11-27T13:00:00Z", "source timestamps pass through unrewritten");
  assert.equal(body.lastWorkAt, "2026-11-28T10:30:00.000Z");
  assert.ok(!JSON.stringify(body).includes("reply_text"));

  const t1h = await h.get("/api/modules/project-activity/alpha/timeline?window=1h");
  assert.deepEqual(t1h.work, [], "both facts are outside 1h; quiet under observed coverage is not fabricated work");
  assert.equal(t1h.coverage.state, "observed");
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
    for (const raw of ["mode: [launch]\n", "mode: {value: live}\n", "mode: null\n", "mode: 123\n", "mode: true\n", "mode: ''\n"]) {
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
