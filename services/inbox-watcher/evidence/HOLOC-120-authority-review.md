# HOLOC-120 authority narrow accepted review — 023ff79

**Scoped source verdict: PASS; no actionable findings in the requested authority/coordinator re-review.** Exact immutable candidate `023ff7927d2f094e5b5a3c17fff5b37a07a3cfde`, separately archived. Prior reviewed candidate `efdca5b016fb890ce132cf06d70461782bc144eb`. This does not approve watcher overall, live rollout, real inventory, consumer quiescence, physical deletion or operational use. Watcher outbox/narration and the parent-run gate are separately owned.

## Resolution and evidence

The prior conditional callback defect (`runtime/holoc-120-authority-repair-review-final.md`) is repaired at `services/inbox-watcher/withdrawal_coordinator.py:61-71`: `fail_publication` executes in `finally` if the retiring callback fails. Independent public Coordinator/Authority positive probe causes published `ValueError` and retiring `OSError`; the latter retains the former as exception context, and a reopened journal contains the exact withdrawn generation and a matching outstanding removal obligation. Snapshot fails closed for the unresolved publication. Synthetic store only.

Separate independent positive probe uses the **actual Watcher `PublicationGate`** with a blocked admitted synthetic sender. It asserts gate closed and authority generation still active while coordinator waits to join sender; after release the worker exits and reopened authority has exact withdrawal and removal obligation. The candidate's own `CallbackCleanup` tests additionally check same-key replacement and stale old cleanup. This is gate-object ordering, not a full Watcher end-to-end admission or real delivery claim; separate watcher review owns those boundaries.

The previous four authority repairs retain the bounded positive evidence in `runtime/holoc-120-authority-repair-review-final.md`: frozen reuse quorum across enrollment/replacement/inventory mutation, historical epoch receipts, later-intent stale failure fencing, and actual private registry/Adapter epoch credential and revocation paths. Git diff verifies `withdrawal_authority.py`, `withdrawal_adapter.py`, and `withdrawal_mc.py` byte-unchanged from efdca5b; coordinator diff is only the callback finally block above. Prior probes thus carry over for unchanged methods; the changed coordinator was independently exercised here. The historical missing-receipt block can remain indefinitely; schema-2 migration is not claimed or required and fails closed in prior tests.

## Commands and results

- `git archive 023ff7927d2f094e5b5a3c17fff5b37a07a3cfde services/inbox-watcher | tar -x -C .../holoc120-authority-review-023ff79/source` exit 0. Git diff quiet for the three unchanged modules exit 0; scoped `git diff --check efdca5b... 023ff79...` exit 0; pinned upstream `7cf22af68c9c570ab7ed4b73d12b23ed1a0eaeb1` ancestor check exit 0. No current remote fetch or post-candidate merge is covered.
- Archived SHA-256: authority `a90451a1f11f255662e60ef627f96e46b019e8e26f15a5fb4cf2f38c2da78b5a`; adapter `7557ce6c585ed1df410faea874588b27ad8e0edbd1c350cd3ea76be885926d74`; mc `a1ee08b21f8706efe8d328a7b8f9d94081ff51d2b49a592f7083861ea334e27d`; coordinator `3fbdb2ce71c8b5e2d114cbf5763b5a3e3bf15bef178dbe847d4a82eeb1188222`.
- Exact independent check, cwd main repo; read-only archive, only private scratch writable, private HOME/XDG/TMPDIR and OS user/network namespaces:

```
bwrap --unshare-user --unshare-net --die-with-parent --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /lib64 /lib64 --proc /proc --dev /dev --ro-bind /home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc120-authority-review-023ff79/source /source --bind /home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc120-authority-review-023ff79/private /private --chdir /source/services/inbox-watcher --clearenv --setenv HOME /private/home --setenv XDG_CONFIG_HOME /private/xdg --setenv XDG_STATE_HOME /private/xdg --setenv XDG_CACHE_HOME /private/xdg --setenv TMPDIR /private/tmp --setenv PATH /usr/bin:/bin --setenv PYTHONPATH /source/services/inbox-watcher /usr/bin/python3 -B /private/positive.py
```

Exit 0, 2 positive tests in 0.097s. Same sandbox with `/usr/bin/python3 -B -m unittest -v test_withdrawal_announcement.CallbackCleanup` instead of the probe: exit 0, 2 tests in 0.170s. Private probe file is `.../holoc120-authority-review-023ff79/private/positive.py`.

No full gate was run by this reviewer, per instruction. Worker handoff `runtime/holoc-120-quota-recovery-worker.md` reports its own clean 817-test private gate; that is not an independently rerun gate and parent is running a final one. No application edit, board write, credential read, live bucket/service, restart, physical removal, commit or push occurred. No actual client receipt or observed consumer quiescence is inferred from synthetic tests.
