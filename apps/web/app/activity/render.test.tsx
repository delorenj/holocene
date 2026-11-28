import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CrankBadge, ModeBadge, ProjectActivity, RecentProjects, Sources } from "./activity-view";
import { AgentsExperience } from "../hub/agents-experience";
const render = <P extends object>(component: FunctionComponent<P>, props: NoInfer<P>) => renderToStaticMarkup(createElement(component, props));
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
