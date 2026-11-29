import type { OrgTree } from "@holocene/org-model";
import type { Agent } from "../types";

export type HierarchyNode = {
  id: string;
  kind: "operator" | "department" | "agent" | "project" | "unassigned";
  label: string;
  detail: string;
  projectId?: string;
  diagnostics: string[];
  children: HierarchyNode[];
};
export type Hierarchy = { root: HierarchyNode; diagnostics: string[] };
export type HierarchyInput = {
  org?: OrgTree;
  agents: Pick<Agent, "id" | "name" | "reportsTo" | "reportsBasis" | "project">[];
  /** ALL canonical registered projects, not the recent-activity union or dependency map. */
  projects: { id: string; name: string }[];
};
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const validId = (id: string) => typeof id === "string" && id.length > 0 && id.length <= 512 && !/[\x00-\x1f\x7f]/.test(id) && isWellFormedId(id);
function isWellFormedId(id: string): boolean {
  try { encodeURIComponent(id); return true; } catch { return false; }
}
const key = (kind: string, id: string) => `${kind}:${encodeURIComponent(id)}`;
const node = (id: string, kind: HierarchyNode["kind"], label: string, detail: string): HierarchyNode => ({ id, kind, label, detail, diagnostics: [], children: [] });

/** Adapter over the existing org-model tree + hub's resolved joins. No path/repo/alias inference. */
export function buildHierarchy(input: HierarchyInput): Hierarchy {
  const root = node("ceo", "operator", "Jarad", "Operator · organizational hierarchy");
  const diagnostics: string[] = [];
  const unassigned = node("diagnostics:unassigned", "unassigned", "Unassigned / ambiguous", "Grouping needs evidence");
  const agents = new Map<string, HierarchyNode>();
  const department = new Map<string, HierarchyNode>();
  const managers = new Map<string, string[]>();
  const declared = new Map<string, HierarchyNode>();
  const duplicates = new Set<string>();
  const orgUnmapped = new Set(input.org?.unmapped ?? []);
  if (!input.org) diagnostics.push("Organization source unavailable; reporting and department grouping are unknown.");
  // Iterative traversal also tolerates malformed cycles/duplicate source ids without hanging.
  const sourceOrder = (a: { id: string; displayName: string }, b: { id: string; displayName: string }) => compare(a.id, b.id) || compare(a.displayName, b.displayName);
  const pending = [...(input.org?.root.children ?? [])].sort(sourceOrder).map((n) => ({ n, dept: undefined as HierarchyNode | undefined }));
  const seen = new Set<object>();
  for (let i = 0; i < pending.length; i++) {
    const { n, dept } = pending[i];
    if (seen.has(n)) {
      diagnostics.push("Repeated organization node omitted.");
      if (n.kind === "agent") duplicates.add(n.id);
      continue;
    }
    seen.add(n);
    if (!validId(n.id)) { diagnostics.push("Invalid organization identity omitted."); continue; }
    let ownDept = dept;
    if (n.kind === "department") {
      if (declared.has(n.id)) {
        diagnostics.push(`Duplicate department identity: ${n.id}.`);
        ownDept = declared.get(n.id)!;
        ownDept.diagnostics.push("Duplicate department identity; membership claims may conflict.");
      } else {
        ownDept = node(key("department", n.id), "department", n.displayName, "Organization model · declared / derived grouping");
        declared.set(n.id, ownDept);
        root.children.push(ownDept);
      }
    } else if (n.kind === "agent") {
      if (agents.has(n.id)) { duplicates.add(n.id); diagnostics.push(`Ambiguous organization placement: ${n.id}.`); }
      else {
        const a = node(key("agent", n.id), "agent", n.displayName, n.title || "Agent");
        agents.set(n.id, a);
        if (ownDept && !orgUnmapped.has(n.id) && !n.flags?.includes("unassigned")) department.set(n.id, ownDept);
        else a.diagnostics.push("No established department.");
        if (n.flags?.includes("new-hire") && department.has(n.id)) a.diagnostics.push("Department derived by organization model, not explicitly declared.");
        if (n.employeeRole === "manager" && ownDept) managers.set(ownDept.id, [...(managers.get(ownDept.id) ?? []), n.id]);
      }
    }
    for (const child of [...(n.children ?? [])].sort(sourceOrder)) pending.push({ n: child, dept: ownDept });
  }
  const hub = new Map<string, HierarchyInput["agents"]>();
  for (const a of [...input.agents].sort((a, b) => compare(a.id, b.id) || compare(a.name, b.name))) {
    if (!validId(a.id)) { diagnostics.push("Invalid hub agent identity omitted."); continue; }
    hub.set(a.id, [...(hub.get(a.id) ?? []), a]);
    if (!agents.has(a.id)) {
      diagnostics.push(`Agent absent from organization roster: ${a.id}; no department inferred.`);
      // A present org tree may intentionally hide it. Without that source, retain the known hub roster as unassigned.
      if (!input.org) {
        const known = node(key("agent", a.id), "agent", a.name, "Hub roster · organization unavailable");
        known.diagnostics.push("Organization source unavailable; department and reporting are unknown.");
        agents.set(a.id, known);
      }
    }
  }
  // A present org roster owns its intentional hidden list; absence never erases known hub nodes.
  const parent = new Map<string, string>();
  for (const [id, a] of agents) {
    if (duplicates.has(id)) { department.delete(id); a.diagnostics.push("Ambiguous organization placement."); continue; }
    const rows = hub.get(id) ?? [];
    const recorded = [...new Set(rows.filter((r) => r.reportsBasis === "recorded").map((r) => r.reportsTo))];
    if (recorded.length > 1 || rows.length > 1) { a.diagnostics.push("Ambiguous hub reporting records."); continue; }
    if (recorded.length === 1) {
      const boss = recorded[0];
      if (boss === "ceo" || boss === input.org?.root.id) continue;
      if (boss !== id && agents.has(boss) && department.get(id) && department.get(id) === department.get(boss) && !duplicates.has(boss)) parent.set(id, boss);
      else a.diagnostics.push("Recorded reporting parent is missing, self-referential or crosses departments.");
    } else {
      const candidates = managers.get(department.get(id)?.id ?? "") ?? [];
      if (candidates.length === 1 && candidates[0] !== id && !duplicates.has(candidates[0])) parent.set(id, candidates[0]);
      else if (!candidates.includes(id)) a.diagnostics.push("No recorded reporting parent; shown at department level.");
    }
  }
  const reportingIds = [...agents.keys()].sort(compare);
  for (const id of reportingIds) {
    const visited = new Set([id]);
    let p = parent.get(id);
    while (p && !visited.has(p)) { visited.add(p); p = parent.get(p); }
    if (p) { parent.delete(id); agents.get(id)!.diagnostics.push("Reporting cycle; shown at department level."); }
  }
  for (const [id, a] of agents) (agents.get(parent.get(id) ?? "") ?? department.get(id) ?? unassigned).children.push(a);

  const projectRows = new Map<string, HierarchyInput["projects"]>();
  for (const p of input.projects) {
    if (!validId(p.id)) { diagnostics.push("Invalid canonical project identity omitted."); continue; }
    projectRows.set(p.id, [...(projectRows.get(p.id) ?? []), p]);
  }
  for (const [id, rows] of projectRows) {
    const p = node(key("project", id), "project", [...rows].sort((a, b) => compare(a.name, b.name))[0].name, "Canonical PJangler project");
    p.projectId = id;
    const candidates = [...hub.entries()].filter(([, as]) => as.some((a) => a.project?.id === id)).map(([a]) => a).sort(compare);
    if (rows.length !== 1) p.diagnostics.push("Conflicting canonical project records; grouping unavailable.");
    else if (candidates.length !== 1) p.diagnostics.push(candidates.length ? `Ambiguous project grouping (${candidates.join(", ")}).` : "No resolved agent/project join; no PM required for inclusion.");
    else if (!agents.has(candidates[0]) || duplicates.has(candidates[0]) || (hub.get(candidates[0])?.length ?? 0) !== 1) p.diagnostics.push("Resolved agent is absent or ambiguous in the organization roster.");
    else p.detail = `Canonical PJangler project · hub ${hub.get(candidates[0])![0].project!.basis} join`;
    const owner = p.diagnostics.length ? unassigned : agents.get(candidates[0])!;
    owner.children.push(p);
  }
  for (const [id, rows] of hub) for (const a of rows) if (a.project && !projectRows.has(a.project.id)) diagnostics.push(`Agent ${id} references a project absent from the canonical registry.`);
  if (unassigned.children.length) root.children.push(unassigned);
  const all = [root];
  for (let i = 0; i < all.length; i++) {
    all[i].children.sort((a, b) => compare(a.id, b.id));
    all.push(...all[i].children);
  }
  return { root, diagnostics: [...new Set(diagnostics)].sort(compare) };
}

