# HOLOC-86: build-only Play AAB hook (MOBI56 AC2 prerequisite)

Holocene Auto gets an app-owned, build-only `android.bundle` hook so mobile-deploy-hub can build, sign and check a
Play AAB. MOBI54 owns hub activation. MOBI56 owns the Play listing, the qualification of the current upload certificate
and the publisher. This change neither uploads to Play nor claims that Play accepts anything.

Level (pillar `belsky-doctrine`): the build-only bundle hook and APK export now share one vault-signed Gradle path
(`signed_gradle`), so every Holocene Auto release artifact goes through the same secret handling, redaction and cleanup.
The hook takes the hub's standard `HUB_PLAY_*` contract as it stands, with no Holocene-specific pin or reference.

## Base

- Worktree `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-86-launcher-integration`, branch
  `holoc-86-launcher-integration`, HEAD `ad63a7680d58e756dcffd874d82ca5e08dd27fbb` (= `origin/holoc-86-launcher-integration`).
  Status was clean before this change.
- This change does not touch the icon integration or `evidence/holoc-86/integration.md`. `git diff HEAD` is empty for
  `apps/auto/app`, `apps/auto/icon-source`, `apps/auto/icon-evidence`, `.github`, `evidence/holoc-86/integration.md`,
  `apps/auto/tools/build_release_bundle.sh` and `apps/auto/tools/hub-version.mjs`. `icon-source/fal-original.png`
  still has SHA256 `41b816cd…3ad1b0c`.
- Version authority is unchanged and read-only: `0.2.11` / versionCode `13`.

## Hub contract read (read-only, `/home/delorenj/code/mobile-deploy-hub` at `ea4217c`)

- `tools/ci/lib/manifest.mjs`: `android.bundle` is a hook string and `android.bundle_artifact` a checkout path ending in
  `.aab`. `bundle_signing` is optional and takes `op://` references only.
- `tools/ci/lib/play.mjs` `playHookEnv`: the bundle hook gets `HUB_PLAY_PACKAGE` (the policy's `store_package`, or else the
  device package), `HUB_PLAY_UPLOAD_SHA256` only when the policy pins one, and `HUB_PLAY_SIGNING_*_REF` only when the
  manifest declares `bundle_signing`.
- `tools/ci/commands/android.mjs` / `lib/aab.mjs`: after the hook, the hub reads the bundle itself. Without a store split
  it checks only package and versionCode, and the signer is left for Play to judge. With a split it also checks the jar
  signature, exactly one signer, and that signer against `store_upload_sha256`.
- Hub `policy.json` has no `delorenj/holocene` entry. That is MOBI54's job, and this change does not alter it.

## Change

| Path | What |
| --- | --- |
| `apps/auto/tools/build_hub_aab.py` (new) | Build-only bundle adapter, `mise run auto:hub-aab`. |
| `apps/auto/tools/build_hub_apk.py` | Refactor only. `authority()`, `release_signing(refs)` and `signed_gradle(...)` are extracted from `build()`. The APK behaviour stays the same: same item, alias, password, keystore attachment, device secret, `assembleRelease`, redaction, private Gradle home, signal cleanup and apksigner/aapt check. `PACKAGE` is now a named constant. |
| `tools/ci/mobile-deploy.json` | Adds `"bundle": "mise run auto:hub-aab"` and `"bundle_artifact": "apps/auto/app/build/outputs/bundle/release/app-release.aab"`. It adds no `bundle_signing`. The hub's own `loadManifest` parses the file without error. |
| `mise.toml` | New `auto:hub-aab` task. The `auto:hub-check` description now names both adapters. |
| `apps/auto/tools/tests/test_hub_adoption.py` | The manifest-contract test now expects the two bundle keys. Adds `BundleAdapterTests` (11 tests). |
| `README.md`, `apps/auto/DEV.md` | Not changed: outside the owned scope. Their lines saying no AAB path exists and that `auto:hub-apk` is the only export are now stale, left for a docs owner. |

