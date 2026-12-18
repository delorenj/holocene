# HOLOC-120 independent final watcher status review — 4915e6c

**Verdict: PASS — watcher source only, bounded to the requested final status seam and the prior reviewed watcher coverage.** Exact immutable candidate `4915e6cac8910c8568c65a9f570406373328f3ae`; previous review `023ff7927d2f094e5b5a3c17fff5b37a07a3cfde`. No actionable issue found in the changed status admission seam on the exercised schedules. This is not a PM merge approval, consumer integration, deployment, actual quiescence, or permission to delete; physical deletion stays disabled.

## Scope and unchanged evidence

`git diff --name-status 023ff79 4915e6c` reports exactly three changed files: `services/inbox-watcher/{HOLOC-120-PRODUCER.md,inbox_watcher.py,test_withdrawal_announcement.py}`. `git diff --exit-code 023ff79 4915e6c -- services/inbox-watcher/withdrawal_coordinator.py services/inbox-watcher/withdrawal_authority.py` returned 0, no diff. Exact candidate exported with `git archive` to independent private scratch; no moving worktree used. Authority source remains within the other reviewer's prior 023ff79 source PASS; this review does not replace that review.

Read the whole source delta. StatusWriter now carries exact owner/cursor predicates and whole-document command/cancellation admission, checks a taken document's version before and after field validation, and only then admits transport; narration retains its separately guarded frames. A follow-up after admission cannot revoke a write already in flight. Retry fields use the pending retry's own owner rather than blindly substituting the later memo round. Gate joins remain outside watcher mutex on cancellation. Producer documentation states these bounds.

Prior 023ff79 watcher report `runtime/holoc-120-watcher-accepted-review.md` recorded real-State crash/effect/narration probes, a nine-phase death matrix, and the 109-test focused suite; its only remaining P2 was the taken reply status race. Since watcher implementation bytes changed, its results are adopted as bounded historical evidence, not represented as rerun on this candidate; the touched status interaction was independently re-exercised here. Authority/coordinator byte identity was verified as above.

## Independent private positive and adversarial executions

`/usr/bin/python3 -B -m unittest -v probe.Independent.test_queued_reply_status_after_owner_change probe.Independent.test_same_owner_taken_reply_is_sent probe.Independent.test_real_phone_retry_after_followup prior.Review.test_status_retirement_waits_for_admitted_writer prior.Review.test_cancel_pre_admit prior.Review.test_cancel_after_put_is_still_unresolved`: **6 tests in 0.447s, OK, exit 0**. Uses real Watcher entrypoints, Coordinator/Authority, StatusWriter, private synthetic transport/status sink and private fixture State where indicated. Key actual results:

- Prior P2's actual `step_speak` -> taken writer blocked on generation gate -> actual `start_followup` -> release -> StatusWriter drain now prints `QUEUED_REPLY_OWNER_CHANGE ... [None, None]`; both sent docs have the new command, neither contains old reply key; old quick-answer authority row remains active. Before repair the same probe had `[old key, None, None]`.
- Same owner and actual taken writer positive control: `SAME_OWNER_TAKEN 2 replies/2026/11/22/010000Z-tile-a-test.ogg`; both documents retain the active key.
- Actual quick-answer `start_phone_retry` -> actual `start_followup` -> `phone_retry_step`: `PHONE_RETRY 2 done 2`; both phone audio/text generations active under original owner, two status documents do not mislabel follow-up with old phone or reply key. Calls and claim endpoint are synthetic and no actual phone consumed audio.
- Cancellation while a StatusWriter send is admitted: `ASYNC_RETIRE withdrawn 5 last keys [<old reply>, None, None, None, None]`; cancel waited for the blocked send, while a second thread acquired `Watcher.mu`, and exact retirement followed release.
- `PRE_ADMIT ['owner changed before publication'] ['active', 'aborted'] 1`; unrelated active snapshot survived a cancellation proven before PUT. `INFLIGHT_CANCEL cancelled True ['owner changed during publication']`; reopened snapshot retained `UnresolvedPublication` when PUT had started.

Candidate's five new actual source tests executed separately: `/usr/bin/python3 -B -m unittest -v test_withdrawal_announcement.ReplyStatusAdmission`: **5 tests in 0.411s, OK, exit 0**. They additionally cover same-command replacement-lock scrubbing nested reply fields, previously admitted send remaining valid after follow-up, actual retry and explicit retained-retry status owner matching. These are candidate-authored tests, distinct from independent probes above.

## AC1–6 bounded source disposition

1. **Producer contract:** documented generation identity, namespace, digest/LIST, snapshots and consumer boundary; changed status/version and independent retry policy now documented and exercised. Consumer integration/actual playback are outside this verdict.
2. **Durability/restart:** adopt prior 023ff79 real-process before/after mark, send and ack matrix; same event identity is at-least-once across crash, not exactly-once outside broker dedupe window. Changed status code was independently rechecked; prior crash matrix was not rerun here.
3. **Publication/withdrawal serialization:** exercised pre-admission versus in-flight cancellation and preservation of old active generation; exact-key authority behavior remains the separate reviewer's unchanged authority/coordinator source scope. No physical removal performed.
4. **Object I/O and outermost mutex:** blocked admitted status cancellation independently showed `Watcher.mu` obtainable while waiting. This is bounded evidence, not a mathematical proof of all interleavings; prior wider source checks remain historical.
5. **Automated tests:** 6 independent probes plus 5 candidate admission tests passed on 4915e6c. Prior full crash/frame/owner tests are explicitly historical 023ff79 evidence. Parent is running the full 822-test exact-candidate gate; I did not independently run or claim its result.
6. **Ownership coordination:** contract preserves 120 producer vs 121 web/Auto, 122 proxy/reply-player, 118 runner/tests, and 109/119 deletion boundary. This watcher-only PASS does not independently accept other owners' source or authorize rollout.

## Isolation and file changes

Tests ran in `bwrap --unshare-user --unshare-net --unshare-pid --die-with-parent`, with `/usr`, `/lib`, `/lib64` and frozen `/source` read-only, `/private` scratch writable, cleared environment and private HOME/XDG/TMPDIR; cwd `/source/services/inbox-watcher`. No real network, credentials, bus, object store, deletion, services, consumer edits, board operations, code edits or commits. Probe scripts retained under `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc120-watcher-491-review/private/`. This report is the only repository write.
