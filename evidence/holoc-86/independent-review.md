# HOLOC-86 independent adversarial integration review

## Verdict: APPROVE

**No actionable regression found in the exact cumulative candidate.** The launcher integration and app-owned build-only AAB prerequisite meet the reviewed technical gates. Ordinary reviewed source delivery may proceed under the existing standing delivery policy; this verdict does not itself publish, merge, approve a mobile upload, or claim a shipped/installed release. The PM need not provide a substitute technical approval.

- Candidate: `79419652c89664ec809f54375d0426ffeafd9900` (`holoc-86-launcher-integration`; local HEAD and local `origin/holoc-86-launcher-integration` agree).
- Base: `9ff4ed17e11339448884179c8a40bf9741469af0`.
- Worktree: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-86-launcher-integration`.
- Accepted launcher reference: `501ca3c72223c90b18be1d59d9f6100bbcd45a46`, implementation `53af1d76630b2060dbc25c32b0a279fcb8af761b`.
- Reviewed all 62 cumulative changed paths, the APK refactor and new AAB adapter/test/task/manifest boundaries, plus `evidence/holoc-86/integration.md` and `aab-prerequisite.md`. Read global and repository instructions and the correctness/mobile-hub review skills. This reviewer did not implement this change.
- Candidate worktree/index were clean at entry and remain clean at exit, with the exact HEAD unchanged. No source edits, app/repo commits, push, release, native installation, version bump, Plane mutation, permission/credential change, or live vault read was performed. Hermetic tests create private fixture git commits/tags only. Sibling hub was inspected read-only; its pre-existing untracked `.handback/` was untouched. Main checkout's unrelated runtime/intake changes were untouched.

## Findings and non-blocking notes

No correction is required for approval.

- The old evidence's local-only authorization, earlier failed typechecks and pending-review wording are historical, not a new prohibition or current check result. `aab-prerequisite.md` explicitly supplies the later passing checks and distinguishes signing from Play acceptance.
- Full cumulative `git diff --check` exits **2** on exactly three trailing spaces in preserved HOLOC-74 raw Gradle logs. Those files are byte-identical to the accepted reference. The new AAB commit's `git diff --check ad63a768..79419652` exits **0**. This is not a code blocker and the logs should not be rewritten to conceal it.
- `README.md` / `apps/auto/DEV.md` contain the acknowledged pre-existing statements that no AAB path exists. They were intentionally not modified in this owned slice. This does not break either hook; future documentation reconciliation should describe the new build-only hook, not resurrect the retired release uploader.
- The documented earlier carrier token exposure was not reproduced, inspected for its raw value, or remediated by this reviewer. No credential rotation authority is inferred here. Independent checks unset `OP_SERVICE_ACCOUNT_TOKEN` and use fake vault material.

## Preserved launcher, auth, Wingman and version boundaries

1. Exact `git diff --exit-code 501ca3c..79419652` over the manifest, named drawable/mipmap directories, `icon-source/` and `icon-evidence/` exits **0**. All **38** resource/evidence SHA256 entries still match on disk. Original provider art and SVG remain unchanged.
2. Therefore the accepted actual-pixel verdict in `vision-review.md` and code/resource verdict in `resource-review.md` apply to these identical bytes. This is reuse of the actual prior pixel review, **not** a claim that this reviewer performed a new visual/device review. No art generation or renderer was executed.
3. Against the base, Kotlin/Java, Gradle authority/signing configuration, `hub-version.mjs`, retired bundle script, `.github` workflows, `.mise/scripts/versioning.sh` and `.mise/version-files.conf` have **zero differences** (comparison exit **0**). Thus auth/Wingman/device handling and the sole hub version authority are preserved; authority remains `0.2.11`, code **13**, file SHA256 `71f97cb315caa70f688a63e01e40d6ca6a154a77dc240af167cf009dad347d42`.
4. Existing integrated JUnit XML independently read: **28 suites / 236 tests / 0 failures / 0 errors / 0 skipped**; both `WingmanTabTest` and `WingmanSurfaceUrlTest` have 4 passing tests. Existing lint XML: **0 errors / 22 warnings**. These are inspected prior-run outputs, not a newly executed Android unit/lint build by this reviewer.
5. Independently inspected existing debug and release APKs with `aapt` and the release APK with `apksigner verify --print-certs` (all successful). Both declare `io.automaticai.holocene`, code **13**, `0.2.11`, minSdk 32 / targetSdk 35, the two manifest launcher IDs, and retained automotive/microphone/permissions declarations. Both contain the two adaptive declarations referencing all three named vector IDs, all **10** legacy density PNGs, and Wingman/MainActivity DEX strings. Compiled vector colors/path contours match source. All 10 PNGs match decoded source pixels in each APK. Debug PNG bytes match source; optimized release PNG compression/path shortening is not an art change.

## AAB adapter and actual hub contract

- Manifest remains schema **2**, preserving the exact APK `export`, `artifact`, package and signer. Only `bundle: mise run auto:hub-aab` and `bundle_artifact: apps/auto/app/build/outputs/bundle/release/app-release.aab` are added. No uploader, store identity/pin, signing credential or new producer is introduced.
- Hub inspected at `ea4217ca2a6282171b61aaeab62ab237017fb3fd`; caller pin `v1` resolves locally to `5ee44dc59fa569c5be292c8ffdd93732e5fcef96`. `manifest.mjs`, `play.mjs` and `aab.mjs` are **byte-identical at those refs** (comparison exit **0**), so compatibility is not inferred merely from unreleased hub HEAD.
- Called the actual hub `loadManifest`, `checkTasks`, `checkBundleIdentity` and `verifyPlayBundle`: combined check exit **0**, manifest accepted, task conformance findings `[]`, existing AAB package/version/signature accepted against the expected identity/certificate. Read the actual Android lane: it invokes this hook with `playHookEnv` and stages/checks the artifact; app code adds no independent upload path.
- `play_request()` rejects a different package, malformed pin or partial/non-vault signing refs before secrets/build. Default signing stays pinned to the existing release signer; explicit hub refs plus their own upload pin can use a distinct upload key. Absence of a Play pin stays explicitly `play_acceptance: unverified`.
- `signed_gradle` retains the APK's build-only `assembleRelease`, private Gradle home, keystore handling, group/detached-daemon cleanup and password/device-secret redaction. The AAB uses only `bundleRelease`, removes inherited device ID/secret, validates the read-only authority, and scans output entries for the current private device credential. Identity, duplicate-entry, signature-coverage, JDK verification, single-signer and applicable certificate pins all precede success reporting.
- A stale artifact is removed when a valid build begins. Invalid arguments/request/manifest fail without beginning a build and intentionally do not touch an older artifact; the hub aborts a nonzero hook, so that is not successful stale-artifact reuse. Started builds remove artifacts on Gradle failure, verification refusal and catchable cancellation. SIGKILL/host-crash cleanup is not promised.

## Executed checks and bounded independent probes

| Check | Actual result |
| --- | --- |
| `env -u OP_SERVICE_ACCOUNT_TOKEN heavy mise run auto:hub-check` | **exit 0**, **35 tests OK**, 19.297s; retained APK/version/caller tests plus 11 AAB tests. Known temporary-fixture upstream warnings only. |
| `env -u OP_SERVICE_ACCOUNT_TOKEN heavy pnpm --filter @holocene/api typecheck --incremental false` | **exit 0** against existing exact-worktree dependencies/declarations. |
| Same for `@holocene/web` | **exit 0**. Incremental disabled to avoid repository cache writes. Both pnpm commands warn about unresolved `${NPM_TOKEN?}` in the user npmrc; no install/network dependency operation was needed. |
| Independent existing-artifact/compiled-resource script | **exit 0**; all identity, hash, adaptive/vector, density pixel, presence and signature assertions passed. |
| Actual hub manifest + task conformance + existing AAB readback | **exit 0**, as above. |
| Independent scratch CLI probes | **harness exit 0**, five probes below passed. Exact candidate scripts were copied unchanged; only external op/gradlew and fixture data were substituted. |
| Real cached Gradle synthetic-secret probe through exact mise task | **harness exit 0**; real Gradle **8.11.1** offline execution reached the controlled failure, adapter **exit 1** as expected, output redacted, device credential absent, partial AAB/private home removed. |

Additional adversarial CLI probes, not just summary review:

1. A distinct real throwaway JAR signer supplied through hub refs **and its matching distinct upload pin** succeeds (**exit 0**), with `play_acceptance: unverified`.
2. Duplicate ZIP member in a signed fixture is refused (**exit 1**) and the built artifact is removed.
3. Signed truncated protobuf manifest is refused (**exit 1**) and artifact removed.
4. Fake vault failure that emits a synthetic signing password on stderr is refused (**exit 1**) before Gradle, without logging that value; stale artifact removed.
5. Exact committed `auto:hub-aab` mise task is interrupted with **SIGTERM after a partial AAB exists**, with a sleeping child and a detached daemon ignoring TERM. Adapter/mise exit **1**; partial AAB, keystore and private Gradle home disappear, all owned children stop, authority bytes unchanged.

The additional real-Gradle probe used the cached distribution directly behind a fixture wrapper, an isolated minimal Gradle project and fake op. It exercised the real single-use daemon and secret-bearing failure output without any native rebuild, credential read or download. No synthetic fixture is presented as a real app build.

## Existing real artifact readback

| Artifact | SHA256 |
| --- | --- |
| Debug APK | `d7fbdfe0c0b01197c21c81e48499d2531b43f35456404fcfc502d230025dcc93` |
| Signed release APK | `5161861d914bb71693538639544d7cb19f93ed1334faf7bfe727b409ad6e2369` |
| Signed AAB, 1,204,864 bytes | `37401bc2d18a678ecf1a75461009b000d7a16f140e7b40b5eb437059800a5ff3` |

Actual release APK and AAB share the single signer `90d276cb82ddb16e72386c5d07c32de35396dc12723c61d9b9e5329703bfca17`. Candidate inspection and the hub both read AAB package `io.automaticai.holocene`, code **13**, name **0.2.11**. The recorded supervisor hashes match the currently present outputs exactly. No new expensive native build was run; the final commit's failure-path cleanup is covered by independent execution, not a false claim of rebuilt release bytes.

## Verification limits and delivery gates

- **Reviewed source integration/build-hook prerequisite: PASS.** The accepted launcher is unchanged and packages beside Wingman; APK behavior/path is preserved; AAB build-only contract and cleanup are exercised; API/web typechecks pass. MOBI56 AC2's app-owned prerequisite is present, not the entire mobile/store lifecycle.
- **Not established:** a fresh Android build by this reviewer; provenance beyond the inspected outputs and recorded supervisor build evidence; a new visual or installed-device test; actual vault secret absence rechecked against the live value (this reviewer made no vault read); Play upload-certificate registration/acceptance; store listing/publisher qualification; hub policy activation; delivery or installed readback. None was silently promoted to a passing live release claim.
- MOBI54 activation and MOBI56 listing/upload-certificate qualification/publisher remain separate ownership work. This technical approval is not a reason to bypass them or to create an app-local uploader. Mobile versions still ship only through mobile-deploy-hub.
- Initial reviewer artifact harness attempts failed on aapt output-format assumptions (redundant qualifier, omitted values, optimized release PNG bytes, and spec-vs-value resource matching), not candidate code. Corrected scratch-only inspection reads resource tables, compiled vectors and decoded pixels; final harness exits **0**. Ambient PYTHONPATH pointed system Python at incompatible Hermes Pillow; `python3 -I` used the already-installed system Pillow, without installation.

## Reviewer files

All report/probe artifacts and logs are under `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/`:

- `holoc86-independent-review.md` (this report).
- `holoc86-independent-hub-check.log`, `holoc86-independent-api-typecheck.log`, `holoc86-independent-web-typecheck.log`.
- `holoc86-independent-artifacts.py` / `.log`, `holoc86-independent-hub-contract.log`, `holoc86-independent-debug-resources.log`, `holoc86-independent-release-resources.log`.
- `holoc86-independent-probes.py` / `.log`, `holoc86-independent-real-gradle-probe.py` / `.log`.

No application/repository file was modified. Reusable review lessons were appended only to the active holocene-pm profile's `mobile-hub-adoption-quality` skill (cancellation after artifact creation, pinned-hub compatibility, optimized resource inspection); no other profile memory was modified.
