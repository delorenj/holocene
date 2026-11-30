import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectRecord } from "./hub-model.js";
import { CAUSATION_NOW, causationCases, causationModelFacts } from "./project-activity-causation-fixtures.js";
import {
  attributeWorkFacts,
  buildProjectTimeline,
  isMetadataType,
  isTimelineWindow,
  isWorkFactType,
  parseCrankInventory,
  projectModeFromDeclaration,
  resolveCrankPresence,
  selectTimelineFacts,
  sortActivityRows,
  summarizeWork,
  TIMELINE_WORK_CAP,
  unavailableMode,
  validFactTime,
  type ActivityRow,
  type AttributedFact,
  type CrankBinding,
  type TimelineCoverage,
  type WorkFact
} from "./project-activity-model.js";

for (const reverse of [false, true]) for (const c of causationCases) test(`HOLOC-84 repair model: ${c.name}, reverse=${reverse}`, () => {
  const facts = causationModelFacts(c), input = reverse ? [...facts].reverse() : facts;
  for (const expected of c.snapshots) {
    const now = expected.now ?? CAUSATION_NOW + 6000;
    const result = attributeWorkFacts(input, [project("alpha", "/repos/alpha")], now);
    const alpha = result.byProject.get("alpha");
    assert.deepEqual((alpha?.facts ?? []).map((f) => f.id).sort(), [...expected.ids].sort());
    assert.equal(alpha?.lastWorkAtMs ?? null, expected.ids.length ? Math.max(...facts.filter((f) => expected.ids.includes(f.id)).map((f) => Date.parse(f.at!))) : null);
    assert.equal(result.ignoredRoutine, expected.routine);
    assert.equal(result.unknownPurpose, expected.unknown);
    assert.equal(result.rejectedFutureTime, expected.future ?? 0);
    assert.equal(result.rejectedInvalidTime, expected.invalid ?? 0);
  }
});

// Pure-model coverage for HOLOC-77 phase A: attribution per fact, mode matrix,
// union/sort, crank presence and the timeline data contract. No IO here.

const NOW = Date.parse("2026-11-28T12:00:00Z");
const at = (iso: string) => iso;

const project = (id: string, repoPath: string): ProjectRecord => ({ id, name: id, repoPath, indexed: true });

const fact = (over: Partial<WorkFact> & { id: string; at?: string }): WorkFact => ({
  type: "bloodbank.conversation.turn.completed",
  at: at("2026-11-28T10:00:00Z"),
  ...over
});

test("work vs evidence collection: invocations/turns/tools count; ticks, hook receipts, metering and crank checks never do", () => {
  for (const type of [
    "bloodbank.conversation.turn.started",
    "bloodbank.conversation.turn.completed",
    "bloodbank.agent.tool.requested",
    "bloodbank.agent.tool.invoked",
    "bloodbank.agent.tool.completed",
    "bloodbank.agent.invocation.started",
    "bloodbank.agent.invocation.completed",
    "bloodbank.agent.invocation.failed",
    "bloodbank.agent.session.started",
    "bloodbank.agent.session.ended"
  ]) {
    assert.ok(isWorkFactType(type), type);
    assert.ok(!isMetadataType(type), type);
  }
  for (const type of [
    "bloodbank.cron.tick.fired",
    "bloodbank.cron.candybar.invoked",
    "bloodbank.cron.candybar.completed",
    "bloodbank.cron.candybar.failed",
    "bloodbank.cron.candybar.skipped",
    "bloodbank.agent.hook.updated",
    "bloodbank.system.hook.updated",
    "bloodbank.llm.usage.recorded",
    "bloodbank.llm.allowance.observed",
    "bloodbank.crank.binding.created",
    "bloodbank.crank.binding.ended",
    "bloodbank.crank.alert.raised",
    "bloodbank.crank.duty.started",
    "bloodbank.system.process.exited"
  ]) {
    assert.ok(!isWorkFactType(type), type);
    assert.ok(isMetadataType(type), type);
  }
});

test("time validation: calendar-valid zone-bearing stamps pass; impossible dates, zone-less and future times reject", () => {
  assert.deepEqual(validFactTime("2026-11-28T11:59:00Z", NOW), { ms: Date.parse("2026-11-28T11:59:00Z") });
  assert.deepEqual(validFactTime("2026-11-28T07:00:00-05:00", NOW), { ms: Date.parse("2026-11-28T07:00:00-05:00") });
  assert.deepEqual(validFactTime("2026-02-30T10:00:00Z", NOW), { reject: "invalid-time" });
  assert.deepEqual(validFactTime("2026-11-28T10:00:00", NOW), { reject: "invalid-time" });
  assert.deepEqual(validFactTime("not a time", NOW), { reject: "invalid-time" });
  assert.deepEqual(validFactTime(undefined, NOW), { reject: "invalid-time" });
  assert.deepEqual(validFactTime("2026-11-28T12:00:01Z", NOW), { reject: "future-time" });
  assert.deepEqual(validFactTime("2026-11-28T25:00:00Z", NOW), { reject: "invalid-time" });
});

test("mode matrix: declared modes render, steady is the legacy develop alias, confirmed absence is the default", () => {
  const commit = "a".repeat(40);
  const declared = (raw: string) => projectModeFromDeclaration({ raw, commit });
  assert.deepEqual(declared("mode: develop\n"), { state: "ok", mode: "develop", provenance: "declared", commit });
  assert.deepEqual(declared("mode: steady\n"), { state: "ok", mode: "develop", provenance: "declared", legacyAlias: "steady", commit });
  assert.deepEqual(declared("mode: launch\n"), { state: "ok", mode: "launch", provenance: "declared", commit });
  assert.deepEqual(declared("mode: polish\n"), { state: "ok", mode: "polish", provenance: "declared", commit });
  assert.deepEqual(declared("mode: live\nlive:\n  name: X\n"), { state: "ok", mode: "live", provenance: "declared", commit });
  assert.deepEqual(projectModeFromDeclaration({ commit }), { state: "ok", mode: "develop", provenance: "default", commit });
  assert.equal(unavailableMode().state, "unavailable");
});

test("mode matrix: arrays, mappings, null, booleans, numbers and empty strings are unavailable, never coerced", () => {
  const commit = "b".repeat(40);
  for (const raw of [
    "mode: LIVE\n",
    "mode: ' live'\n",
    "mode: 'live '\n",
    "mode: [launch]\n",
    "mode: [steady]\n",
    "mode: [live]\n",
    "mode: {toString: launch}\n",
    "mode: {value: live}\n",
    "mode: null\n",
    "mode: 123\n",
    "mode: true\n",
    "mode: ''\n",
    "mode: [develop]\n",
    "not yaml: [:\n"
  ]) {
    const view = projectModeFromDeclaration({ raw, commit });
    assert.equal(view.state, "unavailable", raw);
    assert.ok(view.reason, raw);
    assert.equal(view.commit, commit, raw);
  }
});

test("crank inventory: only enabled AND alive bindings resolve; binding-created events and enabled policy alone are not open", () => {
  const stdout = JSON.stringify([
    { name: "crank-live", enabled: true, alive: true, projectSlug: "earshot", projectRoot: "/repos/earshot", lastRuns: [{ startedAt: "2026-11-28T11:55:00Z" }, { startedAt: "2026-11-28T11:50:00Z" }] },
    { name: "crank-dead", enabled: true, alive: false, projectSlug: "tolt" },
    { name: "crank-disabled", enabled: false, alive: true, projectSlug: "gruvato" },
    { name: "crank-unbound", enabled: true, alive: true, projectSlug: "ghost", projectRoot: "/repos/ghost" },
    { name: "crank-contradictory", enabled: true, alive: true, projectSlug: "earshot", projectRoot: "/repos/tolt" }
  ]);
  const bindings = parseCrankInventory(stdout);
  const projects = [project("earshot", "/repos/earshot"), project("tolt", "/repos/tolt"), project("gruvato", "/repos/gruvato")];
  const { byProject, unbound } = resolveCrankPresence(bindings, projects);
  assert.equal(byProject.size, 1);
  const earshot = byProject.get("earshot")!;
  assert.equal(earshot.open, true);
  assert.equal(earshot.bindings, 1);
  assert.equal(earshot.lastCheckAt, "2026-11-28T11:55:00.000Z");
  assert.deepEqual(
    unbound.map((u) => [u.name, u.reason]),
    [
      ["crank-unbound", "no canonical PJangler project matches this binding"],
      ["crank-contradictory", "contradictory identity: slug earshot vs path tolt"]
    ]
  );
});

