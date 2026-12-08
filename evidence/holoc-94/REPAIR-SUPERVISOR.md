# HOLOC-94 review-repair supervisor checkpoint

## History and scope

- Base: `1b40f4a7f6305382f1765a1130cd59af2d00fe37`.
- Rejected first candidate: `8ddc454332f2baf8fb143e23d9ec74b85f2a405b`, committed/pushed on `holoc-94-driving-paths`.
- The additive repair checkpoint is the descendant commit containing this file. Resolve its exact SHA with `git rev-parse HEAD` in `.worktrees/holoc-94-driving-paths`; no reset/rebase/history rewrite occurred.
- Same isolated worktree and same resumable carrier session `01a252f9-0e8f-7c81-a31f-1c659c2e4a29`. The supervisor inspected actual boundaries, explicitly resumed omitted follow-ups, repeated final gates, and owns scoped branch staging/commit/push.
- Neighboring level: existing cross-surface input, capture and private-readback lifecycle. No product redesign, backend routing contract, command producer, reply-voice reassignment or credential-in-JavaScript change.

## Findings, repairs and final executable evidence

All rows below are **local source/probe passes**, not independent acceptance or real Android/Honda/speaker proof.

| Finding | Repair | Final executable evidence |
|---|---|---|
| S1: saved custom map has no MENU | Preserve serialization; derive escape only from an already mapped selection key (Previous preferred, Next fallback), preserve explicit shorter holds, refuse destructive settings updates that remove the final reachable route. Fully unmapped/reserved keys stay PASS | `ReviewRepairsTest` restores exact old map; actual controls key/repeat/release/session-shaped commands; compiled Activity last-MENU removal/Learn/text-save gate; default wheel-first guidance |
| S2/Q3: native Cancel/page handoff loses Wingman navigation and falsely arms five-second recording lock | Central `recomputeNavigation` after all native/action/page/Learn transitions; Wingman action mode and pre-ack Pad page menu remain navigating; actual capture locks retained | Compiled actual `MainActivity.perform/executeAction` then real controls on window/session-shaped routes; following non-record confirm/selection/menu remains available |
| S3: dictated mention leaks through restricted action label | Generic bounded visual cue; full private label only through gated speech | Built Chromium dictates secret mention and traverses actions with NO_TEXT/maxLabel=0; no secret in visible text/title/aria; parked editor and audible counterpart retained |
| Q1 P1: live-before-JS-ack mic survives page Cancel | Capture v2 attempt identity for begin/start/cancel/stop/result; matching atomic native discard/resource release before ack; page lock retained until discard ack; legacy calls cannot alter v2; original permission owner and duration listener preserved | Actual compiled bridge/NativeRecorder discard and duration callbacks, stale A vs B and legacy/v2 seams; built-browser permission/arming/live-before-ack late-success adversaries; mic closed, cancelled uploads zero |
| Q2 P1: Wingman private speech bypasses call hold | One existing proxy GET/SSE/recheck owner using unchanged callhold policy; private speech waits for boot read, actual native/browser playback and every part recheck deadlines; new holds cut/retain, established release resumes; unsupported hosts do not get unsafe fallback | Shared observer unit tests; built active-call boot, Pad→Wingman, mid-read, exemption expiry, hangup/resume; actual native queue/part admission and exact-text continuation |
| Conditional 1200-char/10-second TTS risk | Bounded exact-text parts; all non-ARMING readbacks require confirmed Done, hard cut/error stops at unconfirmed suffix and reports incomplete/retry; ARMING readiness fallback separately preserved | Actual public/private SpeechHost→DriveFeedback stuck-TTS watchdog probes, no false ended/no suffix skip; actual arming cut→tail→ready retained |
| S4 parent Honda: explicit permission denial re-prompts 22 ms later on resume | Remove automatic resume prompting; one explicit-only MicrophoneConsent owner shared by Activity/native/focus/WebView, including pending original owner and denied state; grant never Record | Actual compiled Activity request→denial→three onResume calls gives no new request; explicit permitted retry works; all surfaces exclude overlapping dialogs/stale successor grant; NO_SETUP still blocks no-grant request |
| S5 parent Honda: F2 consumed by VehicleInputService | Default recovery cue and audit route N prioritize usable mapped MEDIA_PREVIOUS; conditional F2 only when delivered, never a Honda promise | Wheel-first guidance JVM test plus restored mapping/update/pass-through regressions; actual repaired Honda delivery still unperformed |
| S6 parent Honda: Enable reply sound silent | One explicit truthful native-ready/unlocked/already-ready/locked/held/busy outcome; silent automatic attempts; browser success only after awaited real play; same native arbiter, mic-safe deferral | Real Chromium playback receipt before success plus failure/held/busy/already-ready; built native-ready/held/mount-silence fixtures; actual Activity sound event enters native arbiter |
| S7 parent Honda: raw logs/status speech, lost menu cue, duplicate blocked cue | Bounded driver key/host projections retain exact logs; deliberate menu replaces only same-group public UI and respects drain; already-announced blocked failure suppresses only second cue and clears state | Pure helper/arbiter checks; actual executeAction/reportHostStatus/menu start after drain; compiled native+page failed event gives one blocked cue and clears lock, other denial still speaks; built no-capture/upload check |

