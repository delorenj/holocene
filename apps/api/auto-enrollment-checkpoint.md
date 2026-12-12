# HOLOC-105 source repair checkpoint — independent review passed; activation not authorized

## Independent final acceptance for source landing

Both independent final spec and quality/security reviewers **PASS** the exact
reviewed source commit `49341b28d47b4e01bfe79851aec4f82d00956314`, and recommend
ordinary source landing with enrollment **disabled**. The subsequent commit adding
this section is documentation only; the source SHA above is not the SHA of this
metadata commit. Their original final reports are retained byte-for-byte in the
operator's `runtime/holoc105-evidence/` archive; the following faithfully records
what they accepted and the limits:

1. **Request:** fixture evidence shows unique expiring P-256-key-bound requests,
   a fresh challenge and proof-confirmed pending state. Expired reservations can
   be pruned without deleting retained effect identities.
2. **Approval:** only pending, unexpired requests are approved by a synthetic
   Google-signed, authorized operator with required origin. Real Google login is
   not proven by these fixtures.
3. **Issuance:** approval and request/key/purpose-bound proof are required; the
   actual router and final registry owner authorize the synthetic issued bearer.
   Request ID, approval code, or status proof alone cannot issue a credential.
4. **Replay and recovery:** real process, crash, lost-response and late-child
   tests support replay-safe issuance and compensating recovery under shared DB,
   canonical lock directory and exclusive publisher assumptions. A published
   credential may remain active until recovery. Late remote vault orphans are
   quarantined and non-authorizing in tested flows, not physically deleted or
   proof of remote quiescence. Legacy unfenced effects require reconciliation.
5. **Limits and privacy:** persistent operation quotas isolate operator budget;
   fixture logs and durable files were checked for proof/token/bearer disclosure.
   A 2,050-begin quota-compliant real-route test and concurrent process test verify
   pending capacity recovery while preserving effect history. These tests are not
   a general hostile-load or production ingress-log guarantee.
6. **Owner and wire:** actual installed router and HOLOC-104 owner, with isolated
   synthetic loopback KV, prove usable credential, digest mismatch refusal and
   exact revocation. HOLOC-107 must separately implement and verify the documented
   purpose-separated status proof; no native acceptance is implied.

Final spec reviewer ran 41 focused tests and an independently signed status HTTP
probe, all exit 0. Final quality reviewer ran 30 focused tests and an independent
2,050-begin real-router/owner probe, all exit 0. Both verified the reviewed diff.
The parent reports a separate 41/41 focused pass, API and web typecheck exits 0,
and `heavy` full API exit 0: **982 total, 980 passed, two existing optional
HOLOC-81 skips, no failures or cancellations**. The recorded full-suite log has
these counts. Earlier failed tests and the independent reviewers' limits remain
in the historical checkpoint below; the old unclassified child failure is not
retrospectively attributed to a specific cause.

Source landing does not enable enrollment or authorize changes to live config,
credentials, permissions or vault/registry data. No live Google/JWKS, external
TLS ingress or proxy-log, real OpenBao conformance, native Keystore/driving, or
post-deployment verification is claimed. Deployment and live verification are
separate and remain the parent's responsibility.

**Latest implementation evidence:** see the final **Review-repair continuation** section below.
The earlier checkpoint/results are retained as history; they are not the current
status contract, capacity policy or review-repair verdict.

## Candidate, authority and scope

