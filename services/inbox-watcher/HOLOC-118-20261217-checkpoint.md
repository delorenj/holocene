# HOLOC-118 checkpoint — review repairs incomplete; do not land

## Router phase measurement — no final gate

On `b5aa3c9`, compared the same private bwrap topology with ordinary execution and `heavy` in two short diagnostic runs. Scripts and exact receipts are in the assigned scratch directory: `holoc118-router-phase-probe.py`, `holoc118-router-phase-wrapper.py`, `holoc118-router-phase-ordinary.log`, `holoc118-router-phase-heavy.log`; an additional heavy run with finished-handler synchronization is `holoc118-router-phase-heavy-isolated.log`. All wrappers exit 0 because these are measurement programs, not test verdicts. They call the actual `device_registry.read_reference` and pinned real op-router with unchanged 1.35s timeout and synthetic private Bao with 1.05s delay, record child CPU and real Bao ingress/response timing, and expose no credentials.

Ordinary cgroup: four 1.05s calls succeeded in 1.145–1.179s; Bao ingress 0.086–0.115s; child CPU 0.085–0.110s. Heavy batch slice (CPUWeight=10, no CPU quota): four calls yielded two timeouts, with one timeout having reached Bao only at 0.716s, while child CPU was 0.073s; another reached Bao at 0.328s, with timeout before delivery. A handler from the former run overlapped its next timing record; do not use the latter's response event for its latency attribution. The separately synchronized heavy run had four successes (1.160–1.212s), confirming intermittency, not a fix. Host load around the comparison was ~99 on 32 available CPUs. This demonstrates excessive real wall time before the actual Bao request relative to child CPU under batch contention; it does not identify the exact scheduler/I/O stalls or prove production behavior. Router source declares stdlib-only Python, with no cryptography dependency; `load_op_cache` compiles its actual source if no marshal cache exists and later loads the cached code. Warming imports/cache cannot eliminate preemption of the subprocess or Bao handler.

The unchanged test requires each of three 1.05s Bao waits, three separately spawned real routers under 1.35s each, and the entire native HTTP request under 4.2s. The observed actual system violates that real-time requirement under this mandated batch load. Treating it as a deterministic fixture pass by replacing `subprocess.run` with an in-process warmed implementation or shortening the waits would change the exact process/deadline condition; no such substitution was made. A split aggregate-boundary test may be useful supplementary evidence but is not equivalent to this requirement without an explicit acceptance decision. No application edits or full gate were performed; parent can choose whether the per-hop deadline behavior under contention is an application defect to scope separately or explicitly authorize a revised test contract.

---

## Supervised recovery: real router timeout remains a blocker

Code `edc168f` (with prior fixture commit `904c12f`); this checkpoint/docs are subsequent. Main fetched unchanged at `59ddaa4f74e0101db31aa9010c193b0123817e65` (zero commits behind). Original HOLOC-109 worktree remains clean at `fd3f208ed7ee69fce9d07c3e4c5665a9507734cf`; no 109 application code imported, no deploy or service restart, no board changes.

The narrow private-namespace regression (`heavy /usr/bin/python3 -B /home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc118-recovery-targeted.py`, TMPDIR set to that scratch directory) ran on two committed candidates. `904c12f`: exit 1, 13 tests in 35.201s, 1 error, no skips; `edc168f`: exit 1, 14 tests in 35.729s, 1 error, no skips. Logs are `holoc118-recovery-targeted.log` and `holoc118-recovery-targeted-2.log` in scratch. All selected tests except real-router passed, including both new exact-schedule Probe P tests, cue tests, standalone subprocess socket guard, retry tests, and gateway timeout retry test on the second run. These are diagnostic samples, not complete gates. No additional full gate was run: requested focused regressions are red.

**Router root boundary:** sanitized timing instrumentation wraps the actual `subprocess.run` invocation for the pinned real op-router, not the reader outcome or credentials. In the first run two real router calls succeeded in 1.219/1.225s under their unchanged 1.35s per-read budget; the third timed out at 1.399s, producing 401. In the second the first succeeded in 1.336s and the second timed out at 1.375s, producing 503. Synthetic Bao observed only completed responses (1.050–1.053s); thus successful calls had roughly 0.17–0.29s overhead, leaving a narrow real scheduler/process-start margin. This positively establishes native per-reader deadline expiration at the real boundary in both observed failures; it does not establish which subphase caused the overrun or that production code is defective. Do not shorten the Bao delay, lengthen deadlines, fake the router, ignore failure, or silently fish full runs. Find an isolation/fixture scheduling solution that preserves real 1.05s Bao delays, 1.35s reader budget, 4.2s native total and auth checks, and demonstrate normal/failure controls before a full run.

