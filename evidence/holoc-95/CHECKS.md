# HOLOC-95 integrated-tree checks

Tree: branch `holoc-95` = main b620a83 + merge holoc-95-native (8e5f5a8) + merge holoc-95-pad (38a3d3d) + one
integration commit (display.ts pending wording; see CHANGES.md). All gates were run by the integrator on this tree
(worktree `.worktrees/holoc-95`), scratch under
`/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc95-int`. No adb/device/emulator, no deploy, no restart.

| Gate | Command | Result |
|---|---|---|
| deps | `pnpm install --frozen-lockfile` (root); `npm ci` (apps/agent-pad) | both exit 0 |
| native | `env ANDROID_HOME=/home/delorenj/Android/Sdk TMPDIR=<scratch> heavy apps/auto/gradlew -p apps/auto testDebugUnitTest lintDebug assembleDebug --max-workers=1 -I <scratch>/tmpdir.gradle "-Dorg.gradle.jvmargs=-Xmx2g -Dfile.encoding=UTF-8 -Djava.io.tmpdir=<scratch>"` | BUILD SUCCESSFUL; 31 XML suites, 265 tests, 0 failures/errors/skips; lint 0 errors (20 warnings); debug APK sha256 `9c319f115c55518258af9ad10f68b171cce3f57e6837a90f04a0ae8301d3a3b7` (plain debug, not installed) |
| boundaries | `env -i ... TMPDIR=<scratch>/bnd heavy python3 apps/auto/tools/check_review_boundaries.py` | exit 0; 20 PASS receipts |
| pad node | `node --test --experimental-strip-types --test-isolation=none apps/agent-pad/src/*.test.ts` | 158 tests, 158 pass, 0 fail (157 from the pad branch + 1 integration test) |
| pad tsc | `apps/agent-pad/node_modules/.bin/tsc -p apps/agent-pad/tsconfig.json --noEmit` | exit 0 |
| pad build | programmatic Vite, `build({configLoader:"runner",build:{outDir:<scratch>/pad-dist}})` run from apps/agent-pad under `heavy` | exit 0; `assets/index-ngSyawyo.js` 333.54 kB; sha256 `485e1c219e38f9e5ceeade1059f5fe1273702577ff105c0f3373afe4349db663` |
| browser | per suite: `env -i PATH HOME USER LANG TMPDIR=<profile scratch root> PAD_TEST_DIST=<scratch>/pad-dist PLAYWRIGHT_MODULE=/home/delorenj/code/gruvato/node_modules/.pnpm/playwright-core@1.63.0/node_modules/playwright-core/index.mjs CHROMIUM_PATH=/home/delorenj/.local/bin/google-chrome heavy node apps/agent-pad/tests/<suite>.browser.mjs` | driving 3, cold-audio 6, focus 1, wingman 2, tile-stability 8, activity 10, review-repairs 21, holoc95-native 3 (groups sr2/fq3/fq5); all exit 0, 0 FAIL |
| packages | `heavy pnpm --filter "./packages/*" build` | exit 0 |
| api / web | `heavy pnpm --filter @holocene/api typecheck`; `... @holocene/web typecheck` | both exit 0 |
| whitespace | `git diff --check main...HEAD` | clean |

The new native probe receipts (7 new, 2 strengthened) and the 8 new JVM tests are the ones counted above (13 prior + 7 =
20 receipts; 257 prior + 8 = 265 tests). The Vite asset hash differs from the implementers' individual builds because
this is the merged tree.

## Honest limits

- The implementers' fail-without-fix reverts were not re-run by the integrator, except for the integration fix.
- No device, Honda simulator or Play-trust run was done; those acceptance items stay parked for the parent's Honda check.
- Existing unset npm-token interpolation and Vite runner/Android deprecation warnings remain visible.

## Round 1 repairs: checks (tree = 91c05ca plus the round 1 commit)

Scratch `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc95-r1` (removed afterwards). Chrome needs the short
profile scratch root as TMPDIR (a deeper TMPDIR fails with "Socket path too long"). No adb/device/emulator, no deploy, no restart.

