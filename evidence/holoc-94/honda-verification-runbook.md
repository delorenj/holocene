# HOLOC-94 Honda driving verification runbook (parent-owned, prepared 2026-12-07)

Prepared while the worker builds the candidate, from the PM's rig assessment
(`~/.hermes/profiles/holocene-pm/cache/scratch/holoc94-rig-assessment.md`) and a fresh check. It runs only after
the candidate passes independent spec and quality review and lands. It never touches the worker's worktree.

## State at preparation (2026-12-08 00:15Z)

- Honda AVD `HOLOC_9_Honda_API33` is off; `res-holocene-auto` is free with no waiters (`hub-device status --json`).
- Hub `latest.json`: Holocene Auto 0.2.15 (code 17), signer `90d276cb…`, last installed 2026-12-05.
- Served pad: `agent-pad.delo.sh` serves `assets/index-CDuxj9ap.js` (file written 2026-12-05 14:35 EST, the reviewed
  HOLOC-90 hash; it replaced the 14:29 `index-wLk1d4eZ.js` build of the same source). This is pre-HOLOC-94.
- My private adb server on port 5039 (from HOLOC-90) is stopped. Use the hub's server: `adb -P 5037 -s emulator-5554`.

## 1. Delivery (after both reviews pass, from clean main)

- Pad change: `mise run pad:build`; record the served JS name and SHA-256
  (`curl -s https://agent-pad.delo.sh/ | grep -o 'assets/index-[^"]*\.js'`). If its hash differs from the reviewed
  build, run the reviewed browser suites against the served bytes (`PAD_TEST_DIST=apps/agent-pad/dist`), as in HOLOC-90.
- Native change: `mise run deploy` (dry run), then `mise run deploy --dry-run false`; watch the run; read
  `https://s3.delo.sh/builds/holocene-auto/latest.json` for version, code, signer and device status. If the simulator
  is off, the receipt says `pending`. The hub catch-up installs the build later (see "Install route" below).

## 2. Rig

```bash
hub-device status --json                       # res-holocene-auto free, no reservation
hub-device lease --match holocene-auto --for 45m --why 'HOLOC-94 Honda driving proof' --no-connect --json
# export HUB_LEASE_ID from the result; the deploy target caps leases at 60m, never hold across a hub deploy
mise run auto:sim                              # visible window, mic passthrough on (not --headless)
mise run auto:sim:mic-check                    # must print OK before any audio claim
A(){ adb -P 5037 -s emulator-5554 "$@"; }
A emu avd name; A shell am get-current-user    # HOLOC_9_Honda_API33, 10
A shell dumpsys package io.automaticai.holocene | grep -E "versionName|versionCode|installerPackageName"
```

### Install route (updated 2026-12-09, HOLOC-95)

The release build reaches the sim **only through the hub**. Never `adb install` a release APK by hand, and never
uninstall or `pm clear` the app (mobile-devex policy; the v0.2.16 run's hand `adb install -i` broke this).

1. Start the sim (`mise run auto:sim`) **without** holding a lease. A pending build in `latest.json`
   (`android.device.status: pending`, "not on adb port 5037") is installed in place, with sha and signer checks, by
   the `mobile-deploy-hub-catchup` Candybar (every 2 min). To install it now, run
   `cd ~/code/mobile-deploy-hub && node tools/catchup/catchup.mjs android`. It takes the `res-holocene-auto` lock
   itself and waits while anyone holds a lease.
2. Wait until `latest.json` reads `installed`. Then run `adb pull` on the installed base.apk and check its sha256 and
   its `apksigner` cert against `latest.json`. Read back `dumpsys package`.
3. Take the lease only after that. The cap is 60 min: a longer request is refused.

Install trust: a hub sideload is blocked while moving ("SIDELOAD: blocked while driving"). Driving proof needs
`installerPackageName=com.android.vending`. An in-place hub install keeps the installer that is already recorded.
If the installer is not already vending, run `A shell pm set-installer io.automaticai.holocene com.android.vending`;
do not reinstall. Either way the trust is **simulated** and the evidence must say so.

First-use mic cases: never pre-grant RECORD_AUDIO. Reset to "never asked" with
`A shell pm revoke --user 10 io.automaticai.holocene android.permission.RECORD_AUDIO` followed by
`A shell pm clear-permission-flags --user 10 io.automaticai.holocene android.permission.RECORD_AUDIO user-set user-fixed`.
Never reset it by uninstalling or clearing data. A simulator's runtime permission is routine test state.

Quiet audio: route the emulator's output to a dedicated PulseAudio null sink and tap that sink's monitor. Do not
change the default sink for other apps, and unload the sink at the end.

Speaker audit: measure the clock offset at the start of every pass, as device minus host:
`A shell 'echo $EPOCHREALTIME'` against `date +%s.%N`. Never reuse an older value. HOLOC-95 reused -400 ms and got a
false check-4 overlap (`evidence/holoc-95/sim-0.2.17/offset-sweep.txt`). `pgrep -f qemu` matches its own shell, so
use `ps -eo pid,comm | grep qemu` to see whether the sim is up.

## 3. Driving checks (each: car state, input route, what the screen did, what the speaker said)

Car state and input go through `apps/auto/tools/sim_drive.sh` (`drive`, `park`, `status`, `key next|prev|playpause`,
`hwkey playpause`, `rotary N`). `adbkey` skips the car route and is not wheel proof. After `drive`, `status` must show
DRIVING with restrictions active and Holocene's MainActivity still the top resumed activity.

| Feature (HOLOC-94 item) | Driving check |
|---|---|
| Wingman tab / tab bar | reach Wingman with wheel or rotary keys while driving; record, hear the readback, pick a project without typing |
| Diagnostics | reach it while driving; key inspector and "Learn" binding usable with wheel keys and spoken prompts; drive feedback and MediaSession switches reachable |
| Microphone permission | four cases while driving: granted, never asked, denied, revoked. Record what the driver hears and whether recording works. If the OS forbids the dialog under NO_SETUP, record the platform limit and the app's alternative |
| Reply audio unlock | cold start in driving: a reply plays aloud with no parked-only unlock step |
| Silent-hold notice / mic meter | spoken feedback tells the driver what the hidden visuals told a parked driver |
| Regression: HOLOC-90 | taps right after a live reorder still request the tapped agent (tcpdump port 8769) |
| Regression: HOLOC-51 | selected-agent digest and Replay summary still play, no speech overlap |

Audio proof: `adb logcat -v epoch` for `HoloceneSpeech`, plus `apps/auto/tools/sim_audio_tap.py` and
`speech_overlap.py` (DEV.md). A screenshot or a logcat "say" line alone is not audible proof.

## 4. Close-out

Return the simulator to park, end any test recording, `hub-device release "$HUB_LEASE_ID" --resource res-holocene-auto`.
Write `evidence/holoc-94/honda-driving-check.md` with the table filled in, commit and push, then close HOLOC-94.
