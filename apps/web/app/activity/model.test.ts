import assert from "node:assert/strict";
import { test } from "node:test";
import { agentsTab, coverageSegments, position, recentRows, type ActivityPayload } from "./model";
import { projectHref } from "../projects/review-model";
const axis = { from: "2026-11-27T12:00:00Z", to: "2026-11-28T12:00:00Z" };
const coverage = { state: "incomplete" as const, capped: false, queriedFrom: axis.from };
test("real-time positions retain elapsed gaps, endpoints, reject future/invalid values", () => {
  assert.equal(position(axis.from, axis), 0); assert.equal(position(axis.to, axis), 100);
  assert.equal(position("2026-11-27T18:00:00Z", axis), 25);
  assert.equal(position("2026-11-28T00:00:00Z", axis), 50);
  assert.equal(position("invalid", axis), undefined); assert.equal(position("2026-11-29T00:00:00Z", axis), undefined);
  assert.equal(position(axis.from, { from: axis.to, to: axis.from }), undefined);
});
test("missing coverage never means healthy quiet; observed subinterval is proportional", () => {
  assert.deepEqual(coverageSegments(axis, coverage), [{ left: 0, width: 100, state: "unknown" }]);
  const intervals = [{ from: axis.from, to: "2026-11-27T18:00:00Z", state: "observed" as const }];
  assert.deepEqual(coverageSegments(axis, { ...coverage, intervals }), [{ left: 0, width: 25, state: "quiet" }, { left: 25, width: 75, state: "unknown" }]);
  assert.equal(coverageSegments(axis, { ...coverage, capped: true, intervals })[0].state, "unknown");
  assert.equal(coverageSegments(axis, { ...coverage, state: "unavailable", intervals })[0].state, "unknown");
});
test("overlapping unobserved evidence wins rather than manufacturing quiet", () => {
  const segments = coverageSegments(axis, { ...coverage, intervals: [{ ...axis, state: "observed" }, { from: "2026-11-27T18:00:00Z", to: axis.to, state: "unobserved" }] });
  assert.deepEqual(segments.map((s) => s.state), ["quiet", "unknown"]);
});
test("successful HTTP source-down responses retain dated work membership but never retain a current mode claim", () => {
  const good: ActivityPayload = { generatedAt: axis.to, coverage, sources: { registry: { state: "ok" }, crank: { state: "ok" }, events: { state: "ok" } }, unbound: [], projects: [{ id: "alpha", name: "Alpha", href: "/projects/alpha", mode: { state: "ok", mode: "live", provenance: "declared", commit: "a".repeat(40) }, lastWorkAt: axis.to, crank: { open: true, bindings: 1 } }] };
  const down: ActivityPayload = { ...good, generatedAt: "2026-11-28T12:10:00Z", sources: { ...good.sources, events: { state: "down" } }, projects: [] };
  const result = recentRows(down, good);
  assert.equal(result.retained, good); assert.equal(result.rows[0].lastWorkAt, axis.to);
  assert.equal(result.rows[0].mode.state, "unavailable"); assert.equal(result.rows[0].crank.open, false);
  assert.equal(recentRows(down).rows.length, 0); assert.equal(recentRows(good, good).retained, undefined);
  const newlyOpen = { ...good.projects[0], id: "newly-open", lastWorkAt: null, crank: { open: true, bindings: 2 } };
  const combined = recentRows({ ...down, projects: [newlyOpen] }, good);
  assert.deepEqual(combined.rows.map((p) => p.id), ["alpha", "newly-open"]);
  assert.equal(combined.rows[1].crank.bindings, 2); assert.equal(combined.rows[1].mode.state, "ok");
  assert.equal(combined.rows[0].crank.open, false);
});

test("Agents defaults recent, explicit secondary hierarchy, old focus URLs retain agent semantics", () => {
  assert.equal(agentsTab("?view=agents"), "recent"); assert.equal(agentsTab(""), "recent");
  assert.equal(agentsTab("?agents=hierarchy"), "hierarchy"); assert.equal(agentsTab("?focus=director&agents=hierarchy"), "focus");
  assert.equal(agentsTab("?agents=focus"), "focus");
  assert.equal(projectHref("alpha"), "/projects/alpha"); assert.equal(projectHref("opaque/id"), "/projects/opaque%2Fid");
});
