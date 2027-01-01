# HOLOC-94 — existing-feature driving-path audit

Initial candidate `8ddc454332f2baf8fb143e23d9ec74b85f2a405b` on base `1b40f4a7f6305382f1765a1130cd59af2d00fe37` was checkpointed/pushed by the supervisor and rejected by independent review.
Current branch `holoc-94-driving-paths` preserves both commits; the repaired checkpoint containing this audit requires second independent exact-candidate review before landing. `REVIEW-REPAIRS.md`, `REPAIR-SUPERVISOR.md` and current `CHECKS.md` supersede initial candidacy claims.
Scope is **apps/auto + apps/agent-pad**, not services/agent-pad. Pillars: `belsky-doctrine`, `nothing-parked-only`.
The neighbouring level is every existing Auto interaction, not another product or a redesign.

**Evidence vocabulary:** `J` = executable native JVM policy/menu test, **not Android framework execution**;
`B` = built assets exercised in fresh Chromium with intercepted traffic/native fixtures;
`R` = real browser autoplay/audio-element playback, not physical speakers.
Every row's **actual Honda moving-host, genuine Play delivery and audible speaker outcome is UNPROVEN**.
No row is an AC7 PASS. A fixture/native bridge callback never establishes OS permission or installer trust.

## Common input strategies

- **N:** Wheel-first: hold mapped MEDIA_PREVIOUS (default), then another delivered mapped Previous → native spoken menu. Parent rejected-debug Honda check delivered hold MEDIA_PREVIOUS but consumed F2 in VehicleInputService; F2 is only a conditional non-Honda/keyboard route, never a Honda promise. Legacy custom maps get a derived mapped-selection escape (Previous preferred, otherwise Next), never an arbitrary unmapped key. Next-only/no-long keeps its original immediate selection before a two-second escape; destructive updates lacking operation-complete entry/selection/Confirm/Cancel are refused. Explicit-long/no-MENU maps use the documented deliberate two-second escape; shorter explicit holds apply on release. Short previous/next or
  rotary chooses; play/pause/centre/Enter confirms; Cancel exits. Reserved host keys are not captured.
- **D:** N → Diagnostics. Same spoken cursor; no text editor, role dialog or browser launch under restrictions.
- **P:** N → Agent Pad → N → Current page actions. Page action cursor uses previous/next/confirm/Cancel.
  Outside its action menu, previous/next still select agents and confirm toggles capture.
- **W:** N → Wingman. Previous/next chooses its action and confirm applies. Record → speak → confirm stops;
  Cancel discards. Readback and mutation confirmation are separate deliberate operations.
- A mode transition changes presentation only: no forced tab, page reload, selection change or new recording target.
  A dialog result is not an implicit new Record request. Existing grants remain usable with NO_SETUP.

## Native surface, settings and diagnostics inventory

All source names below are in `apps/auto/app/src/main/java/sh/delo/holocene/auto/`.

