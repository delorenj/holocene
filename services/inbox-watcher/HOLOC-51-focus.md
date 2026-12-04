# HOLOC-51 selected-agent focus candidate

Level: any registered memo-capable agent and its exact Jev source session (`belsky-doctrine`). No agent-specific assignment or alternative session detector is introduced.

## Boundary and release gate

The server side is **live since 2026-11-29 (HOLOC-73)**: Jev's digest reader, this consumer and the Traefik route are installed and answering; see "Live wiring (HOLOC-73)" below. The Auto app side is on main too (HOLOC-73 `3cdb9d4`): `AgentPadHost` builds `PadDigestClient.production()` from the build-time `holocene-auto` device credential. It reaches the car only with the next hub-built Auto release, which waits on MOBI-54. The review-time notes in this section describe the contract the live services enforce.

- Jev owns the extractive roughly two-sentence digest and newest eligible source/session choice. The read-only source contract is `~/.agents/tools/jev-clairic/docs/agent-session-digest.md`.
- `pad_digest.py` is the bounded authenticated consumer. It listens on loopback by default (`HOLOCENE_PAD_DIGEST_BIND`; the live unit names the docker0 gateway `172.17.0.1:8769` so Traefik in Docker can reach it, never `0.0.0.0`). It relays to Jev's `GET /v1/agent-session-digest` at `127.0.0.1:8768`, forwarding the authenticated device bearer, and keeps the Jev origin loopback-only whatever the bind. It does not create a clock, model, bus fact, memo or bucket object, and it is not itself a proxy: it serves only its own two paths.
- Private GET `/v1/pad-digest?agentId=...` accepts optional `sourceSessionId`. `/v1/pad-summary` additionally requires exact `sourceSessionId` and `digestId`. Unknown/duplicate query fields, invalid identities and non-roster agents fail closed. Anonymous/wrong credentials get generic 401 before source access.
- Available records require agent/session/thread/event attribution, independent timezone-aware source/projection ages <2 hours, ≤1200 text characters and ≤16 source IDs. Both Jev's ISO offsets and `Z` are accepted; naive timestamps fail closed. Digest identity hashes immutable substance, not projection refresh timestamps. A separate absolute expiry is the minimum of the three timestamps plus TTL. Summary re-reads that exact session/version and re-resolves voice after rendering, then rechecks expiry immediately before return. Changed/stale source or voice never plays.
- Summary synthesis uses the existing Auto `Desk.voice_choice` resolver: registered Flume/Hermes rendered `tts.voice`, then nested `tts.vox.voice`, with the existing emergency/catalog fallback. No retired transport/tile voice override. Unknown available voice yields labelled unavailability, never invented speech.
- JSON source reads are ≤16 KiB, decoded audio ≤2 MiB, two concurrent consumer requests, no redirects, bounded HTTP/TTS waits. Source connect/headers/body/decoding share one monotonic five-second deadline; request-local socket shutdown prevents a dripping peer renewing it. Native response reads are ≤3 MB with origin/path allowlists, a total five-second digest / thirty-second summary deadline, and bearer kept out of JS. No-store responses; no request/body logging or persisted summary audio.
- `holocene-pad-digest.service` is an **enabled user unit** (`HOLOCENE_PAD_DIGEST_ENABLED=1`, Install target, `Restart=on-failure`, ordered after `jev-digest-serve.service`). The executable still refuses without that opt-in or without any provisioned device. Secrets are never in the unit or any file: see "Live wiring (HOLOC-73)".
- `AgentPadHost` uses `PadDigestClient.production()`, built from `DeviceCredentials.fromBuild()` (the `holocene-auto` secret resolved at build time by the hub adapter; never in JS). A build without that secret has no usable client and fails closed. Only a debuggable test host can replace the client. The authenticated HTTPS ingress exists (below). Never expose the loopback read anonymously through Pad's origin: the route carries the bearer check, and nothing else of 8768/8769 is exposed.

## UI/native behavior

