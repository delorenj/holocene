# HOLOC-122 source-lane checkpoint — blocked before implementation

## Continuation after owner clarification

Unknown-generation legacy events are explicitly deny-only; no producer change is
required to implement that safe default. The earlier characterization of a
producer-contract collision as a blocker is superseded. This checkpoint is
still **incomplete and not review-ready**, because the Reply Player positive
admission and quiescence work below is not implemented.

The proxy now preserves an optional `audio_generations` map keyed by each audio
key field, and calls a source-only injected `Admission` from the real SSE
handler for each live or replayed event. Unbound/unknown/unavailable audio keys
are stripped while non-audio fields survive; no production authority is
installed. Its strict synthetic snapshot adapter tracks revisions, identity
bindings and retirements in memory; this is not durable across restarts, and
it has no bounded transport or serialization with final socket write. Treat the
positive seam as experimental, not proof that stale authority decisions are
impossible. No receipt is issued. The Reply Player actual listing and playback
entrypoints deny using `ReplyAdmission.available() == false`; this is only
containment, not the requested positive implementation. Existing streaming code
must not be enabled by flipping that function: it lacks independent download,
raw-byte, generation and quiescence fences. `ReplyAdmissionTest` only proves
that deny constant, not real player integration.

Current actual verification: private network-isolated `python3 -B -m unittest
-v test_withdrawal_admission test_upload_proxy.PushHubBehaviour` exited 0,
7 tests; one drives `Handler._events` through a withdrawal between subscription
and replay, no real network or audio. `ANDROID_HOME="$HOME/Android/Sdk"
./gradlew --offline :app:testDebugUnitTest --no-daemon` exited 0 with one
new JVM test; this Gradle invocation was not network-namespaced, but used
Gradle offline mode and contains no audio/network test calls. Prior online
Gradle dependency resolution was run to recover the missing Android plugin;
no application endpoints or real audio were contacted. Android and workspace
builds created ignored outputs in this isolated worktree. Prior API/web checks
remain valid for unchanged sources. The decoder, LIST, digest, positive player,
withdrawal stop, timeout, persistence and no-false-receipt tests are not done.

Next: replace the player's constant with an injected strict snapshot adapter and
serialized durable revision ledger, build a generation-bound LIST/download/raw
verification pipeline, fence asynchronous playback and refresh failure, prove
quiescence before any receipt, and exercise actual entrypoints with private JVM
fakes. Harden the proxy adapter for bounded I/O, persistence, and final-delivery
races, then run relevant suites and independent review. No source is authorized
to land or deploy merely because the deny-only paths compile.

## Status and boundary

No acceptance criterion is claimed complete. This is a documentation-only
checkpoint, not a review-ready implementation. Base is origin/main
`6e6caa8a76e22b7e7e4ad8292bf081781382971f`; isolated branch
`holoc-122-proxy-reply-withdrawal-20261217` is in
`/home/delorenj/code/33GOD/holocene/.worktrees/holoc-122-proxy-reply-withdrawal-20261217`.
The checkpoint commit is the current branch HEAD. Shared main was not changed.
No deployment, restart, enrollment, credentials, physical deletion, board write,
real audio or live service interaction was performed.

## Actual ownership and collision

* Proxy owns `services/upload-proxy/upload_proxy.py` and
  `services/upload-proxy/test_upload_proxy.py`: `push_event` reduces incoming
  facts to bare object keys, `PushHub` retains them in a replay ring and
  `Handler._events` emits that backlog. Live queued events take a separate path
  through the same handler. A stale event cannot safely acquire the generation
  currently bound to its bare key: that generation could be a replacement.
* Player owns `apps/reply-player/app/src/main/java/sh/delo/holocene/replyplayer/ReplyWatcherService.kt`:
  `newestUnplayed` parses only LIST keys and `play` passes a URL directly to
  `MediaPlayer`, with no raw-size/digest check or ongoing withdrawal fence.
  The player has no test source set in the baseline. This is independent Android
  code; a Python-only adapter cannot be shared directly with it.
