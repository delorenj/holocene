> **Round-two supersession:** supervisor checkpoint `ec423dff02ddc8e52b899bb45e36013e3b9715cb` was rejected
> for R2-S1/S2/S3. Current additive repairs, scoped branch checkpoint and final checks are in
> `ROUND2-REPAIRS.md` and CHECKS.
> Earlier counts/checkpoints below are historical, not acceptance or the current repair SHA.

# HOLOC-94 independent-review repairs — source candidate

Rejected source checkpoint: `8ddc454332f2baf8fb143e23d9ec74b85f2a405b` (committed and pushed by the supervisor),
on base `1b40f4a7f6305382f1765a1130cd59af2d00fe37`. Both commits are preserved. The repaired checkpoint
is the descendant commit containing this document. Supervisor reruns and the scoped checkpoint supersede
historical carrier unstaged-status statements below. Second independent exact-SHA review is still required;
no landing/deployment/device acceptance is claimed.

Neighbouring level: safe cross-surface input, capture and private-readback lifecycle (`belsky-doctrine`).

## Independent findings retained with the candidate

- **S1 HIGH:** real pre-MENU serialized custom mappings restore without a navigation entry. Default-only additions
  do not migrate an existing installation; F2 remains unmapped and previous hold does not open navigation.
- **S2 / Q3 HIGH:** native Cancel/page handoff/bind/unbind transitions assign `controls.navigating=false`, losing
  Wingman's permanent action mode. A non-record confirmation invents a five-second mic-arming lock.
- **S3 HIGH:** a dictated unresolved project mention becomes `Remove priority N: <private text>` in the visible
  restricted-view button, including NO_TEXT with maxLabel=0. Hiding the textarea did not protect this action label.
- **Q1 P1:** native mic starts before asynchronous JS success arrives; arming Cancel advances the page epoch while
  native `interruptStart` sees announcing=false and leaves the mic recording. Page cancellation was not native discard.
- **Q2 P1:** Wingman has no operator-call observer, and its new focus/original/mention/monitoring/label readbacks
  submit private text directly to native `speakUi` or browser speechSynthesis during a proxy-owned call hold.
  Audio focus is not a substitute for this privacy rule.
- **Conditional tail risk:** readback uses 1200-character TTS parts; the ten-second hard guard stops a still-speaking
  part and reports success, skipping its remainder. A slow/stuck engine must never advance unconfirmed text or claim
  completed readback. A shorter chunk constant alone is not a completion proof.

Original reports/probes were read in full from the supervisor's `cache/scratch/holoc94-{spec,quality}-review.md`,
`holoc94-spec-browser.mjs`, `holoc94-quality-browser-generate.mjs`, and `holoc94-native-probe/QualityNativeProbe.java`.
These faithful summaries keep the findings durable rather than scratch-only.

## Repair map (verification results appended below)

| Finding | Exact repair | Executable verification |
|---|---|---|
| S1 | Derive navigation hold only from an already mapped selection (Previous preferred, Next fallback); refuse updates eliminating all reachable navigation. Preserve stored short/explicit-long entries. If no MENU exists and Previous has an explicit hold, reserve a deliberate two-second hold and defer that explicit hold to release; normal shorter holds retain their action. Reserved/unmapped keys remain PASS. | Real legacy serialized mapping restored through KeyMapping; DriveControls key down/repeat/up and session commands; explicit removal/recording/protected-key cases |
| S2/Q3 | One recomputeNavigation helper after every native perform/execute transition, menu/learn change and page-menu report. Wingman permanent navigation remains; Pad page handoff is marked navigating before asynchronous JS acknowledgement. No real mic lock is cleared. | Compiled MainActivity perform/executeAction and real DriveControls through window-shaped and MediaSession-shaped inputs, not a manually preset navigating=true test |
| S3 | Restricted Wingman paints a generic bounded cue, never a private action label; full labels remain in privacy-gated speech only. | Built browser dictates private mention then traverses all restricted actions, checking rendered text and attributes, including maxLabel=0; parked editing retained |
| Q1 | Capture protocol v2 correlates begin/start/discard/stop/completion. Native cancellation invalidates the entire matching attempt, stops/discards live-but-unacknowledged mic, releases focus, then acknowledges. Page keeps its attempt/lock until that acknowledgement. Old cancellation cannot stop a newer attempt. Old hosts are explicitly refused for safe native capture rather than silently using the unsafe protocol. | Actual compiled native cancellation path with framework stubs plus built page delayed-success/mic-live/discard/permission/late/stale/new-attempt adversaries; zero cancelled uploads |
| Q2 | Extract existing proxy GET/SSE/recheck observation into one shared owner using unchanged callhold policy. Private speech waits for boot observation, checks actual admission, cuts/holds on call/presence deadlines and resumes under existing trust/fail-open rules. Native arbiter and every Say part enforce passed admission transitions; no policy is inferred from tokens or audio focus. | Shared observer and existing call-wiring tests; built active-call boot/surface switch/mid-read/exemption-expiry/hangup browser cases; native queued/playing multi-part admission tests |
| Tail | Word-boundary-sized exact-text parts plus strict completion semantics. Timeout/error/no-Done is incomplete, never confirmation to advance. Keep the entire request for explicit retry; report incomplete rather than silently dropping its unspoken suffix. Preserve the hard ten-second safety cutoff. | Deterministic compiled DriveFeedback slow-TTS/watchdog probe and private queue completion regressions |

