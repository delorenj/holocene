# HOLOC-118 checkpoint — private watcher gate remains unreliable

## Decision

**Do not land or resume HOLOC-109 on this evidence.** The latest complete HOLOC-118 run is red from cross-test asynchronous fixture contamination. The integrated HOLOC-109 run exited zero but has one existing live-registry skip. Independent review is still required. This is a reviewable checkpoint, not AC completion. Nothing authorizes audio deletion or restart.

## Source and scope

* Origin/main fetched `b6dc224c166b9212da9199f6fd444a4d7ca3015f`.
* Owned branch `holoc-118-private-watcher-gate-20261217`, worktree `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-118-private-watcher-gate-20261217`, gate code candidate `2d39ecde045a1dc8b529a2d507d768db63e304cd`, pushed to origin. This report is a subsequent documentation-only commit; resolve its SHA with `git rev-parse HEAD`.
* Temporary integration worktree `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-118-integration-109-20261217`, branch `holoc-118-integration-109-20261217`, merge `e12e45d070f88ab51b7433606efcb9104fb7b5e8` joins the above candidate with preserved `fd3f208ed7ee69fce9d07c3e4c5665a9507734cf`. This is validation-only, not the HOLOC-118 landing branch. Original HOLOC-109 worktree remains clean at `fd3f208`.
* Owned code: `run-private-gate.py`, `test_audio_upload_crash.py`, `test_inbox_watcher.py`, `WATCHER-GATE.md`, this checkpoint. No application source changes. Do not copy the HOLOC-109 merge into HOLOC-118 landing.

## Runner and dependency boundary

From either owned worktree, command used:

```sh
/usr/bin/env TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch \
  heavy /usr/bin/python3 -B services/inbox-watcher/run-private-gate.py
```

It exports only named real Git blobs at immutable revisions in `BLOBS` (op-router and op-cache; Jev; car skills; Hermes and Vox source) and uses a tracked source snapshot, private HOME/XDG/TMPDIR, user/network/PID namespaces, empty environment, private loopback and no host socket mount. The initial implementation accidentally mounted its snapshot twice, including a writable alias. A separate namespace probe exposed this; `2d39ecd` removes the writable alias, mounting only individual mutable state directories. Network namespace probe showed host net inode 4026531833 versus sandbox 4026534363, only interface `lo`, host `.config`, `/run`, and `/repo/.git` absent. The snapshot-alias probe was on the earlier candidate; the fixed mount topology has not yet been independently reviewed. Source snapshot overlays tracked worktree changes; run from a clean committed tree for exact candidate identity. System `/usr` and Python/PyYAML are host prerequisites, so the runner is not hermetic across operating system versions.

The fixture now chooses `rick` explicitly. Discovery previously loaded a dummy Vox HTTPServer globally through `test_audio_upload_crash`, poisoning later tests; the dummy replacement was removed, retaining crash tests' socket-connect guard. Real source integrations remain real; fixture Bao/Vox HTTP backends are synthetic and private.

## Actual full runs

All full runs used `heavy`, `/usr/bin/python3` (3.14.4), `-B`, and `unittest discover -v -s services/inbox-watcher -p 'test_*.py'` inside bubblewrap. No added skips or weakened assertions.

| Candidate | Result | Source log (scratch, not committed) |
|---|---|---|
| Initial uncommitted runner, incomplete export, before final voice edit | exit 1, 731 tests in 292.815s, 2 failures, 2 errors, 1 skip | `/home/delorenj/.claude/tmp/holoc118-gate-candidate.log` |
| `6d232ccb4e604f731dfd97439c683d00494b1a37` | exit 0, 731 in 289.303s, 1 skip; snapshot had writable alias | `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc118-final.log` |
| integrated `5f1f4505a9417e08ada58467b22b289f17f5f671` | exit 0, 735 in 291.791s, 1 skip; snapshot had writable alias | `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc118-integrated.log` |
| **final code `2d39ecde045a1dc8b529a2d507d768db63e304cd`** | **exit 1, 731 in 313.870s, 2 failures, 1 skip** | `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc118-r2.log` |
| integrated `e12e45d070f88ab51b7433606efcb9104fb7b5e8` | exit 0, 735 in 313.062s, 1 skip | `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc118-integrated-r2.log` |

The first run's failures were incomplete actual-source exports: car `SKILL.md`, and op-router's real `op-cache`. An isolated namespace traceback identified the missing op-cache. Adding the actual pinned blobs made the relevant tests pass; no source was faked. Initial log was written under `.claude/tmp` because the background login shell rewrote TMPDIR; subsequent runs explicitly reset it under the assigned Hermes scratch.

The latest failures are `Pipeline.test_01_baseline_never_replays_old_memos` and `Pipeline.test_02_full_journey_one_id`. Their shared emissions file contained a late `audio.memo.dispatched` from `inbox/holocene-pm/2026/10/19/atb-only-line.ogg`, from an earlier followup test; the second assertion also saw the extra event. The earlier full run passed these same assertions; this is consistent with an unjoined asynchronous task, but ownership and exact lifecycle are not yet proved. Do not attribute the red to unrelated application behavior or waive it. Trace the emitting producer, make fixture teardown wait for all relevant workers before restoring shared mocks/state, then rerun both final candidate and integrated gate. If the failure is disputed, compare unchanged origin/main in the same fixed namespace; no such base comparison was run here.

The one skip on both final runs is existing `test_inbox_watcher.Pipeline.test_17_pad_tiles_are_all_routable`: it requires the live agent registry, deliberately absent from the private HOME. A synthetic replacement cannot establish live routability. Earlier four skips were this plus `RealSkills.test_the_real_scripts_write_through_the_verb` and the two `test_voice_adapter_entrypoints.Entrypoints.test_actual_hermes_*` tests; the latter three ran with actual pinned source in these runs. Exit zero with the live skip is not a no-skips/full-live acceptance.

## Recovery

Fix and exercise asynchronous fixture lifetime without weakening assertions or introducing skips. Verify namespace mount access and no host state for the exact final runner; rerun full gate on exact final SHA and on a new temporary integration with preserved `fd3f208`. Capture all failures/skips honestly, and compare unchanged base in the identical sandbox when attribution is disputed. Independent review precedes any landing. Parent coordinates HOLOC-109 separately, still blocked by HOLOC-119; leave deletion disabled and do not restart services.