| Gate | Result |
|---|---|
| native `testDebugUnitTest lintDebug assembleDebug --max-workers=1` (same init-script pattern) | BUILD SUCCESSFUL; 31 XML suites, 265 tests, 0 failures/errors/skips (new assertions live in existing tests); lint 0 errors, 20 warnings; debug APK sha256 `a18fbbbb69c2589446f5c8b8b068be107c54ea2e00011800b5ce1cb3388f15a5` (plain debug, not installed) |
| boundaries `check_review_boundaries.py` | exit 0; 22 PASS receipts (20 prior + `shortPublicReadbackEndLost` + `privateDroppedAndHeld`) |
| pad node | 160 tests, 160 pass (158 + 2 new F-Q8 dropped-phase tests) |
| pad tsc | exit 0 |
| pad build (programmatic Vite, `configLoader: "runner"`, fresh outDir) | exit 0; `assets/index-yIuuO9Do.js` 333.98 kB; sha256 `98b183bd3d40484e81ef2ab867a90cd4d001bb04a31b3d0d9d3606616d402089` |
| browser (env -i, PAD_TEST_DIST, PLAYWRIGHT_MODULE, CHROMIUM_PATH) | driving 3, cold-audio 6, focus 1, wingman 2, tile-stability 8, activity 10, review-repairs 22 (21 + F2), holoc95-native 3; all exit 0, 0 FAIL |
| api / web typecheck | not touched by this round (no `apps/api`, `apps/web` or `packages` change); not rerun |
| whitespace | `git diff --check` clean |

Local revert checks (fix removed, regression run, fix restored, nothing committed): pad `private-speech.ts` at HEAD fails the
new dropped-phase test; `SpeechHost` without the `u.readback` argument fails probe F1; without the `dropped` report fails probe
`privateDroppedAndHeld` at its first check; without the queued `held` report fails it at the held check; `navigationLost`
forced true fails the JVM SR3-CUE assertion; without `cancelReplayWait()` in `chooseAgent` and `backToGrid` the browser F2
group fails on the first assertion.

## Round 2 repairs: checks (tree = 6163e13 plus the round 2 commit)

Scratch `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc95-r2` (removed afterwards). No adb/device/emulator, no
deploy, no restart. Pad source is unchanged this round (only `operator.test.ts`), so the Vite bundle is byte-identical to round 1.

| Gate | Result |
|---|---|
| native `testDebugUnitTest lintDebug assembleDebug --max-workers=1` (same init-script pattern) | BUILD SUCCESSFUL; 31 XML suites, 266 tests (265 + 1 new), 0 failures/errors/skips; lint 0 errors, 20 warnings; debug APK sha256 `a90fa8f7f6bd3dfe61f3656d38d44b89a2dbdcd343e15adabac1743882e73423` (plain debug, not installed) |
| boundaries `check_review_boundaries.py` | exit 0; 25 PASS receipts (22 + `idleDoneGrace`, `queuedPrivateCancelled`, `pendingPermissionSignal`) |
| pad node | 161 tests, 161 pass (160 + 1 R2Q contract test) |
| pad tsc | exit 0 |
| pad build (programmatic Vite, `configLoader: "runner"`, fresh outDir) | exit 0; `assets/index-yIuuO9Do.js` 333.98 kB; sha256 `98b183bd3d40484e81ef2ab867a90cd4d001bb04a31b3d0d9d3606616d402089` (same as round 1) |
| browser (env -i, PAD_TEST_DIST, PLAYWRIGHT_MODULE, CHROMIUM_PATH, TMPDIR=profile scratch root) | driving 3, cold-audio 6, focus 1, wingman 2, tile-stability 8, activity 10, review-repairs 22, holoc95-native 3; all exit 0, 0 FAIL |
| api / web typecheck | not touched (no `apps/api`, `apps/web` or `packages` change); not rerun |
| whitespace | `git diff --check` clean |

Local revert checks (fix removed, regression run, fix restored, nothing committed): `speechGuard` with the strict grace removed
fails the JVM test and probe `shortPublicReadbackEndLost`/`idleDoneGrace` at the new "judged lost the moment the engine read
idle" check; the `__hnCapturePermission` js line removed fails probe `pendingPermissionSignal`; `SpeechHost.clearPrivate` at
HEAD fails `queuedPrivateCancelled` (clearPrivate), and `dropFeedback` without its report fails it again (dropFeedback).

## Round 4 repairs: checks (tree = a7c8489 plus the round 4 commit)

Scratch `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc95r4-w` (removed afterwards). Chrome needs the short
profile scratch root as TMPDIR. No adb/device/emulator, no deploy, no restart, no push to main.

