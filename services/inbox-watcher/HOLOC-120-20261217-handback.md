# HOLOC-120 — rejected source checkpoint and executable handback

## Disposition and authority

**Incomplete; independent review requests changes. Do not merge, deploy, enable the authority, or enable object deletion.** This is an ordinary-source remote checkpoint, not delivery of HOLOC-120. Holocene engineering owns the remaining implementation. No operator answer is needed. HOLOC-118 owns the separately required private full-watcher gate and preserved HOLOC-109 containment repair; its last live read was In Progress with a turn running and no completion evidence.

Live HOLOC-120 was In Progress, triaged and unheld when work began and again before checkpointing. Standing `~/.agents/AGENTS.md` source authority and HOLOC-119 permit ordinary reviewed source delivery; ticket exclusions prohibit deployment, enrollment/provisioning/credential/permission changes and physical deletion. Agent-tagged comments were not treated as owner grants. No main merge, restart, deployment, credential change, live bucket access, physical removal, consumer code or Earshot code change occurred.

PM delegated all application code. Implementer one returned two unfinished prototypes without an external blocker; replacement implementer completed bounded chunk and car-full-reply slices but left other publishers unsupported. Independent reviewer did not implement. No coding child remains running from this turn.

## Retrievable source and ownership

- Worktree: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-120-withdrawal-authority-20261217`
- Branch: `holoc-120-withdrawal-authority-20261217`
- Base and last observed `origin/main`: `b6dc224c166b9212da9199f6fd444a4d7ca3015f`
- Latest application/transport candidate: `a1e35ee79afa253d36fead2b0e7c5c39b2d2474c`
- Chunk review candidate: `5549274baa8ec552ee3d43d0e022f9aed8e1f78f`; car-full-reply follow-up `dbb871e40afb58ebb2addb6c9dde795712cc5a31`; transport follow-up `a1e35ee79afa253d36fead2b0e7c5c39b2d2474c`.
- This handback-only commit follows that candidate; use `git log -1` for checkpoint identity. Source is unchanged by the handback commit.

Owned paths are all under `services/inbox-watcher/`: `inbox_watcher.py`, `withdrawal_authority.py`, `withdrawal_adapter.py`, `withdrawal_coordinator.py`, `withdrawal_http.py`, `withdrawal_mc.py`, `test_holoc120_watcher.py`, `test_withdrawal_authority.py`, `test_withdrawal_transport.py`, `test_withdrawal_mc.py`, `HOLOC-120-authority-checkpoint.md`, and this file. No HOLOC-118-owned test/runner file was edited. Shared-main unrelated untracked runtime reports and all other worktrees were left untouched. API/web typechecks introduced no tracked change in this ticket worktree.

Ownership/sequence was recorded on HOLOC-120 and HOLOC-118: HOLOC-120 producer authority/coordinator, HOLOC-121 Agent Pad/Auto, HOLOC-122 upload-proxy/Reply Player, HOLOC-118 full private gate and existing fixture/containment repair. HOLOC-109 waits behind HOLOC-119 and HOLOC-118. Add/verify `HOLOC-118 --blocks HOLOC-120` for the final test prerequisite; it does not erase this ticket's own implementation gaps. Parent/descendant live relations were read before proposing that edge and showed no return path to HOLOC-118.

## What exists, and criterion coverage

1. **Partial contract:** SQLite revision snapshots and exact receipt HTTP adapter using the existing device-registry authentication seam; car versus Earshot channel kinds; consumer-shaped synthetic wire tests. No verified actual Earshot decoder/advance interoperability or finished route-to-bucket/enrollment lifecycle.
2. **Partial durability:** owner-bound generation reservations, cancellation fences, withdrawal/receipt records and pending/failed state retained. Important unresolved recovery gaps below; failed-removal retry metadata and full reconciliation are not implemented. Physical remover remains disabled.
3. **Not satisfied:** injected real chunk and car-full-reply entrypoints coordinate uploads and cancellation, but same-physical-key replacement can overwrite before old receipt/quiescence, and active-before-cursor crash gaps remain. Phone, narration, hold and retry publishers are unsupported/fail closed when the coordinator is injected.
4. **Narrow proof only:** blocked synthetic upload permits another thread to acquire watcher `mu`. SQL contention and fsync still occur under `mu`; independent probe confirms cancellation blocks unrelated work while SQLite waits.
5. **Partial tests:** actual watcher-entrypoint, private HTTP, synthetic mc-shaped transport, race and restart tests exist; passing narrow checks do not cover remaining paths or override reproduced defects. Full watcher suite not run on this candidate.
6. **Coordination recorded:** separate producer/consumer/test-runner ownership as above. No consumer or parent ticket was started/moved by this turn.

## Independent review and parent reproduction

Full independent local report: `runtime/holoc-120-authority-independent-review.md` in the main checkout. Reviewed exact `5549274`, extracted with `git archive`, not later moving worktree source. Parent compared authority/adapter/http/coordinator bytes from that review to latest candidate: identical. Parent also reran all six reviewer helper cases and both actual-watcher probes against latest `a1e35ee` in a private network namespace. All defect-observation assertions reproduced (exit 0); these are **observations of wrong behavior, not acceptance passes**:

- **P1:** publish old, withdraw, then publish new at the same physical key succeeds with zero receipts; new bytes replace old while its withdrawal remains pending.
- **P1:** transport writes then throws; durable intent is failed, but successful snapshot is empty and generic recovery omits ownerless intent.
- **P1:** `_publish_chunk` commits active authority then watcher save fails; snapshot remains active without a voiced cursor. Restart does not deterministically reconcile that active-unannounced generation.
- **P1/P2:** two route labels mapping to one physical namespace independently publish, leaving one advertised digest inconsistent with stored bytes. No canonical namespace/non-aliasing enforcement.
- **P2:** insert-only `UNIQUE(device)` prevents a new enrollment epoch for the same installation; no historical/current/revoked transition API.
- **P2:** private SQLite `BEGIN IMMEDIATE` contention makes actual `cancel_memo` hold global `mu`; another thread cannot take it for the observed 0.4-second window.

One positive control proves exact receipt retry persists idempotently. Neither it nor green focused tests negate these findings. Reviewer scratch repro sources remain at `$HOME/.hermes/profiles/holocene-pm/cache/scratch/holoc120-review/private/{probe.py,watcher_probe.py}`; they intentionally assert defects and must be converted into positive regressions when repaired.

## Actual checks

Parent, at latest candidate `a1e35ee`, worktree root:

```sh
mkdir -p "$TMPDIR/holoc120-parent-final"/{home,config,state,cache,tmp}
bwrap --unshare-user --unshare-net --die-with-parent \
  --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /lib64 /lib64 \
  --proc /proc --dev /dev --ro-bind "$PWD" /repo \
  --bind "$TMPDIR/holoc120-parent-final" /scratch \
  --chdir /repo/services/inbox-watcher --clearenv \
  --setenv HOME /scratch/home --setenv XDG_CONFIG_HOME /scratch/config \
  --setenv XDG_STATE_HOME /scratch/state --setenv XDG_CACHE_HOME /scratch/cache \
  --setenv TMPDIR /scratch/tmp --setenv PATH /usr/bin:/bin \
  /usr/bin/python3 -B -m unittest -v test_holoc120_watcher \
    test_withdrawal_authority test_withdrawal_transport test_withdrawal_mc
