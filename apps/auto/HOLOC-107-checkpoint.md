# HOLOC-107 durable checkpoint — status-proof delta awaiting independent review

## Current superseding checkpoint

The HOLOC-105 status contract is now accepted at immutable
[49341b28d47b4e01bfe79851aec4f82d00956314](https://github.com/delorenj/holocene/blob/49341b28d47b4e01bfe79851aec4f82d00956314/apps/api/auto-enrollment-proof.md#identity-bound-read-only-status-polling).
The previous pending-contract blocker below is historical. A replacement supervised
Hermes worker implemented the status proof on the preserved branch; the previous Codex
carrier remained failed and did not implement this delta. Final source review remains
open, not accepted by the old R2 reviews. See the top of
`HOLOC-107-native-enrollment.md` for exact gates, absolute receipts, failures and limits.
`origin/main` at 29d6b0fc41592234e271963f0537b35d72d337a7 was merged in this worktree;
no main landing, board mutation, live credential or deployment was performed. Parent
must independently review the exact branch candidate and complete its own landing.

---

# Historical checkpoint — final protocol integration pending

[Ticket](https://plane.delo.sh/33god/browse/HOLOC-107/) · [Native candidate](https://github.com/delorenj/holocene/commit/91f51965342465f7faeb0390dc3d85f7117aebe4)

## Delivery and custody

- Checkpoint authored by **holocene-pm** on 2026-12-12. This is unfinished ordinary-delivery work, not completion or a release.
- Owning repository: `/home/delorenj/code/33GOD/holocene`.
- Preserved worktree: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-107-native-enrollment`.
- Preserved branch: `holoc-107-native-enrollment`; source candidate `91f51965342465f7faeb0390dc3d85f7117aebe4`, starting from `29e8e554c14a2a529747346262a9c2441e81965f`.
- Parent independently read back the remote branch at the exact source SHA. This note is a subsequent evidence-only commit on the same branch. Resolve its current SHA with `git rev-parse origin/holoc-107-native-enrollment`.
- Standing owner and repository policy permit ordinary source commits and branch preservation. The live ticket excludes release publishing/deployment. No main merge, mobile release, deployment, live enrollment, vault access, real credential/permission change or production restart occurred in this turn.
- Shared main-checkout runtime notes and all sibling worktrees remain untouched by this supervisor. Candidate source paths are committed. Independent reviewers' seven runtime reports/coordination files remain local and are preserved, not discarded or staged.

## What was implemented

One application-owned native credential path serves both Wingman and private digest requests (`belsky-doctrine`, Pillar 3: Build LEGO, Not Statues). It includes P-256 enrollment proof, AndroidKeyStore AES-GCM persistence, durable transaction custody, enrolled-first resolution, sideload fallback only for genuinely absent enrollment, fail-closed corruption handling, explicit damaged-key recovery, and shared request admission/cancellation. Secrets stay native; production endpoints, bounded requests and redacted failures are enforced. No parked-only restriction, automatic enrollment, polling clock or JavaScript credential interface was added.

Owned source and evidence paths (relative to the owning repository):

- `apps/auto/DEV.md`
- `apps/auto/HOLOC-107-native-enrollment.md`
- `apps/auto/HOLOC-107-checkpoint.md` (this note)
- `apps/auto/app/src/main/java/sh/delo/holocene/auto/AgentPad.kt`
- `apps/auto/app/src/main/java/sh/delo/holocene/auto/AndroidAutoCredentials.kt`
- `apps/auto/app/src/main/java/sh/delo/holocene/auto/AutoCredentials.kt`
- `apps/auto/app/src/main/java/sh/delo/holocene/auto/AutoEnrollment.kt`
- `apps/auto/app/src/main/java/sh/delo/holocene/auto/AutoEnrollmentTransport.kt`
- `apps/auto/app/src/main/java/sh/delo/holocene/auto/DeviceCredential.kt`
- `apps/auto/app/src/main/java/sh/delo/holocene/auto/DurableCredentialRecord.kt`
- `apps/auto/app/src/main/java/sh/delo/holocene/auto/PadDigestClient.kt`
- `apps/auto/app/src/main/java/sh/delo/holocene/auto/SessionFocusClient.kt`
- `apps/auto/app/src/test/java/sh/delo/holocene/auto/AutoEnrollmentTest.kt`
- `apps/auto/app/src/test/java/sh/delo/holocene/auto/DeviceCredentialTest.kt`
- `apps/auto/app/src/test/java/sh/delo/holocene/auto/DurableCredentialRecordTest.kt`
- `apps/auto/app/src/androidTest/java/sh/delo/holocene/auto/NativeEnrollmentInstrumentation.kt`

## Required checks and acceptance evidence

1. **Native enrollment protocol:** real native controller/HTTP transport and an immutable HOLOC-105 server-store fixture completed initial enrollment and lost-redemption-reply → restart → operator recovery after expiry → recovered status → reset → restart → fresh enrollment. The independent spec reviewer reran this composition successfully. Server reference was `baee525ddb23c73b0bb0312098ee4f3078e4e957`; issuer, registry, native cipher and operator fixture were synthetic. **This reference is not the final accepted protocol**; see blocker below.
2. **Keystore persistence:** actual isolated API-36 Android debug instrumentation passed seven persist checks, then 72 reopen/recovery checks after force-stop in another app process. It exercised AndroidKeyStore, actual native encrypted records, key deletion/replacement and injected final-journal/confirmation I/O faults. This is not a physical reboot, power-loss, biometric-invalidation, StrongBox, Play or Honda proof.
3. **Both private native clients:** shared dynamic enrolled-first resolver/admission tests and independent private HTTP probes passed. Unusable storage denies requests. A transition cancels admitted calls; already-dispatched bytes cannot be recalled. No retroactive revocation is claimed.
4. **Sideload fallback:** synthetic build-injected runs passed and existing fallback/precedence tests exercise both clients. The R2 synthetic run exited successfully, but its XML was overwritten by the final no-injection run; do not claim its final count was independently retained. The prior R1 synthetic XML is preserved with 295 passing tests.
5. **Privacy:** source review found no new credential bridge/log/error leak. Real Android instrumentation checked that synthetic bearer plaintext was absent from stored payload/journal. Real JCE proof verification against immutable HOLOC-105 accepted the intended signatures and rejected cross-purpose replay. No universal production leakage proof is claimed.
6. **Failure/retry:** independent probes confirmed damaged-identity recovery, durable uncertainty after malformed/lost replies, final-journal durability confirmation on reconstruction and denial during repeated recovery fsync failure. Retry works against the tested server-store revision, not yet against the pending status-PoP contract.

Final no-injection JUnit XML: **297 tests, zero failures/errors/skips**. Native unit/lint/debug app and test APK tasks exited 0. Lint had 20 warnings, zero errors. Parent independently reran API and web typechecks after R2; both exited 0 with the existing unresolved NPM_TOKEN configuration warning. Parent reran `git diff --check` and the independent R2 quality probe; both passed. No test cancellations were counted as passes.

Initial independent reviews **returned** the candidate for permanent invalidation dead ends, lost recovery custody, clock skew, request-admission race and incomplete durability. Those were repaired in two rounds. Original vulnerable-outcome probes remain unchanged; their expected failures on repaired code are not passing verdicts.

Independent final reviews accepted exact source candidate `91f51965342465f7faeb0390dc3d85f7117aebe4` **for the native source scope against baee525**, not final protocol/release/production acceptance:

- Spec: `runtime/holoc-107-spec-r2.md`, reviewer `sa-0-693865a9` — ACCEPT; independently reran joined server/native recovery and durable-record probes.
- Quality: `runtime/holoc-107-quality-r2.md`, reviewer `sa-1-f1528c30` — ACCEPT; independently tested failed and successful durability recovery against the actual store/controller/filesystem.
- Prior reports remain beside them: `holoc-107-spec-review.md`, `holoc-107-quality-review.md`, `holoc-107-spec-rereview.md`, `holoc-107-quality-rereview.md`.
- Coordination record: `runtime/holoc-107-upstream-recovery-coordination.md`.

Both original Codex R2 resume attempts failed before implementation with quota/compaction errors (exit 1). The existing supervised Hermes coding worker performed R2 under explicit fallback authorization. No successful Codex R2 turn is claimed. No provider credentials or gateway configuration were changed.

## Concrete blocker and ownership

**HOLOC-105's active server implementation/review owns the final status contract.** Fresh live comments on HOLOC-105 and HOLOC-107 say `/status` is being changed from request-id-only reads to installation-key proof of possession with a distinct status signing purpose. Its committed normative document, exact accepted SHA, request/key binding and response freshness must come from that owner. Current native candidate sends request ID only and therefore is not compatible with that forthcoming repaired contract. A source PASS against baee525 does not waive this newly identified delta. Do not consume dirty sibling source or invent another native-only protocol.

**Remaining native owner: the existing HOLOC-107 supervised coding worker and existing independent reviewers.** Once the server owner supplies its accepted immutable contract, implement only the native status-PoP delta, repin the joined fixture and repeat affected spec/quality checks on the exact corrected source SHA. Clear recovery only on authoritative same-identity recovered status; never treat expired, missing, 404 or an unauthenticated assertion as revocation. Keep unresolved issuance fail-closed.

No owner product choice is needed. Do not ask Jarad to approve source delivery again. HOLOC-108 owns presentation/driving actions; HOLOC-103 retains the full released Play-trusted Honda integration gate.

## Executable resume

Prerequisites: fresh live HOLOC-107 is eligible; HOLOC-105 owner has published and independently accepted the final normative status-PoP contract. Reuse this worktree and branch; do not create another implementation lane or modify a sibling's checkout.

```bash
cd /home/delorenj/code/33GOD/holocene/.worktrees/holoc-107-native-enrollment
px --workspace 33god --board 727a2b17-a1dd-46f6-b583-afa5a2d2cdae show HOLOC-107 --json
px --workspace 33god --board 727a2b17-a1dd-46f6-b583-afa5a2d2cdae show HOLOC-105 --json
git status --short --branch
git fetch origin
git show <accepted-HOLOC-105-SHA>:apps/api/auto-enrollment-proof.md
```

Pass the exact immutable contract to the same native worker; preserve all custody, review and failure evidence. After the delta, run sanitized native checks using the existing isolated scratch cache/init script documented in `HOLOC-107-native-enrollment.md`, preserve separate synthetic-sideload and empty-build XML, rerun the joined lost-reply/post-TTL recovery test against the accepted server blob, and obtain affected independent reviews. No release or live enrollment is authorized here.

For authorized landing only after those checks: integrate `origin/main` with `git pull --no-rebase origin main` in the owned lane, inspect conflicts without touching another agent's changes, land reviewed commits to main and verify each commit is an ancestor of `origin/main`. Preserve runtime reviews outside the disposable worktree before removing it. If an unrelated file conflicts, abort and hold naming its owner; never stash/reset/switch the shared checkout. Run `git unpushed` and address only this ticket's authorized paths. Close this no-review-step ticket only after that delivery evidence exists.

— holocene-pm