## Authority and host limits

AC7 genuine Play-delivered moving-Honda input/ASR/speaker outcomes and AC9 served Pad/hub-installed native parity
remain **UNPROVEN**, regardless of fixture results. Fresh/revoked no-grant mic under moving NO_SETUP remains
**BLOCKED**. No consent, installer, backend, reply voice, credential-in-JS or physical-device workaround is added.

## Historical first repair-pass execution

The initial repair-pass gates were green (250 native JVM tests), but the supervisor found the six follow-ups below. That follow-up rerun was 252 native JVM tests (30 XML suites, no failures/errors/skips), lintDebug,
assembleDebug; 152 Pad tests; Pad/API/web typechecks; fresh isolated Vite build; all six inherited browser
suites plus the new adversarial suite. Existing call-wiring behavior assertions remain unchanged; its sandbox
now injects the same extracted observer that production uses. Short Previous selection is tested through
release/complete command because safe hold disambiguation is intentional; recording refusal and unmapped /
reserved PASS assertions remain strict.

The initial compiled-framework-stub probe covered four boundaries: actual NativeBridge/recorder discard and
stale/new attempt isolation; actual Activity perform/executeAction -> controls on window/session-shaped input;
actual SpeechHost/DriveFeedback slow-TTS watchdog with incomplete/no advancement; actual multipart admission
expiry, hold, and exact-word resume. Built browser adversaries pass seven groups covering the three capture
phases, NO_TEXT leakage plus retained failed-readback retry, call boot/mid-read/car-exemption expiry/hangup,
surface switch, and browser speech admission. Native portions of browser tests are explicitly fixtures.

A first shared-observer run exposed an unbound browser fetch receiver during extraction; fixed by using a
bound request closure and rerunning the active-call boot adversary. A deeper scratch TMPDIR exceeded Chrome's
Unix socket pathname limit; using the profile scratch root fixed the harness without leaving scratch or
changing browser/system trust. SDK builder Stub exceptions in the additional multipart probe were confined
to the harness; narrow granted-focus stubs now let the actual product playback/continuation methods execute.
These harness repairs did not replace native product cancellation/admission/guard logic.

At that historical carrier handoff, HEAD was still rejected 8ddc454 and the carrier left changes unstaged.
The final supervisor checkpoint/rerun recorded in CHECKS supersedes that state. Second independent exact-SHA
SPEC/QUALITY review and all landing/served/installed/Honda acceptance remain parent-owned. No source-only
or fixture result is a substitute for AC7 or AC9.

## Historical six-item supervisor follow-up — 2026-12-07 local

These findings invalidated the prior green handoff. Their repaired results below were later retained in
the final S4–S7 check set. Rejected SHA 8ddc454 and base remain preserved; the containing descendant
checkpoint is the source candidate for second review.