test("crank inventory: malformed payloads reject the whole read instead of a healthy filtered list", () => {
  assert.throws(() => parseCrankInventory("not json"), /not JSON/);
  assert.throws(() => parseCrankInventory("{}"), /not a list/);
  assert.throws(() => parseCrankInventory(JSON.stringify([{ name: "x", enabled: "yes", alive: true }])), /enabled\/alive/);
  assert.throws(() => parseCrankInventory(JSON.stringify([{ enabled: true, alive: true }])), /name/);
  assert.throws(() => parseCrankInventory(JSON.stringify(["row"])), /object/);
});

test("attribution: deepest repository containment wins; actor binding cannot override a verified acted-on repo", () => {
  const projects = [project("33god", "/repos/33god"), project("holocene", "/repos/33god/holocene"), project("other", "/repos/other")];
  const facts = [
    fact({ id: "nested", cwd: "/repos/33god/holocene/apps/api", producer: "hermes-agent:33god-director" }),
    fact({ id: "outer", cwd: "/repos/33god/scripts", at: "2026-11-28T09:00:00Z" })
  ];
  const result = attributeWorkFacts(facts, projects, NOW);
  assert.deepEqual([...result.byProject.keys()].sort(), ["33god", "holocene"]);
  assert.equal(result.byProject.get("holocene")!.facts[0].basis, "path");
  assert.equal(result.byProject.get("33god")!.facts[0].cwd, "/repos/33god/scripts");
});

test("attribution: an unbound director crossing repos keeps earlier history; causal join carries evidence for path-less facts", () => {
  const projects = [project("alpha", "/repos/alpha"), project("beta", "/repos/beta")];
  const corr = "session-1";
  const facts = [
    // A first, then B: the A facts stay A even though the same actor later works in B.
    fact({ id: "a1", at: "2026-11-28T08:00:00Z", cwd: "/repos/alpha", producer: "hermes-agent:director", correlationId: corr }),
    fact({ id: "a2", at: "2026-11-28T08:05:00Z", producer: "hermes-agent:director", correlationId: corr, type: "bloodbank.agent.tool.completed" }),
    fact({ id: "b1", at: "2026-11-28T09:00:00Z", cwd: "/repos/beta", producer: "hermes-agent:director", correlationId: corr }),
    fact({ id: "b2", at: "2026-11-28T09:05:00Z", producer: "hermes-agent:director", correlationId: corr, type: "bloodbank.agent.invocation.completed" })
  ];
  const result = attributeWorkFacts(facts, projects, NOW);
  assert.deepEqual(result.byProject.get("alpha")!.facts.map((f) => f.id), ["a1", "a2"]);
  assert.deepEqual(result.byProject.get("beta")!.facts.map((f) => f.id), ["b1", "b2"]);
  assert.equal(result.byProject.get("alpha")!.facts[1].basis, "causal");
  assert.equal(result.byProject.get("beta")!.facts[1].basis, "causal");
  assert.equal(result.unattributed.total, 0);
});

test("attribution: unknown or contradictory identity is flagged, never spread across every bound project", () => {
  const projects = [project("alpha", "/repos/alpha"), project("beta", "/repos/beta"), project("tied-1", "/repos/same"), project("tied-2", "/repos/same")];
  const facts = [
    fact({ id: "outside", cwd: "/home/nobody/scratch" }),
    fact({ id: "no-path", producer: "hermes-agent:director", correlationId: "lone" }),
    fact({ id: "tied", cwd: "/repos/same/apps" })
  ];
  const result = attributeWorkFacts(facts, projects, NOW);
  assert.equal(result.byProject.size, 0);
  assert.equal(result.unattributed.total, 3);
  const reasons = result.unattributed.sample.map((u) => u.reason);
  assert.ok(reasons.some((r) => r.includes("outside every registered repository")));
  assert.ok(reasons.some((r) => r.includes("no verified path")));
  assert.ok(reasons.some((r) => r.includes("ambiguous repository containment")));
});

test("attribution: replayed events dedupe by identity; out-of-order input sorts by time; future/invalid times reject", () => {
  const projects = [project("alpha", "/repos/alpha")];
  const facts = [
    fact({ id: "late", at: "2026-11-28T10:00:00Z", cwd: "/repos/alpha" }),
    fact({ id: "early", at: "2026-11-28T08:00:00Z", cwd: "/repos/alpha" }),
    fact({ id: "late", at: "2026-11-28T10:00:01Z", cwd: "/repos/alpha" }), // replay with drifted time
    fact({ id: "future", at: "2026-11-28T13:00:00Z", cwd: "/repos/alpha" }),
    fact({ id: "invalid", at: "February 30", cwd: "/repos/alpha" })
  ];
  const result = attributeWorkFacts(facts, projects, NOW);
  assert.equal(result.duplicates, 1);
  assert.equal(result.rejectedFutureTime, 1);
  assert.equal(result.rejectedInvalidTime, 1);
  assert.deepEqual(result.byProject.get("alpha")!.facts.map((f) => f.id), ["early", "late"]);
});

test("attribution: pre-window facts feed the causal join but never count as work in the window", () => {
  const projects = [project("alpha", "/repos/alpha")];
  const corr = "windowed";
  const facts = [
    fact({ id: "old-path", at: "2026-11-20T09:00:00Z", cwd: "/repos/alpha", producer: "hermes-agent:pm", correlationId: corr, invocationId: "anchored" }),
    fact({ id: "joined", at: "2026-11-28T10:00:00Z", producer: "hermes-agent:pm", correlationId: corr, invocationId: "anchored", type: "bloodbank.agent.tool.completed" })
  ];
  const result = attributeWorkFacts(facts, projects, NOW, NOW - 3 * 24 * 60 * 60 * 1000);
  assert.deepEqual(result.byProject.get("alpha")!.facts.map((f) => f.id), ["joined"], "the 8-day-old fact is outside the window");
  assert.equal(result.byProject.get("alpha")!.facts[0].basis, "causal", "the in-window path-less fact still joins the pre-window evidence");
  const unwindowed = attributeWorkFacts(facts, projects, NOW);
  assert.deepEqual(unwindowed.byProject.get("alpha")!.facts.map((f) => f.id), ["old-path", "joined"]);
});

test("union sort: actual work descending, unknown timestamps last, canonical id tie-break", () => {
  const row = (id: string, lastWorkAt: string | null): ActivityRow => ({
    id,
    name: id,
    href: `/projects/${id}`,
    mode: { state: "ok", mode: "develop", provenance: "default", commit: "c" },
    lastWorkAt,
    crank: { open: false, bindings: 0 }
  });
  const sorted = sortActivityRows([
    row("zeta", null),
    row("alpha", "2026-11-28T09:00:00Z"),
    row("beta", "2026-11-28T11:00:00Z"),
    row("gamma", "2026-11-28T09:00:00Z"),
    row("delta", null)
  ]);
  assert.deepEqual(sorted.map((r) => r.id), ["beta", "alpha", "gamma", "delta", "zeta"]);
});