**Additional discovered interference:** the previous controlled retry test actually overlapped a scheduler-owned retry: first targeted log records take rounds 1 and 2 before the first drop completes. `edc168f` suppresses only scheduler startup while preparing that specific controlled test, restores the original 0.6s budget, steps two real failed rounds without concurrent owners, and retains the separate real-time deadline test. The gateway timeout failure was a same-tick race: `process_control` schedules a new async dispatch before the assertion expects no command id. That test now checks the control transition before advancing and then drives and asserts a fresh distinct command. Both passed the second focused run; further review required.

**Coverage repaired but not independently reviewed:** Probe P now forces c01 reupload blocked while c03 is queued and unlanded, cancels at that real overlapping boundary, asserts exact announced/live versus pending withdrawal sets, no removals or advertised deletion, cleared cursor and drained owners; separate landed c03 case asserts exact full obligations and equality. Cue-positive tests hold the real desk result until published cues rather than racing answer/fallback, retaining latency and stale tests. `HOLOC_TEST_NO_NETWORK=1` standalone subprocess installs bind/listen/connect/connect_ex guards before module import and runs all eight crash tests; gate remains private-loopback enabled. `WATCHER-GATE.md` documents clean committed snapshots and standalone behavior. An exact-blob limited regex scan of all 12 pins found no private key markers, AWS/GitHub token shapes or long literal token/password/secret assignments (`holoc118-blob-audit.py` in scratch); this is **not** a complete non-secret audit. More manual review is required.

**Next:** resolve real-router timing without relaxing the contract, independently inspect source export pins and test fixtures (including timing helper and standalone shared import), run focused controls and only then one complete gate on final own committed SHA plus one on an isolated merge with preserved 109, capture exact results/skip, obtain independent re-review. Keep all work in owned branch; do not land or claim green.

---

# Final corrected-lock verification — independent review pending

Source `d57e9315d043f517bbe5441d986cb37a4ced00ee` and validation-only integration `53e9a28501849ca965cdb5359e8d11029f229abb` ran serially using the documented orchestrator. Private namespace probes passed. Own exit 0: 737/737 occurrences, no failures/errors, one pre-existing live-registry skip; heavy bulk 736 tests, 369.727s. Integrated exit 0: 741/741 occurrences, no failures/errors, the same skip; heavy bulk 740 tests, 353.725s. Logs are `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc118-final-lock-own.log` and `holoc118-final-lock-integrated.log`. Latency and bulk manifests matched, latency and bulk exited 0; no new skip. Manual exact-blob review and SHA-256 values are in `HOLOC-118-source-audit.md`. Cross-worktree/independent scratch lock refusal was checked by holding the common Git lock and invoking each real runner: each exited 1 with the lock refusal. Both API and web typechecks passed from the main checkout using installed dependencies; pnpm warned that NPM_TOKEN was unavailable but did not fail. Fetched origin/main remained `59ddaa4f74e0101db31aa9010c193b0123817e65`, already an ancestor. Original 109 worktree remained clean at `fd3f208ed7ee69fce9d07c3e4c5665a9507734cf`. Independent review is separately assigned, not yet complete; no landing, restart or board change.

---

# Partitioned-gate recovery — independent review required

The committed runner candidate is `c69a8bb21f5c69f4f80f8b804efa698e05fcca11`; the validation-only integrated merge is `ee20a92d9c98564e5eafb507bf084265123785f6`. They ran sequentially with the documented ordinary-scheduled orchestrator, which executes the fixed one-test latency phase in bwrap and the bulk phase through heavy+bwrap. The namespace probe passed in both. Own: exit 0, 737/737 discovered occurrences, no failures/errors, one existing live-registry skip; bulk 736 tests in 415.549s. Integrated: exit 0, 741/741 occurrences, no failures/errors, the same skip; bulk 740 tests in 333.976s. Logs: `holoc118-partition-own-full.log` and `holoc118-partition-integrated-full.log` under `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/`. Both report identical phase manifests, no unexpected skips, and latency/bulk exits zero. The isolated partition fixture tests ran in the bulk suites. Latency router boundaries were 1.143–1.172s with actual 1.05s Bao delay and 1.35s reader timeout; no application deadline/auth assertions changed.

