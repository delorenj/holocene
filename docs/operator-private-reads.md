# Operator private reads (HOLOC-112)

This is a source integration seam, not activation of the Genesis roster. The current API has no roster/context handlers; the Next endpoint returns 503 when they are absent. Production sign-in also requires the independently managed HOLOC-106 Google audience, operator email and exact browser origin on both services. Missing configuration is unavailable, never successful authentication. This change does not enable enrollment or configure OAuth.

## Boundary

`operatorSignIn` in `apps/web/app/operator-auth/operator-auth.ts` loads only `https://accounts.google.com/gsi/client`, initializes GIS with the public client ID, and renders one button with a random state. Pass an `AbortSignal` created before calling it; abort on unmount even while the GIS script is still loading. Its callback consumes one matching attempt; cancellation invalidates late responses and cleanup clears only its own button. The caller owns token lifetime: retain it only in component memory, clear on unmount/sign-out and never put it in storage, URLs, logs, server props or analytics. GIS is a global singleton: do not mount competing sign-in components concurrently. Enrollment can use the same helper with its existing one-use code/state lifecycle; its candidate needs explicit integration on its own branch.

`readGenesisPrivate(path, token)` posts JSON to the fixed same-origin Next route `/api/operator-private-read` with the ID token in Authorization. This controlled POST supplies a browser Origin, unlike a same-origin GET, which may omit it. Next demands the exact configured origin, JSON content type and one bounded `path` field, then issues the selected GET with the bearer and the configured Origin to the internal API. Next never accepts forwarded email, does not resolve Genesis credentials and does not authenticate the bearer; the API independently validates the Google issuer, RS256 signature against pinned Google JWKS, audience, expiry, verified email and operator allowlist. Origin is a browser cross-site guard, not a cryptographic identity: a nonbrowser can forge Origin, but cannot pass without a valid operator token. A stolen valid ID token remains a bearer credential until expiry; this is not proof-of-possession.

Exactly two semantic targets are accepted, with literal colons unescaped:

- `GET /api/modules/genesis/roster`
- `GET /api/modules/genesis/clients/<id>/context`, id `[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}`

The requested target is JSON string data, not part of the browser URL: percent encodings, queries (including empty `?`), slash aliases and other methods cannot be normalized into a different upstream identity. Next itself may normalize its own fixed endpoint URL before its handler; a raw-socket probe of `/api/%6fperator-private-read` returned 404 with no fixture read in Next dev. Such an alias is not an alternative protected-read identity. The handler accepts only its normalized fixed endpoint, exact Origin, content type and body, so any normalization does not let a caller choose another downstream method/path. The Fastify guard separately checks `req.raw.url` and method; tests include empty `?` over a real socket because Fastify inject normalizes it. Direct API requests without Origin are denied even with a valid bearer. The global HTTP policy strips wildcard CORS and bypasses anonymous OPTIONS for the two route namespaces, including encoded and malformed aliases.

## HOLOC-101 integration

In the preserved candidate's `registerGenesisRoutes`, construct `genesisPrivateReadGuard(configuredPrivateReadAuth(process.env))`, with an explicit injected config only in tests, and use it as the `onRequest` guard on **both** roster and context routes before any Genesis call or secret lookup. Remove the candidate's duplicated `protectedRead`, but retain its minimized projection, generic errors and private no-store semantics. Never return raw upstream envelopes or bearer material. Do not add routes, methods or identifiers to the allowlist without a reviewed contract amendment. Mount policy and guard tests against actual Fastify hook ordering. Its browser UI can use `operatorSignIn` and call `readGenesisPrivate` with a literal canonical path; validate client IDs before constructing it and clear the in-memory identity when leaving. Do not call existing unauthenticated direct rewrites as an identity substitute.

## Reproduce isolated browser proof

From `apps/api` after offline `pnpm install --offline --frozen-lockfile --ignore-scripts` and package builds:

```sh
PLAYWRIGHT_MODULE=/home/delorenj/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs \
CHROMIUM_PATH=/home/delorenj/.local/bin/google-chrome \
TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch \
node --import tsx verification/holoc-112-browser.ts
```

The harness generates an ephemeral RSA key in memory, starts a loopback fixture Fastify and a real Next server, isolates a fresh headless browser, and intercepts only the GIS URL with a fixture button. It transpiles the production helper for the test page and executes its actual state-bound GIS callback. Next forwards to the real API verifier with injected fixture keys; fixture handlers expose only synthetic projections and count reads. The harness checks successful roster and literal-colon context, missing Origin on direct same-origin GET, altered semantic paths and invalid/expired/wrong-audience/nonoperator tokens. No real Google session, production credentials, real Genesis transport or client records are used. Test-only injected keys are not selected by production environment configuration.

## Source verification results

For the repaired candidate: both workspace typechecks passed; the focused API command below passed 58 tests, and `pnpm --filter @holocene/web test` passed 302 tests, with no failures or cancellations. The browser harness command above exited 0 and printed `PASS: Next socket method denials and incomplete body deadline, no API requests`, `Raw socket encoded endpoint + canonical semantic target: HTTP 404`, and `PASS: GIS callback -> browser POST -> Next -> independent API verifier -> synthetic roster; GET lacked Origin and denied; colon context succeeded`.

```sh
cd apps/api
node --import tsx --test src/genesis-private-read-auth.test.ts src/genesis.test.ts src/session-focus.test.ts src/auto-enrollment.test.ts src/auto-enrollment-proof.test.ts src/auto-enrollment-integration.test.ts src/test-list.test.ts
```

The live configuration and actual Genesis client projection remain unverified; the synthetic fixture counters are not evidence of 101's eventual secret-provider ordering.

Next/API focused tests add missing/wrong/null Origin, forwarded-only identity, methods, query, aliases, no config and hook order. Real Next socket checks verify private no-store 405 responses for GET, HEAD, PUT, PATCH, DELETE and OPTIONS, and an incomplete request body times out without reaching Fastify. The input deadline is two seconds and 512 bytes; successful API responses must be valid UTF-8 JSON under 1 MiB and finish within ten seconds. Request cancellation is passed to both reads and upstream fetch. The harness creates ignored `.next` files inside this worktree; it does not use host browser profiles. The fixture read counter proves only fixture-handler isolation, not the future HOLOC-101 secret-provider/transport boundary. Independent spec and quality reviews, landing/deploy and authorized live nonclient proof remain separate gates; a redirect to Google is not live proof.
