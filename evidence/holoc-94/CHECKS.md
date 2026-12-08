# HOLOC-94 candidate verification handoff

Verified in the isolated `holoc-94-driving-paths` worktree on 2026-12-07 (America/New_York).
HEAD remains `1b40f4a7f6305382f1765a1130cd59af2d00fe37`. Nothing staged or committed by the carrier.
Supervisor owns independent specification/quality review, checkpoint, landing and all delivery.

## Actual checks

| Check | Result |
|---|---|
| `ANDROID_HOME=/home/delorenj/Android/Sdk heavy apps/auto/gradlew -p apps/auto testDebugUnitTest lintDebug assembleDebug --max-workers=1` | PASS; JUnit XML: 247 tests, 0 failures, 0 errors, 0 skipped across 29 suites; lintDebug and assembleDebug succeeded |
| `apps/agent-pad/node_modules/.bin/tsc -p apps/agent-pad/tsconfig.json --noEmit` | PASS |
| `node --test --experimental-strip-types --test-isolation=none apps/agent-pad/src/*.test.ts` | PASS; 149 tests, 0 failures |
| `pnpm --filter @holocene/api typecheck` | PASS |
| `pnpm --filter @holocene/web typecheck` | PASS (includes the two parked-only privacy guidance corrections) |
| From apps/agent-pad: `heavy node node_modules/vite/bin/vite.js build --configLoader runner --outDir /tmp/holoc94-pad-dist` | PASS; Vite 8.4.1; programmatic isolated output, no deploying mise task |
| `driving.browser.mjs` | PASS; driving/unknown Wingman actions, create/amend/replace/end, exact project order and unresolved mentions, original/draft readback, capture stop/cancel and late result, Pad arming/identity/held-note/scope actions |
| `cold-audio.browser.mjs` | PASS; fresh real Chromium autoplay-locked driving start, actual HTML audio started/ended + durable reply marker after allowed keyboard input; native playback half explicitly a bridge fixture |
| `focus.browser.mjs` | PASS; exact session/digest entry/replay, silent restore/refresh, stale/mixed source, 3 viewport sizes, NO_TEXT and startup recording target |
| `wingman.browser.mjs` | PASS; parked typing/focus protocol, frozen ETag/412, monitoring expiry/outage, same UUID/draft/order reconfirm, lost response without replay |
| `tile-stability.browser.mjs` | PASS; held touch/cap/identity/recording target regressions, one explicit memo to A after B activity |
| `activity.browser.mjs` | PASS; parked and driving grid/cap, state clearing, static NO_VIDEO/NO_TEXT, no target changes |
| `git diff --check` | PASS |

Every browser suite uses the exact active script referenced by the isolated build's index.html, fresh Chromium
profiles, loopback serving and intercepted requests. No operator browser/profile, shared service or device was
used. Harness invocation: `PLAYWRIGHT_MODULE=/home/delorenj/code/gruvato/node_modules/.pnpm/playwright-core@1.63.0/node_modules/playwright-core/index.mjs CHROMIUM_PATH=/home/delorenj/.local/bin/google-chrome PAD_TEST_DIST=/tmp/holoc94-pad-dist heavy node apps/agent-pad/tests/<suite>.browser.mjs`.
The module is read-only dependency reuse, not a change to that repository.

## Negative evidence / repairs during implementation

- Initial native failures were intentional changed-policy assertions: parked-only Diagnostics, old host JSON,
  and pre-upload success wording. Those expectations now assert the requested behaviour. An accidental
  long binding on DPAD_LEFT broke inherited short-selection/cancel tests; removed it, preserving those tests.
- The cold audio browser test exposed a real race: unlock clip `ended` could acknowledge a queued, unheard reply.
  Added a non-empty bounded clip, isolated its media events and drained them before pumping. The regression
  now requires real `started` and `ended` receipts and the durable marker, not just a successful play() call.