| Finding (faithful summary) | Exact repair | Executable result | Remaining host limit |
|---|---|---|---|
| F1: onAutoStopped skipped v2 results; stale A callback could act on B | NativeRecorder.start binds attempt + recorder object to listener. Host closure forwards that exact id; finishNative requires matching owner and active recorder before stop/read/summary/delivery. No pre-stop discards the bytes. | PASS `ReviewBoundaryProbe.autoStop`, actual compiled recorder listener → actual installed host callback: queued A after cancel/B and released-A event do not stop/deliver B; B duration delivers its exact bytes+summary once and releases mic/focus. Built page matching completion sends one identity-bound memo, duplicate ignored. | Framework MediaRecorder/Honda duration and speaker outcome UNPROVEN |
| F2: legacy cancel/stop could stop v2; rejected legacy start incremented v2 token | Legacy bridge mutates only its own protocol owner; legacy start does not increment readiness token on busy refusal. Legacy own live-before-ack cancel still discards (never Stop & Send). | PASS compiled `legacyAndPermission`: actual startFor/cancelStart/stop during v2 arming and live; token/owner/mic preserved; actual legacy live-before-ack discard closes resources without result upload. | Actual renderer ordering UNPROVEN |
| F3: permission result used current captureAttempt; old A grant could falsely resolve B | nativePermissionAttempt owns the outstanding platform dialog until result, surviving cancel/teardown. B is explicitly refused for retry until A resolves; result checks original owner. No result implicitly records. | PASS actual compiled beginCapture/requestPermissions/onPermissionsResult: canceled A/B refusal/old grant/C retry, duplicate stale result, denial/grant and NO_SETUP. No overlap, false B completion or implicit start. | Actual OS prompt and earlier grant → moving recording UNPROVEN; no-grant moving NO_SETUP BLOCKED |
| F4: strict completion was private-only; ordinary local/public readback advanced on watchdog | Shared SpeechHost requires confirmed Done for all non-ARMING Say parts. Hard cut/error/no Done stops at that part, ends with readback_incomplete and bounded nonrecursive incomplete/retry cue. Original UI action can retry full readback. ARMING alone retains deliberate cut/drain fallback. | PASS actual MainActivity.sayAction public-policy → SpeechHost/DriveFeedback watchdog: first part cut, no suffix played, no completion success, truthful retry cue. Private case retained. Actual SpeechHost.arm probe proves readiness callback still runs only after cut and tail wait. | Slow real TTS/speaker timing UNPROVEN |
| F5: assumed F2 guidance and last-Previous removal/rebind could strand custom maps | Mapping-aware guidance; Previous preferred, mapped Next fallback; Next-only/no-long retains immediate selection and adds two-second escape. Shared applyMapping rejects removal/Learn/editor-save updates with no MENU or mapped selection before persistence. Explicit mapping removal still really unmaps that key. | PASS restored old serialization, window/session-shaped controls, explicit last MENU removal, Next-only and explicit-long/recording/protected/unmapped tests. Actual compiled Activity unbind-confirm/Learn/common text-save gate preserves old map on destructive change. Existing customMappingIsHonoured assertion retained unchanged. | Physical repeat delivery/persistence UNPROVEN; a previously saved map with no MENU and no selection has no fabricated key escape (Diagnostics defaults restore required) |
| F6: refusal on legacy/unsupported native host had no built regression | No unsafe page fallback. Test explicit absent captureVersion, version 1, incomplete v2; source/native coordinated delivery documented separately from installed parity. | PASS built browser: all three emit native_capture_protocol failure; no legacy start, native mic acquisition or upload; retry/cancel remains safe. | Installed paired candidate AC9 UNPROVEN |

### Previous six-item follow-up verification (superseded by S4–S7 below)

- `testDebugUnitTest lintDebug assembleDebug`: **252 tests / 30 XML suites**, 0 failures/errors/skips; PASS.
- Actual compiled probe: **nine PASS receipts**, including both public/private hard-timeout cases and deliberate
  arming fallback, plus prior privacy admission and native navigation boundaries.
- Pad **152 tests**, TypeScript, fresh programmatic scratch Vite and **all seven browser suites** PASS;
  expanded adversarial suite has eleven PASS groups (native halves explicitly fixtures).
- Required API/web typechecks and `git diff --check` PASS. Final scoped sources are fully fingerprinted in
  `SOURCE-SHA256.txt`, not merely the unstaged subset. Native debug APK and active built asset in `CHECKS.md`.
- An early compile caught a nullable selection after deriving fallback; fixed in source. An inherited
  immediate-Next assertion caught a fallback delay: fixed the production Next-only path, **not** the assertion.
  Harness Java keyword access was fixed in the probe only. All invalidated checks then reran successfully.

