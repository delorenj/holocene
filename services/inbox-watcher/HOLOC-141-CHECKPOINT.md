# HOLOC-141: governed Wingman Summary — blocked source checkpoint

**Disposition:** no producer implementation and no acceptance claim. Base is
`99c30e41592948ad0f20367ea51c516ff89217d0`; this document is a source-only
checkpoint for the parent and independent review, not an enablement contract.
Runtime remains unchanged. HOLOC-139's source checkpoint remains separate;
HOLOC-142 owns native lifecycle isolation and HOLOC-143 owns integration.

## Missing owner seams

1. `apps/api/src/wingman.ts` `summary` obtains a possibly cached pane and a
   transcript tail, generates text, then downloads transient audio. Its response
   contains neither a source revision nor an expiry, owner-issued generation,
   or verifiable binding among the full text, exact bytes, pane, process and
   agent session. `WingmanPane` exposes a pid, not process start identity. A
   session can be null and no authority-currentness subscription or shared
   synchronization exists for transcript or pane changes. `pj crank panes --json`
   is the current provisional topology/process/session owner; an integration
   must use the owner-provided facts and fail closed if any required fact is
   missing. Do not fill gaps with pid alone or a fabricated revision.
2. `withdrawal_coordinator.py` serializes a physical object key, reserves the
   byte digest and returns the authority-issued generation. Its `finalize`
   callback can refuse before `finish_publication`, but the authority's SQLite
   transaction has no pane/session/source-currentness predicate. A check just
   before finish can race a source change; an in-process lock cannot serialize
   independent pane/transcript writers. `withdrawal_authority.py` persists byte
   digest/size, channel/key and watcher-specific optional owner fields, but no
   Summary text/source binding, expiry or atomic source-current predicate.
   `cancel_owner` provides a durable cancellation fence if and only if a real,
   stable owner identity and memo key are established. It does not manufacture
   that identity or assert freshness.
3. `Authority.snapshot` returns active generations until explicit withdrawal;
   it has no expiry field or clock check. A separate, best-effort expiry task
   cannot ensure an expired object is absent from this existing governed
   interface after a crash, a race or a delayed run. An adapter which filters
   only its own read leaves the native authority snapshot admitting it. The
   existing Pad digest 2-hour rule is a different source/contract and must not
   be borrowed as a Wingman Summary policy.
4. Native `WithdrawalAdmission.permitsCurrent` accepts only `replies` and
   `progress`; `NativeAudioPath` has REPLY and PROGRESS entry points, no governed
   SUMMARY entry. Reclassifying a Summary as a reply would alter queue semantics
   and bypass the required ownership work. The native controller and real
   per-install credential source remain independently required, not supplied
   by the page or a test fixture.

## Owner handoff and executable continuation

- Holocene producer/authority owner: specify and implement a trusted captured
  pane/process/session and transcript source-revision binding, including full
  synthesis input, exact returned bytes, and the authority-issued generation.
  Establish a concurrency boundary that actually serializes source invalidation,
  cancellation and admission; specify ordering and durable recovery when a
  source changes or the process dies. Establish the actual Wingman freshness
  policy and expiry time provenance; do not guess a TTL. Extend the existing
  authority/snapshot admission and durable retirement so expired generations
  cannot remain current across restarts or delayed cleanup. Preserve existing
  cancellation, unresolved upload and withdrawal fences; do not delete objects.
- Pjangler/ASM and transcript/source owners: identify the actual owner-issued
  process start and transcript revision/currentness interfaces and their change
  ordering; if unavailable, obtain the missing owner interface rather than
  copying `/proc` or synthesizing revisions. Include the trusted source-change
  synchronization in the producer/authority contract.
- HOLOC-142 native owner: agree a governed `SUMMARY` path preserving priority,
  per-install enrollment and output leases with expiry/withdrawal semantics.
  HOLOC-143 then integrates the existing HOLOC-139 candidate with that contract;
  no cherry-pick or competing native edits here.
- Parent owns board/dependency decisions and independent review. Provisioning of
  credentials, permissions, enrollment, journals and transport remains separately
  reserved. No live deploy, audio playback, physical deletion or UI change occurred.

After the owners establish the missing contract, resume from the same isolated
worktree and use controlled clock, isolated transports and authority-ledger tests:

```sh
cd /home/delorenj/code/33GOD/holocene/.worktrees/holoc-141-governed-summary
# Inspect current state and parent decisions before implementing:
git status --short --branch
git log --oneline -3
# Use existing owner seams and private, network-isolated test fixtures.
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck
(cd apps/api && node --import tsx --test src/wingman.test.ts)
```

Required tests must exercise real coordinator/authority interfaces for publication,
full-text/byte and pane/process/session mismatches, source replacement during
admission, pending cancellation at each transport/finish boundary, expiry on
snapshot across restart, withdrawal, repeated and late operations, and native
consumer admission on the same wire snapshot. A passing synthetic byte upload
alone does not establish any Summary acceptance criterion.
