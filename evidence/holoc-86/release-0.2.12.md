# HOLOC-86: Holocene Auto 0.2.12 released through mobile-deploy-hub (2026-12-05)

## Release

| Step | Evidence |
|---|---|
| Hub | v1.2.73 (`7ee7330`), `v1` points at it; its tag records strict dry runs green for all 7 apps incl. `delorenj/holocene` (run 47525383531) |
| Dry run | `mise run deploy` at main `40c9f58`: green, run 47540631049 |
| Real release | `mise run deploy --dry-run false`: green, run 47541267586; hub bump commit `dcd2529 chore(release): v0.2.12` |
| Jobs | gate, plan, android, deliver-android, announce: success. play-listing / play-readback / ios: skipped (Play is MOBI-56) |
| Hub completion | `HUB_COMPLETION COMPLETE holocene-auto 0.2.12 (14): no required targets` |
| Published | `HUB_PUBLISHED holocene-auto 0.2.12: holocene-auto/0.2.12/holocene-auto-0.2.12-14.apk; holocene-auto/latest.json` |

## The published APK (read back through the tailnet install route)

Fetched `https://big-chungus.burro-salmon.ts.net:8794/install/holocene-auto/android` (302 to a signed
`s3.delo.sh/builds/holocene-auto/0.2.12/...apk` URL; the bare public URL answers 403, as a private app should).

| Check | Result |
|---|---|
| sha256 | `542c7c0136066c3ab93ddf17075af7485856c5b457aa607c085ba879924bf18a`, equal to `latest.json` |
| `aapt2 dump badging` | `io.automaticai.holocene`, versionName `0.2.12`, versionCode `14`, label `Holocene Auto` |
| `apksigner verify --print-certs` | signer SHA-256 `90d276cb…bfca17`, equal to the hub policy pin |
| Concept B icon | `drawable/ic_auto_{background,foreground,monochrome}`, `mipmap/ic_launcher(_round)` packaged; the foreground's pathData `M38,36h10v13h12V36h10v36L60,59H48v13H38Z` is identical to `apps/auto/app/src/main/res/drawable/ic_auto_foreground.xml`; `git diff 107b3cb dcd2529 -- apps/auto/app/src/main/res` is empty |
| Wingman tab | dex strings include `PadTabs`, `SessionFocusClient`, `Wingman`, plus `PadDigestClient`, `DeviceCredentials` |

## Device truth: PENDING, not installed

The policy target is `res-holocene-auto` = the Honda AAOS simulator `emulator-5554` ("Holocene Honda AAOS").

1. At release time the simulator was off: `latest.json` device `pending`, reason `not on adb port 5037`.
2. Started it with `mise run auto:sim`. It boots with Holocene Auto in the foreground, so catch-up waited
   (`is on screen ... the install waits for a pass when it is not in use`). Pressed HOME.
3. The next catch-up pass refused the install:
   `INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package io.automaticai.holocene signatures do not match newer version`.
   The simulator holds `0.2.11-internal (13)`, installed 2026-11-29 with a different (internal) signing cert
   (`5887662f`), not the hub's release signer. `adb install -r` cannot cross signers.

The hub behaved per contract: no uninstall, no data clear, reason recorded in `latest.json`. Getting 0.2.12 onto the
simulator needs a one-time uninstall of the internal-signed build (loses that install's app data), which this
ticket and hub policy reserve for the operator. After that, catch-up (or `retry`) installs and reads back.

The car itself gets native builds only through Play internal testing (MOBI-56); no Play action was taken.