At the previous carrier handoff no staging/commit/push/landing/deploy/device/adb/install/installer/board/
service/release/version/tag or other-repo edits had been performed. That historical unstaged status is
superseded by the final supervisor checkpoint. Source repair passes are not AC7/AC9 or real microphone/
audio/Play-trust acceptance; second independent review remains required.

## Parent Honda S4–S7 findings and repairs — current source handoff

The parent report was read **in full and read-only** at main's
`evidence/holoc-94/honda-driving-check-candidate-8ddc454.md`, as was the supervisor repair matrix.
Labels retained: **rejected pre-review 8ddc454**, **debug build with simulated installer trust**, **local Vite**,
not genuine Play-delivered/served acceptance. Supervisor-owned files remain unchanged by this carrier.

| Finding (faithful summary) | Exact repair | Executable results | Limits |
|---|---|---|---|
| S4 P1: explicit Activity RECORD_AUDIO request never set askedMic; denial was followed by an automatic onResume request 22 ms later, stranding the driver after movement | Remove automatic resume prompting entirely. One MicrophoneConsent object, passed Activity→Pad, owns asked/denied/pending original request identity for Activity/menu/diagnostics, native, focus and WebView. Every request is explicit, NO_SETUP checked; pending dialogs cannot overlap/reuse after cancel. Old-page WebView result is denied. Grant is never Record | PASS pure consent transition tests and actual compiled Activity.hasMicPermission → onRequestPermissionsResult(denied) → three onResume calls (request count unchanged); new explicit retry allowed, moving no-grant blocked. Actual native/focus/WebView paths refuse overlapping requests; stale page grant cannot start/retarget capture | Repaired Android dialogs/moving behavior UNPROVEN; no-grant moving NO_SETUP BLOCKED |
| S5: Honda VehicleInputService consumed F2; only held Previous delivered menu entry | Wheel-first recovery guidance prioritizes usable mapped MEDIA_PREVIOUS, then another mapped Previous, then actual mapping fallback. F2-only guidance explicitly depends on host delivery. Default gestures and protected/unmapped/legacy/removal semantics unchanged | PASS wheel-first guidance test plus all prior legacy/last-safe-update/real controls regressions | Parent debug observation is not repaired/genuine Play input proof |
| S6: Enable reply sound silently returned on native and gave only visual status on browser success/noop | Explicit action emits one outcome: native ready/no browser gate (not speaker proof), real browser unlocked only after awaited play, already ready, still locked, call-held or busy. Automatic/mount attempts silent. Explicit sound confirmation is not raced by a simultaneous automatic unlock. Native sound event uses the existing single arbiter, with busy output held until mic closes | PASS real Chromium success with actual HTML play receipt, failure/zero receipt, held/no attempt, busy/no premature success and already-ready/no new play; both inherited cold reply regressions retained. Built native ready/held/mount-silence fixtures; actual compiled Activity sound cue/admission/mic-safe deferral | Native physical reply/speaker and served/installed parity UNPROVEN |
| S7: recent keys spoke raw ISO/scan/hex; host changes spoke raw requiresDO/mask; menu cue was superseded behind previous cue; blocked mic produced native plus page messages | Bounded DriverDiagnostics projection speaks route, actual key, event and action/refusal; exact raw log/upload unchanged. reportHostStatus separates concise driver cue from exact log/status detail. Deliberate navigation replacement cuts only matching public UI group and observes existing tail drain, never private/reply/arming. Native blocked owner annotates its already-spoken failure; page/native state still clears, second cue only is suppressed; other denials untouched | PASS helper tests + actual compiled executeAction/recent-keys and reportHostStatus verify safe speech/raw retention; actual Activity prior sayAction→MENU starts new cue after drain; pure tests preserve private/reply/mic safety. Built page blocked attempt emits one message/failed state/no capture/upload; compiled native begin+Activity failure confirms one cue/lock release and normal other-denial cue | Actual repaired Honda speaking quality and HAL/speaker timing UNPROVEN |

### Current verification, superseding previous counts/hashes

- **256 native JVM tests / 30 XML suites**, zero failures/errors/skips; lintDebug and assembleDebug PASS.
- **Eleven actual-bytecode PASS receipts**. Framework effects are narrow stubs; production Activity/Pad/consent/
  recorder/controls/arbiter/feedback methods run. Not instrumentation or actual microphone/speaker proof.