- Date: 2026-12-12. Sole replacement implementation carrier; no additional agents.
- Worktree: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-105-enrollment`.
- Branch: `holoc-105-enrollment`; historical integrated-base HEAD
  `b34d3f5b5d923dbdbf019388a64ae21a981cf4de` (not this review-repair candidate).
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

## Review-repair continuation

### Authority, reviewed candidate and unchanged inputs

Same sole carrier `01a26b35-29cb-7b72-bc3b-76827bf44ace`, 2026-12-12.
Reviewed starting HEAD (parent of this review-repair source commit):
`baee525ddb23c73b0bb0312098ee4f3078e4e957`, branch `holoc-105-enrollment`.
This section describes the review-repair source, not an independent acceptance.
No additional agents, main landing, native or other-worktree edits, deployment,
live enrollment/vault/registry/credential/config/permission changes, client sends
or Plane mutations. Parent owns native contract coordination and review.

Read `runtime/holoc-105-spec-rereview.md`, `runtime/holoc-105-quality-rereview.md`
and the review-brief addendum without changing them. Their initial RETURN findings
remain genuine historical evidence:

- Spec: real HTTP returned post-TTL `recovered` without proof and with a wrong key.
- Quality: 2,048 abandoned beginnings under quota filled capacity in 69 simulated
  minutes; the next begin got `503 capacity` until 24 hours after expiry.
- Quality's initial selected run: **25 pass / 1 fail, exit 1**, targeted repeat
  also failed, subsequent selected rerun **26 pass, exit 0**. Its child diagnostic
  was unclassified and its historical root cause was not established. Those
  failures are not erased or retroactively proved to have one particular cause.

Final preservation audit: nine runtime reviews/probes remain byte-identical.
`runtime/holoc-105-review-brief-addendum.md` was observed to gain coordination
text during this run, without being edited by this carrier. Its starting SHA was
`285b51144bd21b133407e4fe053cc51e40703fcdbb3f8ca53ebd4d2ccd46146b`;
readback SHA is
`23b663248698941cbcbacee95697c06189e7787ba8686a909846f4c6923d90bb`.
The added text records coordination and normative-contract custody, consistent
with the current prompt. It is preserved, not restored or staged. Consequently,
the complete starting-checksum audit **exited 1** for this one concurrently
changed addendum; do not claim all ten files unchanged or attribute its write to
this carrier. The other nine runtime files and external parent probe match.
The external parent probe `holoc105-capacity.mts` remains unchanged, SHA-256
`fe7825fba653cb5baed24f59b26cb447321601ba663239b0d59d880693f45163`.
It was run **before** changing the protocol/capacity behavior: exit 0, reproducing
`fills:2048`, `simulated_minutes:69`, oldest `expired`, next `503 capacity`, then
`200` only after the old 24-hour delay. Its old assertions and ID-only status call
are no longer applicable after this repair; it was not rewritten or rerun as a
new success oracle. Maintained behavioral tests provide the new oracle.

### Exact status contract

`POST /api/auto-enrollment/status`, JSON `{request_id, proof}`. `proof` is canonical
unpadded base64url DER ECDSA SHA-256 using the stored per-request P-256 key. Exact
ASCII bytes, LF separators, no final LF:

```
holocene-auto-enrollment-v1\nstatus\n<request_id>\n<current_stored_challenge>
```

Use the begin-returned challenge while `challenged`. Confirmation replaces it;
thereafter use the confirm-returned challenge in all retained states. Approval,
redemption, recovery, restart and status do not rotate that challenge. The read
signature is intentionally replayable until the row is pruned. It is not proof
of fresh key use for every poll, and a copied signature can be replayed; proof
privacy/TLS remain necessary. Status does not mutate state or return a bearer.
Missing, wrong-key, wrong-purpose, old-challenge and cross-request proofs fail with
`400 invalid_request`; encoded route aliases are refused. Valid status proof has
no TTL gate for retained effect rows. The real HTTP regression joins successful
publication/lost socket response, TTL passage, authenticated recovery, SQLite
reopen, repeated `200 recovered`, and exact owner revocation. Crypto tests cover
both other purposes, request, challenge, key, canonical encoding and replay.
Unknown/pruned status remains generic `404 not_found`, never revocation evidence.
Native code was not edited; the parent owns compatibility delivery.

### Capacity correction and preservation evidence

Only live pre-effect `challenged`/`pending`/`approved` rows reserve the global 2,048
pending slots. Every valid begin deletes expired pre-effect rows at `expires <= now`
**only when no effect identity exists**. Cleanup/count/allocation/insert share one
SQLite immediate transaction and serialize against approval/redemption. A partial
expiry index supports pending queries. Effect rows, even inconsistent pre-effect
states with an effect identity, never consume the cap and are never pruned here.

All permanent effect identities, state, key/challenge, reference/progress/fence
version and fence files are retained. Issuance atomically retires its speakable
code to internal `retired-<id>`; constructor migration does the same for historical
rows. This frees historical eight-digit codes without deleting identities or
making a historical marker approvable. Candidate IDs are checked against both
request and durable effect tables before insertion. No effect reference is reused.

Maintained tests exercise:

- Actual loopback Fastify HTTP: **2,050 abandoned beginnings** within the existing
  30/minute quota over 69 simulated minutes; midpoint store close/reopen; another
  begin at minute 69 succeeds rather than the old 503. Expired reservations are
  gone promptly, and live reservation count remains at most 300 in this scenario.
- Preserved metadata for **2,049 effect histories**: one actual router/owner-issued
  installation plus 2,048 explicitly synthetic history rows, not 2,048 claimed
  vault enrollments. Histories include issuing/issued progress, redeemed, failed,
  recovering, recovered and inconsistent pre-effect-with-effect records. Keys,
  challenges, effect records and the actual installation's lock file remain
  unchanged; old eight-digit history codes are released. The actual delivered
  bearer still authorizes after the load and post-TTL status still says redeemed.
- True cap contention: a synthetic on-disk fixture has 2,047 live reservations and
  three expired ones, then independent OS processes start actual Fastify begin
  routes while approval and actual-owner redemption run. Live reservations never
  exceed 2,048; accepted IDs are unique, expired pre-effects disappear, claimed
  effect history survives and can subsequently be recovered/revoked.

### Startup diagnosis and bounded repair

There were two distinct diagnostic issues, neither hidden:

1. The old launcher built its error classification **before** awaiting child exit.
   Later stderr therefore could not update its already-selected `unclassified`
   result. The replacement waits for exit and uses fixed structured phase/reason
   IPC. Raw child stderr, error text, environment values and secrets are not
   printed or retained by the launcher. Unknown failures remain unclassified.
2. A first scratch stress invocation from the repo root exited 1 at its readiness
   wait: child `--import tsx` depended on the caller's cwd and could not resolve
   that package there. A clean root resolution check classified it as
   `module_unavailable`. The launcher now resolves the absolute tsx loader from
   its own module. This was a harness/bootstrap error, not evidence of SQLite
   failure, and its failed log remains preserved.

With startup-phase diagnostics, **30 synchronized rounds of four fresh OS
processes** against the actual store reproduced **86 failed starts out of 120**,
all classified `wal/sqlite_busy`, command exit 1 on Node 24.6.0. Only diagnostic
phase separation had been added at that point; the busy handler was already set
before WAL. This demonstrates a real fresh-open WAL negotiation race that the
native busy timeout alone did not resolve in that experiment. It does **not**
conclusively identify the earlier review's suppressed historical failure.

The correction retries only the idempotent WAL pragma on classified SQLITE_BUSY,
using a real-clock five-second retry budget and 10ms waits. SQLite's own native
busy waits remain bounded as well; these are not hard realtime guarantees under
filesystem/scheduler stalls. Other failures are not blindly retried. Startup
failure closes the connection and exposes only fixed phase/reason classification.
The request/expiry test clock cannot extend this startup retry budget.

Dedicated post-fix stress, all exit 0 with no failed starts:

| Node | Fresh-process width | Rounds | Starts |
| --- | --- | --- | --- |
| 24.6.0 | 4 | 30 | 120 |
| 26.5.0 | 4 | 30 | 120 |
| 24.6.0 | 2 | 10 | 20 |
| 26.5.0 | 8 | 10 | 80 |

That is **340 successful dedicated starts**, not a single passing rerun. The last
2/8-width matrix includes the final pending index. The maintained suite additionally
runs eight synchronized four-process rounds against fresh DBs, checks all outcomes
and checks that classified diagnostics cannot include a supplied private marker.
This regression passed in both final focused and full API runs.

### Actual checks, exits and retained evidence

Scratch/evidence root (not a published artifact):
`/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc105-review-repair.ydPTMw`.
All test/stress commands used `env -i` with only HOME, PATH and TMPDIR, with TMPDIR
set to `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch`. Only controlled
`XDG_RUNTIME_DIR`/`DBUS_SESSION_BUS_ADDRESS` were additionally passed to `heavy`.
Fixture subprocesses further allowlist HOME/PATH/TMPDIR, and source adapters use
HOME/PATH only. No inherited secret values or live config/token were used.

Relevant invocations from this repo root (prefixes as above):

```sh
heavy pnpm -r --filter './packages/**' build
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck
heavy pnpm --filter @holocene/api exec node --import tsx --test \
  src/auto-enrollment.test.ts src/auto-enrollment-proof.test.ts \
  src/auto-enrollment-integration.test.ts src/session-focus.test.ts src/test-list.test.ts
