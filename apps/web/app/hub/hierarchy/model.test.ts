import test from "node:test";
import assert from "node:assert/strict";
import { merge, type OrgTree } from "@holocene/org-model";
import { buildHierarchy, boundsOf, descendants, fitHierarchy, layoutHierarchy, revealSelectedAncestors, visibleNodes, type HierarchyInput, type HierarchyNode } from "./model";

const n = (id: string, children: HierarchyNode[] = []): HierarchyNode => ({ id, label: id, kind: "agent", detail: "", diagnostics: [], children });
const registry = (id: string) => ({ agentId: id, displayName: id, projectPath: `/unrelated/${id}`, repo: id });
const a = (id: string, project?: string, boss = "ceo"): HierarchyInput["agents"][number] => ({ id, name: id, reportsTo: boss, reportsBasis: "recorded", project: project ? { id: project, name: project, repoPath: "/not-for-grouping", indexed: true, basis: "project_path" } : undefined });
const org = (): OrgTree => merge({ config: { ceo: { display_name: "Not a replacement for Jarad" }, departments: [{ id: "platform", name: "Platform", manager: "director", members: ["quiet", "nested"] }, { id: "business", name: "Business", manager: "other" }] }, agents: ["director", "quiet", "nested", "other", "orphan"].map(registry), generatedAt: "2026-11-28T12:00:00Z", source: "fixture" });
const sample = (): HierarchyInput => ({ org: org(), agents: [a("director", "platform"), a("quiet", "quiet-project", "director"), a("nested", "nested-project", "quiet"), a("other", "other-project"), a("orphan")], projects: ["platform", "quiet-project", "nested-project", "other-project", "no-pm"].map((id) => ({ id, name: id })) });
const parentOf = (tree: HierarchyNode, id: string) => { const l = layoutHierarchy(tree); return l.nodes.get(id)?.parentId; };
const assertFit = (l: ReturnType<typeof layoutHierarchy>, id: string, width: number, height: number) => {
  const f = fitHierarchy(l, id, { width, height });
  assert.ok(f);
  assert.ok(Number.isFinite(f.scale + f.x + f.y));
  for (const k of f.ids) {
    const r = l.nodes.get(k)!.rect;
    assert.ok(r.x * f.scale + f.x >= -0.0001);
    assert.ok(r.y * f.scale + f.y >= -0.0001);
    assert.ok((r.x + r.width) * f.scale + f.x <= width + 0.0001);
    assert.ok((r.y + r.height) * f.scale + f.y <= height + 0.0001);
  }
  return f;
};

