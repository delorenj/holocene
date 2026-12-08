# HOLOC-94 repaired-source verification

**Supersedes the rejected candidate and intermediate repair-pass CHECKS.** Rejected checkpoint
`8ddc454332f2baf8fb143e23d9ec74b85f2a405b` was committed/pushed on base
`1b40f4a7f6305382f1765a1130cd59af2d00fe37`. Both are preserved on `holoc-94-driving-paths`.
The repair checkpoint is the commit containing this document; resolve its exact SHA with
`git rev-parse HEAD` in the isolated worktree. Second independent exact-candidate SPEC/QUALITY
review is required before parent-owned landing/delivery. The supervisor repeated every gate below
against the final source before making the explicit scoped branch checkpoint.

## Actual final checks — 2026-12-07 local

| Check | Final result |
|---|---|
| `heavy apps/auto/gradlew -p apps/auto testDebugUnitTest lintDebug assembleDebug --max-workers=1` (scratch settings below) | PASS; **256 tests**, 0 failures/errors/skips in **30 Gradle XML suites**; lint/debug assembly successful |
| `heavy python3 apps/auto/tools/check_review_boundaries.py` | PASS; **eleven actual-bytecode receipts**, below |
| `node --test --experimental-strip-types --test-isolation=none apps/agent-pad/src/*.test.ts` | PASS; **152 tests**, 0 failures/skips; inherited assertions retained |
| `apps/agent-pad/node_modules/.bin/tsc -p apps/agent-pad/tsconfig.json --noEmit` | PASS |
| `pnpm --filter @holocene/api typecheck` | PASS |
| `pnpm --filter @holocene/web typecheck` | PASS |
| Programmatic isolated Vite build with `configLoader: "runner"`, fresh `build.outDir` | PASS; Vite 8.4.1; outDir `cache/scratch/holoc94-repairs/pad-dist-honda-repairs`; no pad:build/deployment |
| `driving.browser.mjs` | PASS; driving/unknown Wingman and Pad strategy checks |
| `cold-audio.browser.mjs` | PASS; inherited real browser autoplay/native fixture paths plus four explicit sound-outcome groups (success/failure/held/busy, including already-ready); real play receipt precedes success |
| `focus.browser.mjs` | PASS; identity/session/digest freshness and frozen recording target |
| `wingman.browser.mjs` | PASS; parked editor, ETag/412, expiry/outage, pending-create identity/reconfirmation |
| `tile-stability.browser.mjs` | PASS; held pointer/cap/membership/recording-target invariants |
| `activity.browser.mjs` | PASS; caps, mode changes, NO_TEXT/VIDEO, activity clearing |
| `review-repairs.browser.mjs` | PASS; **fourteen adversarial groups**: native ready/held/mount silence and one blocked message; three unsupported native variants; matching bounded duration; three cancellation phases; restricted private labels/retry; shared call boot/mid-read/exemption expiry; surface switch; browser private-speech holds |
| `git diff --check` | PASS before scoped staging/commit; no generated build output included |

### Actual compiled-native boundary receipts

Runner compiles the tracked `ReviewBoundaryProbe.java` against the **candidate Kotlin bytecode**, SDK
android-35 and cached Kotlin stdlib 2.1.20. Narrow framework stubs supply clocks, Handler dispatch/timers,
Activity consent effects, WebView output, MediaRecorder IO/resources, focus and TTS effects. Synthetic
objects are constructed with reflection/Unsafe. Product logic is not replaced. This is **not Android
instrumentation, actual recorded audio, Honda input/HAL/speaker/ASR, or installer proof**.

1. Actual NativeBridge.cancelCapture discards permission-pending, arming and live-before-JS-ack attempts;
   NativeRecorder discards resources and speech focus; stale cancel cannot affect a newer capture.
2. Actual MainActivity.perform/executeAction menu Cancel and page handoff preserve Wingman/Pad navigation
   through window- and session-shaped real DriveControls input; no invented arming, real lock preserved.
3. Actual private SpeechHost/DriveFeedback slow-TTS watchdog hard-cuts, reports incomplete, never advances
   unconfirmed suffix or reports ended; exact text is preserved in parts/retry.
4. Actual public **MainActivity.sayAction policy-readback** -> SpeechHost/DriveFeedback does the same,
   including truthful bounded incomplete/retry cue. Ordinary cues are not exempt from confirmation.
5. Actual SpeechHost.arm keeps deliberate readiness fallback only: hard-cut stuck TTS first, wait the
   existing speaker tail, then call readiness. The capture path was not silently removed.