- Confirming hosted menu operations no longer arms the native recorder. The page menu state and permanent
  Wingman action strategy are distinguished from microphone state. Parked native and hosted text editors
  keep ordinary typing; only a boolean focus protocol crosses the native bridge.
- Dedicated Cancel can interrupt arming immediately rather than waiting for the record-toggle debounce.
- Existing browser fixtures now explicitly declare PARKED when they intend it. A missing/malformed native host
  must be DRIVING, not a fixture's accidental parked default.
- Activity suite retains parked pulse expectations; its driving NO_VIDEO assertions were strengthened to
  require static thinking cues. No inherited test was disabled/skipped to green the candidate.
- All heavy commands used `heavy`; this shell reports systemd-user unavailable and heavy falls back to
  nice/ionice. Gradle stayed at one worker. No wrapper bypass or shared cgroup changes were attempted.
- npm config warns about an unset `${NPM_TOKEN?}`; no token was resolved/printed. Reused dependencies remain
  ignored; no lockfile changed. Debug APK/build output, TypeScript caches and temporary logs are not staged.

## Candidate build identity — not a release, served bundle or installed version

- Native source version: 0.2.15 / code 17 (unchanged).
- Debug-only APK SHA-256: `9ee303024b65516fdecdf3c8c496c4d425ba2b765247c4466a734c74d7c240b0`.
- Active isolated Pad script: `./assets/index-CIL7WAdz.js`.
- Active isolated Pad script SHA-256: `ca8c2340daace6dffa1569f06b4528f02ac8535a5f71fe8aecd75f97e4da1d0c`.
- Older script files remain in the temporary outDir from earlier builds; tests load only index.html's active
  script. None is copied into live dist, published or claimed as served.

## Remaining acceptance / exact next steps (supervisor-owned)

1. Independent spec and quality reviews of these exact source/test hashes and the complete `AUDIT.md`.
2. AC7 remains **UNPROVEN**: genuine Play-delivered Honda moving launch, each row's actual wheel/rotary/ASR
   route and audible speaker outcome, cold start, mode transition and MediaSession-off activity recovery.
   No adb command, simulated installer attribution, shared-rig action or physical-phone action ran here.
3. Fresh/revoked no-grant mic under moving NO_SETUP is **BLOCKED**, not a fixture pass. Demonstrate earlier
   explicit consent plus subsequent moving recording; preserve the no-grant blocked case separately.
4. AC9 served Pad parity and hub-installed native acceptance remain **UNPROVEN**. Parent lands reviewed
   source, uses the existing Pad deployment and mobile-deploy-hub only, then reads back served/installed
   identity and actual behaviour. No manual version bump, tag, upload, install or release was made.
5. Android framework effects (permission dialogs, MediaSession acquisition, key learning/persistence,
   diagnostic AudioRecord/ASR, privacy readback and speaker-level arbitration) are not established by JVM
   menu/policy tests. Preserve that boundary during acceptance. The privacy read fetch has a truthful
   summary-only network-failure fallback; it has not been exercised against the live endpoint by this carrier.

## Explicit changed source/test paths and SHA-256

Evidence files are `PROGRESS.md`, `AUDIT.md` and this `CHECKS.md`; the parent's `SUPERVISOR-CHECKS.md` is
preserved and not rewritten by the carrier. All source/test candidate paths are listed below for explicit
review/checkpoint (not a request to broadly stage this worktree).

