# HOLOC-94 round-two bounded repairs — source-only handoff

## Preserved checkpoints and authority

- Base `1b40f4a7f6305382f1765a1130cd59af2d00fe37`, first rejected candidate
  `8ddc454332f2baf8fb143e23d9ec74b85f2a405b`, and reviewed/rejected repair checkpoint
  **`ec423dff02ddc8e52b899bb45e36013e3b9715cb`** are preserved on `holoc-94-driving-paths`.
- The additive R2 checkpoint is the descendant commit containing this document, not rejected ec423dff.
  Supervisor repeated all gates after the final carrier exit, then owns explicit scoped staging/commit/push.
  Parent must obtain final independent exact-SHA SPEC and QUALITY before landing.
- Neighbouring level: existing menu-operation lifecycle and original consent ownership (`belsky-doctrine`).
  No redesign, new backend contract, credential-in-JS, agent voice assignment or operational delivery.
- `REPAIR-SUPERVISOR.md` was already dirty with concurrent parent-review annotations at entry; authorship
  is now clarified in its delta. It was not edited, staged, reverted or included here. Minor findings in
  those annotations are not claimed fixed. SUPERVISOR-CHECKS remains untouched too.

## Exact independent findings read in full

Profile scratch `holoc94-spec-review-round2.md` and all three probes were read:
`R2SpecConfirmProbe.java`, `R2SpecConsentPauseProbe.java`, `holoc94-spec-r2-cancel-probe.mjs`.

| Finding (faithful summary) | Exact repair | Executable terminal result | Remaining host boundary |
|---|---|---|---|
| R2-S1 HIGH: entry-only safety accepted final Confirm removal and MENU-only settings, stranding nonvisual operations | KeyMapping.operationComplete requires explicit/derived menu entry, mapped selection, TOGGLE_RECORD/Confirm and Cancel on nonreserved keys. Every actual remove/Learn/overwrite/text-save/reset Activity path uses applyMapping; DriveSettings setter/reset also guards persistence. Stored legacy mappings are read without arbitrary rewriting. | PASS actual compiled roundTwoMappings: final Confirm/selection/Cancel removal and overwrites refused before preferences change; MENU-only/incomplete text refused; real window/session-shaped controls still enter/select/confirm/cancel; protected/unmapped PASS; default reset persists through same gate. Pure mapping regression retains long-binding semantics. | Physical routes/persistence UNPROVEN. Previously stored already-incomplete maps are not silently remapped; full valid text/reset can restore them where accessible. |
| R2-S2 HIGH: close kept id and apply ignored open; select Save → Cancel → Record/Confirm POSTed stale Save | ActionNavigator.close clears id; apply requires open. Wingman closes navigator even on capture Cancel. A first Confirm while closed only reopens/announces the initial action; it executes nothing. A subsequent deliberate selection/confirmation is required. | PASS shared navigator unit for save/amend/replace/end/ordinary/record; intercepted exact built Save reproduction sends zero POST after Cancel→Confirm, then explicit reselection saves. Canceled editor-open and Confirm amend/replace/end perform no mutation; ordinary canceled refresh does not run. Existing recording/target regressions retained. | Native effects/network in browser are fixtures; moving host/audio UNPROVEN. |
| R2-S3 HIGH: Activity.onPause called interruptStart on pending consent, discarding grant/deny feedback for original page | MainActivity delegates pause handling to Pad and forwards onStop. ConsentPage binds exact dispatched MicrophoneConsent.Request object, attempt, WebView and page generation. Only that owner can survive temporary pause; finishing/configuration departure is excluded. Result waits for that original page's resume and returns grant/deny+explicit retry, never recording. Cancel, page replacement and true background/onStop invalidate it. Pending/arming departure discards; established live native/page notes preserve Stop & Send handoff, with safe mic closure and no automatic resume/redelivery. | PASS actual FULL Activity onPause → actual permission callback → onResume matrix (grant/deny), not isolated interruptStart/policy. Explicit cancel, replacement, stop, finishing, result-before-stop invalidate outcomes; arming/unowned-nativePending discard without Send; live native result carries matching bytes/summary once and releases resources; page Stop is retained, with no restart/redelivery/re-prompt. Renderer grant/deny receipts release page only for explicit retry; stale result cannot alter newer capture; zero cancelled uploads. | Actual Android permission overlays/order/audio UNPROVEN. Fresh/revoked moving no-grant NO_SETUP BLOCKED; genuine earlier acquisition → moving recording UNPROVEN. |

## Actual final checks (2026-12-07 local)

