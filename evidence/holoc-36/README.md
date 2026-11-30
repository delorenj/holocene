# HOLOC-36 — Wingman session-focus repair evidence

Candidate: `e3f3a3ea472fb5b2f7d4b5ce3c5db922718f38c1` (formerly branch
`holoc-36-wingman`, now on `main`). Initial candidate
`021c273886c3754ebab5a0a5eadd6753c4197a7a` was **fixes-required** on
independent review (see round 2 below). Main was merged in commit `30f0040`,
with main ancestor `bdea502b64c068f361c9ed76e4de4293a7d938c1`;
pre-repair head `d74184c`. No further main merge was performed in round 2.
The candidate-testing sections below describe the pre-publication scope; the
actual landing and deployment outcome are recorded at the end of this document.

## What the candidate is

Wingman session focus (WING-8 contract) as a monitoring-intent-only Agent Pad
surface (`?surface=wingman`), a device-bearer-secured Fastify adapter at
`/api/session-focus` proxying the loopback Wingman focus scope
(`http://127.0.0.1:8791/v1/session-focus`), and Holocene Auto native-host
plumbing reusing the existing HOLOC-73 `holocene-auto` device credential.
JavaScript never sees a bearer; Wingman sidecar (CF) credentials never leave
the API process. No action/dispatch/terminal/schedule capability anywhere.

## Mandatory independent-review fixes (all six)

1. **PadPrefs durability** — `PadPrefs.kt` KEYS allowlist now includes
   `wingman.session_id`; `PadPrefsTest.wingmanSessionSurvivesColdStart` proves
   set/get round-trip through cold start.
2. **Replace-after-reconnect priority loss** — editors fetch the project
   registry on open (`getProjects`), preserve unresolved/ambiguous mentions and
   explicit saved priority order; taps append in tap order, never registry
   sorting (`savedChoices`/`toggleChoice`, unit + browser tests).
3. **CORS exemption** — shared `http-policy.ts`: wildcard CORS/OPTIONS-204 only
   on non-focus paths; focus paths get `no-store` and no CORS headers. Wired
   into production `server.ts`; route tests inject the same policy hook.
4. **Frozen editor revision** — editor-open revision frozen; the 15 s
   background refresh never updates it while editing. 412/428 → re-read +
   reconfirm, never blind retry (browser test asserts one write with the
   frozen `If-Match: "3"` after a background revision bump to 4).
5. **Attention-first rollup + stall truth** — `projectLine` ranks
   attention > progress > unchanged across fresh observations; contract stall
   fields `state`/`reason`/`last_progress_at`/`unchanged_since` parsed and
   rendered verbatim.
6. **Upstream auth failure semantics** — upstream 401 invalidates the cached
   sidecar credential (rotation resolves on a later request) and 401/403/5xx/
   3xx map to generic 503; no browser-facing 401 from upstream, no replay.

Minor review items also addressed: capture refusal/listening/unavailable all
emit operator-visible state; remembered-session boot outage returns
'unavailable' (never falls through to first-use/create); UUID generation
feature-detects `randomUUID`/`getRandomValues`; `normSession` refuses
`intent != 'monitoring_only'` or `action_authorized != false` instead of
coercing; missing/mismatched ETag on session view refused; wheel/rotary pad
controls no-op on the Wingman surface (`control()` early-return + MainActivity
wheel-session gate); every scope response `no-store`; session id path
whitelist with strict UUID regex at API and native client.

## Native transport (HOLOC-73 reuse)

`SessionFocusClient.kt`: OkHttp, no redirects, no connection-failure retry,
strict method/path allowlist (projects GET; sessions GET/POST; item
GET/PATCH/PUT/DELETE with UUID regex), `If-Match` required and shape-checked
on mutations, production endpoint forced to `AgentPadPolicy.URL` HTTPS origin;
fixture loopback `127.0.0.1` only in tests. Bearer comes from
`DeviceCredentials.fromBuild()` (HOLOC-73 build-time injection); absent
credential = fail closed. `SessionFocusBridge` re-checks the trusted page
nonce/generation on admission, in-flight (cooperative cancel via tracked call
set) and completion; tab switch/navigation interrupts.
`focus-transport.ts` routes pad requests through `HoloceneNative.focusRequest`
on native and never falls back to anonymous fetch on a native host lacking the
capability; desktop same-origin fetch gets 401 by default (no anonymous
workaround). API authenticates per request via `focus-device-auth.ts`
(HOLOC-73-compatible `JEV_DIGEST_DEVICES` JSON + `JEV_DIGEST_DEVICE_<ID>`
overrides, whole-value `op://` refs resolved in memory, sha256
`timingSafeEqual`, unresolved/short/malformed refs refused).

## Initial candidate checks (021c273, superseded by round 2 below)