Explicit tile/wheel selection hides the grid and retains avatar/name top-left, current work-state label, source age, Replay summary and Record for the selected agent. Remembered selection stays on the grid and silent. Back restores current HOLOC-29 ordering without forcing a scroll. No new recurring clock: digest age/quiet refresh reuse the existing roster clock.

Only the first available digest delivered for a deliberate entry can request speech; transient misses keep that entry pending, including across the quiet roster refresh. Identical agent/session/version is not narrated again during that page lifetime. After a valid result or explicit cancellation, background refresh is silent; Replay is deliberate and bound to the displayed version. Missing/stale/invalid/unavailable source stays labelled without substitution. Focus state and digest text both obey host NO_TEXT.

Summary bytes use the existing native `SpeechHost`/`SpeechArbiter` and `ReplyPlayer`, not a memo/reply impersonation or second audio player. The exact source/projection expiry travels through the native bridge into the summary utterance; both queue start and the prepared player's actual start check it. Replies retain their existing no-deadline behavior. Summary cancellation/generation invalidation occurs on switch/back, record-start, page/host/visibility change, call interruption and reply delivery. Audio-focus transient loss stops summaries (replies retain their existing pause/resume policy). The existing recording closure captures target/key before mic startup and refuses retargeting while arming/recording.

Public `/api/pad/activity` adds only an allowlisted state enum to HOLOC-29's narrow projection. The canonical hub fold supplies Thinking, Waiting for you, Idle, Failed and Unknown. Using tool additionally requires a fresh identified open tool lifecycle within the exact profile session; matching tool completion, turn/session completion and failure clear it. Source failure and expired evidence never claim idle/thinking. Internal tool/session identities remain private.

## Regression map

| Criteria | Executed coverage |
| --- | --- |
| 1, 6 | `tests/focus.browser.mjs`: restored-silent selection, focus/back/A–B–A, no selection capture/upload, record target held through startup/wheel/refresh |
| 2, 3 | `test_pad_digest.py`: actual authenticated/anonymous HTTP handler, bounded real source transport, attribution/session/version/stale/missing/future rejection; `PadDigestClientTest` real loopback native transport |
| 4, 5 | Browser deliberate-once + silent refresh + Replay; real `Desk` voice assignment/fallback fixtures; post-render voice/source revalidation; `PadDigestBridgeTest`, `SummaryFocusTest`, `SpeechArbiterTest` cancellation/generation/no-overlap/mic controls; existing call wiring harness executes the real extracted handler |
| 7 | `pad-focus.test.ts`: actual SQLite scalar extraction through canonical fold + Pad projection; fresh/expired work/completion/HITL/failure/tool lifecycle, peer/session isolation. Browser all labels and outage |
| 8, 9 | Both built-asset browser suites: 1280×720, 1024×600, 800×480 focus geometry; same-viewport HOLOC-29 parked/driving density, NO_TEXT/noVideo/reduced-motion and independent activity settlement |

Required checks: API/web typechecks; API tests; Pad typecheck/unit/Vite build; watcher digest/pipeline/inbox tests and assigned-voice tests; Android unit/lint/debug assembly. Build Pad with its programmatic Vite build in the worktree, **not** `mise run pad:build` (that deploys).

## Repaired candidate checks (2026-11-27)

All executions below used the isolated `holoc-51-focus` worktree with test-only credentials and loopback fixtures. No deployment or live digest access occurred.

| Check | Observed result |
| --- | --- |
| API/web `pnpm --filter @holocene/{api,web} typecheck` | PASS; inherited missing npm environment interpolation warning |
| `pnpm --filter @holocene/api test` | 391/391 PASS, including canonical active-worker reconciliation |
| Pad `pnpm exec tsc --noEmit`, `npm test`, programmatic Vite build | PASS; 110/110 units |
| Built `tests/focus.browser.mjs` and `tests/activity.browser.mjs` | Both PASS, including unavailable→first available narration, refresh after host cancellation staying silent, and NO_TEXT focus state |
| `python3 -B -m unittest -v test_pad_digest` | 13/13 PASS; actual Jev producer→authenticated consumer HTTP, anonymous denial, offsets/naive/stale/future timestamps, final-voice expiry, real slow-drip headers/body, admission-slot recovery and malformed request-target refusal |
| `ANDROID_HOME=… ./gradlew --offline :app:testDebugUnitTest :app:lintDebug :app:assembleDebug` | PASS; XML reports 211 tests, 0 failures/errors/skips; real bridge→arbiter queued-expiry test and native five-second slow-drip headers/body tests |
| `git diff --check` | PASS |
| Consumer start with opt-in and device map unset | Expected exit 1: private digest reads disabled (no devices) |

