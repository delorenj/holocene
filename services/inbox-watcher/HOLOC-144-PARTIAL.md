# HOLOC-144: executable Summary authority handoff

This records the HOLOC-144 source candidate and its historical checks. Later
integration is described at the end of this document. No live provisioning, mobile
release or physical-device acceptance is claimed.

Decision: share one native authority/expiry path for every governed Summary,
rather than permit one fixture or trust page expiry. Basis: `belsky-doctrine`,
`it-behaves-like-it-looks`, `nothing-parked-only`. No modality/parking gate was
added. HOLOC-142 still owns the actual Summary lifecycle attempt caller.

## Independent-review P1 repair

Prior candidate `fa16ad48e071a644675c37483ee0c742b73faebb` was independently
rejected for losing null trust when a successful renewal arrived before the
output-owner callback dispatched. Implementation/test fix commit:
`442a519300afe31d4260886d6bb19c57bc95047d`. The handoff update that records this SHA is documentation-only.
That repair's joined regression first failed against the rejected code; its
historical full suite passed 391 native tests, including 15 actual-producer
Summary tests, plus 83 private watcher tests and both required typechecks.
Subsequent independent review of `84eb785b70e14b7207ceeca059215cc446f76859`
confirmed the original playing-output P1 fixed but rejected a separate missing
denial callback for pending grants invalidated by trust failure.

The current narrow follow-up separates trust failure from explicit stop/reset:
an invalidated live pending grant is discarded and reports `UNAVAILABLE` exactly
once; intentional stop/reset remains silent, and later chunks still suppress
per-chunk denial as before. Whole V1 replies, first/later V1 chunks and actual
producer Summary requests have callback-count, zero-output, token-cleanup,
successful-renewal and independent-retry regressions. Parent final targeted
verification and main landing remain pending. Receipt/release ownership and all
source-only boundaries are unchanged.
Current checks pass: 35 focused V1/Summary tests; 395 full native tests in 46
suites (including 16 joined Summary tests); 83 private watcher tests; both API
and web typechecks.

## Wire and trust contract

- Default stays **`earshot-withdrawal.v1`**, GET `/v1/withdrawal`. Its exact
  schema is unchanged; V1 Summary admission is denied.
- Opt in explicitly to **`earshot-withdrawal.v2`**, authenticated GET
  `/v2/withdrawal`. Failure never retries V1. HTTPS termination and a native
  independently configured route, enrollment, installation and existing
  `CredentialResolver` are required. The same registry-authorized
  credential epoch and installation binding apply to the producer snapshot.
  Redirects, a lost credential call fence, unavailable authority and invalid
  responses are not success. Transport remains no-store.
- Exact top-level V2 members: `version`, `route_id`, `enrollment_id`,
  `installation_id`, `revision`, `issued_at`, `current_until`, `active`,
  `withdrawals`. No missing/extra/duplicate members, fractional/negative
  numbers, coercion or automatic version negotiation are accepted.
- Active entries retain `channel`, `key`, `generation`, `sha256`, `size`,
  `published_at`; Summary additionally requires `expires_at`. The producer
  reads the deadline from the exact active attempt with matching route,
  generation, channel, key, digest, size, context revision and context binding
  in the existing authority transaction. `published_at` is immutable descriptive
  metadata, **not** a lease or a source of expiry/currentness authority.
- Route/enrollment/revision, generation/channel/key, SHA-256 and byte count must
  match the native bytes. Page metadata cannot install authority, renew a lease
  or supply the expiry. Retired generations never resurrect; replacing a key
  requires a new generation and the producer's existing withdrawal quorum.
- `revision` and `issued_at` never decrease. Same-revision renewal requires
  identical semantic content (excluding only the two lease timestamps);
  identical issue time also requires identical `current_until`. Generation
  identity, bytes, publication metadata and deadline are immutable even across
  later revisions. Durable replay enforces these facts across process restarts.
  V1 history is not silently reinterpreted as V2; changing a nonempty journal's
  protocol/scope needs a separately authorized migration, not a reset here.
- V2 `withdrawals` is an acknowledgement queue, not a history: the withdrawals this
  enrollment has not acknowledged, oldest first, at most 256 per reply. An entry leaves
  only through this enrollment's own receipt, so an install that was offline learns of
  every one, a page per refresh. A committed receipt raises the route revision, because
  the list may only change with it. V1 still lists every withdrawal and is unbounded.
- `active` alone permits playback. The producer never activates a generation twice, so a
  generation that is in neither list is retired. This relies on never restoring the
  producer's journal to an older copy.
