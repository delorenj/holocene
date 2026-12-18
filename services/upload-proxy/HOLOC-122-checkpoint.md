# HOLOC-122 — independently accepted source, source landing authorized

## Scope and recovery identity

This supersedes the earlier incomplete/blocked checkpoints and the rejected
first complete candidate `59c91be07355e70ed343255f089b3b11efb4e530`. Unknown-generation
legacy push events **deny audio**, without blocking implementation or requiring
producer edits. Non-audio memo status remains available. Both positive consumer
pipelines are now implemented and tested; no deny constant is presented as the
positive implementation.

* Worktree: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-122-proxy-reply-withdrawal-20261217`
* Branch: `holoc-122-proxy-reply-withdrawal-20261217`
* Repair implementation SHA: **`82b487b26eaabdcf306f89732b7b46baa7535162`**.
  Continued in the same branch from rejected `59c91be` (earlier checkpoint
  `d7f5df42aa11fa2df029f0ef4c9d3584d826f7ea`).
* Candidate: the commit containing this checkpoint (`git rev-parse HEAD`);
  the exact immutable SHA and push result are returned to PM with the candidate.
* **Independent source PASS / landing instruction received.** Exact reviewed
  candidate `0b34954539aaf089e6c2e975d0128ccb8c60d6f1` is accepted for ordinary
  source delivery to main. No application edits during landing. Shared main stays
  on its existing branch with unrelated WIP untouched. Runtime restart, rollout,
  enrollment, credentials/permissions, board writes, real audio sends and physical
  object removal remain unauthorized.
* Shared main's unrelated `.project.json` and runtime notes were not touched.
  HOLOC-120 watcher/authority and Agent Pad/Auto are read-only and unchanged.

Decision (`belsky-doctrine`, `it-behaves-like-it-looks`): implement generation-bound
admission for every replay/discovery/download/play edge at the consumer level,
not a one-off replay filter or a permanently denied fake positive path. The
language-local adapters consume the **same authority**, not a second authority.
Default actual production entrypoints remain unprovisioned and fail closed.

## Source acceptance and final landing checks

Independent re-review **PASS** for all six source AC at exact candidate
`0b34954539aaf089e6c2e975d0128ccb8c60d6f1` is archived byte-for-byte as
`services/upload-proxy/evidence/HOLOC-122-review-0b34954.md` (archive commit
`f6887b933b0d08aa93bb8f925074c3cceb49a6b2`). Original runtime report was not
modified. `cmp` exit 0; archive SHA-256:
`d2046f2d9a63702fdd3d2380f5d7da34c779593d0dca865f817a2a3abda7c9b2`.

One final independent carrier check round, after the last implementation exit:

- Private proxy runner: **exit 0**, **191 tests**, OK, 17.557s.
- Offline Kotlin `:app:testDebugUnitTest --rerun-tasks`: **exit 0**, BUILD
  SUCCESSFUL in 14s, all 22 tasks executed. Actual full XML read before cleanup:
  **41 tests, 0 skipped, 0 failures, 0 errors**, timestamp
  `2026-12-18T00:02:50Z`, test execution 0.704s.
- API and web typechecks: each **exit 0** (existing unresolved NPM_TOKEN warning).
- Logs and retained XML counts: profile scratch `holoc122-landing/`.

`git pull --no-rebase origin main` in this worktree exited 0, already up to date;
main and its last clean deploy ref were both
`6e6caa8a76e22b7e7e4ad8292bf081781382971f`. The pending diff contains only
Reply Player / proxy / tests / documentation. Workflow source predicts
`deps=false api=false web=false`; the exact landed-SHA workflow must confirm
those values and skipped API/web restart steps. Runtime identities and hashes
of pre-existing main dirty/untracked files were recorded read-only for comparison.
No live/device/quorum/rollout result is inferred from source acceptance.

## Exact owned paths

```
services/upload-proxy/upload_proxy.py
services/upload-proxy/withdrawal_admission.py
services/upload-proxy/test_withdrawal_admission.py
services/upload-proxy/run-private-tests.sh
services/upload-proxy/HOLOC-122-checkpoint.md
services/upload-proxy/evidence/HOLOC-122-review-59c91be.md
services/upload-proxy/evidence/HOLOC-122-review-0b34954.md
apps/reply-player/README.md
apps/reply-player/app/src/main/java/sh/delo/holocene/replyplayer/WithdrawalWire.kt
apps/reply-player/app/src/main/java/sh/delo/holocene/replyplayer/PlaybackQuiescence.kt
apps/reply-player/app/src/main/java/sh/delo/holocene/replyplayer/ReplyAdmission.kt
apps/reply-player/app/src/main/java/sh/delo/holocene/replyplayer/ReplyPipeline.kt
apps/reply-player/app/src/main/java/sh/delo/holocene/replyplayer/ReplyWatcherService.kt
apps/reply-player/app/src/test/java/sh/delo/holocene/replyplayer/ReplyAdmissionTest.kt
```

## Independent rejection and completed repairs

The original independent **REJECT** report is preserved byte-for-byte in
`services/upload-proxy/evidence/HOLOC-122-review-59c91be.md`; the runtime original
was read only. `cmp` exited 0, with SHA-256
`a2bbf780f1dd519fda1d2c995583f0f76411756cd88606219f96c498662b01f7`
for both. It contains three actual synthetic repros on the rejected SHA; those
are baseline defect observations, not a passing verdict. New source is ready for
**independent re-review**, not automatically accepted by these repairs/tests.

1. **Quiescence across service replacement.** `ConsumerLane` serializes all
   journal operations per store/route/enrollment, with the production store keyed
   by canonical file identity. Journal v2 durably records an exact-generation
   output token **before** calling native preparation. `PlaybackQuiescence`
   retains actual prior handles and unsettled preparation across engine close
   and replacement. A new engine cancels its predecessor but cannot infer
   quiescence from an empty local handle. Receipt reads reload durable intent
   and reject both a live uncertain attempt and any persisted in-flight token.
   Failed release retains the same handle/token; existing polls can retry and
   clear it only after true release and durable clear. An unmatched durable
   orphan stays uncertain after registry/process loss; no auto-ack or silent
   migration discards it. Tokens fence exact generations, not bare keys.
2. **Private verified bytes.** `VerifiedReply.capture` copies transport bytes
   before digest validation and before the post-digest snapshot callback. Only
   copies leave its private storage; public `download` cannot expose the object
   used by preparation. `ReplyPlayback.prepare` receives the immutable verified
   value, not the transport array. The native adapter independently verifies the
   exact final local file content before giving MediaPlayer its descriptor.
3. **Bounded, lifecycle-responsive preparation.** Preparation and native
   state/start/release operations run on the consumer's native worker lane,
   outside the pipeline's serialized policy monitor. Its deadline starts before
   scheduling native work. `halt` and `close` change only short local cancellation
   state: they do not wait for native/file/store operations. The actual Service's
   pause/stop/destroy and poll-finally paths use `ReplyServiceSession`, the same
   composition exercised by tests. A cancelled/obsolete late handle cannot start;
   it is retained and released before intent clear or receipt. A synchronous
   prepare that never returns remains conservatively fenced, without blocking
   lifecycle actions or the existing authority polling invocation.

All **ten** added composed regression/control cases pass in the final 41-test
XML (2026-12-17T23:47:02Z, 0.756s test execution):

- failed old release -> close/recreate -> **no receipt** -> later true release
  recovery; confirmed old teardown -> successful replacement receipt;
- copied durable orphan intent -> empty new registry -> **no receipt**;
- shared transport mutation during post-digest snapshot -> unchanged verified
  download and unchanged prepared/started payload; unchanged bytes and mutation
  of returned adapter copies -> successful positive flow;
- blocked prepare -> prompt pause, destroy/recreate, withdrawal/poll and timeout;
  late handle release before receipt, never a late start; pause/resume recovery
  creates a fresh successful attempt with the original verified bytes.

The reviewed actual `ReplyWatcherService.createPipeline` is used throughout;
`ReplyServiceSession` is also used by the real native lifecycle, not just tests.
Fake adapters use synthetic bytes and in-memory stores only. Release is confirmed
by the adapter result, not inferred from an SSE write or a service instance's
absence. No physical-device or real enrollment/output claim is made.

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
wire, immutable metadata, retirements, request identities, observed-active
history and exact in-flight output tokens; checksum/scope/corruption failures deny. Retirement fences a generation,
not its bare key, so legitimate later same-key generations can play.

Listing captures immutable identity before object I/O, parses exact LIST size
and LastModified, and independently refreshes before returning candidates.
Download refreshes independently, checks raw length/SHA-256, then refreshes
again. `play` repeats download/verification and fresh admission before preparing
**local bytes**; a later fresh check gates actual start after preparation.
Verified storage is privately owned and the final native local payload is
checked again. No URL reaches MediaPlayer. Denied/prepared/withdrawn objects are not recorded
as played. Object-read failure is contained and cannot reuse earlier success.

The existing service poll invocation refreshes preparing/playing audio, without
a new background clock. A shared worker isolates native preparation/release;
short lifecycle cancellation and durable quiescence survive service replacement. It stops/releases on withdrawal, same-key replacement,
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
| Repaired Reply Player `:app:testDebugUnitTest`, offline | exit **0**, **41 tests**, 0 skipped/failures/errors; BUILD SUCCESSFUL in 10s, after the last Kotlin source edit |
| Repaired Android `:app:compileDebugKotlin`, offline | exit **0**, BUILD SUCCESSFUL in 13s |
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

Historical first-candidate runs: the first Kotlin run had 26 tests / 1 failed due to a test receipt callback
re-entering the polling lock; the callback was corrected, then all 26 passed.
That rejected candidate's 31-test run added preparation deadline, semantic receipt echo, active
same-key replacement, object-failure, and preserved no-backlog cursor regressions.
The repair then passed 41 tests after the final source edit, including all ten
review repairs/controls above. Proxy code/tests/runner and root API/web sources
are unchanged by this repair: their actual independent-review passes (191 proxy
tests; API/web typechecks exit 0) are reused, not re-run or represented as new
measurements. Gradle used offline cached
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
Repair compile/test logs are in the same profile scratch under
`holoc122-repair/`. The final XML was read for actual counts. These are private
verification scratch, not application source or a public artifact.
The required repair-turn global `git unpushed` sweep exited **1**, reporting
local work across 448 repo/worktree entries before this candidate push. It was
read-only; no unrelated work was adopted, stashed, reset, switched or committed. This lane is verified separately as clean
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
   cancellation remains responsive during blocked native preparation, and uncertain
   output remains fenced across service replacement until release is confirmed.
4. **No stale grant:** final checks at every edge, durable monotonicity and
   retirement, same-key replacement between LIST/GET/prepare/start and active
   playback, bounded late-completion fences and durable exact output tokens;
   failed-close/recreate and orphan-intent regressions included.
5. **Contract-faithful doubles:** strict synthetic v1 wire, exact metadata/raw
   digest, durable-store reconstruction, observed-active receipts, failure,
   release failure, timeout, unchanged-refresh continuation and between-check
   generation changes, transport byte mutation and blocked prepare across native
   lifecycle actions through the composed real service seam.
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
git diff 59c91be07355e70ed343255f089b3b11efb4e530 HEAD -- services/upload-proxy apps/reply-player
# Run only if code changed or an independent reviewer needs a fresh result:
services/upload-proxy/run-private-tests.sh
(cd apps/reply-player && ANDROID_HOME=/home/delorenj/Android/Sdk \
  GRADLE_USER_HOME=/home/delorenj/.gradle \
  heavy bash ./gradlew --offline --no-daemon :app:testDebugUnitTest)
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck
```

Independent re-review of the immutable repaired source is PASS. Source landing
is now expressly authorized; use the supplied non-rebasing, no-stash landing
sequence, keep shared main on its existing branch, preserve unrelated WIP, verify
commit ancestry and the exact-SHA no-restart workflow, then remove only this
clean merged worktree/local branch. Keep its remote checkpoint branch.
Parent HOLOC-119 retains real transport/credential/enrollment/inventory rollout,
all actual-consumer coverage, runtime acceptance and physical deletion authority.
