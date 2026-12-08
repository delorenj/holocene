# Holocene Auto: the iteration loop

Edit Agent Pad (web) or the Kotlin host and see it on the Honda head-unit simulator
(`HOLOC_9_Honda_API33`, `emulator-5554`) in seconds. Run everything from the repo root.

## The 60-second loop

```bash
mise run auto:sim      # once: opens the simulator window (quick-boot, ~6s after the first run)
mise run pad:dev       # web edits: Vite HMR inside the app's WebView; Ctrl-C when done
mise run auto:dev      # Kotlin edits: build debug APK, install, restart the app (~5s)
mise run auto:dev --logs --grant-mic   # same, tail filtered logcat, skip the mic prompt
mise run pad:build     # ship Agent Pad: nginx serves apps/agent-pad/dist, so this IS production
mise run auto:sim:stop # quit the simulator (saves the quick-boot snapshot)
```

- `pad:dev` starts Vite on `127.0.0.1:5190` (`PAD_DEV_PORT` overrides), runs
  `adb reverse tcp:5190 tcp:5190`, and launches the debug app with the intent extra
  `sh.delo.holocene.extra.PAD_URL=http://localhost:5190/`. The tab bar shows a yellow
  `DEV http://localhost:5190/` marker while the dev URL is active; no marker means production.
  `/upload` is proxied to `https://agent-pad.delo.sh`, so recording and replies work end to end.
  Ctrl-C stops Vite and removes the reverse. Entry-file edits (`main.tsx`) trigger a full page
  reload; component edits hot-swap.
- `auto:dev` always relaunches without the extra, so it returns the app to production Agent Pad.
- `auto:sim --headless` adds `-no-window` for unattended runs.

## DevTools

Open `chrome://inspect/#devices` on the host and inspect the Agent Pad WebView
(`webview_devtools_remote_<pid>`). Remote debugging is enabled only in debuggable builds.

## Microphone

The emulator starts with host mic passthrough OFF (the guest records flat dither until it is
turned on). `auto:sim` runs `adb -s emulator-5554 emu avd hostmicon` after boot, and the AVD has
`hw.audioInput=yes`. Toggle by hand with `emu avd hostmicoff` / `hostmicon`. Verified by the diagnostic mic probe: RMS ~5
off, RMS 25-70 with room noise on. Headless runs leave it off.

### Is the sim mic alive? `auto:sim:mic-check`

```bash
mise run auto:sim:mic-check   # runs the in-app mic probe + inspects the host's qemu capture streams
# OK (rms 142.7 peak 707)
# SILENT (rms 2.0 peak 2): emulator audio stream stuck (1 corked qemu stream) -> run mise run auto:sim:stop && mise run auto:sim
```

Pad state that must survive a restart lives natively (`PadPrefs`, `HoloceneNative.getPref/setPref`), not in the WebView's
localStorage: that is empty after every cold start of the app (ignition, `am force-stop`), which used to make the pad replay
the newest replies and re-publish `audio.memo.played` after each restart. Today that is only the last-played-reply marker.
`auto:sim` runs it after a cold boot and warns (`SIM_MIC_CHECK=0` skips, headless skips). It takes about 10 s.
Verdicts: `OK`; `SILENT ... stream stuck` (restart the sim); `SILENT ... passthrough is off` (the check
turns `hostmicon` on and retries once by itself); `SILENT ... host default microphone is muted`;
`SILENT ... live but delivers silence` (wrong default source / unplugged mic).
Silent means the probe's peak stayed under -60 dBFS, the same line Agent Pad and the inbox watcher use.
`SILENT ... emulator could not reach PulseAudio` / `... runs headless` means the emulator was started from a shell without the
desktop's environment (an agent shell: no `XDG_RUNTIME_DIR`, no X cookie, so it falls back to `qemu-system-x86_64-headless`):
the guest mic is exact zeros, there is no qemu stream and `hostmicon` changes nothing. Start it with `mise run auto:sim`
(it finds the Mutter X cookie itself) from a normal shell.