`build_release_bundle.sh` and `auto:release-bundle` stay retired and are not changed.

### Adapter behaviour (`build_hub_aab.py`)

1. It refuses any argument and any malformed hub request before it reads a secret:
   - `HUB_PLAY_PACKAGE`, when set, must be `io.automaticai.holocene`. A different Play app is never inferred.
   - `HUB_PLAY_UPLOAD_SHA256`, when set, must be a SHA-256 digest; plain or colon form is accepted.
   - The `HUB_PLAY_SIGNING_*_REF` variables come all three together or not at all, and each must be an `op://vault/item/field` reference.
2. The committed manifest must bind `android.bundle` and `android.bundle_artifact` to this hook and artifact. Its
   `android.signer_sha256` is the release-key pin.
3. It deletes any stale bundle at `bundle_artifact` before building, so a failed build never leaves older bytes where the
   hub looks.
4. Signing uses the existing `Holocene Android Auto release signing` item (its keystore attachment, one `key_alias` and
   password), read through op-router as before. If the hub ever passes `HUB_PLAY_SIGNING_*_REF`, the adapter reads those
   references as given; it never creates one. No new credential is added.
5. It runs `./gradlew bundleRelease --no-daemon --console=plain` through the shared `signed_gradle`. That means the same
   private `GRADLE_USER_HOME`, 0600 keystore in a private temp directory, redacted output, process-group and detached-daemon
   cleanup, and removal on every exit path.
6. The per-device credential (HOLOC-73) is never handed to the bundle build. A `HOLOCENE_AUTO_DEVICE_SECRET` or
   `_DEVICE_ID` inherited from the shell is removed from Gradle's environment. The secret is read once, only to prove it
   is absent: every bundle entry is searched for it, and the refusal never names the value. This guards against a
   constant-inlined class left by the APK export in the same Gradle build directory. It matters because the hub retains
   the AAB as a run artifact of this **public** repository (`gh repo view`: `PUBLIC`).
7. It checks the bundle itself. On any refusal it deletes the bundle and exits 1 with `HOLOCENE_AAB_REFUSED <what>`:
   - The base `AndroidManifest.xml` (aapt2 proto) has exactly one `package`, `versionCode` and `versionName`, and they equal `io.automaticai.holocene` and the authority's code and name.
   - Every payload entry has a digest in `META-INF/MANIFEST.MF`, and there is exactly one `.SF` and one signature block.
   - `jarsigner -verify` says `jar verified` with no unsigned entries.
   - `keytool -printcert -jarfile` shows exactly one signer.
   - That signer equals `HUB_PLAY_UPLOAD_SHA256` when the hub pins one, and the manifest's `android.signer_sha256` (the existing release key) otherwise. A bundle signed with the existing key is held to both.
8. On a pass it prints `HOLOCENE_AAB_SIGNER_VERIFIED`, then either `HOLOCENE_AAB_PLAY_UPLOAD_PIN matched <sha>` or
   `HOLOCENE_AAB_PLAY_UPLOAD_PIN absent ... Play acceptance of this signer is unverified (MOBI56 qualifies it)`. The last
   line is JSON with `artifact, package, version, android_code, signer_sha256, sha256, bytes, play_upload_pin,
   play_acceptance: "unverified"`.

**Signer verified is not Play acceptance.** The adapter proves which key signed the bundle and that it is the pinned
release key, which is also the APK signer. It cannot know whether Play Console accepts that certificate as this app's
upload key. Qualifying that is MOBI56's job. No `store_package`, `store_upload_sha256` or `bundle_signing` was pinned or
invented.

## Checks run by this carrier (local, hermetic)

