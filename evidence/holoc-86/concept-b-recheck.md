# HOLOC-86: pre-release recheck after the concept B icon (2026-12-04)

The last recorded Auto check (handback.md, merge cac9d66) predates the concept B swap (107b3cb,
HOLOC-87). This reruns the secret-free checks on main and inspects a fresh debug build. No release,
signing, version bump or device install was done; the release itself waits on MOBI-54.

Source: holocene main at 2f80dab plus the test fix in the same commit as this file.

| Check | Result |
|---|---|
| `env -u OP_SERVICE_ACCOUNT_TOKEN heavy mise run auto:hub-check` | 35 tests, OK |
| `env -u OP_SERVICE_ACCOUNT_TOKEN heavy mise run auto:check` | Python tools 97 tests OK (4 skipped); Gradle `testDebugUnitTest lintDebug assembleDebug` BUILD SUCCESSFUL |
| `aapt2 dump badging app-debug.apk` | `io.automaticai.holocene`, versionName `0.2.11`, versionCode `13`; icon `res/mipmap-anydpi-v26/ic_launcher.xml` |
| `aapt2 dump resources` | `drawable/ic_auto_background`, `ic_auto_foreground`, `ic_auto_monochrome` present; `mipmap/ic_launcher` and `ic_launcher_round` at every density |
| `git diff --name-only 107b3cb HEAD -- apps/auto/app/src/main/res` | empty: the packaged resources are exactly concept B |
| dex class names | `PadTabs`, `SessionFocusClient` (Wingman tab, HOLOC-36), `PadDigestClient`, `DeviceCredentials` (HOLOC-51/73) compiled in |

Debug APK sha256 prefix: `8b91f86c3253e8a3` (built 2026-12-04 13:21 local, not published).

## Fixed on the way

Every Auto check had failed since 2026-12-02 on one test,
`test_web_workflow_preserves_original_except_name_and_self_path`. It compared the live
`deploy-web.yml` with the HOLOC-82 migration's expected output, so the deliberate edge-retry change
(e5ac347) broke it. The test now reads the workflow as the migration commit 64dd394 left it: the
migration proof is unchanged, and later web-deploy edits no longer fail the Auto check.
