# HOLOC-107 source acceptance and historical checkpoint

## Current superseding checkpoint

The final native candidate
[`a2cc92be906a9db1db89a4d8aa2a995e717c5694`](https://github.com/delorenj/holocene/commit/a2cc92be906a9db1db89a4d8aa2a995e717c5694)
passed independent [specification](reviews/holoc-107/holoc-107-spec-final.md) and
[quality](reviews/holoc-107/holoc-107-quality-final.md) review against accepted immutable
[HOLOC-105](https://github.com/delorenj/holocene/blob/49341b28d47b4e01bfe79851aec4f82d00956314/apps/api/auto-enrollment-proof.md#identity-bound-read-only-status-polling).
The previous contract blocker and waiting instructions below are historical, not
an active hold. Source is ready for ordinary landing under standing owner authority;
no mobile release, enrollment activation or credential/permission change is authorized.

### Acceptance evidence

1. The actual native controller and HTTP transport completed enrollment and post-expiry
   recovery/re-enrollment against the immutable accepted server store, with synthetic
   issuer, registry and operator fixtures. The worker, both reviewers and PM exercised
   that composition. Status proofs bind the current request, key and confirmation challenge;
   old-challenge, cross-purpose, wrong-key, wrong-request and missing proofs were rejected.
2. Unchanged AndroidKeyStore AES-GCM and signing-key code retains the R2 real Android
   debug instrumentation proof: seven persist checks, force-stop, then 72 reopen/recovery
   checks in another app process. The final status-only delta did not repeat that rig.
3. Both native private clients share enrolled-first credential resolution and admission.
   Missing/unusable credentials deny requests; transition tests cancel admitted calls and
   discard stale replies. Already-dispatched bytes cannot be recalled.
4. Empty-build and synthetic build-injected sideload variants each passed 297 unit tests
   with zero failures/errors/skips. Enrolled credentials win; only genuinely absent
   enrollment permits fallback, never damaged or unresolved issuance custody.
5. Credentials remain native and encrypted; reviewed source introduces no WebView credential
   bridge or secret-bearing logs/errors. Stored-byte and redaction checks use synthetic
   secrets, not real credentials or a universal production leak audit.
6. Lost/malformed redemption replies, failed writes, key loss, expiry and 404 retain
   fail-closed custody. The joined test proves authoritative recovered status followed by
   deliberate reset and fresh enrollment without duplicate issuance of the old identity.

The PM independently reran sanitized native unit/lint/debug app and test APK gates,
API/web typechecks, and the quality reviewer's joined recovery/proof-negative probes;
all exited 0. Native lint has 20 warnings, zero errors; pnpm retains its existing
unresolved NPM_TOKEN warning. Final owned source is committed; ordinary landing must
preserve this exact candidate's ancestry and these frozen review records.

The prior worker and reviewers could not resume across the new dispatch (unknown/not
retained). One supervised coding replacement and two independent reviewer replacements
continued the same preserved branch, with no parallel implementation. The earlier Codex
quota failures remain failures, not successful Codex execution. The earlier notes below
preserve that history. See `HOLOC-107-native-enrollment.md` for commands and limitations.

HOLOC-108 owns presentation/driving actions, and HOLOC-103 retains live ingress and genuine
Play/Honda release integration. Neither a mobile release nor live enrollment was performed.

— holocene-pm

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
