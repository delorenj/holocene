# Brownfield evidence and reuse boundaries

Observed by holocene-pm on 2026-11-28. Read-only research workers supplied source pointers; conclusions below were checked against source or direct reads where noted. This is an intake checkpoint, not implementation or deployment evidence.

## Checkout and lifecycle

- Initial Holocene checkout: HEAD `4b4aa6b`; `git status --short` empty. No application paths edited during research.
- Committed `.launch.yaml`: `mode: steady`, the legacy develop alias. Normal PM board writer applies, not launch/polish `launch-pass --apply`.
- Bound board: HOLOC in workspace 33god, via root `.project.json`; no scope label. Role directory `agents/hermes/pm`.
- Krebs read at 2026-11-28T15:27Z reported two free slots, no in-flight turns, nine held tickets and `reviewRequired: false`. These are observations, not a second status ledger; read the board afresh before any action.

## Current source seams

- `apps/web/app/hub/hub-app.tsx`: default Agents view, 5-second polling, URL query focus. `onOpenProject` currently changes to the dependency map, not canonical project home.
- `apps/web/app/hub/canvas.tsx`: custom absolute-positioned drag layout with localStorage overrides, no fit transform; do not assume ReactFlow is installed.
- `apps/web/app/hub/agents-view.tsx`: current agent-centric org canvas. User asked for operator → departments → projects, not just a reskinned agent roster.
- `apps/web/app/projects/project-home.tsx`: canonical existing home; walkthroughs/revisions only. Add a summary/timeline without changing review identity or isolation.
- `apps/api/src/agent-activity.ts`: folds shared Bloodbank activity with per-agent ownership; latest-cwd session reassignment is deliberate for live agent status but unsuitable for historical project attribution.
- `apps/api/src/velocity.ts`: existing Candystore invocation pairing and time ranges; currently attributes a span to the agent's bound repo. Reuse safe pairing patterns only after correct per-project attribution. Never require this narrow gateway-only view to stand in for all project activity.
- `apps/api/src/products.ts`: exported `committedDeclaration` pins git commit, regular-file tree entry, bounded argv-only git calls. Reuse it; don't read mutable worktree YAML.
- `apps/api/src/products-model.ts`: exact-string lifecycle validation already fixes HOLOC-60. Products excludes develop and reports missing declarations as issues; new activity view must honor lifecycle's documented default without silently changing Products behavior.
- `apps/api/src/project-identity.ts` and web `projects/review-model.ts`: canonical identity and project-home URL contract from HOLOC-70/PJAN-234.
- `apps/api/src/event-retention.ts` and `event-store.ts`: collection retention and bounded-query coverage must be inspected by implementer; a three-day window is not automatically fully observed.

## Live reads (no live mutations)

- Local `/health`, `/api/modules/hub/agents`, `/api/modules/hub/projects` and `/api/modules/products`: HTTP 200. Hub payload has no project-level lifecycle or work timeline today. Agents-registry source age was about 46 hours despite fresh event source; age must remain visible.
- Products read showed Earshot live, Green(in)Between polish, Gruvato and TOLT launch. This endpoint is not a complete mode feed for develop projects.
- Public `https://holocene.delo.sh/?view=agents` and `/projects/holocene`: HTTP 307 to Google authentication. This verifies the protected route only, not authenticated visual behavior.
- Supported `pj crank list --all --json` returned six enabled/alive bindings: greeninbetween, earshot, gruvato, tolt, james-brennan and holocene. It includes canonical `projectSlug`, `projectRoot`, `alive`, `enabled`, zellij/session location and recent checks. Historical events or policy-enabled registry entries alone are not live-open evidence.
- PJangler source `src/crank/cli.ts` sessions/list uses `sessionViews` in `src/crank/sessions.ts`; status explicitly treats unreachable Candybar as sessions unknown. Inventory is read-only. No enable, attach, detach, reap, fire, schedule or terminal interaction was run.

## Existing tickets and ownership

- HOLOC-29: delivered Auto active-agent ordering, not the browser Agents project redesign.
- HOLOC-57: delivered Products directory. HOLOC-60: historical non-string mode defect, already source-fixed per current code and ticket comment; do not dispatch it again.
- HOLOC-64: held Live product-operations expansion, distinct from this request. Do not remove its hold or copy its Flume prerequisites.
- HOLOC-70: held walkthrough feedback integration; project home already exists locally/live per ticket evidence, but remaining feedback transport criteria are not this redesign's local dependency. Avoid mutation of its Send/outbox contracts.
- PJAN-234: canonical project-home CLI/URL handoff is Done per relation read. Preserve it rather than inventing another home URL.

## Unavailable checks

- Both `hindsight memory recall holocene ...` and identity-bank recall failed authentication (invalid API key). No memory was recalled successfully; no credential repair attempted. Preserve this local record and board handoff until the service owner restores access.
- No authenticated browser acceptance, code implementation, typechecks or tests were performed by this intake; they are worker criteria. No push, artifact upload, deploy, restart or public publication is authorized by this request.

## Decision basis

Prefer one canonical project-level projection and existing project home over another dashboard/database: Dogfood the Platform; Build LEGO, Not Statues. Use Adapter seams for live sources and Composite for subtree framing: Gang of Four by Default. Keep actual work, quiet and unavailable visually honest: `it-behaves-like-it-looks`. Reversible UI defaults do not need another owner decision; live rollout remains outside this turn's authority.