| Gate | Command | Result |
|---|---|---|
| API focused | `pnpm --filter @holocene/api exec node --import tsx --test src/session-focus.test.ts` | 7 pass, 0 fail |
| API full | `heavy pnpm --filter @holocene/api test` | 617 tests: 615 pass, 2 skipped, 0 fail |
| API typecheck | `pnpm --filter @holocene/api typecheck` | clean |
| Web typecheck | `pnpm --filter @holocene/web typecheck` | clean |
| Pad unit | `pnpm --dir apps/agent-pad test` | 137 pass, 0 fail |
| Pad typecheck | `pnpm --dir apps/agent-pad exec tsc --noEmit` | clean |
| Pad build | `pnpm --dir apps/agent-pad exec vite build` | ok, 307.70 kB (96.93 kB gzip) |
| Pad built-UI fixture | `node apps/agent-pad/tests/wingman.browser.mjs` (headless chromium-1255, isolated profile, loopback only) | PASS: native-only envelope; opening silent; registry on editor; priority/ambiguous retention; spoken correction; frozen revision + 412 reconfirm; attention/stall fields; cold reconnect outage |
| Android | `env -u HOLOCENE_AUTO_DEVICE_SECRET -u HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD -u HOLOCENE_AUTO_RELEASE_KEY_PASSWORD ANDROID_HOME=… JAVA_HOME=… heavy mise run auto:check` | BUILD SUCCESSFUL; `testDebugUnitTest` green; `SessionFocusClientTest` 3 tests, 0 failures (fresh XML) |

No secrets were present in the Android environment; Gradle output contains no
credential material. All fixtures are loopback/synthetic; no live duty, voice,
hands, surveys, bus publishers, services or Traefik/docker state was touched.

## Round 2 — independent review reproductions and repairs (2026-11-30)

Read the reviewer's `holoc36-review-021c273-auth-socket.mts` and
`holoc36-review-021c273-adversarial.mjs` in private scratch. The earlier passing
checks did **not** establish security for encoded static route aliases or
truthful refresh/create-recovery transitions. This repair closes those holes:

- **P1 auth/CORS:** `isFocusRequest` examines the **registered Fastify route**
  independently of raw URL spelling, plus a decoded focus-scope check for
  unregistered/OPTIONS paths. Encoded scope aliases are refused (404) before
  global anonymous OPTIONS handling. The same boundary strips CORS and sets
  no-store on replies. Session auth no longer depends on raw `req.url` prefix.
  Real `node:http` loopback tests use an **empty device set**, synthetic upstream,
  and both hook orders. The reviewer's encoded GET/POST/PUT/OPTIONS plus
  PATCH/DELETE/encoded UUID cases return 404; canonical anonymous requests
  return 401. All 18 socket cases have no-store/no ACAO and **zero upstream calls**.
- **P2 stale truth:** a failed refresh immediately marks retained monitoring
  unavailable/historical (guidance and observation fields remain visible).
  A pure display-only `monitoringAt` retains the producer's `max_age_seconds`
  and expires `observed_at`/`as_of` on a page presentation tick, even while
  refresh is in flight. Missing, invalid and future timestamps cannot claim
  current data. It only downgrades producer classifications, never runs a
  watcher/classifier or infers duty. A valid later read clears the failure.
- **P2 create recovery:** pending UUID and UUID-bound verbatim draft/ordered
  choices are separate durable keys (`wingman.pending_create_id`,
  `wingman.pending_create_draft`), not the last confirmed session key. Native
  PadPrefs allowlists them with a draft-specific 65,536-character cap (other
  key limits remain unchanged). Exact storage readback is required before
  POST. Cold startup is GET-only; only the authenticated upstream's
  `404 {"error":"session not found"}` restores the draft and offers explicit
  **Reconfirm create with same UUID**. The click re-reads before POST. 401,
  503, generic/router404 or invalid readback never create/replay. A successful
  pending GET resolves a lost response without POST and clears pending prefs.
  Partial/corrupt pending draft/id pairs fail closed. Existing pre-repair UUIDs
  whose draft was already lost cannot reconstruct prose; they remain read-only
  failures rather than guessing a draft or new identity.
- **Publication handoff:** optional `services/session-focus/wingman-focus.service`
  is a Holocene-owned foreground service runner only. It invokes the existing
  `%h/.local/bin/wingman focus-serve --port 8791` with explicit router PATH;
  no timer, duty dependency/start, edge route, secrets or service installation.
  Verified read-only: `command -v wingman` → `/home/delorenj/.local/bin/wingman`,
  realpath → `/home/delorenj/.local/share/uv/tools/wingman/bin/wingman`, executable
  test passed, `wingman focus-serve --help` returned the actual port interface.
  Parent install/start and verification commands are documented, not executed.

### Round 2 actual gates

All commands executed in the same worktree on the reviewed branch; no live
focus/duty process started and no credentials read for fixtures.