export type Rect = { x: number; y: number; width: number; height: number };
export type PlacedNode = { node: HierarchyNode; rect: Rect; depth: number; parentId?: string };
export type Layout = { nodes: Map<string, PlacedNode>; order: string[]; children: Map<string, string[]>; rootId?: string; diagnostics: string[] };
export const NODE_WIDTH = 224;
export const NODE_HEIGHT = 92;
const X_GAP = 36;
const Y_STEP = 156;

/** Composite: every node (leaf or branch) has one children contract; collapse never changes geometry. */
export function layoutHierarchy(root?: HierarchyNode): Layout {
  const layout: Layout = { nodes: new Map(), order: [], children: new Map(), diagnostics: [], rootId: root?.id };
  if (!root) return layout;
  const queue = [{ node: root, depth: 0, parentId: undefined as string | undefined }];
  for (let i = 0; i < queue.length; i++) {
    const entry = queue[i];
    if (!validId(entry.node.id) || layout.nodes.has(entry.node.id)) { layout.diagnostics.push("Invalid or duplicate hierarchy node omitted."); continue; }
    layout.order.push(entry.node.id);
    layout.nodes.set(entry.node.id, { ...entry, rect: { x: 0, y: entry.depth * Y_STEP, width: NODE_WIDTH, height: NODE_HEIGHT } });
    layout.children.set(entry.node.id, []);
    if (entry.parentId) layout.children.get(entry.parentId)!.push(entry.node.id);
    for (const child of entry.node.children) queue.push({ node: child, depth: entry.depth + 1, parentId: entry.node.id });
  }
  if (!layout.nodes.has(root.id)) { layout.rootId = undefined; return layout; }
  const widths = new Map<string, number>();
  for (const id of [...layout.order].reverse()) {
    const kids = layout.children.get(id)!;
    widths.set(id, Math.max(NODE_WIDTH, kids.reduce((sum, k) => sum + widths.get(k)!, 0) + Math.max(0, kids.length - 1) * X_GAP));
  }
  const starts = new Map([[root.id, 0]]);
  for (const id of layout.order) {
    const p = layout.nodes.get(id)!;
    const start = starts.get(id)!;
    p.rect.x = start + (widths.get(id)! - NODE_WIDTH) / 2;
    const kids = layout.children.get(id)!;
    const span = kids.reduce((sum, k) => sum + widths.get(k)!, 0) + Math.max(0, kids.length - 1) * X_GAP;
    let x = start + (widths.get(id)! - span) / 2;
    for (const k of kids) { starts.set(k, x); x += widths.get(k)! + X_GAP; }
  }
  return layout;
}

