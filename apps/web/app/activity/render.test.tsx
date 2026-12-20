import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CrankBadge, ModeBadge, ProjectActivity, RecentProjects, SourceDisclosure, SourceInspector, Sources } from "./activity-view";
import { AgentsView } from "../hub/agents-view";
import { TimelineMarkers } from "./timeline-markers";
import type { Agent, AgentsPayload } from "../hub/types";
import type { Timeline } from "./model";
import { AgentsExperience } from "../hub/agents-experience";
const render = <P extends object>(component: FunctionComponent<P>, props: NoInfer<P>) => renderToStaticMarkup(createElement(component, props));
test("source disclosure is explicit, private-read copy distinguishes observations from receipts", () => {
  const props = { projectId: "alpha", window: "24h" as const, fact: { id: "event-1" }, clientId: "" };
  const closed = render(SourceDisclosure, props);
  assert.match(closed, /Inspect source record/); assert.doesNotMatch(closed, /Structured source record/);
  const opened = render(SourceInspector, props);
  assert.match(opened, /not an independent delivery receipt or frozen history/);
  assert.match(opened, /Operator sign-in unavailable/);
});
test("primary render defaults to Recent projects without the legacy agent canvas", () => {
  const html = render(AgentsExperience, { focused: createElement("div", {}, "legacy-focus-sentinel") });
  assert.match(html, /Recent projects/); assert.match(html, /aria-current="page"/);
  assert.doesNotMatch(html, /legacy-focus-sentinel/); assert.match(html, /agents=hierarchy/); assert.match(html, /view=projects/);
  assert.match(render(AgentsExperience, { focus: "director", focused: createElement("div", {}, "preserved-focus") }), /preserved-focus/);
});
test("empty loading render never manufactures quiet or work and defaults timeline to 24h", () => {
  assert.match(render(RecentProjects, {}), /Reading project activity/);
  const html = render(ProjectActivity, { projectId: "alpha" });
  assert.match(html, /aria-pressed="true">24h/); assert.match(html, /Reading 24h activity/); assert.doesNotMatch(html, /activity-marker/);
});
test("mode details preserve default, declared, legacy alias, unavailable and commit provenance", () => {
  const commit = "a".repeat(40);
  assert.match(render(ModeBadge, { mode: { state: "ok", mode: "develop", provenance: "default", commit } }), /confirmed absent · default/);
  assert.match(render(ModeBadge, { mode: { state: "ok", mode: "develop", provenance: "declared", legacyAlias: "steady", commit } }), /steady alias/);
  for (const mode of ["develop", "launch", "polish", "live"] as const) assert.match(render(ModeBadge, { mode: { state: "ok", mode, provenance: "declared", commit } }), new RegExp(mode, "i"));
  assert.match(render(ModeBadge, { mode: { state: "unavailable", reason: "Declaration unreadable" } }), /Unavailable/);
});
test("stale negative inventory and source observations are explicit, never fresh no-open claims", () => {
  const html = render(CrankBadge, { crank: { open: false, bindings: 0 }, source: { state: "stale", snapshotAt: "2026-11-28T12:00:00Z" } });
  assert.match(html, /last-known inventory/); assert.doesNotMatch(html, /No open Crank observed/);
  assert.match(render(CrankBadge, { crank: { open: false, bindings: 0 }, source: { state: "down" } }), /Crank unavailable/);
  assert.match(render(Sources, { sources: { events: { state: "stale", snapshotAt: "2026-11-28T12:00:00Z", ageSeconds: 6 } } }), /events: stale/);
});
test("all agent-focus project controls use encoded native homes; dependency map is separate", () => {
  const agent: Agent = { id: "director", name: "Director", role: "director", declaredRole: "director", state: "idle", signal: "quiet", active: false, gateway: "unknown", reportsTo: "ceo", reportsBasis: "recorded", evidence: [], project: { id: "opaque/id", name: "Project name", repoPath: "/fixture/alpha", indexed: true, basis: "project_path" } };
  const data: AgentsPayload = { generatedAt: "2026-11-28T12:00:00Z", sources: [], agents: [agent, { ...agent, id: "inactive-pm", role: "pm" }], contractors: [{ id: "contractor", parent: "director", via: "scope", state: "running", ref: "fixture" }], events: [], stats: { agents: 2, active: 0, noProject: 0, contractors: 1, waiting: 0 } };
  for (const focus of ["director", "inactive", "contractor"]) {
    const html = render(AgentsView, { data, now: Date.parse(data.generatedAt), focus, onFocus: () => {} });
    assert.match(html, /href="\/projects\/opaque%2Fid"/);
    assert.doesNotMatch(html, /<button[^>]*>Project name<\/button>|<button[^>]*>Open project<\/button>/);
    if (focus === "director") {
      assert.match(html, /href="\/projects\/opaque%2Fid">Open project<\/a>/);
      assert.match(html, /href="\/\?view=projects&amp;focus=opaque%2Fid">Dependency map<\/a>/);
      assert.match(html, /href="\/settings\?agent=director"/);
    }
  }
});
test("unmeasured coincident timeline renders one failure-aware cluster, never occluding fact buttons", () => {
  const at = "2026-11-28T11:00:00Z";
  const timeline = { axis: { from: "2026-11-28T00:00:00Z", to: "2026-11-28T12:00:00Z" }, coverage: { state: "incomplete", capped: false, queriedFrom: at }, work: Array.from({ length: 4 }, (_, i) => ({ id: `coincident-${i}`, at, outcome: i === 0 ? "failed" : "completed", kind: "tool", actor: "director", type: "bloodbank.agent.tool.completed", basis: "path" })) } as Timeline;
  const html = render(TimelineMarkers, { timeline, onSelect: () => {} });
  assert.match(html, /4 work facts, 1 explicit failures/); assert.match(html, /activity-cluster is-failed/);
  assert.equal((html.match(/<button/g) ?? []).length, 1);
  for (let i = 0; i < 4; i++) assert.match(html, new RegExp(`coincident-${i}`));
});

test("HOLOC-81: a sampled timeline counts each shown fact for its whole slice", () => {
  const at = "2026-11-28T11:00:00Z";
  const timeline = { axis: { from: "2026-11-28T00:00:00Z", to: "2026-11-28T12:00:00Z" }, coverage: { state: "incomplete", capped: false, queriedFrom: at }, workCapped: true,
    work: Array.from({ length: 2 }, (_, i) => ({ id: `slice-${i}`, at, outcome: i === 0 ? "failed" : "completed", kind: "tool", actor: "director", type: "bloodbank.agent.tool.completed", basis: "path", represents: { facts: 40, failed: i === 0 ? 30 : 0 } })) } as Timeline;
  const html = render(TimelineMarkers, { timeline, onSelect: () => {} });
  assert.match(html, /80 work facts, 30 explicit failures/);
  assert.match(html, />× 80<\/button>/);
});
