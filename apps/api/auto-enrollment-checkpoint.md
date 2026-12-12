# HOLOC-105 checkpoint: implementation incomplete

[Ticket](https://plane.delo.sh/33god/browse/HOLOC-105/)

## Candidate and authority

- Candidate: `2274e046eacb162b5be67b9d68d3ba9dbda5a753`; base: `60d25ce7254fbaab0c31d50446a43e4a1268d8b9`.
- Branch: `holoc-105-enrollment`.
- Worktree: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-105-enrollment`.
- Standing owner source-delivery approval and owning-repo delivery policy were read live. The ticket had no local-only or publication restriction. This is an ordinary-delivery lane, with the unfinished branch preserved remotely, **not accepted for main**.
- No live enrollment, vault write, credential/permission change, restart, deployment, or main merge was performed. Production activation remains off. This checkpoint does not authorize activation.

## Implemented source

The backend candidate adds expiring P-256-bound enrollment requests, a speakable approval code, independently verified Google operator tokens, persistent SQLite state and operation quotas, scoped HTTP/CORS policy, non-secret issuance intent, registry/issuer adapters, and partial operator recovery. Web routing has a same-origin rewrite; approval UI and native clients remain separate work.

Owned paths, relative to this repository:

- `apps/api/auto-enrollment-proof.md`
- `apps/api/package.json`
- `apps/api/src/auto-enrollment-adapters.ts`
- `apps/api/src/auto-enrollment-auth.ts`
- `apps/api/src/auto-enrollment-config.ts`
- `apps/api/src/auto-enrollment-log.ts`
- `apps/api/src/auto-enrollment-proof.test.ts`
- `apps/api/src/auto-enrollment-proof.ts`
- `apps/api/src/auto-enrollment-routes.ts`
- `apps/api/src/auto-enrollment-store.ts`
- `apps/api/src/auto-enrollment.test.ts`
- `apps/api/src/http-policy.ts`
- `apps/api/src/server.ts`
- `apps/web/next.config.mjs`
- `apps/api/auto-enrollment-checkpoint.md` (this checkpoint).

## Acceptance evidence and gaps

1. **Request identity and binding:** generated P-256 keys exercise begin/confirm, unique request identity, expiry and pending state. Negative key/proof tests pass in private fixtures.
2. **Authorized approval:** real RSA-signed synthetic tokens exercise issuer, audience, verified operator identity and expiry checks. Anonymous, forged forwarded identity and wrong-Origin requests are denied. Real Google/browser integration is not proven.
3. **Bound issuance:** the state-machine fixtures require approval and the stored key's proof. With the actual current HOLOC-104 module, issuance deliberately refuses before calling the issuer; no successful final-owner integration is claimed.
4. **Atomicity and replay:** SQLite claim and concurrent-store tests prevent duplicate issuance. **Incomplete:** interrupted external effects, late child completion, failed/issuing recovery and orphan lifecycle are not safely reconciled. External vault, registry and response delivery are not one transaction.
5. **Abuse and privacy:** persistent quotas, separate anonymous/operator budgets, restricted namespace, classified errors and the production request-log serializer have tests. Sustained invalid-Bearer verifier starvation and full production ingress/access-log coverage remain unproven.
6. **Registry integration:** **blocked on HOLOC-104**. The real owner module lacks caller-expected credential digest verification under its publication lock and conditional, idempotent revocation of an exact install/reference. The candidate checks for these APIs and fails closed before issuance. Interface detection is not behavioral integration proof.

## Independent review

The first independent spec and security/quality reviews rejected candidate `ee52f7aca03bc4159ae7f5a00465650de922472f`: mismatched vault reference/returned secret, lost-response active credential, orphaned issuance, anonymous approval starvation and unresolved serving integration.

The repair adds an explicit enable flag, browser rewrite, separate quotas, durable non-secret effect identity, expiry checks and authenticated recovery of redeemed requests. Independent bounded re-review of `2274e046eacb162b5be67b9d68d3ba9dbda5a753` remains **blocked, not ready for main**. It confirms refusal before issuance against the actual owner module. Failed/issuing compensation and successful final-owner integration remain open.

Detailed local evidence is preserved in this worktree's `runtime/holoc-105-implementation-checkpoint.md`, `runtime/holoc-105-spec-review.md`, `runtime/holoc-105-quality-review.md`, and `runtime/holoc-105-final-review.md`. Frozen independent probes remain unchanged; do not rewrite their assertions to create a passing result.

## Checks actually rerun by holocene-pm

- Targeted enrollment/proof/session-focus checks with the explicit current HOLOC-104 module: **21 passed, no failures, no skips**. The owner test proves safe refusal, not enrollment success.
- Full API suite with that explicit module: **962 passed, 2 skipped, no failures or cancellations**. Skips are the existing two HOLOC-81 large/live-scale fixtures.
- API and web typechecks: **passed**. pnpm emitted the existing unresolved `NPM_TOKEN` configuration warning.
- Candidate diff check: **passed**. All candidate-owned tracked paths are committed. Worktree runtime evidence is retained separately; unrelated main-checkout runtime notes were not touched.
- `git pull --no-rebase origin main`: already up to date; candidate unchanged.
- No live verification was run because the candidate is incomplete and not deployed.

## Blockers, ownership and executable next step

**Registry owner: HOLOC-104's active implementation turn.** Supply `put_device(..., expected_digest=...)` verifying the resolved credential inside the publication lock before writing, and `revoke_matching(path, install_id, reference)` preserving tombstones, refusing mismatches, and behaving idempotently; an equivalent explicitly agreed contract is acceptable. A coordination comment was posted to HOLOC-104. Do not edit its worktree or copy its registry implementation.

**Remaining implementation owner: HOLOC-105's supervised coding worker.** Add cross-process/external-effect fencing and safe recovery for failed/issuing states. Then prove the actual router and final owner together against a disposable loopback vault, including credential mismatch, revocation, crash/restart and late-effect windows. Native HTTPS ingress needs the ingress owner's route; the source-only rewrite is not that proof.

Resume from the preserved worktree after the owner contract is available:

```bash
cd /home/delorenj/code/33GOD/holocene/.worktrees/holoc-105-enrollment
git status --short --branch
git show --stat 2274e046eacb162b5be67b9d68d3ba9dbda5a753
git fetch origin
```

Re-read the live ticket and final HOLOC-104 contract before editing. Replace the incompatibility test with a separately reviewed successful integration test only once the owner really implements it; retain the prior refusal regression as applicable. After implementing recovery fencing, run the real-owner/router disposable fixture and the required checks:

```bash
HOLOC104_FIXTURE_MODULE=<verified-final-owner-module> pnpm --filter @holocene/api exec node --import tsx --test src/auto-enrollment.test.ts src/auto-enrollment-proof.test.ts src/session-focus.test.ts
HOLOC104_FIXTURE_MODULE=<verified-final-owner-module> heavy pnpm --filter @holocene/api test
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck
```

Obtain independent spec and quality acceptance for the exact corrected candidate before main landing. Source preservation is not release approval. Do not close HOLOC-105 on this checkpoint.

Decision basis: `belsky-doctrine` (one enrollment path for each Auto installation), `it-behaves-like-it-looks` (fixture refusal is not working enrollment), and `reversible-beats-cautious` (preserve the unfinished source remotely instead of stranding it).

— holocene-pm
