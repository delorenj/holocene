# HOLOC-122 — complete source candidate, independent review pending

## Scope and recovery identity

This supersedes the earlier incomplete/blocked checkpoints. Unknown-generation
legacy push events **deny audio**, without blocking implementation or requiring
producer edits. Non-audio memo status remains available. Both positive consumer
pipelines are now implemented and tested; no deny constant is presented as the
positive implementation.

* Worktree: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-122-proxy-reply-withdrawal-20261217`
* Branch: `holoc-122-proxy-reply-withdrawal-20261217`
* Continued from pushed checkpoint `d7f5df42aa11fa2df029f0ef4c9d3584d826f7ea`.
* Candidate: the commit containing this checkpoint (`git rev-parse HEAD`);
  the exact immutable SHA and push result are returned to PM with the candidate.
* **Stop before main landing.** PM independently reviews the candidate first.
  No main switch/merge, deployment, restart, enrollment, credentials/permissions,
  board write, real audio send, or physical object removal is authorized here.
* Shared main's unrelated `.project.json` and runtime notes were not touched.
  HOLOC-120 watcher/authority and Agent Pad/Auto are read-only and unchanged.

Decision (`belsky-doctrine`, `it-behaves-like-it-looks`): implement generation-bound
admission for every replay/discovery/download/play edge at the consumer level,
not a one-off replay filter or a permanently denied fake positive path. The
language-local adapters consume the **same authority**, not a second authority.
Default actual production entrypoints remain unprovisioned and fail closed.

## Exact owned paths

```
services/upload-proxy/upload_proxy.py
services/upload-proxy/withdrawal_admission.py
services/upload-proxy/test_withdrawal_admission.py
services/upload-proxy/run-private-tests.sh
services/upload-proxy/HOLOC-122-checkpoint.md
apps/reply-player/README.md
apps/reply-player/app/src/main/java/sh/delo/holocene/replyplayer/WithdrawalWire.kt
apps/reply-player/app/src/main/java/sh/delo/holocene/replyplayer/ReplyAdmission.kt
apps/reply-player/app/src/main/java/sh/delo/holocene/replyplayer/ReplyPipeline.kt
apps/reply-player/app/src/main/java/sh/delo/holocene/replyplayer/ReplyWatcherService.kt
apps/reply-player/app/src/test/java/sh/delo/holocene/replyplayer/ReplyAdmissionTest.kt
```

## Implemented edges

### Proxy

`push_event` preserves valid optional `audio_generations[field]` bindings.
`PushHub.publish` captures an independent event copy. Both backlog and live
queue flow through actual `Handler._emit_event`: it serializes the audio frame
**before** a final fresh authority read and a serialized synchronous write.
There is no earlier successful check that acts as a later permission. An old
bare key never acquires the latest generation by lookup. Missing/unavailable,
invalid, stale, rebound or timed-out authority strips all audio key/binding
fields while preserving the non-audio status and SSE identity.

`Admission` strictly decodes complete `earshot-withdrawal.v1` snapshots and uses
an explicitly initialized, scope-bound SQLite journal with FULL synchronous
commits. Revision, exact same-revision bytes, known immutable metadata,
retirements and request bindings survive reconstruction. Missing/corrupt stores
fail closed. Source read, decode, journal load and commit have a bounded worker;
a timed-out operation never delivers, and no second read starts until it exits.
The final write is serialized per adapter; real SSE socket writes are bounded.
No proxy receipt is issued: socket delivery is not downstream quiescence.

A final snapshot cannot atomically lock a **remote** producer against a subsequent
withdrawal or recall bytes already handed to a socket. The independently fenced
receiving consumer still owns final download/play admission. This source change
does not pretend SSE publication is revocation confirmation.

### Reply Player

The service now composes `ReplyPipeline`, not a separate test-only path. A strict
wire decoder rejects missing/extra/duplicate fields, malformed UTF-8, invalid
scope/identity/timestamps, duplicate identities, unsafe numbers and oversized
wire. The atomic scope-bound durable journal retains revision, same-revision
wire, immutable metadata, retirements, request identities and observed-active
history; checksum/scope/corruption failures deny. Retirement fences a generation,
not its bare key, so legitimate later same-key generations can play.

Listing captures immutable identity before object I/O, parses exact LIST size
and LastModified, and independently refreshes before returning candidates.
Download refreshes independently, checks raw length/SHA-256, then refreshes
again. `play` repeats download/verification and fresh admission before preparing
**local bytes**; a later fresh check gates actual start after preparation.
No URL reaches MediaPlayer. Denied/prepared/withdrawn objects are not recorded
as played. Object-read failure is contained and cannot reuse earlier success.

The existing service poll invocation refreshes preparing/playing audio, without
a new background clock. It stops/releases on withdrawal, same-key replacement,
unavailable/malformed authority, bounded read/persistence timeout, pause or
preparation timeout. Unchanged successful refresh continues legitimate playback.
Late read/persistence completions cannot start playback or restore a cached
positive decision. At most one unsettled operation per executor is retained.

Receipt attempts require an observed-active exact retired generation and exact
request binding, **after** stop/release has returned success. Never-observed or
still-playing generations are not acknowledged. Failed/incorrect receipt echoes
remain retryable on existing polls; authority idempotency handles repeats and
restart. Receipt echo checks exact semantic fields, not JSON member order.
A receipt is for this enrollment only, never evidence about offline/unknown/old
consumers or authority to delete objects.

## Read-only producer contract

Re-read and hash-checked at HOLOC-120 candidate
`0d5a5c289dbd8415c1f82c8cf24e69ccaff32e2a` in
`../holoc-120-withdrawal-authority-20261217`:

| Source | SHA-256 |
|---|---|
| `services/inbox-watcher/HOLOC-120-PRODUCER.md` | `c31a514b356cf23741a0d20b4b029770febe0d1aecd3ef7f361af369b3a705f3` |
| `services/inbox-watcher/withdrawal_authority.py` | `8da7f310bb441c631f0d2385e8748b13d08606ec89126dd7dfa44db1a96ce120` |
| `services/inbox-watcher/withdrawal_http.py` | `960df2948ba6f465086c809f8d792a4a0227c6f871ed1315d3e21d1d890a7e85` |

Snapshot is exactly `version='earshot-withdrawal.v1', route_id, enrollment_id,
revision, active, withdrawals`. Active items are exactly `channel,key,generation,
sha256,size,published_at`; withdrawal items exactly `request_id,channel,key,
generation`. Receipt fields are exactly `version,route_id,enrollment_id,
request_id,channel,key,generation,result='withdrawn'`. Unresolved producer state
is unavailable/503, not a successful empty snapshot. LIST LastModified is the
producer's actual observed LIST instant normalized to UTC epoch milliseconds,
not a publication clock; downloaded raw bytes independently prove size/digest.

The parent checkpoint was read at
`fd3f208ed7ee69fce9d07c3e4c5665a9507734cf:services/inbox-watcher/HOLOC-109-20261217-checkpoint.md`.

## Actual checks and exits

| Check | Actual result |
|---|---|
| Private focused proxy admission suite | exit **0**, **14 tests**, no failures/errors |
| Private full proxy suite | exit **0**, **191 tests**, **OK**, no failures/errors/skips |
| Same unchanged `Handler._events` replay ordering probe | exit **0**, 2 scenarios: exact `d7f5df4` proxy leaked an audio key after withdrawal during serialization; candidate suppressed it and retained status |
| Reply Player `:app:testDebugUnitTest`, offline | exit **0**, **31 tests**, 0 skipped/failures/errors; Android source compiled in this run |
| `pnpm --filter @holocene/api typecheck` | exit **0** |
| `pnpm --filter @holocene/web typecheck` | exit **0** |
| `git diff --check` | exit **0** |

Python used `/usr/bin/python3 -B` (system Python 3.14) inside exercised
`bwrap --unshare-user --unshare-net`: source read-only, private HOME/XDG/TMPDIR,
only scratch writable, no host credentials/runtime state. Existing HTTP tests
use loopback **inside** the isolated network namespace with synthetic transports.
The runner explicitly mounts only Bloodbank validator/schema and the existing
Earshot CLI source needed by existing integrations, not host HOME or credentials.
The first full attempt was honestly red (6 failures, 7 errors) because `/bin/true`
and explicit schema-root discovery were absent from that namespace; the runner
mount/env fixes produced the retained full **191 OK** result. Proxy source has
not changed since that green run. No test was disabled to get it green.

The first Kotlin run had 26 tests / 1 failed due to a test receipt callback
re-entering the polling lock; the callback was corrected, then all 26 passed.
Final 31-test run adds preparation deadline, semantic receipt echo, active
same-key replacement, object-failure, and preserved no-backlog cursor regressions. Gradle used offline cached
dependencies, `ANDROID_HOME=/home/delorenj/Android/Sdk`,
`GRADLE_USER_HOME=/home/delorenj/.gradle`, and `heavy` (which reported its
nice/ionice fallback). JVM tests use in-memory synthetic transports/stores/player,
no microphones, actual audio, host state reads or app HTTP calls. They are not
claimed to be OS-network-namespaced. No connected device/distribution acceptance
is claimed. Ignored Gradle and TypeScript build/cache outputs were created.
Typechecks print the existing unresolved NPM_TOKEN config warning; they exit 0
without resolving or printing credentials.

Concise raw logs/probe are retained under
`/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc122-candidate/`.
They are private verification scratch, not application source or a public artifact.
The required global `git unpushed` sweep exited **1**, reporting unrelated local
work across 444 repo/worktree entries. It was read-only; none was adopted,
stashed, reset, switched or committed. This lane is verified separately as clean
and synchronized after its explicit-path candidate push.

No `/advisor` executable/tool was available in this carrier; parent independent
review remains the requested source acceptance step.

## Six-AC source mapping

1. **Replay barrier:** actual backlog/live `_emit_event`, immutable explicit
   binding, strict fresh authority and final handoff. Legacy/withdrawn denied;
   source tests cover positive, delayed replay and serialization withdrawal.
2. **Player listing/download/play:** actual service factory and engine, separately
   refreshed LIST metadata/raw-byte/prepare/start gates; positive composed flow
   and natural completion tested, no public URL bypass.
3. **Fail closed:** missing/unconfigured/malformed/unavailable/stale/corrupt or
   timed-out authority/storage, raw/list failures and integrity mismatches deny;
   active players stop/release on authority failure/timeout.
4. **No stale grant:** final checks at every edge, durable monotonicity and
   retirement, same-key replacement between LIST/GET/prepare/start and active
   playback, bounded late-completion fences; restart regression included.
5. **Contract-faithful doubles:** strict synthetic v1 wire, exact metadata/raw
   digest, durable-store reconstruction, observed-active receipts, failure,
   release failure, timeout, unchanged-refresh continuation and between-check
   generation changes through the composed real service seam.
6. **HOLOC-120 agreement/dependency:** exact contract source SHA/hashes above;
   unresolved producer is failure, no empty-success substitute. Source positive
   injection is complete; actual production entrypoints still fail closed until
   separate authority transport/enrollment/provisioning/rollout is authorized.

These are source/test claims for independent review, not deployment, live
withdrawal coverage, producer acceptance of this candidate, or deletion proof.

## Executable recovery / review

```sh
cd /home/delorenj/code/33GOD/holocene/.worktrees/holoc-122-proxy-reply-withdrawal-20261217
export TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch
git branch --show-current
git rev-parse HEAD
git status --short
git diff d7f5df42aa11fa2df029f0ef4c9d3584d826f7ea HEAD -- services/upload-proxy apps/reply-player
# Run only if code changed or an independent reviewer needs a fresh result:
services/upload-proxy/run-private-tests.sh
(cd apps/reply-player && ANDROID_HOME=/home/delorenj/Android/Sdk \
  GRADLE_USER_HOME=/home/delorenj/.gradle \
  heavy bash ./gradlew --offline --no-daemon :app:testDebugUnitTest)
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck
```

Next is PM independent review of the immutable pushed candidate. Address concrete
findings in this same branch and push only explicit owned paths. Do not switch or
modify shared main; do not infer landing/deploy authority from green checks.
Parent HOLOC-119 retains real transport/credential/enrollment/inventory rollout,
all actual-consumer coverage, runtime acceptance and physical deletion authority.