**Never kill the capture stream from under the emulator.** Re-routing the qemu source-output to a virtual source with
`pactl move-source-output` and then `pactl unload-module` the virtual sink (and gRPC `injectAudio`, which has crashed the
emulator twice) leave every later capture stream CORKED. Plain use (record, probe, `mic-check` over and over) stays healthy.
A repeatable way to feed speech without gRPC: `pactl load-module module-null-sink sink_name=holo_testmic`, start the
recording, `pactl move-source-output <qemu id> holo_testmic.monitor`, `paplay --device=holo_testmic utt.wav`, stop; then
restart the sim (`auto:sim:stop && auto:sim`) before trusting the mic again. The qemu stream lives as long as the emulator
(corked between recordings), so it can stay on the null sink for a whole session; to undo it without a restart, move it
back FIRST (`pactl move-source-output <qemu id> "$(pactl get-default-source)"`), then unload the sink: `mic-check` was OK
right after (2026-10-20, ttfr.md round 2). gRPC `injectAudio` wedged and crashed the emulator a third time under host load
(load avg ~23); the paplay route (`ttfr/round2/drive_memo_pa.py`) carried every round-2 memo without a hitch.

## Injecting a known utterance (end-to-end proof)

The emulator opens a loopback gRPC bridge (`-grpc 8554 -grpc-use-token`). The injector needs
protobuf >= 7.35 (the generated stubs require it), which the mise pythons lack, so run it with uv:

```bash
python3 tools/make_known_utterance.py --out /tmp/utt.wav --voice kal16 --phrase "Holocene pipeline test. Please reply with words pipeline check received."
# in the app: tap a tile, tap Record, then
uv run --no-project --with "protobuf>=7.35" --with grpcio python tools/emulator_audio.py inject --port 8554 --wav /tmp/utt.wav --lead-ms 500 --tail-ms 1500
# tap Stop & Send, then: mise run memo:trace latest
```

The utterance must be under 5 s (a longer one is refused). If the emulator process hangs at boot with
`Unable to connect to adb daemon on port: 5037` in `~/.local/state/holocene-auto/emulator.log`, run
`adb start-server`, kill the stuck `qemu-system-x86_64`, and `mise run auto:sim` again.

## Driving mode and the steering wheel

> **Core requirement: nothing is parked-only** (pillar `nothing-parked-only`). Replace the
> restricted modality, not the feature. Candidate implementation/evidence: `evidence/holoc-94/`.
> Source/browser/JVM checks are not moving-Honda or installed-native acceptance.

`CarHost` supplies `HostUx`; an automotive device whose host is unknown, unavailable or disconnected remains
DRIVING, including when its optional car library cannot load. A mode change never forces Agent Pad, reloads
Wingman, changes the selected identity or retargets a live capture. Text/transcriptions and editors are hidden
under NO_TEXT/NO_KEYBOARD; the driving Wingman view exposes one bounded action label. NO_VIDEO suppresses
all motion, including thinking cues. Genuine `maxItems` and `maxLabel` bounds remain authoritative; the spoken
cursor can reach entries outside a visual list cap without displaying extra items.

### Driving input sequences (native and hosted)

| Input | Operation |
| --- | --- |
| hold MEDIA_PREVIOUS / NAVIGATE_PREVIOUS (repeat after 600 ms), or F2 | Native spoken navigation menu |
| short previous/next or rotary | Select agent, or choose an action in the open spoken menu |
| play/pause, Enter, centre, F7, etc. | Start/stop note, or confirm the selected menu action |
| hold play/pause / headset, Stop or Escape during capture/flow | Cancel; discard an active capture |
| Native menu → Agent Pad / Wingman / Diagnostics → confirm | Switch surface after capture is stopped/cancelled |
| Native menu → Current page actions → confirm | Hosted Pad actions or Wingman's editor/actions |

Native menu: previous/next chooses, confirm applies, Cancel exits. Wingman always uses its spoken action
cursor. Record focus, stop, read back the verbatim draft, choose projects explicitly in priority order, then
Save. Amend/replace/end open a frozen-revision editor; each mutation requires its own confirmation. An
unresolved project mention has its own Record/readback/Add actions; speech never guesses a project ID.
Cancel discards capture or editing, and a late result from a cancelled capture is ignored. Pending-save
recovery still re-reads and reuses the retained UUID and exact draft; no silent mutation retries.

Diagnostics uses the same spoken menu for host/installer/restrictions, key inspection, binding readback,
Learn/rebind (press or hold), remove binding, reset, optional feedback and MediaSession toggles, key-log
upload, fixture/preview readback, mic/ASR probes, cancellation and privacy readback. Learn first captures a
candidate key, then asks for confirmation or cancellation before changing its binding. Escape cancels the
learning step. Reserved host keys are never learned/swallowed; unmapped keys still pass through. Key
inspection speaks the route, code and mapping without executing the inspected mapped action. The ordinary
parked visual inspector and mapping editor remain available. **MediaSession OFF does not disable the
activity input route**; the optional session is held in front on all three surfaces and released on pause.