| Existing feature | Source gate / adapter | Driving input sequence | Audible result | Executable candidate evidence |
|---|---|---|---|---|
| Agent Pad tab | `MainActivity.showView`, `PadTabs` (visual bar hidden) | N → Agent Pad → confirm | Agent Pad | J `DrivingInteractionTest.everySurfaceAndDiagnosticHasAnExecutableSpokenSelection` |
| Wingman tab | same; old forced-Pad `applyMode` removed | N → Wingman → confirm | Wingman | same J; B `driving.browser.mjs` Wingman driving/unknown |
| Diagnostics tab | `PadTabs.allowed`, `MainActivity.render` replaces visual controls | N → Diagnostics → confirm | First Diagnostics action and navigation instructions | same J; Android rendering/effects UNPROVEN |
| Host state/restrictions/item and label limits | `HostUx`, `PadModes`, `executeAction("host")` | D → Inspect host | Actual mask, setup/text/video flags, item/label limits | J `hostJsonPreservesEveryRestrictionAndLimitInBothModes`; B activity/tile suites |
| Installer/source/session inspection and sideload badge | `inspectorInfoText`, `installSource` | D → Inspect host | Installer and session-held state, not a trust claim | J menu presence only; live package metadata UNPROVEN |
| Assistant role and recognition/provider capability labels | `render`, `executeAction("capabilities")` | D → Read assistant and recognition capabilities | Role available/held and provider availability; **no role changes** | J menu presence; Android provider enumeration UNPROVEN |
| Key inspection (code/route/mapping) | `dispatchKeyEvent`, `sessionKey`, `sessionCallback`, `inspectKey` | D → Toggle spoken key inspection → press keys → Cancel | Route/code/binding or reserved-host status | J `windowAndMediaSessionInputsReachTheSameMenuWithoutArming`; `KeyRouteDedupeTest`; actual routes UNPROVEN |
| Recent key/rotary diagnostics; raw log retained | `KeyInspector`, `KeyLog`, `DriverDiagnostics.recentKeys`, `executeAction("recent-keys")` | D → Read recent key diagnostics | Bounded route, key, event and action/refusal summary; raw timing/source/device/scan detail stays in log/upload | J `driverDiagnosticsNeverReadsRawLogBlobs`; compiled actual Activity executeAction verifies spoken projection and unchanged raw buffer; actual Android input data UNPROVEN |
| Learn/rebind Previous | `learnKey`, `confirmLearn`, `KeyMapping.bind` | D → Learn SELECT_PREV press/hold → candidate key → confirm or cancel | Proposed binding then applied/cancelled outcome | J menu enumerates press/hold for every action; `DriveControlsTest` mapping tests; framework learning flow UNPROVEN |
| Learn/rebind Next | same | D → Learn SELECT_NEXT → key → confirm/cancel | Same, exact action named | same J |
| Learn/rebind Record/stop | same | D → Learn TOGGLE_RECORD → key → confirm/cancel | Same | same J |
| Learn/rebind Cancel | same | D → Learn CANCEL → key → confirm/cancel | Same | same J |
| Navigation binding (new counterpart supporting these existing operations) | same + `DriveAction.MENU` | D → Learn MENU → key → confirm/cancel | Same; Escape cancels learning before a candidate | J held-previous and menu tests |
| Mapping text read/save equivalent | `buildInspector` retains parked editor; driving uses read/learn/rebind/remove | D → Read bindings; learn each desired entry; remove unwanted entries | Complete serialized bindings, then individual confirmation | J `DriveControlsTest` parser/bind/unbind; no driving keyboard |
| Remove short/hold binding (deleting an editor entry) | `executeAction("unbind:…")`, `KeyMapping.unbind` | D → Remove named binding → confirm or cancel | Removed; other bindings unchanged | J `DriveControlsTest` mapping operations; actual Android persistence UNPROVEN |
| Reset mapping | `applyMapping(DEFAULT)`, guarded DriveSettings persistence, reset confirmation submenu | D → Reset → Confirm reset (or Cancel) | Mapping reset to defaults / cancelled | J menu + existing parse/default tests; effect/persistence UNPROVEN |
| Drive feedback setting | `DriveSettings.spokenFeedback`, `speaking` | D → Toggle drive feedback | New on/off value; explicit menu/essential driving outcomes stay available | J catalogue + `DriveSpeechTest`; actual TTS UNPROVEN |
| Wheel control/MediaSession setting | `DriveRoutes`, `syncWheel`, `WheelSession` | D → Toggle MediaSession → continue on activity route | Session on/off; activity remains available | J `mediaOffNeverStrandsTheActivityAndNavigationDoesNotReleaseARecordingLock`; session acquisition/release UNPROVEN |
| Upload key log now / automatic quiet-window upload | `KeyInspector.upload`, `scheduleAutoUpload` unchanged | D → Upload key log → confirm; existing bounded auto-upload remains | Actual upload result (or nothing new/failure) | J menu + log cursor tests; network send/effect UNPROVEN (not sent by carrier) |
| Fixture agent/state/session/observed labels and normalized events | `Fixtures`, `executeAction("fixtures")` | D → Read diagnostic fixtures/events | Explicitly labelled fixture data, not live agents | J `FixturesTest` + menu; audible host UNPROVEN |
| Canned preview, never send | `VoicePreview`, `executeAction("preview")` | D → Preview canned input | Preview and state; never sent | J `DiagnosticSessionTest`, menu; Android speech UNPROVEN |
| Six-second raw mic probe | `microphoneProbe`, `beginDiagnostic`, shared arbiter | D → Mic probe → consent if permitted → retry → speak | Opening cue; bounded result/statistics or failure; no audio saved | J `DiagnosticSessionTest`, `CaptureLevelTest`, permission policy; real AudioRecord UNPROVEN |
| Final ASR + local diagnostic acknowledgement | `recognitionProbe`, `FocusCapturePolicy`, shared `SpeechHost` | D → ASR probe → speak → final | Provider result/local diagnostic acknowledgement, **not an agent reply** | J diagnostic/arbiter tests; real recognizer and speaker UNPROVEN |
| Cancel diagnostic capture/playback/preview | `cancelDiagnostic`, generation/arming token, `StopKeys` | Cancel/stop during diagnostic, or D → Cancel diagnostic | Cancelled; nothing published; stale result ignored | J `DiagnosticSessionTest`, stop keys, arbiter tests; framework callbacks UNPROVEN |
| Privacy policy browser link/readback | `openPrivacyPolicy`, `readPrivacyPolicy`, `AUTO_PRIVACY_NOTICE` | D → Read privacy notice (parked browser link retained) | Current policy read from canonical public route, chunked for TTS; explicit summary-only failure on outage | J catalogue and readback-bound test; real fetch/speaker UNPROVEN |
| WebView unavailable/error/crash Retry | `AgentPadHost.message`, `retry`, `MainActivity` reload action | N → Retry unreachable page | Reload attempted; later page/failed state remains authoritative | J `PadStateTest` overlay→web policy; actual renderer failure/retry UNPROVEN |
| Background/foreground handoff and Back | `AgentPadHost.onPause/onStop/onResume`, original ConsentPage, `goBack`, protected BACK | Host Back stays host-owned; live native/page note pause preserves Stop & Send handoff; pending/arming starts discard; exact permission overlay retains only grant/deny+retry result | Matching completed live note or cancelled start/original consent retry; no mic restart/redelivery | Compiled `roundTwoConsentPause` full Activity lifecycle; B focus/tile and consent-result renderer; Android lifecycle UNPROVEN |
| Microphone consent/denied/revoked/retry | `MicrophoneConsent`, `MicrophoneReadiness`, Activity and shared Pad permission callbacks | Missing grant: moving refusal → parked spoken Confirm/Cancel offer, or N → Microphone access; explicit Record retry after consent | Grant/NO_SETUP rechecked; no lifecycle dialog, queued capture or automatic recording | J `MicrophoneReadinessTest`, `ReviewRepairsTest`; Honda hand-off and OS dialog require separate simulator receipt; genuine Play trust unproven |