Parent source report read in full, read-only: main `evidence/holoc-94/honda-driving-check-candidate-8ddc454.md` (parent commit `a1177ec`). Keep its labels: **rejected pre-review debug candidate, simulated installer attribution, local Vite**. Its input/audio observations are not genuine Play or served acceptance of this repaired candidate. No device, installer or rig activity was performed by this worker.

## Supervisor final-tree execution receipts

Every required gate was repeated after the final carrier exit, with `env -i` allowlists and `heavy` (nice/ionice fallback; no systemd/service changes). Logs are profile scratch `holoc94-repairs/final-supervisor-*.log`, never staged.

- Native `testDebugUnitTest lintDebug assembleDebug --max-workers=1`: exit 0; **256 tests / 30 XML suites**, zero failures/errors/skips. `BUILD SUCCESSFUL in 19s`; 51 actionable tasks (9 executed, 42 up-to-date).
- `python3 apps/auto/tools/check_review_boundaries.py`: exit 0, **eleven actual-bytecode PASS receipts**. Narrow clock/framework/effect stubs plus reflection/Unsafe; real compiled product methods, not Android instrumentation.
- Pad Node tests: **152/152**, no failures/cancellations/skips; Pad/API/web typechecks exit 0.
- Fresh isolated programmatic Vite build at `pad-dist-supervisor-final`: exit 0. Active asset `index-DAZTfT0Q.js`, SHA-256 `7673d6408737681d4fd6639653ca65d4da839f7424fa3528acb3a242e9334c7d`.
- All seven built-browser suites exit 0 against that fresh bundle: driving, cold-audio, focus, Wingman, tile stability, activity, review repairs. Cold-audio has two inherited plus four explicit-outcome groups; review-repairs has fourteen adversarial groups.
- `SOURCE-SHA256.txt`: **159** scoped source/test/tool/resource files verify, manifest SHA-256 `3332591f8abf3c95a943e4cb9d2fd9e56aa497c7e4ac7ff3ac75742ae0dc4c54`. `git diff --check` exit 0.
- Native version/code unchanged **0.2.15 / 17**. Debug APK SHA-256 `ce440c9f4828ad8c6af111d560291de8b8d513101fee8bdf93958e51fa00cd8c`, local only, never installed.

Earlier 250/252-test and first-candidate green receipts are historical, superseded by this final-tree check. Tests initially missed confirmed review defects; green alone is not acceptance. Provider refresh warnings, unset npm-token interpolation, Vite config-loader deprecation, and Unsafe/deprecated Android warnings did not block final exit-0 gates. No signing credentials or full environment dump is retained in evidence.

## Exact review handoff and remaining gates

- Scope is source/evidence on **owned branch only**, committed with explicit path lists and pushed without force. No main merge/deploy, release/tag/version bump, service restart, board mutation, device/adb/install/installer change or other-repository edit.
- Parent must obtain **second independent SPEC and QUALITY review of the exact repaired SHA** before landing. Review full diff from base and additive repair diff from rejected candidate; original reports/probes are faithfully retained in `REVIEW-REPAIRS.md`.
- **AC7 genuine Play-delivered moving Honda/input/ASR/physical-speaker outcomes remain UNPROVEN.** Actual repaired Android consent behavior is not established by the bytecode harness.
- **AC9 reviewed landing, served Pad, hub-installed matching native and end-to-end parity remain UNPROVEN.** Coordinated v2 web/native delivery is required; older native hosts are explicitly refused safely. Use parent-approved existing Pad deployment and mobile-deploy-hub only.
- Fresh/revoked no-grant microphone under moving **NO_SETUP remains platform-BLOCKED**; no consent bypass or simulated trust can pass it. Parent owns genuine earlier-permission acquisition→moving recording proof.
- A pre-existing mapping with neither MENU nor any mapped selection key has no fabricated escape: restore defaults through Diagnostics when reachable under the permitted modality. Source refuses new destructive edits; it does not claim arbitrary Honda-delivered keys for an already unusable map.
- No claim that all nine ACs or the ticket are complete. `AUDIT.md`, `CHECKS.md`, `PROGRESS.md`, `REVIEW-REPAIRS.md`, and the source manifest form the durable review package.
