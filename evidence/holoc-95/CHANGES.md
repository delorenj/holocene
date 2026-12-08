# HOLOC-95 changes (integration of holoc-95-native 8e5f5a8 and holoc-95-pad 38a3d3d on main b620a83)

Integration branch `holoc-95`. Both implementers returned results; nothing is missing. The merge had no textual
conflicts (main.tsx and wingman.tsx were touched by both and auto-merged; the merged diffs were read in full).
"Fail-without-fix" below is as reported by each implementer (temporary local reverts, never committed) unless it says
"verified by integrator". The integrator did not re-run the implementers' reverts.

Pillar `nothing-parked-only`: every fix keeps a spoken/wheel path; no fix hides a feature in DRIVING. No version,
build.gradle.kts, AndroidManifest.xml, DiagnosticSession.kt, Fixtures.kt, AckPolicy.kt or StopKeys.kt change.

## Native (apps/auto)

| Id | What changed | Where | Regression | Fail-without-fix | Status |
|---|---|---|---|---|---|
| SR-1 / QR-2 | Grant cue spoken once: AgentPadHost sets `grantCueSpoken` when it speaks `MIC_GRANTED_RETRY`; MainActivity drops the page's matching `ready/permission_granted_retry` once. A page-only route still speaks. | AgentPad.kt:176,445,454; MainActivity.kt:890 | probe `grantCueOnce` | reported yes | fixed |
| SR-2 / QR-1 (native half) | Native sends `__hnCapturePermission(attempt,'pending')` after requestPermissions (v2 correlated attempts only). Native still ends the attempt on answer/Cancel/teardown/background; grant never records. | AgentPad.kt:621 | browser suite `holoc95-native` group sr2 (with Pad half) | reported yes | fixed |
| F-Q3 / R2 (native half) | `focusCaptureState` passes `hostSpeaks` (not recording and visible) as 2nd arg. | AgentPad.kt:270-273 | probe `focusStateOwner` | reported yes | fixed |
| N1 | `SpeechTail.confirmedCompletion`: only private or multi-part readbacks need a confirmed TTS end; a short cue with a lost end callback no longer says "Readback incomplete". | SpeechTail.kt:96, SpeechHost.runParts | JVM `Holoc95NativeTest.onlyReadbacksNeedAConfirmedEnd`; probe `shortCueEndLost` | reported yes | fixed |
| N2 / F-Q4 | `SpeechTail.speechMaxMs`: proportional stuck-TTS budget (4 s + 100 ms/char, floor 10 s, cap 30 s; arming prompt cap 14 s). | SpeechTail.kt:86, DriveFeedback.speakNow | JVM `longReadbackChunksGetABudgetProportionalToTheirLength`; probe `tailCase` | reported yes | fixed |
| F-Q5 (native half) | `DriveControls.cancelIdle`: a mapped Cancel passes to the radio (or NOT_RECORDING when long-mapped) when Wingman is in front with nothing open; set only if the page reports `menu_state`, so an older pad keeps old routing. | DriveControls.kt:264,327,385; MainActivity.kt:570 | JVM `idleWingmanCancelPassesToTheRadioButAnOpenMenuStillCancels`; probe `wingmanIdleCancel` | reported yes | fixed |
| F-Q6 | Implicit hold-to-MENU kept on purpose (wheel-first recovery route); KDoc and DEV.md state why. | KeyMapping.escapeKeys KDoc, DEV.md | JVM `heldPreviousStillOpensNavigationWhenNoExplicitMenuBindingRemains` pins it | n/a (decision, no behaviour change) | documented |
| F-Q7 | "Nothing to cancel." on a held Cancel with nothing open; `permission_pending_retry` gets awaiting-answer wording (`DriveSpeech.MIC_PERMISSION_PENDING`), grant cue one shared constant; bindings/capabilities/host readbacks humanized; key inspection reads a press once. | DriveControls.kt:~414-418, DriverDiagnostics.kt, KeyInspector.kt, DrivingInteraction.kt | JVM `grantCueIsOneSharedStringAndPendingIsNotADenial`, `bindingsCapabilitiesAndHostAreSpokenWithoutRawTokens`; probe `idleCancelAndInspection` | reported yes | fixed |
| R4 / R4-test-strength | `SpokenRoute` enum plus `SpokenRouting.route(id)`; `MainActivity.executeSelectedAction` is an exhaustive `when`; the test exercises real routes. | DrivingInteraction.kt:39,45; MainActivity.kt (executeSelectedAction) | JVM `everySpokenMenuEntryHasARouteAndEveryRouteAnEntry` | reported yes | fixed |
| R5 | DEV.md section "The parked pre-grant is gone". | apps/auto/DEV.md | doc only | n/a | documented |
| R6 | RESET_CONFIRM closes the spoken submenu and recomputes navigation. | MainActivity.kt:844 | probe `roundTwoMappings` (extended) | reported yes | fixed |
| SR-3 | A stored mapping that is not operationComplete loads as DEFAULT, flagged repaired, dropped from storage, announced once on resume. | DriveControls.kt:112,224; KeyInspector.kt:38 | JVM `incompleteStoredMappingIsRepairedToDefaults`; probe `incompleteStoredMapping` | reported yes | fixed |
| QR-3 | Reset calls `DriveSettings.resetMapping()` (removes the stored key) instead of persisting a DEFAULT snapshot; no longer dead code. | KeyInspector.kt:45; MainActivity.kt:949 | probe `roundTwoMappings` | reported yes | fixed |
| QR-5 | `AgentPadHost.pageStarted(view)` with a `view === web` guard; stale WebView cannot cancel the live attempt. | AgentPad.kt:388 | probe `pageStartedGuard` | reported yes | fixed |
| N5 | Rig-induced (the Honda tester's `pm clear` killed the app 32.7 s after Home, before the 35.5 s offline retry ladder could emit `queued`). Documented in DEV.md with how to exercise it. No code change. | DEV.md | existing queued/rejected speech tests | n/a | documented |

## Pad (apps/agent-pad)

| Id | What changed | Where | Regression | Fail-without-fix | Status |
|---|---|---|---|---|---|
| SR-2 / QR-1 (page half) | Start watchdog `expire` closure; `__hnCapturePermission(id,'pending')` re-arms it to `PERMISSION_START_CEILING_MS` (120 s) for that attempt only; stale ids ignored. | main.tsx:346,1714-1726 | browser `holoc95-native` group sr2 (60 s pending: no cancel and a late grant yields ready; 130 s: cancel at ceiling; no signal or stale id: cancel at 20 s) | reported yes (against base b620a83 build) | fixed |
| F-Q3 / R2 (page half) | `__hnFocusCaptureState(state, hostSpoke?)` records `hostSaid`; the note effect skips exactly that message; older host (no flag) still speaks. | wingman.tsx:43,137,355-359 | browser group fq3; probe `focusStateOwner` | reported yes | fixed |
| F-Q5 (page half) | Wingman emits `menu_state open/closed` on change and on mount. | wingman.tsx:306-338 | browser group fq5 | reported yes | fixed |
| F-Q8 | private-speech.ts: when admission returns and a request is marked in native but native did not report `held`, the page cancels the old id natively, assigns a new id and resends; a native-held request is left to native. The driving fixture now emits the real `held` phase. Known gap: a silent drop with no later admission change has no page-side recovery (needs a native `dropped` phase callback; not done). | private-speech.ts:12,25-65 | operator.test.ts "F-Q8: a readback the native side silently dropped is sent again..." and "...held is resumed by native, never resent" | reported yes | fixed (with the stated gap) |
| R3 | `state` action on a call speaks "On a call. Agent state held." and withholds the private state. | main.tsx:2330 | review-repairs group R3 | reported yes | fixed |
| N3 | `humanStatus`/`statusCode` in display.ts; screen and spoken state use plain words; machine code stays in logs and `data-status-code`. | display.ts:16-29; main.tsx (status div) | display.test.ts N3; review-repairs group N3 | reported yes | fixed |
| N4 | Shared `armDigest()`; Replay with no fresh digest says "Refreshing the summary.", re-arms via `selectDigest`, plays on delivery, or says why nothing played (8 s timeout). | main.tsx:1960 (armDigest), refreshAndReplay | review-repairs group N4 | reported yes | fixed |
| N6 | `readbackText()` never emits an empty sentence or doubled punctuation ("Focus empty. Not saved."). | wingman.ts:287; wingman.tsx:256 | wingman.test.ts N6; review-repairs group N6 | reported yes | fixed |
| QR-4 | Vacuous writes assertion kept; added structural assertion that no `Confirm ...` action is reachable after Cancel. | review-repairs.browser.mjs | amend/replace/end loop | reported yes (removing `setEditor(null)` from Cancel fails it; cannot fail on the navigator alone, by design) | fixed |
| R1 | activity.browser.mjs assertion that nothing in the `.pad.drive.still` tree animates; dated correction note in REVIEW-REPAIRS.md (history not rewritten). | activity.browser.mjs; evidence/holoc-94/REVIEW-REPAIRS.md | new assertion (a guard, not a fix) | n/a | documented |
| F-Q7 (Pad part) | Only the raw reason codes on screen/spoken state; covered by N3. | | | | covered by N3 |

## Integration fix (made by the integrator, one small change)

- `apps/agent-pad/src/display.ts:20-21`: the Pad's N3 `humanStatus` mapped every `permission*` code, including
  `permission_pending_retry`, to "Microphone not allowed...", while native F-Q7(b) now says that code means "awaiting an
  answer" (not a denial). Each side was right alone; together the parked screen and the spoken state would call an
  unanswered dialog a refusal. `permission_pending_retry` now gets "Microphone permission is awaiting an answer. Retry
  after it closes.". Real denials and `permission_needed_announced` keep the refusal wording.
- Regression: `display.test.ts` "HOLOC-95 integration: a pending permission dialog is an unanswered question...".
  Fail-without-fix verified by the integrator (restored the pre-fix display.ts: 1 fail; restored the fix: 3/3 pass).

## Merge notes

- native then pad merged with `--no-ff`; auto-merged files main.tsx (SR-2 watchdog and PERMISSION ceiling hunk near
  1714 and the chooseAgent/armDigest and state/summary hunks do not overlap) and wingman.tsx (F-Q3/F-Q5 hunks versus the
  readback hunk). The merged hunks were reviewed; `hostSaid`/`menuSent` refs and `readbackText` coexist.
- Compatibility (as reported by native): new native with old pad = 20 s watchdog, no `menu_state` (old Cancel routing),
  page speaks capture state; old native with new pad = host calls are all guarded.

## Not verified here (parked, no device or store action taken)

- No Honda/simulator or device run of any item. AC7/AC9 acceptance, a real permission-dialog run of SR-2 and the grant-cue
  dedupe remain on the parent's post-landing Honda check.
- F-Q8 silent-drop-without-admission-change gap (above).

## Round 1 repairs (REPAIR implementer, on 91c05ca)

Fail-without-fix below was verified by this implementer with local reverts (never committed): each regression was run
against the unfixed code and failed for the stated reason, then the fix was restored. Old-host/new-pad and
new-host/old-pad: the new `dropped` phase is ignored by an older pad (it only reacts to the phases it knows) and an
older host never sends it (the new pad then behaves as before: the admission-edge resend from F-Q8 stays). No operator-edit-only
file, version, manifest or board state was touched.

| Item | What changed | Where | Regression | Fail-without-fix (verified) |
|---|---|---|---|---|
| F-Q8 residual (items 1, 2, FQ8-RESIDUAL) | Native reports a new private phase `dropped` when it does not take a private readback: the gate is closed or stale at the call, a note is recording (the readback is non-deferrable), or the caller is not the trusted visible page (`AgentPad.speakPrivateUi`). The page resends once under a new id, sending the admission first so a native gate that merely went stale re-opens (the `onPause` window: `clearPrivate()` closes the gate, the page re-sends admission only every 2.5 s), and a second drop becomes an incomplete readback (`hn-private-incomplete`, the existing "Retry incomplete readback" action). A new request gets its own single resend; stale ids are ignored. | SpeechHost.privateReadback; AgentPad.kt speakPrivateUi; private-speech.ts `dropped`/`markIncomplete` | operator.test.ts "F-Q8 dropped phase: ..." (2 tests); probe `privateDroppedAndHeld` (closed gate, recording, untrusted page) | pad test fails on the old private-speech.ts; probe fails with `a readback dropped at a closed native gate was not reported: []` |
| FQ8-RESIDUAL (2), the 45 s edge | A private readback that is queued (not current) when the gate closes is now reported `held` (`SpeechHost.privacyEdge`, also on the transition-deadline edge), so the page does not resend it at the false-to-true edge; before, only a halted current one said `held`, and a queued one that native resumed by itself was cut by the page's resend and spoken again from the start. | SpeechHost.updatePrivateAdmission / privacyEdge | probe `privateDroppedAndHeld` (queued behind a cue, gate closes) | probe fails with `a queued private readback held by a closed gate was not reported held: []` |
| SR3-CUE | `Loaded.navigationLost` records whether the stored mapping really had no route to the menu; `Loaded.repairNotice()` says "could not open the menu" only then, and "Saved key bindings were incomplete." otherwise (a mapping that only lost Cancel, a selection key or Confirm). MainActivity speaks the notice text once on resume. | DriveControls.kt Loaded/load; MainActivity.kt | JVM `Holoc95NativeTest.incompleteStoredMappingIsRepairedToDefaults` (noCancel keeps its MENU binding: not "could not open"; a no-route mapping still says it) | fails (line 82) with `navigationLost` forced true |
| F1 | A public readback the driver relies on hearing is marked (`Utterance.readback`, `SpeechHost.cue(readback=)`, `MainActivity.sayReadback`) and is held to a confirmed end however short: a one-part host/bindings/capabilities/recent-keys/upload/policy/fixtures/preview readback whose end is lost or cut now says "Readback incomplete". Short cues stay unconfirmed (N1 unchanged); the arming prompt keeps its readiness fallback. `Utterance` got `@JvmOverloads`, so the 12-argument constructor the probes use still resolves. | SpeechArbiter.kt, SpeechHost.runParts, SpeechTail.confirmedCompletion, MainActivity.sayReadback | JVM `onlyReadbacksNeedAConfirmedEnd` (two new assertions); probe `shortPublicReadbackEndLost` | probe fails with `a short public readback whose end was lost was never reported incomplete (F1)` |
| F2 | `cancelReplayWait()` clears a pending Replay's 8 s timer on a new selection (`chooseAgent`), on `backToGrid` and on a recording start, so "Summary voice unavailable. Nothing played." is never said about the previous agent. | main.tsx (cancelReplayWait, chooseAgent, backToGrid, startRecording) | review-repairs browser group F2 (new selection, then back to grid, with a host that never delivers; waits 8.6 s) | fails with `a stale Replay timer spoke about the previous agent after a new selection (F2)` |

Honest limits: a dropped readback that the page retries once is not a guarantee of speech. If the retry is dropped again
(for example a note is being recorded) the driver gets the incomplete-readback action, not a spoken cue, because native
refused to speak in the first place. A private cue that is not a retained readback (`sayPrivateUi`, such as the spoken state)
is retried once and then silently left, as before. The recording-start clear of the Replay timer is covered by the same
helper but has no browser case of its own (the two cases above fail without the fix; the recording case is a one-line clear
of the same ref).

## Round 2 repairs (REPAIR implementer, on 6163e13)

Fail-without-fix below was verified by this implementer with local reverts (never committed): each regression was run against
the unfixed code, failed for the stated reason, and the fix was restored (APK hash identical before and after the reverts).
No operator-edit-only file, version, manifest or board state was touched. Old-host/new-pad and new-host/old-pad: the new
behaviour is native-only (no new phase name, no new bridge call). The page already handles `cancelled`, so an older pad
simply gets the phase it already knows; a new pad on an older host keeps the round 1 behaviour.

| Item | What changed | Where | Regression | Fail-without-fix (verified) |
|---|---|---|---|---|
| F-Q4 idle-DONE window (items 1 and 3, FQ4-IDLE-DONE-WINDOW) | The stuck-TTS guard no longer treats the first idle look as a lost end for a phrase whose end must be confirmed (private, multi-part, marked readback). `isSpeaking()` turns false when audio is handed to the mixer, while `onDone` still crosses binder and the main looper, so the old `Guard.DONE -> finished(id, !strict)` could say "Readback incomplete" about a readback that was heard whole. A strict phrase now gets `SPEECH_DONE_GRACE_MS` (1 s) from the first idle look (the guard rechecks every 250 ms and resets the clock if the engine speaks again) for its end to arrive; only a truly lost end is still reported incomplete, about 1 s later than before. Non-strict cues and the arming prompt are unchanged (immediate DONE), so the mic is never delayed. | SpeechTail.speechGuard (`strict`, `idleForMs`), SpeechTail.SPEECH_DONE_GRACE_MS, DriveFeedback.speakNow guard | JVM `Holoc95NativeTest.aStrictPhraseGetsAGraceForItsEndBeforeAnIdleEngineMeansIncomplete`; probe `idleDoneGrace` (engine idle at 4 s, onDone at 4.3 s: no incomplete cue; and none queued after every pending timer fires); `shortPublicReadbackEndLost` now first checks the readback survives the first idle look, then reports incomplete after the grace | JVM test fails (Holoc95NativeTest.kt:36); probe fails with `a strict phrase was judged lost the moment the engine read idle (F-Q4 idle window)` |
| SR2-NATIVE-UNTESTED (item 2) | Real: nothing exercised the native emit. New probe `pendingPermissionSignal` drives the real `beginCapture` -> `requestPermissions` path and asserts the WebView script `__hnCapturePermission("<attempt>",'pending')` is emitted for a correlated attempt and not for a legacy `startFor`. No product change. | ReviewBoundaryProbe.pendingPermissionSignal | probe `pendingPermissionSignal` | with the `js(...__hnCapturePermission...)` line deleted from AgentPad.beginNativeAttempt the probe fails with `native never told the page its attempt waits on the permission dialog (SR-2): []` |
| R2Q-STALE-PRIVATE-RESEND (item 4) | Real: removing a queued private readback halts nothing, so no phase ever reached the page, which still believed the item was native's and resent the same text at the next admission edge (a regression against main). `SpeechHost.clearPrivate` (from AgentPad.onPause, teardown, pageStarted) now reports `cancelled` for every queued private readback it removes (queued ones first, current last, so cancelling the current cannot start a queued one on the way), and `SpeechHost.dropFeedback` (MainActivity.onPause, which removes queued CUEs and so queued private readbacks) reports `cancelled` for the private ones it removed. The page already clears its request on `cancelled`, so the stale text is gone and no resend happens. | SpeechHost.clearPrivate, SpeechHost.dropFeedback | probe `queuedPrivateCancelled` (both paths: queued behind a cue, removed, exactly one `cancelled`); pad `operator.test.ts` "HOLOC-95 R2Q: a queued readback native cancelled on pause is gone..." (contract: after `cancelled`, a call ending sends nothing and cancels nothing) | probe fails twice with the fix removed from each method: `clearPrivate removed a queued private readback without telling the page (R2Q): []` and `dropFeedback removed ... (R2Q): []`. The pad test passes without any fix because the page already handled `cancelled`; it pins the contract the native fix relies on |

Not done, with the reason: the reviewer's optional page-side guard "against an old host that never reports". The page cannot tell
a host that silently dropped a queued readback from one that is quietly holding it, and there is no capability flag for the
new reports. A guard would either suppress the F-Q8 recovery that real silent drops need or add a protocol flag for a window
that needs a pause while a private readback is queued followed by an admission edge, on a host older than this build. The
old-host behaviour is unchanged from round 1 and is limited to that window.

Honest limit of the F-Q4 fix: it removes the race in the guard path, not a native engine that never reports `onDone` while
`isSpeaking()` stays true (that is still cut at the proportional budget and reported incomplete, as designed).

## Round 4 repairs (REPAIR implementer, on a7c8489)

Fail-without-fix below was verified by this implementer with local reverts (never committed): the fix was removed, the new
regression run, and the fix restored (for the native items all mutations were applied together, one compile, with the probe
`main` temporarily made to report every failing probe instead of stopping at the first; that scaffolding was also reverted).
No operator-edit-only file, version, manifest or board state was touched. Old-host/new-pad and new-host/old-pad: the page only
changes when it speaks (the F-Q3 cancel waits up to 500 ms for a host answer and otherwise speaks, so an older host that never
answers still gets exactly one cue) and the Replay wait uses phases the page already knew (`loading`, `playing`, `unavailable`);
an older host that sends none is caught by the same 8 s timer as before. The native changes add no bridge call and no new phase.

| Item | What changed | Where | Regression | Fail-without-fix (verified) |
|---|---|---|---|---|
| QR3-PARKED | The parked "Reset mapping to defaults" button now removes the stored mapping through `resetMapping()` (via `resetMappingFromScreen()`), the same as the spoken route, instead of `applyMapping(DEFAULT)` which saved a snapshot of today's defaults. | MainActivity.kt | probe `parkedResetAndInspector` (stored mapping key is gone after the parked reset) | probe fails: `the parked Reset button persisted a snapshot of today's defaults instead of removing the stored mapping (QR3-PARKED)` |
| F-Q3-CANCEL | A page-initiated cancel (`cancelCapture`: the Cancel key, "Cancel spoken capture", cancel-edit) is spoken by one side. The page still sets its note, but when the host has `cancelFocus` it holds that note's speech for 500 ms. If the host's flagged `__hnFocusCaptureState(msg, true)` arrives in that window (the real host answers asynchronously, after `FocusCapture.cancel` cleared the recognizer) the page stays silent; if the host stays silent (an older host, or a cancel with no live capture) the page speaks. No host change. | wingman.tsx (`cancelHold`, `CANCEL_HOST_GRACE_MS`) | browser group `fq3cancel` in holoc95-native: host answers sync / 5 ms / 20 ms / 250 ms flagged, stays silent, or answers unflagged (older host): exactly one utterance each; a later state is not swallowed | on the unfixed bundle: `cancel was spoken 2 times (5 ms flagged answer)` (page then host) |
| N4-SILENT | After "Refreshing the summary." the Replay wait is no longer settled before the summary is asked for. It is re-armed (8 s) when `playSummary` is called, extended once on `loading`, settled silently on `playing`, and spoken on `unavailable` or when the timer runs out (a silent bridge refusal: busy, untrusted, not fresh). | main.tsx (`rearmReplay`, `REPLAY_WAIT_MS`, `__hnSummary`, `__hnDigest`) | browser group `n4`: summary `unavailable` after `loading`, silent refusal (no phase), `playing` (no false "unavailable"), hidden screen | on the unfixed bundle: `a summary the host could not play was never said aloud` |
| N4-HIDDEN-CUE | Removed honestly, not worked around: the native `speakUi` bridge refuses while the screen is hidden, so the cue could never be heard. A hidden-screen Replay now ends the wait without a cue and sets the visible status "Summary held while the screen is hidden" (seen when the screen is back). | main.tsx | browser group `n4` (hidden case: no cue queued, no later "unavailable") | with only this hunk restored: `an unhearable hidden-screen cue was queued` |
| FQ6-DOC | `KeyMapping.escapeKeys` KDoc and DEV.md now state the real rule: a mapped navigation key (Previous, else Next) with no long binding of its own opens MENU at the 600 ms hold whether or not another key is bound to MENU; a Next-only map keeps its immediate press and uses the 2 s hold; a key with its own long binding keeps it and gets the 2 s MENU hold only while no key is bound to MENU. Code unchanged (the reviewer judged the behaviour sound). | DriveControls.kt, DEV.md | JVM `Holoc95NativeTest.heldNavigationKeyOpensMenuAtTheLongThresholdEvenWhenAnotherKeyIsBoundToMenu` pins the documented rule | fails (Holoc95NativeTest.kt:136) when `hold()` is made to wait for "no explicit MENU", i.e. the old documentation's reading |
| FQ5-RESELECT + NIT-MENU-REPORTED | "The page reports its menu" belongs to the live page, not the tab. It moved from `MainActivity.pageMenuReported` (reset in `showView`) to `AgentPadHost.menuReported`, cleared in `pageStarted` and `teardown` (any reload, retry, surface change or an older pad swapped in), and `showView` clears `pageMenu` only on a real tab change. Re-selecting the Wingman tab no longer leaves Cancel swallowed, and a menu the page reports open stays open across a re-select. | AgentPad.kt, MainActivity.kt | probe `menuReportedFollowsThePage` (re-select keeps the idle hand-back and an open menu; a new page clears the report) | probe fails: `re-selecting the Wingman tab left Cancel swallowed (FQ5-RESELECT)`; with only the `pageStarted` clear removed: `a reloaded page kept the old page's menu report (NIT-MENU-REPORTED)` |
| FQ8-IDCOLLIDE | `dropped` is reported only to the page instance that asked (its nonce equals the current page's). A caller holding any other nonce (stale or foreign page) is not answered, because private ids are only unique within one page instance. A current page that is hidden or untrusted is still told. | AgentPad.kt `speakPrivateUi` | probe `privateDroppedAndHeld` case 4 (stale nonce: no phase; current nonce while hidden: `dropped`) | probe fails: `a stale page's readback id was reported to the current page (FQ8-IDCOLLIDE)` |
| NIT-INSPECT-NAV | Confirmed intent, no behaviour change: the key inspector is a spoken mode that Cancel leaves (`executeAction` CANCEL clears `inspectingKeys`), so it must keep a mapped Cancel for itself on every tab. Comment added at `recomputeNavigation` and the previously uncovered behaviour now has a probe. | MainActivity.kt | probe `parkedResetAndInspector` (idle Pad hands Stop to the radio; with the inspector open Cancel is ours) | with `inspectingKeys` removed from the flow: `Cancel could not leave the key inspector (NIT-INSPECT-NAV)` |
| NIT-REPAIR-NOTICE | The SR-3 repair notice is a confirmed-end readback that is consumed only when it has been played to its end. `SpeechHost.cue` takes an optional `heard` callback that runs once after the last part; a dropped cue (`dropFeedback` on pause), a cue never started or a TTS engine that never became ready (a strict phrase then reports not-heard) never runs it, so the notice is said again on the next resume. | SpeechHost.kt (`heardCallbacks`), MainActivity.kt (`speakRepairNotice`) | probe `repairNoticeHeard` (offered then dropped by pause: still pending; offered again and ended: consumed) | with consumption at offer time: `the notice was consumed when merely offered` |

Not a defect, with the reason: the second half of NIT-REPAIR-NOTICE (the `SpeechTail` arming cap of 14 s leaving under 1 s of
margin to `ARM_MAX_MS` for a 100+ character prompt). The repair notice is a cue, not an arming prompt, and the arming prompts
in the product are at most about 80 characters (about 12 s), so the margin only matters if a future prompt is much longer; the
cap is deliberately close to the 15 s watchdog so a stuck engine is still cut before it. Nothing to change today. The parked
Reset report also keeps its order (render, then report) so the status label it writes to is the live one.

Honest limits: the page cancel grace is a timer, not a handshake. A host that answers a live cancel later than 500 ms would be
spoken by both sides once, bounded and no worse than before. The hidden-screen Replay now has a visual status only, by design:
nothing audible can reach a hidden screen. The repair notice is retried on each resume until heard, so a driver whose TTS never
works hears the "Readback incomplete" cue, not the notice.

## Round 4.2 repairs (REPAIR implementer, on 02350e1)

Fail-without-fix below was verified by this implementer with local reverts (never committed): the fix removed, the regression run,
the fix restored (sources compared byte for byte with a saved copy afterwards). No operator-edit-only file, version, manifest or
board state was touched. Old-host/new-pad and new-host/old-pad: the page uses phases it already knew (`loading`, `playing`,
`unavailable`); an older host that sends no `loading` is still caught by the 8 s timer. The native change adds one optional
callback on `AgentPadHost` and no bridge call, so an older page that never reports a menu keeps the old routing.

| Item | What changed | Where | Regression | Fail-without-fix (verified) |
|---|---|---|---|---|
| R4-N4-FALSE-UNAVAILABLE | Round 4 re-armed the Replay wait for 8 s on `loading`, but the native summary fetch has a 30 s budget and a vox render takes 8-19 s, so a slow successful summary was preceded by "Summary voice unavailable. Nothing played." and then played. After `loading` the wait is now `REPLAY_RENDER_WAIT_MS = 35000`, longer than the host's own budget (the host answers `unavailable` itself when it gives up); before `loading` a silent refusal is still caught after 8 s. | main.tsx (`REPLAY_RENDER_WAIT_MS`, `rearmReplay(id, ms)`, `__hnSummary` loading branch) | browser group `n4`: renders of 7.9 s, 12 s and 25 s that then play are never called unavailable and the audio plays (timers advanced in order with `clock.runFor`); a host that says `loading` and then goes silent is not called unavailable at 20 s and is said aloud by 36 s | with `loading` re-armed for 8 s: `a summary that took 12000 ms to render was called unavailable before it played` (7.9 s still passes, as the reviewer saw) |
| R4-MENU-REPORT-NO-RECOMPUTE | `AgentPadHost.menuReported` can only be set through `pageReportedMenu()` and cleared through `dropMenuReport()`, which notifies `onMenuReportChanged`. MainActivity binds that (`bindPadMenuReport`) to `recomputeNavigation()`, so `cancelIdle` is re-derived the moment a page starts or is torn down, not at the next consumed key. | AgentPad.kt (`menuReported`, `onMenuReportChanged`, `dropMenuReport`, `pageStarted`, `teardown`), MainActivity.kt | probe `menuReportedFollowsThePage` no longer recomputes by hand: after `pageStarted` the idle hand-back is gone by itself | with `pageStarted` clearing without notifying: `a page that stopped reporting still let Cancel pass until the next key (R4-MENU-REPORT-NO-RECOMPUTE)` |
| R4-MENU-REPORT-TAB-LEAK | Same mechanism: Pad to Wingman ends the Pad page, whose teardown drops the report and recomputes. A new or older Wingman page that has not reported keeps a mapped Cancel consumed. | AgentPad.kt `teardown`, MainActivity.kt | probe `menuReportedFollowsThePage` (Pad page reports, `showView(WINGMAN)`, report dropped, mapped Stop consumed) | with `teardown` clearing without notifying: `the Pad page's menu report leaked into the Wingman tab (R4-MENU-REPORT-TAB-LEAK)` |
| R4-INSPECT-RATIONALE (NIT-INSPECT-NAV) | The round 4 rationale "Cancel leaves the inspector" was false with the spoken menu closed: Cancel went to the page and inspection stayed on, although the inspector's own spoken line promises "Cancel leaves." Fixed in behaviour rather than by rewording: with inspection on, the spoken menu closed and no note recording, a mapped Cancel ends inspection ("Key inspection off.") and is not sent to the page. With the menu open the existing menu Cancel already cleared both; while recording, Cancel stays the page's to cancel the note. The `recomputeNavigation` comment now names both exits. | MainActivity.kt `performInput`, `recomputeNavigation` comment | probe `parkedResetAndInspector` (menu closed: Cancel leaves, nothing reaches the page, and the idle Pad then hands Stop back to the radio) | with the block disabled: `Cancel did not leave the key inspector with the menu closed (R4-INSPECT-RATIONALE)` |

Not fixed, with the reason: the reviewer's spot checks that the QR3-PARKED button call site and the NIT-REPAIR-NOTICE `onResume`
offer are not covered by a failing probe. Both live in view-building and lifecycle lambdas (the "Reset mapping to defaults" button
closure, `onResume`) that the reflection probes cannot drive without a real Activity; the shared functions behind them
(`resetMappingFromScreen`, `speakRepairNotice`) are covered. Left as a known test-strength gap, not a behaviour defect.
Alternative for R4-N4 not taken: making `PadDigestBridge.summary` report `unavailable` on its silent `ui{}` drops (a native
change); a silent native drop after `loading` is now caught by the 35 s wait instead.

Honest limits: a stalled render after `loading` is now said aloud only after 35 s, not 8 s; that is the price of not calling a
slow, real render a failure. A native silent drop before `loading` is still caught at 8 s.