## Hosted Agent Pad inventory

Source: `apps/agent-pad/src/main.tsx` unless otherwise named. Internal native `menu_state` is not a new
Bloodbank producer. Replies, claims, call holds, ledger and assigned summary/reply voices retain their owners.

| Existing feature | Source gate / adapter | Driving input sequence | Audible result | Executable candidate evidence |
|---|---|---|---|---|
| Full roster/selection, avatar fallback, active-first ordering | `TileStability`, `chooseAgent`, `step`; visual `maxItems`/`maxLabel` | Short previous/next outside P; wraps full roster, not visible subset | Selected agent name through existing host event | B driving/tile/activity; J `DriveSpeechTest`; avatar is visual decoration, same identity |
| Focused agent/status/digest text | `focused`, `host.noText`, `__hnDigest` validation | Choose agent; P → Read selected agent/delivery state | Agent and state; assigned session-summary voice on deliberate entry | B focus/driving; private-read/summary native JVM tests; no voice assignment |
| Replay selected session summary | `replaySummary`, exact agent/session/digest/expiry checks | P → Replay selected session summary | Same validated summary voice or unavailable/stale/held | B focus/driving; native `PadDigestBridgeTest`, `SummaryFocusTest` |
| All agents / Back from focus | `backToGrid` | P → All agents | All agents; previous/next picks | B focus/driving/tile |
| Record selected agent | `startRecording`, captured `const agent = selected`, native consent policy | Pick agent → confirm outside menu (or P → Record) → speak | Opening cue before mic; actual failure if mic cannot open | B driving/focus/tile; J permission/arbiter |
| Stop & Send and automatic bounded stop | `stopRecording`, `noteEnded`, `finishRecording` | Confirm while capturing, or existing duration bound/live-note pause handoff | Checking audio, then actual Sent / retained queue / rejection / silence | B driving/tile, pure capture/flight/status; J DriveSpeechPauseTest |
| Cancel live recording | `cancelRecording`, discard-before-upload | Cancel/hold play-pause/Stop | Cancelled, zero memo upload | B driving; J controls/arbiter |
| Cancel microphone arming / unanswered permission | `captureEpoch`, `cancelStart`, native `startToken` | Cancel while starting | Cancelled; late stream/result cannot record or send | B driving, focused native/page lifecycle tests; real OS prompt UNPROVEN |
| Microphone readiness/meter/no sound notice | meter hidden in DRIVING/NO_VIDEO; opening cue + final capture verdict | Record; stop after speaking | Opening cue, truthful silent/unavailable/advisory outcome, never premature agent acceptance | B driving; J `unsuccessfulCaptureNeverGetsASuccessAcknowledgement`; physical cue timing UNPROVEN |
| Retained silent note + send anyway | `silentHold`, hidden banner, `pageActions` counterpart | After parked→driving, P → Send held note anyway (or discard) | Result from original identity, or not sent/discarded | B driving asserts original `alpha` upload target and `sent_anyway` metadata |
| Driving silence advisory | `silenceAction`, `capture_advisory` | Record/stop in motion | Levels report silence; server validation not yet acceptance | Pure capture tests; J unsuccessful-capture speech; actual HAL UNPROVEN |
| Upload queue, rejected recordings, retry/failure status | IndexedDB outbox/`InFlight` unchanged; `host.noText` suppresses text | Existing retries execute; P → State readback | Queued/rejected/failed/actual retry Sent; retained counts | Pure flight/status + driving; actual offline server effect UNPROVEN |
| Enable reply sound (cold browser/native) | `unlockAudio`, `unlockingRef`, nativeReply bypass | Allowed real navigation key in browser, or P → Enable reply sound | Actual reply playback; failed unlock says still locked | R `cold-audio.browser.mjs` requires actual started+ended and durable marker; native half is a fixture |
| Reply playback, progress/echo, car/phone ownership and call/privacy holds | Existing arbiter, claim, ledger, call wiring unchanged | Existing automatic reply queue after unlock; replies wait through capture/call | Existing selected reply voice only; held audio not falsely marked heard | R cold-audio; all Pad callwiring/callhold/claim/ledger/reply tests; J SpeechArbiterTest |
| Existing `replies=mine/all` remembered preference | `playAllReplies`, `pageActions` | P → Set future reply scope to mine/all | New future scope; existing queue unchanged | Pure ledger ownership tests; B driving scope readback assertions |
| Selected ID / last-heard / durable restore | Existing roster IndexedDB + `PadPrefs` | Cold start, then deliberate selection | Restore stays silent; deliberate choice speaks | B focus/tile + cold-audio; J PadPrefs/PadState |
| Host item/label limits, NO_TEXT/VIDEO/KEYBOARD/SETUP and mode changes | `driving.ts`, `__hnHost`, `TileStability` | No special action: modality changes without retargeting | Selection maintained; action labels bounded; no hidden extra text/editor | B driving/activity/tile; pure driving tests; J restriction JSON |

