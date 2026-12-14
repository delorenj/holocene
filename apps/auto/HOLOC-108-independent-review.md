# HOLOC-108 independent adversarial source review

- **Reviewed:** `daf71250798c7a8300ab0f21c1927477846d825e` against `0d180659e088e537bca53355bfab79b99eba232e`, branch `holoc-108-enrollment-needed`, clean tracked checkout at start. This review is independent of the implementer.
- **Acceptance/spec: BLOCK.** The driving modality and post-issuance interaction paths have concrete source-level failures below; no Activity/speech or Play-trusted simulator acceptance has been established.
- **Quality/correctness: BLOCK.** Findings below are production-entrypoint traces from actual candidate code, not Android runtime reproductions. The existing JVM integration tests exercise the coordinator, controls and menu as separate calls; they do not instantiate MainActivity or demonstrate these interleavings.

## Findings

### F1 — P1: success leaves enrollment menu consuming Wingman record/confirm

Trigger: while driving with no credential, choose Wingman, start enrollment, approve by phone, and use the wheel to check. `MainActivity.kt:904-907` and `:246-249` open a `spokenActions` enrollment menu. After `CHECK` makes the credential available, `:245-250` refreshes the page and speaks ready but only opens an updated menu for the *unavailable* case; it never closes the old menu. `:782-790` therefore continues consuming the record/confirm wheel action as the stale `enrollment-check`, rather than sending it to the newly loaded Wingman page. `:233-234` merely refreshes and says ready; it still doesn't close the menu. The driver must discover and use Cancel to restore record; otherwise AC5's normal interaction does not resume. Close/recompute the enrollment menu when access becomes available, without disturbing a newer user-owned menu. Test the actual Activity success path and a subsequent record press.

### F2 — P1: asynchronous digest failure hijacks wheel input before its guidance is heard

Trigger: on Agent Pad while driving without credentials, select an agent whose digest request returns null, then use the record/confirm key while the enrollment cue is delayed by an existing reply, audio-focus failure, or TTS startup. `AgentPad.kt:224-227` calls the callback from the asynchronous fetch completion; `MainActivity.kt:126-131,256-257` immediately replaces the current spoken menu with the enrollment action, before verifying the cue was actually heard. The next `TOGGLE_RECORD` is routed by `:782-790` to `runEnrollment` instead of its ordinary page action. Speech is explicitly replaceable and finite-wait (`:826-831`, `SpeechArbiter.kt:222-231,256-260,590-595`); `sayReadback` has no heard callback and cannot establish the user's awareness. This can initiate enrollment from an unrelated wheel press, or consume a desired recording action. Admit a wheel action only after the associated guidance is actually delivered and while its page/selection and input intent remain current; otherwise leave existing controls alone. Regression needs real Activity/arbiter admission with delayed/failed output and an intervening key, not only independent `SpokenActions` calls.

### F3 — P1: driving transition/resume can display an empty screen without enrollment guidance

Trigger: with an unenrolled install, enter Wingman while parked, or have a pending enrollment complete while the Activity is paused; then resume or transition to DRIVING. `MainActivity.kt:216-228` replaces the native enrollment view with `pad.message("", retry = false)` in driving. Host transitions call `applyMode(); refreshPad()` at `:387-391`, and `onResume` calls `refreshPad()` at `:1172-1177`; neither opens/speaks enrollment guidance. The worker callback explicitly suppresses speech when `resumed` is false (`:241-250`). Thus an already-visible Wingman invocation can become a blank page with no cue or selected enrollment action. A knowledgeable driver can re-open the main menu and reselect Wingman, but the transition itself fails the required explicit, actionable driving state. Preserve or re-present the enrollment flow across lifecycle/mode changes with a current, audible, retryable guidance path; exercise parked-to-driving and pause/resume on the actual Activity.

### F4 — P2: failed status check is reported as a normal pending code

Trigger: start enrollment successfully, retain PENDING custody, then have the status service time out or return 429/503. `AutoEnrollment.kt:103-114,131-133` sets `EnrollmentPhase.RETRY` while custody remains PENDING and retains the code. `EnrollmentPresentation.kt:17-19,44-46` continues to select CHECK, but RETRY with a code calls the ordinary `code(...)` string and says nothing failed. The parked screen and driving readback therefore tell the operator to approve/check again without identifying the failed check or explicitly advising a retry; the composed test does simulate `p.failStatus` but asserts only the action (`AutoEnrollmentTest.kt:774-776`). Include a safe service-failure/retry explanation alongside the retained code; test timeout and 429/503 through the coordinator and rendered/spoken production path. Relatedly, an authoritative denied/expired status changes custody to ABANDONED, so the unconditional RESET message at `EnrollmentPresentation.kt:40` masks denial/expiry; preserve the outcome when explaining reset.

## Acceptance mapping and limits