export function descendants(layout: Layout, selectedId?: string): string[] {
  const id = selectedId && layout.nodes.has(selectedId) ? selectedId : layout.rootId;
  if (!id || !layout.nodes.has(id)) return [];
  const result = [id];
  for (let i = 0; i < result.length; i++) result.push(...(layout.children.get(result[i]) ?? []));
  return result;
}
export function revealSelectedAncestors(layout: Layout, selectedId: string | undefined, collapsed: ReadonlySet<string>): ReadonlySet<string> {
  const id = selectedId && layout.nodes.has(selectedId) ? selectedId : layout.rootId;
  let parent = id ? layout.nodes.get(id)?.parentId : undefined;
  let next: Set<string> | undefined;
  // Only strict ancestors unfold: the selected node and unrelated branches keep their folds.
  while (parent) {
    if (collapsed.has(parent)) { next ??= new Set(collapsed); next.delete(parent); }
    parent = layout.nodes.get(parent)?.parentId;
  }
  return next ?? collapsed;
}
export function visibleNodes(layout: Layout, collapsed: ReadonlySet<string>): string[] {
  if (!layout.rootId || !layout.nodes.has(layout.rootId)) return [];
  const result = [layout.rootId];
  for (let i = 0; i < result.length; i++) if (!collapsed.has(result[i])) result.push(...(layout.children.get(result[i]) ?? []));
  return result;
}
export function boundsOf(layout: Layout, ids: string[]): Rect | undefined {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const id of ids) {
    const r = layout.nodes.get(id)?.rect;
    if (!r) continue;
    x = Math.min(x, r.x); y = Math.min(y, r.y); right = Math.max(right, r.x + r.width); bottom = Math.max(bottom, r.y + r.height);
  }
  return Number.isFinite(x + y + right + bottom) ? { x, y, width: right - x, height: bottom - y } : undefined;
}
export type Fit = { scale: number; x: number; y: number; bounds: Rect; ids: string[] };
/** Absolute transform from world bounds, never composed with a previous transform or stored offsets. */
export function fitHierarchy(layout: Layout, selectedId: string | undefined, viewport: { width: number; height: number }): Fit | null {
  if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height) || viewport.width <= 0 || viewport.height <= 0) return null;
  const ids = descendants(layout, selectedId);
  const bounds = boundsOf(layout, ids);
  if (!bounds) return null;
  // World padding covers borders, focus rings, labels and connectors. Screen padding shrinks for tiny viewports.
  const pad = Math.min(24, viewport.width / 4, viewport.height / 4);
  const scale = Math.min(1, (viewport.width - pad * 2) / (bounds.width + 32), (viewport.height - pad * 2) / (bounds.height + 32));
  return { scale, x: viewport.width / 2 - (bounds.x + bounds.width / 2) * scale, y: viewport.height / 2 - (bounds.y + bounds.height / 2) * scale, bounds, ids };
}