## Hosted Wingman inventory

Source: `apps/agent-pad/src/wingman.tsx`; transport/mutation identity/ETag rules remain in
`wingman.ts` / `focus-transport.ts`. NO_TEXT/NO_KEYBOARD replace the editor, not access to its operations. Restricted visible cues are generic, including maxLabel=0; private labels exist only in shared privacy-gated speech.

| Existing feature | Source gate / adapter | Driving input sequence | Audible result | Executable candidate evidence |
|---|---|---|---|---|
| Boot/loading/reconnect saved session | `boot`, durable UUID, native private transport | W; if unavailable choose Retry reconnect | Read failure/recovery; no invented focus and no implicit create | B driving + Wingman baseline; pure transport/reconnect tests |
| Focus text capture/editor | `record`, `captureTarget`, native `FocusCapture` | W → Record focus draft → speak → confirm stop | Capture ready; no save/send yet | B driving driving+unknown; J FocusCapturePolicyTest; real ASR UNPROVEN |
| Stop/cancel spoken capture and retry | `stopFocus`, `cancelFocus`, target cleared before callbacks | Confirm stops; Cancel discards; choose Record to retry | Completed draft or cancelled/unavailable/no speech | B driving covers late-cancelled transcript; native pure policies, real recognizer UNPROVEN |
| Verbatim focus/draft/original readback | `readback`, hidden `textarea`/`blockquote` | W → Read focus and priorities back | Verbatim current draft/guidance; original capture when distinct; no instructions executed | B driving + Wingman baseline; speaker UNPROVEN |
| Explicit project registry selection/priority order | `projects`, `toggleChoice` | W → Add/Remove named project → confirm in desired order | Named project and applied outcome; no guessed IDs | B driving saves exact order; Wingman baseline retains unresolved order |
| Remove saved priority | existing Remove buttons → action IDs include priority and mention | W → Remove priority N → confirm | Named removal | B driving asserts serialized order |
| Unresolved project mention input/Add | `record('mention')`, separate target, `mention` and Add | W → Record unresolved mention → stop → Read mention → Add | Verbatim unresolved mention; no ID inferred | B driving exact saved body |
| Save focus | `save`, pending UUID + exact durable draft | W → Readback → Save → confirm | Contract-based save/monitoring acknowledgement, or unconfirmed failure | B driving; baseline lost-response/same-UUID recovery; pure Wingman |
| Amend saved focus | frozen editor snapshot/ETag | W → amend → Record → Readback → Confirm amend | Saved or conflict/re-read/no retry | B driving + baseline frozen-revision/412 |
| Replace saved focus and project choices | same; retained `savedChoices` | W → replace → Record/projects → Readback → Confirm replace | Saved or exact unconfirmed/conflict state | B driving + baseline |
| End focus confirmation/history retained | same; DELETE with last-read ETag | W → end → Confirm end (or Cancel edit) | Focus ended; history retained | B driving; pure mutation tests |
| Cancel editor | `setEditor(null)`, no mutation call | W → Cancel edit or Cancel key | Saved focus unchanged | B driving checks unchanged document |
| Start a new focus after end | `startNew` | W → Start a new focus | New draft; no implicit create | B driving |
| Monitoring status and per-project observations/timestamps | `monitoringAt`, `projectLine`, restricted view | W → Read monitoring observations | Current/stale/off-duty/unavailable, producer facts and timestamps; duration not proof of stall | B baseline expiry/outage; driving readback; pure Wingman monitoring |
| Refresh/reconnect; pending-save reconfirmation | GET-only boot, same UUID pending body, immutable editor | W → Refresh/Retry/Reconfirm using retained identity | Truthful uncertainty; explicit re-confirm after definitive absence | B baseline pending suite + driving; pure pending-create tests |
| Parked→driving and unknown host | `readHost`, restricted renderer, unchanged capture target/editor | Host transition; continue W cursor | No editor/session/recording retarget | B driving toggles mode during spoken capture; baseline editor immutability; pure native fallback |

