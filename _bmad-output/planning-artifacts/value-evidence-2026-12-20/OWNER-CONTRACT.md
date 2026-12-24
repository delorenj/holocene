---
name: Holocene value and evidence consumer proposal
revision: HC-VE-1
status: proposed-to-peer-owners
owner: holocene-pm
created: 2026-12-20
architectureRevision: 4db9fca7146fc2154be3061c19b3a7e55ad3af43
---

# HC-VE-1 — exact affected-seam counterproposal

> Requirement baseline and historical offer. [R3-CONSUMER-MAPPING.md](R3-CONSUMER-MAPPING.md) is the working HC-K-1 authority mapping under the 2026-12-23 desk settlement. Its publication instruction supersedes this component packet's earlier local-only restriction, not private peer/root restrictions. Remaining actual integration proofs stay on the existing stories; HOLOC-132 is not an all-producers-runtime gate.

Build sourced value/evidence presentation for every existing project home, not a second dashboard or recorder.

## Authority and disposition

Holocene accepts the display responsibilities and invariants of final local architecture AD-7–9, with AD-1/3/5 identity and accounting constraints. Source: parent `_bmad-output/planning-artifacts/architecture/architecture-i19-value-evidence-2026-12-20/ARCHITECTURE-SPINE.md` at local commit `4db9fca7146fc2154be3061c19b3a7e55ad3af43`, SHA-256 `2cb92406395a78aafe63198091b73971143f80f6ba5cead6df850337a0203922`. Its repaired candidate was independently reviewed; that is not peer wire acceptance or runtime proof. The root publication refusal remains binding: do not push, upload, republish, cherry-pick or otherwise route around it. This component planning packet also remains local; ticket coordination is authorized.

**HC-VE-1 is Holocene's consumer counterproposal, not an installed API, new event schema, or peer acceptance.** No endpoint, transport, event name or implementation technology is selected here. Peers may accept these exact semantics/fields or propose a versioned compatible mapping to their owner contract. Every mapping and exception must be recorded before dependent implementation. Silence, a queued invocation and architecture-final status are not acceptance.

## 1. Identity and common response metadata

Projection containers carry response-level window, coverage, freshness and revision metadata. A single-root detail carries `ticket` at its root; a collection or aggregate report carries identities and source references per root in `roots`, and each grouped figure names its contributing root identities and distinct counts. No aggregate is assigned one artificial ticket identity. Required fields by level:

- `contract_revision`: exact producer contract revision and explicit compatibility mapping to HC-VE-1.
- `ticket`: `{workspace_id, issue_id, display_ref, project_id}`. `workspace_id` is the verified Plane namespace, `issue_id` the immutable provider ID within it, `project_id` the PJangler canonical ID. Display refs/aliases never serve as identity. Deleted identities remain tombstones. Migration identity is unresolved until its owner proves the old/new mapping; Holocene cannot infer continuity.
- `as_of`: `{generated_at, observed_through, window_from, window_to, lineage_cut_id, attribution_revision, usage_revision, value_revision}`. Times are UTC RFC3339; windows are half-open `[from,to)`. Unavailable revision/time values are null with reasons; never replaced with the current clock.
- `coverage`: `{state, reasons, missing_count, conflict_count}` where state is `complete|partial|unknown|pending|unavailable`; counts may be null if unmeasured. A down source is not a healthy empty list. Stale retained rows retain their original source time and a visible stale marker.
- `sources`: arrays of `{owner, record_id, event_id, field_pointer, representation_revision}` as applicable. Event and field coordinates refer to the named canonical structured representation, not promised original wire bytes. Missing coordinates remain explicit.

One response claiming complete subtree spend must name a coherent committed lineage cut (or equivalent correlated root-version set) and retained attribution/usage revisions. A mixed pre/post-reparent read is pending/unknown, not complete. The producer owns the request namespace/key, event-delivery mapping, correction precedence, effective binding intervals and crash/rebuild recovery. Holocene neither re-derives those nor sums event deliveries. All admitted producers need an owner-accepted mapping, including bypass writers; unsupported ones remain unknown.

## 2. Value queue and report read projection

Per root:

