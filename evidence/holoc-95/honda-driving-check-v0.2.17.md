# HOLOC-95: Honda simulator check of hub release 0.2.17

- **Run:** 2026-12-09, 19:47–19:55 UTC, simulator `HOLOC_9_Honda_API33` (user 10).
- **Who ran it:** check worker `holoc95-honda-check-2`, in two passes under leases `l-22b45b650ea5` and `l-f0c63eb21fd3`. The parent session `e5cd423d` wrote this report from the worker's raw capture and its two reports.
- **Audio route:** the emulator's audio went to a dedicated PulseAudio null sink and was captured from that sink's monitor, so nothing played on the host speakers.
- **Earlier attempt:** a run on 2026-12-08 was stopped mid-run at the operator's request. Its screenshots were never verified, so they were dropped.

## Identity

- **App:** Holocene Auto **0.2.17, code 19**, release commit `2f319de`. That is the release bump on top of merge `f79e5d3`, which merged the reviewed candidate `b893244`.
- **Hub release:** run 48112738052.
- **Installed through the hub, not by hand.** No `adb install` and no uninstall.
  - `latest.json` has `device.status: installed` at 2026-12-09T19:40:02Z, `by: manual`. That is a catch-up pass run by hand while the sim was up.
  - A later direct `catchup.mjs android` run returned `HUB_CATCHUP_IDLE` because nothing was pending. So which catch-up invocation installed the build is not proven, but the installed bytes are.
- **Installed APK, pulled back off the sim:** sha256 `527e9e4bbb13fe2e94a6759e098a50db92203119916c5a41aa61879244cdaa76`, which equals `latest.json`. Signer `CN=Holocene Android Auto Release`, cert SHA-256 `90d276cb82ddb16e72386c5d07c32de35396dc12723c61d9b9e5329703bfca17`, which matches hub policy. `dumpsys` reports 0.2.17/19. All of this is in `sim-0.2.17/install-receipt.txt`.
- **Trust is SIMULATED.** `installerPackageName=com.android.vending` was carried over from the earlier simulated-trust install of 0.2.16. An in-place install keeps the installer. This is **not** a Play-delivered install. AC7, a genuine Play internal-track drive, stays with HOLOC-91/MOBI-56.
- **Served Agent Pad:** `https://agent-pad.delo.sh/` served `assets/index-CBfVcTzA.js`, sha256 `d3dc41e688843d6383b80df5b96f9e997bc2adbe7e9cfc659e00a6b7b166d8e7`, before and after the run. That is the reviewed build.
- **Host restrictions:** these are the app's own `HoloceneProbe` lines.
  - DRIVING means `requiresDO=true, mask=511`. It applied at 694.3–708.4, 741.6–946.8 and from 996.2 onward.
  - PARKED means `mask=0`. It applied at 647.2–694.3, 708.4–741.6 and 946.8–996.2.
  - The times are device epoch 1796845xxx.

## Checks