Pad page actions include All agents, Replay summary (same selected agent/session/digest and assigned voice),
Record, Cancel, interface-state readback, reply sound unlock, future reply scope (`mine` / `all`, the existing
query preference), and send/discard of a silent note retained before a mode change. Capture target is still
snapshotted at Record; neither a ranking update nor mode change can turn A's recording into B's.

Native replies use the existing assistant-usage player and speech arbiter, not an independent WebView player.
Browser audio unlock can be retried by a real navigation key (F2 opens page actions in a normal browser) while
the driving layout is active. The unlock clip's media events are isolated from actual reply receipts. Opening
cues finish before the microphone opens; stop says audio is being checked, not that an agent has accepted it.
Send/queue/reject/silence/cancel outcomes replace hidden notices. Optional routine feedback can be toggled;
explicit menu readback and essential driving outcomes remain available. No reply voices are assigned here.
Call/privacy holds, selected-agent summary validation, claim/ledger ownership and the one speech arbiter remain.

### Microphone consent: restriction is not permission

A granted mic works in DRIVING, even with NO_SETUP. An explicit microphone-access action can request the
system consent dialog only when NO_SETUP is absent (also true for a permitted restricted host). Permission
grants do not silently start a new capture: explicitly retry. Denied/revoked permission is rechecked on each
attempt, and a cancelled/stale permission result cannot record into a different page. Acquire permission
explicitly before a NO_SETUP restriction, then use the same driving Record path. A fresh/revoked no-grant
moving host that forbids setup is **BLOCKED by the platform**, not a fixture pass and not a solved consent
bypass. Parent host acceptance must show earlier acquisition followed by actual moving capture, and retain
that blocked case separately.

### Distribution and the Honda sideload gate (separate from feature paths)

The existing `distractionOptimized` declaration remains unchanged. The Honda image has been observed to
replace sideloaded builds with “Unavailable, for your safety” while moving; the installer/source badge and
host diagnostics distinguish that platform launch limitation from a missing application driving path.
This candidate did not install or exercise the shared rig, so current moving launch is **UNPROVEN** here.

An `adb install -i com.android.vending` attribution is **simulated installer metadata**, not a genuine Play
install, Play trust, policy acceptance, or proof the moving OS permits launch. Do not use it as AC7 evidence.
Use a genuinely Play-delivered candidate through the approved mobile-deploy-hub delivery process, record its
version/build/installer and actual restrictions, then exercise each audit row with wheel/rotary/speech and
capture the audible outcome. No wider track release is authorized by HOLOC-94.

Do **not** unconditionally remove `distractionOptimized` for a wider release: that removes the launch
capability rather than providing a compliant driving product. A wider distribution strategy must establish
an eligible automotive category/surface and satisfy its applicable distraction-optimization review and
current Play requirements while preserving every driving counterpart. Keep the current controlled lane
until that eligibility and policy approval are evidenced. This document claims neither wider-track
eligibility nor policy approval, and authorizes no installer/security workaround.

## What is debug-only

Everything above the production policy is gated on `FLAG_DEBUGGABLE`, never on a build constant:

- `PAD_URL` is honored only for `http://localhost:<port>/` or `http://127.0.0.1:<port>/`
  (`AgentPadPolicy.devPadUrlOrNull`), is never persisted, and only that one extra origin is allowed
  for navigation and audio grants. Release builds ignore the extra.
- Cleartext to `localhost`/`127.0.0.1` comes from `app/src/debug/` only; the release manifest is untouched.
- `WebView.setWebContentsDebuggingEnabled(true)`.

## Did the car talk over itself or into a recording? (speaker-level audit)

The speech queue (logcat `HoloceneSpeech`) and the platform logs only say what was *started* and *ended*; the output
path is ~0.3 s long, so they can show zero overlaps while the speakers overlap (the START beep used to sound 0.2 s
into every note). Record what the sim actually plays, then audit:

```bash
adb -s emulator-5554 logcat -v epoch > /tmp/logcat.txt &                     # during the test
uv run --no-project --with "protobuf>=7.35" --with grpcio python apps/auto/tools/sim_audio_tap.py --seconds 1800 --out /tmp/tap &
# offset: device clock minus host clock (adb shell 'echo $EPOCHREALTIME' vs date +%s.%N; the sim ran -1293 ms)
python3 apps/auto/tools/speech_overlap.py --logcat /tmp/logcat.txt --tap /tmp/tap.jsonl --offset-ms -1293 --from <T> --to <T>
```

