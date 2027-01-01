# HOLOC-109: the removal worker behind the withdrawal authority

Branch `holoc-109-removal-path-20261218` (base `origin/main` 31e888f). Source only:
nothing here enrolls a consumer, attests a real inventory, writes a live bucket or
restarts a service. Production runs without `HOLOC_WATCHER_AUTHORITY_DB`, so it stays
in the containment branch below and removes nothing.

## Design

**The ledger is the queue.** Every retirement path in `withdrawal_authority`
(`withdraw`, and `_retire` through `cancel_owner`, `fail_publication` and
`recover_unannounced`) inserts a `removal_obligations` row. The remover works from
those rows, not from `state.json`. The watcher's `audio_withdrawals` /
`withdrawn_audio` intents mirror them for bookkeeping. An intent is dropped only
after a confirmed removal, and only when its `round` equals the removed generation's
owner `stamp`.

**Eligibility (`removal_eligible`, `eligible_removals`) is fail-closed.** An
obligation is removable only when all of these hold:

- the generation is retired (`active=0`), its intent is `withdrawn`, and it has a
  withdrawal request;
- the route has no `pending`/`failed`/`cancelled` intent, no active-but-unannounced
  intent and no `unresolved` row (the same fences as `snapshot()`);
- the inventory is complete, the namespace is bound, the wire revision is in range,
  an Earshot route carries no `replies` channel, and the route has at least one
  current enrollment;
