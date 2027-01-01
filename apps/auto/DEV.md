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
| wheel-first default: hold MEDIA_PREVIOUS (repeat after 600 ms); NAVIGATE_PREVIOUS where delivered | Native spoken navigation menu (custom maps: see recovery rules below). Honda consumes F2; do not rely on it there. |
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

### Review-repair compatibility and privacy boundaries

Existing nonblank custom key maps are not replaced with defaults. Navigation is derived only from an
already mapped selection key: prefer Previous, otherwise Next. Previous with no explicit long action
opens navigation on hold. With no explicit MENU anywhere, an existing explicit long selection-key
binding is deferred to release for a shorter hold; a deliberate two-second hold opens navigation instead.
A Next-only map without a long binding keeps its immediate short selection; continuing to hold that same
mapped key for two seconds then opens navigation (after the one selection). Stored bindings are unchanged.
Removing MENU removes that explicit entry, not the derived escape. Fully unmapping a key really makes
it unmapped/PASS. All removal, Learn, text-save and reset persistence paths require an operation-complete map: menu entry
(explicit or legacy derived hold), a mapped selection route, Confirm/TOGGLE_RECORD and Cancel; they preserve the old map and speak the reason. Recovery guidance prefers mapped MEDIA_PREVIOUS, then another usable mapped Previous, before actual mapping-aware fallback. Honda VehicleInputService consumed F2 in the parent's rejected-debug check; an F2-only binding is conditional on host delivery, never a Honda promise. No reserved or arbitrary unmapped key is captured to manufacture navigation.
Native menu/page/learn transitions recompute the same navigation state; Wingman confirmations never
pretend to arm the Agent Pad mic.

Native recording protocol **v2** correlates start, cancellation, stop and completion with an attempt id.
A cancellation discards even a mic that started before its JS acknowledgement, then acknowledges closure.
The page keeps its attempt/input lock until that acknowledgement; stale acknowledgements/cancels cannot
change a newer capture. The five-minute native duration listener carries its original attempt through
host completion, delivering bytes and summary once; a queued/released recorder A cannot stop/deliver B.
Legacy start/cancelStart/stop cannot invalidate, stop or deliver a v2 attempt, but legacy cancelStart still
discards its own live-before-ack recorder. Permission dialogs remain owned by the original attempt until
Android answers, even after cancellation/teardown; an intervening start is refused with retry, never joined
to that old grant. Consent/denial resolves only the original request; neither implicitly records.
Updated Pad refuses native capture on an older/unsupported/incomplete v2 host rather than falling back to
uncorrelated recording. Parent delivery must pair the reviewed Pad and hub native candidate. This is a
coordinated source-delivery requirement, **not proof of installed parity**, and authorizes no manual install.

Explicit Android microphone grant and denial results share one policy across Activity, native note,
WebView and Wingman focus. `speaking()` means driving or spoken feedback enabled, not audio busy:
true permits a one-shot result cue; false suppresses speech while preserving visual and permission outcomes.
The existing arbiter queues a non-interrupting cue behind ongoing audio for at most 30 seconds, dropping it
on expiry, halt or microphone capture; stale results are cancelled on changed permission or newer result.
Browser follow-up failures are correlated by capture attempt, so unrelated failures retain their feedback.

The existing `/upload/operator` and `/upload/events` observer now has one shared owner for Pad and Wingman,
using the unchanged `callhold.ts` trust, fail-open and car-presence policy. Private focus/original/mention/
project/monitoring text and spoken action labels wait for boot observation and are not handed to playback
while held. Native queue admission carries exact policy transitions and is checked again between Say parts;
a new call or an expired exemption cuts/holds readback. A hang-up resumes under the same rules. The
restricted Wingman button is a generic bounded cue, never the private spoken label.

Readback parts preserve the exact text and word boundaries. The ten-second TTS hard stop is still a safety
bound, not evidence the part completed: watchdog/error/missing completion is **incomplete**, never permission
to advance over the unconfirmed suffix. The private Wingman request remains available via **Retry incomplete
readback**, even after other spoken menu selections. Public/native UI and privacy-policy readbacks use
the same confirmed-Done rule, stop on the unconfirmed part and report incomplete/retry; reselect their
original action to retry the full readback. The failure cue does not recursively retry itself. Only the
existing arming/readiness contract deliberately retains its cut-and-drain fallback so an unavailable TTS
engine does not silently remove the capture path. No speaking-rate constant is treated as a proof.
Compiled-framework-stub and browser tests establish these boundaries, not real Honda audio or Play trust.

