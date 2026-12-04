import assert from "node:assert/strict";
import { test } from "node:test";
import { agentsTab, coverageSegments, markerGroups, position, recentRows, type Fact, type ActivityPayload } from "./model";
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
const factAt = (id: string, milliseconds: number): Fact => ({ id, at: new Date(Date.parse(axis.from) + milliseconds).toISOString(), type: "bloodbank.agent.tool.completed", kind: "tool", outcome: id.endsWith("0") ? "failed" : "completed", actor: "director", basis: "verified path" });
test("coincident and near-neighbour bursts preserve distinct immutable facts in stable groups", () => {
  for (const count of [4, 500]) for (const step of [0, 1000]) {
    const facts = Array.from({ length: count }, (_, i) => factAt(`burst-${i}`, 3600000 + i * step));
    const groups = markerGroups(facts, axis, 1200);
    assert.equal(groups.length, 1); assert.equal(groups[0].facts.length, count);
    assert.ok(groups[0].facts.some((f) => f.outcome === "failed"));
    assert.deepEqual(markerGroups([...facts].reverse(), axis, 1200), groups);
    assert.equal(groups[0].left, (groups[0].from + groups[0].to) / 2);
  }
});
test("width-aware groups keep every 44px hit target disjoint at phone/desktop and preserve time gaps", () => {
  const facts = Array.from({ length: 500 }, (_, i) => factAt(`fact-${i}`, i * 173123));
  for (const width of [180, 250, 1200]) {
    const groups = markerGroups(facts, axis, width);
    assert.equal(groups.flatMap((g) => g.facts).length, facts.length);
    const boxes = groups.flatMap((g) => g.facts.length <= 3 ? g.facts.map((f, lane) => ({ x: position(f.at, axis)! * width / 100, y: lane * 46 })) : [{ x: g.left * width / 100, y: 0 }]);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) assert.ok(Math.abs(boxes[i].x - boxes[j].x) >= 44 || Math.abs(boxes[i].y - boxes[j].y) >= 44);
  }
  const sparse = markerGroups([factAt("a", 3600000), factAt("b", 23 * 3600000)], axis, 180);
  assert.equal(sparse.length, 2); assert.ok(sparse[1].left - sparse[0].left > 90);
  assert.equal(markerGroups(facts, axis, 0).length, 1);
  assert.equal(markerGroups([{ ...facts[0], at: "invalid" }, factAt("future", 100 * 3600000)], axis, 300).length, 0);
});

test("HOLOC-89: density totals use exact buckets, bins drop out-of-axis points, clusters merge near failures", async () => {
  const { densityBins, failureClusters, windowTotals, densityPath, smooth, timeParts } = await import("./model");
  const axis = { from: "2026-12-03T00:00:00Z", to: "2026-12-03T10:00:00Z" };
  const buckets = [
    { at: "2026-12-03T00:30:00Z", facts: 40, failed: 0 },
    { at: "2026-12-03T05:00:00Z", facts: 10, failed: 3 },
    { at: "2026-12-03T05:10:00Z", facts: 5, failed: 2 },
    { at: "2026-12-03T09:00:00Z", facts: 7, failed: 1 },
    { at: "2026-12-02T23:00:00Z", facts: 99, failed: 99 }
  ];
  const t = { axis, buckets, work: [] } as never;
  assert.deepEqual(windowTotals({ buckets: buckets.slice(0, 4), work: [] } as never), { facts: 62, failed: 6 });
  const bins = densityBins(t, 10);
  assert.equal(bins.reduce((s, b) => s + b.facts, 0), 62, "the pre-axis bucket is dropped, not clamped");
  assert.deepEqual(bins[0], { facts: 40, failed: 0 });
  assert.deepEqual(bins[5], { facts: 15, failed: 5 });
  const clusters = failureClusters(bins);
  assert.equal(clusters.length, 2);
  assert.deepEqual(clusters.map((c) => c.failed), [5, 1]);
  assert.equal(clusters[0].at, 55);
  // Without buckets, shown facts count for their whole sampled slice.
  const sampled = { axis, work: [{ id: "a", at: "2026-12-03T01:00:00Z", outcome: "failed", represents: { facts: 20, failed: 4 } }] } as never;
  assert.deepEqual(windowTotals(sampled), { facts: 20, failed: 4 });
  const flat = densityPath([0, 0, 0], 100, 50);
  assert.match(flat.ridge, /^M 0 50/);
  assert.ok(!/NaN/.test(densityPath(smooth([1, 9, 2, 0, 5]), 960, 168, 22).area));
  assert.equal(timeParts(null), undefined);
  assert.ok(timeParts("2026-12-03T11:43:00Z")?.time);
});
