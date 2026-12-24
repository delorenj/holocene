---
status: settled-design
stepsCompleted: [requirements-extracted, component-epic-designed, stories-created, local-coverage-validated, final-spine-reconciled, r3-consumer-mapped]
owner: holocene-pm
created: 2026-12-20
updated: 2026-12-23
workflowMode: unattended-owner-reconciliation
approvalBasis: explicit i19-desk kickoff and standing I-19/I-20 build authorization
inputDocuments:
  - ../value-evidence-2026-12-20/OWNER-CONTRACT.md
  - ../../../../_bmad-output/planning-artifacts/prds/prd-33GOD-2026-12-20/prd.md
  - ../../../../_bmad-output/planning-artifacts/prds/prd-33GOD-2026-12-20/addendum.md
  - ../../../../_bmad-output/planning-artifacts/value-evidence-build-flow.md
  - ../../../../_bmad-output/planning-artifacts/architecture/architecture-i19-value-evidence-2026-12-20/ARCHITECTURE-SPINE.md
  - ../../../apps/web/app/projects/project-home.tsx
  - ../../../apps/web/app/activity/activity-view.tsx
  - ../../../apps/web/app/projects/review-model.ts
  - ../../../apps/api/src/project-activity.ts
  - ../../../apps/api/src/event-store.ts
  - ../../../apps/api/src/event-routes.ts
---

# Holocene — sourced evidence and hindsight value

Build this for every existing project home, not one special cohort dashboard.

## Overview

