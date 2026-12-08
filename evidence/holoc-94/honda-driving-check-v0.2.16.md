# HOLOC-94: Honda simulator driving check of landed v0.2.16 (2026-12-07 EST)

**Labels that stay attached to every claim below:**

- **Hub release 0.2.16, SIMULATED Play trust (`adb install --user 10 -r -i com.android.vending`), not a Play-delivered install.**
  Release (non-debuggable) APK `holocene-auto-0.2.16-18.apk`, sha256 `330c0abe…8e8254d` (matches `latest.json`), signer
  `90d276cb…bfca17` (verified with apksigner), commit `16cf764`, versionName 0.2.16, versionCode 18, installerPackageName
  `com.android.vending`. The sim had no Holocene package, so it was a fresh install (no uninstall of a different signer was needed).
  AC7 (a genuine Play internal-track install while moving) is still unproven.
- **The pad is the served one**: `https://agent-pad.delo.sh/` serves `assets/index-BHoGtzny.js`, sha256 `084bc46f…021e1d6`
  (the reviewed build), re-confirmed before testing. No `adb reverse`, no local vite.
- Receipt: `sim-0.2.16/install-receipt.txt`. The hub's own device receipt in `latest.json` still says `pending` (the sim was off when
  it deployed); this run is the install that closes that gap, by hand, with simulated trust.

Rig: AVD `HOLOC_9_Honda_API33` (IVI-SYSTEM, user 10), quick-boot (no segfault this time), hub lease on `res-holocene-auto`
(`l-d844f4f34ff7`, taken with `--match automotive=true`, because `--match holocene-auto` is not a valid key=value query), hub adb
server `-P 5037`. Car state and input went through `apps/auto/tools/sim_drive.sh` and `cmd car_service inject-key` (the car route,
never `adbkey`). While moving: UxR 511, DO true, and Holocene `MainActivity` stayed the top resumed activity (checked after every
`drive` and after every long step). RECORD_AUDIO was never pre-granted for the first-use cases (see "Rig notes" for the mic-check trap).

## Results

