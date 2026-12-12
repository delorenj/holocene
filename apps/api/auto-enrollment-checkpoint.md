# HOLOC-105 source repair checkpoint — acceptance not claimed

## Candidate, authority and scope

- Date: 2026-12-12. Sole replacement implementation carrier; no additional agents.
- Worktree: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-105-enrollment`.
- Branch: `holoc-105-enrollment`; unchanged HEAD
  `b34d3f5b5d923dbdbf019388a64ae21a981cf4de` (integrated main).
- Earlier candidate parent: `2274e046eacb162b5be67b9d68d3ba9dbda5a753`.
- The implementation carrier finished at this integrated base; this document describes
  the subsequent source diff and is preserved in its explicit-path review commit.
- Resumable Codex carrier session: `01a26b35-29cb-7b72-bc3b-76827bf44ace`.
- No main change, Plane mutation, upload, client send, deployment, service restart,
  live enrollment, live vault or registry access, credential/permission/config changes.
  No other worktree/repo was edited. Historical runtime evidence/probes remain unchanged.

The prior checkpoint's missing-HOLOC-104-contract blocker is superseded by the
final owner now present in this checkout. The owner was inspected and called,
not copied or modified. Its SHA-256 is
`2830783a3bf0b434430475c2ad1138b09a1c3525edaee144ce88683c88c06544`.
It implements expected-digest publication and exact-reference revocation, with
True/False results that callers must distinguish.

## Changed paths (explicit commit scope)

1. `apps/api/auto-enrollment-checkpoint.md` — this evidence and boundaries.
2. `apps/api/auto-enrollment-proof.md` — protocol, errors, recovery/quarantine contract.
3. `apps/api/package.json` — includes the new behavioral suite in the API test list.
4. `apps/api/src/auto-enrollment-adapters.ts` — actual owner/result handling,
   inherited effect descriptor, bounded process-group cancellation, allowlisted
   child environment, explicit isolated HOME for fixtures.
5. `apps/api/src/auto-enrollment-config.ts` — absolute durable serving paths;
   rejects `:memory:` as enabled serving configuration.
6. `apps/api/src/auto-enrollment-routes.ts` — removes attacker-reservable async
   verifier slots, preserves independent operator budgets, retry hint for busy effects.
7. `apps/api/src/auto-enrollment-store.ts` — fenced issuance/recovery, durable
   recovery intent, schema fence-version marker, correct terminal expiry status,
   recovered requests no longer consume pending capacity; busy handler before WAL.
8. `apps/api/src/auto-enrollment.test.ts` — focused regressions for changed behavior
   and forged-bearer concurrency; missing-owner refusal remains a separate test.
9. `apps/api/src/auto-enrollment-fence.ts` — new Linux open-description flock helper.
10. `apps/api/src/auto-enrollment-fixtures.ts` — test-only loopback KV-v2 fixture,
    installed-router link, final-owner authentication, allowlisted child launcher.
11. `apps/api/src/auto-enrollment-process-fixture.ts` — test-only real process/crash carrier.
12. `apps/api/src/auto-enrollment-integration.test.ts` — new real-adapter behavioral tests.

No UI/native, owner, server, HTTP-policy or web-rewrite source was changed in this
pass. Existing production logger/policy/route registration are reused by the tests.
Workspace declarations and ignored TypeScript/build caches may have been refreshed
by the requested builds/checks; generated output is not in the commit scope.

## Implemented behavior and observed evidence

- Expiring, unique P-256-bound requests and independent signed operator approval
  remain enforced. Wrong key, premature redemption, unauthorized/forged identity,
  wrong Origin, expiry and replay are denied; only approved bound proof gets a bearer.
- The actual installed router creates a synthetic credential; final HOLOC-104
  publication resolves the same reference and checks its expected digest. A returned
  credential actually authenticates through the owner's `authorize` and fails after
  owner revocation. This is **successful integration**, not interface detection alone.
- False from owner `revoke_matching` is no longer ignored. Readable absence is
  distinguished from a reference conflict. Missing/unreadable/malformed registry
  storage never certifies absence, and is also refused before issuance. Storage
  must be explicitly provisioned before activation.
- A per-request Linux flock uses a descriptor shared by the API and effect children;
  issuer router descendants inherit it. There is no expiring lease/PID-only shortcut.
  Recovery records intent before waiting, preventing subsequent credential delivery
  or publication by an issuer that sees it. A surviving late registry child blocks
  recovery (`effects_busy`); after it exits, actual owner revocation completes.
- Real independent OS processes demonstrate one issuance/one success, durable
  replay refusal and shared persistent rate budgets. Real SIGKILL tests cover intent,
  vault-issued, registry-published and registry-revoked-before-SQLite-commit windows.
- Tests abort an actual HTTP socket after owner publication, then observe redeemed
  state, replay denial and successful authenticated recovery. They also exercise
  recovery while issuance is outstanding and expiry after registry publication.
- A router timeout test holds a synthetic KV write until **after recovery** and then
  commits it. The resulting orphan never authenticates, registers or gets retried.
  Recovery reports `quarantined_unregistered`, not deleted or remotely quiescent.
- A final-owner mismatch test supplies a different resolved value, observes rejection
  with unchanged registry bytes, and recovers the absent registration. Actual owner
  tombstones reject re-addition; a conflicting reference cannot be reported recovered.
- Forged bearer requests do not consume operator counters or reserve verifier slots;
  100 concurrent invalid-signature requests do not block a legitimate operator's
  approval path. Existing anonymous exhaustion and restart-persistent quota tests pass.
- Successful/error HTTP handling uses the production request serializer. The integration
  test checks API logs and durable synthetic files (including DB/WAL/registry/router
  ledger) for submitted signatures/JWT and issued credential values; none were found.

## Fixture identity and isolation

The test invokes installed router bytes through a symlink in synthetic HOME, not a
replacement/copied router. Read-only identities before and after verification:

- op-router: `b2eba0b9efbb704815932daac6e5c54e4d3c4d61baa37dfdc3b02684fa75c1d4`.
- op-cache: `e28d8858e548b4e755a5145e85174501e246c40f53f5cf8367349c5519d7c13c`.
- owner module: SHA above, unchanged.

The fixture binds an ephemeral port on `127.0.0.1`, supplies an in-memory KV-v2
subset with CAS behavior, synthetic token/config and synthetic HOME under `$TMPDIR`.
Its configured primary mode must be overridden to sole by the real adapters;
`/bin/false` prevents a legacy fallback. No real router config/token or vault was
used. Fixture subprocess environments are explicit name allowlists. Test commands
also clear inherited environment (`env -i`); no fixture spreads `process.env`.

## Exact checks and results

Commands ran from the repository root. `PATH`, `HOME`, `TMPDIR` are the only test
command environment names retained, except the two systemd connection names passed
to `heavy`. The adapters/fixtures further restrict their own child environments.
Node was `v24.6.0`.

```sh
env -i HOME="$HOME" PATH="$PATH" TMPDIR="$TMPDIR" \
  XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" \
  heavy pnpm -r --filter './packages/**' build