1. **Partial:** Wingman missing identity gets exact required native phrase and action in parked mode. Driving modality/lifecycle gaps F2–F3 prevent acceptance.
2. **Partial:** normal start, phone URL/code, and check are present; F4 masks failure outcomes.
3. **Fail/unproven:** direct wheel selection wires speech and actions, but F2–F3 break relevant timing and lifecycle paths. No real Android speech delivery was exercised.
4. **Source/fixture support, not exhaustive acceptance:** dynamic resolver availability drives classification, not HTTP error alone; credential-present local-service failure test checks available state. Note this is local credential availability, not a server validation of revocation or build fallback. No claim that all failures are correctly distinguished on a real device.
5. **Fail:** local fixture proves dynamic digest/focus clients authenticate after issuance, but F1 blocks normal wheel recording until an undocumented Cancel. No actual UI or device proof.
6. **Partial source/fixture support:** clients admit no requests without credentials, resolver refuses fallback on unusable store, and uncertain issuance is not reset. No private digest/secret exposure found in inspected additions; Android Keystore, all races, and rendered-device privacy not proven. The short approval code is intentionally displayed/spoken; no bearer/proof was found being put in this UI.

## Actual checks and boundaries

- `git diff --check base candidate`: exit 0.
- Offline `:app:testDebugUnitTest :app:lintDebug :app:assembleDebug`, Android SDK `/home/delorenj/Android/Sdk`: exit 0, Gradle reported 1 executed and 50 up-to-date, not a fresh full execution. Before subsequent selective rerun, XML reports contained 34 suites / 304 tests / 0 failures / 0 errors / 0 skipped, consistent with the implementer's report. Ignored build artifacts are not tracked source changes.
- Forced offline rerun with `--rerun-tasks` of `AutoEnrollmentTest`, `EnrollmentPresentationTest`, and `ReviewRepairsTest`: exit 0; 3 suites / 42 tests / 0 failures / 0 errors / 0 skipped. This replaces the full-suite XML reports with the selected subset; the 304 count above describes the reports as inspected before the rerun. A pre-existing deprecated-override compiler warning appeared.
- API and web `pnpm --filter ... typecheck`: both exit 0; npm warned `${NPM_TOKEN?}` unset.
- No simulator, live enrollment, credentials, permissions, live service, board, commit, push, merge, release, or deployment touched. No Activity instrumentation or real Play-trusted Honda/speech proof. The required driving simulator gate remains separate from source acceptance.

---

# Independent re-review of repair candidate `7783aba9e9b948ba6a386a815484fcb7b38bc3b9`

**Source acceptance/spec: BLOCK. Source quality/correctness: BLOCK.** The repairs address the originally identified mechanisms, but a new deterministic Activity/speech ordering defect prevents normal driving enrollment. This is a source/production-wiring conclusion, not Play-trusted Android acceptance. Base remains `0d180659e088e537bca53355bfab79b99eba232e`; repair diff reviewed against `daf71250798c7a8300ab0f21c1927477846d825e`. Checkout was at the exact candidate and clean before this appended review.

## New blocker R2-F1 — P1: worker completion immediately destroys its own driving enrollment guidance

**Trigger:** driving, no credential, choose Wingman through the spoken menu; after its entire instruction is heard select Start enrollment. With a successful local start, controller returns PENDING and a short code. In the Activity's main-thread completion, `MainActivity.kt:247-254` first calls `enrollmentWheel.complete(...)`; because the old enrollment menu is owned, `EnrollmentWheelCoordinator.kt:42-50` closes it and immediately offers fresh pending/code guidance. The very next `refreshPad()` call sees unavailable access (`MainActivity.kt:218-225`), calls `showEnrollment()` (`:228-231`), which invokes `pad.message("", false)`. That unconditionally calls `AgentPadHost.teardown()` (`AgentPad.kt:334-335`), which calls `speech.reset()` (`:371-390`); `SpeechHost.kt:311-314` resets the real arbiter and halts/drops the just-offered readback and its completion callback. Thus the code/check instruction is cut or never spoken, the enrollment menu stays closed (it is installed only after the heard callback), and the display is blank. The same ordering loses retry and denied/expired guidance after CHECK/RESET. The driver can manually navigate back to Wingman to reoffer it, but the normal enrollment flow does not tell them to do so, violating AC2/3. This is independent of device audio speed because main-thread completion issues both calls synchronously before a multi-part TTS utterance can complete.

**Bounded seam repro:** A private scratch Java probe drove the candidate's compiled *real* `EnrollmentWheelCoordinator`, `SpokenActions`, and `SpeechArbiter`, simulating the Activity's explicit completion-then-teardown calls; it returned `events=[start:guidance, start:guidance, halt:guidance:reset] menuOpen=false current=null`. It is not an Android Activity test; the link from `refreshPad` to reset is directly established by the source call chain above. Initial probe execution hit a local JDK 21 `javac` / JDK 17 `java` class-version mismatch; recompiling with `--release 17` produced the reported result. The repair's coordinator test exercises completion without the subsequent Activity refresh and thus cannot catch this ordering. Reorder or make the refresh non-destructive of the newly admitted guidance, retaining generation and ownership checks; regress the real Activity completion path for start, failed check, reset, and successful issuance, including audio callback completion.

## Original findings disposition