The independent review probes were read and rerun **unchanged**, with source SHA-256 checks before/after. They assert the original defects, not success, so nonzero exits are not reported as passing tests:

- `real_jev.py`: actual Jev is available with `+00:00`; corrected consumer returns 200 available, making its expected-503 assertion fail. The repository integration regression additionally exercises the downstream HTTP handler and anonymous 401.
- `state-probe.mjs`: canonical delegating/working and Pad working now agree, making its expected-idle assertion fail.
- `consumer_edges.py`: observed final-voice expiry now returns 409 with source stale, making its expected-200 assertion fail. Its separate fragment probe also exposed request-target normalization; the consumer now rejects fragment/absolute targets before source access, covered through raw HTTP in the repository test. A final unchanged rerun therefore stops at that earlier expected-200 assertion.
- `slow_source.py`: the seven-second source now raises `TimeoutError("source deadline")` instead of returning late. The repository test measures bounded header/body waits and verifies reusable admission slots after three failures.
- `NativeSlow.kt`: actual native read returns null at 5023 ms instead of late bytes, making its expected->6000-ms success assertion fail; the fixture peer then gets Broken pipe. Both header and body variants pass the repository transport regression.
- `QueueFreshness.kt` / `run_queue.py`: the frozen probe cannot compile against the corrected expiry-bearing playback callback (two arguments vs three). It was not edited or counted green. `PadDigestBridgeTest.summaryExpiryIsRecheckedBehindCueThroughRealBridgeAndArbiter` recreates its 7,199,000→7,201,000-ms race using the actual bridge and arbiter, covers an earlier projection deadline, observes no summary start, and verifies an ordinary reply still starts. `SummaryFocusTest` checks actual-player deadline policy at before/equal/after expiry.

Repair logs and oracle hashes are under the active profile's `$TMPDIR/holoc51-repair-*`. The independent probe files retain their original bytes.

## Historical broader checks, not rerun for this repair

The original candidate passed `test_pad_digest test_converse_pipeline` (72/72). The unsafe full watcher/assigned-voice suites were **not rerun** for these repairs. Their previously observed inherited failures remain visible, with no expectation weakening:

- The combined `test_pad_digest test_converse_pipeline test_inbox_watcher` run reported 292 tests, 291 passing and `EarshotMirror.test_a_browser_sender_goes_to_the_phone_at_once` failing (expected one proxy call, observed two). The single test reproduced unchanged with the base `15af930` watcher loaded.
- `test_serialized_real_tts_gate_stale_cue_cannot_mutate_rendered_final` timed out in its queue helper at line 698 on both candidate and base `15af930`.
- An inherited HOLOC-54 audit-harness assigned-voice run reported 52 tests with one failure and 45 relative-dirfd cleanup `PermissionError`s under Python 3.14. That harness run is not a passing product check; the isolated digest suite above is green.

## Parent-owned gates after independent review

Commit/merge/push the exact reviewed candidate, then use existing `mise run deploy:web-api` / `deploy:api` / `deploy:web`; Pad through `mise run pad:build`. Auto ships only via mobile-deploy-hub (`mise run deploy`), never a hand-installed release. Verify public rendered UI and approved native host after deployment. This candidate's browser/loopback/native-unit fixtures do not claim live acoustic or device-adoption proof. The live server is answered and running (HOLOC-73); live acoustic and device-adoption proof still wait on the Auto app consuming its secret.

## Live wiring (HOLOC-73, 2026-11-29)