test("timeline: fixed real-time axis, windowed facts, failed facts distinct from quiet, metadata lane separate, caps honest", () => {
  const facts: AttributedFact[] = [
    { id: "old", at: "2026-11-26T10:00:00Z", atMs: Date.parse("2026-11-26T10:00:00Z"), type: "bloodbank.conversation.turn.completed", kind: "turn", outcome: "completed", actor: "pm", basis: "path", cwd: "/repos/alpha" },
    { id: "failed", at: "2026-11-28T10:30:00Z", atMs: Date.parse("2026-11-28T10:30:00Z"), type: "bloodbank.agent.invocation.failed", kind: "invocation", outcome: "failed", actor: "pm", basis: "causal" },
    { id: "work", at: "2026-11-28T11:00:00Z", atMs: Date.parse("2026-11-28T11:00:00Z"), type: "bloodbank.agent.tool.completed", kind: "tool", outcome: "completed", actor: "director", basis: "path", cwd: "/repos/alpha" }
  ];
  const coverage: TimelineCoverage = {
    state: "observed",
    capped: false,
    duplicates: 0,
    rejectedInvalidTime: 0,
    rejectedFutureTime: 0,
    queriedFrom: "2026-11-27T12:00:00Z"
  };
  const t24 = buildProjectTimeline({
    project: project("alpha", "/repos/alpha"),
    facts,
    crank: { open: true, bindings: 1, observedAt: "2026-11-28T12:00:00Z", lastCheckAt: "2026-11-28T11:55:00Z" },
    coverage,
    window: "24h",
    nowMs: NOW
  });
  assert.equal(t24.axis.from, "2026-11-27T12:00:00.000Z");
  assert.equal(t24.axis.to, "2026-11-28T12:00:00.000Z");
  assert.deepEqual(t24.work.map((f) => f.id), ["failed", "work"], "the 26th fact is outside 24h");
  assert.equal(t24.work[0].outcome, "failed", "explicit failure is a fact, not a quiet gap");
  assert.equal(t24.lastWorkAt, "2026-11-28T11:00:00.000Z", "last work spans all facts, not only the window");
  assert.deepEqual(t24.metadata.map((m) => m.kind), ["crank-check", "crank-open"]);
  assert.deepEqual(t24.actors.map((a) => [a.actor, a.facts]), [["director", 1], ["pm", 1]]);
  assert.equal(t24.project.href, "/projects/alpha");
  assert.equal(t24.coverage.state, "observed");
  assert.ok(!("reply_text" in t24) && !("payload" in t24));

  const t3d = buildProjectTimeline({ project: project("alpha", "/repos/alpha"), facts, crank: undefined, coverage, window: "3d", nowMs: NOW });
  assert.deepEqual(t3d.work.map((f) => f.id), ["old", "failed", "work"]);
  assert.deepEqual(t3d.metadata, [], "no crank metadata is fabricated when there is no open binding");

  const t1h = buildProjectTimeline({ project: project("alpha", "/repos/alpha"), facts, crank: undefined, coverage, window: "1h", nowMs: NOW });
  assert.deepEqual(t1h.work.map((f) => f.id), ["work"], "the 10:30 failure is outside the 1h window");
  assert.equal(t1h.axis.from, "2026-11-28T11:00:00.000Z");
});

test("timeline: capped and retention-edge coverage is reported, never empty-quiet for unobserved periods", () => {
  const coverage: TimelineCoverage = {
    state: "incomplete",
    detail: "retention begins after the window start; earlier work is unobserved, not quiet",
    capped: true,
    duplicates: 0,
    rejectedInvalidTime: 0,
    rejectedFutureTime: 0,
    queriedFrom: "2026-11-27T12:00:00Z",
    earliestCollectedAt: "2026-11-27T20:00:00Z",
    historyGapAt: "2026-11-27T21:00:00Z"
  };
  const timeline = buildProjectTimeline({
    project: project("alpha", "/repos/alpha"),
    facts: [],
    crank: undefined,
    coverage,
    window: "24h",
    nowMs: NOW
  });
  assert.equal(timeline.coverage.state, "incomplete");
  assert.match(timeline.coverage.detail!, /unobserved, not quiet/);
  assert.equal(timeline.work.length, 0);
  assert.equal(timeline.lastWorkAt, null);
});

test("review causal identity: exact parent/tool/cause joins, ambiguity and tainted anchors fail closed", () => {
  const projects = [project("alpha", "/repos/alpha"), project("beta", "/repos/beta")];
  const result = attributeWorkFacts([
    fact({ id: "anchor", type: "bloodbank.conversation.turn.started", turnId: "proved-run", cwd: "/repos/alpha", invocationId: "a", toolId: "tool", correlationId: "tool-session", at: "2026-11-28T09:00:00Z" }),
    fact({ id: "child", parentInvocationId: "a", at: "2026-11-28T09:01:00Z" }),
    fact({ id: "tool-result", toolId: "tool", correlationId: "tool-session", at: "2026-11-28T09:02:00Z" }),
    fact({ id: "caused", causationId: "anchor", at: "2026-11-28T09:03:00Z" }),
    fact({ id: "bad-path", cwd: "/unknown", invocationId: "a", at: "2026-11-28T09:04:00Z" }),
    fact({ id: "tainted", invocationId: "a", at: "2026-11-28T09:05:00Z" }),
    fact({ id: "conflict-a", cwd: "/repos/alpha", invocationId: "shared", at: "2026-11-28T09:06:00Z" }),
    fact({ id: "conflict-b", cwd: "/repos/beta", invocationId: "shared", at: "2026-11-28T09:07:00Z" }),
    fact({ id: "conflict-end", invocationId: "shared", at: "2026-11-28T09:08:00Z" }),
    fact({ id: "canonical-conflict", cwd: "/repos/alpha", projectId: "beta", at: "2026-11-28T09:09:00Z" })
  ], projects, NOW);
  // Known direct history remains, but unknown paths poison borrowed anchors.
  assert.ok(result.byProject.get("alpha")!.facts.some((f) => f.id === "anchor"));
  assert.deepEqual(result.byProject.get("alpha")!.facts.filter((f) => ["child", "tool-result", "caused"].includes(f.id)).map((f) => f.id), ["child", "tool-result", "caused"], "later unknown path does not rewrite earlier causal history");
  for (const id of ["tainted", "conflict-end", "canonical-conflict"]) {
    assert.ok(![...result.byProject.values()].some((p) => p.facts.some((f) => f.id === id)), id);
  }
  const safe = attributeWorkFacts([
    fact({ id: "anchor", type: "bloodbank.conversation.turn.started", turnId: "safe-run", cwd: "/repos/alpha", invocationId: "safe", toolId: "safe-tool", correlationId: "tool-session" }),
    fact({ id: "child", parentInvocationId: "safe", at: "2026-11-28T10:01:00Z" }),
    fact({ id: "tool-result", toolId: "safe-tool", correlationId: "tool-session", at: "2026-11-28T10:02:00Z" }),
    fact({ id: "cause", causationId: "anchor", at: "2026-11-28T10:03:00Z" })
  ], projects, NOW);
  assert.deepEqual(safe.byProject.get("alpha")!.facts.map((f) => f.id), ["anchor", "child", "tool-result", "cause"]);
  const nested = attributeWorkFacts([
    fact({ id: "root", cwd: "/repos/alpha", invocationId: "parent" }),
    fact({ id: "child-start", invocationId: "child", parentInvocationId: "parent", at: "2026-11-28T10:01:00Z" }),
    fact({ id: "child-end", invocationId: "child", at: "2026-11-28T10:02:00Z" }),
    fact({ id: "grandchild", parentInvocationId: "child", at: "2026-11-28T10:03:00Z" })
  ], projects, NOW);
  assert.deepEqual(nested.byProject.get("alpha")!.facts.map((f) => f.id), ["root", "child-start", "child-end", "grandchild"]);
});

test("review classification: monitoring purposes and their children never count; ambiguous scheduled work is explicit unknown", () => {
  const projects = [project("alpha", "/repos/alpha")];
  const result = attributeWorkFacts([
    fact({ id: "start", type: "bloodbank.conversation.turn.started", correlationId: "s", turnId: "t", cwd: "/repos/alpha", routine: true }),
    fact({ id: "tool", type: "bloodbank.agent.tool.completed", correlationId: "s", cwd: "/repos/alpha", at: "2026-11-28T10:01:00Z" }),
    fact({ id: "end", type: "bloodbank.conversation.turn.completed", correlationId: "s", turnId: "t", cwd: "/repos/alpha", at: "2026-11-28T10:02:00Z" }),
    fact({ id: "scheduled", cwd: "/repos/alpha", scheduled: true, at: "2026-11-28T10:03:00Z" }),
    fact({ id: "silent-unknown", cwd: "/repos/alpha", noReply: true, at: "2026-11-28T10:03:30Z" }),
    fact({ id: "session", type: "bloodbank.agent.session.started", cwd: "/repos/alpha", at: "2026-11-28T10:04:00Z" })
  ], projects, NOW);
  assert.equal(result.byProject.size, 0);
  assert.equal(result.ignoredRoutine, 3);
  assert.equal(result.unknownPurpose, 2);
});

test("review session continuity expires instead of borrowing an arbitrarily old cwd", () => {
  const result = attributeWorkFacts([
    fact({ id: "old", cwd: "/repos/alpha", correlationId: "s", at: "2026-11-28T08:00:00Z" }),
    fact({ id: "unknown", correlationId: "s", at: "2026-11-28T11:00:00Z" })
  ], [project("alpha", "/repos/alpha")], NOW);
  assert.equal(result.unattributed.total, 1);
  assert.equal(result.byProject.get("alpha")!.lastWorkAtMs, Date.parse("2026-11-28T08:00:00Z"));
});

test("window vocabulary is exactly 1h, 24h and 3d", () => {
  assert.ok(isTimelineWindow("1h") && isTimelineWindow("24h") && isTimelineWindow("3d"));
  for (const bad of ["", "1d", "24", "3h", "7d", "1H", " 24h"]) assert.ok(!isTimelineWindow(bad), bad);
});

