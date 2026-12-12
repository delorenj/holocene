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