| Gate | Result |
|---|---|
| native `clean testDebugUnitTest lintDebug assembleDebug --max-workers=1` (init-script pattern) | BUILD SUCCESSFUL from a clean build; 31 XML suites, 267 tests (266 + 1 new), 0 failures/errors/skips; lint 0 errors, 20 warnings; clean-build debug APK sha256 `511ae60504a42d9f6a05992cb037b0e9c6f4dd1af08f794710e8ed291c87fe37` (plain debug, not installed; an earlier incremental build in the same session had a different hash and is not the one recorded) |
| boundaries `check_review_boundaries.py` | exit 0; 28 PASS receipts (25 + `parkedResetAndInspector`, `menuReportedFollowsThePage`, `repairNoticeHeard`); `privateDroppedAndHeld` case 4 rewritten for FQ8 |
| pad node | 161 tests, 161 pass (no pad node test added: the page changes are covered by the browser groups) |
| pad tsc | exit 0 |
| pad build (programmatic Vite, `configLoader: "runner"`, fresh outDir) | exit 0; `assets/index-DO0ItXDH.js` 334.43 kB; sha256 `6f9be4768e119108e7f44febcb2faaf87321b2ebc6250e56d44356fc3b04720a` (built twice, identical) |
| browser (env -i, PAD_TEST_DIST, PLAYWRIGHT_MODULE, CHROMIUM_PATH, TMPDIR=profile scratch root) | driving 3, cold-audio 6, focus 1, wingman 2, tile-stability 8, activity 10, review-repairs 22, holoc95-native 5 (sr2, fq3, fq5 + new `fq3cancel`, `n4`); all exit 0, 0 FAIL |
| api / web typecheck | not touched (no `apps/api`, `apps/web` or `packages` change); not rerun |
| whitespace | `git diff --check` clean |

Local revert checks are listed per item in CHANGES.md "Round 4 repairs". The browser regressions were also run against a bundle
built from the unfixed pad source (both new groups fail there), then against a bundle with only the hidden-cue hunk restored.

## Round 4.2 repairs: checks (tree = 02350e1 plus the round 4.2 commit)

Scratch `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc95r4-w2` (removed afterwards). Chrome needs the short
profile scratch root as TMPDIR. No adb/device/emulator, no deploy, no restart, no push to main.

| Gate | Result |
|---|---|
| native `clean testDebugUnitTest lintDebug assembleDebug --max-workers=1` (init-script pattern) | BUILD SUCCESSFUL from a clean build (run twice, the second after the mutation checks, same source); 31 XML suites, 267 tests, 0 failures/errors/skips (no JVM test added: the changes are covered by probes); lint 0 errors, 20 warnings; clean-build debug APK sha256 `83be0aa0d2a5cc1ffc5f382ba779ae43059e92c0d4c8fcb009f75f4959ba74cf` (plain debug, not installed; identical in both clean builds) |
| boundaries `check_review_boundaries.py` | exit 0; 28 PASS receipts (same count; `menuReportedFollowsThePage` and `parkedResetAndInspector` extended) |
| pad node | 161 tests, 161 pass |
| pad tsc | exit 0 |
| pad build (programmatic Vite, `configLoader: "runner"`, fresh outDir) | exit 0; `assets/index-CBfVcTzA.js` 334.44 kB; sha256 `d3dc41e688843d6383b80df5b96f9e997bc2adbe7e9cfc659e00a6b7b166d8e7` |
| browser (env -i, PAD_TEST_DIST, PLAYWRIGHT_MODULE, CHROMIUM_PATH, TMPDIR=profile scratch root) | driving 3, cold-audio 6, focus 1, wingman 2, tile-stability 8, activity 10, review-repairs 22, holoc95-native 5 (n4 extended with 7.9/12/25 s renders and a stalled render); all exit 0, 0 FAIL |
| api / web typecheck | not touched (no `apps/api`, `apps/web` or `packages` change); not rerun |
| whitespace | `git diff --check` clean |

Local revert checks (fix removed, regression run, fix restored, nothing committed): n4 against a bundle with `loading` re-armed for
8 s fails at the 12 s render; boundaries with `pageStarted` not notifying fails at R4-MENU-REPORT-NO-RECOMPUTE; with `teardown`
not notifying fails at R4-MENU-REPORT-TAB-LEAK; with the inspector-Cancel block disabled fails at R4-INSPECT-RATIONALE. Each
native mutation was a separate compile and probe run.