## Platform-blocked case and outstanding host evidence

**BLOCKED:** Fresh install or revoked RECORD_AUDIO, no existing grant, moving host asserts NO_SETUP.
The app does not open a forbidden dialog, fake a grant, or record without consent. A spoken explanation alone
is not a solved counterpart. The permitted earlier explicit consent → subsequent moving recording path is
implemented and tested as policy/fixtures; actual acquisition and moving capture remain UNPROVEN.

**Replies have a way through (HOLOC-97).** When an agent has replied, the app posts a car message card and the
car's own assistant reads it, listens on its own microphone, reads the answer back and returns the text only
after a spoken yes. The app needs no RECORD_AUDIO grant for this. Simulated proof only: on a moving Honda
simulator (UxR 511) with the grant revoked, the real build stored one exact answer after "send" and none after
"cancel". Starting a conversation without a grant is still blocked (HOLOC-117). A real car and a genuine Play
install remain UNPROVEN (HOLOC-96). Setup and limits: `apps/auto/DEV.md`.

Supervisor must record, per row: hub build/version, genuine installer provenance (not `adb -i`), actual
moving restrictions, input route/key/rotary/speech, the audible outcome and negative cases. Include cold start,
parked→moving, MediaSession OFF/activity route, denied/revoked grant and call/privacy/recording holds.
The source candidate does not claim this acceptance, wider Play eligibility, served Pad parity or installation.

