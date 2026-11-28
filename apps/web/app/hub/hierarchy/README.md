# Standalone hierarchy (HOLOC-77 Phase C)

`HierarchyView` is not mounted by the application in this phase. `fixture.tsx` and
`serve-fixture.mjs` are an explicitly synthetic, loopback-only review harness,
not a product route, API server or production result. No operational collector,
Send handler, registry mutation, dependency map or shared drag code is imported.

## Phase B integration seam

```tsx
<HierarchyView
  org={orgTree}
  agents={hubAgents.agents}
  projects={allCanonicalRegisteredProjects}
  selectedId={hierarchySelection}
  onSelectionChange={setHierarchySelection}
/>
```

- `org` is the existing `@holocene/org-model.OrgTree` contract served by
  `/api/modules/org/tree` (`apps/api/src/org.ts`). Its departments and manager
  membership remain authoritative; the component does not clone `merge()` or
  infer departments from repository paths. The existing model's declared/derived
  grouping provenance is labelled; its intentional hidden-agent roster is kept.
  If this source is unavailable, known hub agents remain explicitly unassigned.
- `agents` is the existing hub's resolved `id`, `name`, `reportsTo`,
  `reportsBasis`, `project` projection. Recorded reporting is used only within
  the established department. Otherwise the org-model department manager is
  used, labelled as organization/reporting, not a new repository heuristic.
  Missing/self/cross-department/cyclic/ambiguous relationships are diagnosed.
- `projects` must be **all canonical registered PJangler projects**, even quiet
  projects with no PM. Do not pass only Phase A's recent-work/open-Crank union
  or the dependency-map pseudo-nodes/edges. B must supply this through an
  existing safe canonical registry reader (`getRegisteredProjects` /
  `getProjectActivityProjects`) or a minimal read-only projection; this C slice
  intentionally adds no endpoint or fetch. Canonical resolution belongs to the
  owner; C never guesses aliases, matches repo paths or recreates project IDs.
- Join only the canonical project id already resolved on `agent.project.id`.
  Exactly one eligible owner attaches it; multiple owners, duplicate project
  claims or missing roster joins use the labelled diagnostic branch. A project
  appears once. Multiple PM roles are not arbitrarily prioritized.
- Pass dated last-good payloads / explicit source errors from B's fetch layer;
  don't replace failed source reads with healthy empties. `org: undefined`
  explicitly signals missing organization evidence. Empty canonical input has
  an explicit empty-project message. This component itself does no IO/polling.
- Node selection keys are namespaced: `ceo`, `department:<encoded org id>`,
  `agent:<encoded agent id>`, `project:<encoded canonical project id>`,
  `diagnostics:unassigned`. Keep these separate from B's project/agent focus
  identities. Unknown/removed selection falls back visibly to Jarad without
  guessing a replacement. Stable keys survive polling/reorder. Controlled
  selection changes and authoritative reparenting reveal only the selected
  node's strict ancestors in the same render; the selected node's own fold and
  unrelated folds survive. Revealed ancestors stay unfolded after selection
  leaves; framing always includes the selected node's full descendants.
- Project links use the existing `projectHref` helper and native anchors. B
  makes Hierarchy secondary to Recent projects; the separate Projects
  dependency map and existing focus URL behavior remain B's responsibility.
- Component CSS is namespaced `.project-hierarchy`; it consumes Ledger tokens
  when hosted in `.hub-root`, with matching light defaults. No shared drag
  selectors, storage reads, movement handlers or offset state. Full ancestry
  geometry is independent of collapsed presentation. The outside-scene native
  selector is also the readable/touch-sized alternative when a large full-tree
  fit necessarily scales node labels down.
- Fit transform is absolute and instantaneous (no intermediate clipping or
  reduced-motion exception needed). ResizeObserver measures the actual canvas,
  including sidebar/inspector changes. Zero-size hidden containers defer fit.
  Fold state never changes layout or framing bounds. A node focus selects/fits
  just like pointer activation; native Tab/Enter/Space/select controls remain.
  Escape in inspector closes it and returns focus to Fit all.

## Reproduce local checks

From this worktree's root:

```sh
pnpm --filter @holocene/web exec node --import tsx --test app/hub/hierarchy/model.test.ts
pnpm --filter @holocene/web test
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck --incremental false
node apps/web/app/hub/hierarchy/serve-fixture.mjs --port 19777
```

The server binds only `127.0.0.1` (choose another unused port if necessary),
serves GET-only fixed assets, and has no API proxy. It prints candidate SHA and
source hashes; `/candidate.json` returns the same. Its in-memory bundle uses the
already installed `tsx` transitive esbuild, no download/generated source files.
Stop it with Ctrl-C / SIGTERM. Don't start the normal API or Next server for C.

Create a fresh hidden workspace and browser, never attach to host Chrome:

```sh
agent-workspace-linux workspace start --id holoc77-c-review --ack-hidden-workspace --purpose 'HOLOC-77 C local fixture review' --width 1440 --height 1000
agent-workspace-linux workspace launch --id holoc77-c-review --name c-browser --cwd "$E" --env TMPDIR=. -- /opt/google/chrome/chrome --user-data-dir="$E/chrome" --remote-debugging-address=127.0.0.1 --remote-debugging-port=19778 --no-first-run --no-default-browser-check --disable-background-networking --disable-component-update --disable-sync --disable-extensions --ozone-platform=x11 http://127.0.0.1:19777/
agent-workspace-linux workspace browser-targets --id holoc77-c-review --app c-browser
agent-workspace-linux workspace browser-snapshot --id holoc77-c-review --app c-browser
node apps/web/app/hub/hierarchy/browser-check.mjs http://127.0.0.1:19778 http://127.0.0.1:19777 "$E/browser"
agent-workspace-linux workspace stop --id holoc77-c-review
```

`E` must be an existing absolute scratch evidence directory owned by this
session, not `/tmp`. The browser check attaches only to the supplied workspace
CDP loopback page; it does not launch or attach to any other browser. The MCP
orientation/permissions check is available via ad-hoc
`mcporter call --stdio 'agent-workspace-linux mcp --headless' mcp_permissions`.
No saved workspace/profile/config edits are required.

The browser check measures the selected **full** world bounds transformed into
the visible canvas, plus each rendered target node, on desktop, 390px and 320px
phone viewports with inspector open/closed. It preserves branch bounds across
collapse, selects leaf/repeated/root, refits on outer-sidebar/data/hidden-size
changes, controlled selection into a folded branch and unchanged selected id
reparented below a folded ancestor (including preserving the selected branch's
own fold), tests deep/wide/empty/unavailable fixtures, keyboard/no movement and
reduced motion. It records local screenshots, source hashes and exceptions.
Fixtures are synthetic; B still needs actual app integration and authenticated
production verification only after separate authority.