### Microphone consent: restriction is not permission

Consent is **explicit-only**: startup, resume, denial and host changes never request RECORD_AUDIO. One
MicrophoneConsent instance is shared by Activity menu/diagnostics access, native note, Wingman focus and
WebView acquisition. It records asked/denied/pending and the original request owner. Cancellation does not
free an outstanding platform dialog for reuse; another surface gets a retry outcome until the original
answer. A denied request is retried only by a new explicit action with NO_SETUP absent. A grant is consent,
not Record. An old WebView page's answer is denied rather than attributed to its successor.

Readiness is read from Android on resume, restriction changes and at each capture boundary, not cached from a
previous grant. When setup is allowed and access is missing, the host offers Confirm or Cancel through the
wheel; Confirm opens the permission dialog only after checking the current grant and NO_SETUP again. Cancel
only dismisses the offer. A moving no-grant attempt is refused without recording or queueing and the offer is
made when NO_SETUP clears. Granting consent never starts any capture; retry Record explicitly. A dismissed
or answered offer is not repeated for the same condition. It becomes actionable only after confirmed completion
of its own speech, and is cancelled on input, pause, grant or restriction changes. Active capture retains its
Stop/Cancel path. Menu → Microphone access remains an explicit retry when the offer could not be heard.
“Wheel and speech alone” means wheel controls with spoken feedback, not speech-input recognition: a missing
microphone grant cannot be bypassed with a new app recognizer. Platform dialog accessibility depends on the car host.

A granted mic works in DRIVING, even with NO_SETUP. An explicit microphone-access action can request the
system consent dialog only when NO_SETUP is absent (also true for a permitted restricted host). Permission
grants do not silently start a new capture: explicitly retry. Denied/revoked permission is rechecked on each
attempt, and a cancelled/stale permission result cannot record into a different page. Acquire permission
explicitly before a NO_SETUP restriction, then use the same driving Record path. A fresh/revoked no-grant
moving host that forbids setup is **BLOCKED by the platform**, not a fixture pass and not a solved consent
bypass. Parent host acceptance must show earlier acquisition followed by actual moving capture, and retain
that blocked case separately.

### Answering an agent without a grant: the car's own assistant (HOLOC-97)

A moving driver without a microphone grant still cannot be asked for one and our app still records nothing. What they can
do is answer an agent that has just replied, through the car's assistant and its microphone:

1. An agent's reply to a memo this pad sent is over (played, skipped or passed). If RECORD_AUDIO is not granted and
   notifications are on, the app posts one messaging card for that agent: "Replied at 3:42 PM. Listen in Holocene Auto."
   It never holds the reply's text. The newest reply of an agent replaces its card; a card lasts 2 hours.
2. The driver presses the car's voice button and says "read my messages" (or taps Play on the card). The assistant reads
   the card, asks whether to reply, listens, reads the words back and sends them to the app only after a spoken yes.
   Cancel, no or silence sends nothing at all.
3. The app stores the words before the first send and posts them to `POST /api/auto-reply/memos` with the device
   credential. Retries send the same bytes under the same request id, for at most 15 minutes. An answer that cannot be
   sent shows "Your answer to X was not sent."
4. The watcher treats the words like a memo it has just transcribed. The agent's answer plays in the pad as usual.

Setup, once, while parked: Menu -> Car voice replies (asks for notifications; nothing else ever does), and "Read and
respond to vehicle notifications" in the car's Google Assistant settings. With the microphone granted there are no cards:
Record is the way to answer. This never starts a new conversation: first contact without a grant is HOLOC-117.

Code: `DriveReplies.kt` (the pure, durable record), `DriveReplyHost.kt` (cards, sending, the one-shot retry job). Both
card actions must carry `android.support.action.showsUserInterface=false`, or the car shows two plain buttons and Reply
arrives with no words.

### The parked pre-grant is gone (HOLOC-95 R5)

Before HOLOC-94 a parked, automotive cold start asked for RECORD_AUDIO by itself (the `askedMic` pre-grant in
`MainActivity.onResume`), so the first driving Record usually found the mic already granted. HOLOC-94 removed it on
purpose: a dialog nobody asked for is a consent surprise, and it re-prompted after a denial. Consent is now only ever the
answer to an explicit driver action (Record, "Microphone access and retry", a Wingman capture). Consequences for anyone
testing on a device or the sim:

- A fresh install has **no** RECORD_AUDIO grant until the first explicit Record or "Microphone access and retry" while
  parked. Moving with no grant is the platform-blocked NO_SETUP case: one spoken refusal, no dialog.