- A V2 install also acknowledges a withdrawal of a clip it never saw, once no output
  token holds that generation. V1 acknowledges only clips it observed as active.
- Receipts deliberately remain the existing V1 POST `/v1/withdrawal` contract,
  including route/enrollment/request/channel/key/generation/result and exact
  durable echo. There is no new command producer, event feed or receipt type.

## Clocks, exclusive deadlines and replay

Units are deliberate: `issued_at` / `current_until` are **Unix milliseconds**;
Summary `expires_at` is **Unix seconds**. Native wall time is Unix milliseconds;
elapsed time is Android `SystemClock.elapsedRealtime()` milliseconds (includes
sleep). Tests inject both clocks and the one-shot scheduler.

The producer issues `current_until = issued_at + 5000` inside its snapshot
transaction. Native accepts only a positive interval at most 5000 ms. It accepts
an issue time at most 3000 ms ahead of the observed device wall clock; greater
skew fails closed. Given
request start `(W0,E0)`, current `(W,E)`, issue `I`, lease end `U`, and Summary
deadline `D` converted to ms, the exclusive remaining budget is:

```text
B = min(U-I, U-W0, D-W0, D-I)
remaining = max(0, min(B-(E-E0), U-W, D-W))
permit only when remaining > 0
```

For lease-only checks the `D` limits are absent. This is conservative: both the
server-relative lease/deadline budgets begin at the actual native request start,
before credential admission and I/O, not at response arrival. Delayed responses
consume the budget. A slightly slow device clock cannot extend the server-relative
deadline; a clock ahead can deny early. Equality at either deadline denies.
There is no assumption that publication time establishes synchronization.
Meaningful synchronized UTC and a faithful elapsed clock are operating
prerequisites, not facts proven by a transport response.

Wall or elapsed rollback at any observation permanently poisons that source's
process-local clock history. Playback observations and later requests share the
same clock high-water marks. Journal checks also reject regressing request-start
and arrival pairs. A forward clock change can deny early at the next observation;
the independently scheduled elapsed budget still bounds output lifetime.

The journal stores exact wire history, output tokens and echoed receipt facts,
**never** monotonic timing objects. Replaying cached history cannot authorize
Summary. Re-fetching the same `(issued_at,current_until)` within a process retains
its original timing envelope even when wall time stalls or trust was temporarily
unavailable. After reconstruction a new authenticated request must have a
strictly newer issue time than persisted history; an old cached lease cannot get
a new elapsed start. A freshly issued, semantically equivalent same-revision
lease can renew validity without changing generation or deadline.

## Invalidation and output release

A Summary is a snapshot of its button press (`HOLOC-141-CHECKPOINT.md`), so later
transcript, process or session changes do not invalidate it. The next press on that
pane, expiry, cancellation and explicit withdrawal do, through the existing
authority/coordinator transactions and guards.

This is **bounded lease currentness, not instantaneous cross-network push**.
A change after a snapshot transaction can be unseen for the remainder of its
at-most-five-second request-start budget (or the generation deadline, if earlier).
An authenticated refresh can observe earlier invalidation sooner; unavailable or
malformed refresh closes local trust. Live outputs schedule renewal before the
lease expires; failure still invalidates trust and stops output.

Local unavailability is a **sticky output invalidation**, not merely the latest
snapshot value. The native listener records a process-local failure epoch for
every null controller transition before coalescing output-owner callbacks.
On dispatch, `NativeAudioPath.adopt` invalidates the old queue/player attempts
**before** adopting any newer valid snapshot. Pending admission/relicense grants
captured before that failure are discarded rather than offered after renewal.
For a live pending admission, that trust-failure discard invokes its existing
`UNAVAILABLE` denial callback once: no arbiter/player phase will follow for an
attempt that never queued. Explicit stop/reset takes precedence and stays
intentionally silent; `replyChunk` still forwards denial only for its first
chunk. A later retry is a separate request and never duplicates the old callback.
A valid renewal can authorize an explicit new attempt, but cannot erase the
failure, resume its old handle, or implicitly replay its old queued clip.
Coalesced successful renewals without an intervening failure leave a still-valid
playing attempt untouched. Existing confirmed-release/token/receipt rules below
apply even when renewal arrives before the output-owner queue dispatches.