Six checks: queue x queue, queue x recording (app mic and the OS's active capture), HAL mix x capture, speaker output
x open mic, unowned sound, a sound running into the next. (The Honda HAL mixes the assistant source on FOCUS: the
exclusive focus a note holds, `RecordingFocus`, opens an empty mix for the whole recording, so the HAL check counts a
mix only while one of the app's playback focus holders has focus. Capture the logcat unfiltered.) Worked example and numbers:
`_bmad-output/implementation-artifacts/agent-pad-auto/ttfr.md`. The emulator's AudioTrack presentation timestamps run
65-263 ms ahead of its speakers (host audio path), which is why the mic settles 300 ms after the prompt on the emulator
and 150 ms on hardware (`SpeechTail`).

## Pitfalls

- `empty_transcript` / `silent_audio` on a sim memo = stuck PulseAudio capture (qemu's source output stays
  `Corked: yes`, emulator log: `pulseaudio: pa_simple_read failed / Bad state`), so the guest mic records dither
  only, even with `hostmicon`. Confirm with `mise run auto:sim:mic-check`; fix with
  `mise run auto:sim:stop && mise run auto:sim`. Agent Pad now shows a live level meter while recording and
  holds a silent recording while parked (with a send-anyway counterpart), and while driving uploads reported silence
  as an explicit advisory for server validation. The spoken result never calls an unaccepted note sent.
- Always `adb -s emulator-5554`. A physical phone is usually on adb too; bare `adb` commands are
  ambiguous or hit the wrong device. `auto:dev` and `pad:dev` honor `ANDROID_SERIAL` but default to the simulator and refuse any non-`emulator-*` serial unless `ALLOW_PHYSICAL_DEVICE=1`; `auto:sim`/`auto:sim:stop` always target `emulator-5554`.
- `pad:dev` refuses to run unless the installed app is a debuggable build (release builds ignore the dev URL); `auto:dev` installs one.
- The app runs as Android user 10 (`am start --user 10`), not 0. The scripts read `am get-current-user`.
- Port 5173 is often taken by other projects' Vite servers, hence 5190.
- Honda "Connect the Device" dialog: tap Cancel (or tick "Do not show this again"). It covers the app after boot.
- The first mic use prompts for permission once; `auto:dev --grant-mic` pre-grants it.
- The emulator log is `${XDG_STATE_HOME:-~/.local/state}/holocene-auto/emulator.log`.
- Image acting weird (stale snapshot, wrong user state): `mise run auto:sim:stop`, then start it once by
  hand with `-wipe-data` (`~/Android/Sdk/emulator/emulator -avd HOLOC_9_Honda_API33 -port 5554 -wipe-data`),
  then use `auto:sim` again. This erases app data and the saved snapshot.
- On the Wayland desktop the emulator runs through XWayland (`QT_QPA_PLATFORM=xcb`); the script finds
  Mutter's Xauthority cookie itself when launched from a shell without it.
- Do not change `versionCode`/`versionName` for dev work. Holocene Auto versions ship only through mobile-deploy-hub: `mise run deploy` (dry run), then `mise run deploy --dry-run false` (real), or `mise run ship` for the coordinated front door. Never bump, tag, publish or install a release by hand. `mise run auto:hub-apk` exports a signed APK only; the former `auto:release-bundle`/AAB entry point is retired. Web/API deployment is separate: `mise run deploy:web-api`, `deploy:api`, or `deploy:web`.

## Native device credential (HOLOC-73)

The native host carries one per-device credential (`DeviceCredential`, device id `holocene-auto`) for any native-host
consumer of a private Holocene endpoint. The agent-session digest read (`PadDigestClient.production()`, against the Agent
Pad origin) is the first consumer; the Wingman session-focus routes of HOLOC-36 are next. It is injected at build time and
is never committed or handed to the WebView/JS:

- `mise run auto:hub-apk` reads `op://DeLoSecrets/Holocene Auto digest device/secret` through op-router and passes
  `HOLOCENE_AUTO_DEVICE_ID=holocene-auto` and `HOLOCENE_AUTO_DEVICE_SECRET` to Gradle by environment, redacting the value
  from Gradle output like the signing password. `build.gradle.kts` turns them into `BuildConfig.DEVICE_ID/DEVICE_SECRET`.
- Unset (CI, a plain `auto:dev`), both fields are empty and live reads stay off. To carry it in a debug install, export
  `HOLOCENE_AUTO_DEVICE_SECRET="$(op read 'op://DeLoSecrets/Holocene Auto digest device/secret')"` in that shell first.
- The server side is `JEV_DIGEST_DEVICES` on `jev-rollup serve` (loopback 8768), keyed by the same device id.