heavy pnpm --filter @holocene/api test
# Dedicated stress script in the evidence root, not a frozen probe:
heavy <absolute-node-24.6.0-or-26.5.0> \
  --import ./apps/api/node_modules/tsx/dist/loader.mjs \
  <evidence-root>/startup-stress.mts <width> <rounds> <output-json>
git diff --check
```

| Check | Actual exit/result | Evidence file(s) |
| --- | --- | --- |
| Original frozen capacity probe before changes | 0; reproduced old capacity defect | `capacity-before.log` |
| Initial root-cwd stress harness | 1; readiness timeout / bootstrap resolution issue | `startup-before-node24.log` |
| Phase-classified pre-fix synchronized stress | 1; 86/120 WAL BUSY failures | `startup-before-node24-classified.log`, `startup-before-node24.json` |
| Dedicated post-fix 4-width runs, both Node versions | 0 each; 120/120 each | `startup-after-24.6.0.*`, `startup-after-26.5.0.*` |
| Final-source 2/8-width matrix | 0 each; 20/20 and 80/80 | `startup-final-24.6.0-width2.*`, `startup-final-26.5.0-width8.*` |
| Workspace declaration builds, before checks | 0; all seven packages | `declarations.log` |
| Initial API typecheck | 0 | `typecheck-api-first.log` |
| Initial focused functional run | 0; 41 passed, none failed/skipped; 60.90 seconds | `focused-first.log` |
| Final focused run under heavy | 0; **41 passed**, none failed/skipped/cancelled; 63.89 seconds | `focused-final.log` |
| Final full API run under heavy | 0; **982 total, 980 passed, 2 existing HOLOC-81 skips**, no failures/cancellations; 115.82 seconds | `full-api-final.log` |
| Final API and web typechecks | 0 each, after final source changes | `typecheck-api-final.log`, `typecheck-web-final.log` |
| Final diff check | 0 | local `git diff --check` |
| Supervisor rerun after carrier exit | 0; focused 41 passed, no skips; API and web typechecks exit 0 | direct tool output |
| Starting frozen-checksum audit | 1; nine runtime files and parent probe match, coordination addendum changed during run | `frozen-before.sha256`; before/after addendum hashes above |

The existing npmrc unresolved `${NPM_TOKEN?}` warning and Node SQLite experimental
warning remain. `heavy` reported the user systemd manager unavailable and used its
built-in nice/ionice fallback; no batch.slice execution is claimed. The first
focused run proved longer than a minute; final focused/full/dedicated post-fix
stress invocations were run through heavy. Declaration/typecheck build caches
may have refreshed ignored output; no generated tracked output is in the scope.

### Exact changed files and remaining boundaries

This continuation changes exactly these ten tracked source/doc paths:

- `apps/api/auto-enrollment-checkpoint.md`
- `apps/api/auto-enrollment-proof.md`
- `apps/api/src/auto-enrollment-store.ts`
- `apps/api/src/auto-enrollment-proof.ts`
- `apps/api/src/auto-enrollment-routes.ts`
- `apps/api/src/auto-enrollment-fixtures.ts`
- `apps/api/src/auto-enrollment-process-fixture.ts`
- `apps/api/src/auto-enrollment-proof.test.ts`
- `apps/api/src/auto-enrollment.test.ts`
- `apps/api/src/auto-enrollment-integration.test.ts`

No package/dependency, owner, native, web UI/rewrite, live config or runtime review/
probe path was edited by this carrier. The separately changed coordination
addendum is preserved and excluded from this carrier's source scope. The exact original review failure remains historically
unclassified; the new phase-classified race is directly reproduced and repaired,
with bounded stress evidence rather than an exhaustive scheduling proof. Same
local DB/lock directory, exclusive auto-ID publisher and supported SQLite/flock
filesystem assumptions still apply. Durable effect history grows; this repair
frees pending capacity/codes, not historical disk space or vault orphan bytes.

The spec rereview accepts non-authorizing quarantine under its supplied AC4;
physical deletion and remote write quiescence remain **unimplemented and unclaimed**,
not a new invented blocker for these review repairs. Legacy unfenced effects still
require separate quiescence/reconciliation. No real Google/JWKS, edge/native TLS
routing, deployed process, real OpenBao conformance/load, native/Keystore/driving
or production logging acceptance was performed. Parent owns HOLOC-107 compatibility
and independent re-review of the eventual checkpoint SHA. No acceptance or ticket
completion is claimed by these source checks.

Basis: `belsky-doctrine` — correct the shared status, capacity and startup paths for
all installations, without changing native ownership or widening authority.