**Not acceptance:** the lock is under caller-provided TMPDIR and therefore does not prevent two gates using different scratch roots from overlapping; it needs a shared lock and targeted verification, followed by re-running both full gates on that corrected committed candidate. The pinned blob scan is only pattern-based, not a complete manual nonsecret audit. Independent review of the partition, fixture changes and exact exports remains required. Source commits have not yet been independently reviewed or landed. Original HOLOC-109 worktree was clean at `fd3f208ed7ee69fce9d07c3e4c5665a9507734cf`; no restart or board change.

---



Fetched and merged origin/main `59ddaa4f74e0101db31aa9010c193b0123817e65` without rebase (merge `ed6fb5cc3b00a9d37f64d9594ed25abf576b0cf9`); inspected its three-file delta: two systemd drop-ins and one watcher systemd service, no Python code. Review repair checkpoint is `edf07eebc80a02669ec3fe3a3a7187caa540fbd3`; temporary integrated candidate `52f2e85c002a22146e2c90fe327cc805faf84b05` includes preserved HOLOC-109 `fd3f208` and main. Do not land either. Original HOLOC-109 worktree was not edited.

Changes: implemented a cue-publication event gate for two review-specified tests (real route decision remains in path), controllable retry clock preserving two failed rounds and release assertions, real-upload c03 landed event for Probe P without removing its equality assertion, bounded standalone crash socket guard (connect/connect_ex/bind/listen) and no-server shared import for `HOLOC_TEST_NO_NETWORK=1` unless private loopback is explicitly requested. Runner now rejects dirty tracked changes and prints HEAD and archive SHA-256. The router test prints synthetic Bao response timings. **These changes are partial, not accepted:** no exact queued-but-unlanded test was added; the Probe P original named c01-mid-upload cancellation scenario is no longer exercised by that test and must be restored as a separate exact-schedule regression; crash import isolation needs a subprocess regression proving bind/listen are prohibited from before import; no full pinned-blob non-secret audit was completed. `WATCHER-GATE.md` still needs updating for clean-tree and standalone behavior. Hold helper must be applied at the neighboring class of affected tests while retaining stale/latency checks; its added wall deadline also needs review.

Targeted command was `TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch heavy /usr/bin/python3 -B /home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc118-worker-targeted.py`: exit 0, 13 tests in 11.096s, no skips, on `edf07ee`. Router Bao synthetic waits were 1.0557s, 1.0504s and 1.0501s. This passing sample does not establish cause of intermittent router 401; reader-boundary timing/outcome instrumentation and root-cause fix remain required. No auth assertion/deadline changed.

One full gate per user instruction, serial, command `TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch heavy /usr/bin/python3 -B services/inbox-watcher/run-private-gate.py`:

* Own `edf07ee`: exit 1, 732 tests in 482.746s, 2 failures, 1 permitted existing live-registry skip. Failures were `DeskWait.test_the_cue_speaks_in_the_registered_profile_voice_over_a_tile_voice_and_falls_back_when_vox_lacks_it` and `DeskWait.test_the_phrasebank_serves_the_cue_from_disk_after_its_first_render`. Scratch log `holoc118-review-own-full.log`.
* Integrated `52f2e85`: exit 1, 736 tests in 1032.861s, 5 failures, 1 error, 1 permitted existing live-registry skip. Router returned 401; hold tests for non-banked voice, registered voice, phrasebank and on-call keepalive failed; `Pipeline.test_26_a_gateway_turn_timeout_is_its_own_final_outcome` failed. Scratch log `holoc118-review-integrated-full.log`. Host timing was visibly much slower; do not attribute failures conclusively to load or weaken assertions.

The clean-tree probe passed both. Full results are red; no extra full runs were attempted. Typechecks were not run; this is an unaccepted Python fixture/runner checkpoint. No actual-source secret audit, standalone pre-import socket probe, or corrected final integrated gate was completed. Parent must coordinate continued repair and independent re-review; no deployment, deletion authority, restart or board mutation occurred.

---

# Previous checkpoint — additional fixture fixes; gate still unreliable

## Latest continuation (do not land)

