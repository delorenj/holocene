# HOLOC-106 source delivery checkpoint — not accepted

- Base `29e8e554c14a2a529747346262a9c2441e81965f`; initial candidate `4dda3d059b5d2f3a281425c9c4cf6db5ebe68b7f`; reviewed-finding repair source `1be3893743412767ad2742745044649fb26e1f92`. This document is committed after the repair; review the containing branch HEAD as the exact candidate. Branch `origin/holoc-106-enrollment-web`. Do not merge, deploy, enable enrollment or accept without independent re-review and the prerequisites below.
- Owned paths: `apps/web/app/auto/enroll/{page.tsx,enrollment-app.tsx,enroll.css,approval.ts,approval.test.ts,render.test.tsx}`, `apps/web/app/hub/navigation-model.ts`, `apps/web/next.config.mjs`, `apps/web/package.json`, and this checkpoint.
- HOLOC-105 contract inspected at `9830792d76b0344c295615e26c4d9287c62f7334`: browser posts eight-digit code to `/api/auto-enrollment/approve` with Google ID token, exact operator Origin and JSON; only `{status:"approved"}` is success. Native redemption is separate. No browser device credential is requested or stored.

## Independent review and repair

- Independent review of `4dda3d0` (`runtime/holoc-106-independent-review.md` in main checkout) found P1 missing production web audience, P2 unbounded response/body, P2 enrollment tests absent from standard CI. It also warned 403 can reflect origin/config, and 105 has the same Next rewrite.
- Repair sets a 15-second deadline covering fetch and JSON body, aborts network, does not retry, and reports ambiguous result as unconfirmed with instructions to check installation before obtaining a new code. A synthetic disposable loopback server sends headers and partial JSON then stalls: test verifies abort, unconfirmed result and exactly one request. A separate synthetic sender ignores abort and stalls before headers to exercise the deadline. No live enrollment was touched.
- Normal `pnpm --filter @holocene/web test` now includes enrollment tests. The 403 message tells operator both wrong-account and configuration possibilities without claiming which.

## Actual checks

On repair source `1be3893`: `pnpm --filter @holocene/web test:enrollment` 5 passed; `heavy pnpm --filter @holocene/web test` 305 passed including enrollment; `pnpm --filter @holocene/api typecheck` and `pnpm --filter @holocene/web typecheck` passed; `git diff --check` passed. pnpm emitted existing `NPM_TOKEN` interpolation warnings. Prior initial candidate built successfully and isolated Next route returned HTTP 200, but this repair has not had a new build or live deployment.

Phone-browser verification remains open. `liam` and `liam-cli` are absent from PATH and `pnpm exec liam` returned command not found. The available `/home/delorenj/code/liam/server/dist/cli.js --help` only listed server/bridge/setup, no browser-driving commands; it exited 1. No host desktop was used. Previous agent-workspace MCP was unavailable. No real Google/backend integration has been run; all HTTP fixtures are synthetic.

## Acceptance and owners

1. Phone entry: source exists, phone/GIS browser proof missing; web implementation owner must complete isolated browser QA.
2. Actual approval: blocked on HOLOC-105 owner completing/reviewing/deploying protocol and ingress; successful synthetic responses are not live integration.
3. Auth: source uses separate Google Identity Services ID token because Traefik session supplies only verified forwarded user, not ID token. End-to-end anonymous/wrong-account/expired-session denial not proven.
4. Invalid/expired/used and ambiguous: response mapping and bounded stalled-body tests pass; browser and actual backend joins remain unproven.
5. No parked-only: no web car-mode gate added; native driving proof belongs to HOLOC-107/108.
6. Credential privacy: approve-only source and no application credential storage; end-to-end browser/network/log proof pending.

**P1 handoff to Holocene platform/runtime and Google OAuth configuration owners:** web `HOLOCENE_AUTO_GOOGLE_AUDIENCE` must be present at runtime as the same non-secret OAuth client ID that HOLOC-105 verifies as its audience; authorize `https://holocene.delo.sh` as a Google Identity Services JavaScript origin for that client, and configure HOLOC-105 `HOLOCENE_AUTO_OPERATOR_ORIGIN` to exactly `https://holocene.delo.sh`, with its explicit operator allowlist. Verify actual environment and configuration under their authority, GIS account selection and token forwarding across edge/Next/API, origin denial, expiration and wrong operator in authorized real-browser integration. Do not weaken edge auth, trust forwarded identity as a substitute for HOLOC-105 auth, provision credentials, alter permissions or activate the blocked backend as part of this checkpoint. No live OAuth/config change was made.

**Next:** prerequisites are independent spec/security-quality review of exact branch HEAD, isolated phone/browser fixture evidence, and accepted HOLOC-105/ingress and owner-authorized runtime/OAuth configuration. Resume:

```sh
cd /home/delorenj/code/33GOD/holocene/.worktrees/holoc-106-enrollment-web
git status --short --branch
git show --stat HEAD
pnpm --filter @holocene/web test:enrollment
pnpm --filter @holocene/api typecheck && pnpm --filter @holocene/web typecheck
```

After fixes, repeat independent review against new exact SHA; merge the duplicate 105 rewrite once only when integration is authorized. No approval or acceptance is implied by this checkpoint.
