# HOLOC-110 implementation handoff — candidate, not acceptance

Base `0d180659e088e537bca53355bfab79b99eba232e`; branch `holoc-110-microphone-readiness`. No push, merge, release, or board mutation. This is an incomplete candidate for independent review; the simulator acceptance sequence has NOT passed.

## Changes

Shared readiness observes the current OS grant on resume and restriction changes; a parked missing grant offers Confirm/Cancel, while moving capture refusal is announced. Confirm rechecks grant and NO_SETUP. Native, WebView, Wingman focus, and delayed diagnostics recheck permission at their boundaries. A waiting WebView request is denied after grant and needs explicit retry. Updated DEV and audit, readiness tests, and the Unsafe-based compiled-probe fixture.

## Executed checks

- `heavy ./gradlew :app:assembleDebug :app:testDebugUnitTest --tests sh.delo.holocene.auto.ReviewRepairsTest --tests sh.delo.holocene.auto.AgentPadPolicyTest --tests sh.delo.holocene.auto.MicrophoneReadinessTest`: BUILD SUCCESSFUL, 41 tasks (16 executed, 25 up-to-date), after last source edit. Deprecated override warning in MainActivity.
- `heavy env TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch python3 tools/check_review_boundaries.py`: exit 0, compiled boundary probes passed after last source edit. The immediately preceding invocation without explicit TMPDIR failed safely, then this one passed.
- `heavy pnpm --filter @holocene/api typecheck && heavy pnpm --filter @holocene/web typecheck`: exit 0. Earlier missing workspace declarations resolved after offline install and workspace dependency builds. NPM_TOKEN config warning; no token value reported.
- `git diff --check`: passed before final one-line navigation cleanup; rerun before landing.

## Honda partial evidence — not acceptance

Lease `l-90682fa8c927` for `res-holocene-auto`, holder `holoc-110`, obtained before simulator mutation; released successfully. Headless Honda `HOLOC_9_Honda_API33`, emulator-5554, host microphone passthrough off; synthetic localhost fixture only, no live sends. To preserve an existing differently signed app, installed a separate debug package `io.automaticai.holocene.qa110` with simulated `com.android.vending` installer metadata. This is NOT Play trust. The separate package is left installed; no existing app/data was removed.

Actual Honda HAL driving state reported `UxR: 511`, and page state had `driving:true,noSetup:true`. CarInputService play/pause invoked the fixture's native capture; it returned `permission_needed_announced` and no recording started. HAL park returned `UxR: 0`; subsequent wheel play/pause opened Android's actual permission controller dialog, verified via UI hierarchy. A touch selected While using the app (not proof of an all-wheel system-dialog completion). A later explicit drive/playpause acquired `RecordingFocus`, and dumpsys subsequently showed a QA package MIC session (`session:617`), but no definitive correlated `rec start` receipt was captured and the debug connection disappeared during the run. Therefore actual explicit Record audio, spoken offer audibility, Cancel/no-dialog, no-auto-record after grant, and complete driving-to-parked handoff remain unproven. Device was force-stopped and parked, lease released; reverse/forward removal returned listener-not-found. Headless mode cannot prove audible feedback or sample quality. No screenshot/video was captured or published; `open-capture assess-pr` returned visual but its capture is web-only.

## Acceptance gaps and next actions

1. Parent must independently review source and coverage, especially callback ownership and all consumers. Unit state-machine tests alone do not establish lifecycle, stale callback and every consumer's Android boundary behavior.
2. Reacquire `res-holocene-auto` without seizing an owner, coordinate HOLOC-108, and repeat with isolated synthetic fixture and an instrumented, correlated recording receipt; capture wheel-only Cancel and real OS consent, no auto-start after grant, explicit retry with `rec start/stop` and per-step permission/UI evidence. Separate simulated installer from actual Play trust. Rebuild/reinstall QA variant for final candidate changes: the partial run predates the final navigation cleanup.
3. Verify announcements with a synthetic audio tap, not ambient mic, and capture/publicly publish only nonprivate native evidence if appropriate. Then parent supplies independent reviewers and controls landing.
