# HOLOC-141 governed Wingman Summary: source candidate

This is a source-only candidate, **not runtime enablement**. The previous
`b255da6` document-only candidate was rejected; this checkpoint describes its
replacement implementation. HOLOC-139 remains preserved separately; HOLOC-142
owns native lifecycle and HOLOC-143 owns API/UI composition. No UI was changed.

## Contract and trust boundary

`wingman_summary.SummaryProducer` accepts a typed `SummaryCapture`: scope,
snapshot revision, pane session/id, pid **and process-start identity**,
agent session, source revision, and an explicit absolute Unix-second deadline.
The trusted caller supplies the complete narrated and actual synthesis text;
`prepare` rejects unequal strings and stores exact text plus SHA-256/size of
exact returned bytes. `publish` checks that capture, then traverses the existing
`Coordinator.publish` and `Authority.begin_publication`; only the authority
issues the generation. The dedicated `summary` channel refuses ordinary
publication, and Summary attempts cannot enter `replies` or `progress`. The
reserved digest and length are compared again inside
the same SQLite transaction as generation reservation. Bytes are verified under the coordinator's key lock by the authority's private
Summary finalization path, which itself performs LIST and GET and compares the
observed bytes to the reserved digest before committing. Public
`finish_publication` refuses Summary. This is an in-process trusted-code boundary:
the coordinator, its sole-writer transport and Python private methods are not a
sandbox against malicious same-process code; callers cannot substitute metadata
or an approval flag through the public authority API. No real synthesis or
audio semantic parity is inferred from the caller attestation.

### A Summary is a snapshot (HOLOC-149)

The operator decided on 2026-12-30 to treat Summary as a snapshot. It counts from the
button press, and it stays playable if the agent writes more afterwards. This replaces
the first version of this contract, which required every transcript, session, process and
pane writer to invalidate the Summary before its change became current. Claude and Codex
offer no such barrier, and a busy agent would have cancelled every clip.

`Authority.summary_snapshot(route, scope, binding)` records one press. The binding says
which agent it was (`pane_session`, `pane_id`, `pid`, `process_start`, `agent_session`)
and exactly what was read (`source_revision`). It is a statement about the press, so
nothing watches those values later and no later change can make it false. In practice
"the press" is the moment the server reads the transcript, a few seconds after the button.

- **One current Summary per pane.** The authority allocates the next revision, records
  the press and stops the pane's earlier attempts in one transaction: a prepared one is
  refused, an active one is withdrawn. Two presses cannot share a revision, and a caller
  cannot supply one.
- **Bound to its agent.** Every later step needs the exact revision and binding of the
  current press. The caller must also confirm that the pane still holds the same process
  and session just before it uploads, and refuse if it does not or if nobody can say.
- **In button order.** The authority numbers presses in the order they are recorded, so
  the caller must record them in the order they were made and drop one that a newer press
  has replaced. `apps/api/src/wingman.ts` does this per pane.
- **After publication** a clip ends at its deadline, by cancellation, by explicit
  withdrawal, or at the next press on that pane. The agent exiting does not withdraw it:
  it still says what was true at the press. Device revocation still denies playback.
- **Nothing may interrupt an upload.** Stopping an attempt whose upload has begun leaves
  bytes nobody can account for, which fences the route. Callers serialize presses, cancels
  and publications per pane, and choose a deadline no upload can outlast.
  `summary_bridge.py` does it with a lock and a minimum lifetime.

Admission, finalization, cancellation, the next press and announcement contend on SQLite
transactions. Snapshot deadline retirement is transactional and produces a
revision bump and withdrawal record; no timer or physical deletion is implied.
Time is an injected clock in tests, system UTC epoch in ordinary instances;
deadline comes from trusted composition, never an invented constant.

Cancellation before transport aborts without possible bytes; after admission it
retains the existing ambiguous-upload fence. Cancellation after publication
withdraws. A stale/expired post-PUT failure remains unresolved rather than
claiming the bytes were never uploaded. Snapshot can fail closed while such an
intent remains unresolved. Deadline equality belongs to expiry: cancellation,
withdrawal, a new press, recovery and same-key admission first retire
due attempts in their transaction. A pre-deadline terminal result is never
relabeled. Generic cancellation and recovery atomically mark never-admitted
Summary attempts aborted; admitted cancellation remains ambiguous and fenced.
Same-key admission commits expiry even when refusing for withdrawal quorum, and
never bypasses that quorum. Repeated terminal cancellation preserves the original
terminal state; repeat withdrawal returns the same request. This source slice
makes no assertion that clients already process Summary channel snapshots.

The schema-4 extension lives in the existing authority. New disposable journals
are initialized as version 4; version 3 remains readable for existing watcher
operations and refuses Summary. `Authority.migrate_v3_to_v4(path)` is an
explicit transactional source operation, never automatic. **Do not run it on a
live journal without separate authorization and an operational migration plan.**
No live journal was touched. Full text and source identifiers are persisted in
the authority database; privacy, retention, access, and disk-growth review are
pre-provisioning gates.

## Integration prerequisites

- Process and session facts come from `pj crank panes --json`, the provisional provider
  for the ASM-owned atoms. It reports `processStart` since pjangler 1.5.113. Do not
  derive a competing process primitive or treat pid alone as identity. If a fact is
  missing, refuse.
- The source revision names the bytes the Summary was written from. The reader of those
  bytes supplies it; it is not a claim about the transcript's present state.
- HOLOC-143 must integrate the preserved HOLOC-139 text/synthesis path, call this
  producer through a single trusted composition, pass the exact untruncated
  synthesis text and bytes, and preserve text on audio failure. This landed; see
  `HOLOC-143-API-PRODUCER.md`.
- HOLOC-142 must establish native Summary admission, generation-bound output
  leases and proper SUMMARY queue semantics. Existing native code accepts
  replies/progress only. Do not reclassify Summary as REPLY.
- Per-install credentials, enrollment, authoritative journal/transport,
  deadline policy, privacy and native source integration all require their own
  applicable approval and review. None was provisioned or deployed here.

## Source checks

In a private network namespace, run the actual producer and authority suites:

```sh
cd /home/delorenj/code/33GOD/holocene/.worktrees/holoc-141-governed-summary
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck
(cd apps/api && node --import tsx --test src/wingman.test.ts)
(cd services/inbox-watcher && python3 -B -m unittest test_wingman_summary \
 test_withdrawal_authority test_withdrawal_transport test_withdrawal_review_repairs \
 test_withdrawal_announcement test_withdrawal_mc test_withdrawal_composition)
```

These tests use disposable journals and private synthetic transport; they do not
prove native integration, live synthesis or speech restoration. Parent owns independent review and any later landing.
