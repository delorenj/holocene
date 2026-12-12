# HOLOC-108 implementation and evidence

## R2-F1 speech-reset repair candidate

The appended independent re-review blocks `7783aba9e9b948ba6a386a815484fcb7b38bc3b9`; its verdict remains unchanged. `MainActivity` now uses `EnrollmentWheelCoordinator.completeAfterRefresh`, which performs any visible Wingman refresh before completion guidance or the success readback. Thus the synchronous teardown/reset caused by refresh precedes, rather than destroys, the newly offered cue. The existing menu ownership and heard-callback admission checks remain in place.

`EnrollmentWheelCoordinatorTest.activityCompletionRefreshPrecedesResultSpeechAcrossOutcomesAndDelayedReadiness` exercises the Activity-wired operation method and real `SpeechArbiter`, simulating the reset in a refresh and delayed TTS heard callback for pending, retry, denied, reset-to-idle and available outcomes. It asserts refresh occurs first, the result utterance is not reset, and the enrollment menu appears only after the callback; success stays closed. It is not an Android Activity/TTS or device test.

Fresh sanitized offline native gate with `--rerun-tasks`: exit 0, 51 tasks executed, 35 suites / 312 tests / 0 failures, errors or skips. API and web typechecks exit 0; npm emits the existing unset `${NPM_TOKEN?}` warning. No live enrollment, device, release, push, merge or deploy. Independent re-review and Play-trusted driving/audio proof remain required.

## Independent-review repair candidate

The independent review in `HOLOC-108-independent-review.md` blocks `daf71250798c7a8300ab0f21c1927477846d825e`; its verdict is preserved unchanged. This containing commit adds repairs for re-review, not an independent acceptance verdict.

- F1: the Activity worker completion calls the production `EnrollmentWheelCoordinator.complete`, which closes only the enrollment-owned menu on credential availability. A local signed protocol fixture issues a credential and joins the same coordinator with wheel controls to check the next confirm goes to page input. A separately replaced user menu is preserved.
- F2: async Pad digest guidance is notice-only and never installs a wheel menu. Explicit Wingman guidance uses SpeechHost's completed-heard callback before admission; wheel input, lifecycle/surface changes, stale state and a newer open menu prevent late admission. Tests join the production coordinator with `SpeechArbiter` and simulated output; neither a simulated completion nor these JVM tests prove Android audio was heard.
- F3: Activity resume and host mode callbacks re-offer current driving Wingman guidance; pause and mode changes invalidate old admission and close only an owned menu. `EnrollmentWheelCoordinatorTest` exercises the Activity-used coordinator's resume/pause semantics; the Android Activity itself was not instantiated.
- F4: retry guidance reports a failed status check and retry alongside the retained code; denied and expired outcomes precede reset guidance. A real loopback controller/coordinator fixture exercises HTTP 429, 503, disconnect, timeout, denied and expired and checks production spoken text. These tests do not claim live service or rendered-Activity proof.
- Full invalidated native gate: sanitized `heavy ... ./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug --offline --no-daemon --max-workers=4 --console=plain --rerun-tasks`: exit 0, 51 tasks executed, 35 suites / 311 tests / 0 failures, errors or skips. Deprecated Activity override warning remains. API and web typechecks exit 0, npm warns `${NPM_TOKEN?}` unset. `git diff --check` exit 0.
- No live enrollment, device, release, credentials, production config, board, push, merge or deploy changes. Independent re-review and Play-trusted candidate driving/audio proof remain outstanding.

- Base `0d180659e088e537bca53355bfab79b99eba232e`; branch `holoc-108-enrollment-needed`; worktree `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-108-enrollment-needed`. The containing commit identifies the final source candidate; earlier local checkpoint `3405f28d97715fc1679ded501dfc4dd5e2029d6d` is incomplete and superseded.
- Scope: every Auto installation with no native credentials, through the existing controller/resolver and native private consumers. No enrollment protocol, registry, credential store, approval UI or production configuration changes. No board writes, push, merge, deploy, live enrollment, manual install, version bump or release.