Component BMAD breakdown for AD-7–9, linked to root outcomes [33GOD-193](https://plane.delo.sh/33god/browse/33GOD-193/) and [33GOD-194](https://plane.delo.sh/33god/browse/33GOD-194/). The working authority contract is now [krebs-i19-authority/3](https://github.com/delorenj/33GOD/blob/538b0a1/krebs/_bmad-output/planning-artifacts/i19-lineage-binding/authority-contract.md), settled by operator direction. [R3-CONSUMER-MAPPING.md](R3-CONSUMER-MAPPING.md) is the exact HC-K-1 → §8 answer and supersedes the historical source-selection/re-approval gate. HC-VE-1 in [OWNER-CONTRACT.md](OWNER-CONTRACT.md) remains the consumer requirement baseline; implementation-specific snapshot, receipt, grade and return evidence stays on the respective stories. This is design settlement, not an installed-API or passing-runtime claim.

The unattended owning-PM reconciliation uses the explicit kickoff and standing build approval instead of interactive BMAD confirmation menus. The 2026-12-23 desk instruction authorizes committing and pushing this component planning packet; historical local-only statements in dated companion records describe those earlier turns. No separately held root architecture or private peer proposal is copied or republished. Reviewed component work lands and deploys through AGENTS.md; reserved credential, spending and workspace-migration operations remain excluded. PM plans and orders, Krebs alone dispatches, and independent workers review implementation.

## Requirements Inventory

### Functional Requirements

- FR-13: operator-only 1–5 grading on development-complete human roots; revisions and reopen history; never a lifecycle gate.
- FR-14: persistent ungraded queue with complexity, subtree spend, time since completion, Grolf report and explicit dismissal/one-action grading.
- FR-15: separate versioned Grolf report/evidence, honesty and cross-project effects; provisional without operator grade; missing-after-24h reason visible. Grolf owns production, Holocene presentation only.
- FR-16: 2/3 operator + 1/3 Grolf when both; operator-only unchanged; Grolf-only no hindsight value; display both and flag difference ≥2. Effort separate.
- FR-17 boundary: gateway owns dollars-per-effort-point sweep, successful-request credit and role-wide fallback; Holocene must not feed hindsight value into it or change scoring in this seam.
- FR-18: Gateway return report with graded/ungraded counts, evidence/revisions, explicit-spend denominator, 60% dominant-mode or mixed, fewer than five insufficient, association not causation, no automatic switches.
- I-20/AD-8: source-linked bounded timelines, reproducible canonical snapshots and claim-specific independent receipts; explicit unknown/conflict and evidence classes; many-to-many links never alter lineage or duplicate spend.
- AD-9: parallel independent local work; migration/access/reserved holds stay scoped; only Krebs dispatches; parent Candybar owns attendance.

### NonFunctional Requirements

- Use existing authenticated Holocene APIs, project/gallery/review surfaces and shared collection; no second dashboard, store, recorder, event vocabulary or clock.
- Bounded reads, cancellation, pagination and retained-source freshness; no raw-history scan, new recording or automatic model call.
- Desktop/phone responsive and keyboard-accessible; safe escaped metadata and original links; no untrusted HTML in application origin and no credential/private-body leakage.
- Tests stay isolated. API/web typechecks plus relevant automated, independent spec/quality and permitted browser verification at exact candidate. Separate fixture, source, live producer and deployed evidence.
- Accepted implementation uses AGENTS.md's normal reviewed main-push deployment and public-route verification; no local-candidate-only delivery holds remain for these component stories under the kickoff. Reuse retained reviewed candidates, never rebuild merely because delivery was previously held. Root architecture publication and actual reserved/access holds remain separately scoped.

### Additional Requirements

AD-1/3/5 inputs remain producer-owned: workspace-qualified immutable ticket identity; coherent lineage cut; logical request identity distinct from delivery; retained correction/as-of versions; no event summation in the browser. HC-VE-1 details required fields, nulls, grade mutation authority/idempotency and negative contract tests. Producer endpoint/event names are not invented here. No starter, new database, migration or new provider capability is required by this plan.

### UX Design Requirements

- UX-1: reuse ProjectActivity fact selection and project/gallery/revision links; show source event identity, attribution basis and coverage beside the claim.
- UX-2: separate Effort / Observed outcomes / Hindsight value; provisional, unknown, stale and conflict visibly distinct from zero/failure/pass.
- UX-3: existing page styling/components and phone/desktop flow; loading, empty, partial, down and stale cases; keyboard source inspection.
- UX-4: grade is an explicit operator action only; opening, refresh and local evidence inspection never mutate or evaluate. No Auto UI expansion is included.

### FR Coverage Map

| Requirement | Story / owner |
| --- | --- |
| I-20 source coordinates, UX-1/3 | 1.1 source fact inspection now |
| I-20 frozen representation/source map, AD-8 | 1.2 snapshot presentation after affected contract |
| I-20 verified outcome join, AD-8/9, UX-2 | 1.3 independent receipt presentation |
| FR-13–16 read/display, UX-2/3 | 1.4 value queue read |
| FR-13/14 operator mutation, UX-4 | 1.5 one-action grade/dismiss |
| FR-18, UX-2/3 | 1.6 Gateway return report |
| AD-1/3/5 consumer pre-build gate | PM coordination contract record, all shared dependents |
| FR-1–12,17,19–21 implementation | peer components; Holocene consumes accepted inputs only |

## Epic List

### Epic 1: Judge work from evidence and hindsight value

The operator can inspect what actually happened on existing project pages, distinguish independent delivery proof from assertions, and grade eligible roots without conflating effort, success or value. One epic avoids parallel churn in shared project/page/API files. Source-only work is independently valuable; shared integrations are separately gated so the epic is not a fleet-cutover prerequisite.

## Epic 1: Judge work from evidence and hindsight value

### Story 1.1: Inspect the source of a project work fact

As the operator, I want to open the retained source behind a selected work fact, so that I can distinguish a recorded observation from an unsupported claim.

**Scope:** current Holocene-owned ProjectTimeline/EventStore only. Extend existing project Activity detail and shared authenticated collection with bounded read-only lookup/inspector if needed. Reuse gallery/project links where already supplied. No frozen snapshot, I-19 identity/spend, value, verified receipt badges or upstream seam changes. Reuse the retained HOLOC-133 candidate; complete normal reviewed landing, push, workflow deployment and live verification without reimplementing it.

**Acceptance Criteria:**
1. **Given** a retained project work fact, **when** selected on the existing project home, **then** show source event ID/type/time, actor, attribution basis and collection/source freshness, **and** open an allowlisted source record through a bounded authenticated same-origin reader of the existing shared collection. Server verifies membership in that project's attributed facts for the requested supported window; missing, expired, ambiguous or mismatched identity fails closed. Allow only event ID/type/time, trusted actor display, producer/source identity, collection cursor/time, project ID and that fact's basis/kind/outcome/task key. No full data, prompts, replies, tool arguments/results, auth material or arbitrary envelope extensions, unbounded scan or direct producer feed.
2. **Given** a missing/expired source, source down/stale, capped window or project change, **when** opening a source, **then** show unavailable/partial/stale explicitly, **and** never substitute a different event, cross-project selection or fabricated raw bytes. Current-window activity is not labelled reproducible/frozen history.
3. **Given** a completion/assertion/tool event, **when** displayed, **then** call it its actual fact class, **and** do not infer delivery, a human root, a value grade or independently verified outcome from closure, tool success or evaluator text.
4. **Given** anonymous access, a direct wrong-project lookup or hostile/private event metadata/links, **when** requesting/rendering detail, **then** existing authentication, escaping, safe destinations and the server field allowlist hold; direct-request tests and project/window-switch race tests prove no private-body or cross-project fallback. Add no publication/mutation/model calls; no second collection or store.
5. **Given** the exact candidate, **when** typechecks, focused reader/render/auth regressions and independent spec/quality review run, **then** retain actual results and desktop/phone/keyboard candidate evidence. Preserve the retained candidate and agent-owned review; land reviewed content through AGENTS.md, watch the deploy workflow and verify the relevant authenticated route/rendered UI before production completion. No human review or playtest sign-off is requested. Authorized scope: activity detail/model/tests and scoped event lookup route/store reader/tests only; do not change Auto, gateway, enrollment, review-send or producer APIs.

### Story 1.2: Inspect a frozen evidence timeline in the existing project view

As the operator, I want the named frozen timeline and source coordinates, so that I can reproduce an evidence read without confusing it with the live activity window.

**Acceptance Criteria:**
1. **Given** Candystore/Waybill/Bloodbank's exact accepted compatible projection, **when** a snapshot is opened, **then** display its immutable selection/boundary, stable order/tie-breaks, late-arrival/dedupe policy, canonical representation/export revision and digest, **and** link source event/field coordinates with byte/sanitization/redaction/truncation gaps.
2. **Given** concurrent children, missing joins or newer arrivals, **when** inspecting the frozen revision, **then** preserve explicit parent confidence/unknowns and revision boundaries, **and** invent neither causal order nor original wire-byte integrity.
3. **Given** malformed/partial/down/stale data, **when** rendering, **then** show honest coverage and safe source links without copying a second history store or scanning unbounded history.
4. **Given** source mapping tests and raw-record spot checks by an independent reviewer, **when** the candidate is judged, **then** retain exact producer/consumer revisions and checked snapshot IDs, focused regressions/typechecks and permitted desktop/phone proof. Fixture-only compatibility is not live producer proof.

**Gate:** settled r3 design mapping in R3-CONSUMER-MAPPING.md; retain the actual canonical producer snapshot/read-path acceptance criteria. No whole-fleet migration/value-queue/report dependency. Story 1.1 need not be reimplemented.

### Story 1.3: Present independent outcome receipts without promoting assertions

As the operator, I want claim-specific independent receipts beside supporting trajectories, so that a test, source landing, deployment and actual delivery remain distinct claims.

**Acceptance Criteria:**
1. **Given** an accepted identity/attribution mapping and Story 1.2's reproducible snapshot, **when** presenting an asserted verified outcome link, **then** require receipt kind, accountable observer, exact applicable revision/artifact/time, source references and independence basis. A test pass is not deployment or recipient proof.
2. **Given** missing/conflicting/stale/wrong-revision proof, ticket closure, agent assertion, tool observation or evaluator prediction, **when** joining, **then** keep the row provisional/unknown/conflict and its evidence class visible, **and** never emit a verified badge, grade or effect authority.
3. **Given** many runs/artifacts and several outcomes, **when** links fan out, **then** retain many-to-many evidence associations without parent writes, spend reattribution or multiplying producer node/subtree spend. No model invocation is added.
4. **Given** independent negative-path review, **when** accepting implementation, **then** verify exact contract revisions and actual claim-specific receipt joins plus typechecks, regression and browser evidence; fixture-only receipts are labelled fixtures, not real success.

**Gate:** Story 1.2 and exact affected contract/independent receipt; actual receipt owner remains responsible for receipt production, not Holocene. No value queue/report/cutover dependency.

### Story 1.4: Read the ungraded human-root queue and distinct value inputs

As the operator, I want eligible ungraded roots with honest effort/spend/report context, so that I can decide what a delivered outcome was worth after use.

**Acceptance Criteria:**
1. **Given** the accepted value/identity/lineage projection, **when** reading the queue in the existing project/gallery flow, **then** include only authoritative development-complete ungraded human roots, **and** show completed age, explicit dismissal, incomplete estimates, coherent-version subtree spend and source freshness. Unresolved eligibility is not a root; no auto-expiry.
2. **Given** operator/Grolf grade combinations, **when** rendering, **then** show both latest inputs/history and exactly 2/3 operator plus 1/3 Grolf, operator alone unchanged, Grolf-only provisional with no hindsight value; flag disagreement ≥2.
3. **Given** late/missing Grolf report, reopen or revised grade, **when** reading, **then** preserve revisions and expose due/missing reason, estimate honesty/evidence and cross-project effects; graded roots and reopened roots remain findable from the existing project/gallery flow through a current-value/history detail view, even after leaving the ungraded queue. Value does not block lifecycle. A closed ticket is not an outcome receipt.
4. **Given** missing USD, zero measured spend, inferred/unattributed or mixed lineage cuts, **when** displaying, **then** retain unknown/pending and provenance separately from numeric zero. No local accounting store, browser request summation or grade producer.
5. **Given** candidate integration, **when** tested/reviewed, **then** retain exact producer revisions, formula/eligibility/partial-state tests, API/web typechecks and independent desktop/phone evidence before permitted delivery.

**Gate:** build against the settled r3 read design; actual Candystore/Pilot integration and independent acceptance proof remain required. Preserve the existing Story 1.1 sequencing hold. No Story 1.3 or fleet-migration dependency, and no renewed approval round.

### Story 1.5: Grade or dismiss a root through the authoritative operator boundary

As the signed-in operator, I want one explicit grading action with safe retries, so that my 1–5 hindsight judgment persists without becoming automation authority.

**Acceptance Criteria:**
1. **Given** Story 1.4 and the accepted owner write/readback contract, **when** clicking grade/revise/dismiss from the queue or a graded/reopened root's current-value/history detail in the existing project/gallery route, **then** the authority verifies trusted operator identity, fresh root/completion eligibility, expected value revision and integer 1–5 with optional note, retaining revision history and dismissal attribution.
2. **Given** agent identity, unresolved eligibility, non-root, invalid grade or stale revision, **when** attempted, **then** refuse honestly without a partial grade or lost concurrent update. Viewing, refresh, drafts and evaluator predictions never call mutation.
3. **Given** double click, timeout, crash or uncertain response, **when** retrying, **then** reuse/reconcile the durable operation identity and confirm persisted result before declaring saved; concurrent tabs cannot create competing grades.
4. **Given** operator action succeeds, **when** read back, **then** queue/value/history reflect its exact revision and no lifecycle, dispatch, deploy, mode or budget changes occur. Do not introduce a fourth Holocene Bloodbank command or domain producer.
5. **Given** exact candidate and real accepted authority, **when** independently tested, **then** show auth/eligibility/concurrency/lost-response proof, both typechecks and phone/desktop one-action behavior; do not claim live proof from a simulated writer.

**Gate:** Story 1.4 plus accepted actual mutation authority/authentication/idempotency/recovery. No new operator approval, credential change or permission grant is invented.

### Story 1.6: Show sourced value-per-dollar returns in Gateway

As the operator, I want return reports with honest denominators and sample sizes in the existing Gateway tab, so that I can consider mode/budget changes without mistaking association for causation.

**Acceptance Criteria:**
1. **Given** the accepted Candystore return projection, **when** rendering by mode/strategy, **then** show per-root value/effort/subtree spend and distinct graded/ungraded counts with window and retained source revisions, plus owner-computed value-per-dollar figures, their defined aggregation formula, explicit-spend denominators and contributing root identities with a distinct graded-root count for each figure. Each figure below five graded roots is insufficient; do not invent aggregate semantics in the browser.
2. **Given** dominant-mode attribution, **when** displaying, **then** use the producer's ≥60% explicitly attributed spend rule or mixed; never divide a root's value among modes. Inferred/unattributed spend stays visible but outside value-per-dollar.
3. **Given** missing or zero denominator and stale/partial reports, **when** displaying, **then** show unavailable/reason and original freshness, not fabricated values or silent zero. Existing heuristic gateway root fields are not silently promoted to I-19 authority.
4. **Given** a monthly proposed mode/budget change, **when** opened, **then** present it only for sufficiently supported differences, label it association and keep it advisory. No evaluator, sweep change or automatic action; existing preview/single-use/operator action contract remains unchanged.
5. **Given** candidate tests/review, **when** judged, **then** verify exact producer compatibility, count/mode/denominator regressions, API/web typechecks and independent responsive evidence through the permitted delivery path.

**Gate:** exact report contract acceptance/availability; no dependency on receipt UI, grade-action implementation or full cutover. Separate Gateway files allow a parallel lane once ready.

## Existing board stories, sizing and execution kind

Reuse [HOLOC-131](https://plane.delo.sh/33god/browse/HOLOC-131/) as the sole component I-19/I-20 epic and [HOLOC-132](https://plane.delo.sh/33god/browse/HOLOC-132/) as the existing PM contract gate. No new epic or duplicate implementation story is needed.

| Story | Existing ticket | Own-work Fibonacci estimate | Supported px mapping | Kind and dependency |
| --- | --- | ---: | --- | --- |
| 1.1 source fact inspector | HOLOC-133 | 3 | M | Local/no peer agreement; reuse retained reviewed delivery; preserve named authenticated-login acceptance hold. |
| 1.2 frozen timeline | HOLOC-134 | 5 | L | Shared; r3 mapping settled; actual snapshot integration, 1.1 sequencing, before 1.3. |
| 1.3 independent receipts | HOLOC-135 | 3 | M | Shared; actual receipt integration and 1.2. |
| 1.4 root queue/history | HOLOC-136 | 5 | L | Shared; next I-19 accepted story against r3; preserve 1.1 sequencing and actual projection acceptance. |
| 1.5 grade/revise/dismiss | HOLOC-137 | 5 | L | Shared; actual operator mutation/recovery seam and 1.4. |
| 1.6 Gateway returns | HOLOC-138 | 3 | M | Shared; actual owner-defined report mapping; separate file lane. |
| PM affected-seam coordination | HOLOC-132 | 3 | M | Settled r3 design mapping; not implementation/runtime delivery. |

The installed `px estimate HOLOC-134 5 --dry-run --json` refuses numeric input with `bad_size`; it supports XS/S/M/L/XL only. Numeric estimates above are the intended FR-8 values; mapped sizes preserve an honest native board estimate pending the existing PX-57 Fibonacci support. Do not claim the board has migrated or file another sizing ticket. Preserve any estimate changed concurrently by its owner.

### Exact terms consumed from 33GOD-195

Use [R3-CONSUMER-MAPPING.md](R3-CONSUMER-MAPPING.md): HC-K-1 maps to `krebs-i19-authority/3` §8, the §3 `snapshot`/`binding` JSON reads, §2.2 coherent pinned cuts, Pilot PX-59 completion overlay and §5 certified native turn intervals. Holocene reads through Candystore/Pilot projections and renders `complete`, `pending`, `unknown`; native binding statuses remain distinct. Accept `krebs-i19-authority/3-vectors/1` as the test specification, not executed results. Preserve root/provider separation, aliases/tombstones, historical revisions, original freshness and direct/dispatch attribution without unrelated native joins. No new command producer or start/mutation authority is added.

Native Plane `project_uuid` is not PJangler canonical project ID. Keep that routing map explicit and unavailable if absent; record the nonblocking §§3/8 clarification on HOLOC-132 and 33GOD-195, and continue against r3. Defects go on both tickets with section numbers; Krebs owns r4 amendments. No new approval round.

## PM coordination: settled contract, scoped integration proof

HOLOC-132 records the desk-directed design settlement. Do not retain it as a blanket gate waiting for all producer implementations. The existing stories retain their own actual projection, grade-authentication/recovery, canonical snapshot/receipt and return-formula integration criteria. Missing source support is pending/unknown, never fabricated. Preserve named provider/access/credential/migration holds, independent review, actual checks and production verification; exact route availability is not inferred from design settlement or a fixture.

Promote the next I-19 story, HOLOC-136, to accepted Todo with its existing HOLOC-133 sequencing relation and hold intact. This queues work for the established Krebs path without starting a duplicate worker or waiving the named authenticated-login hold. No new implementation or recurring clock is dispatched by the PM.

## Duplicate check, ownership and verification

The original 2026-12-20 intake returned 130 issues before filing the component tickets; the complete supported 2026-12-21 board read returned 138 issues and identified the existing epic HOLOC-131, gate HOLOC-132 and six stories HOLOC-133–138. Reuse all of them; create none. Inspected HOLOC-53 gallery, HOLOC-70 project revisions/review and HOLOC-89 activity; these are existing completed surfaces to reuse, not tickets to reopen or duplicate. HOLOC-129 is an active held interactive-artifact compatibility story and remains untouched. At intake CANDYS-91 was the existing metadata audit; reuse its source-mapping evidence rather than duplicate it. Its report explicitly distinguishes offline metadata reproduction from immutable snapshot membership and leaves independent outcome joins unknown, so neither its audit handback nor ticket closure counts as an accepted producer contract or live snapshot seam.

Source interfaces are implementation inputs, not assumed deployed APIs. ProjectActivity/EventStore source inspection is the existing HOLOC-133 scope; its retained candidate and delivery evidence stay on that ticket. Gateway's existing `/spend/*` heuristic responses must not be silently relabelled as retained-revision I-19 authority.

Order shared project-file changes 1.1 → 1.2 → 1.3, and 1.4 → 1.5; serialize 1.1 → 1.4 as both touch project home. Gateway work remains independent of receipt UI and grade-action implementation. Preserve real holds and collision relations; accepting Todo does not authorize dispatch through them. PM accepts/orders, Krebs alone starts implementation. No new clock, migration or evaluator is created.

Validation: component coverage mapped above; no forward story dependencies; no new database; one epic consolidates shared-file churn. R3 design settlement permits building without another approval round. Every implementation still needs its own exact integration, required checks, independent review and normal live-delivery evidence. Ticket state and current/next callbacks belong on the board and desk dashboard, not a copied status ledger.