- **152 Pad tests**, Pad/API/web typechecks PASS. Fresh programmatic Vite build under profile scratch, all
  **seven browser suites PASS**. Cold-audio six groups (two inherited + four explicit outcomes); review-repairs
  fourteen groups. All inherited assertions preserved, including cold-audio race and identity ownership.
- A new wheel-first test caught sorted DPAD_LEFT being preferred over Honda's MEDIA_PREVIOUS; production
  guidance was corrected, without changing the assertion or default gesture bindings. Additional framework
  stubs only expose lifecycle/UI effects needed by the new actual-method probes; they do not replace policy.
- Current build/asset hashes, complete scoped source fingerprints and reproduction commands are in CHECKS.

All four parent-added source findings are repaired and locally exercised. The supervisor repeated final
checks and made the scoped source checkpoint containing this document; the carrier's earlier unstaged
handoff is historical. Second independent SPEC/QUALITY review is still required before landing.
AC7 genuine Play moving-Honda/audio and AC9 served/hub-installed matching delivery remain UNPROVEN.
No-grant moving NO_SETUP remains BLOCKED. No device/deploy/board/service/version/tag/main/other-repo
activity was performed for this checkpoint.

## Round-two SPEC repair handoff

Full round-two report and all three exact independent probes were read from profile scratch:
`holoc94-spec-review-round2.md`, `R2SpecConfirmProbe.java`, `R2SpecConsentPauseProbe.java`, and
`holoc94-spec-r2-cancel-probe.mjs`. Faithful findings and terminal proof are retained in ROUND2-REPAIRS.

- **R2-S1:** entry-only validation permitted final Confirm removal and MENU-only persistence. The common
  Activity validator and DriveSettings persistence seam now require entry, selection, Confirm and Cancel,
  including reset. Actual remove/Learn/overwrite/text-save/reset and real input/preferences regressions pass.
- **R2-S2:** close retained id and apply ignored open, so Cancel→Confirm could POST Save. Close now clears
  id; apply requires open. Wingman also closes navigation on capture Cancel. Next closed Confirm only
  announces a fresh initial selection, never executes the cancelled operation. Exact built reproduction
  plus amend/replace/end/ordinary actions and shared unit cases pass.
- **R2-S3:** unconditional interruptStart during Activity permission pause discarded outcome ownership.
  The exact dispatched request object, attempt, original WebView and page generation now govern a
  temporary permission pause. Grant/deny is delivered to that page after resume, with explicit retry and
  no capture. Cancel/replacement/onStop/finishing invalidate delivery; pending/arming pause discards; established live notes preserve the Stop & Send handoff without restart or redelivery. Full compiled Activity lifecycle—not only policy—covers these transitions.

Current local gates: **257 native JVM tests**, lint/debug assembly, **13 compiled receipts**, **153 Pad tests**,
Pad/API/web typechecks, fresh isolated Vite and all seven browser suites PASS. These are source/fixture
checks, not Android instrumentation, physical audio, real Play trust, served Pad or installed parity.
Final independent exact-SHA SPEC + QUALITY remain required for the descendant checkpoint containing this
repair document. The carrier left changes unstaged; the supervisor repeated all final gates and owns the
explicit branch commit/push. AC7/AC9 remain UNPROVEN; no-grant moving NO_SETUP BLOCKED.

## Correction, 2026-12-08 (HOLOC-95 R1)

The line "All inherited assertions preserved" in "Current verification" above (and the same claim in `CHECKS.md`, "R2
leaves prior-candidate assertions unchanged") is **not accurate for one assertion**. In `apps/agent-pad/tests/activity.browser.mjs`
the driving thinking-pulse expectation was inverted by `8ddc454`: before it, the driving cue asserted
`animation: 'thinking-pulse'` (the sole driving motion exception from `aee0fe4`); after it, the same three assertions expect
`animation: 'none'` (the matching `.drive.still .tile.thinking .thinking-label` pulse rule was deleted from `main.tsx`).
That is a deliberate behaviour change under NO_VIDEO ("NO_VIDEO suppresses all motion, including thinking cues" in
`apps/auto/DEV.md`) and the standing rule that the Pad stays still while driving. The visible "Thinking" label is unchanged.
The behaviour complies with the policy; only the "preserved" wording was wrong. The history above is left as written.
HOLOC-95 adds an explicit comment and an assertion in `activity.browser.mjs` that no element of the driving pad animates.
