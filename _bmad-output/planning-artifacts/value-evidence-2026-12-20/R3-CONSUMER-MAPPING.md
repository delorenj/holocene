# HC-K-1 — r3 consumer mapping

Owner: holocene-pm. Date: 2026-12-23. Applies to [HOLOC-132](https://plane.delo.sh/33god/browse/HOLOC-132/) and the existing [HOLOC-131](https://plane.delo.sh/33god/browse/HOLOC-131/) stories.

Build the read-side contract for every existing project home, not a separate authority or dashboard.

## Settlement and delivery boundary

The I-19 desk directs Holocene to close the coordination gate and build against [krebs-i19-authority/3](https://github.com/delorenj/33GOD/blob/538b0a1/krebs/_bmad-output/planning-artifacts/i19-lineage-binding/authority-contract.md#8-what-each-owner-asked-for-and-where-it-is-answered), vectors `krebs-i19-authority/3-vectors/1`. This supersedes the earlier HC-K-1 request for a concrete authority source and any requirement to repeat semantic approval. The contract is design authority, not evidence that its new services or tests exist.

The same desk instruction authorizes committing and pushing this Holocene planning packet. Historical local-only statements in the dated records describe their original turns; they do not restrict this component publication now. No root architecture, private peer proposal, private audit data, credentials or runtime packet is copied into this commit.

## Exact HC-K-1 mapping to r3 §8

| Consumer requirement | Accepted owner source and field mapping | Presentation and proof obligation |
| --- | --- | --- |
| Immutable ticket identity, origin, human root | r3 §§2.1/3/8: `snapshot.workspace_key`, `roots[].root_key`, `members[].ticket_key`, `members[].project_uuid`, aliases, tombstones, `origin`, `origin_evidence`, `human_root`. Ticket keys qualify workspace UUID and immutable issue UUID; refs are display only. | Read via Candystore/Pilot projections. Never infer human origin from an author display name, a parentless row or Done. Plane project UUID is not PJangler canonical project ID; retain the explicit owner mapping for routing, or show unknown/unavailable. |
| Development completion | r3 §3 and §8: Pilot PX-59 composes the provider completed-group transition with its activity ID and actor onto the pinned snapshot. | Lineage may be complete while completion eligibility is pending. Only the authoritative completed-human-root overlay makes a root eligible. Closure is not an independent outcome receipt. |
| One coherent retained cut | r3 §§1/2.2/3: `incarnation`, `revision`, `head_revision`, complete affected root versions and retained `history[]`; mutation `root_vector` carries before/after versions. | Pin `(workspace_key, incarnation, revision)` with retained usage/attribution/value revisions. Cross-root moves include the whole affected subtree. Never assemble a complete display from mixed cuts or replace an old cut with head. Restore changes incarnation; prior pins remain history. |
| Pinned versus latest and uncertain reads | `krebs authority snapshot --json`: request `workspace_key`, `incarnation`, numeric `at` or explicit `latest`, roots or ticket. Response `status` is `complete`, `pending` or `unknown`. r3 §3 authenticates the local principal against agent registry and enrolled Plane member. | Preserve the three statuses and original freshness/reasons through Candystore/Pilot. Down/unavailable or unsupported reads are unknown, not an empty successful queue or numeric zero. A projection behind its requested revision is pending unless the owner serves a complete authority fallback. |
| Authority versus provider effect | r3 §2.3 and §6 keep authority decisions separate from provider outcomes `none`, `in_flight`, `confirmed`, `not_applied`, `unknown`. | Display separate facts when supplied. Holocene does not recover writes, adopt a matching provider state, compensate over operator edits, or invoke start/mutate/bind. |
| Certified time-effective binding | `krebs authority binding --json`, r3 §§3/5: `binding_key`, certified harness/native session/incarnation, `turn` or current, optional `as_of_binding_rev`; response `status`, `ticket_key`, `source`, `binding_rev`, `[from_turn,to_turn)`, `evidence`. | Keep native statuses `bound`, `unbound`, `pending`, `unknown` distinct; do not coerce them to snapshot status. Preserve old binding revisions, next-turn correction and late first-turn/child repair. Uncertified incarnation and ambiguous turn joins remain unknown. Proven request/dispatch attribution needs no unrelated session join. |

Holocene consumes these authority facts through Candystore and Pilot; it does not introduce a direct producer-specific UI feed or new Bloodbank command producer. The CLI is the upstream owner read source, not a new browser endpoint. Exact projection DTO/route integration is implementation work with the owning producers, not another approval round.

## Test mapping and remaining delivery evidence

Use r3 §9 case IDs in implementation tests: V01/V02/V10/V11/V26/V27 for coherent cuts, retained historical reads and restore; V12 for separate uncertain provider effects; V14–V18/V23/V24/V34 for binding precedence, native-order uncertainty, late correction/children, independent direct attribution and as-of replay. Include aliases/tombstones, missing project routing, independent lineage/completion statuses, and all three snapshot presentation states. These are accepted specifications, not executed test results.

HOLOC-132 is the settled coordination decision, not a certificate that all projections, grade writes, frozen snapshots or returns are live. Its former broad conditions remain delivery criteria on the existing stories:

- HOLOC-134/135: actual canonical frozen snapshot/receipt representation and real claim-specific joins via Candystore/Waybill/Bloodbank.
- HOLOC-136: pinned authority plus Pilot completion overlay and Candystore value queue/history, with honest pending/unknown; no grade writer.
- HOLOC-137: actual authenticated operator grade/dismiss authority, revision conflict and same-operation recovery/readback. No fourth Holocene command.
- HOLOC-138: owner-computed per-figure formula, explicit-spend denominator, contributing roots/counts and real return projection. No browser-invented aggregation.

These are scoped integration/acceptance obligations, not reasons to reopen 33GOD-195 or demand new operator approval. Code workers retain independent spec/quality review, required checks, reviewed main landing and normal AGENTS.md production verification. Fixture proof must be labelled; a missing live owner interface cannot be replaced with invented data.

## Next story and preserved holds

Promote HOLOC-136, the next I-19 read-side story, to Todo for the existing Krebs path. Its existing HOLOC-133 source-file sequencing dependency and blocked label stay: HOLOC-133 is landed/deployed but still explicitly held for an operator-only authenticated browser login. Do not clear or comment-nag that named hold, close it by assumption, remove the collision relation, or start a competing worker. Promotion is accepted queue placement, not dispatch or proof implementation has started. Krebs alone starts the story after its real prerequisites clear.

HOLOC-134/135/137/138 retain their own unresolved affected integration criteria and holds. PX-30/PX-36, BB-33 certification, existing access/credential/migration restrictions and all unrelated owner holds are unchanged. No new clock, service installation, restart, deployment, evaluator or credential operation is part of this planning turn.

## Nonblocking contract clarification

r3 §§3/8 supply native Plane `project_uuid`, not PJangler's canonical project ID required for the existing Holocene project route. Holocene will never equate these namespaces: Holocene must obtain and verify that explicit routing map from Pilot/PJangler; until then the link is unknown/unavailable. Record this clarification on HOLOC-132 and 33GOD-195 and continue against r3; Krebs owns any r4 amendment. This is not a re-approval request or a new global blocker.

## Decision basis

Choose the settled r3 owner boundary and preserve the real named hold rather than restarting contract approval or bypassing authenticated acceptance. Pillars: `reversible-beats-cautious`, `it-behaves-like-it-looks`, `belsky-doctrine`; Dogfood the Platform and Build LEGO, Not Statues. The shared mapping serves all existing project views with no additional authority.

## Checks and next action

Documentation-only verification: compare this mapping with the committed parent r3, check referenced sections/vector IDs and local input paths, inspect whitespace and exact owned-file diff, then prove the committed packet is on remote Holocene main before closing the gate. Application typechecks, authority vectors, browser checks and runtime integration are not run by this planning turn.

After the gate closes, the owning PM reads `px show HOLOC-136 --json` and `px status HOLOC-136 --json` from the Holocene repo. Once the existing HOLOC-133 login-dependent acceptance is resolved by its owner, verify that result and all remaining holds, retain the 133→136 blocks relation, clear only a genuinely resolved `lifecycle:blocked` label through the supported lifecycle, and let Krebs start the already accepted story. Existing Candybar/Krebs attendance remains the clock; this turn adds none. Current board state and callback outcomes belong on the tickets and desk dashboard, not a copied status ledger.
