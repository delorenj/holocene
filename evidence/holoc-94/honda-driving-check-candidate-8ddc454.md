# HOLOC-94: Honda simulator driving check of pre-review candidate `8ddc454` (2026-12-07)

**Labels you must keep attached to every claim below:**

- **Pre-review candidate.** This is branch `holoc-94-driving-paths` at `8ddc454`, which the independent spec and quality
  reviews sent back for repair. It is not the landed build.
- **Debug build, simulated Play trust.** APK sha256 `34ff0caf…3b8ba0`, 0.2.15 (code 17), DEBUGGABLE. It was installed with
  `adb install --user 10 -r -i com.android.vending`. The installer of record is `com.android.vending`, but this is
  **not** a Play-delivered install. AC7 still needs a genuine Play internal-track install.
- **The pad came from the candidate source** (served locally by vite dev through `adb reverse tcp:5190`), not from `agent-pad.delo.sh`.

Rig: AVD `HOLOC_9_Honda_API33` (IVI-SYSTEM, user 10), cold boot (`SIM_COLD=1 mise run auto:sim`, because the quick-boot
snapshot segfaulted), and `auto:sim:mic-check` OK (rms 526.8). Hub lease on `res-holocene-auto` was taken and then released.
Car state and input went through `apps/auto/tools/sim_drive.sh` and `cmd car_service inject-key` (the car route, not `adbkey`).
While moving: UxR mask 511, DO=true, and Holocene MainActivity stayed the top resumed activity.

## Results while driving

| Check | Input | Outcome | Proof |
|---|---|---|---|
| Cold launch while driving | launch with the car moving | App stays in front (no ActivityBlockingActivity) | `sim-8ddc454/01-cold-driving.png` |
| Spoken menu | hold previous (`inject-key -t 1300 88`) | "Agent Pad. Previous or next to choose, confirm to apply, Cancel to leave."; next steps through Wingman, Diagnostics, Current page actions, Microphone access and retry | `02-menu.png`, `say-lines.log` |
| Wingman | menu → Wingman → confirm | Reached. Actions spoken: Read focus and priorities back, Record focus draft, Add project 33GOD, Add project AmysErrands. Readback: "Focus empty. . Not saved." | `04-wingman-driving.png` |
| Diagnostics | menu → Diagnostics | Item list spoken. MediaSession toggled off ("Media session off. Activity navigation remains available."; dumpsys `active=false`). Spoken key inspection works with the session off | `05-diagnostics-driving.png` |
| Mic never asked | Record | Native: "Microphone not granted. The host forbids permission setup now…". Then the pad adds "Use the microphone access action and retry." This is the BLOCKED platform case | `03-mic-driving-never-asked.png` |
| Mic revoked (`pm revoke`) | relaunch, Record | Same blocked message; the app stays in front | `say-lines.log` |
| Mic granted | Record → hold play/pause | "Recording for Holocene." plays before the mic opens. Hold-cancel says "Cancelled." and releases the mic. Nothing was sent | `say-lines.log` |
| Page actions | menu → Current page actions | Record, Cancel capture, All agents, Replay summary, Read selected agent and delivery state, Enable reply sound, Set reply scope mine/all | `say-lines.log` |
| HOLOC-51 regression | Replay selected session summary | About 8 s of speaker output while driving | audio tap |
| HOLOC-90 regression | tap tiles right after a live reorder | 2 of 2 valid taps requested the tapped agent: Tolt → `tolt-pm`, George Carlin → `james-brennan-pm` (pad-digest hop, tcpdump :8769) | `tap-montage.png`, `digest-taps.txt` |
| Speaker audit | `speech_overlap.py` over `sim_audio_tap.py` | **Zero overlaps.** 113 utterances, 2 app recordings, 2 OS capture windows and 113 HAL mix windows; all 6 checks pass | tap output (not committed, 17 MB wav) |

## Findings (routed to the HOLOC-94 repair round; none was in either review)

1. **Defect: denying the mic request makes the app ask again at once, and that dialog strands the driver.**
   `MainActivity.hasMicPermission()` requests RECORD_AUDIO on the explicit path but never sets `askedMic`. When the driver
   denies, `onResume` sees `!askedMic && !granted` and requests again. In the log, the re-request starts 22 ms after the
   "denied" cue (`sim-8ddc454/mic-deny-rerequest.log`). The second dialog then stayed up after the car started moving
   and covered the app (`07-after-deny-driving.png`). Rotary and DPAD sent through the car route did not operate it,
   so every spoken control was out of reach until someone touched the screen. The "Microphone permission requested…"
   cue was halted on pause and never heard. Fix: an explicit request has to count as asked. A denial must never
   produce a new request that the driver did not make.
2. **F2 never reaches the app on the Honda.** Honda VehicleInputService consumes it. The audit's route N names F2,
   and the cue "Binding removed. Other bindings unchanged. F2 opens navigation." promises it. On this car, only hold
   previous opens the menu. This compounds spec finding 1 (an old custom mapping has no MENU).
3. **"Enable reply sound" (page action) is silent.** It gives no spoken confirmation and plays nothing on the speaker.
4. **Nits:**
   - "Read recent full key diagnostics" reads raw log lines aloud, including ISO timestamps and `scan=0 src=0x0`.
   - A raw `Host UX requiresDO=true, mask=511; unrestricted=false` string is spoken when the host changes.
   - The menu-open announcement is dropped as "superseded" while an earlier cue is still playing.
   - The native blocked-mic message and the pad's failure cue both play, so one press gives the driver two messages.

## Not exercised

- **Cold-start reply audio with a real incoming reply.** This needs a real memo, which has side effects. The browser
  `cold-audio` suite covers the race fix, but native audible playback of a reply is unproven.
- **A genuine Play-installed install while moving.** Simulated trust only (see the top of this file).

## End state

The debug build is uninstalled and the simulator has no Holocene app. To install the debug build, the hub's 0.2.15
release had to be removed; the next hub deploy reinstalls the app. The simulator is stopped (a fresh snapshot was saved),
the lease is released, and the verify worktree is removed.
