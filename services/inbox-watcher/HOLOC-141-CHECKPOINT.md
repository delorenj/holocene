# HOLOC-141 governed Wingman Summary: source candidate

This is a source-only candidate, **not runtime enablement**. The previous
`b255da6` document-only candidate was rejected; this checkpoint describes its
replacement implementation. HOLOC-139 remains preserved separately; HOLOC-142
owns native lifecycle and HOLOC-143 owns API/UI composition. No UI was changed.

## Contract and trust boundary

`wingman_summary.SummaryProducer` accepts a typed `SummaryCapture`: scope,
monotonic context revision, pane session/id, pid **and process-start identity**,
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

A **trusted context owner** must commit every relevant source/pane/process/session
invalidation via `Authority.summary_set_context` before a changed value can be
considered current. That transaction compares monotonic revision, rejects
same-revision equivocation, invalidates captures and cancels pending intents or
withdraws active exact generations. Admission, finalization, cancellation,
context replacement and announcement contend on SQLite transactions. This is a
contract for *participating writers*, not a claim that arbitrary transcript or
pane writers already share its lock. A delayed watcher or simple polling cannot
prove that obligation; while it cannot be met, production composition must not
invoke this adapter. Snapshot deadline retirement is transactional and produces a
revision bump and withdrawal record; no timer or physical deletion is implied.
Time is an injected clock in tests, system UTC epoch in ordinary instances;
deadline comes from trusted composition, never an invented constant.

Cancellation before transport aborts without possible bytes; after admission it
retains the existing ambiguous-upload fence. Cancellation after publication
withdraws. A stale/expired post-PUT failure remains unresolved rather than
claiming the bytes were never uploaded. Snapshot can fail closed while such an
intent remains unresolved. Deadline equality belongs to expiry: cancellation,
withdrawal, context replacement, recovery and same-key admission first retire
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

## Integration prerequisites — no fabricated currentness

- Pjangler/ASM: consume `pj crank panes --json`, the provisional owner. Its
  source `pjangler/src/crank/panes.ts` must be assessed for a trustworthy
  process-lifetime/session identity; `WingmanPane` currently carries pid but no
  process start. Do not derive a competing process primitive or treat pid alone
  as identity. Supply the owner-issued fact or refuse.
- Transcript/session owner and Holocene composition must supply a trustworthy
  source revision and *synchronous, fail-closed invalidation ordering* spanning
  source changes and authority snapshots. The transactional API proves only
  events entering that API, not changes made by uncontrolled external writers.
  Establish startup/recovery and unavailable-owner invalidation before enabling.
- HOLOC-143 must integrate the preserved HOLOC-139 text/synthesis path, call this
  producer through a single trusted composition, pass the exact untruncated
  synthesis text and bytes, and preserve text on audio failure. Current
  `apps/api/src/wingman.ts` remains transient and is not wired to this adapter.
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
prove native integration, owner-currentness participation, live synthesis or
speech restoration. Parent owns independent review and any later landing.