## Independent-review repair overlay (supersedes affected initial rows)

| Boundary | Current executable proof | Remaining host limit |
|---|---|---|
| Legacy restore / explicit MENU removal | `ReviewRepairsTest.actualLegacySerializationHasNavigationWithoutChangingItsBindings`, `explicitHoldAndRemovalSemanticsKeepTheSafeMappedPreviousEscape`; real controls key and command inputs; `removingPreviousUsesOnlyAlreadyMappedNextAndPreservesItsExplicitHold`, `nextOnlyMapKeepsImmediateShortPressAndAddsOnlyExtendedHold`; compiled Activity last-MENU/remove/Learn/text-save transitions | Physical wheel repeat/long timing UNPROVEN |
| Native menu cancel / page handoff / permanent Wingman mode | `check_review_boundaries.py` executes compiled `MainActivity.perform/executeAction` and controls, both window/session-shaped routes; no invented arming, real lock preserved | Android dispatch / rendering / binding persistence acceptance UNPROVEN |
| Live-before-JS-ack cancellation | Same compiled NativeBridge → recorder discard/focus release probe; `review-repairs.browser.mjs` delayed success + ack + stale/new attempt + zero uploads | Physical microphone and OS permission dialogs UNPROVEN |
| NO_TEXT private labels | Built adversary traverses every restricted action after dictating a sensitive mention; title/aria and visible text checked with maxLabel=0; parked editor and audible label retained | Actual moving host restriction rendering UNPROVEN |
| Private output call/privacy policy | Shared observer + unchanged callhold; old call-wiring tests retained; built active boot/surface switch/mid-read/expiry/hangup; compiled SpeechHost/DriveFeedback/arbiter per-part deadline gate | Real speaker/HAL focus and timing UNPROVEN |
| TTS timeout and exact retry | Actual compiled strict TTS watchdog returns incomplete, not ended; suffix does not advance; native resumed multipart request and browser retry retain exact text | Engine speaking-rate and physical audible completion UNPROVEN |

Old native hosts without correlated capture/private-admission support are not treated as safe fallback success.
No data/credential/backend/installer workaround is introduced; paired reviewed delivery remains parent-owned.