test("rereview R1: native turn/tool identities require producer, real session and thread scope", () => {
  const projects = [project("alpha", "/repos/alpha"), project("beta", "/repos/beta")];
  for (const key of ["turnId", "toolId"] as const) {
    for (const boundary of ["session", "producer", "thread", "absent"] as const) {
      const base = { producer: "hermes-agent:director", correlationId: "session-a", threadId: "thread-a", [key]: "native-0" };
      const other = boundary === "session" ? { ...base, correlationId: "session-b" }
        : boundary === "producer" ? { ...base, producer: "hermes-agent:other" }
        : boundary === "thread" ? { ...base, threadId: "thread-b" }
        : { [key]: "native-0" };
      const result = attributeWorkFacts([
        fact({ id: "anchor", ...base, cwd: "/repos/alpha" }),
        fact({ id: "unrelated", ...other, at: "2026-11-28T10:01:00Z" })
      ], projects, NOW);
      assert.deepEqual(result.byProject.get("alpha")!.facts.map((f) => f.id), ["anchor"], `${key}/${boundary}`);
      assert.equal(result.unattributed.total, 1, `${key}/${boundary}`);
      const routine = attributeWorkFacts([
        fact({ id: "routine", ...base, cwd: "/repos/beta", routine: true }),
        fact({ id: "work", ...other, cwd: "/repos/alpha", workPurpose: true, at: "2026-11-28T10:01:00Z" })
      ], projects, NOW);
      assert.deepEqual(routine.byProject.get("alpha")!.facts.map((f) => f.id), ["work"], `${key}/${boundary}/purpose`);
      assert.equal(routine.ignoredRoutine, 1);
    }
  }
});

test("rereview SPEC R1: purpose propagates across exact invocation, parent and cause even with direct project anchors", () => {
  const projects = [project("alpha", "/repos/alpha")];
  for (const classification of [{ routine: true }, { scheduled: true }, { scheduled: true, workPurpose: true }]) {
    const result = attributeWorkFacts([
      fact({ id: "root", type: "bloodbank.agent.invocation.started", invocationId: "check", cwd: "/repos/alpha", ...classification }),
      fact({ id: "parent-child", parentInvocationId: "check", cwd: "/repos/alpha", at: "2026-11-28T10:01:00Z" }),
      fact({ id: "caused-child", causationId: "root", projectId: "alpha", at: "2026-11-28T10:02:00Z" }),
      fact({ id: "terminal", type: "bloodbank.agent.invocation.completed", invocationId: "check", projectId: "alpha", at: "2026-11-28T10:03:00Z" })
    ], projects, NOW);
    if ("workPurpose" in classification) assert.equal(result.byProject.get("alpha")!.facts.length, 4);
    else assert.equal(result.byProject.size, 0);
    assert.equal(result.ignoredRoutine, "routine" in classification ? 4 : 0);
    assert.equal(result.unknownPurpose, !("routine" in classification) && !("workPurpose" in classification) ? 4 : 0);
  }
});

test("rereview R3: explicit child session inherits parent purpose, not every later turn in that session", () => {
  const result = attributeWorkFacts([
    fact({ id: "monitor", type: "bloodbank.conversation.turn.started", correlationId: "parent", turnId: "check", routine: true, cwd: "/repos/alpha" }),
    fact({ id: "child-start", type: "bloodbank.agent.invocation.started", correlationId: "parent", invocationId: "child", parentInvocationId: "parent", childSessionId: "child", cwd: "/repos/alpha", at: "2026-11-28T10:01:00Z" }),
    fact({ id: "child-tool", type: "bloodbank.agent.tool.completed", correlationId: "child", invocationId: "child", cwd: "/repos/alpha", at: "2026-11-28T10:02:00Z" }),
    fact({ id: "child-end", type: "bloodbank.conversation.turn.completed", correlationId: "child", turnId: "first", cwd: "/repos/alpha", at: "2026-11-28T10:03:00Z" }),
    fact({ id: "child-return", type: "bloodbank.agent.invocation.completed", correlationId: "child", invocationId: "child", causationId: "child-end", cwd: "/repos/alpha", at: "2026-11-28T10:03:30Z" }),
    fact({ id: "parent-end", type: "bloodbank.conversation.turn.completed", correlationId: "parent", turnId: "check", cwd: "/repos/alpha", at: "2026-11-28T10:04:00Z" }),
    fact({ id: "new-start", type: "bloodbank.conversation.turn.started", correlationId: "child", turnId: "second", causationId: "child-end", workPurpose: true, cwd: "/repos/alpha", at: "2026-11-28T10:05:00Z" }),
    fact({ id: "new-tool", type: "bloodbank.agent.tool.completed", correlationId: "child", invocationId: "child", cwd: "/repos/alpha", at: "2026-11-28T10:06:00Z" }),
    fact({ id: "new-end", type: "bloodbank.conversation.turn.completed", correlationId: "child", turnId: "second", cwd: "/repos/alpha", at: "2026-11-28T10:07:00Z" })
  ], [project("alpha", "/repos/alpha")], NOW);
  assert.equal(result.ignoredRoutine, 6);
  assert.deepEqual(result.byProject.get("alpha")!.facts.map((f) => f.id), ["new-start", "new-tool", "new-end"]);
});

test("rereview R5: immutable event causes preserve earlier cross-repo history; only future unqualified borrowing becomes ambiguous", () => {
  const projects = [project("alpha", "/repos/alpha"), project("beta", "/repos/beta")];
  const earlier = [
    fact({ id: "a", invocationId: "same", cwd: "/repos/alpha", at: "2026-11-28T09:00:00Z" }),
    fact({ id: "a-tool", invocationId: "same", causationId: "a", at: "2026-11-28T09:01:00Z" })
  ];
  const before = attributeWorkFacts(earlier, projects, NOW);
  const after = attributeWorkFacts([
    ...earlier,
    fact({ id: "b", invocationId: "same", causationId: "a-tool", cwd: "/repos/beta", at: "2026-11-28T09:05:00Z" }),
    fact({ id: "b-tool", invocationId: "same", causationId: "b", at: "2026-11-28T09:06:00Z" }),
    fact({ id: "ambiguous", invocationId: "same", at: "2026-11-28T09:07:00Z" }),
    fact({ id: "precise-old-cause", invocationId: "same", causationId: "a-tool", at: "2026-11-28T09:08:00Z" })
  ].reverse(), projects, NOW);
  assert.deepEqual(after.byProject.get("alpha")!.facts.slice(0, 2), before.byProject.get("alpha")!.facts);
  assert.deepEqual(after.byProject.get("beta")!.facts.map((f) => f.id), ["b", "b-tool"]);
  assert.equal(after.byProject.get("alpha")!.facts.at(-1)!.id, "precise-old-cause");
  assert.equal(after.unattributed.total, 1);
  assert.match(after.unattributed.sample[0].reason, /ambiguous/);
});

test("rereview A3: supplied unknown Crank slug or root cannot silently borrow its matching other field", () => {
  const result = resolveCrankPresence([
    { name: "bad-slug", enabled: true, alive: true, projectSlug: "unknown", projectRoot: "/repos/alpha" },
    { name: "bad-root", enabled: true, alive: true, projectSlug: "alpha", projectRoot: "/not-registered" },
    { name: "root-only", enabled: true, alive: true, projectRoot: "/repos/alpha" }
  ], [project("alpha", "/repos/alpha")]);
  assert.equal(result.unbound.length, 2);
  assert.ok(result.unbound.every((b) => b.reason.includes("does not match")));
  assert.equal(result.byProject.get("alpha")!.bindings, 1);
});