test("uses authoritative org-model departments and recorded hub reporting plus canonical project joins; quiet and no-PM survive", () => {
  const h = buildHierarchy(sample());
  assert.equal(h.root.label, "Jarad");
  assert.equal(parentOf(h.root, "agent:quiet"), "agent:director");
  assert.equal(parentOf(h.root, "agent:nested"), "agent:quiet");
  assert.equal(parentOf(h.root, "project:quiet-project"), "agent:quiet");
  assert.equal(parentOf(h.root, "project:no-pm"), "diagnostics:unassigned");
  assert.equal(parentOf(h.root, "agent:orphan"), "diagnostics:unassigned");
  assert.equal(layoutHierarchy(h.root).order.filter((id) => id.startsWith("project:")).length, 5);
});
test("input reorder does not change hierarchy, geometry, links or canonical ids", () => {
  const input = sample(), reordered = sample();
  reordered.agents.reverse(); reordered.projects.reverse(); reordered.org!.root.children.reverse();
  for (const d of reordered.org!.root.children) d.children.reverse();
  assert.deepEqual(buildHierarchy(input), buildHierarchy(reordered));
  assert.deepEqual(layoutHierarchy(buildHierarchy(input).root), layoutHierarchy(buildHierarchy(reordered).root));
});
test("multiple owners, duplicate projects, missing org, unknown hub joins stay explicit rather than pick an arbitrary grouping", () => {
  const input = sample();
  input.agents.push(a("other", "quiet-project"));
  input.projects.push({ id: "platform", name: "conflicting" });
  const h = buildHierarchy(input), l = layoutHierarchy(h.root);
  assert.equal(l.nodes.get("project:quiet-project")?.parentId, "diagnostics:unassigned");
  assert.match(l.nodes.get("project:quiet-project")!.node.diagnostics.join(" "), /Ambiguous/);
  assert.equal(l.nodes.get("project:platform")?.parentId, "diagnostics:unassigned");
  const absent = buildHierarchy({ ...input, org: undefined });
  assert.match(absent.diagnostics.join(" "), /unavailable/);
  assert.equal(parentOf(absent.root, "agent:quiet"), "diagnostics:unassigned");
  assert.equal(layoutHierarchy(absent.root).order.filter((id) => id.startsWith("project:")).length, 5);
});
test("missing, self, cross-department and cyclic reporting never hangs or silently relabels departments", () => {
  for (const boss of ["missing", "quiet", "other"]) {
    const input = sample(); input.agents[1].reportsTo = boss;
    const h = buildHierarchy(input), l = layoutHierarchy(h.root);
    assert.match(l.nodes.get("agent:quiet")!.node.diagnostics.join(" "), /missing|self|crosses/);
    assert.equal(l.nodes.get("agent:quiet")?.parentId, "department:dept%3Aplatform");
  }
  const input = sample(); input.agents[0].reportsTo = "nested";
  const reordered = sample(); reordered.agents[0].reportsTo = "nested"; reordered.agents.reverse(); reordered.org!.root.children.reverse();
  assert.deepEqual(buildHierarchy(input), buildHierarchy(reordered));
  const l = layoutHierarchy(buildHierarchy(input).root);
  assert.equal(new Set(l.order).size, l.order.length);
  assert.ok(l.order.includes("project:nested-project"));
});
test("duplicate org placement is diagnostic and unassigned; hidden/absent agents are not resurrected by hub", () => {
  const input = sample();
  input.org!.root.children[1].children.push({ ...input.org!.root.children[0].children[1] });
  input.agents.push(a("hidden-agent", "hidden-project")); input.projects.push({ id: "hidden-project", name: "hidden-project" });
  const h = buildHierarchy(input), l = layoutHierarchy(h.root);
  assert.match(h.diagnostics.join(" "), /Ambiguous organization placement/);
  assert.equal(l.nodes.has("agent:hidden-agent"), false);
  assert.equal(l.nodes.get("project:hidden-project")?.parentId, "diagnostics:unassigned");
});
test("org-model manager membership is reused when hub parent was only inferred, never repo-path grouping", () => {
  const input = sample(); input.agents[1].reportsBasis = "inferred"; input.agents[1].reportsTo = "other";
  const h = buildHierarchy(input);
  assert.equal(parentOf(h.root, "agent:quiet"), "agent:director");
});
test("root, branch, repeated selection and leaf use exactly full descendant bounds independent of siblings", () => {
  const l = layoutHierarchy(n("root", [n("branch", [n("leaf-a"), n("leaf-b")]), n("sibling")]));
  assert.deepEqual(descendants(l, "branch"), ["branch", "leaf-a", "leaf-b"]);
  assert.equal(descendants(l, "root").length, 5);
  assert.deepEqual(descendants(l, "leaf-a"), ["leaf-a"]);
  const fit = assertFit(l, "branch", 800, 600);
  assert.deepEqual(fit, assertFit(l, "branch", 800, 600));
  const sibling = l.nodes.get("sibling")!;
  sibling.rect.x = 10000000;
  assert.deepEqual(fit, assertFit(l, "branch", 800, 600));
  assert.deepEqual(fit.bounds, boundsOf(l, ["branch", "leaf-a", "leaf-b"]));
  assertFit(l, "leaf-a", 375, 420);
});
test("collapsed descendants retain geometry and fit bounds; selection fallback never produces invalid transforms", () => {
  const l = layoutHierarchy(n("root", [n("branch", [n("deep", [n("leaf")])]), n("other")]));
  const before = assertFit(l, "branch", 390, 420);
  assert.deepEqual(visibleNodes(l, new Set(["branch"])), ["root", "branch", "other"]);
  assert.deepEqual(assertFit(l, "branch", 390, 420), before);
  assert.deepEqual(fitHierarchy(l, "unknown-id", { width: 390, height: 420 }), fitHierarchy(l, "root", { width: 390, height: 420 }));
  assert.equal(fitHierarchy(layoutHierarchy(), "unknown", { width: 500, height: 500 }), null);
  assert.equal(layoutHierarchy(n("", [])).nodes.size, 0);
});
test("controlled selection reveals strict folded ancestors without unfolding the selected node or unrelated branches", () => {
  const l = layoutHierarchy(n("root", [n("branch", [n("selected", [n("leaf")])]), n("other", [n("unrelated")])]));
  const folded = new Set(["root", "branch", "selected", "other", "removed"]);
  const before = assertFit(l, "selected", 320, 420);
  const reconciled = revealSelectedAncestors(l, "selected", folded);
  assert.deepEqual([...reconciled], ["selected", "other", "removed"]);
  assert.deepEqual([...folded], ["root", "branch", "selected", "other", "removed"]);
  assert.ok(visibleNodes(l, reconciled).includes("selected"));
  assert.ok(!visibleNodes(l, reconciled).includes("leaf"));
  assert.deepEqual(assertFit(l, "selected", 320, 420), before);
  assert.equal(revealSelectedAncestors(l, "selected", reconciled), reconciled);
  assert.equal(revealSelectedAncestors(l, "root", folded), folded);
  assert.equal(revealSelectedAncestors(l, "unknown", folded), folded);
  assert.equal(revealSelectedAncestors(layoutHierarchy(), "unknown", folded), folded);
});
test("unchanged selection reparented under a folded ancestor is revealed from the new layout ancestry", () => {
  const first = layoutHierarchy(n("root", [n("one", [n("selected", [n("leaf")])]), n("two")]));
  const second = layoutHierarchy(n("root", [n("one"), n("two", [n("selected", [n("leaf")])])]));
  const folded = new Set(["two", "selected"]);
  assert.equal(revealSelectedAncestors(first, "selected", folded), folded);
  assert.ok(!visibleNodes(second, folded).includes("selected"));
  const reconciled = revealSelectedAncestors(second, "selected", folded);
  assert.deepEqual([...reconciled], ["selected"]);
  assert.ok(visibleNodes(second, reconciled).includes("selected"));
  assert.ok(!visibleNodes(second, reconciled).includes("leaf"));
  assert.deepEqual(assertFit(second, "selected", 390, 420).ids, ["selected", "leaf"]);
});
test("deep and wide Composite traversal is iterative; all descendants fit phone and inspector-constrained desktop", () => {
  let deep = n("leaf"); for (let i = 0; i < 3000; i++) deep = n(`level-${i}`, [deep]);
  const d = layoutHierarchy(deep); assert.equal(d.order.length, 3001);
  for (const [w, h] of [[390, 420], [900, 650], [40, 40]]) assertFit(d, deep.id, w, h);
  const wide = layoutHierarchy(n("wide", Array.from({ length: 1000 }, (_, i) => n(`leaf-${i}`))));
  assert.equal(wide.order.length, 1001); assertFit(wide, "wide", 390, 420); assertFit(wide, "wide", 1440, 900);
});
test("zero/hidden/nonfinite viewport is deferred, tiny valid viewports and resize are absolute without drift", () => {
  const l = layoutHierarchy(n("root", [n("branch", [n("leaf")])]));
  for (const [width, height] of [[0, 800], [800, 0], [-1, 2], [NaN, 100], [100, Infinity]]) assert.equal(fitHierarchy(l, "root", { width, height }), null);
  assertFit(l, "root", 1, 1);
  const f = assertFit(l, "branch", 1000, 700);
  assertFit(l, "branch", 320, 420); assertFit(l, "branch", 720, 700);
  assert.deepEqual(f, assertFit(l, "branch", 1000, 700));
});
test("stale position objects are not a geometry input and data updates preserve keyed selection", () => {
  const root = Object.assign(n("root", [n("branch", [n("leaf")])]), { x: Infinity, y: NaN, positions: { branch: { x: -100000, y: 99999 } } });
  const before = layoutHierarchy(root), after = layoutHierarchy(n("root", [n("branch", [n("leaf"), n("new")])]));
  assert.deepEqual(before.nodes.get("root")!.rect, layoutHierarchy(n("root", [n("branch", [n("leaf")])])).nodes.get("root")!.rect);
  assert.deepEqual(assertFit(after, "branch", 390, 420).ids, ["branch", "leaf", "new"]);
});
test("duplicate department rows preserve unique quiet members instead of silently dropping the second row", () => {
  const input = sample();
  const d = input.org!.root.children[0];
  input.org!.root.children.push({ ...d, children: [{ ...d.children[0], id: "additional-quiet", displayName: "Additional quiet", agentRef: undefined }] });
  const h = buildHierarchy(input), l = layoutHierarchy(h.root);
  assert.ok(l.nodes.has("agent:additional-quiet"));
  assert.match(h.diagnostics.join(" "), /Duplicate department/);
});
test("invalid canonical project identifiers are diagnosed, while opaque valid canonical ids remain exact", () => {
  const h = buildHierarchy({ org: org(), agents: [], projects: [{ id: "", name: "bad" }, { id: "\ud800", name: "bad unicode" }, { id: "opaque / % identity", name: "Exact identity" }] });
  const l = layoutHierarchy(h.root);
  assert.equal(l.order.filter((id) => id.startsWith("project:")).length, 1);
  assert.equal(l.nodes.get("project:opaque%20%2F%20%25%20identity")?.node.projectId, "opaque / % identity");
  assert.ok(h.diagnostics.includes("Invalid canonical project identity omitted."));
});
test("invalid, duplicate and cyclic node ids are bounded and diagnosed; empty input still has Jarad", () => {
  const cyclic = n("root"); cyclic.children.push(cyclic, n("duplicate"), n("duplicate"), n("\n"), n("\ud800"));
  const l = layoutHierarchy(cyclic); assert.equal(l.order.length, 2); assert.equal(l.diagnostics.length, 4); assertFit(l, "root", 400, 400);
  const h = buildHierarchy({ org: org(), agents: [], projects: [] });
  assert.equal(h.root.label, "Jarad"); assert.ok(layoutHierarchy(h.root).nodes.size > 1);
});