- **F1, stale menu on credential success: addressed in source** for the original trigger. `complete(AVAILABLE)` closes only an owned menu before page refresh; a different menu is preserved. Activity/device recording proof remains outstanding. The new R2-F1 prevents the preceding ordinary driving start/check flow from completing without manual recovery.
- **F2, unsolicited digest claims record: addressed for that mechanism.** `notice()` speaks only; it never installs a menu. Explicit guidance is admitted only after `SpeechHost`'s heard callback, with generation, activity, snapshot and recording checks. Tests simulate delayed speech and input; they do not instantiate Activity or actual speech. Note notice uses the shared replaceable navigation cue and may interrupt another navigation readback; no separate device proof is claimed.
- **F3, absent lifecycle/mode reoffer: original omission addressed, end-to-end not accepted.** `onResume` and the host-mode callback call `resumeEnrollmentGuidance`, which reoffers after refresh. Resume/transition tests simulate the coordinator, not Android. Delivery can still be cut by later teardown or lost to speech failure; R2-F1 is a confirmed separate ordering path.
- **F4, masked status failure/denial/expiry: presentation addressed, actual driving delivery blocked by R2-F1.** Real loopback fixture tests 429, 503, disconnect, timeout, denied and expired and asserts the generated text. For PENDING + RETRY text identifies the failed status check and retains code; for ABANDONED denial/expiry it names outcome before reset.

## Verification and limits

- Offline `:app:testDebugUnitTest :app:lintDebug :app:assembleDebug`: exit 0; 51 tasks, 1 executed and 50 up-to-date. Actual report XML: **35 suites, 311 tests, 0 failures, 0 errors, 0 skips**. These counts establish the inspected report contents, not that all were freshly run by this reviewer.
- API and web typechecks both exit 0; npm warned `${NPM_TOKEN?}` unset. `git diff --check` from base to candidate exit 0.
- Candidate's tests are valuable controller/coordinator/arbiter fixtures but do not instantiate `MainActivity`; the new blocker is a production wiring interaction not represented in them. No live enrollment, device/simulator, credentials, permissions, board, commit, push, merge, or deploy was touched. Candidate Play-trusted driving, audible short-code, safe test issuance, and real lifecycle/speech acceptance remain outstanding and must not be inferred from this review.

---

# Final independent source re-review — `688577701c20d655a96a6532360b7b7916d7fc41`

**Source-spec verdict: APPROVE. Source quality/correctness verdict: APPROVE.** No actionable source blocker found in this review. This supersedes the earlier source blocks only for this exact candidate, not their historical records above. It permits the parent to delegate ordinary reviewed-source landing; it does **not** establish mobile runtime, Play-trusted driving, speech, or release acceptance.

## R2-F1 / F5 disposition

Resolved for the reviewed synchronous completion path. `MainActivity.kt:247-253` calls the real `EnrollmentWheelCoordinator.completeAfterRefresh`, passing `refreshPad` as the refresh callback; `EnrollmentWheelCoordinator.kt:42-47` invokes refresh first, then completion/guidance, and finally the success readback. Consequently `AgentPadHost.message -> teardown -> speech.reset` occurs before, not after, the result utterance is offered. Ownership, stale-generation/current-context checks and admission only on the heard callback remain in place. The available result closes only an owned enrollment menu. The production wiring was inspected; this is not an Activity execution claim.

The previous private compiled-code probe was updated to drive the candidate's real `completeAfterRefresh`, `SpokenActions`, and `SpeechArbiter`, with a reset-producing refresh and delayed manually simulated heard callback. It exited 0 with `events=[refresh, start:guidance] menuOpen=true selected=enrollment-check`; there was no `halt:guidance:reset`, and the probe asserted the menu was closed before the callback. The candidate's new JVM test additionally covers pending, retry, denied, reset-to-idle, and available outcomes under simulated refresh/reset and delayed hearing. Neither fixture instantiates Android Activity nor demonstrates actual audible TTS.

Original F1–F4 source dispositions remain as in the preceding re-review; this correction also removes the specific result-speech reset that blocked their practical completion. The source and fixtures cover explicit missing identity, start/check guidance, unrelated service failures with available credentials, dynamic credential resolution, and fail-closed absent credentials; they are not proof of every runtime or device failure.

## Actual verification

- Independently executed offline `:app:testDebugUnitTest :app:lintDebug :app:assembleDebug --rerun-tasks --no-daemon --max-workers=2`: **BUILD SUCCESSFUL, 51/51 tasks executed**. Fresh XML: **35 suites, 312 tests, 0 failures, 0 errors, 0 skipped**. A deprecated Activity override warning remains. Build outputs are ignored artifacts, not tracked source changes.
- API and web typechecks exit 0; npm warns `${NPM_TOKEN?}` unset. `git diff --check` base `0d180659e088e537bca53355bfab79b99eba232e` to candidate exits 0.
- No device/simulator, live enrollment, credentials, permissions, board, source, commit, push, merge, or deployment changed. Actual Play-trusted candidate identity, Honda `PadMode.DRIVING`, wheel input, speech delivery, short-code flow, safe test issuance and lifecycle behavior remain separate outstanding acceptance evidence. This document is the only review artifact changed in the candidate worktree.