- every enrollment row has a receipt for the request, including historical
  (replaced) epochs (the same rule as `begin_publication`'s same-key quorum);
- no newer `publication_intents` row that may have uploaded exists for the same route
  and key (an `aborted` one never started, so it doesn't count);
- the obligation is `pending`, or `failed` with `retry_at` set and `<= now`.

There is no TTL or age shortcut. `removal_eligible` also requires the caller's key
and canonical namespace to match the ledger, so a changed transport mapping can't
send a removal to another bucket.

**Where the success fact lives.** `record_removal_success(route, generation)` deletes
the obligation row in one `BEGIN IMMEDIATE` transaction, after re-checking that the
generation is retired, that no newer intent exists for the key (`ValueError('stale
removal generation')` otherwise; a second call raises `'unknown obligation'`) and that
every enrollment still has a receipt (`'removal quorum changed'`). The
generation, withdrawal, receipts and `withdrawn` intent stay as history. "Retired and
no obligation" means "removal confirmed".

**Serialization.** `Coordinator.remove(route, generation, key)` takes the same
per-(namespace, key) flock that `publish` holds, in non-blocking mode. If a publisher
holds the lock, it returns `False` and nothing is recorded. Under the lock it
re-checks `removal_eligible`, calls `transport.remove`, then calls
`record_removal_success`. A newer PUT of the same key cannot interleave.

**Transport.** `McTransport.remove` runs LIST, then `mc rm --quiet <alias/bucket/key>`
(the exact canonical target; no `--recursive`, no `--force`, no prefix), then LIST,
each with a 20 s timeout. LIST, not the rm exit code, decides the result. Absent
before the rm means success with no rm. Still listed afterwards raises. LIST is
validated, so a failed LIST raises before any rm. A crash between the rm and
`record_removal_success` is therefore idempotent: the next pass finds the object
absent and records success.

**Watcher.** `_drain_withdrawn_audio` first flushes queued owner cancellations, then
takes one of two branches:

- *No coordinator (containment):* zero object I/O. Intents stay in `state.json`.
  One `audio_removal_contained` line at most every 15 min.
- *Coordinator:* `_remove_withdrawn_audio` runs entirely outside `Watcher.mu`. If
  it is called while mu is held, it refuses and logs `audio_removal_under_mu_refused`.
  Each pass runs on its own thread, one at a time, under a 10 s budget, so a slow
  object store never holds up the tick. Shutdown starts no removal and waits at most
  5 s for the one in flight. For each eligible obligation, `_remove_one` calls
  `Coordinator.remove`. On success, `_forget_removed_intent` takes mu briefly to
  drop the round-matched intent and save `state.json`. On failure it calls
  `record_removal_failure` with a bounded error and `retry_at = now + backoff`
  (30 s, doubling, capped at 15 min) and keeps the intent.

A pass starts from `tick`, from `retract_reply` (after its mu section) and at the end
of `Watcher.__init__` (coordinator mode only), so a crash between enqueue and rm is
drained on restart. The startup pass also finishes the `state.json` bookkeeping of
removals that were recorded just before a crash; if that step fails, each later pass
tries it again until it succeeds. Every
cancel, retract and attempt cleanup still goes through `_withdraw_round` →
`_queue_audio_withdrawal`. No other `mc rm` remains in the watcher.

**Retained by design, never removed:**

- unknown-owner orphans (`_discard_audio` → `orphan_audio_withdrawals`): an unknown
  owner means an unknown generation;
- intents with no generation: never-published keys and legacy containment-era
  intents;
- superseded obligations (a newer intent exists for the key): never retargeted;
- generations whose revoked epoch never receipted.

Retention is the safe failure mode. `audio_removal_waiting` logs the fence (rate
limited) so a stuck route is visible.

## Releasing a fence (HOLOC-127)

A failed, cancelled or killed upload leaves bytes nobody can account for. Until it is
settled, `snapshot()` refuses for the whole route, so the phone plays nothing from it,
and nothing on the route is removed. `Coordinator.reconcile(route)` settles it:

1. It takes the generation's publication key lock without waiting. If the lock is held,
   the publisher is still working and the generation is left alone.
2. `Authority.retire_fenced` records that exact generation as withdrawn. It does not
   claim the bytes are absent. The snapshot now names the generation as withdrawn, no
   consumer may play it, and its removal still needs every receipt.
3. If nobody verified the upload, it may still land later (an orphaned `mc`, a slow
   server). Its key is marked `unverified` and `begin_publication` never uses it again.
   An upload that lands after its removal is a stray object that nothing plays.

An upload that was reserved but never started is simply `aborted`.

Only the V2 wire can finish such a removal. A V1 consumer acknowledges nothing it never
saw active, so the withdrawal stays listed for it and the obligation stays queued: the
route plays again, and the bytes are kept. Holocene Auto always uses V2
(`NativeWithdrawal.kt`). V1 has the same limit for any clip withdrawn while the phone was
offline.

The watcher reconciles every route at the start of each removal pass and logs
`audio_fence_released`. The Summary bridge does it after a failed upload, on a cancel,
and on every press.

`status(m)` uploads are unchanged and never count as receipts.

## Test changes

- New `test_holoc109_removal.py` (31 tests). It drives real entrypoints
  (`step_speak`, `step_mirror`, `_publish_chunk`, `retract_reply`, `cancel_memo`,
  `_audio_attempt`, `tick`, `shutdown`, a restart through `Watcher(state)`) with a
  real `Authority` and `Coordinator` over an in-memory transport, plus unit tests of
  the predicate on a bare ledger. It covers AC1 (blocked rm from mirror/retract,
  tick and shutdown never holds mu), AC2 (no removal before the first complete
  quorum: unknown inventory, partial receipts, replaced and added epochs, in-flight,
  failed and unresolved publications), AC3 (doubling backoff, crash before rm, crash
  after rm before record), AC4 (already absent counts as success, newer round
  untouched, remove/publish of the same key serialize, namespace change refused) and
  containment (no mc call, intents retained, one log line).
- `test_withdrawal_mc.py`: `test_put_exact_argv_raw_and_route_isolation` asserted
  `not hasattr(transport, 'remove')`. That containment-era assertion contradicts the
  remover this ticket requires. It now asserts the stronger property that publication
  never issues an `rm`. New `RemoveTests` pin the exact rm argv between two LISTs,
  the 20 s timeouts, absent = success, still-listed / timeout / LIST failure =
  raise, and invalid or prefix keys refused before any call.
- A mutation check (14 mutants in a scratch copy, outside the repo) was killed by the
  new suite. The mutants: removal under mu; dropped receipt, inventory, unresolved,
  newer-intent, backoff and namespace checks; current-epoch-only quorum; unrecorded
  failure; no key lock; no startup drain; round-blind intent forgetting; a
  containment fallback rm; absent treated as a failure.

## Baseline proof (AC1 regression on 60d25ce)

```
git worktree add --detach .worktrees/holoc109-baseline-60d25ce 60d25ce
cp test_holoc109_removal.py <baseline>/services/inbox-watcher/   # scratch, never committed
/usr/bin/python3 -B -m unittest -q test_holoc109_removal.RemovalNeverHoldsMu.test_ac1_blocked_rm_never_holds_watcher_mu
exit=1
AssertionError: False is not true : removal held Watcher.mu while blocked in mc rm
Ran 1 test in 1.009s
FAILED (failures=1)
git worktree remove --force .worktrees/holoc109-baseline-60d25ce
```

On 60d25ce, `retract_reply` ran `mc_.mc("rm", "--quiet", url, timeout=30)` inside
`step_mirror`'s mu section (baseline `inbox_watcher.py:2978`). The test blocks that rm
and a second thread cannot take `Watcher.mu` within 1 s. On this branch the same test
passes through the ledger path (`transport.remove` blocked, mu free).

## Checks (run from `services/inbox-watcher/` unless noted)

| command | exit |
| --- | --- |
| `/usr/bin/python3 -B -m unittest -q test_holoc109_removal` (31 tests) | 0 |
| `/usr/bin/python3 -B -m unittest -q test_holoc109_removal test_durable_withdrawal test_holoc120_watcher test_voice_publication test_withdrawal_authority test_withdrawal_mc test_withdrawal_review_repairs test_withdrawal_announcement test_withdrawal_transport test_withdrawal_composition test_holoc119_late_replied test_assigned_voices` (223 tests) | 0 |
| `python3 -m py_compile` on every touched `.py` | 0 |
| `git diff --check` (worktree root) | 0 |
| private gate (worktree root, committed tree) | see "Private gate" below |

## Private gate

Run from the worktree root on the committed tree:

```
TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch /usr/bin/python3 -B services/inbox-watcher/run-private-gate.py
candidate HEAD=85242a4d3977640f34756e65d8e2dc5839d377d5 archive-sha256=0b620abd63281b2ce83cf05ae2f5f4b88107bd300c6ac446836338a0f4396ba4
latency manifest sha256=27aad76dc8439b4e671692e07fbdcc41d288b881fed9ed91ee1712e418342814 total=872 latency=1 bulk=871
combined: {"discovered": 872, "run": 872, "failures": 0, "errors": 0, "skips": [{"id": "test_inbox_watcher.Pipeline.test_17_pad_tiles_are_all_routable", "reason": "no live agent registry on this machine"}], "unexpected_skips": [], "expected_failures": 0, "unexpected_successes": 0, "exact_partition": true, "latency_exit": 0, "bulk_exit": 0}
exit=0
```

The only skip is the known live-registry skip.

## Not done (reserved)

- No runtime enrollment, inventory attestation, credential or authority DB
  provisioning. The watcher still starts without `HOLOC_WATCHER_AUTHORITY_DB`.
- No live deletion and no live bucket write. Nothing touched production audio.
- No service restart, no deploy, no merge to main.