- `env -u OP_SERVICE_ACCOUNT_TOKEN heavy mise run auto:hub-check`: exit **0**, **35 tests OK**: the 24 existing tests,
  including the APK adapter's redaction, SIGTERM and Gradle-home tests against the refactored `build_hub_apk.py`, plus the
  11 new `BundleAdapterTests`. The known git-guard warnings from the existing web-tag fixture interleave with one `ok`
  line. The fixture keystores are freshly minted with `keytool`, and `op`, `gradlew`, `git`, `gh`, `adb` and `curl` are
  fakes or traps. **This is not AAB, signing-key, Play or device proof.**
- New tests cover:
  - exact manifest binding (manifest and mise task agree, with no `bundle_signing`, store package or upload pin);
  - a build that is only `bundleRelease` and touches no git, gh, adb or curl;
  - a report that says `play_acceptance: unverified`;
  - the matching hub pin and package accepted;
  - refusal, before any secret or build, of the wrong `HUB_PLAY_PACKAGE`, a malformed pin, partial or non-`op://` refs, extra arguments and an unbound manifest;
  - refusal, with the bundle removed, of the wrong package, versionCode and versionName, unsigned, wrong-key, two-signer and wrong-upload-pin bundles, and a signed bundle carrying the device credential;
  - each signature layer on its own (smuggled entry, tampered payload, second signer);
  - hub references read as given, and held to the release pin when no upload pin is set;
  - a missing or malformed device secret refused before Gradle;
  - Gradle failure and missing output redacted, cleaned up and leaving no bundle;
  - an authority file left unchanged.
- Mutation check (scratch copies only): each of 13 single-line weakenings of the adapter makes at least one test fail.
  The weakenings were package refusal, upload pin, release pin, stale-bundle removal, versionName, coverage call,
  jarsigner verdict, one-signer count, manifest binding, credential scan, credential not passed, device secret to Gradle,
  and device-secret format.
- Historical cross-check, read-only on a scratch copy of the HOLOC-11 vault-signed AAB `926b2a6b…` (versionCode 6,
  `0.2.4-internal`): the adapter's parser and signature checks read package `io.automaticai.holocene`, versionCode 6 and
  signer `90d276cb…fca17`. That signer equals the manifest's current APK `signer_sha256`. The hub's own `checkBundleIdentity`
  and `verifyPlayBundle` read the same facts. Against the current authority (13 / `0.2.11`) the adapter refuses that old
  bundle. Appended, stripped and tampered copies are each refused.
- `mobile-deploy-hub` `tools/conformance.mjs` `checkTasks` against this `mise.toml` and both adapters: no findings.

During the first run of the new tests, one fixture dumped the full `env` of its fake Gradle, which included the real
`OP_SERVICE_ACCOUNT_TOKEN` of this session, and the failing assertion printed it into a scratch log. That log was
overwritten and deleted. The fixture now strips `OP_*`/`BW*` variables and records only `HOLOCENE_AUTO_*` variable
names. The suite was run with `OP_SERVICE_ACCOUNT_TOKEN` unset. Nothing was written to the repository. The token was
exposed only in this session's own tool output and a since-deleted scratch file. Whether to rotate it is the operator's
call.

## Supervisor's actual build-only verification

The carrier left real signing and exact-worktree typechecks to the supervisor. The supervisor verified:

- On this exact worktree, `heavy pnpm install --frozen-lockfile --ignore-scripts` exited **0** (393 packages reused, no lock/source changes). `pnpm --filter @holocene/bloodbank-client --filter @holocene/org-model --filter @holocene/module-sdk build` exited **0** to produce workspace declarations. Both `pnpm --filter @holocene/api typecheck` and `pnpm --filter @holocene/web typecheck` then exited **0**. Initial attempts before workspace package builds exited 2 on missing generated declarations; the final checks pass. Output is in profile scratch.