| # | Check | Car state / input | Outcome | Proof |
|---|---|---|---|---|
| 1 | Cold launch while moving | DRIVING (UxR 511), `am start` of a fresh install | **PASS.** App in front, no ActivityBlockingActivity. Under simulated trust only | `01-cold-driving.png` |
| 2 | Spoken menu | DRIVING, hold previous (`inject-key -t 1300 88`), next, confirm | **PASS.** Menu-open cue "Agent Pad. Previous or next to choose, confirm to apply, Cancel to leave." started at once and ran to its end (5.3 s, not dropped as superseded: S7 fixed). Next reached "Wingman", "Diagnostics", "Current page actions", "Microphone access and retry", "Retry unreachable page"; prev steps back; confirm applied each | `02-menu.png`, `say-lines.log` |
| 3 | Mic never asked, moving (NO_SETUP) | DRIVING, menu "Microphone access and retry" and also an explicit Record (wheel play/pause) | **PASS, platform-BLOCKED.** One spoken refusal each time: "Microphone not granted. The host forbids permission setup now. Acquire permission explicitly before this restriction, then retry recording. Nothing recorded." No dialog (top resumed stayed MainActivity, RECORD_AUDIO still `granted=false` with no USER_SET), no second cue in the following 9 to 17 s (S7 double-message fixed: the pad's "Use the microphone access action and retry" no longer follows) | `03-mic-driving-never-asked.png`, `say-lines.log` |
| 4a | Mic, PARKED, Record, DENY | PARKED, wheel play/pause, tap "Don't allow" | **PASS.** Dialog appeared. Deny cue spoken after the dialog closed: "Microphone not granted. Use the microphone access action and retry. Nothing recorded." Exactly one `Permission grant result` and no second `GrantPermissionsActivity` start in the following 10 s: **no re-prompt on resume (S4 fixed).** (The second window-dispose line at +0.28 s is the same dialog tearing down.) | `04a-permission-dialog.png`, `permission-dialog.log` |
| 4b | Explicit retry, GRANT | PARKED, wheel play/pause, tap "While using the app" | **PASS.** Second dialog (now with "Don't allow & don't ask again"). Grant cue spoken after the dialog: "Microphone granted. Ready; explicitly retry recording." Nothing recorded by itself (dumpsys audio shows no `rec start` after the grant). **F-Q1/R2-S3 fixed.** The grant cue is spoken **twice** (4.2 s each, back to back): known minor SR-1/QR-2, still present | `04c-dialog-2.png`, `say-lines.log` |
| 4c | Further explicit Record records | PARKED, play/pause | **PASS.** "Recording for Holocene.", START tone, then `rec start`; hold play/pause: "Cancelled." and `rec stop`. Nothing sent | `04e-parked-recording.png` |
| 4d | Does the permission UI stop the activity (SR-5)? | `dumpsys activity activities` with the dialog up, both dialogs | **Pause only.** MainActivity `state=PAUSED stopped=false` under the `GrantPermissionsActivity` (RESUMED). The Honda shows it as a translucent overlay; R2-S3's assumption holds on this image | `04a-permission-dialog.png`, `04c-dialog-2.png` |
| 5 | Record while driving, mic granted | DRIVING, play/pause then hold play/pause | **PASS.** "Recording for Holocene." at 071.907, START tone, mic opened at 074.26 (after the prompt); hold: "Cancelled.", `rec stop`. Nothing sent | `05-recording-driving.png`, `say-lines.log` |
| 6 | Wingman, stale selection (R2-S2/F-Q2) | DRIVING, menu to Wingman, Current page actions, selected "Record focus draft", hold play/pause (Cancel), then play/pause twice | **PASS.** Cancel: "Menu cancelled." First Confirm: "Choose an action before confirming. Read focus and priorities back" (refused, no execution). Second press ran the visible default "Read focus and priorities back" ("Focus empty. . Not saved."), not the cancelled "Record focus draft": no recording started (no `rec start`), no save. Evidence is speech plus recorder state only: the Wingman API is https, so tcpdump cannot show a POST here. The independent review's 0-POST probe is the write proof | `06a-wingman-driving.png`, `say-lines.log` |
| 7 | Diagnostics, key inspector, last binding (R2-S1) | DRIVING, menu to Diagnostics, per-binding "Remove ..." then "Confirm remove binding" | **PASS for Cancel; Confirm not exhausted.** Removed three of four Cancel bindings (each: "Binding removed. Other bindings unchanged. Hold MEDIA_PREVIOUS to open navigation."). The fourth (hold MEDIA_PLAY_PAUSE, the last Cancel) was refused: "Binding unchanged: keep menu entry, selection, Confirm and Cancel bindings. Hold MEDIA_PREVIOUS to open navigation." (the map afterwards was reset, so I did not separately re-fire hold play/pause as Cancel before the reset). Recovery cue is wheel-first and never promises F2 (**S5 fixed**). I also removed all three explicit MENU bindings (F2 press, hold NAVIGATE_PREVIOUS, hold MEDIA_PREVIOUS); that is allowed by design (hold-Previous stays a built-in escape while a Previous key is mapped; hold-Previous still opened the menu afterwards). I removed only two of the eleven Confirm (TOGGLE_RECORD press) bindings, then ran Reset ("Mapping reset to defaults."); the Confirm guard shares the `operationComplete()` check but was not driven to its last binding | `07a-diagnostics-driving.png`, `say-lines.log` |
| 8 | "Enable reply sound" page action (S6) | DRIVING, Current page actions | **PASS.** Spoken truthful outcome: "Native reply sound is ready. Browser audio unlock is not required." Speaker tap rms 672 (silence is 3), so it was audible. No cold-start reply with a real incoming reply was exercised (see Not exercised) | `speaker-rms.tsv` |
| 9 | Host-change / key diagnostics speech (S7) | 4 host changes (park/drive transitions), "Read recent key diagnostics", "Inspect host, installer and restrictions" | **PASS.** 0 of 283 spoken lines contain `requiresDO`, `Host UX`, `scan=`, `src=0x` or an ISO timestamp. Key diagnostics are read as "Activity. media next press. waiting for key release..." (but see N2: they are cut at 10 s) | `say-lines.log`, `holocene-events.log` |
| 10 | Background during a live native note | DRIVING, record, then HOME through the car route; **network disabled on the sim first** so nothing could be delivered | **PARTIAL.** Mic released at pause (`rec stop` at the Home press), exactly one stop acknowledgement ("Recording stopped. Checking audio before sending."), no second recording or second ack after returning, mic closed on return (dumpsys audio: last event `rec stop`). **Delivery is NOT exercised on purpose** (a real send would create a memo on a live agent): the send ran with no network, and I cleared the app's data (`pm clear`) before re-enabling the network, so no retry could escape. "Sent exactly once" is therefore unproven. Offline, the driver heard no terminal outcome after "Checking audio before sending" (N5; a rig condition, not evidence of a defect) | `10-after-home-return.png`, `holocene-events.log` |
| 11 | Speaker audit | `sim_audio_tap.py` + `speech_overlap.py` over the whole session, offset -400 ms | **PASS, zero overlaps.** 283 utterances, 4 app recordings, 4 OS capture windows, 282 HAL mix windows, 539 speaker spans (608 s of sound); all six checks pass. The only "still sounded N ms into the next" notes are the usual halted-sound drain (3-111 ms, then 300+ ms silence) | `speaker-audit.txt`, `speaker-rms.tsv` |
| 12a | HOLOC-51: selected-agent digest and Replay summary | DRIVING | **PASS.** Selecting "Holocene" plays its summary (7 s and 8 s, `summary:5`, `summary:48`) with a cue before it; "Replay selected session summary" played again (`summary:50`, 10 s, rms 351). Right after leaving Wingman/Diagnostics the Replay action said "Summary voice unavailable or stale. Nothing played." (honest; N4) | `say-lines.log`, `speaker-rms.tsv` |
| 12b | HOLOC-90: taps after a live reorder | PARKED, 3 taps, tcpdump :8769 | **NOT exercised as specified.** I cannot force a live reorder without changing real agent state. Only the tap-to-digest hop was seen: tapping Tolt sent `GET /v1/pad-digest?agentId=tolt-pm` (the Flume and Holocene taps sent none; no digest request or already cached). This is not a regression proof | `digest-taps.txt`, `12b-pad.png` |

Audible proof (speaker tap rms, silence is 3) for the cues that matter: menu-open 619, never-asked refusal 608, denial 670, both
grant cues 582 and 594, "Recording for Holocene." 659, Binding removed 668, Binding unchanged 646, reply-sound outcome 672. Full list:
`sim-0.2.16/speaker-rms.tsv`.

## Findings (new or still present; none is a blocker)

N1. **Minor, intermittent: the denial cue can lose its end callback and be followed by "Readback incomplete."** On the first denial
   the cue "Microphone not granted. Use the microphone access action and retry..." (tone ERROR, then speech) logged
   `no end reported after 5504 ms, engine idle; going on` and then spoke "Readback incomplete. Retry to hear it again." The cue was
   audible (rms 670). On a second denial after `pm clear` (fresh install state) it ended cleanly, so it reproduced 1 of 2. Hypothesis:
   `DriveFeedback.kt:~130` (`SpeechTail.Guard.DONE` with a strict callback): the permission controller's window churn right after the
   deny swallows `onDone`, so the strict path reports a failed readback for a cue the driver already heard.
   Evidence: `sim-0.2.16/holocene-events.log` around epoch 1796703982 to 1796703991.
N2. **Minor, carried F-Q4, still present: any readback longer than about 10 s is cut and then reported as incomplete.** "Read recent
   key diagnostics" and "Inspect host, installer and restrictions" (about 190 characters) both logged `still speaking after 10015 ms; cut`,
   then "Readback incomplete. Retry to hear it again." Same guard (`DriveFeedback.kt` `SpeechTail.Guard.CUT`, 10 s). The driver cannot hear
   the whole host readback on this image.
N3. **Nit: parked pad screen shows raw reason codes** (`mic unavailable: permission_needed_announced`, `mic unavailable: permission_denied`
   in `04a-permission-dialog.png` and `04c-dialog-2.png`). Parked only, so not a driving-path issue.
N4. **Nit: "Replay selected session summary" right after returning from Wingman or Diagnostics says "Summary voice unavailable or stale.
   Nothing played."** A fresh selection replays fine. Honest, but a driver would not know to reselect.
N5. **Open question, rig-induced: with no network, a note that was stopped by Home gives no spoken terminal outcome after "Checking
   audio before sending."** Not proven as a product defect (the offline condition is mine). Worth one look when a delivery check is
   allowed: the held/failed outcome should be spoken on return.
N6. **Nit: "Focus empty. . Not saved."** The empty readback still speaks a stray period (seen in the 8ddc454 run too).
N7. **Hub, not Holocene code: the `latest.json` APK URL and the build index page answer `403 AccessDenied` to an anonymous GET**
   (`https://s3.delo.sh/builds/holocene-auto/0.2.16/holocene-auto-0.2.16-18.apk`, `.../holocene-auto/index.html`, and the 0.2.15 APK too);
   only `latest.json` is public. I fetched the APK with the agent `mc` credentials. If the install links are meant to work from a phone
   browser, the bucket policy needs checking.

Previously reported items and their state on 0.2.16: S4 (re-prompt after deny) **fixed**; S5 (F2 promised) **fixed**; S6 (reply sound
silent) **fixed**; S7 (dropped menu cue, raw host/key text, double refusal) **fixed**; F-Q1/R2-S3 **fixed**; R2-S1/R2-S2/F-Q2 **fixed**;
SR-1/QR-2 (grant cue twice) **still present**; F-Q4 **still present** (N2).

## Rig notes (so the next run does not repeat these)

- **`mise run auto:sim:mic-check` cannot run against a release build and it `pm grant`s RECORD_AUDIO.** It returned INCONCLUSIVE (the
  probe intent is debug-only) but had already granted the permission, which would have spoiled the first-use cases. I uninstalled and
  reinstalled the hub APK before testing. Mic input quality (the host mic reaching the recorder) is therefore not proven by the mic-check
  on this build; mic-open/close is proven from `dumpsys audio` `rec start/stop`, and every speaker claim from the audio tap.
- `hub-device lease --match` takes a key=value query: `--match automotive=true`.
- SELECT keys are debounced (about 1.3 s). One of my `next` presses was dropped and a later Confirm started a real recording for
  Holocene; I cancelled it with hold play/pause within 20 s (`rec stop`, "Cancelled.", nothing sent). Use 2 s between selects.

## Not exercised

- **A genuine Play-delivered install while moving (AC7).** Simulated trust only.
- **Delivery of a native note and a cold-start reply with a real incoming reply.** Both would create real memos or replies on live agents.
  Check 10 stopped before delivery by design.
- **The last Confirm (TOGGLE_RECORD) binding refusal.** Only the Cancel path was driven to its last binding (see check 7).
- **HOLOC-90 taps right after a live reorder** (see 12b).
- **SR-2: the 20 s start watchdog while the permission dialog is open.** I answered both dialogs inside 20 s.
- **Home during the permission dialog** (no stale outcome, no re-prompt): covered at source level by the reviewed receipts, not on the sim.
- **Revoked-after-granted** case (`pm revoke`) while driving: not run. The never-asked and denied cases were.
- **Mic content quality**, see Rig notes.

## End state

Parked (`driving=0`, UxR 0). Holocene Auto 0.2.16 (code 18) stays installed from the hub APK with simulated Play installer attribution;
its app data was cleared (`pm clear`), key bindings are at the defaults, and RECORD_AUDIO is not granted. The sim's network was
re-enabled after check 10 (Wi-Fi and mobile data on, default network validated). The simulator is still running. The audio tap and
recording processes are stopped. The hub lease was released (see the commit message and the run's return text). Scratch files, the full
logcat and the wav are in `/tmp/claude-1000/holoc94/honda-0216/` and are not committed.