| # | Check | Car state, input | Result | Evidence |
|---|---|---|---|---|
| 1 | Cold launch while moving | DRIVING (UxR 511), activity launch | **PASS.** MainActivity is in front, with no blocking activity. Simulated trust only | worker report |
| 2 | SR-1: one grant cue per permission result | PARKED, native wheel route, 3 grants | **PASS.** Each `Permission grant result` is followed 85–104 ms later by exactly one "Microphone granted. Ready; explicitly retry recording." That makes 3 results and 3 cues. It never starts recording by itself | `timeline.txt` lines 576/596, 2304/2319, 7242/7259 |
| 3 | SR-2: dialog held past the old 20 s watchdog | PARKED, native route | **PASS** on the native route. The dialogs were open 23.3 s, 20.7 s and **32.1 s** (954.0 to 986.1). Each grant still reached its attempt, with no "Cancelled." and no lost result. SR-5 also holds: the permission UI pauses MainActivity but does not stop it. **PARTIAL** for coverage: the page-initiated request route was not separately attributed on the device. That route is covered by the browser suite `holoc95-native` `sr2` | `timeline.txt`, `permission-dialog.png` |
| 3b | Permission while moving (NO_SETUP) | DRIVING | **PASS.** One spoken refusal: "Microphone not granted. The host forbids permission setup now. Acquire permission explicitly before this restriction, then retry recording. Nothing recorded." No dialog, no bypass | `timeline.txt` line 1899 |
| 4 | Native cancel of a live note is spoken once | DRIVING, long play/pause mapped to CANCEL during a live recording (mic 745.7–751.5) | **PASS.** Exactly one "Cancelled." | `timeline.txt` 2785/2821 |
| 4b | F-Q3 / F-Q3-CANCEL: Wingman capture state and a page-initiated Cancel each spoken once | DRIVING, Wingman tab | **NOT EXERCISED.** Wingman's reconnect answered `unavailable`, so it spoke "Cannot read your saved focus. Retry reconnect; no new session was created.", and the action menu offered no record option. See N8. Covered by the browser suite `holoc95-native` `fq3cancel`, which checks 6 host behaviours and fails on the pre-fix bundle | `say-lines.txt` |
| 5 | N4: Replay gives an honest outcome | DRIVING | **PASS** for the no-summary branch: "Refreshing the summary." then "No current session summary for Holocene. Nothing played." No silence, and no "unavailable" followed by audio. The play branch was not reached because no summary existed. It is covered by the browser `n4` group | `say-lines.txt` |
| 6 | F-Q5: Cancel with nothing open | DRIVING, Agent Pad and Wingman | **PASS.** "Nothing to cancel." on both tabs, spoken 3 times in pass 1. A mapped Cancel on Wingman is not swallowed | `say-lines-pass1.txt` |
| 7 | N1/N2: long readbacks are not cut at 10 s | DRIVING | **PASS.** The key-diagnostics readback ran **23.338 s** to `end`, and the host/installer readback ran 10.147 s to `end`. There is no `still speaking after … cut` anywhere | `speaker-audit.txt` (845.150 +23.338 s), `say-lines.txt` |
| 8 | SR-3: legacy incomplete mapping gets a repair notice | n/a | **NOT EXERCISED.** Seeding a legacy map needs `run-as` into the app's prefs, and the hub build is a non-debuggable release. Covered by the bytecode probe `repairNoticeHeard` and the JVM tests | n/a |
| 9 | R3: state readback during a call | n/a | **NOT EXERCISED.** No call was simulated in this run. Covered by the JVM and boundary receipts from round 1 | n/a |
| 10 | N5: offline note stopped by Home | DRIVING, sim networking off, native recording 882.2–888.9, car Home at 888.86, same app PID 5796 kept alive for more than 43 s | **PASS.** "Recording stopped. Checking audio before sending." at 889.5, then **"Not sent. Saved, will retry."** at 928.5. That is 39.6 s after Home, inside the roughly 35.5 s retry ladder plus the check time. The cue was audible at peak packet RMS 671. The original v0.2.16 silence was rig-induced: `pm clear` killed the app. After networking came back, the saved note was retried and "Sent to Holocene" was spoken at 937.4. That later send is recorded only as a fact; it is not offered as proof of offline delivery | `timeline.txt` 4425–5737, `speaker-audit.txt` |
| 11 | Speaker audit | `speech_overlap.py` over the whole second pass | **PASS when the offset is inferred; it was not measured.** 43 utterances and 2 recordings. Checks 1, 2, 3, 5 and 6 pass at every offset tried. Check 2 compares the app's speech queue with the app mic and OS capture on the device clock, needs no offset, and has 0 overlaps. Check 4 (speaker × mic, host tap) fails only at -400/-500 ms and at -1200 ms or below; all six pass from -600 to -1000 ms. The run used the -400 ms value carried over from v0.2.16 without measuring it. At -400 every cue's audio starts 0.65–0.9 s after its queue start, which points to a mis-set offset rather than real speaker-into-mic leakage. The one flagged span is the tail of the arming prompt, 884.534–884.818, against mic start 884.592. See N9 | `speaker-audit.txt`, `offset-sweep.txt` |
| 12 | No raw diagnostics in speech | all 130 speech lines | **PASS.** No spoken line contains `requiresDO`, `Host UX`, `scan=`, `src=0x` or an ISO timestamp. Those strings appear only in log lines | `say-lines.txt` |

## New findings

- **N8 (environment or Wingman; not a HOLOC-95 regression as far as can be shown):**
  - On the restarted sim, Wingman's boot `reconnect` returned `unavailable`. Its record action was therefore absent, and the F-Q3 device check could not run.
  - From the host, `/api/session-focus/sessions/<id>` through agent-pad.delo.sh answers 401 without the device secret, so the service is up.
  - Round 4 changed only the cancel-cue grace in `wingman.tsx`, not `reconnect`. The `wingman` browser suite (2) passed on this exact build.
  - Next step: read the Wingman request on the sim with the device auth to find out whether the saved session id or the auth was the problem. Tracked in `deferred-work.md`.
- **N9 (rig, not app):**
  - The speaker-audit clock offset was not measured. The runbook now says to measure `adb shell 'echo $EPOCHREALTIME'` against `date +%s.%N` at the start of every pass, and never to reuse an older value.

## Notes and gotchas

- The hub, not `adb install`, puts the build on the sim. Start the sim with no lease held and let the `mobile-deploy-hub-catchup` Candybar install it, or run `node tools/catchup/catchup.mjs android` in the hub checkout. Then take the lease.
- The resource lease is capped at 60 min, and a 90 min request is refused.
- Install in place and keep the installer. The `com.android.vending` attribution from the earlier simulated-trust install carries over.
- `pgrep -f qemu-system` matches the shell running it. Use `ps -eo pid,comm | grep qemu` to check whether the sim is running.

## Still unproven

- **AC7:** a genuine Play-installed drive while moving (HOLOC-91/MOBI-56). Simulated trust only.
- Real-car and real-hardware parity of the permission lifecycle. This simulator pauses the app without stopping it, and that has not been generalized.
- On the device: the F-Q3 Wingman capture, the SR-3 repair notice, R3 during a call, the SR-2 page-route attribution and the N4 play branch. All of them have executable regression coverage from the exact reviewed candidate (`parent-review-b893244.md`), and none failed.

Parked, with the sim stopped and the lease released. The worker unloaded the null sink and restored networking.
