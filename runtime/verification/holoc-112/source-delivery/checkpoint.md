# HOLOC-112 source checkpoint — incomplete, not a review candidate

Branch `holoc-112-operator-bridge`, based on `3df5af8a14763f6d862abc78f420acd7aa050b93`. This checkpoint is partial; do not land or deploy it as HOLOC-112.

## What exists

- `genesis-private-read-auth.ts` provides a route-level Fastify guard using the existing Google RS256 verifier, an exact operator origin and canonical raw method/path checks. It permits only the roster and context GET identities, including literal colons in client IDs; no query, percent encodings, trailing slash or HEAD. No production handler uses it yet.
- `http-policy.ts` restricts wildcard CORS on matching route/URL namespaces and stops the global OPTIONS shortcut. Its interaction with aliases and malformed encodings still needs adversarial review; in particular, a malformed `%` prevents whole-path decoding in the current helper. Do not rely on this as complete alias coverage.
- The test fixture exercises genuine verifier keys, a read counter, both policy-hook registration orders and an actual socket for an empty query delimiter. Fastify `inject` normalizes an empty query, so it is not evidence for that case.

## Verified on this worktree

- `pnpm install --offline --frozen-lockfile --ignore-scripts` succeeded; built `@holocene/org-model` and `@holocene/bloodbank-client` locally for type resolution. Initial typechecks before installing dependencies failed; after building both packages `pnpm --filter @holocene/api typecheck` and `pnpm --filter @holocene/web typecheck` passed. Generated build and dependency files are ignored, local only.
- From `apps/api`, `node --import tsx --test src/genesis-private-read-auth.test.ts src/auto-enrollment.test.ts src/auto-enrollment-proof.test.ts src/auto-enrollment-integration.test.ts src/session-focus.test.ts src/test-list.test.ts`: 45 passed, zero failed/cancelled. The enrollment suite uses its existing isolated synthetic fixtures; it did not activate production enrollment.
- `node --import tsx --test src/genesis.test.ts src/genesis-private-read-auth.test.ts`: 15 passed. `git diff --check` passed before this checkpoint document.

## Remaining, executable next steps

1. Complete and review the private-path classifier against raw/encoded/malformed static prefixes and route aliases, including both production hook orders and actual sockets; keep unrelated Genesis client actions' CORS unchanged. Verify no wildcard headers on every private denial, including OPTIONS and not-found.
2. Build the shared browser GIS helper from the read-only HOLOC-106 candidate. Its credential must remain JS-memory-only; support its one-use callback/state discipline as well as the private-read consumer. Do not add or activate enrollment.
3. Build a narrowly scoped Next forwarding seam with exact raw target/method/origin enforcement. A same-origin browser GET can omit `Origin`; do not invent or trust forwarded identity. The API must independently verify bearer and remain guarded. Trace the actual Next request target because URL parsers/rewrites can normalize aliases before the API sees them; reject before normalization or explicitly prove preservation.
4. Run an isolated real-browser -> real Next -> real Fastify synthetic-key integration, not just injected bearer tests. No workspace MCP tools were exposed in this session; user authorizes a supported isolated headless harness. Do not attach host browsers, use real data, or upload artifacts.
5. Document HOLOC-101 wiring: replace candidate's local `protectedRead` with this guard only after bridge is complete; enforce it before any `genesis.call`/secret resolution, retain only minimized projection responses and no-store. Keep its candidate worktree untouched. Add tests for missing/bad/expired/audience/nonoperator, wrong/cross/null origin, forwarded user, method/path/query/alias, direct API and no-secret configurations at the real boundary.
6. Repeat API/web typechecks and relevant suites, self-review, then return the completed candidate for independent spec/quality review. Parent owns landing/deploy and live nonclient proof. HOLOC-106's missing live OAuth prerequisite remains pending; a sign-in redirect is not acceptance evidence.

No live configuration, permissions, secrets, Genesis client data, accounts, client sends, deployment or enrollment activation was touched.