`AutoWithdrawalController` arms one cancellable deadline for the earliest
unexpired Summary or currentness lease. Deadline callbacks use only in-memory
trust, not network/disk I/O; they notify `NativeAudioPath` on its serialized
output context. The real `WithdrawalAudioFence` removes invalid queued clips and
halts preparing/playing Summary through the real `ReplyPlayer`. A late prepared
handle can never start. Wake-up execution is subject to normal OS/owning-thread
scheduling; this is not a hard-real-time speaker cutoff guarantee.

Queue-only leases close on discard. A handed lease closes only after the actual
handle is positively released (including a late handle after cancelled prepare).
Unconfirmed/refused releases retain durable tokens and are retried by the
controller/player; a stopped UI/player row alone is not quiescence. Receipts
cannot pass while any exact-generation token remains outstanding. Local expiry
does not fabricate a producer withdrawal request or a receipt: the producer must
first publish that exact withdrawal in an authenticated snapshot.

## Execute the handoff

From this checkout, with existing offline native dependencies:

```sh
./services/inbox-watcher/check-holoc144-source.sh
```

It runs the bounded watcher regressions in real bwrap private networking,
read-only source and tmpfs journals, both required pnpm typechecks, and:

```sh
cd apps/auto
ANDROID_HOME=/home/delorenj/Android/Sdk heavy ./gradlew \
  :app:testDebugUnitTest --offline --no-daemon --max-workers=4 \
  --rerun-tasks --console=plain
```

Logs and individual exit receipts go to
`~/.hermes/profiles/holocene-pm/cache/scratch/holoc144-{watcher,typechecks,native}.{log,exit}`
(override directory with `HOLOC144_LOG_DIR`). This check writes only worktree
build caches and disposable fixture state, never live journals or audio.

`NativeSummaryAuthorityTest` starts the actual Summary producer in bwrap
(`--unshare-net`, read-only source, tmpfs), and bridges its authenticated Adapter
over JVM loopback to `NativeWithdrawalTransport`. Its controlled clocks exercise:

- fresh native admission and playback start of fake bytes; V1 denial;
- exact/late deadline rejection and queued/preparing/playing expiry;
- missing, delayed and in-flight refresh; cached identical wire and stalled wall;
- same-revision renewal, malformed/mismatched wire, equivocation at the same
  and later revisions, installation mismatch and clock rollback between requests;
- restart without lease restoration and durable revision/generation rollback;
- earlier context invalidation and explicit withdrawal; unconfirmed release
  blocking receipts and same-key reuse; confirmed release before receipt;
- a prepare job still in flight at expiry: no receipt before its late handle's
  actual release confirmation;
- failed refresh followed by successful same-content renewal before output-owner
  dispatch, including a success callback already pending or a failure dispatched
  separately; failed release retains the exact token and blocks withdrawal
  receipts/same-key reuse until actual release;
- queued, preparing and undelivered admission attempts across that transition;
  unchanged successful-renewal control and explicit-new-attempt-only recovery.
- V1 whole/first-chunk pending denial exactly once, later-chunk suppression,
  stop/reset silence before/after trust failure, and successful pending refresh;
  actual-producer Summary pending denial/cancellation and independent retries,
  with zero old output, closed tokens and no fabricated withdrawal receipt.

These are actual producer/consumer integration tests with a fake backend, not a
second admission/player implementation, a generated-audio test or device proof.
`WithdrawalTimingTest` covers clock arithmetic/boundaries independently; the
existing native and watcher suites remain regression checks.

## Later integration

The later native installer provisions a scoped journal from the enrolled credential
and installs a V2 controller. `SpeechHost` uses the governed Summary path. Live
outputs schedule renewal before lease expiry. These are source changes, not proof
of a mobile release or device playback.

The V2 journal keeps its newest snapshot, plus older snapshots only where they prove an
outstanding output token. The newest one keeps every older snapshot refused; dropped
clips cannot play because they are not in `active`. A token whose process died never
clears by itself, so its withdrawal keeps one place in the 256-entry page and its
snapshot stays (HOLOC-156). V1 pruning is unchanged. The 10,000-entry and 32 MiB
bounds still apply and fail closed. Never reset the journal as a shortcut.

Receipts go out one per worker job, and none while output lives on a lease, so a backlog
cannot delay a renewal. A failed receipt ends the pass and goes last in the next one.
Finishing a page does not fetch the next one: the next clip or app start does, so a
backlog clears over a few clips.

The server and app halves of this ship together. An app that reads V2 with the earlier
journal cannot acknowledge clips it never saw, so 256 of them would fill its page for
good, and it keeps a snapshot for every acknowledged withdrawal until its journal is
full and denies everything. No release up to `auto-v0.2.23` reads V2.
