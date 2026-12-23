# HOLOC-141: governed Wingman Summary source evidence

## Reviewed source and verdict

- Base: `99c30e41592948ad0f20367ea51c516ff89217d0`; initial
  checkpoint: `b255da6c6224395dba21d37118b959cc3c7c3807`.
- Producer implementation: `63fe99b767104639f550f07a90ecbab970875779`;
  repair: `764b604bfbeaea0b50e92d8452ca3604926ba4b5`.
- Independent repair review **ACCEPTED the source slice**, conditional on the
  trusted participating context/deadline and transport contract. Review covered
  the three previously rejected boundaries, not a whole-system or deployment
  review. It independently ran the 81-test command below (exit 0), and a
  disposable-ledger adversarial probe (exit 0). Existing Python 3.14 fixture
  SQLite ResourceWarnings were emitted. The worker also ran the 81 tests (exit
  0) and API and web typechecks (each exit 0, npm environment warning).

The source contract and integration handoff are in
[HOLOC-141-CHECKPOINT.md](HOLOC-141-CHECKPOINT.md). The authority's private
finalization and the coordinator-supplied sole-writer transport are trusted
in-process components, not a sandbox against malicious same-process code.

## Acceptance mapping — source only

1. The producer captures the intended pane/process/session and source context,
   exact narration, audio digest/size and trusted deadline; authority issues the
   generation through the existing coordinator/authority path.
2. Admission and finalization check current binding, deadline and exact bytes;
   a direct public authority finish cannot advertise Summary without the
   trusted coordinator verification path.
3. Cancellation and admission serialize; cancellation before transport is a
   safe abort, while possible upload remains conservatively fenced.
4. Expiry and withdrawal retire the exact generation in governed snapshots;
   expiry at deadline equality also precedes same-key reuse checks.
5. Repeated and late operations preserve terminal outcomes, recovery syncs
   intent and attempt, and same-key reuse still requires withdrawal quorum.
6. Controlled-time disposable tests exercise success, stale/mismatched input,
   cancellation races, restart, expiry, withdrawal and the review repairs.

## Reproduce from repository root

This source suite uses private tmpfs journals, synthetic transport and an
isolated network namespace, not live Redis, real speech or host audio. It runs
from any checkout of the accepted source:

```sh
bwrap --unshare-user --unshare-net --die-with-parent \
  --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /lib64 /lib64 \
  --ro-bind /bin /bin --ro-bind "$PWD/services/inbox-watcher" /src \
  --tmpfs /scratch --proc /proc --dev /dev --chdir /src \
  --setenv HOME /scratch --setenv XDG_CONFIG_HOME /scratch --setenv TMPDIR /scratch \
  /usr/bin/python3 -B -m unittest test_wingman_summary test_withdrawal_authority \
  test_withdrawal_transport test_withdrawal_review_repairs test_withdrawal_announcement \
  test_withdrawal_mc test_withdrawal_composition \
  test_holoc120_watcher.ChunkIntegration.test_full_reply_public_speak_uses_authority \
  test_holoc120_watcher.ChunkIntegration.test_public_cancel_during_blocked_full_reply \
  test_holoc120_watcher.ChunkIntegration.test_actual_chunk_records_raw_and_list
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck
```

The three watcher cases are bounded coverage, not a complete watcher suite;
fixture receipts do not prove real consumer compliance. The independent probe
also checked direct refusal, coordinator success, ambiguous cancellation,
same-key receipt/retry, late operations and a context-change-before-finish race.
No full process-kill, power-loss, genuine legacy-ledger migration or native
consumer proof is claimed.

## Owners and release boundaries

- Pjangler/pane and transcript/session owners must supply truthful process-start,
  session and source-revision facts and synchronous ordered invalidation. PID
  alone, polling, or an uncoordinated reread does not establish currentness.
  A trusted owner must supply a real deadline; none is invented here.
- HOLOC-143 owns composition with the preserved HOLOC-139 API/UI candidate and
  must fail closed until those owner contracts and trusted transport are real.
  HOLOC-142 owns native SUMMARY admission and lifecycle; SUMMARY is not REPLY.
- HOLOC-139 owns actual deployment/speech-restoration acceptance. This is not
  live publication, native playback, authenticated composition or speech proof.
  Schema-v4 migration, credential/enrollment provisioning, privacy/retention,
  physical removal and rollout require their separate gates; none is authorized
  or performed by this source delivery. No UI or native code changed.