for (const [nativeSessionId, correlationId] of [
  ["20261128_130000_a1b2c3", "ff7ad6fc-d14a-55cc-8029-88a37b625134"],
  ["88000000-0000-4000-8000-000000000001", "88000000-0000-4000-8000-000000000001"],
  ["arbitrary-native-session", "different-envelope-correlation"]
]) test(`temporal native boundaries: ${nativeSessionId} preserves work across reused turn/tool ids`, () => {
  const session = { nativeSessionId, correlationId, producer: "hermes-agent:alpha-pm" };
  const turn = (id: string, minute: number, start: boolean, routine = false) => fact({
    ...session, id, at: `2026-11-28T11:${String(minute).padStart(2, "0")}:00Z`,
    type: `bloodbank.conversation.turn.${start ? "started" : "completed"}`,
    threadId: nativeSessionId, turnId: "repeatable-turn", cwd: "/repos/alpha",
    ...(start ? routine ? { routine: true } : { workPurpose: true } : {})
  });
  const tool = (id: string, minute: number, cause: string) => fact({
    ...session, id, at: `2026-11-28T11:0${minute}:00Z`, type: "bloodbank.agent.tool.completed",
    invocationId: nativeSessionId, toolId: "repeatable-fallback", cwd: "/repos/alpha", causationId: cause
  });
  const work = [turn("start", 0, true), tool("tool", 1, "start"), turn("end", 2, false)];
  const before = attributeWorkFacts(work, [project("alpha", "/repos/alpha")], NOW);
  const after = attributeWorkFacts([...work,
    { ...turn("monitor", 5, true, true), causationId: "end" },
    tool("check", 6, "monitor"), { ...turn("silent", 7, false), noReply: true }
  ].reverse(), [project("alpha", "/repos/alpha")], NOW);
  assert.deepEqual(after.byProject.get("alpha")!.facts, before.byProject.get("alpha")!.facts);
  assert.equal(after.byProject.get("alpha")!.facts.length, 3);
  assert.equal(after.ignoredRoutine, 3);
});

// Equal-time regression for the returned F1 verdict: one source instant can
// hold a whole turn, and the id tie-break can invert the producer's causal
// order. The explicit scalar cause chain must order the group so the turn's
// run closes before any later turn; a later routine append must not rewrite
// earlier work. Ids are arbitrary here — only causation supplies the order.
test("equal-time causal order: an id-inverted turn closes its run; a later routine append cannot erase earlier work", () => {
  const projects = [project("alpha", "/repos/alpha")];
  const session = { producer: "hermes-agent:director", correlationId: "corr-equal", threadId: "native-equal" };
  const T0 = "2026-11-28T11:00:00Z", T1 = "2026-11-28T11:05:00Z";
  // Ids deliberately sort tool < end < start so plain id order inverts causality.
  const work = [
    fact({ ...session, id: "w-zzz-start", type: "bloodbank.conversation.turn.started", turnId: "work", cwd: "/repos/alpha", workPurpose: true, at: T0 }),
    fact({ ...session, id: "w-aaa-tool", type: "bloodbank.agent.tool.completed", invocationId: "native-equal", nativeSessionId: "native-equal", toolId: "repeated-call", cwd: "/repos/alpha", causationId: "w-zzz-start", at: T0 }),
    fact({ ...session, id: "w-mmm-end", type: "bloodbank.conversation.turn.completed", turnId: "work", cwd: "/repos/alpha", causationId: "w-aaa-tool", at: T0 })
  ];
  const monitor = (cwd: string) => [
    fact({ ...session, id: "m-zzz-start", type: "bloodbank.conversation.turn.started", turnId: "check", cwd, routine: true, causationId: "w-mmm-end", at: T1 }),
    fact({ ...session, id: "m-aaa-tool", type: "bloodbank.agent.tool.completed", invocationId: "native-equal", nativeSessionId: "native-equal", toolId: "repeated-call", cwd, causationId: "m-zzz-start", at: T1 }),
    fact({ ...session, id: "m-mmm-end", type: "bloodbank.conversation.turn.completed", turnId: "check", cwd, noReply: true, causationId: "m-aaa-tool", at: T1 })
  ];
  const before = attributeWorkFacts(work, projects, NOW);
  assert.deepEqual(before.byProject.get("alpha")!.facts.map((f) => f.id), ["w-zzz-start", "w-aaa-tool", "w-mmm-end"], "causal order inside one instant");
  assert.equal(before.byProject.get("alpha")!.lastWorkAtMs, Date.parse(T0));
  for (const laterCwd of ["/repos/alpha", "/unbound-scratch"]) {
    const after = attributeWorkFacts([...work, ...monitor(laterCwd)].reverse(), projects, NOW);
    assert.deepEqual(after.byProject.get("alpha")!.facts, before.byProject.get("alpha")!.facts, `earlier facts keep ids, order and times after a later monitoring turn in ${laterCwd}`);
    assert.equal(after.byProject.get("alpha")!.lastWorkAtMs, before.byProject.get("alpha")!.lastWorkAtMs);
    assert.equal(after.ignoredRoutine, 3, laterCwd);
    assert.equal(after.unknownPurpose, 0, laterCwd);
    assert.equal(after.unattributed.total, 0, laterCwd);
  }
});

test("equal-time fallback: groups without proven causes keep deterministic id order; cycles cannot reorder", () => {
  const projects = [project("alpha", "/repos/alpha")];
  const T0 = "2026-11-28T11:00:00Z";
  const plain = attributeWorkFacts([
    fact({ id: "z-independent", cwd: "/repos/alpha", at: T0 }),
    fact({ id: "a-independent", cwd: "/repos/alpha", at: T0 })
  ], projects, NOW);
  assert.deepEqual(plain.byProject.get("alpha")!.facts.map((f) => f.id), ["a-independent", "z-independent"]);
  const cyclic = [
    fact({ id: "b-cycle", cwd: "/repos/alpha", causationId: "a-cycle", at: T0 }),
    fact({ id: "a-cycle", cwd: "/repos/alpha", causationId: "b-cycle", at: T0 })
  ];
  const forward = attributeWorkFacts(cyclic, projects, NOW);
  const reversed = attributeWorkFacts([...cyclic].reverse(), projects, NOW);
  assert.deepEqual(forward.byProject.get("alpha")!.facts.map((f) => f.id), ["a-cycle", "b-cycle"], "cycles fall back to id order");
  assert.deepEqual(reversed.byProject.get("alpha")!.facts, forward.byProject.get("alpha")!.facts, "input order cannot change the outcome");
});

test("causal membership: late terminal closes its own reused-turn episode, not the active monitor", () => {
  const scope = { correlationId: "overlap", producer: "hermes-agent:director", nativeSessionId: "raw", threadId: "raw" };
  const result = attributeWorkFacts([
    fact({ ...scope, id: "work-start", type: "bloodbank.conversation.turn.started", turnId: "reused", cwd: "/repos/alpha", workPurpose: true }),
    fact({ ...scope, id: "monitor", type: "bloodbank.conversation.turn.started", turnId: "reused", routine: true, cwd: "/repos/alpha", causationId: "work-start", at: "2026-11-28T10:01:00Z" }),
    fact({ ...scope, id: "late-end", turnId: "reused", cwd: "/repos/alpha", causationId: "work-start", at: "2026-11-28T10:02:00Z" }),
    fact({ ...scope, id: "monitor-tool", type: "bloodbank.agent.tool.completed", invocationId: "raw", cwd: "/repos/alpha", at: "2026-11-28T10:03:00Z" })
  ].reverse(), [project("alpha", "/repos/alpha")], NOW);
  assert.deepEqual(result.byProject.get("alpha")!.facts.map((f) => f.id).sort(), ["late-end", "work-start"]);
  assert.equal(result.ignoredRoutine, 2);
});

test("causal membership: an absent external cause with direct evidence stands alone; future and cyclic causes stay unknown", () => {
  const scope = { correlationId: "partial", producer: "hermes-agent:director" };
  const result = attributeWorkFacts([
    fact({ ...scope, id: "start", type: "bloodbank.conversation.turn.started", turnId: "work", cwd: "/repos/alpha", workPurpose: true }),
    fact({ ...scope, id: "missing", type: "bloodbank.agent.tool.completed", cwd: "/repos/alpha", causationId: "not-retained", at: "2026-11-28T10:01:00Z" }),
    fact({ ...scope, id: "future-cause", type: "bloodbank.agent.tool.completed", cwd: "/repos/alpha", causationId: "later", at: "2026-11-28T10:01:00Z" }),
    fact({ ...scope, id: "later", cwd: "/repos/alpha", workPurpose: true, at: "2026-11-28T10:02:00Z" }),
    fact({ ...scope, id: "cycle-a", type: "bloodbank.agent.tool.completed", cwd: "/repos/alpha", causationId: "cycle-b", at: "2026-11-28T10:03:00Z" }),
    fact({ ...scope, id: "cycle-b", type: "bloodbank.agent.tool.completed", cwd: "/repos/alpha", causationId: "cycle-a", at: "2026-11-28T10:03:00Z" }),
    fact({ ...scope, id: "own-positive", type: "bloodbank.agent.tool.completed", cwd: "/repos/beta", causationId: "absent", scheduled: true, workPurpose: true, at: "2026-11-28T10:04:00Z" })
  ], [project("alpha", "/repos/alpha"), project("beta", "/repos/beta")], NOW);
  const alpha = result.byProject.get("alpha")!.facts;
  // HOLOC-84: "not-retained" is absent from the store, not a negative signal.
  // The tool stands on its own verified cwd at its source instant; it neither
  // borrows the active work run nor gets a resolved cause invented for it.
  assert.deepEqual(alpha.map((f) => f.id), ["start", "missing", "later"]);
  const missing = alpha.find((f) => f.id === "missing")!;
  assert.equal(missing.basis, "path");
  assert.equal(missing.at, "2026-11-28T10:01:00.000Z");
  assert.equal(missing.atMs, Date.parse("2026-11-28T10:01:00Z"));
  assert.deepEqual(result.byProject.get("beta")!.facts.map((f) => f.id), ["own-positive"], "own purpose/path remains usable independently of a missing cause");
  // A cause retained at a future time and mutual cycles stay genuinely unknown.
  assert.equal(result.unknownPurpose, 3);
  assert.equal(result.unattributed.total, 0);
});

