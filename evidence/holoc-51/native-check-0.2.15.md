# HOLOC-51 / HOLOC-36: native runtime check on the Honda AAOS simulator (2026-12-05)

Target: the hub policy target `res-holocene-auto` = `emulator-5554` ("Holocene Honda AAOS", IVI-SYSTEM, API 33).
Every build below was released and installed by mobile-deploy-hub (`latest.json` device status `installed`, by `deploy`).

## Three releases to get here

| Version | Hub run | Launch | Cause / fix |
|---|---|---|---|
| 0.2.12 (14) | 47541267586 | crash: `java.lang.VerifyError` in `SessionFocusClient.request` | non-local return inside `synchronized`; 3bbdfc1 only fixed one site |
| 0.2.13 (15) | 47547481367 | same crash | `finally { synchronized }` around inlined `use` put 7 `monitor-enter`s into `request`. 3d7a8ef moves every lock into `admit()`/`release()` and adds a dex gate to `auto:hub-apk`/`auto:hub-aab` (refuses own-code methods with >1 `monitor-enter`; proven against the crashing 0.2.13 APK) |
| 0.2.14 (16) | 47549104981 | no crash; Wingman + device auth pass; focus view said "Session summary unavailable" for every agent | Android's java.time rejects `Instant.parse("…+00:00")` (proven with `dalvikvm` on this simulator); the digest service sends `+00:00`, so `fresh()` was always false. f3ed498 parses with `OffsetDateTime` and guards `Instant.parse` out of Auto main sources |
| 0.2.15 (17) | 47551093698 | no crash; all checks below pass | |

The on-device `dex2oat --compiler-filter=verify` returned rc=0 on the crashing APK, so it is not a launch check; MOBI-63 tracks a hub launch smoke test.

## Device-key authentication (HOLOC-73 credential baked into the build)

| Request (from the app itself) | Result |
|---|---|
| `GET /api/session-focus/sessions`, `/projects` @ agent-pad.delo.sh (holocene-api log, 0.2.14) | 200 |
| `GET /v1/pad-digest?agentId=…` (captured on the Traefik → pad-digest hop) | 200 |
| `GET /v1/pad-summary?agentId=33god-pm…` (Replay summary) | 200 |
| same endpoints without the bearer | 401 |

## HOLOC-36 Wingman tab (0.2.14)

`wingman-tab-0.2.14.png`: third tab next to Agent Pad and Diagnostics; Session focus with Record, readback field and
explicit project picks; "Monitoring intent only. Nothing here dispatches, sends or schedules work."

## HOLOC-51 selected-agent focus view (0.2.15)

- `focus-view-digest-0.2.15.png`: selecting Grolf (`33god-pm`) hides the grid, keeps avatar/name top-left, shows the work
  state (Thinking), the two-sentence digest, "Source 8 min ago", an enabled Replay summary, "Record for Grolf" and "← All agents".
- `focus-view-missing-digest-0.2.15.png`: Holocene (`holocene-pm`) whose digest status is `missing` shows
  "Session summary unavailable" with Replay disabled: truthful, nothing substituted.
- Spoken path (logcat `HoloceneSpeech`): deliberate entry queued and played `summary:11` once (13:06:42 → 13:06:49);
  Replay summary played `summary:12` (13:07:03 → 13:07:10). Both `mic=idle`, no overlap.
- No `FATAL`/`VerifyError` in logcat across the session.
