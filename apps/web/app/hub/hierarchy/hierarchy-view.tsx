"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { projectHref } from "../../projects/review-model";
import { buildHierarchy, descendants, fitHierarchy, layoutHierarchy, revealSelectedAncestors, visibleNodes, type HierarchyInput } from "./model";
import "./hierarchy.css";

export type HierarchyViewProps = HierarchyInput & {
  selectedId?: string;
  onSelectionChange?: (id: string) => void;
};

/** Standalone, read-only hierarchy. The caller owns fetching and the secondary-view tab. */
export function HierarchyView({ org, agents, projects, selectedId, onSelectionChange }: HierarchyViewProps) {
  const hierarchy = useMemo(() => buildHierarchy({ org, agents, projects }), [org, agents, projects]);
  const layout = useMemo(() => layoutHierarchy(hierarchy.root), [hierarchy]);
  const [localSelection, setLocalSelection] = useState("ceo");
  const requested = selectedId ?? localSelection;
  const selection = layout.nodes.has(requested) ? requested : "ceo";
  const [inspector, setInspector] = useState(true);
  const [folded, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  // Reconcile for this render as well as persisted state: controlled props and reparenting bypass select().
  const collapsed = useMemo(() => revealSelectedAncestors(layout, selection, folded), [layout, selection, folded]);
  useEffect(() => {
    setCollapsed((old) => revealSelectedAncestors(layout, selection, old));
  }, [layout, selection]);
  const viewport = useRef<HTMLDivElement>(null);
  const fitButton = useRef<HTMLButtonElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const descriptionId = useId();
  const inspectorId = useId();
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize((old) => old.width === width && old.height === height ? old : { width, height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const fit = useMemo(() => fitHierarchy(layout, selection, size), [layout, selection, size]);
  const visible = visibleNodes(layout, collapsed);
  const visibleSet = new Set(visible);
  const selected = layout.nodes.get(selection)!.node;
  const framing = descendants(layout, selection);
  const select = (id: string) => {
    if (!layout.nodes.has(id)) return;
    setLocalSelection(id);
    onSelectionChange?.(id);
  };
  const toggleCollapse = () => {
    // Descendant focus must not remain in a subtree about to become hidden.
    fitButton.current?.focus();
    setCollapsed((old) => { const next = new Set(old); if (next.has(selection)) next.delete(selection); else next.add(selection); return next; });
  };
  const diagnostics = [...hierarchy.diagnostics, ...layout.diagnostics];
  return <section className="project-hierarchy" aria-label="Organizational hierarchy" data-selection={selection}>
    <div className="hierarchy-toolbar">
      <button ref={fitButton} type="button" onClick={() => { setCollapsed(new Set()); select("ceo"); }}>Fit all</button>
      <label className="hierarchy-selector">Select and fit
        <select value={selection} onChange={(e) => select(e.target.value)} aria-describedby={descriptionId}>
          {layout.order.map((id) => { const n = layout.nodes.get(id)!; return <option key={id} value={id}>{`${"· ".repeat(n.depth)}${n.node.label} — ${n.node.kind}`}</option>; })}
        </select>
      </label>
      <button type="button" aria-expanded={inspector} aria-controls={inspectorId} onClick={() => setInspector((open) => !open)}>{inspector ? "Hide inspector" : "Show inspector"}</button>
    </div>
    <p id={descriptionId} className="hierarchy-help">Select a node to fit it and all descendants, including folded children. Layout is fixed; nodes do not move.</p>
    {requested !== selection ? <p role="status" className="hierarchy-notice">Selected identity is no longer available. Showing Jarad; no replacement identity was inferred.</p> : null}
    <div className={`hierarchy-body${inspector ? " has-inspector" : ""}`}>
      <div ref={viewport} className="hierarchy-viewport" aria-label="Hierarchy canvas" data-ready={!!fit}>
        {fit ? <div className="hierarchy-scene" data-fit-ids={JSON.stringify(fit.ids)} data-fit-bounds={JSON.stringify(fit.bounds)} style={{ transform: `translate(${fit.x}px, ${fit.y}px) scale(${fit.scale})` }}>
          <svg className="hierarchy-edges" aria-hidden="true">
            {visible.map((id) => {
              const child = layout.nodes.get(id)!;
              const parent = layout.nodes.get(child.parentId ?? "");
              if (!parent || !visibleSet.has(parent.node.id)) return null;
              const a = parent.rect, b = child.rect;
              const x1 = a.x + a.width / 2, y1 = a.y + a.height, x2 = b.x + b.width / 2, y2 = b.y;
              return <path key={id} d={`M${x1},${y1} V${(y1 + y2) / 2} H${x2} V${y2}`} />;
            })}
          </svg>
          {visible.map((id) => {
            const { node, rect } = layout.nodes.get(id)!;
            const count = (layout.children.get(id) ?? []).length;
            return <button key={id} type="button" className={`hierarchy-node kind-${node.kind}`} data-node-id={id} aria-pressed={id === selection}
              aria-label={`${node.label}, ${node.kind}${node.diagnostics.length ? ", grouping diagnostic" : ""}${collapsed.has(id) ? ", children folded" : ""}`}
              style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
              onClick={() => select(id)} onFocus={() => select(id)} draggable={false}>
              <strong title={node.label}>{node.label}</strong>
              <span>{node.kind}{count ? ` · ${count} direct children` : ""}{collapsed.has(id) && count ? " · folded" : ""}</span>
              <span>{node.diagnostics.length ? "Grouping needs evidence" : node.kind === "project" ? "PJangler · activity independent" : "Organization / reporting"}</span>
            </button>;
          })}
        </div> : <p className="hierarchy-waiting">Waiting for a visible canvas.</p>}
      </div>
      {inspector ? <aside className="hierarchy-inspector" id={inspectorId} aria-label="Hierarchy inspector" onKeyDown={(e) => { if (e.key === "Escape") { setInspector(false); fitButton.current?.focus(); } }}>
        <span className="hierarchy-eyebrow">{selected.kind}</span>
        <h2>{selected.label}</h2>
        <p>{selected.detail}</p>
        <p>{framing.length} nodes in framing set. {(layout.children.get(selection) ?? []).length} direct children.</p>
        {selected.projectId ? <a href={projectHref(selected.projectId)}>Open project home</a> : null}
        {(layout.children.get(selection) ?? []).length ? <button type="button" onClick={toggleCollapse}>{collapsed.has(selection) ? "Expand children" : "Fold children"}</button> : null}
        {selected.diagnostics.length ? <ul aria-label="Grouping diagnostics">{selected.diagnostics.map((d) => <li key={d}>{d}</li>)}</ul> : null}
        <p>Quiet and unobserved agents remain in this structure. Position is not work, presence or health evidence.</p>
      </aside> : null}
    </div>
    <p className="hierarchy-status" role="status">Framing {selected.label} and {framing.length - 1} descendants. {collapsed.size ? "Folded children still determine bounds." : "All known children determine bounds."}</p>
    {projects.length === 0 ? <p className="hierarchy-notice">No canonical projects supplied. Organization nodes remain visible.</p> : null}
    {diagnostics.length ? <details className="hierarchy-diagnostics"><summary>{diagnostics.length} source / grouping diagnostics</summary><ul>{diagnostics.map((d, i) => <li key={`${i}:${d}`}>{d}</li>)}</ul></details> : null}
  </section>;
}