env -i HOME="$HOME" PATH="$PATH" TMPDIR="$TMPDIR" \
  pnpm --filter @holocene/api typecheck
env -i HOME="$HOME" PATH="$PATH" TMPDIR="$TMPDIR" \
  pnpm --filter @holocene/web typecheck

env -i HOME="$HOME" PATH="$PATH" TMPDIR="$TMPDIR" \
  pnpm --filter @holocene/api exec node --import tsx --test \
  src/auto-enrollment.test.ts src/auto-enrollment-proof.test.ts \
  src/auto-enrollment-integration.test.ts src/session-focus.test.ts src/test-list.test.ts

env -i HOME="$HOME" PATH="$PATH" TMPDIR="$TMPDIR" \
  XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" \
  heavy pnpm --filter @holocene/api test

git diff --check
```

Results:

- Workspace declarations: **all 7 package builds passed** before the test/typecheck runs.
- Final API + web typechecks: **passed**.
- Final focused suite: **37 passed, 0 failed, 0 skipped**, approximately 11.95 seconds.
- Final full API suite: **978 total; 976 passed, 2 skipped, 0 failed/cancelled**,
  approximately 80.87 seconds. Skips are the existing optional HOLOC-81 fixtures.
- Final full-suite raw output is scratch evidence under `$TMPDIR`:
  `holoc105-final-api.Pkqa60.log`. It is not source or a published artifact.
- `git diff --check`: passed before checkpointing.
- Supervisor independently reran the final focused suite (37 passed, 0 skipped), full
  API suite via `heavy` (976 passed, 2 skipped, 0 failed), and API/web typechecks:
  all exited 0. Test fixture scratch used the active Hermes profile's `$TMPDIR`.
- pnpm emitted the existing unresolved `${NPM_TOKEN?}` npmrc warning. SQLite emitted
  its experimental-feature warning. `heavy` reported the user systemd manager
  unavailable and used its built-in `nice`/`ionice` fallback; do not claim batch.slice.

An intermediate focused run exposed concurrent first-open `database is locked` and
an immediate IPC-disconnect issue in the test process under Node 24. The production
busy timeout was moved before WAL/schema initialization; fixture disconnect is now
scheduled after the IPC callback. The quota/startup test then passed **five separate
repeat runs**, followed by the final focused/full passing runs above. The first
passing full run (973 pass / 2 skip) predates final fixes/tests and is not the final
candidate evidence.

## Preserved independent evidence

All seven original runtime files have unchanged before/after SHA-256:

| File under `runtime/` | SHA-256 |
| --- | --- |
| `holoc-105-final-review.md` | `a2480f4ff1839367a02b87c9f4163ce2e324a7a266918bd0dc69b45be3b684c7` |
| `holoc-105-implementation-checkpoint.md` | `ac667e9bbd94d40105ec9cecd8c9ee578a220d7708c57ab4c1c96dc442414056` |
| `holoc-105-quality-repro.mjs` | `0ec34daf3949efaa99440eb9ca4118fadc8065a99e95e88eae87c6e5385236d8` |
| `holoc-105-quality-review.md` | `bd2d6e6dc8ac3d3b91e631498b2ef037f36583677b686d7f409f1bf5f0af68fc` |
| `holoc-105-spec-frozen-probe.mts` | `9fa953c90dfedf23602dd6098ddea91bc573d93beca810b0ece61d03dd4a9d06` |
| `holoc-105-spec-process-probe.mts` | `780929b7b457f9efee3de1069ced9a66e4259a934764f391e5f2f87c199a34d2` |
| `holoc-105-spec-review.md` | `d0f1058ac9154cb78fc26422413a6cb5ec108e989494207a7f0432b572fc98ba` |

Frozen old-behavior probes were read, not rerun or rewritten: they reference evolving
sibling paths/old behavior and are not valid success oracles for this new protocol.
New behavioral tests coexist with them; they do not manufacture independent acceptance.

## Remaining assumptions, omissions and acceptance boundary

1. **Orphan physical deletion is not implemented.** Recovery permanently retires the
   request/reference and proves revoked/absent registry state under its fence. A late
   remote write may still leave vault bytes, even without a committed title index.
   Safe physical deletion needs a vault-owner idempotency/reconciliation/fencing
   contract absent from this router API. If complete acceptance demands deletion,
   this is a concrete remaining blocker; quarantine must not be renamed cleanup.
2. **Old unfenced effects cannot be adopted automatically.** Version-zero rows return
   `legacy_effects_unfenced`; separately establish old-worker quiescence and reconcile
   with owners before any migration. No live old-effect audit or migration occurred.
3. **Storage/publication assumptions:** all serving processes use this version, the
   same durable local DB and canonical lock directory; lock files/DB are not replaced
   while effects run; this protocol exclusively publishes `auto-<request_id>` IDs.
   Outside actors restoring old DB/registry bytes or bypassing the fence are not
   handled. Nonsecret recovered history grows; no compaction was added.
4. **Availability proof is bounded:** logical verifier-slot/quota starvation is repaired
   and tested, not unlimited network/CPU/connection DDoS resistance or production load.
5. **No live acceptance:** no real Google tokens/JWKS, production ingress/edge logs,
   real OpenBao conformance, Keystore/native/driving, deployment or enabled serving
   process verification. The loopback fixture implements only the router's needed
   KV-v2 subset, not all OpenBao behavior. Source typechecks are not process deployment.
6. **Independent review remains supervisor-owned.** No advisor or extra reviewer model
   was invoked because this is an explicitly sole-carrier lane. There is no callable
   advisor tool in this session. The final diff still needs independent spec/quality
   review and explicit supervisor path-commit/push; no ticket close or acceptance claim.

Decision basis: `belsky-doctrine` (the same enrollment/recovery path for every
installation) and `it-behaves-like-it-looks` (actual router/owner usable-bearer proof,
with no false deletion, remote-quiescence, deployment or acceptance claims).
