# HOLOC-94 — existing-feature driving-path audit

Candidate at base `1b40f4a7f6305382f1765a1130cd59af2d00fe37`, branch `holoc-94-driving-paths`.
Scope is **apps/auto + apps/agent-pad**, not services/agent-pad. Pillars: `belsky-doctrine`, `nothing-parked-only`.
The neighbouring level is every existing Auto interaction, not another product or a redesign.

**Evidence vocabulary:** `J` = executable native JVM policy/menu test, **not Android framework execution**;
`B` = built assets exercised in fresh Chromium with intercepted traffic/native fixtures;
`R` = real browser autoplay/audio-element playback, not physical speakers.
Every row's **actual Honda moving-host, genuine Play delivery and audible speaker outcome is UNPROVEN**.
No row is an AC7 PASS. A fixture/native bridge callback never establishes OS permission or installer trust.

## Common input strategies

- **N:** Hold previous (MEDIA_PREVIOUS/NAVIGATE_PREVIOUS), or F2 → native spoken menu. Short previous/next or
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
| Full recent key/rotary log detail | `KeyInspector`, `KeyLog`, `executeAction("recent-keys")` | D → Read recent full key diagnostics | Recent recorded lines, including source/device/scan/repeat/timing | J menu + existing `KeyLogBuffer`/format tests; Android input data UNPROVEN |
| Learn/rebind Previous | `learnKey`, `confirmLearn`, `KeyMapping.bind` | D → Learn SELECT_PREV press/hold → candidate key → confirm or cancel | Proposed binding then applied/cancelled outcome | J menu enumerates press/hold for every action; `DriveControlsTest` mapping tests; framework learning flow UNPROVEN |
| Learn/rebind Next | same | D → Learn SELECT_NEXT → key → confirm/cancel | Same, exact action named | same J |
| Learn/rebind Record/stop | same | D → Learn TOGGLE_RECORD → key → confirm/cancel | Same | same J |
| Learn/rebind Cancel | same | D → Learn CANCEL → key → confirm/cancel | Same | same J |
| Navigation binding (new counterpart supporting these existing operations) | same + `DriveAction.MENU` | D → Learn MENU → key → confirm/cancel | Same; Escape cancels learning before a candidate | J held-previous and menu tests |
| Mapping text read/save equivalent | `buildInspector` retains parked editor; driving uses read/learn/rebind/remove | D → Read bindings; learn each desired entry; remove unwanted entries | Complete serialized bindings, then individual confirmation | J `DriveControlsTest` parser/bind/unbind; no driving keyboard |
| Remove short/hold binding (deleting an editor entry) | `executeAction("unbind:…")`, `KeyMapping.unbind` | D → Remove named binding → confirm or cancel | Removed; other bindings unchanged | J `DriveControlsTest` mapping operations; actual Android persistence UNPROVEN |
| Reset mapping | `DriveSettings.resetMapping`, reset confirmation submenu | D → Reset → Confirm reset (or Cancel) | Mapping reset to defaults / cancelled | J menu + existing parse/default tests; effect/persistence UNPROVEN |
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
| Background/foreground handoff and Back | `PadState.pauseAction`, `onPause`, `goBack`, protected BACK | Host Back stays host-owned; P → All agents for focused page; pause hands off current memo | No invented new selection/send; normal delivery outcome | J `PauseHandOffTest`, B focus/tile suites; Android lifecycle UNPROVEN |
| Microphone consent/denied/revoked/retry | `MicrophoneAccess`, `AgentPadHost` permission callbacks, explicit access action | N → Microphone access → consent when permitted → explicit Record retry | Granted/ready, denied, unavailable, or exact setup-blocked result | J `consentMatrixNeverConfusesDrivingWithPermissionOrAllowsNoSetup`, `PadStateTest`; real OS dialog UNPROVEN |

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
| Stop & Send and automatic bounded stop | `stopRecording`, `noteEnded`, `finishRecording` | Confirm while capturing, or existing bound/pause | Checking audio, then actual Sent / retained queue / rejection / silence | B driving/tile, pure capture/flight/status; J DriveSpeechPauseTest |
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
`wingman.ts` / `focus-transport.ts`. NO_TEXT/NO_KEYBOARD replace the editor, not access to its operations.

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

Supervisor must record, per row: hub build/version, genuine installer provenance (not `adb -i`), actual
moving restrictions, input route/key/rotary/speech, the audible outcome and negative cases. Include cold start,
parked→moving, MediaSession OFF/activity route, denied/revoked grant and call/privacy/recording holds.
The source candidate does not claim this acceptance, wider Play eligibility, served Pad parity or installation.
