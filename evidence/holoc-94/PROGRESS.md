# HOLOC-94 supervised candidate progress

## Current status — independent review repair supersedes the initial handoff

- Supervisor checkpointed/pushed rejected candidate `8ddc454332f2baf8fb143e23d9ec74b85f2a405b` after
  base `1b40f4a7f6305382f1765a1130cd59af2d00fe37`. Both are preserved. The repaired checkpoint is the
  descendant commit containing this document, not the rejected candidate or the original base.
- The same carrier repaired S1, S2/Q3, S3, Q1, Q2, the conditional TTS risk, and all six supervisor follow-ups
  (duration identity, legacy isolation, permission owner, public TTS completion, safe mapping updates,
  unsupported-host refusal), followed by parent Honda S4–S7 (explicit-only shared consent, wheel-first
  guidance, truthful sound outcomes and bounded/single-arbiter spoken feedback). Supervisor independently
  repeated the final gates before the scoped branch checkpoint. Second independent exact-SHA review remains required.
- Current verification: **256 native JVM tests**, lint/debug assembly, **152 Pad tests**, Pad/API/web typechecks,
  all six existing browser suites plus the expanded adversarial suite, and eleven compiled native boundary receipts PASS.
- Source hashes, exact checks and boundaries are in current `CHECKS.md`; findings/repairs/results in
  `REVIEW-REPAIRS.md`. Parent-owned `REPAIR-SUPERVISOR.md` is preserved, not rewritten by the carrier.
- AC7 actual Play-delivered moving Honda/speakers and AC9 served/installed parity remain UNPROVEN.
  Fresh/revoked no-grant moving NO_SETUP remains BLOCKED. No release/device/service/board/other-repo actions.

## Historical first implementation checkpoints (not current SHA or acceptance)


- Worktree: `.worktrees/holoc-94-driving-paths`; branch `holoc-94-driving-paths`
- Base: `1b40f4a7f6305382f1765a1130cd59af2d00fe37`
- Neighboring level: every existing Auto interaction (native + hosted Agent Pad/Wingman).
- Authority: scoped source candidate + owned-branch checkpoint only. Parent owns independent reviews, landing and deployment. No board mutations, mobile release, installation or shared-rig changes here.
- Live ticket description and both comments read in full from parent-provided receipt. CodeGraph queried first; it uses main's index, so branch files must be verified directly.
- Actual hosted source is `apps/agent-pad`, not `services/agent-pad`.

## Acceptance matrix — initial checkpoint

| AC | Requirement | Status | Evidence / next proof |
|---|---|---|---|
| 1 | Complete native/hosted feature audit with source gate, driving sequence and audible result | UNPROVEN | Build audit from current source |
| 2 | Three surfaces, Wingman identity/project/capture/readback paths and safe transitions | UNPROVEN | Implement strategies + executable tests |
| 3 | Spoken Diagnostics inspect/learn/rebind/reset/settings; safe activity/media inputs | UNPROVEN | Implement + native tests |
| 4 | Mic granted/first use/denied/revoked/retry and NO_SETUP | UNPROVEN | Policy + lifecycle tests; actual platform case remains a separate gate |
| 5 | Cold audio unlock, hidden feedback, call/privacy holds and reply ownership | UNPROVEN | Native/page integration tests; audible host proof separate |
| 6 | Executable native/pad restrictions, limits, transitions and identity regressions | UNPROVEN | Run focused suites, lint and assemble |
| 7 | Actual moving Honda host, Play-trusted build, all audit rows + audible outcomes | UNPROVEN | Parent rig assessor; do not replace with query flags or simulated trust |
| 8 | Driving guidance + conditional policy-compliant distribution, sideload distinction | UNPROVEN | Update affected tracked guidance |
| 9 | Tests, independent reviews, served pad and hub-installed native delivery | UNPROVEN | Candidate checks here; reviews and approved delivery parent-owned |

## Invariants

Preserve NO_TEXT/VIDEO/KEYBOARD/SETUP and maxItems/maxLabel; unknown host is DRIVING. No permission bypass, invented Play trust, recording retargeting, new product, backend routing changes or command producer. Keep selected-agent/reply voice ownership and privacy/call holds. Never use `mise run pad:build` for candidate build (it deploys); use local programmatic Vite build. Heavy jobs use `heavy`; no signing secrets retained in logs.

## Implementation checkpoint (2026-12-07 local)

- Added native spoken action navigation for all surfaces and Diagnostics, permission policy keyed to NO_SETUP,
  activity input independent of the optional MediaSession, and shared-arbiter spoken capture/readback.
- Added hosted ActionNavigator strategy, restricted Wingman editor/project/mutation counterparts, Pad action
  menu/held-note controls, cancellation of arming capture, conservative native host fallback and strict NO_VIDEO.
- Cold real-browser playback regression exposed an unlock-ended/queued-reply race; fixed by isolating unlock
  media events and draining the clip before pumping replies. Native playback remains on its existing owner.
- Candidate checks so far: 149 Pad tests, focused native JVM + lint + debug assembly, both workspace typechecks,
  built driving/focus/Wingman/tile/activity browser suites and cold real-browser/native-fixture playback pass.