6. Actual SpeechHost/DriveFeedback/arbiter per-part deadline admission prevents a private next part after
   exemption expiry, holds and resumes the exact full request; no request-time-only predicate substitute.
7. Actual NativeRecorder max-duration listener -> actual host callback closure completes matching B bytes,
   summary and state once. Queued/released A after cancel/B cannot stop/deliver B; cancelled A is not sent.
8. Actual legacy startFor/cancelStart/stop cannot mutate v2 arming/live owner/token/mic. Legacy own live
   before acknowledgement cancellation discards safely. Actual beginCapture/requestPermissions/result
   owner tests cover A cancel/B refusal/old grant/C explicit retry, duplicate stale result, denial, consent
   not Record and NO_SETUP. No outstanding-dialog overlap or false B resolution.
9. Actual Activity last-MENU removal speaks an existing mapped escape. Last navigation removal/Learn and
   the common text-save mapping gate refuse destructive changes before persistence. Existing immediate
   Next mapping semantics and reserved/unmapped PASS are retained by additional pure JVM tests.

10. Actual Activity explicit access → denied result → **three actual onResume calls** leaves the request
    count unchanged. New explicit retry is allowed while permitted; moving no-grant NO_SETUP is blocked.
    Actual Activity/native/focus/WebView request paths share one pending original-owner slot. An old page's
    WebView grant is denied, not attributed to its successor. Consent never starts capture.
11. Actual Activity sayAction → perform(MENU) preempts only the prior same-group public UI cue; menu
    actually starts after the existing safety drain. Actual executeAction(recent-keys) and reportHostStatus
    speak bounded driver projections and retain raw logs. Native beginCapture plus page failed-event path
    yields one blocked/retry cue and releases the input lock; unrelated permission denial still speaks.
    Native explicit sound outcome enters the same arbiter; a busy cue waits until the microphone closes.

### Reproduction and scratch boundaries

All new outputs are beneath `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/`.
Raw final logs use `holoc94-repairs/honda-*.log`. No generated output is staged.

Native command supplies `ANDROID_HOME=/home/delorenj/Android/Sdk`, the existing scratch init script
`holoc94-repairs/tmpdir.gradle` (sets Test.java.io.tmpdir), and
`-Dorg.gradle.jvmargs="-Xmx2g -Dfile.encoding=UTF-8 -Djava.io.tmpdir=<profile-scratch>/holoc94-repairs"`.
Both javac/java probes use an environment allowlist and explicit scratch java.io.tmpdir.

Browser final rerun uses `env -i` with only PATH/HOME/USER/LANG plus:

```sh
TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch
PAD_TEST_DIST=<profile-scratch>/holoc94-repairs/pad-dist-honda-repairs
PLAYWRIGHT_MODULE=/home/delorenj/code/gruvato/node_modules/.pnpm/playwright-core@1.63.0/node_modules/playwright-core/index.mjs
CHROMIUM_PATH=/home/delorenj/.local/bin/google-chrome
heavy node apps/agent-pad/tests/<suite>.browser.mjs
```

Browser TMPDIR is the short profile scratch root (deep paths exceeded Chromium Unix socket length).
Fresh headless profiles, loopback assets and intercepted application/network/native effects only; no live
browser/device/service. The shared new fixture additionally allowlists the Chromium child environment.
The read-only Playwright import does not edit another repository. No environment dump or credentials.

Programmatic Vite runs from `apps/agent-pad` under heavy with `import { build } from "vite";
await build({configLoader:"runner",build:{outDir:process.env.TMPDIR+"/pad-dist-honda-repairs"}})`.
Heavy used its nice/ionice fallback because systemd-user was unavailable; no service/cgroup edits.
Existing unset npm-token interpolation, Vite runner deprecation and Unsafe/deprecated Android warnings
remain visible; no credentials were fetched and no assertion was weakened to green the run.

Early follow-up checks caught a nullable selection compile error, then the inherited immediate-Next
mapping assertion. Source was corrected (Next-only map retains immediate short action with an extended
escape), not the test assertion. A Java keyword access error was confined to the probe harness. Final
native full suite/lint/assembly, compiled probes and all browser/typecheck gates above were rerun green.

## Candidate identity — not served/installed

- Native version/code unchanged: 0.2.15 / 17; plain debug APK only, never installed.
- Debug APK SHA-256: `ce440c9f4828ad8c6af111d560291de8b8d513101fee8bdf93958e51fa00cd8c`.
- Fresh isolated index references `./assets/index-DAZTfT0Q.js`.
- Active asset SHA-256: `7673d6408737681d4fd6639653ca65d4da839f7424fa3528acb3a242e9334c7d`.
- This is a **fresh isolated build; all seven suites loaded this active asset**. No deployed/native parity
  is inferred from it.
