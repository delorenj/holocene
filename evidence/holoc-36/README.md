# HOLOC-36 — Wingman session-focus repair evidence

Candidate: branch `holoc-36-wingman`, tip = the commit that adds this file
(merge base with origin/main: `30f0040`; pre-repair head `d74184c`).
Scope: implement/test/commit/push only. No main landing, no live deployment,
no service restarts, no credential changes, no Plane writes.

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

## Commands and results (this worktree, 2026-11-30)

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

## Remaining work (explicitly NOT done here)

Deployment and acceptance belong to the parent after independent review:
landing to main, API env wiring (`services/session-focus/holocene-focus.env.op`
template), Wingman `focus-serve` process supervision, narrow ingress
publication, pad build/publish, and Auto release via mobile-deploy-hub dry-run
then approved invocation. Step-by-step handoff:
`services/session-focus/README.md`. Live UI/API and hub-installed native
acceptance are open gates, not established by these local fixtures.