| Gate | Command | Actual result |
|---|---|---|
| Focus API/socket | `pnpm --filter @holocene/api exec node --import tsx --test src/session-focus.test.ts` | **8 pass**, 0 fail; includes 18 real HTTP canonical/encoded cases with no devices in both hook orders |
| API full | `heavy pnpm --filter @holocene/api test` | **618 tests: 616 pass, 2 skipped**, 0 fail |
| API typecheck | `pnpm --filter @holocene/api typecheck` | exit 0 |
| Web typecheck | `pnpm --filter @holocene/web typecheck` | exit 0 |
| Pad unit | `pnpm --dir apps/agent-pad test` | **139 pass**, 0 fail |
| Pad typecheck | `pnpm --dir apps/agent-pad exec tsc --noEmit` | exit 0 |
| Pad build | `pnpm --dir apps/agent-pad exec vite build` | exit 0, **311.38 kB / 97.94 kB gzip** |
| Built UI | `PLAYWRIGHT_MODULE=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc79-acceptance/node_modules/playwright-core/index.mjs CHROMIUM_PATH=/home/delorenj/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome node apps/agent-pad/tests/wingman.browser.mjs` | exit 0, **both PASS lines**: prior editor/capture/priority regressions; failed refresh historical; max-age expiry during stalled refresh; POST503 → native-pref-only cold startup → exact same-UUID draft/order reconfirm; 503/401/router404 read-only; pre-click uncertainty; accepted-pending cold GET and lost-response recovery without replay; prefs cleanup. Fresh Chromium contexts, zero anonymous API/external calls and zero page errors |
| Android full check | `env -u HOLOCENE_AUTO_DEVICE_SECRET -u HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD -u HOLOCENE_AUTO_RELEASE_KEY_PASSWORD ANDROID_HOME="$HOME/Android/Sdk" JAVA_HOME="$HOME/.local/share/android-studio/jbr" heavy mise run auto:check` | **BUILD SUCCESSFUL**; XML total **236 tests, 0 failures/errors/skips**; PadPrefsTest **5/5**, includes full draft >2048 chars, cold-start id/draft survival and cleanup/size bounds |
| Optional unit syntax | `SYSTEMD_UNIT_PATH="$PWD/services/session-focus:/usr/lib/systemd/user:/lib/systemd/user" systemd-analyze --user verify services/session-focus/wingman-focus.service` | exit 0, no output; validation only, no install/reload/start |
| Whitespace | `git diff --check` | exit 0 |

Benign environment issues: pnpm warns about unresolved local `${NPM_TOKEN?}`.
Unbounded unit search initially warned about an unrelated missing
`code-tunnel.service`; bounded unit search above validated cleanly. Generated
Pad dist/Android output stays ignored/uncommitted. Shared main's dirty
`_bmad-output/implementation-artifacts/bloodbank-events.jsonl` was preserved.
No new runtime/service configuration was applied and no secrets were emitted.

## Publication and independent final review (2026-11-30)

Independent final reviewer `sa-0-d458ab3a` **approved exact source SHA**
`e3f3a3ea472fb5b2f7d4b5ce3c5db922718f38c1` against
`021c273886c3754ebab5a0a5eadd6753c4197a7a`, with no source-review
blockers. This approval covered source and local fixtures, **not** deployment
acceptance. Independently reproduced encoded GET/POST/PUT/OPTIONS refusal
(404, no CORS, no-store, zero upstream calls) and all 18 real-socket cases
across both hook orders; verified browser outage/historical-monitoring and
recovery transitions, including cold start with native-only prefs retaining a
>2048-character verbatim draft and ordered projects; and ran eight focus API,
139 Pad unit and 21 focused native JVM tests, plus API/web/Pad typechecks and
a fresh Pad build. The worker's full API (618 tests, 2 skipped) and Android
(236 tests) suites were green. These are source/local-fixture checks, not
proof of live authenticated UI or device behavior.

The exact reviewed SHA was fast-forwarded to `main` and read back from
`origin/main`. The [Deploy Web/API run](https://github.com/delorenj/holocene/actions/runs/46418638623)
for that SHA succeeded (including API build/restart, web recreation, and hub
served check); CI succeeded too. Live API health returned 200. Public web
returned the expected Google sign-in 307, **not** an authenticated rendering
check. The live anonymous `/api/session-focus/projects` returned 401 with
`Cache-Control: no-store` and no `Access-Control-Allow-Origin`; tested encoded
GET/POST/PUT/OPTIONS focus aliases returned 404 with the same cache/CORS
boundary. This documentation-only closeout performed no app-code, ingress,
service, credential, or Plane changes.

The [mobile-deploy-hub dry run](https://github.com/delorenj/holocene/actions/runs/46419109596)
failed at its **preflight policy gate**, before build/version/artifacts:
released hub `v1.2.65` policy does not list `delorenj/holocene`. The exact
sanitized gate receipt is [mobile-hub-dry-run.json](mobile-hub-dry-run.json).
`MOBI-54` (In Progress, `agent:failed`) owns this hub-policy blocker and is
recorded as blocking HOLOC-36. Do not treat this failed dry run as release
approval or bypass the hub. No native release, install, or version bump occurred.

**Status: not complete; AC7 blocked.** Pad production build/publication,
narrow ingress, API environment wiring, focus-process installation, and live
authenticated UI are not done. Installed native behavior and real
microphone/playback overlap and device cancellation are also unverified.
The service/ingress handoff remains in `services/session-focus/README.md`;
its instructions have not been executed by this closeout.