## Follow-up boundary overlay — 2026-12-07 local

All following rows are candidate executable proof, never an AC7/AC9 acceptance substitution.

| Finding / source gate | Driving sequence and audible result | Executable proof | Real host |
|---|---|---|---|
| v2 bounded note / NativeRecorder.onInfo + AgentPadHost.finishNative | Record for the selected identity → native five-minute limit → matching Stop & Send result; summary preserved, cancelled bytes never delivered | `ReviewBoundaryProbe.autoStop`: actual NativeRecorder listener and installed host closure; queued/stale A after B, exact B bytes/summary/one completion; built `review-repairs.browser.mjs` duration completion sends one B-target memo | UNPROVEN mic/HAL/limit timing |
| Legacy bridge ownership / NativeBridge.startFor,cancelStart,stop | Old page calls cannot interrupt v2 recording/readiness; own legacy Cancel discards without Send | `ReviewBoundaryProbe.legacyAndPermission`: real compiled entrypoints with live and arming v2 plus legacy live-before-ack | UNPROVEN WebView scheduling |
| Outstanding consent / REQUEST_NATIVE_MIC | Cancel A → B refused until A dialog resolves → explicit C retry; grant is Ready, not Record | Same compiled probe invokes actual request/result handlers; denial, old grant, duplicate stale result, no overlap and NO_SETUP refusal | UNPROVEN actual permission dialog; fresh/revoked moving no-grant NO_SETUP BLOCKED |
| Mapping reachability / applyMapping | Remove MENU → hear actual mapped fallback. Remove/rebind last escape → unchanged map + spoken refusal; no arbitrary key swallowed | Native `ReviewRepairsTest` plus compiled Activity removal/Learn/common editor-save safety gate | UNPROVEN physical wheel repeats/persistence |
| Public/local readback / SpeechHost.runParts | Diagnostics → privacy/bindings/host readback; failed TTS Done → incomplete/retry, not suffix advancement. Reselect original action to retry | `ReviewBoundaryProbe.tailCase(false)` enters actual MainActivity.sayAction → SpeechHost → DriveFeedback hard watchdog; private variant and exact resume retained; `armingFallback` explicitly preserves readiness fallback | UNPROVEN slow real engine/speaker completion |
| Unsupported native capture / page captureVersion check | Record on legacy/version-1/incomplete-v2 host → explicit protocol failure, never legacy fallback/mic/upload | Built `review-repairs.browser.mjs`, three explicit host variants | Paired delivery/installed parity UNPROVEN |

## Parent Honda S4–S7 overlay — supersedes older consent/feedback claims

Parent report was read in full, read-only from main: `evidence/holoc-94/honda-driving-check-candidate-8ddc454.md`.
It exercised **rejected pre-review 8ddc454**, debug APK, **simulated installer trust** and **local Vite**.
Its observations are defect evidence, NOT genuine Play/served acceptance of the current repairs.

