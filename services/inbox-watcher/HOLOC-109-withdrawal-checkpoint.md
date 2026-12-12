# HOLOC-109 withdrawal checkpoint — NOT FOR DEPLOYMENT

**Status: BLOCKED.** This branch preserves unfinished work, not a safe candidate. Do not merge, deploy, restart the watcher, or treat green synthetic tests as acceptance. The independent adversarial review **BLOCKED** code commit `a40fe449a506c9687b37b5918003b5f9875b3dea`. Original AC2 remains unchanged.

- [HOLOC-109](https://plane.delo.sh/33god/browse/HOLOC-109/) — Holocene PM owns the watcher and Agent Pad work. Parent reports In Progress, unassigned, `lifecycle:blocked`.
- [EARS-115](https://plane.delo.sh/33god/browse/EARS-115/) — Earshot PM owns the missing generation-bound, consumer-visible withdrawal seam. Parent verified **EARS-115 blocks HOLOC-109**.
- Scope: every announced-audio withdrawal in this watcher, not just retract. Apply `belsky-doctrine` and Build LEGO Not Statues at that neighboring level, not a generic new platform.

## Preserved source and authority

Worktree `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-109-durable-withdrawal`, branch `holoc-109-durable-withdrawal`, base `29e8e554c14a2a529747346262a9c2441e81965f`. WIP commit `2c2092c22134cce2ba24b9c0be428e497ea9f0e6`; test-fixture repair commit `a40fe449a506c9687b37b5918003b5f9875b3dea`. The doc's commit is the branch checkpoint following these two commits; inspect `git log` for its exact SHA.

Owned changed paths:

- `services/inbox-watcher/inbox_watcher.py`
- `services/inbox-watcher/test_assigned_voices.py`
- `services/inbox-watcher/test_inbox_watcher.py`
- `services/inbox-watcher/test_voice_publication.py`
- `services/inbox-watcher/test_durable_withdrawal.py`
- this evidence document.

No permission is granted by this checkpoint to delete live objects manually, send to clients, change credentials, ship mobile releases, or modify unrelated worktrees. Scratch and private synthetic fixtures only for tests.

## Consumer contract and independent review

The independent review and parent reproduced the following with inert transports; source joins below identify the audited commits. These are source/fixture findings, not deployed-device proof.

1. **Both WIP receipts are invalid absence barriers.** `inbox_watcher.py:1194-1209,3366-3395` uploads car status JSON twice, including an invented `delo/<EARSHOT_BUCKET>/status/...` copy. `mirror_to_earshot` (`:5240-5279`) publishes playable audio directly into the phone channel. At Earshot `0d45837ff792193ab9e8d283a5aaca5f35f70852`, `ChannelPoller.kt:216-247,340-366` lists the channel, `core/ArrivalTracker.kt:32-62` selects listed playable keys using `LastModified|key`, and `core/AudioKeys.kt:3-16` recognizes audio extensions. `EarshotService.kt:180-184` sends arrivals to `PlaybackController`, which queues and downloads the listed object (`PlaybackController.kt:500-520,796-842`). Sibling text is joined to audio, not a separate revocation cursor (`core/ReplyText.kt:12-16,40-60`). An unrelated status upload does not revoke listed, in-flight, queued, cached, or playing audio. The distinct signed private-replies path is not this producer and does not prove queued-item withdrawal.
2. **Car status is also insufficient.** `apps/agent-pad/src/main.tsx:153-175,1419-1441` lists reply objects directly, and `:1465-1477` consumes pushed voiced/replied/offered keys. `services/upload-proxy/upload_proxy.py:1495-1506,1588-1599,1614-1626` fans out and replays keys. A status write neither withdraws those sources nor invalidates stale listings, replay or queued/cached audio. Existing watcher offer/take/release arbitration and heard beacons are not consumer withdrawal acknowledgements (`upload_proxy.py:401-414,432-434,617-656`; watcher `:5200-5233`).
3. **Confirmed deterministic reuse defect.** The real `retract_reply` followed by a fixture publication of a later generation at the identical object key leaves the state pointing at the key while the car status has `reply_key=None`: `StatusWriter._forbidden` grows permanently (`inbox_watcher.py:784-817`). Retry/rescue guards do not make this safe; revive can preserve the reply stamp and reply keys have second-level granularity (`:1307-1310,5336-5345`). The probe constructed later state; it did not run an entire production retry pipeline. Simply removing the fence risks stale resurrection.
4. **Confirmed outer-lock defect.** A synthetic call to real `retract_reply` inside an already-held `RLock` reached blocked fake rm while another thread could not acquire `mu`: `rm_reached=true`, `mu_acquired=false`. Exiting its own nested lock is not an outermost unlock (`:2998-3003,3392-3395`). The sole production `retract_reply` call found (`:3714-3717`) is outside its immediate lock; the probe does **not** establish a current production outer-held call chain.
5. **Generation/snapshot race is a blocking risk, not a reproduced production interleaving.** Drain snapshots due keys and a memo-level barrier, then confirms and removes without revalidating generation/attempts (`:3375-3395`). Intents are keyed only by object key and record a mutable current round (`:3331-3339`); a later attempt can begin after the snapshot. The existing newer-round fixture uses distinct keys and no interleaving. Prove or eliminate same-key new-attempt and new-intent/ack races with actual entrypoints before accepting.

The existing-public-entrypoint regression shows the safer `step_mirror` route, but does not establish the outer-lock property for all callers. The WIP's two fake status-upload receipts do not model either actual consumer.

## Acceptance and evidence matrix

1. **Unified path / durable intent:** WIP attempts to cover retract, idle/in-flight cancel and attempt cleanup with per-object persisted intent and cursor clearing; not accepted until exact generation identity and all entrypoints are proved.
2. **Confirmed absence before deletion at both car and phone:** **BLOCKED** by actual consumer contracts above. Preserve the requirement; no fabricated status document or weakened interpretation.
3. **Outside `mu`, per-key result, success-only durable acknowledgement and backoff:** WIP tests exist, but outer-held `RLock` defect is confirmed; fix and prove all paths.
4. **Startup/shutdown drain, restart recovery, absent-object idempotence and crash repeats:** synthetic WIP coverage exists; full lifecycle and persistence guarantees remain unproven after repairing consumer/locking protocol.
5. **Intended round only; no newer-round delete:** deterministic reuse defect confirmed; same-key snapshot race remains unproven and blocking.
6. **Public-entrypoint lock regression:** candidate test passed, baseline `60d25ce` failed behaviorally with `AssertionError: step_mirror holds mu during blocked rm`, not because a helper was absent. It covers one route only.
7. **Destination delay/failure, first confirmation, retry, restart, absence and newer rounds:** existing fixtures assume two status writes and are not valid consumer confirmation. Replace/extend with exact-generation fake-store/proxy and real consumer behavior tests.
8. **Full suite, independent review, landed restart/active proof:** pinned full watcher suite passed but independent review blocked the code. No landing, restart or active-service proof; repeat independent review after repair.

## Checks on the preserved code

- Pinned Python: `heavy /home/delorenj/.hermes/installs/8939a02a6bce15ab/environments/759a98e267f14171b5005718d7238a21/venv/bin/python3 -B -m unittest discover -s services/inbox-watcher -p 'test_*.py'` — exit 0, **720 tests / OK**, 216.726s. This does not prove AC2.
- Unpinned `heavy python3 -B -m unittest discover -s services/inbox-watcher -p 'test_*.py'` — exit 1, 720 tests, one failure and two errors in device-registry tests; `heavy` resolved mise Python 3.14.4 lacking `os.memfd_create`. Original full run before fixture repairs had three different cancellation/browser failures.
- Offline workspace dependency installation and `heavy pnpm --filter @holocene/org-model --filter @holocene/bloodbank-client build` exited 0. `heavy pnpm --filter @holocene/api typecheck` and `heavy pnpm --filter @holocene/web typecheck` each exited 0 on WIP after package builds; application/shared API and web inputs were unchanged by fixture-only commit. These are not consumer-contract proof.
- Focused repaired cancellation/browser tests: exit 0, three tests. The baseline browser test's extra fake request was `on_call` fetching operator state through the test's globally mocked `urlopen`; the fixture now isolates `fetch_operator`.

To reproduce the required existing-entrypoint baseline-red probe without touching any checkout or live service, from the isolated worktree with scratch-only `TMPDIR`:

```bash
export TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch
set -o pipefail
probe=$(mktemp -d "$TMPDIR/holoc109-baseline.XXXXXX")
git archive 60d25ce services/inbox-watcher | tar -x -C "$probe"
cp services/inbox-watcher/test_durable_withdrawal.py "$probe/services/inbox-watcher/"
(cd "$probe/services/inbox-watcher" && python3 -B -m unittest test_durable_withdrawal.DurableWithdrawal.test_public_mirror_releases_mu_during_blocked_rm)
# Expected on 60d25ce: exit 1, AssertionError: step_mirror holds mu during blocked rm.
(cd services/inbox-watcher && python3 -B -m unittest test_durable_withdrawal.DurableWithdrawal.test_public_mirror_releases_mu_during_blocked_rm)
# Expected on the preserved WIP: exit 0. Neither result proves the outer-held-lock case.
```

## Safe recovery and remaining work

1. Preserve this branch/worktree. Inspect `git status --short --branch`, `git log --oneline -3`, the exact consumer implementations, and EARS-115's actual landed source and rollout evidence. Do not reset, rebase, or clean over another owner's work. Reconfirm current ownership and state before writing.
2. Earshot PM must deliver or demonstrate an equivalent generation-bound consumer-visible revocation/absence protocol for the actual list, in-flight response, queue/download/current and offline/restart paths. Holocene PM must coordinate the corresponding Agent Pad list/push/replay/queue seam and watcher owner. An indirection is acceptable only if every active route and already-issued/queued data are accounted for; a status file or claim release is not sufficient. Define exact-generation acknowledgements and fail closed on ambiguous/offline consumers; do not count old clients as compliant without rollout proof. Already-played audio cannot be unheard.
3. In a supervised scoped implementation, replace WIP barriers with durable per-object/per-generation intent and receipt identities, serialize publications, attempt starts, withdrawals and acknowledgements, revalidate before physical removal, and prevent stale resurrection without suppressing legitimate key reuse. Drain only from guaranteed outermost unlocked boundaries; retain failures with backoff, acknowledge successes durably and make crash-repeat/absent rm safe.
4. Use private fake store/proxy fixtures to block each destination separately and prove absence at the **actual** consumer seam before any rm. Replay stale listings/pushes, test queued/downloaded items, offline/restart, per-key failure, new intent during a drain/ack, and same-key new generation while an old rm is paused. Exercise retract, idle/in-flight cancel, attempt cleanup, both outer-lock paths and baseline-red public entrypoint. No live object I/O or client sends.
5. Rerun full watcher suite, API/web typechecks as appropriate, and independent adversarial review on the exact candidate. Only after all acceptance gates and owner dependency proof pass should the authorized owner land, restart the landed watcher, and verify active service. This checkpoint itself is not authorization to skip those gates.