## Acceptance mapping and proof limits

1. Missing credentials produce the native message `This install is not enrolled yet`, not the Wingman reconnect view. A null digest with unavailable native access invokes the same native guidance; ordinary digest failures with a usable identity do not. `EnrollmentPresentationTest` and `AutoEnrollmentTest.presentationCoordinatorAndRealClientsFollowEnrollmentAndServiceFailures` cover source behavior.
2. The parked Wingman native action starts/checks enrollment; short code is read digit by digit with phone approval direction. The coordinator maps custody to check, guarded reset, or operator help, and refuses stale actions. The composed controller fixture tests start, pending, failed status, approval and recovery, using a local fake protocol and real clients/store logic.
3. Driving Wingman selection, current-page action and retry paths expose spoken guidance and wheel menu start/check/reset/help; enrollment work runs off the UI thread. The composed JVM test exercises `DriveControls`, `SpokenActions`, routing, controller and private clients; `Holoc95NativeTest` checks route completeness. **It does not instantiate MainActivity, exercise Android speech delivery or prove a real driving session.**
4. With a usable credential, the controller snapshot remains AVAILABLE even when private-service requests fail; a fixture shuts down the local service and confirms both clients return unavailable without changing identity classification. This is not proof of every possible Android/WebView failure or race.
5. A local protocol fixture signs and approves a request, then the coordinator reports AVAILABLE and both real clients resume authenticated requests. Activity refresh wiring is source-inspected but not runtime-tested on Android.
6. Real digest and session-focus client fixtures make zero requests with absent credentials. Uncertain issuance remains CHECK, not reset, and a stale action is refused. Existing bridge trusted-selection checks remain in place. Device Keystore, Activity lifecycle/races and actual private digest display have not been independently exercised for this candidate.

## Checks on final source tree

- `heavy` with device credentials and release-signing variables unset, `ANDROID_HOME=/home/delorenj/Android/Sdk ./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug --offline --no-daemon --max-workers=4 --console=plain`: exit 0; XML 34 suites, 304 tests, 0 failures, 0 errors, 0 skips. Debug artifact only; not installed.
- `heavy pnpm --filter @holocene/api typecheck` and `heavy pnpm --filter @holocene/web typecheck`: exit 0; npm warned that `${NPM_TOKEN?}` was unset. Earlier offline install and workspace package builds succeeded.
- `git diff --check`: exit 0. Build and dependency outputs remain ignored in the worktree.
- `open-capture assess-pr` classified the change visual; screenshot unavailable for this candidate without an installed candidate app on the shared simulator. No live browser or misleading screenshot used.

## Simulator readiness and remaining gate

`hub-device status --json` reported the Honda resource reachable, unleased and emulator `HOLOC_9_Honda_API33` on `emulator-5554`; its process was launched from the separate HOLOC-110 worktree, so do not disturb it. Read-only `adb` confirmed Android automotive feature. The installed `io.automaticai.holocene` reports version 0.2.17/code 19 and installer `com.android.vending`; this branch builds 0.2.18/code 20, so the installed app cannot prove this candidate. A separate `.qa110` package also exists. Installer attribution alone does not prove candidate bytes or a current driving session.

After independent review and parent-directed appropriate hub delivery, obtain a leased/isolated Honda target and verify actual installed candidate identity/bytes, installer, user and `PadMode.DRIVING`; exercise wheel selection, audible short-code and phone approval/check, success and no-credential privacy with safe test credentials, preserving the owner-held HOLOC-106 production activation boundary. Hub dry/real deployment may be considered by the parent after review; none was run here. Enrollment approval and live activation remain owner-held. Independent review must examine Activity lifecycle, speech arbitration and failure races: neither JVM tests nor this note constitute that proof.