- `eligibility`: `{human_root, development_complete, cutover_eligible, deleted, reason, source_refs}`. Booleans may be null when unresolved. Development-complete means the board's applicable QA/review or Done meaning, not a UI guess from a label. Pre-cutover historical audit runs stay outside provenance trees. Existing open legacy tickets may still carry session attribution without becoming roots.
- `completed_at`: source time or null; `dismissed`: explicit operator dismissal record or null. Ungraded eligible roots remain queued until graded or explicitly dismissed; no automatic expiry.
- `effort`: `{own_points, rolled_up_points, complete, unset_issue_ids}`. Points are null/unset or one of 1,2,3,5,8,13,21 for own work. Incomplete rollups cannot look complete or zero.
- `spend`: `{node, subtree, inferred, unattributed}`. Each quantity exposes available token categories and `usd` as a nonnegative decimal string or null, `currency: USD`, `coverage`, and source revisions. Measured zero is distinct from missing USD. Categories and any overlap follow the producer's accepted accounting contract; the UI must not add explicit, inferred and unattributed as if known disjoint. Subtree totals are producer-computed from unique logical requests and descendants; evidence-link fanout never adds cost.
- `operator_grade`: null or `{grade, note, recorded_at, actor_id, revision, source_refs}`; integer grade 1–5. `operator_grade_history` retains revisions, including reopening after grading.
- `grolf_report`: null or `{grade, findings, evidence_refs, estimate_honesty, cross_project_effects, recorded_at, revision, provisional}`; grade 1–5 and revision history retained. `report_due_at` and `report_missing_reason` expose the 24-hour report obligation honestly.
- `hindsight_value`: null without an operator grade; operator grade alone when no report; otherwise exactly `(2*operator_grade + grolf_grade)/3`. Both input grades are displayed beside it. A difference of at least two is flagged. Grolf-only remains provisional and never becomes a hindsight score.

Effort, receipt-backed success and hindsight value are three separately labelled sections. A development-complete or closed ticket is not proof of successful delivery. An evaluator's suggested score is not either authorized grade.

## 3. Explicit operator mutation boundary

**Counterproposal to a Holocene-owned grade producer:** do not add a fourth Bloodbank command or domain-event publisher. `AGENTS.md` authorizes only the existing three command producers. Candystore/value authority and Bloodbank must agree an owner-side write path; Holocene may wrap that path on an explicit signed-in operator click only after acceptance. Existing `candystore value set` is not presumed compatible merely because the name exists.

Required request semantics (transport/path chosen by owners): `{operation_id, operation, ticket:{workspace_id,issue_id}, expected_value_revision, grade, note}`. `operation` is `grade|revise_grade|dismiss`; `grade` is required only for grading and is an integer 1–5. Identity is derived from the trusted authenticated server boundary, never from a caller-supplied actor field. The authority rechecks human-root and development-complete eligibility and operator identity at application time, atomically appends the revision and returns the persisted operation/result revision. Non-root, agent, unresolved eligibility and invalid grades are refused. A stale expected revision is a conflict, not a lost update. Concurrent distinct actions against the same expected revision conflict; a deliberate later revision after reading the new current revision is allowed and uses a new operation identity. Retry uses the same operation identity; after an uncertain response, reconcile that identity before another write. Concurrent tabs and lost responses cannot create two grades. Dismissal is explicit and attributable. Reopening retains history. No read, preview, refresh, save-draft or evaluator call grades anything, and no grade operation changes lifecycle, dispatch, deployment, mode or budget.

Peer acceptance must name the actual authority, authentication delegation, idempotent recovery and readback path. Until then grading integration remains unimplemented; this is not a request for another operator approval.

## 4. Reproducible evidence and receipt presentation

`evidence_snapshot` exposes `{snapshot_id, selection, boundary, order, late_arrival_policy, dedupe_rule, representation_revision, export_revision, digest_algorithm, digest, source_map, gaps, redactions, truncations, byte_availability}`. Selection is frozen and bounded; boundary includes the producer's stable ingestion/selection high-water, not just a time-DESC offset. Ordering includes occurrence/arrival distinction and stable tie-breaks; concurrent children do not acquire invented causal order. Late arrivals either form a new revision or remain outside the frozen snapshot under the stated policy. Digest binds only the versioned canonical representation. Source map contains original event IDs plus field pointers in that representation. JSONB is not original wire-byte capture.

Each `outcome_link` names `{link_id, ticket_identity, run_ids, snapshot_id, receipt, verification_state, reasons}`. Associations are many-to-many and never provenance parents. `verification_state` is `provisional|verified|unknown|conflict`. A verified row additionally requires the exact accepted identity/attribution contract, reproducible snapshot and a claim-specific independently verifiable receipt. The receipt records `{receipt_id, kind, observer, observed_at, target_revision, artifact_identity, source_refs, independence_basis}` with applicable fields required by kind `test|artifact|deployment|review|recipient`. A test pass proves only its test scope; source landing, deployment and recipient delivery are distinct. A missing or conflicting exact revision/artifact/time or independence basis remains unknown. Closure, agent assertion and tool completion alone do not produce verified receipt badges.

