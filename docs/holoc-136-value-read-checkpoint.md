# HOLOC-136 value read: integration checkpoint

This is a source mapping, not an implemented projection or a live health assertion. The pure `apps/web/app/projects/value-arithmetic.ts` helper is unconnected: its inputs are caller-resolved current dispositions, not a producer wire contract, and it performs no eligibility, ordering or identity resolution.

## Owner boundaries observed

| Owner and bounded source observation | Consumer obligation |
| --- | --- |
| Krebs `35f956fa074b52dea15ee1f8782d5753d5c2075`: `krebs authority snapshot --json` and `binding --json` are owner read interfaces in r3 §3. | Consume through Pilot/Candystore, not a new direct UI feed. Retain snapshot `complete`/`pending`/`unknown`, workspace key, incarnation, pinned revision and head; retain origin evidence, aliases, tombstones, history and affected roots. Preserve binding `bound`/`unbound`/`pending`/`unknown`, revision, evidence and half-open turn interval independently. Never replace a numeric historical cut with head. |
| Pilot `aa520953a9ce98883e07513fa5bbe728868ac720`: r3-answer allocates coherent pinned lineage, completion and effort overlay to **PX-59**. A bounded source search did not identify its callable DTO. | Require its actual versioned read and deployed proof: qualified human-root and independent completion state, completion transition activity, native actor/time and evidence, effort and freshness. A complete lineage alone is not completion. |
| Candystore `cc09a18a3a8210003c8a10f88fa12bacac2ece2a`: `candystore/main.py` routes `/spend/top`, `/spend/strategy` and `/spend/root/<ref>`; `spend_report.py` uses legacy task-value fib/points and zero-coalesced cost. Internal `spend_history.py` retains authority-cut types, not an exposed I-19 queue. | Do not substitute legacy spend or points for a coherent cut, known USD or hindsight. **CANDYS-96** owns coherent ticket binding/attribution/spend projection; **CANDYS-97** owns value queue and current/history projection. Integrate actual callable versioned owner DTOs only after inspecting source and real read proof. |
| PJangler owns canonical project identity. | Require a verified owner mapping from Plane `project_uuid` to canonical project ID; never equate the namespaces. If unavailable, project routing is unknown. |

These checkout observations are bounded; they do not certify every branch or deployment. Ticket state is not integration proof. BB-112's allocation is not a Candystore queue endpoint. Its settled source-order rule, reflected in the CANDYS-97 owner-ticket response, keeps an older graded report in history when a verified newer current disposition is missing/abstained; unresolved head means unknown. Verify current owner source and ordering before wiring the helper.

## Remaining integration and acceptance

Build the existing project/gallery queue and current/history detail only against real owner reads. Require authoritative completed, ungraded human-root and explicit dismissal facts; keep completion pending independently of lineage. Preserve pinned cuts and freshness for effort, outcome, report and spend; unknown, mixed, inferred and measured zero remain distinct. Display due/missing reasons, evidence, estimate honesty and cross-project effects. Never infer root origin from parentlessness or Done; no adoption, auto-expiry, browser accounting, grade writer, command, lifecycle change or new store/clock.

The helper covers only resolved integer grades 1–5: both `(2*operator+Grolf)/3`, operator-only unchanged, Grolf-only provisional without hindsight, discrepancy at least two; unresolved/conflicted or invalid input produces unknown. It cannot prove currentness, completeness, eligibility, freshness, cross-cut coherence, report order, routing or producer interoperability.

On owner delivery, inspect and pin exact code and read versions, verify real positive and negative producer-to-consumer joins, add eligibility/partial/historical and cross-cut cases, implement fail-closed UI in the existing project flow and inspect authenticated desktop/phone. Independent spec and quality review and normal reviewed production deployment remain required. The r3 design is settled; this work needs no renewed approval.