// HOLOC-84: external causes are ids outside the retained store, not stored
// events. Absence alone is not negative purpose evidence; unambiguous direct
// canonical/path evidence stands at the fact's own source instant.
test("HOLOC-84: absent external cause never blanks unambiguous canonical or verified-cwd evidence", () => {
  const result = attributeWorkFacts([
    // Canonical identity evidence (gateway-style repo scalar).
    fact({ id: "canonical", type: "bloodbank.repo.task.updated", producer: "n8n-plane-webhook", projectId: "alpha", causationId: "external-webhook", at: "2026-11-28T10:00:00Z" }),
    // Verified cwd evidence (a hook-shaped work fact).
    fact({ id: "cwd", type: "bloodbank.agent.tool.requested", correlationId: "session-x", cwd: "/repos/alpha", causationId: "external-invocation", at: "2026-11-28T10:05:00Z" })
  ], [project("alpha", "/repos/alpha")], NOW);
  const alpha = result.byProject.get("alpha")!.facts;
  assert.deepEqual(alpha.map((f) => f.id), ["canonical", "cwd"]);
  assert.equal(alpha[0].basis, "canonical");
  assert.equal(alpha[1].basis, "path");
  assert.equal(alpha[1].atMs, Date.parse("2026-11-28T10:05:00Z"), "attributed at the source timestamp, never collection time");
  assert.equal(result.byProject.get("alpha")!.lastWorkAtMs, Date.parse("2026-11-28T10:05:00Z"));
  assert.equal(result.unknownPurpose, 0);
  assert.equal(result.unattributed.total, 0);
});

test("HOLOC-84: repo task created/updated from external webhook causes are attributable changes that advance recency", () => {
  const webhook = (id: string, type: string, at: string) => fact({
    id, type, producer: "n8n-plane-webhook", projectId: "alpha", causationId: `plane-delivery-${id}`, taskId: "11111111-1111-4111-8111-111111111111", taskKey: "HOLOC-84", at
  });
  const result = attributeWorkFacts([
    webhook("created", "bloodbank.repo.task.created", "2026-11-28T10:00:00Z"),
    webhook("updated", "bloodbank.repo.task.updated", "2026-11-28T10:30:00Z")
  ], [project("alpha", "/repos/alpha"), project("beta", "/repos/beta")], NOW);
  const alpha = result.byProject.get("alpha")!;
  assert.deepEqual(alpha.facts.map((f) => f.id), ["created", "updated"]);
  assert.ok(alpha.facts.every((f) => f.kind === "change" && f.basis === "canonical"));
  assert.deepEqual(alpha.facts.map((f) => f.taskKey), ["HOLOC-84", "HOLOC-84"]);
  assert.equal(alpha.lastWorkAtMs, Date.parse("2026-11-28T10:30:00Z"), "the newest external-cause change drives lastWorkAt");
  assert.equal(result.unknownPurpose, 0);
});

// A first tool.requested names its invocation as cause; that invocation is not
// a stored event id. Both owner dialects count on direct cwd evidence.
for (const [name, shape] of [
  ["Claude Code", { cli: "claude", actorType: "agent_cli", correlationId: "c2a5e3f4-1111-4000-8000-00000000000a", nativeSessionId: "c2a5e3f4-1111-4000-8000-00000000000a", toolId: "toolu_012q8oV85YEa2ACbkbuW9aRp" }],
  ["Hermes", { producer: "hermes-agent:alpha-pm", cli: "hermes", actorType: "agent_cli", correlationId: "hermes-corr", threadId: "hermes-native", nativeSessionId: "hermes-native", invocationId: "hermes-native", toolId: "call-84" }]
] as const) test(`HOLOC-84: first tool.requested whose cause names an absent invocation counts as work (${name} shape)`, () => {
  const result = attributeWorkFacts([
    fact({ ...shape, id: "first-tool", type: "bloodbank.agent.tool.requested", cwd: "/repos/alpha", causationId: "invocation-not-in-store", at: "2026-11-28T10:07:00Z" })
  ], [project("alpha", "/repos/alpha")], NOW);
  const alpha = result.byProject.get("alpha")!.facts;
  assert.deepEqual(alpha.map((f) => f.id), ["first-tool"]);
  assert.equal(alpha[0].kind, "tool");
  assert.equal(alpha[0].outcome, "started");
  assert.equal(alpha[0].basis, "path");
  assert.equal(result.byProject.get("alpha")!.lastWorkAtMs, Date.parse("2026-11-28T10:07:00Z"));
  assert.equal(result.unknownPurpose, 0);
});

test("HOLOC-84: absent-cause promotion never promotes routine, uncertain scheduled/silent, missing or contradictory evidence", () => {
  const result = attributeWorkFacts([
    // Routine evidence stays routine even with a verified cwd.
    fact({ id: "routine-check", type: "bloodbank.agent.tool.completed", correlationId: "s", cwd: "/repos/alpha", routine: true, causationId: "absent-1", at: "2026-11-28T10:00:00Z" }),
    // Scheduled-only and silent-only scalars stay genuinely unknown.
    fact({ id: "scheduled-tick", type: "bloodbank.agent.tool.completed", correlationId: "s", cwd: "/repos/alpha", scheduled: true, causationId: "absent-2", at: "2026-11-28T10:01:00Z" }),
    fact({ id: "silent", type: "bloodbank.conversation.turn.completed", correlationId: "s", cwd: "/repos/alpha", noReply: true, causationId: "absent-3", at: "2026-11-28T10:02:00Z" }),
    fact({ id: "scheduled-silent", type: "bloodbank.conversation.turn.completed", correlationId: "s", cwd: "/repos/alpha", scheduled: true, noReply: true, causationId: "absent-4", at: "2026-11-28T10:03:00Z" }),
    // An absent cause without any project evidence stays unknown, not invented.
    fact({ id: "no-evidence", type: "bloodbank.agent.tool.completed", correlationId: "s", causationId: "absent-5", at: "2026-11-28T10:04:00Z" }),
    // Contradictory canonical-vs-path identity stays unspread.
    fact({ id: "contradictory", type: "bloodbank.repo.task.created", correlationId: "s", cwd: "/repos/alpha", projectId: "beta", causationId: "absent-6", at: "2026-11-28T10:05:00Z" }),
    // A positive control: verified cwd evidence alone counts.
    fact({ id: "control", type: "bloodbank.agent.tool.completed", correlationId: "s", cwd: "/repos/alpha", causationId: "absent-7", at: "2026-11-28T10:06:00Z" })
  ], [project("alpha", "/repos/alpha"), project("beta", "/repos/beta")], NOW);
  assert.deepEqual(result.byProject.get("alpha")!.facts.map((f) => f.id), ["control"]);
  assert.equal(result.ignoredRoutine, 2, "routine check and scheduled+silent tick stay excluded");
  assert.equal(result.unknownPurpose, 4, "scheduled-only, silent-only, evidence-less and contradictory stay unknown");
  assert.equal(result.unattributed.total, 0);
});

