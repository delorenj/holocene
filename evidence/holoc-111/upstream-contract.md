# HOLOC-111 upstream contract checkpoint

Status: blocked before implementation; not an enrollment candidate. The required
flow is for every already-authorized Android phone or tablet, without a second
registry or a producer-specific feed. No enrollment or other device operation was
performed.

## Source evidence

Holocene base `96b1c98da286299c8b7a81ed12428cc795e912f2`.
Hub release `v1.2.87` points to `2c54378b7d3355c95739694f789721e75bae2c83`;
current hub checkout inspected at `2481cdb255e03b168f167020f27d46bbd3a91de7`.
Bloodbank checkout `dc9a59fa7817cc857ce33a8102af7c6f86935e29`; the named
contract files had no local modifications.

1. **Pre-register verification is missing.** In hub `v1.2.87`,
   `docs/hub-api-contract.md` section Discovery describes a read of
   `host:devices-l`, with a serial read for `host:port`, not an independent
   serial+model getprop verification. Failed host gathers keep the last snapshot;
   the response has no verification attestation or snapshot timestamp. The
   Hub API route list in that document has no standalone verification route.
   `tools/device/enroll-consumer.mjs` builds `verify: true` only after receiving
   an enrollment command; `tools/device/enroll.mjs` lines 28–40 verifies and then
   writes under the same operation. Therefore a discovery result cannot honestly
   be labelled HUB-VERIFIED *before* the operator clicks Register.
2. **The requested device-type persistence seam is missing.** Bloodbank
   `schemas/bloodbank/project/device.enroll.json` `$defs.command_data` is closed:
   `platform`, `device_name`, `display_name`, `model`, `serial`, `udid`, `host`,
   `why`, and `requested_by` are the only fields. At hub release `v1.2.87`,
   `tools/device/enroll.mjs` `enrollmentBody` always sends `kind: 'phone'` and
   derives capabilities solely from identity; it accepts no phone/tablet choice.
   `display_name` is a human label, not a type field. Inferring type from a model
   or embedding it in a label would not preserve an explicit type selection.
3. **Replies are not in the existing shared collection.** Bloodbank
   `compose/nats/streams.json` places `bloodbank.rpy.>` in the workqueue stream
   `BLOODBANK_COMMANDS`, while Holocene `packages/bloodbank-client/src/index.ts`
   filters the shared collector to `bloodbank.evt.>` in `BLOODBANK_EVENTS`
   (`apps/api/src/event-collector.ts`). Thus reply states (including
   `already_enrolled`, failed, unavailable and pending) cannot currently be read
   from that collection. The existing event facts do not substitute for the
   specified reply states; an already-enrolled confirmation requires the reply.
   The existing collector does not project replies, but an external-owner blocker
   is **not proven**: non-destructive, narrowly scoped JetStream direct reads
   into the existing shared collection may work. Validate stream permissions,
   retention, gaps, correlation, deduplication and retries in isolation before
   choosing that design; do not treat workqueue retention as durable replay.
   A producer-private feed would violate the task.
4. The hub Discovery contract explicitly excludes live registered resources, so
   already-enrolled retest cannot rely only on rediscovery. Its route also omits
   private QA devices. These are important constraints for the dogfood proof.

The command consumer does correctly refuse iOS with `platform_unavailable` before
Android work, and the schema has deterministic reply ids based on command id and
state. Those facts do not supply the missing pre-verification or type seam.

## Required owner resolution before implementation

Have mobile-deploy-hub expose a read-only, independently verifiable serial/model
attestation with clear freshness and a canonical persisted phone/tablet seam in
the enrollment contract and Registry; coordinate Bloodbank's compatible schema.
Separately investigate the shared collector reply projection in isolated tests;
external owner work for that projection is not established. Confirm how an
already-enrolled identity is selected for a repeat request without exposing
protected QA identifiers. Do not add a field to the closed payload, publish an
operation as a verification probe, or mark a discovery snapshot as verified.
AC4 explicitly authorizes and requires amending `AGENTS.md` and `CLAUDE.md` for
the fourth command producer; this is not a permission blocker.

## Checks

- `node` assertions against the pinned hub release and Bloodbank HEAD verified
  the discovery read/cache caveat, fixed Registry kind, post-command verify,
  and closed command shape: PASS.
- `pnpm install --offline --frozen-lockfile --ignore-scripts`: PASS in isolated
  worktree. `pnpm --filter @holocene/bloodbank-client build` and
  `pnpm --filter @holocene/org-model build`: PASS.
- `pnpm --filter @holocene/api typecheck` and
  `pnpm --filter @holocene/web typecheck`: PASS after building the shared
  packages. Initial pre-install attempts failed because dependencies were absent;
  initial post-install attempts failed because the shared package outputs had not
  been built. These are baseline checks, not feature verification.
- Independent feasibility review of the documentation candidate found the two
  owner gaps above and corrected the reply-projection overclaim; its pinned hub
  release and HEAD hermetic tests passed (4/4 enrollment, 3/3 discovery/snapshot
  each). See `independent-feasibility.md` for methods, evidence and limitations.
- No API/UI feature tests, feature spec/quality acceptance, live enrollment or
  deploy were performed. The independent feasibility review is not approval of a
  feature, because no feature candidate exists.