- `auto:dev --grant-mic` and `pm grant` still work for debug runs, but they hide that first-use path: do not use them for
  the first-use cases, and do not count a run that did as proof of it.
- A grant result may be spoken once under the immediate-only policy above; a grant never records.
- While the system dialog is open the Pad's 20 s start watchdog is suspended (up to a 120 s ceiling) by the host's
  `__hnCapturePermission(attempt, 'pending')` signal. The host still ends the attempt on the answer, on Cancel, on
  teardown and on a real background.

### Key mapping notes (HOLOC-95)

- **Implicit hold-to-MENU is deliberate (F-Q6).** A mapped Previous key (Next only when no Previous is mapped) opens
  navigation when held, with no MENU entry for it in the mapping text, and it does so whether or not another key is bound
  to MENU: with no long binding of its own, a hold of 600 ms resolves to MENU (in the stock defaults a 600 ms hold of
  DPAD_LEFT, Select prev with no long binding, opens the menu although F2 and a MEDIA_PREVIOUS hold are bound to MENU). A Next-only map keeps Next's immediate
  short press and opens the menu at a two-second hold. A navigation key that has its own long binding keeps that binding and
  gets the two-second MENU hold only while no key at all is bound to MENU. That is the wheel-first recovery route (the Honda
  delivers MEDIA_PREVIOUS, not F2) and the last spoken way back for a driver who removed every explicit MENU binding.
  Limiting it to explicit bindings would strand exactly that driver, so unit tests pin it
  (`Holoc95NativeTest.heldPreviousStillOpensNavigationWhenNoExplicitMenuBindingRemains`,
  `Holoc95NativeTest.heldNavigationKeyOpensMenuAtTheLongThresholdEvenWhenAnotherKeyIsBoundToMenu`).
- A stored mapping that cannot be operated (no entry, selection, Confirm or Cancel; saved by a build before the operation
  guard) loads as the defaults, is dropped from storage and is announced once when the screen is up.
- Reset removes the stored mapping instead of saving a copy of the defaults, so later default changes reach drivers who reset.
- A mapped Cancel on the Wingman tab goes back to the radio while nothing is open (the page reports `menu_state`; an
  older page that never reports keeps the old routing).

### Background during a live note, offline (HOLOC-95 N5)

The HOLOC-94 Honda check saw no spoken outcome after "Recording stopped. Checking audio before sending." when a note was
stopped by Home with the network off. It is **rig-induced, not a product defect**: the tester's `pm clear` killed the
app 32.7 s after the Home stop (logcat: `Force removing ActivityRecord ... app died, no saved state`), before the Pad's
offline retry ladder (0, 1.5, 4, 10, 20 s) reached its first terminal `queued` event at about 35.5 s. With the app alive the
ladder emits `queued` ("Not sent. Saved, will retry.") or `rejected`, which `DriveSpeech.forEvent` speaks. To exercise it,
leave the app running offline for 40 s after Home, then return; do not `pm clear` before the ladder ends.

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

## Native device credential (HOLOC-73/107)

All native private consumers (Wingman session-focus and the private agent-session digest) now use
`AutoNativeAccess.from(applicationContext).credentials` through their context-taking production factories.
They resolve on every request, including clients created before enrollment. An enrolled per-install
credential takes precedence. A genuinely absent enrollment permits the existing build-injected sideload
fallback (`holocene-auto`); damaged ciphertext, storage errors, an orphaned encryption key or an
unavailable/invalidated key fail closed, with **no** fallback. No credential enters WebView/JS.
Final request admission and custody transitions share an epoch/lease gate for **both** clients.
Transitions cancel admitted calls and discard their replies; already-dispatched bytes cannot be
recalled. A cancelled call never switches bearer or automatically retries.

The existing sideload build path is unchanged:

- `mise run auto:hub-apk` reads `op://DeLoSecrets/Holocene Auto digest device/secret` through op-router and passes
  `HOLOCENE_AUTO_DEVICE_ID=holocene-auto` and `HOLOCENE_AUTO_DEVICE_SECRET` to Gradle by environment, redacting the value
  from Gradle output like the signing password. `build.gradle.kts` turns them into `BuildConfig.DEVICE_ID/DEVICE_SECRET`.
- Unset (Play, CI, a plain `auto:dev`), live private reads stay off until enrollment succeeds. To carry the fallback in a debug install, export
  `HOLOCENE_AUTO_DEVICE_SECRET="$(op read 'op://DeLoSecrets/Holocene Auto digest device/secret')"` in that shell first.