```

**Exit 0: 35 tests, 3.732s.** Read-only source; only scratch writable; private HOME/XDG/TMPDIR and OS network namespace. No host HOME, sockets, credentials or live bucket mounted.

Parent latest-candidate defect probes: `/usr/bin/python3 -B /private/probe.py`, **exit 0, six cases, 1.016s**; `/usr/bin/python3 -B /private/watcher_probe.py WatcherLockProbe.test_save_failure_after_active_commit WatcherLockProbe.test_contended_cancel_holds_watcher_mutex`, **exit 0, two cases, 0.696s**, under the same isolation shape and reviewer private scratch. Wrong outcomes reproduced, not a safety pass.

Worker historical runs: focused 26 then 28 passed; an earlier combined 52-test run failed the existing reupload race assertion for an extra conservative pending `c03` key; separate rerun passed and cause is not established. Full watcher gate was not run by parent or counted green; HOLOC-118 remains prerequisite. Independent audit did not cover the latest transport module or all watcher changes, and no complete passing review exists.

Required `pnpm --filter @holocene/api typecheck` and `pnpm --filter @holocene/web typecheck` were attempted in the worktree: **both exit 2**, absent worktree `node_modules` (missing Fastify/Node/React/Next types). No dependency installation or rerun was performed; these are failed checks, not proved source regressions. Full output was captured by terminal at `$HOME/.hermes/profiles/holocene-pm/cache/terminal-output/out-1797536898-4947-f100.log`. `git diff --check b6dc224 HEAD` exit 0 and owned worktree status was empty before this handback. No UI change or visual acceptance was claimed.

## Executable resumption

Prerequisites: re-read live HOLOC-120 and linked HOLOC-118 with explicit workspace/board; stop for human/hold/review rules. Preserve this existing branch/worktree. Ordinary source authority must still apply. No deploy, credentials or physical delete authority is implied.

```sh
cd /home/delorenj/code/33GOD/holocene
px --workspace 33god --board 727a2b17-a1dd-46f6-b583-afa5a2d2cdae show HOLOC-120 --json
px --workspace 33god --board 727a2b17-a1dd-46f6-b583-afa5a2d2cdae show HOLOC-118 --json
git fetch origin
cd .worktrees/holoc-120-withdrawal-authority-20261217
git status --short
git log -6 --oneline
```

Delegate a coding worker on this preserved lane. First repair the six confirmed defects with positive regression probes: choose immutable physical generation keys or enforce actual all-consumer quiescence before same-key overwrite; canonical physical namespace identity; explicit unresolved recovery/inventory fail-closed; recoverable authority/announcement protocol; immutable enrollment epoch history; bounded journal coordination outside global `mu`. Then complete Earshot/text, narration, hold, retry and cross-route cancellation/recovery; integrate and verify `McTransport` LIST provenance against the actual supported mc shape using private storage only. Preserve physical no-delete. Finish the consumer-facing contract fixture against the actual Earshot decoder and publish the stable interface to HOLOC-121/122.

Consume HOLOC-118's independently reviewed landed runner/containment repair via normal integration, never overwrite its active lane. Install locked worktree dependencies without changing manifests, rerun API/web checks and complete private watcher gate. Obtain independent review of the exact fully integrated candidate; only then integrate with `git pull --no-rebase origin main`, land reviewed source on main, push and verify ancestry. Resolve conflicts in unowned files by abort/hold, not by overwriting. Keep this branch/worktree until proper landing; do not reinterpret this checkpoint as accepted work.

Pillars: `belsky-doctrine` and Build LEGO, Not Statues — one generation authority for every advertised Holocene audio route, not a one-off key deletion workaround. Safety holds remain engineering responsibilities, not an operator permission question.