* HOLOC-120 at `12bef9a958153743ba1aaff56f9087b9d433df38`, read-only, owns
  producer/authority. Its `services/inbox-watcher/HOLOC-120-PRODUCER.md` defines
  source-only `earshot-withdrawal.v1` snapshots and exact receipt binding. It
  requires exact LIST size and LIST LastModified in UTC epoch milliseconds, plus
  independently checked downloaded raw length and SHA-256. Authority returns 503
  for unresolved publications, not an empty successful snapshot. Live routing,
  enrollment and credentials are not implemented or authorized here.
* That HOLOC-120 watcher's `PUSH_HINT_KEYS` and its `voiced`, `replied` and
  `narrated` payloads carry bare keys, not the immutable authority nonce. The
  HOLOC-122 baseline proxy drops all unknown fields in `push_event` as well.
  Consequently checking the latest snapshot by key cannot prove that a replay
  event refers to the currently active generation. Handling old/reordered
  events without false authorization requires an agreed generation-bound
  producer-to-proxy event binding or an explicitly designed deny-only behavior.
  The producer is explicitly out of this lane and concurrent HOLOC-120 work is
  still in progress. No overlap was edited while the contract collision is
  unresolved.
* Parent source checkpoint was read from
  `fd3f208ed7ee69fce9d07c3e4c5665a9507734cf:services/inbox-watcher/HOLOC-109-20261217-checkpoint.md`.
  Landed `apps/agent-pad/src/withdrawal.ts` at the base provides a strict
  consumer decoder and fail-closed source adapter; its authority is not deployed.
  No Agent Pad or Auto files were edited.

A snapshot-only check cannot guarantee in-flight playback quiescence by itself:
consumer scheduling, bounded refresh/failure handling, player stop/release and
receipt-after-quiescence must be implemented and tested together. An observed
withdrawal is not proof that an offline or old consumer is quiescent. No receipt
must be sent for unobserved or still-playing generations.

## Actual checks

* `pnpm install --offline --frozen-lockfile --ignore-scripts`: exit 0, using
  local cache only; worktree-local ignored dependencies were created.
* Initial API and web typechecks each exited 2 without worktree dependencies;
  after install both exited 2 because shared package outputs had not been built.
* `pnpm --filter @holocene/bloodbank-client --filter @holocene/org-model build && pnpm --filter @holocene/api typecheck && pnpm --filter @holocene/web typecheck`: exit 0. Local ignored build outputs and TypeScript cache may have been generated.
* Private source-only baseline replay suite: `bwrap --unshare-user --unshare-net`
  with `/usr`, `/lib`, `/lib64` and this worktree read-only, scratch-only HOME
  and TMPDIR, `/usr/bin/python3 -B -m unittest test_upload_proxy.PushHubBehaviour`:
  exit 0, 2 tests. These baseline tests do not cover withdrawal and are not
  evidence of acceptance.
* No player test was run; no player test exists in the baseline and no player
  implementation was changed. No contract-faithful withdrawal doubles were run.

## Required continuation

1. Coordinate with HOLOC-120 owner on binding each published audio key to its
   immutable generation in every relevant delayed NATS fact and early push hint,
   including separate chunk/full/progress keys, preserving that identity through
   `push_event` and ring storage. Until that exists, suppress generation-unknown
   replay rather than join an old event to a newer active key. Account for
   existing unversioned/stale events and independently verify current contract.
2. Implement a shared *contract* adapter at the consumer level (language-local
   implementations for Python proxy and Kotlin player) without rebuilding the
   authority. Tests must exercise actual handler/player entrypoints, monotonic
   durable revisions and retirement, LIST provenance and raw size/hash, timeout,
   withdrawal and same-key replacement between every check and use, and
   playback stop/quiescence with no false receipt. Default production source
   admission must deny until real authority wiring is separately authorized.
3. Build and run private synthetic proxy/player suites; rerun both root
   typechecks and obtain independent review on the exact candidate. Preserve all
   owner paths and follow `git add -- <owned paths>` plus `git commit --only --
   <owned paths>`. Do not land main, deploy, enroll or delete under this task.