`evidence_class` stays visible as `agent_assertion|tool_observation|independent_receipt|evaluator_prediction`. Predictions, if ever separately authorized, retain evaluator/rubric revision, source digest, confidence, abstention and citations; they never become receipts, grades or lifecycle/deployment authority. This intake authorizes no evaluator invocation, vendor export or paid access.

## 5. Return-report projection (FR-18)

Consume owner-computed rows containing window/revisions, distinct graded/ungraded-root counts, per-root hindsight value, effort and subtree spend, explicit/inferred/unattributed breakdown, and mode/strategy spend split. Each mode/strategy value-per-dollar figure additionally carries its owner-defined aggregation formula, computed result, explicit-spend denominator and contributing root identities with a distinct graded-root count for that figure; no browser aggregation invents a value rule. Producer applies the 60% explicit-spend dominant-mode rule; otherwise mixed. Value is not divided among modes. Show sample size for every figure; fewer than five graded roots is insufficient. Inferred/unattributed spend is visible but excluded from value-per-dollar; missing or zero denominator returns unavailable with a reason, not invented infinity or zero. Monthly proposals are made only for sufficiently supported differences, labelled associations and operator decisions, never automatic mode or budget switches. The hourly sweep never consumes hindsight value.

## 6. Owner acceptance and contract-test gate

| Peer | Exact responsibility to accept or counterpropose |
| --- | --- |
| Candystore PM | §§1–2,4–5 producer schema/mapping, null/unknown behavior, retained revisions, coherent spend, reproducible snapshot/export, receipt read model; nominate owner boundary for §3 |
| Bloodbank PM | source-event/field and representation semantics, accepted producer/schema revisions and no invented event types; boundary compatibility for §3 |
| Krebs PM + Pilot PM | workspace-qualified immutable identity, root/development eligibility and coherent lineage cut/version inputs; operator/human holds remain untouched |
| Grolf / 33god-pm | report revision/current-history, provisional-only treatment, estimate honesty, cross-project effects, 24h missing reasons and root acceptance boundaries |
| Actual receipt / Waybill owners via Candystore and root | canonical snapshot/replay contract and claim-specific independent receipt provenance; no claim of their acceptance in this packet |

Record acceptance as: owner identity, exact contract/test revision or explicit field mapping, accepted clauses, exclusions, evidence location, next owner action. No peer row is accepted yet. The PM-owned contract gate ticket records replies; only its genuinely affected dependents wait. Workspace migration, reserved actions and existing access holds remain with their owners and do not block the source-link slice.

Required contract tests before accepting shared implementation: renamed refs/workspace ambiguity/tombstones; duplicate usage delivery vs correction; conflicting corrections; late first-turn binding and a preexisting child; independently bound child; equal/concurrent effective times; coherent concurrent reparent and crash/rebuild; old/new report replay; missing USD; partial/unknown source; operator-only grade, stale revision, duplicate/lost mutation response; all grade/report formula combinations; frozen canonical digest/source coordinates and late arrival; many-to-many links without spend fanout; assertion/prediction/closure never verified; wrong revision, stale or conflicting receipts. Fixture passes do not establish real producer integration or deployment.

## 7. Already compatible local seam

The independent source-link story uses current Holocene-owned `ProjectTimeline` facts (`id`, `type`, `at`, `actor`, `basis`, `kind`, `outcome`, `taskKey`), coverage/source metadata, shared `EventStore` collection, existing project/gallery/revision routes and authenticated same-origin reads. Its bounded server-side lookup must validate that the requested event is the selected project's currently attributed fact in the requested supported window; missing, expired, ambiguous or mismatched identity fails closed as unavailable/conflict, not cross-project fallback. Return only an allowlist: event ID/type/time, trusted actor display, producer/source identity, collection cursor/time, project ID and the same fact's attribution basis/kind/outcome/task key. Do not return full `data`, prompts, replies, tool arguments/results, auth material or arbitrary envelope extensions. Source coordinates identify the structured record; this is not raw-byte viewing. Test direct lookup requests, hostile/private payloads and project/window-switch races, not only selection from the UI. It may add this read-only lookup/inspector on the existing collection. It does not consume HC-VE-1, identify human roots, sum spend, invent frozen snapshots or claim independently verified outcomes. No new upstream contract, feed, recorder, store, command, timer or model call is needed for that slice.