test("causal membership: contradictory native turn and observed cause is unknown, not a routine/work bridge", () => {
  const scope = { correlationId: "conflicting-turns", producer: "hermes-agent:director" };
  const result = attributeWorkFacts([
    fact({ ...scope, id: "work", type: "bloodbank.conversation.turn.started", turnId: "work", workPurpose: true, cwd: "/repos/alpha" }),
    fact({ ...scope, id: "monitor", type: "bloodbank.conversation.turn.started", turnId: "check", routine: true, cwd: "/repos/alpha", at: "2026-11-28T10:01:00Z" }),
    fact({ ...scope, id: "conflict", type: "bloodbank.agent.tool.completed", turnId: "check", causationId: "work", cwd: "/repos/alpha", at: "2026-11-28T10:02:00Z" })
  ], [project("alpha", "/repos/alpha")], NOW);
  assert.deepEqual(result.byProject.get("alpha")!.facts.map((f) => f.id), ["work"]);
  assert.equal(result.ignoredRoutine, 1); assert.equal(result.unknownPurpose, 1);
});

// F3: missing causal scalars use only the observed, bounded compatibility path.
// A coarse terminal instant is inclusive while active, uncertain after closure;
// explicit work remains work and a later independent tool is not swallowed.
for (const position of ["before-terminal", "after-terminal"] as const) test(`no-cause terminal boundary: ${position} never fabricates monitoring work`, () => {
  const scope = { producer: "hermes-agent:director", correlationId: "coarse-terminal" };
  const instant = "2026-11-28T11:05:00Z";
  const facts = [
    fact({ ...scope, id: "a-monitor", type: "bloodbank.conversation.turn.started", turnId: "monitor", at: instant, routine: true, cwd: "/repos/alpha" }),
    fact({ ...scope, id: "m-terminal", causationId: "a-monitor", turnId: "monitor", at: instant, noReply: true, cwd: "/repos/alpha" }),
    fact({ ...scope, id: position === "before-terminal" ? "b-tool" : "z-tool", type: "bloodbank.agent.tool.completed", at: instant, cwd: "/repos/alpha" }),
    fact({ ...scope, id: "later-genuine-tool", type: "bloodbank.agent.tool.completed", at: "2026-11-28T11:06:00Z", cwd: "/repos/alpha" }),
    fact({ ...scope, id: "z-positive", type: "bloodbank.agent.tool.completed", at: instant, workPurpose: true, scheduled: true, cwd: "/repos/beta" })
  ];
  for (const reverse of [false, true]) {
    const result = attributeWorkFacts(reverse ? [...facts].reverse() : facts, [project("alpha", "/repos/alpha"), project("beta", "/repos/beta")], NOW);
    assert.deepEqual(result.byProject.get("alpha")!.facts.map(f => f.id), ["later-genuine-tool"]);
    assert.deepEqual(result.byProject.get("beta")!.facts.map(f => f.id), ["z-positive"]);
    assert.equal(result.ignoredRoutine, position === "before-terminal" ? 3 : 2);
    assert.equal(result.unknownPurpose, position === "before-terminal" ? 0 : 1);
  }
});

for (const join of ["invocation", "command", "own-purpose", "unproven-invocation"] as const) {
  test(`exact purpose before native fallback: ${join} cannot bridge independent work to monitoring`, () => {
    const scope = { producer: "hermes-agent:director", correlationId: "native-correlation", nativeSessionId: "raw-session" };
    const instant = "2026-11-28T11:05:00Z";
    const own = fact({ id: "exact-start", type: "bloodbank.agent.invocation.started", invocationId: "independent", commandId: "independent", correlationId: "gateway", cwd: "/repos/alpha", workPurpose: join !== "unproven-invocation", scheduled: join !== "unproven-invocation", at: "2026-11-28T11:04:00Z" });
    for (const toolId of ["b-tool", "z-tool"]) {
      const tool = fact({ ...scope, id: toolId, type: "bloodbank.agent.tool.completed", cwd: "/repos/alpha", at: instant,
        invocationId: join === "invocation" || join === "unproven-invocation" ? "independent" : "raw-session",
        ...(join === "command" ? { commandId: "independent" } : {}), ...(join === "own-purpose" ? { workPurpose: true, scheduled: true } : {}) });
      const append = [
        fact({ ...scope, id: "a-monitor", type: "bloodbank.conversation.turn.started", turnId: "monitor", routine: true, cwd: "/repos/alpha", at: instant }),
        tool,
        fact({ ...scope, id: "m-terminal", turnId: "monitor", causationId: "a-monitor", noReply: true, cwd: "/repos/alpha", at: instant }),
        fact({ ...scope, id: "c-monitor-tool", type: "bloodbank.agent.tool.completed", invocationId: "raw-session", cwd: "/repos/alpha", at: instant })
      ];
      const before = attributeWorkFacts([own], [project("alpha", "/repos/alpha")], NOW);
      for (const reverse of [false, true]) {
        const facts = [own, ...append];
        const result = attributeWorkFacts(reverse ? [...facts].reverse() : facts, [project("alpha", "/repos/alpha")], NOW);
        const work = result.byProject.get("alpha")!.facts;
        assert.deepEqual(work.filter(f => f.id === own.id), before.byProject.get("alpha")!.facts, "approximate monitoring cannot erase exact earlier invocation");
        assert.deepEqual(work.map(f => f.id).sort(), (join === "unproven-invocation" ? [own.id] : [own.id, toolId]).sort());
        assert.equal(result.ignoredRoutine, 3);
        assert.equal(result.unknownPurpose, join === "unproven-invocation" ? 1 : 0);
      }
    }
  });
}

test("exact routine invocation is not overridden by approximate work continuity or propagated back into it", () => {
  const scope = { producer: "hermes-agent:director", correlationId: "parallel-work", nativeSessionId: "native" };
  const root = fact({ id: "check-root", type: "bloodbank.agent.invocation.started", invocationId: "exact-check", routine: true, cwd: "/repos/alpha", at: "2026-11-28T11:04:00Z" });
  for (const toolId of ["b-check-tool", "z-check-tool"]) {
    const facts = [root,
      fact({ ...scope, id: "a-work", type: "bloodbank.conversation.turn.started", turnId: "work", workPurpose: true, cwd: "/repos/alpha", at: "2026-11-28T11:05:00Z" }),
      fact({ ...scope, id: toolId, type: "bloodbank.agent.tool.completed", invocationId: "exact-check", cwd: "/repos/alpha", at: "2026-11-28T11:05:00Z" }),
      fact({ ...scope, id: "m-work-end", turnId: "work", causationId: "a-work", cwd: "/repos/alpha", at: "2026-11-28T11:05:00Z" })
    ];
    for (const reverse of [false, true]) {
      const result = attributeWorkFacts(reverse ? [...facts].reverse() : facts, [project("alpha", "/repos/alpha")], NOW);
      assert.deepEqual(result.byProject.get("alpha")!.facts.map(f => f.id).sort(), ["a-work", "m-work-end"]);
      assert.equal(result.ignoredRoutine, 2); assert.equal(result.unknownPurpose, 0);
    }
  }
});

test("unknown repeated native tool ids remain non-unique even with a native turn scalar but no start", () => {
  const result = attributeWorkFacts([
    fact({ id: "work", correlationId: "same", turnId: "repeatable", toolId: "same", cwd: "/repos/alpha" }),
    fact({ id: "monitor", correlationId: "same", turnId: "repeatable", toolId: "same", routine: true, cwd: "/repos/alpha", at: "2026-11-28T10:02:00Z" })
  ], [project("alpha", "/repos/alpha")], NOW);
  assert.deepEqual(result.byProject.get("alpha")!.facts.map(f => f.id), ["work"]);
  assert.equal(result.ignoredRoutine, 1);
});

test("known turn evidence preserves pathless tool request/result pairing without borrowing across a later turn", () => {
  const session = { correlationId: "same", nativeSessionId: "raw-session", producer: "hermes-agent:director" };
  const result = attributeWorkFacts([
    fact({ ...session, id: "start", type: "bloodbank.conversation.turn.started", turnId: "one", at: "2026-11-28T10:00:00Z" }),
    fact({ ...session, id: "request", type: "bloodbank.agent.tool.requested", invocationId: "raw-session", toolId: "same", cwd: "/repos/alpha", at: "2026-11-28T10:01:00Z" }),
    fact({ ...session, id: "result", type: "bloodbank.agent.tool.completed", invocationId: "raw-session", toolId: "same", at: "2026-11-28T10:02:00Z" }),
    fact({ ...session, id: "next", type: "bloodbank.conversation.turn.started", turnId: "two", routine: true, cwd: "/repos/beta", at: "2026-11-28T10:03:00Z" }),
    fact({ ...session, id: "next-result", type: "bloodbank.agent.tool.completed", invocationId: "raw-session", toolId: "same", at: "2026-11-28T10:04:00Z" })
  ], [project("alpha", "/repos/alpha"), project("beta", "/repos/beta")], NOW);
  assert.deepEqual(result.byProject.get("alpha")!.facts.map(f => f.id), ["request", "result"]);
  assert.equal(result.byProject.get("alpha")!.facts[1].basis, "causal");
  assert.equal(result.unattributed.total, 1, "later request context cannot backdate an earlier pathless start");
  assert.equal(result.ignoredRoutine, 2);
});