Level: the per-device credential for **any** Holocene Auto native-host consumer (`belsky-doctrine`). One device id -> secret map, enabled for device `holocene-auto` first; the digest read is its first consumer and the Wingman session-focus routes (HOLOC-36) are next.

```
Auto native host --Bearer--> https://agent-pad.delo.sh | agents.delo.sh
  /v1/pad-digest, /v1/pad-summary ONLY  (Traefik file route agent-pad-digest, priority 1000, no google-auth)
  -> host.docker.internal:8769 = 172.17.0.1:8769   holocene-pad-digest.service   pad_digest.py
  -> 127.0.0.1:8768                                jev-digest-serve.service      jev-rollup serve
  -> ~/.local/state/jev-rollup/agent-session-digests.json  (written by the Candybar `jev-rollup tick`)
```

- **The secret.** One 48-character value in DeLoSecrets, `op://DeLoSecrets/Holocene Auto digest device/secret` (OpenBao item `tr8zqze67sgjg7uvww2qwwzg0v`). It is never printed, committed or written to a file. Each service reads it at start through `op run --env-file=...env.op`, so it exists only in that process's environment.
- **The device map.** `JEV_DIGEST_DEVICE_<ID>=op://...` is device `<id>` (lower-cased, `_` -> `-`): `JEV_DIGEST_DEVICE_HOLOCENE_AUTO` is `holocene-auto`. `op run` resolves only whole-value refs, which is why a device is one env var and not a JSON map. The legacy `JEV_DIGEST_DEVICES` JSON map is still read, and a variable overrides a JSON entry of the same id. An unresolved `op://` string is refused as a credential. The Holocene side is `device_credentials.load_devices()` (shared by every Auto native-host consumer); Jev's side is `jev_session_digest.device_credentials()`, the same convention. **To add a device (or rotate the secret): add one line to `holocene-pad-digest.env.op` here and to `jev-digest-serve.env.op` in `~/.agents/tools/jev-clairic/systemd/`, then restart both units.** Both services must hold the same secret because the consumer forwards the bearer to Jev.
- **Units.** `jev-digest-serve.service` (`~/.agents/tools/jev-clairic/systemd/`, loopback 8768) and `holocene-pad-digest.service` (this directory, 172.17.0.1:8769), each installed with `systemctl --user link` then `enable --now`. Neither adds a clock: Jev's snapshot is written by the existing Candybar tick. `op run` strips `OP_SERVICE_ACCOUNT_TOKEN` from the child, so the consumer also gets `VOX_API_KEY` from its env file (an in-process `op read` of `VOX_API_KEY_REF` cannot work under `op run`); without it `/v1/pad-summary` answers `voice_unavailable`.
- **Ingress.** `~/docker/core/traefik/traefik-data/dynamic/agent-pad-digest.yml`: `(Host(agent-pad.delo.sh) || Host(agents.delo.sh)) && (Path(/v1/pad-digest) || Path(/v1/pad-summary))`, priority 1000 over the Host-only `agent-pad` router, `websecure`, letsencrypt. `Path`, not `PathPrefix`: `/v1/pad-digest/`, `/v1/agent-session-digest` and everything else fall through to the Pad site (404). Port 8768 and every other 8769 path stay unexposed.
- **Bind address.** `HOLOCENE_PAD_DIGEST_BIND` takes one literal interface address (default `127.0.0.1`); `0.0.0.0`, `::`, multicast and hostnames are refused. The unit sets `172.17.0.1`, the pattern `form-intake` and `target-watch-sink` use.

Verified against the public route on 2026-11-29 with agent `33god-pm`: anonymous 401 and wrong bearer 401 (`{"error":"unauthorized"}`, `Cache-Control: no-store`), correct device bearer 200 (`status: available`), `/v1/pad-summary` without `sourceSessionId`/`digestId` 400 `invalid_request`, with them 200 `available` carrying vox audio, a non-roster agent 404, POST 405, and the unrouted paths above 404 from the Pad site. Tests: `python3 -B -m unittest -v test_pad_digest test_device_credentials` here, `python3 -B -m unittest discover -s tests -p 'test_agent_session_digest.py'` in the Jev tool.
