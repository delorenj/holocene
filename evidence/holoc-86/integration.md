# HOLOC-86: launcher icon integration

Integrates the accepted HOLOC-74 Holocene Auto launcher candidate onto current main. The art is not regenerated or redesigned.

## Identity

- Baseline: fetched `origin/main` `9ff4ed17e11339448884179c8a40bf9741469af0`. HOLOC-85 and HOLOC-36 were already on it.
- Candidate: branch `holoc-74-launcher`, tip `501ca3c72223c90b18be1d59d9f6100bbcd45a46`. The implementation commit is `53af1d76630b2060dbc25c32b0a279fcb8af761b`. The branch forked from `15af930d6a4aa52f610393eda6c1dc9dc8bf0967`.
- Integration branch: `holoc-86-launcher-integration`. The candidate's four unique commits were cherry-picked with `-x`, oldest first. All applied without conflict:

  | Candidate | Integrated | Subject |
  | --- | --- | --- |
  | `53af1d7` | `785fc67` | launcher candidate and review evidence |
  | `3e5a87c` | `573b844` | checks and blocked visual review checkpoint |
  | `77f9bc8` | `8164180` | independent vision review PASS |
  | `501ca3c` | `73e4cfc` | acceptance record |

Before cherry-picking, a name-status check of each commit showed it touched only launcher icon resources, `icon-source/` and `icon-evidence/holoc-74/`. No main commit since the fork point touched the manifest or those paths.

## Changed files (baseline to `73e4cfc`, 55 files)

- `apps/auto/app/src/main/AndroidManifest.xml`: only the `android:icon="@mipmap/ic_launcher"` and `android:roundIcon="@mipmap/ic_launcher_round"` attributes on `<application>`.
- `apps/auto/app/src/main/res/drawable/ic_auto_{background,foreground,monochrome}.xml` (3 files).
- `apps/auto/app/src/main/res/mipmap-*/ic_launcher{,_round}.*` (12 files: anydpi-v26 XML plus mdpi through xxxhdpi PNG).
- `apps/auto/icon-source/` (7 files): accepted source art, receipt and the original generator and render scripts.
- `apps/auto/icon-evidence/holoc-74/` (32 files): historical evidence, unchanged.
- New report: this file, committed separately after the integration checks.

## Comparisons verified directly

- Each integrated path's git tree or blob ID equals the candidate tip's (`git diff 501ca3c HEAD` over these paths is empty). Checked: the manifest blob `955010fe`, `res/drawable`, all six `mipmap-*` directories, `icon-source` tree `b0143b31` and `icon-evidence/holoc-74` tree `a6b524f7`.
- Source art is byte-identical to the candidate. `icon-source/fal-original.png` has SHA256 `41b816cd…3ad1b0c`, matching the HOLOC-74 receipt. `icon-source/auto-mark.svg` has SHA256 `aaef0ed2…37f3f3`.
- Outside the owned icon paths, baseline and HEAD do not differ. The `apps/auto/app/src/main/java` tree (`375110d9`) and `apps/auto/app/build.gradle.kts` are unchanged (versionCode 13, versionName `0.2.11`), as are the mise configuration and `.github` workflows.

## Authorization and review status

- HOLOC-74 accepted this exact candidate for local-only scope. See `apps/auto/icon-evidence/holoc-74/HANDBACK.md`, `vision-review.md` and `resource-review.md`. Those records say "local-only" and "not publication or release", and they were accurate at acceptance. They stay unchanged as history.
- Later HOLOC-86 authority permits publication of the accepted candidate, superseding HOLOC-74's former local-only restriction. This branch publishes only the review candidate; it does not authorize this carrier to merge main or execute a mobile release.
- This report records what the integration carrier did and checked. It is not an independent approval. HOLOC-74's code/resource and vision reviews apply to the candidate bytes, which this integration preserves unchanged. Any review of the integrated result is pending with the supervisor.

## Delivery status

The branch is prepared for candidate-only publication to `origin/holoc-86-launcher-integration`; no main merge, mobile-deploy-hub dispatch, release, installation or deployment occurred. Independent integration review is still pending.

## Integrated verification (2026-11-30)

- `ANDROID_HOME=ANDROID_SDK_ROOT=/home/delorenj/Android/Sdk heavy ./gradlew :app:processDebugResources :app:lintDebug :app:testDebugUnitTest :app:assembleDebug --console=plain --no-daemon` from `apps/auto`: exit **0**, BUILD SUCCESSFUL in 1m 37s, **51/51 actionable tasks executed**. Full output retained outside the repository in the profile scratch `holoc86-gradle.log`.
- JUnit XML: **28 suites, 236 tests, 0 failures, 0 errors, 0 skipped**; includes `WingmanSurfaceUrlTest` (4 tests) and `WingmanTabTest` (4 tests). Lint: **0 errors, 22 warnings**. Kotlin reports an existing deprecated-override warning at `MainActivity.kt:887`; native source remains identical to baseline.
- Built `app-debug.apk` SHA256 `d7fbdfe0c0b01197c21c81e48499d2531b43f35456404fcfc502d230025dcc93`. `aapt dump badging`: package `io.automaticai.holocene`, versionCode `13`, versionName `0.2.11`, minSdk `32`, targetSdk `35`; launcher icon resolves to `res/mipmap-anydpi-v26/ic_launcher.xml`. `aapt dump xmltree AndroidManifest.xml` reports icon `@0x7f020000`, roundIcon `@0x7f020001`; resource table resolves both. The APK includes two adaptive launcher XMLs, three `ic_auto_*` drawable XMLs and **10 density PNGs**, all 10 byte-identical to source resources. Its three packaged DEX files contain three `Wingman` string occurrences (and 119 `MainActivity` occurrences); this is a packaging-presence check, not a device run.
- `heavy mise run auto:hub-check`: exit **0**, **24 tests OK**; fixture git-guard warns about its local temporary branches without upstreams, but the suite passes. No live hub dispatch was run.
- Required `pnpm --filter @holocene/api typecheck` and `pnpm --filter @holocene/web typecheck`: both attempted, both exit **2** because this isolated worktree has no `node_modules` (errors begin with missing `@types/node`/`fastify` and `react` respectively). No dependency install or changes to sibling/shared checkout were authorized; these checks are **not passing**. The shared main checkout has dependencies, but a check there would not attest to this exact branch. Both full logs are in profile scratch (`holoc86-api-typecheck.log`, `holoc86-web-typecheck.log`).
- Candidate comparison: `git diff 501ca3c HEAD --` every owned original icon/source/evidence path is empty; `git diff origin/main HEAD --` Java/Kotlin, `app/build.gradle.kts`, Auto tools, mise and workflows is empty. Original provider PNG SHA256 `41b816cd43db32f1ca574146620db0ebb88818f530459b79d746782e33ad1b0c`; SVG SHA256 `aaef0ed205256a53fb48589f7508b2fe2df1d0a8fe4ddedb16781ddeb437f3f3`.
- `git diff --check origin/main...HEAD` flags three **pre-existing trailing whitespace lines** in preserved HOLOC-74 raw Gradle logs only. The new report has no such lines. Historical logs were not rewritten to conceal the warning.