Code candidate `6cd81adcc454367191dd8512b4e4a876d3d63cc0`; validation-only integrated candidate `60ae657efe2ec6e68569c5b3c14ac307e200fcfb`, joining that code with preserved HOLOC-109 `fd3f208ed7ee69fce9d07c3e4c5665a9507734cf`. This report is a subsequent documentation-only commit; resolve branch tip with `git rev-parse HEAD`. Independent review remains outstanding. No claim that HOLOC-109 is safe or authorized to restart; original worktree untouched.

**Trace:** `AnswerThenBackground.test_only_a_background_line_gets_a_spoken_acknowledgement` stops driving once the second command is present; `_mark_dispatched` and its fact may still be executing in the watcher's dispatch pool. `MemoHarness.tearDown` formerly restored `EMITS` before calling `shutdown(wait=False)`. Both shared `MemoHarness` and `PromptIntegrity` now join their pools and drain the asynchronous fact queue before restoring shared data; subclass mocks are stopped after parent teardown. Prefetch completions are also waited for. A new event-driven regression blocks that specific follow-up after command publication, releases it during shutdown, and asserts both dispatch facts. There is no new skip or weakened pre-existing assertion. These changes improve isolation but do not establish the entire suite is reliable.

The runner now executes `private-gate-probe.py` in the same bwrap topology before discovery, failing on unexpected environment, non-loopback interfaces, host credential/state paths, writable source mounts or missing private loopback; it records SHA-256 for each pinned Git source export. Fixed `/home/delorenj/.hermes` inside the namespace is required by existing `test_voice_adapter_entrypoints.py` constants; only exported sources are mounted there, not the host HOME. Probe is a bounded check, not proof against all possible host information channels. System `/usr` is host-provided. No secret values were intentionally exported: allowlist names only committed router/cache, Jev, car skill, Hermes and Vox source files; review their exact pinned blobs independently.

All runs used `TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch heavy /usr/bin/python3 -B services/inbox-watcher/run-private-gate.py`. Logs in that scratch directory, not committed:

| Run | Candidate | Result |
|---|---|---|
| `holoc118-r3.log`, `holoc118-integrated-r3.log` | `b5e3643`, `0c01488` | probe exit 1: bwrap adds `PWD`; suite did not run |
| `holoc118-r4.log`, `holoc118-integrated-r4.log` | `91012c8`, `874029f` | probe exit 1: Python adds `LC_CTYPE`; suite did not run |
| `holoc118-r5.log` | `2773210` | exit 0, 732 tests, 382.970s, 1 skip |
| `holoc118-integrated-r5.log` | `ff4571f` | exit 1, 736 tests, 393.392s, 1 failure, 1 skip: new regression blocked holding watcher mutex until its timeout; corrected in `6cd81ad` |
| `holoc118-r6.log` | `6cd81ad` | exit 1, 732 tests, 506.814s, 2 failures, 1 error, 1 skip: real router digest HTTP 401; phone retry round count; voice-publication Probe P withdrawn/live-set mismatch |
| `holoc118-integrated-r6.log` | `60ae657` | exit 1, 736 tests, 518.707s, 1 error, 1 skip: real router digest HTTP 401 |
| `holoc118-integrated-serial.log` | `60ae657` | exit 0, 736 tests, 416.037s, 1 skip |
| `holoc118-serial.log` | `6cd81ad` | exit 1, 732 tests, 495.640s, 3 failures, 1 skip: `DeskWait.test_a_desk_that_answers_before_the_third_mark_never_says_the_third_cue`, `FallThrough.test_the_gap_between_the_last_spoken_thing_and_the_next_never_passes_the_bound` (both cue-wait deadlines), `PublicationRaces.test_probe_p_cancel_during_reupload_of_an_announced_chunk_removes_each_object_once_never_advertised` (withdrawn set contains c03 but fake store lacks it) |

The two r6 suites ran concurrently; serial runs were subsequently attempted to investigate resource contention. A passing serial integrated run does not explain or waive the other failures. The latest serial own suite remains red: investigate scheduling/clock determinism and the Probe P assertion against unchanged base in the identical sandbox if application-vs-test attribution is disputed. Do not weaken deadlines or assertions or silently rerun until green. Both corrected-candidate runs reached the new ATB regression and it passed. The only skip in all completed runs is the existing live registry test described below. No full green run on final own code was obtained.

---

# Earlier checkpoint — private watcher gate unreliable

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