| Boundary / source gate | Driving sequence and audible result | Executable evidence | Real host limit |
|---|---|---|---|
| S4 explicit consent / MicrophoneConsent, MainActivity.hasMicPermission, AgentPad request/result paths | Explicit access → deny → resume/move: no second dialog. New explicit permitted retry is allowed. A pending Activity/native/focus/WebView request holds one original-owner slot; grants never Record | `ReviewRepairsTest.explicitConsentIsSharedAndResumeCannotAskAfterDenial`; compiled `hondaConsent` executes actual Activity request/result/three onResume calls, all cross-surface exclusions, stale page grant denial, explicit retry and moving NO_SETUP | Actual repaired Android prompt flow UNPROVEN; earlier acquisition → moving mic UNPROVEN; moving no-grant NO_SETUP BLOCKED |
| S5 wheel-first recovery / KeyMapping.navigationGuidance | Hear hold MEDIA_PREVIOUS when usable, then actual mapped fallback; never assume Honda F2 delivery | `recoveryGuidanceIsWheelFirstWithoutChangingDefaultBindings` plus all restored legacy, last-safe-update, protected/unmapped and real controls tests | Parent saw hold Previous only on rejected debug/simulated-trust run; repaired genuine moving input UNPROVEN |
| S6 Enable reply sound / main.unlockAudio + sound PadEvent + DriveSpeech | P → Enable reply sound → confirm: native ready/no browser gate; browser unlocked only after actual play receipt; already-ready, still-locked, held or busy. Automatic attempts silent; native mic-busy status queues until mic closes | Expanded `cold-audio.browser.mjs`: real Chromium play success/failure/held/busy/already-ready and inherited cold reply receipts; `review-repairs` native ready/held/mount silence; actual compiled Activity sound event admission/mic-safe queue | Physical native/browser speaker result and incoming native reply UNPROVEN |
| S7 key/host readback / DriverDiagnostics | D → recent key diagnostics: bounded route/key/action/refusal, no timestamp/hex/scan. Host changes speak concise restrictions; exact logs remain available/uploadable | `driverDiagnosticsNeverReadsRawLogBlobs`; compiled actual executeAction("recent-keys") and reportHostStatus check spoken summary and retained raw log | Actual repaired speaker quality UNPROVEN |
| S7 deliberate menu cue / offerReplacingCue navigation group | Hold mapped Previous after a UI/navigation cue → prior same-group public cue halts, menu actually starts after normal tail drain; private/reply/arming remain authoritative | `deliberateMenuReplacesOnlyItsOwnPublicUiGroupAndKeepsDrain`; compiled actual Activity sayAction → perform(MENU) → drain/tick → start | Physical HAL drain/speaker outcome UNPROVEN |
| S7 single blocked message / BLOCKED_ANNOUNCED | Record without grant under NO_SETUP → one authoritative native blocked/retry message; page failed state and native lock release, no capture/upload | Built blocked-native fixture; actual compiled NativeBridge.beginCapture plus Activity failed-event path asserts one cue and lock release; unrelated permission_denied still speaks | Actual repaired Honda feedback UNPROVEN; case itself remains platform-BLOCKED |

## Round-two operation lifecycle overlay

`ec423dff02ddc8e52b899bb45e36013e3b9715cb` was rejected by independent round-two SPEC for R2-S1/S2/S3;
source repairs are additive in the descendant checkpoint containing this document and await final
independent exact-SHA review before landing.

| Boundary | Driving operation and result | Executable proof | Host proof |
|---|---|---|---|
| R2-S1 operation-complete settings | Remove/rebind/text-save/reset retains menu entry, selection, Confirm and Cancel; incomplete map refused, old preferences retained | `mappingMustBeOperationCompleteNotOnlyEnterable`; compiled `roundTwoMappings` actual Activity and prefs, key/session routes, protected/unmapped PASS | UNPROVEN actual wheel/persistence acceptance |
| R2-S2 Cancel invalidates execution | Select Save/amend/replace/end/ordinary action → Cancel → Confirm only opens/announces a fresh selection; no stale operation or mutation | Shared navigator unit regression; exact intercepted built Wingman Save reproduction plus all mutation/editor/ordinary cases | UNPROVEN moving UI/audio |
| R2-S3 consent-owned pause | Original permission overlay → grant/deny → resume → explicit retry feedback, no mic. Cancel/replacement/departure discards stale outcome; pending/arming departure discards; live notes preserve matching Stop & Send handoff, never auto-resume or redeliver | Compiled full Activity onPause/result/onResume/onStop matrix, not only interruptStart/policy; built renderer grant/deny/retry/stale attempt regression | Actual Android prompt/ordering UNPROVEN; moving no-grant NO_SETUP BLOCKED |

All real AC7/AC9 gates remain UNPROVEN. The old pure PauseHandOff model is not evidence of current
native departure policy; the actual compiled full lifecycle above preserves live handoff while distinguishing pending consent.
