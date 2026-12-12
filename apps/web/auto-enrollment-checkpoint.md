# HOLOC-106 source checkpoint — independent review required, not accepted

- Candidate is this branch HEAD (`origin/holoc-106-enrollment-web`); inspect `git rev-parse HEAD` for its exact SHA. Integrated `origin/main` at `29d6b0f` (HOLOC-105 accepted and deployed, **enrollment disabled**) with merge `0a71c3b97948f408b1bbd29f4e90644edefe881e`. The resulting Next config has exactly one `/api/auto-enrollment/:path*` rewrite. No backend implementation was copied.
- Independent reviewer requested changes against `4efe8eba24df2d8a1c7c9f7c9fc74798911ab335`: stale GIS callback could approve a replacement code. The mounted regression reproduced the defect before repair: late synthetic result for A triggered a request for B. The repair creates a fresh 128-bit Web Crypto state for each code/button, captures state and code together, and accepts only the matching GIS callback; Change code, consumption and unmount invalidate the attempt. GIS initializes once per client/library instance instead of on every attempt. Missing crypto fails closed. No state, code or credential is persisted. See Google's [JS reference](https://developers.google.com/identity/gsi/web/reference/js-reference), `GsiButtonConfiguration.state` and `CredentialResponse.state`: returned state identifies the clicked button; multiple initialization calls replace the previous configuration. Real Google popup delivery remains unverified.
- Parent confirmed the actual `holocene-web` container lacks `HOLOCENE_AUTO_GOOGLE_AUDIENCE`; sign-in is currently not configured. HOLOC-105 is Done, not a speculative dependency hold. The runtime/OAuth owner must resolve the configuration under separate authority before real end-to-end use; this worker has no authority to do so.
- **Do not merge, deploy, enable enrollment, or accept** until independent review of exact candidate and the prerequisites below are satisfied. This work is source-only; no live enrollment, credential, permission, OAuth or activation change was made.
- Owned files: `apps/web/app/auto/enroll/{page.tsx,enrollment-app.tsx,enroll.css,approval.ts,approval.test.ts,render.test.tsx}`, `apps/web/app/hub/navigation-model.ts`, `apps/web/next.config.mjs`, `apps/web/package.json`, this checkpoint.

## Acceptance evidence and limits

1. **Phone entry:** source renders an accessible labeled numeric eight-digit code input and separate GIS operator confirmation. Static React rendering passed. A real phone/browser flow has not been verified; the isolated workspace MCP is not exposed in this worker. Parent is arranging browser inspection.
2. **Valid approval:** the real web `approveCode` function sends over loopback HTTP to the actual merged HOLOC-105 Fastify routes and SQLite `:memory:` store, using a locally signed synthetic RSA JWT and injected synthetic public keys. Actual backend verifier, exact origin and store are exercised: response exactly `{status:"approved"}` and web returns `approved`. No actual Google account, production ingress, native installation, or live enrollment is involved. Fixture issuer/registry throw if invoked.
3. **Authentication:** same loopback integration denies missing bearer, malformed token, wrong operator, expired token and wrong origin; the same pending code can subsequently be approved by the synthetic operator. Real Google/edge/Next authentication join remains unproven.
4. **Failure/retry:** actual backend join returns invalid for unknown, reused and expired codes; web tests cover malformed input, 400/409/401/403/429/503/redirect and malformed or unexpected success bodies. A partial JSON HTTP body stall aborts and returns unconfirmed after one request; a never-returning sender verifies the header deadline. Both fetch and body are inside the 15-second deadline. Ambiguous write outcomes are never automatically retried; UI asks operator to check installation before getting a new code. Actual phone error-state interaction remains unverified.
5. **Driving path:** web adds no parked-only restriction or car interaction. Actual `PadMode.DRIVING`/Honda simulator end-to-end proof and native voice/code path belong to HOLOC-107/108 and are not claimed here.
6. **Credential privacy:** approval sends only code plus transient operator ID token; backend synthetic response contains only approved status; browser never calls redeem. Source does not store installation credentials. Actual browser network, storage and log inspection remains required before acceptance; synthetic tests do not prove it.

## Checks

After GIS repair: API and web `typecheck --incremental false` passed; focused `test:enrollment` passed 7/7; `heavy pnpm --filter @holocene/web test` passed 307/307 with no cancellations; `heavy pnpm --filter @holocene/web build` passed and includes dynamic `/auto/enroll`; `git diff --check` passed. The mounted regression exercises the actual component with a synthetic latest-initialize GIS adapter, including Change code, stale/missing/mismatched state, fresh B, unmount and no localStorage writes. This is not a browser or actual Google proof. React emitted a multiple-renderers context warning because this test file uses both server rendering and react-test-renderer. pnpm reported existing `NPM_TOKEN` interpolation warnings, and Node warned SQLite is experimental. Build outputs and incremental caches are generated/ignored, not committed.

## Runtime blockers and executable next steps

Previous independent review of `4dda3d0` identified missing production web audience, unbounded body/headers, and enrollment tests absent from standard CI. The latter two are repaired; the runtime configuration join is not verified. Do not assume that Traefik's forwarded identity is a Google ID token or weaken either authentication layer.

1. Reviewer: check exact branch HEAD and latest `origin/main`; independently review protocol/error handling, the single rewrite, transient token/credential boundaries and timeout/no-retry behavior. Re-review any subsequent changes.
2. Runtime/OAuth owners: verify, under their authority, `HOLOCENE_AUTO_GOOGLE_AUDIENCE` in the **actual web container** matches the API's verifier audience; verify GIS authorized JavaScript origin includes `https://holocene.delo.sh`, and API `HOLOCENE_AUTO_OPERATOR_ORIGIN` is exactly that origin with the intended explicit operator allowlist. Resolve any missing configuration separately; this candidate does not grant authority for credential, OAuth, permission or activation changes.
3. Browser owner: use an isolated, synthetic fixture and phone-sized browser to exercise input, GIS callback, valid/invalid/expired/used/unconfirmed states and browser network/storage/log privacy. Verify actual Google sign-in, edge/Next/API forwarding, anonymous/wrong-account denial and production results only when separately authorized and prerequisites met; do not activate or enroll live now.
4. Native owner: prove driving-mode experience with required Honda/Play-trusted evidence, not just absence of a web gate.

```sh
cd /home/delorenj/code/33GOD/holocene/.worktrees/holoc-106-enrollment-web
git status --short --branch && git rev-parse HEAD
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck
pnpm --filter @holocene/web test:enrollment
heavy pnpm --filter @holocene/web test
heavy pnpm --filter @holocene/web build
```