| Gate | Terminal result |
|---|---|
| Native testDebugUnitTest + lintDebug + assembleDebug, heavy, one worker | **257 tests / 30 XML suites**, 0 failures, 0 errors, 0 skipped; PASS |
| check_review_boundaries.py, actual compiled candidate with narrow framework effects | **13 PASS receipts**, prior eleven retained plus R2 mapping and full Activity consent lifecycle matrices |
| Pad Node tests (`--experimental-strip-types --test-isolation=none`) | **153 PASS**, no failures/skips |
| Pad TypeScript | PASS |
| Required API/web typechecks | PASS |
| Fresh isolated programmatic Vite 8.4.1 (`configLoader: runner`) | PASS; scratch `pad-dist-round2`, never pad:build |
| All seven browser suites | PASS: driving, cold-audio, focus, Wingman, tile-stability, activity, review-repairs |
| Expanded review-repairs suite | **17 PASS groups**, including exact R2 Cancel and renderer consent regressions |
| Diff and final source fingerprints | git diff --check PASS; 159-file manifest verification PASS |

Final native rerun and browser launch use an `env -i` allowlist (PATH/HOME/USER/LANG, scratch TMPDIR,
ANDROID_HOME for native; PAD_TEST_DIST/PLAYWRIGHT_MODULE/CHROMIUM_PATH for browser). Native javac/java
also allowlist their child environment. All outputs and profiles are under the active profile's scratch,
never /tmp. Heavy used its existing nice/ionice fallback; no service/cgroup changes. No secret/env dump.
Raw final logs: `cache/scratch/holoc94-repairs/round2-*.log`; commands/SDK/JVM settings in CHECKS.

A prior probe fixture lacked Cancel; it was corrected to a valid operation-complete map while retaining
all original assertions. A new final-Confirm unit case initially left a long Confirm binding in place;
the fixture now removes both so the same strict assertion truly targets the final Confirm. A full pause
adversary exposed retained pending state on a replaced page; production now cancels only the matching
old owner before dropping that result. All invalidated final gates were rerun, not weakened to green.

## Exact source/build identity, not delivery

- Native source version/code unchanged **0.2.15 / 17**; plain debug assembly candidate only, never installed.
- Debug APK SHA-256: `ce2152cff901e259206db76cf51d5955718f5d88636f19b6d1f63c947afcebbd`.
- Fresh active Pad asset: `./assets/index-BHoGtzny.js`; SHA-256 `084bc46fce0ef441f7c2d53594b74418cff3f6f77feca073e62ec4f5f021e1d6`.
- SOURCE-SHA256.txt includes all 159 final scoped source/test/tool/resource/build-input files,
  including committed candidate files and this additive delta. Manifest SHA-256 `71d4854c54f7bd06cfc5df1860c059c7aab997b08035207ef4079ca3e201ddae`.
- From this worktree: `sha256sum -c evidence/holoc-94/SOURCE-SHA256.txt` verifies the full scope.

## Remaining acceptance / exact next owner step

No known R2-S1/S2/S3 source blocker remains in exercised paths. Supervisor independently reran every final
gate after the scope correction and owns the explicit-path branch checkpoint; parent obtains final
independent SPEC + QUALITY of that exact descendant SHA before landing.
No claim of all-nine AC closure. AC7 genuine Play-delivered moving-Honda wheel/permission/ASR/speaker
matrix and AC9 served Pad/hub-installed matching native remain **UNPROVEN**. Simulated installer
attribution, narrow JVM framework stubs and browser media receipts are not substitutes. Fresh/revoked
no-grant moving NO_SETUP remains **BLOCKED**. No stage/commit/push/reset/rebase/switch/stash/main/board/
device/adb/install/installer/service/deploy/release/version/tag or other-repository edits by this carrier.

## Supervisor scope correction — live-note pause preservation

The first R2 pass over-broadened pending-start cancellation into live-note discard. That unrelated
behavior was removed. `onPause` now cancels only unowned pending/announcing starts, preserves the exact
consent overlay guard, then uses existing PadState.pauseAction: native live → finishNative (matching v2
bytes/summary once), page live → host stop control, otherwise WebView pause. onStop invalidates pending
consent/deferred ownership, not a completed note. No microphone restarts after pause/resume.

The actual full Activity regression now distinguishes all three cases: arming/unowned pending has no
send and late go cannot reopen; live native delivers exactly one matching result, releases recorder and
focus, and duplicate pause/onStop/resume cannot redeliver; page note receives Stop rather than Cancel.
All prior grant/deny/cancel/replacement/background consent cases remain. After carrier exit the supervisor
also reran the entire final set: 257 native tests/30 suites, lint/assembly, thirteen compiled receipts,
153 Pad tests, Pad/API/web typechecks, fresh isolated Vite, all seven browser suites (seventeen adversarial
groups), 159 source fingerprints and diff check, every command exit 0. Logs are profile scratch
`holoc94-r2-supervisor/*.log`; fresh build is `holoc94-r2-supervisor/pad-dist`. The active asset hash matches
above. The concurrent REPAIR-SUPERVISOR.md delta is preserved and excluded from the explicit R2 commit.