- `heavy mise run auto:hub-aab`: exit **0**, `BUILD SUCCESSFUL in 1m 28s`, 51 tasks (50 executed, 1 up-to-date). It built `app-release.aab`, SHA256 `37401bc2d18a678ecf1a75461009b000d7a16f140e7b40b5eb437059800a5ff3`, 1,204,864 bytes. Adapter verified package `io.automaticai.holocene`, versionCode 13, versionName `0.2.11`, and the single signer `90d276cb82ddb16e72386c5d07c32de35396dc12723c61d9b9e5329703bfca17`. Independently, `jarsigner -verify` said `jar verified`, `keytool -printcert -jarfile` showed one signer with that SHA256, and the hub's own `checkBundleIdentity` and `verifyPlayBundle` accepted the actual AAB against those identity/certificate inputs. The JDK also warned that its self-signed certificate lacks a trusted chain/timestamp and about ZIP JarInputStream inconsistencies; no Play acceptance is inferred. Build log is in profile scratch `holoc86-real-aab-build.log`.
- `heavy mise run auto:hub-apk`: exit **0**, `BUILD SUCCESSFUL in 1m 16s`, 48 tasks (17 executed, 31 up-to-date). `apksigner verify --print-certs` confirms signer `90d276cb82ddb16e72386c5d07c32de35396dc12723c61d9b9e5329703bfca17`; `aapt dump badging` confirms `io.automaticai.holocene`, versionCode 13 and versionName `0.2.11`. APK SHA256 `5161861d914bb71693538639544d7cb19f93ed1334faf7bfe727b409ad6e2369`. Log in profile scratch `holoc86-real-apk-regression.log`. These are build-only runs: no tag, upload, release, install or publisher action.
- Supervisor ran `env -u OP_SERVICE_ACCOUNT_TOKEN heavy mise run auto:hub-check`: exit **0**, all **35 tests OK** (24 retained plus 11 new). After the carrier's follow-up fail-closed fix below, the supervisor reran it on the final state: exit **0**, `Ran 35 tests in 20.471s`, `OK`. No tracked lock/source edits or changes to historical launcher files; original source hashes stay unchanged. The new diff passes `git diff --check`; historical icon raw-log whitespace remains preserved on earlier commits.

## Carrier review follow-up (after the supervisor's real runs)

- Scope: undid this carrier's own edits to `README.md` and `apps/auto/DEV.md`; both equal HEAD again. Their stale
  "no AAB path" lines are left for a docs owner. The change table above now says so.
- Fail-closed fix: if Gradle wrote `app-release.aab` and then failed (or a signal arrived), the bundle was left
  unverified where the hub looks. A refused bundle was already deleted. `build()` now deletes the artifact on every
  failure path of the signed build, not only on a refusal. `test_gradle_failure_and_missing_output_redact_clean_and_leave_no_bundle`
  gained a `partial` case (writes a well-formed signed bundle, then exits 3). With the deletion removed in a scratch
  copy, that case and every refusal test fail.
- Static secret review, no live run: refusals and reports name only package, version, path, signer SHA-256 and pin
  digests. Gradle output is redacted for the signing password and the device secret. `vault()` never relays op
  output. The device-credential refusal names the entry, never the value. jarsigner/keytool output is parsed, never
  printed. The new files hold no secret value.
- After the fix: `env -u OP_SERVICE_ACCOUNT_TOKEN heavy mise run auto:hub-check` exit **0**, **35 tests OK**
  (hermetic: fake op/gradlew, fixture keys). The real vault-signed AAB/APK runs above were not repeated. The only
  change since then is the failure-path deletion, which does not touch a successful build's bytes.

## Open, outside this scope

- MOBI54: a hub policy entry for `delorenj/holocene` and activation.
- MOBI56:
  - the Play listing;
  - qualification of the current upload certificate (whether `90d276cb…` is the registered upload key);
  - the publisher;
  - any `store_upload_sha256` or `bundle_signing` pins.
- Play acceptance, and any upload, release or install, are unverified and were not attempted.
