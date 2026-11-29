# HOLOC-82: app-owned mobile-deploy-hub adoption

## Boundary and source

This is a reviewed-source candidate, **not landed adoption or a release**. The
Belsky boundary is the app-owned adapter to the shared mobile deployment hub;
Holocene does not copy hub policy, device discovery, locks, installs or publishing.

- Candidate branch: `holoc82-hub`, created with `wt switch -c holoc82-hub -y`.
- Base: `8afae6bce30ba01a3b4853d84df3ed6951ed7f90`.
- Worktree: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc82-hub`.
- Read-only hub source: `023978a2193e2ff8120ffa66a925d7cf1d277df6`;
  [contract](https://github.com/delorenj/mobile-deploy-hub/blob/023978a2193e2ff8120ffa66a925d7cf1d277df6/docs/android-automotive-monorepo.md).
- Observed remote hub `v1`: `2e579df483a907da88781458f55f307ecc1cc868`.
  The caller retains `@v1`; no second workflow references the hub.

## Entry points and version authority

Holocene Auto versions ship only through mobile-deploy-hub: `mise run deploy`
(dry run by default), then `mise run deploy --dry-run false`, or `mise run ship`
for the coordinated front door. Never manually bump, tag, publish or install a
release. `mise run auto:hub-apk` is a build-only signed APK export.

`apps/auto/app/build.gradle.kts` is the sole Auto authority. Adoption explicitly
changes `0.2.11-internal` to `0.2.11`, retaining numeric version `0.2.11` and code
`13`. This is suffix normalization, not a release/bump. The hook rejects any
suffix; it never silently strips one. Patch/minor/major change only that Gradle
file and increment code by one.

Web/workspace versioning is now disjoint from the Auto tag namespace. The hub
assigns release tags with its own policy prefix (`apps.<repo>.tag_prefix` in
mobile-deploy-hub `tools/ci/lib/policy.mjs`, default `v`), so Holocene cannot
set it and the web versioning engine was the colliding side: its `gittag .`
manifest entry let `version:bump`/`sync` read and create `v*` tags. That entry
is removed (`.mise/version-files.conf` is now `package.json` only), so web
versioning never reads or creates `v*` tags. **Auto owns the `v*` tag namespace
via the hub.** The repo had zero `v*` tags before adoption, so nothing is
reparented. Handoff note for MOBI-54 (recommendation, not a change made here):
consider giving the Holocene Auto app entry a distinct `tag_prefix` (e.g.
`auto-v`) in hub policy if the namespace should be per-app. A regression
(`test_web_versioning_owns_no_tags_after_an_auto_hub_tag`) proves a web
`version:bump` after an Auto `v0.2.12` tag neither reads nor creates a `v*`
tag.

The former `auto:release-bundle` task and direct `build_release_bundle.sh` now
refuse (exit 2), with hub guidance. Debug tooling and Honda SDK image installation
remain available; they are not release entry points. No AAB/Play lane is adopted.

Web/API retains its existing live service tasks under `deploy:web-api`,
`deploy:api` and `deploy:web`. `.github/workflows/deploy-web.yml` retains the old
main-push coverage, dispatch `restart` input, self-hosted runner, concurrency,
merge/build/restart steps and health checks. Its name and self-path changed; a
change to that workflow additionally selects both API and web so the migration's
main-push run can prove both serving paths. Do not manually restart during that
run.

## Actual APK proof (2026-11-29)

Executed `heavy mise run auto:hub-apk` in this worktree: exit **0**. Initial build:
`BUILD SUCCESSFUL in 2m 41s`, 46 tasks executed. The final adapter (including
frozen-op refusal) was exercised again: exit **0**, `BUILD SUCCESSFUL in 31s`,
46 tasks (2 executed, 44 up-to-date).

The adapter reuses the existing DeLoSecrets item through the `op` wrapper
(op-router/OpenBao, machine copy of Bitwarden); no `/usr/bin/op` fallback. It
keeps passwords in memory/environment and redacts the password before writing
Gradle output. Every export runs Gradle under a **per-export private
`GRADLE_USER_HOME`** (`holocene-auto-hub-gradle-*`): Gradle daemon logs (e.g.
`daemon/<version>/daemon-*.out.log`) can persist a raw signing password even
when stdout is redacted, so they are scoped to the export and removed on every
exit path; the operator's shared `~/.gradle` logs are never touched. SIGTERM,
SIGINT and SIGHUP are caught. The handler only ignores further signals and
raises; the main flow then terminates and reaps the Gradle client's process
group (never from inside the handler, which could deadlock on Popen's wait
lock). Gradle's single-use daemon setsid()s out of that group, so cleanup also
stops every process whose environment names the private `GRADLE_USER_HOME`
(TERM, then KILL). Only then are the keystore directory and the private home
removed, with signals ignored until both are gone and the previous handlers
restored last. SIGKILL and host crashes cannot be intercepted; that is a
documented limit. Tested: success/failure redaction and cleanup with the exact
Gradle argv (`assembleRelease --no-daemon --console=plain`, own session); a real
child-process SIGTERM that asserts the whole Gradle group is gone; SIGTERM while
`communicate()` waits on a silent child (no deadlock); and a fake-gradlew
daemon-log run whose TERM-ignoring detached daemon must be stopped. Each child
test runs under a private `TMPDIR`. Mutants that install instead of build, skip
termination, skip the straggler sweep, or wait inside the handler each fail the
suite. No
raw password or keystore bytes are included in this evidence.

Verifiable local APK (intentionally **not published**):

`/home/delorenj/code/33GOD/holocene/.worktrees/holoc82-hub/apps/auto/app/build/outputs/apk/release/app-release.apk`

| Observation on that actual APK | Result |
| --- | --- |
| Size | 2343456 bytes |
| SHA-256 | `043b6e8f5af4359e1430036af30d34a72abe360bd7f7862fda5e2974cd3ed15b` |
| `aapt dump badging` package | `io.automaticai.holocene` |
| `aapt dump badging` versionName / code | `0.2.11` / `13` |
| Application label | `Holocene Auto` |
| `apksigner verify --print-certs` | exit 0 |
| Signer DN | `CN=Holocene Android Auto Release, O=AutomaticAI, C=US` |
| Signer certificate SHA-256 | `90d276cb82ddb16e72386c5d07c32de35396dc12723c61d9b9e5329703bfca17` |
| `node apps/auto/tools/hub-version.mjs` | `{"version":"0.2.11","android_code":13}` |

The manifest signer is derived from this APK, not the historical AAB. The
manifest package, version authority, built identity and certificate agree. No
release bump, tag, install, publication or live adb operation was performed.

## Checks actually executed

| Command/check | Observed result |
| --- | --- |
| `pnpm install --frozen-lockfile --ignore-scripts` | exit 0; isolated worktree dependencies |
| `pnpm --filter './packages/*' build` | exit 0; required workspace type declarations built locally |
| `pnpm --filter @holocene/api typecheck` | exit 0 (also repeated after adapter changes) |
| `pnpm --filter @holocene/web typecheck` | exit 0 (also repeated after adapter changes) |
| `mise run auto:hub-check` | exit 0; **18/18** hermetic (3 consecutive runs) hook/caller/manifest/mise/signing tests, including transition-based bump tests that read the starting values at test time (no pinned numbers), the web-tag-namespace regression, the real child-process SIGTERM group-reaping regression, the wait-lock deadlock regression and the fake-gradlew daemon-log/straggler-daemon regression |
| `heavy mise run auto:check` | exit 0 at 64dd394; **74** Python tests, **4 skipped**, plus Android unit/lint/debug build. Not re-run after the repair commits (the Python count has since grown with the hub regressions) |
| Gradle `testDebugUnitTest` XML | **211 tests**, 23 suites; 0 failures/errors/skips |
| Gradle `lintDebug assembleDebug` | exit 0; initial 49-task run built, final 49-task run 48 up-to-date |
| Hub `parseManifest` on the new file | `SCHEMA2_OK holocene-auto` |
| Hub `checkWorkflow` on every repository workflow | `WORKFLOW_SCAN_OK` |
| Hub `checkShipTask` | `SHIP_TEMPLATE_OK` |
| `cmp .github/workflows/deploy.yml <hub>/templates/deploy.yml` | exit 0, byte-identical |
| Caller SHA-256 | `85454ab91739185c03893265ea18db8a10c0d8a8a95b98bd4cc0b73de58f9bd0` |
| `actionlint` 1.7.12 on both workflows | default flags report the pre-existing custom `delonet` label; exit 0 with only that unknown-label diagnostic ignored and shellcheck disabled |
| `git diff --check` | exit 0 |

The Python suite's four skips are the existing optional isolated gRPC venv,
actual Honda legal-text feed, and two offline Gradle ZIP fixtures. They are not
claimed as executed. A transient focused failure after adding the web-workflow
self-change rebuild selector was the stale exact-copy expectation in its new
test; the expectation was updated to include that intentional selector, and the
final focused and full tooling gates above passed.

Sanitized logs retained in the active profile scratch directory
`/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/`:

- `holoc82-hub-check-final.log` — 12/12 at 64dd394 (superseded by the 18/18 run above).
- `holoc82-auto-check.log` — 74 tests / 4 skips and final Android build, at 64dd394.
- `holoc82-signed-apk.log` — final signed export/certificate/identity.

Build outputs and TypeScript caches are generated/ignored and not source changes.
The base checkout has concurrent unrelated work; it was not reset or switched.

## Known blockers and parent-controlled acceptance

1. **Protected guidance edit refused:** the tools blocked the attempted
   `AGENTS.md` edit because its approval prompt timed out. It was not retried or
   bypassed. `CLAUDE.md` remains a tracked symlink to `AGENTS.md`. Before landing,
   an authorized editor must change the web workflow/watch references there to
   `deploy-web.yml`, label the web workflow `Deploy Web/API`, and add the hub-only
   Auto sentence above plus the `deploy:web-api`/`deploy:api`/`deploy:web`
   distinction. README and Auto DEV guidance already contain the new routing.
2. **Hub conformance scanner incompatibility:** the actual hub `checkTasks`
   reports exactly the existing `version:bump`, `version:bump-minor`,
   `version:bump-major`, and `version:sync` tasks as out-of-hub bumps. These are
   explicitly required to remain web/workspace tools, not Auto release hooks;
   `.mise/version-files.conf` no longer contains any git-tag authority (the
   `gittag .` entry was removed so web versioning can never adopt or reserve an
   Auto hub tag; see the version-authority section above). No scanner bypass or
   hub mutation was added. MOBI-54 owns the policy/scanner contract resolution,
   including the optional per-app `tag_prefix` recommendation recorded there.
   Full Holocene conformance is **not green**.
3. **Production proof owed:** independent review must accept this exact candidate
   first. Then merge/push main and watch the renamed `deploy-web.yml` main-push
   run through API and frontend checks. Record its URL and public route result;
   source checks are not evidence of live propagation.
4. **Actual hub dry receipt/refusal owed after landing:** do **not** run the hub
   front door against pre-adoption main: it dispatches main's `deploy.yml`, which
   is still the web workflow. After landing, execute `mise run deploy` with its
   default dry mode and attach the real run/receipt/refusal. A policy refusal
   before Holocene is enabled is acceptable blocked evidence, not permission to
   add pins or bypass policy. Hermetic mise routing tests are not that receipt.
5. **Target evidence belongs to the parent:** no adb server, emulator, live
   target, install or secret provisioning was touched here. Parent must attach
   observed display name, host, runner-account adb access, port, exact serial/adb
   id, exact AVD for emulator, foreground user and Automotive feature result.
   Supported hosting is big-chungus under the runner account with existing
   `HUB_LOCK_DIR`; report an unavailable prerequisite rather than guessed pins.
   No `android.target`, Resource id, policy or device declaration was added.
6. Parent hands the adopted main revision and production/APK/check/target evidence
   to mobile-deploy-hub-pm on MOBI-54. Hub policy/devices/resource/lock integration,
   successful Holocene conformance and coordinated release dry proof remain
   MOBI-54. Dependency direction stays HOLOC-82 → MOBI-54 → HOLOC-51; HOLOC-73,
   live private reads and Play remain untouched.