| Path | SHA-256 |
|---|---|
| `apps/agent-pad/src/driving.test.ts` | `5004c05e9fa6f26f7ad1e8c82570a9dffc686b8d23dc891c5b23fc361bf2cc6e` |
| `apps/agent-pad/src/driving.ts` | `76ed33c71a3e887b6bf7a15855bef323ed332334f35678f38718ad278339fb23` |
| `apps/agent-pad/src/main.tsx` | `5357bb7f17756ff070a614be6b0824af3903ebb5143822cd711e43c32e8641d5` |
| `apps/agent-pad/src/wingman.tsx` | `f6e332b8a4209da975e1d0cb1ef83354db1bf37fc5ffd71ed808f3cb996ffacc` |
| `apps/agent-pad/tests/activity.browser.mjs` | `5cfdce88fcb81c393919c1bf73fa9d50a01c82482a7c7cf2fe498653a12ded1f` |
| `apps/agent-pad/tests/cold-audio.browser.mjs` | `1da4aff8ce62fad195e9c786ef5d2a371a5ba2adc357e9fc19a0644a46c2ef5b` |
| `apps/agent-pad/tests/driving.browser.mjs` | `618024eb45b22b33f50599864d0ba882bad470271f99d57eb06b1de5e81eb1dc` |
| `apps/agent-pad/tests/focus.browser.mjs` | `5a38054ca487fdf6211f2b4b22e30d0b59a847fa5f59e6631a70cdc007b018db` |
| `apps/agent-pad/tests/wingman.browser.mjs` | `c995fb89064f7b12fb69e02d1ff77aff6c0e1406f3327296859e811a43f2490e` |
| `apps/auto/DEV.md` | `90adeee2f9c3ac4c9bd12e5b1f36ba17361e823d17be19c987d737600a6b529a` |
| `apps/auto/app/src/main/java/sh/delo/holocene/auto/AgentPad.kt` | `54a8830b377686e0dd2893b45c91a0cd0ba143b313c3a9f2357377438d0077ea` |
| `apps/auto/app/src/main/java/sh/delo/holocene/auto/DriveControls.kt` | `3d4248781e5c059add02b0a613e4d7a86b79ab6cb546c2408c09e2fac853ac21` |
| `apps/auto/app/src/main/java/sh/delo/holocene/auto/DrivingInteraction.kt` | `2adfcd895f73fc6f4f8d61ee25db71db4bbcd20a55f02353a67f16a70ced718b` |
| `apps/auto/app/src/main/java/sh/delo/holocene/auto/FocusCapture.kt` | `5b3bc06107755155e3b0224c0b2e611c5000113c1e60c5a818673ec9acb5b431` |
| `apps/auto/app/src/main/java/sh/delo/holocene/auto/HostUx.kt` | `47fff3b426f3388b34afab6ed0a7a156c627561546d2c8098fdeead29a981396` |
| `apps/auto/app/src/main/java/sh/delo/holocene/auto/MainActivity.kt` | `496f97485333a132f0ec9ed61e141a25c73ef8c7a8ffb0956fee7e9eda496929` |
| `apps/auto/app/src/main/java/sh/delo/holocene/auto/PadTabs.kt` | `a7b83207e9f2d33a3cac25d60f6ee524433bc520f36af4207e296976d5d0c989` |
| `apps/auto/app/src/test/java/sh/delo/holocene/auto/AgentPadPolicyTest.kt` | `aad17aed9beb04bcdd3bd379fa57a01b4d1306c5fe231f687f387ff3b5ce93a1` |
| `apps/auto/app/src/test/java/sh/delo/holocene/auto/DriveControlsTest.kt` | `26fe971b0dbc064492a74910877a6621429ec75d75f4a8d0a8c2f4d72e8bba89` |
| `apps/auto/app/src/test/java/sh/delo/holocene/auto/DrivingInteractionTest.kt` | `c795167c2d611744d154cef74761b53c95ddd6d125b33179c0943bee1b03410c` |
| `apps/auto/app/src/test/java/sh/delo/holocene/auto/WingmanTabTest.kt` | `ed04c882bf34ed05a433f1fc1ae9646d274f1e39758c7422de083a6e2396b009` |
| `apps/web/app/auto/privacy/page.tsx` | `bd8787e3cadd3ffbf818169b5aaa22b348edb24d8dc3a7580cba83d4c784aa62` |