- Final exact-source verification and full audit table follow. AC7 and served/installed AC9 remain UNPROVEN.
- No board/release/service/device/adb/install/commit/stage/merge activity performed by this carrier.

## Historical first carrier handoff — superseded by current status above

The complete feature audit is `AUDIT.md`; exact commands/results/build/source hashes and remaining acceptance
are in `CHECKS.md`. Parent-owned `SUPERVISOR-CHECKS.md` remains untouched. The first carrier left its work unstaged; the supervisor subsequently committed/pushed 8ddc454. The current repair status above supersedes that historical base-only handoff.

| AC | Candidate result | Acceptance still outstanding |
|---|---|---|
| 1 | COMPLETE candidate native/Pad/Wingman inventory with source gates, input sequence, audible outcome and executable reference | Every real moving-host/audible row remains UNPROVEN; no source search masquerades as acceptance |
| 2 | Native all-surface spoken menu and hosted Wingman edit/project/readback/mutation/capture strategies; JVM + browser checks PASS | Actual Honda input/routes/ASR UNPROVEN |
| 3 | Diagnostics spoken menu, inspect/learn/rebind/remove/reset/settings, activity route independent of optional media session; native JVM policy/menu PASS | Android framework effects and actual two-route inputs/persistence UNPROVEN |
| 4 | Consent/NO_SETUP policy and stale grant/capture lifecycle implemented; granted/denied/revoked/retry policy checks PASS | Fresh/revoked no-grant moving NO_SETUP case BLOCKED; real earlier acquisition → moving recording UNPROVEN |
| 5 | Cold real-browser autoplay + native-bridge fixture PASS; no premature success for held/failed capture; existing call/claim/arbiter suites retained | Actual native speaker, permission readiness and HAL timing UNPROVEN |
| 6 | 247 native JVM tests; lint/debug assembly; 149 Pad tests; six built browser suites; Pad/API/web typechecks PASS | No instrumented Android or Honda fixture claimed |
| 7 | UNPROVEN — no shared rig, adb, physical phone or simulated trust used | Parent genuine Play-delivered moving-host acceptance for every audit row |
| 8 | Auto DEV driving/distribution guidance reconciled; two stale public privacy parked-only phrases corrected | No wider Play eligibility/approval claimed or release authorized |
| 9 | Candidate checks PASS; source/evidence ready for independent review | Parent spec/quality reviews, reviewed landing, served Pad and hub-installed native parity UNPROVEN |

No other repository source, service, board, release/version/tag, device, live dist or external recipient was
changed. One read-only dependency symlink remains under ignored apps/agent-pad/node_modules; root workspace
node_modules was installed by the supervisor and preserved. The duplicate nested dependency symlink created
by the carrier was removed; no shared dependency installation was modified.

## Historical six-item follow-up repair checkpoint — 2026-12-07 local

- Final required rerun: 252 native JVM tests / 30 XML suites, 0 failures/errors/skips; lintDebug and
  assembleDebug PASS. Compiled native probes exercise actual NativeRecorder/host auto-stop, legacy/v2
  entrypoints, permission-result identity, guarded Activity settings and public/private TTS cutoff.
- Pad: 152 tests, TypeScript, fresh isolated Vite build and all seven browser suites PASS; adversarial suite
  includes three explicit unsupported native variants and bounded native completion as well as prior races/privacy.
- API/web typechecks PASS. Full final scoped source fingerprints (including unchanged scoped sources and
  initial candidate files) are in `SOURCE-SHA256.txt`; build identities and exact boundaries in `CHECKS.md`.
- Nothing staged or committed by this carrier. HEAD is still rejected 8ddc454; repaired SHA pending supervisor.
  AC7 and AC9 remain UNPROVEN, and moving NO_SETUP without an earlier grant remains BLOCKED.

## Current parent-Honda repair checkpoint — supersedes the prior follow-up counts

- S4–S7 source repaired; the full parent report was read in main without edits. That report is rejected
  pre-review debug 8ddc454, simulated installer attribution and local Vite, not genuine Play/served evidence.
- Final native gate: **256 JVM tests / 30 XML suites**, zero failures/errors/skips; lintDebug/assembleDebug PASS.
  **Eleven actual-bytecode receipts** include Activity deny → three resumes with zero repeat requests,
  cross-surface outstanding-dialog ownership, public menu cue start, concise diagnostics, single blocked
  cue and native sound-status admission/mic-safe deferral. Prior cancellation/privacy/TTS checks retained.
- Pad **152 tests**, TypeScript, fresh isolated Vite; all seven browser suites PASS. Cold-audio now includes
  four explicit outcome groups in addition to two inherited cold paths; review-repairs has fourteen groups.
- API/web typechecks PASS; all source fingerprints refreshed. Source version/code remains 0.2.15 / 17.
- Carrier left this work unstaged; supervisor then independently reran every final gate and made the
  scoped checkpoint containing this document. All 159 source fingerprints verify, and the fresh supervisor
  Vite asset matches CHECKS. Second independent exact-SHA review precedes parent-owned landing/delivery.
- Parent-owned supervisor files were updated only by the supervisor. No device/adb/install/installer/deploy/
  service/board/release/main or other-repo edits. AC7/AC9 remain UNPROVEN; moving NO_SETUP without earlier grant remains BLOCKED.