test("explicit non-UUID child-session edge preserves routine inheritance across canonical envelope aliases", () => {
  const result = attributeWorkFacts([
    fact({ id: "monitor", type: "bloodbank.conversation.turn.started", correlationId: "canonical-parent", nativeSessionId: "raw-parent", threadId: "raw-parent", turnId: "check", routine: true, cwd: "/repos/alpha" }),
    fact({ id: "spawn", type: "bloodbank.agent.invocation.started", correlationId: "canonical-parent", nativeSessionId: "raw-parent", invocationId: "raw-child", childSessionId: "raw-child", parentInvocationId: "raw-parent", cwd: "/repos/alpha", at: "2026-11-28T10:01:00Z" }),
    fact({ id: "tool", type: "bloodbank.agent.tool.completed", correlationId: "canonical-child", nativeSessionId: "raw-child", invocationId: "raw-child", toolId: "repeated", cwd: "/repos/alpha", at: "2026-11-28T10:02:00Z" }),
    fact({ id: "end", correlationId: "canonical-child", nativeSessionId: "raw-child", threadId: "raw-child", turnId: "child-check", cwd: "/repos/alpha", at: "2026-11-28T10:03:00Z" })
  ], [project("alpha", "/repos/alpha")], NOW);
  assert.equal(result.ignoredRoutine, 4);
  assert.equal(result.byProject.size, 0);
});

test("uncertain tool ids without known turn evidence cannot join ownership or share purpose", () => {
  const result = attributeWorkFacts([
    fact({ id: "work", type: "bloodbank.agent.tool.completed", correlationId: "same", toolId: "repeatable", cwd: "/repos/alpha" }),
    fact({ id: "pathless", type: "bloodbank.agent.tool.completed", correlationId: "same", toolId: "repeatable", at: "2026-11-28T10:01:00Z" }),
    fact({ id: "monitor", type: "bloodbank.agent.tool.completed", correlationId: "same", toolId: "repeatable", routine: true, cwd: "/repos/alpha", at: "2026-11-28T10:02:00Z" })
  ], [project("alpha", "/repos/alpha")], NOW);
  assert.deepEqual(result.byProject.get("alpha")!.facts.map(f => f.id), ["work"]);
  assert.equal(result.unattributed.total, 1);
  assert.equal(result.ignoredRoutine, 1);
});

// HOLOC-81: a busy window keeps its shape; the summary carries what list and timeline read.
const tool = (i: number, atMs: number, over: Partial<AttributedFact> = {}): AttributedFact => ({
  id: `t${String(i).padStart(6, "0")}`, at: new Date(atMs).toISOString(), atMs, type: "bloodbank.agent.tool.completed",
  kind: "tool", outcome: "completed", actor: "pm", basis: "path", ...over
});

test("timeline over the cap: one fact per slice of the axis, failures first, total kept", () => {
  const DAY = 24 * 60 * 60 * 1000;
  // 2,000 facts in the last hour, plus one two days ago and a failure among the recent ones.
  const facts = [tool(0, NOW - 2 * DAY), ...Array.from({ length: 2000 }, (_, i) => tool(i + 1, NOW - 3_600_000 + i * 1_800))];
  facts[1500] = { ...facts[1500], outcome: "failed" };
  const t3d = selectTimelineFacts(facts, "3d", NOW);
  assert.equal(t3d.total, 2001);
  assert.ok(t3d.facts.length <= TIMELINE_WORK_CAP);
  assert.equal(t3d.facts[0].id, "t000000", "the lone fact two days back survives sampling");
  assert.ok(t3d.facts.some((f) => f.outcome === "failed"), "an explicit failure wins its slice");
  assert.equal(t3d.buckets.reduce((n, b) => n + b.facts, 0), 2001, "bucket totals count every fact, sampled or not");
  assert.equal(t3d.buckets.reduce((n, b) => n + b.failed, 0), 1);
  assert.equal(t3d.buckets.length, t3d.facts.length, "one shown fact per non-empty slice");
  const t1h = selectTimelineFacts(facts, "1h", NOW);
  assert.equal(t1h.total, 2000);
  assert.ok(t1h.facts[0].atMs < NOW - 3_000_000 && t1h.facts.at(-1)!.atMs > NOW - 60_000, "spread across the hour, not the newest 500");
  const timeline = buildProjectTimeline({ project: project("alpha", "/repos/alpha"), facts, crank: undefined, window: "3d", nowMs: NOW,
    coverage: { state: "incomplete", capped: false, duplicates: 0, rejectedInvalidTime: 0, rejectedFutureTime: 0, queriedFrom: "x" } });
  assert.equal(timeline.workCapped, true);
  assert.deepEqual(timeline.work.map((f) => f.id), t3d.facts.map((f) => f.id));
  // A shown fact stands for its slice; actor counts are exact, not counts of shown facts.
  assert.equal(timeline.work.reduce((n, f) => n + f.represents!.facts, 0), 2001);
  assert.equal(timeline.work.reduce((n, f) => n + f.represents!.failed, 0), 1);
  assert.deepEqual(timeline.actors.map((a) => [a.actor, a.facts]), [[facts[0].actor, 2001]]);
  // Slices are fixed in time: 15 s later the same facts are shown for every slice both reads cover fully.
  const later = selectTimelineFacts(facts, "1h", NOW + 15_000);
  const keptLater = new Set(later.facts.map((f) => f.id));
  const inner = t1h.facts.filter((f) => f.atMs > NOW - 3_600_000 + 30_000);
  assert.ok(inner.length > 100 && inner.every((f) => keptLater.has(f.id)), "a refresh keeps showing the same facts");
  for (const w of ["1h", "24h", "3d"] as const) for (const at of [NOW, NOW + 7_777, NOW + 15_000]) {
    assert.ok(selectTimelineFacts(facts, w, at).facts.length <= TIMELINE_WORK_CAP, `${w} stays within the cap at any instant`);
  }
  const few = selectTimelineFacts(facts.slice(0, 10), "3d", NOW);
  assert.deepEqual(few.facts.map((f) => f.id), facts.slice(0, 10).map((f) => f.id), "under the cap every fact is kept");
});

test("work summary: the timeline built from it equals the one built from every fact", () => {
  const facts = [
    ...Array.from({ length: 1200 }, (_, i) => tool(i, NOW - 60_000 * (i + 1), i % 7 === 0 ? { taskId: "0f8fad5b-d9cb-469f-a165-70867728950e", taskKey: `HOLOC-${i}` } : {})),
    tool(5000, NOW - 2 * 86_400_000, { taskId: "7c9e6679-7425-40de-944b-e07fc1f90ae7" })
  ];
  const result = { byProject: new Map([["alpha", { facts, lastWorkAtMs: NOW - 60_000, bases: new Set<AttributedFact["basis"]>(["path"]) }]]),
    ignoredRoutine: 0, unknownPurpose: 0, duplicates: 0, rejectedInvalidTime: 0, rejectedFutureTime: 0, unattributed: { total: 0, sample: [] } };
  const summary = summarizeWork(result, NOW);
  const work = summary.byProject.get("alpha")!;
  assert.equal(work.facts, 1201);
  assert.deepEqual(work.bases, ["path"]);
  assert.deepEqual(work.links.map((l) => l.taskId), ["0f8fad5b-d9cb-469f-a165-70867728950e", "7c9e6679-7425-40de-944b-e07fc1f90ae7"]);
  assert.equal(work.links[0].taskKey, "HOLOC-1197", "a link carries its latest task key");
  const coverage: TimelineCoverage = { state: "incomplete", capped: false, duplicates: 0, rejectedInvalidTime: 0, rejectedFutureTime: 0, queriedFrom: "x" };
  for (const window of ["1h", "24h", "3d"] as const) {
    const full = buildProjectTimeline({ project: project("alpha", "/repos/alpha"), facts, crank: undefined, coverage, window, nowMs: NOW });
    const summarized = buildProjectTimeline({ project: project("alpha", "/repos/alpha"), work, crank: undefined, coverage, window, nowMs: NOW });
    assert.deepEqual(summarized, full, window);
  }
});