- The server side is `JEV_DIGEST_DEVICES` on `jev-rollup serve` (loopback 8768), keyed by the same device id.

Native enrollment is a source-only controller seam, not a startup action or a JS API:
`AutoNativeAccess.from(applicationContext).enrollment`. Call `start()` and then deliberate `check()`
operations on a worker; read `state()` for safe native status/code. Operator approval happens separately
in the protected operator UI, never through a native operator token. There is no parked-mode gate.
Custody identity/intent survives process death and local expiry; `check()` reconciles with the server
before any redemption retry. `resetDamagedIdentity()` is an explicit native recovery operation, not a
startup fix: it refuses usable enrolled credentials and unresolved issuance, persists a fail-closed reset
marker, then rotates damaged local material. Previously enrolled installs do not regain legacy fallback
through reset. Native-only `recoveryHandles()` retains current/prior correlation ids for a future
authorized recovery surface; it contains no bearer and is never a JS API. Missing/corrupt custody
journals stay closed rather than erasing an unknown remote issuance. Lost confirm responses require
explicit pre-issuance reset because HOLOC-105 does not return the rotated challenge through status.
HOLOC-108 owns the visible/driving entry point. The production transport pins the existing Agent Pad HTTPS
origin; ingress and server issuance are **not** enabled or proven here. See
`HOLOC-107-native-enrollment.md` for the exact protocol, retry/recovery rules and verification boundary.

### Parent Honda findings S4–S7: source repairs, not acceptance

The parent report `evidence/holoc-94/honda-driving-check-candidate-8ddc454.md` describes rejected 8ddc454,
local Vite and a debug APK with **simulated installer attribution**, not genuine Play delivery or served
Pad parity. Its measured denial/re-prompt and routing/feedback defects informed these source changes:

- Native recovery cues are wheel-first. Default gestures were not changed; keyboard F2 remains usable
  only on hosts delivering it. No promise is made that Honda forwards F2.
- Explicit **Enable reply sound** answers once: native ready without a browser unlock requirement (not
  speaker proof), real-browser unlocked after awaited play, already ready, still locked, call-held or busy.
  Mount and automatic key-unlock attempts remain silent. No audio unlock/play is attempted during call,
  arming, capture or reply playback. Native status uses the existing pad-event/single-arbiter cue; busy
  feedback waits for the microphone to close instead of being recorded into the memo.
- Recent-key speech is a bounded route/key/press-or-release/action-or-refusal summary. Exact raw logs,
  parked inspection and upload remain unchanged. Host callbacks log exact masks/diagnostics but speak a
  concise restriction/availability cue; ordinary user outcomes are not blanket-suppressed.
- Deliberate menu/navigation cues replace only ordinary public UI in the same navigation group, then
  respect the existing speaker-tail drain. They never cut private readback, agent replies or arming safety.
- A blocked note's native permission owner speaks the authoritative NO_SETUP message. Its correlated
  failure is annotated as already announced; page error state and native input-lock release still occur,
  without a second failure cue. Other permission denials retain their normal feedback.

Compiled framework-stub checks and fresh built Chromium regressions cover these paths. Genuine Play,
actual Honda wheel/permission/speaker acceptance and served/hub-installed parity remain parent-owned,
UNPROVEN. Moving NO_SETUP without an earlier grant remains BLOCKED.

### Round-two lifecycle corrections (source candidate only)

Settings validation protects the whole spoken operation, not just menu entry: removing or overwriting
final Confirm, selection or Cancel is refused before persistence. MENU-only text is invalid. Default reset
uses the same validated path. Existing stored legacy maps are read without arbitrary remapping; no
unmapped/protected key is captured to invent missing actions.

Wingman Cancel closes and clears the shared navigator's executable selection, including capture Cancel.
The next Confirm when closed only reopens/announces the initial action; it does not execute stale Save,
amend, replace, end or an ordinary action. A subsequent deliberate confirmation/reselection is required.

A native permission overlay may temporarily pause the Activity without discarding its original consent
result. The host retains only the exact dispatched shared consent-request object, attempt, WebView and
page generation; a nativePending flag alone is insufficient. Result feedback is deferred until that
still-current page resumes, and always asks for an explicit retry—grant never opens the mic. Explicit
Cancel, page replacement, finishing/configuration departure, or true background onStop invalidates that
claim. Pending/arming starts are discarded on departure. Established live native/page notes retain their existing Stop & Send pause handoff, close the microphone, and never restart on resume.
These are executable source/fixture guarantees, not a physical Android dialog or genuine Play/Honda proof.