- `SOURCE-SHA256.txt` fingerprints **all 159 final scoped source/test/tool/resource files**, not only
  the unstaged subset: Auto app source/test/resources/tools/DEV/build configuration, Pad src/tests/build
  inputs, and the candidate's web privacy source. It includes both rejected-candidate and repair files.
- Source manifest SHA-256: `3332591f8abf3c95a943e4cb9d2fd9e56aa497c7e4ac7ff3ac75742ae0dc4c54`. From this worktree, `sha256sum -c evidence/holoc-94/SOURCE-SHA256.txt`
  verifies the complete manifest. Evidence prose is not included in that nonrecursive source manifest.

## Outstanding acceptance and authority

All prior six follow-ups **and parent Honda S4–S7** are repaired and locally exercised. That is **not ticket
acceptance**: second independent exact-SHA reviews are still required. AC7 genuine Play-delivered moving
Honda, wheel/rotary/consent/ASR and audible speakers remain **UNPROVEN**. Fresh/revoked no-grant moving
NO_SETUP remains **BLOCKED**. AC9 reviewed landing, served Pad and hub-installed matching native remain
parent-owned and **UNPROVEN**. Coordinated v2 page/native delivery is required, not established here.

## Supervisor final-tree rerun

After the carrier exited, the supervisor reran all required checks with environment allowlists and
`heavy`, using `final-supervisor-*.log` under the same scratch directory:

- Native gate **256 tests / 30 suites**, zero failures/errors/skips; lint/debug assembly; eleven compiled
  boundary scenarios: all exit 0. Gradle `BUILD SUCCESSFUL in 19s`, 51 tasks (9 executed, 42 up-to-date).
- Pad **152/152**, Pad/API/web typechecks: exit 0.
- A second fresh isolated Vite build at `pad-dist-supervisor-final` produced the same active asset/hash
  above. All seven browser suites loaded that new build and exited 0.
- Full **159-file** manifest and `git diff --check`: exit 0. APK hash unchanged. No device/service/build
  distribution action. The subsequent scoped commit changes source/evidence only; main remains untouched.

The implementation carrier performed no staging/commit/push/reset/rebase/switch/stash/landing/main/deploy/
device/adb/install/installer/board/service/release/version/tag or other-repository edits. The supervisor
owns the explicit branch checkpoint and the final supervisor evidence update. The original rejected
candidate is not accepted by these local passes; second independent review remains mandatory.

## Parent Honda evidence boundary (S4–S7)

Read in full and read-only: main `evidence/holoc-94/honda-driving-check-candidate-8ddc454.md`.
That report is **rejected pre-review 8ddc454**, **debug APK with simulated installer trust**, **local Vite**.
Its measured 22 ms denial/re-prompt, Honda F2 interception, silent Enable reply sound and spoken-quality
findings are retained in REVIEW-REPAIRS. They are not genuine Play/served acceptance of these repairs.

Current S4 consent is explicit-only (automatic resume prompting removed), shared across every RECORD_AUDIO
path, and original-owner correlated. S5 guidance is wheel-first MEDIA_PREVIOUS, not Honda F2. S6 public
sound outcomes preserve call/mic holds and quiet automatic attempts. S7 keeps raw diagnostics in logs but
speaks bounded projections, starts deliberate menus by safe same-group UI preemption, and avoids only the
already-announced blocked-note duplicate. Other denied/failed outcomes remain audible.

Expanded native tests are `ReviewRepairsTest.explicitConsentIsSharedAndResumeCannotAskAfterDenial`,
`recoveryGuidanceIsWheelFirstWithoutChangingDefaultBindings`, `driverDiagnosticsNeverReadsRawLogBlobs`,
and `deliberateMenuReplacesOnlyItsOwnPublicUiGroupAndKeepsDrain`. New compiled probe methods are
`hondaConsent` and `hondaSpeech`; existing nine receipts remain intact. Additional narrow stubs supply
Activity resume/result, PackageManager, WebView permission/UI effects and log capture—not product logic.
A wheel-first assertion caught DPAD_LEFT sorting ahead of actual MEDIA_PREVIOUS; the production guidance
was fixed without weakening tests or changing default key bindings. Probe lifecycle visibility, synthetic
state initialization and deterministic drain setup were corrected only in the harness, then rerun.
