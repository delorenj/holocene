# HOLOC-119 integrated source checkpoint — source scope complete; not removal authority

**Status.** Source implementation is complete for this ticket's exact source scope: every audio consumer
named below consumes the one generation-bound `earshot-withdrawal.v1` authority. Each output consumer (Reply Player,
Agent Pad web, native Auto) has its own exact-generation receipt path in source; the upload proxy gates admission only and
issues no receipt. Physical deletion remains **disabled**. Runtime enrollment,
provisioning, credentials, permissions, deployment, device driving and rollout to all real consumers are
**separately reserved** and none was done. Nothing here is removal authority. Independent reviews cover the
source slices; they are not runtime proof.
`belsky-doctrine`: one revisioned authority for every consumer, never a per-consumer protocol and never a
receipt fabricated on a consumer's behalf.

## Provenance

* Base `6e980b926e7cbb4c5bb9e836f9482529bd1c8ddf`; integration branch `holoc-119-consumer-integration-20261218`.
* Source candidates merged, with the prior commit each repaired:
  watcher/producer `5f98725` (prior `9777ec1`); Agent Pad web `77aa3db` (prior `75116d2`);
  native Auto `cd9749a` (prior `4d87692`); Reply Player `d40faee` (prior `a0d20c0`).
* Current integration source merge commit: `d832b88`.
* HOLOC-120 final producer source (`4915e6c`) is receipted in `services/inbox-watcher/HOLOC-120-DELIVERY.md`.
  It supersedes the old HOLOC-121 statement that HOLOC-120 is a rejected prototype. It is not installed or enrolled.

## Consumer coverage

Each consumer's receipt speaks only for that consumer's own output. No consumer vouches for another.

**Watcher producer and upload-proxy replay** (`services/inbox-watcher`, `services/upload-proxy`).
* Generation-bound authority journal (`withdrawal_authority.py`, schema 3, via `withdrawal_coordinator.py`,
  `withdrawal_adapter.py`, `withdrawal_http.py`). Publication, withdrawal and same-key reuse are serialized. Object
  PUT/LIST/GET, SQLite contention and event sends wait outside the watcher mutex.
* A late `replied` fact keeps its exact generation through a follow-up or delegation ownership advance
  (`start_followup` seals the closed round) and survives an injected `State.save` failure (`HOLOC-120-PRODUCER.md`,
  "Late `replied` facts").
* Upload-proxy replay: in `test_watcher_proxy_integration.py`, actual watcher outbox data goes through real `push_event`,
  `Handler._emit_event` and the proxy `Admission` reading the actual Authority snapshot (fresh, withdrawn and same-key
  cases). `test_authority_proxy_integration.py` covers the exact wire, proxy handoff, offline/reconnect, restart and
  same-key reuse with a hand-built synthetic event, not watcher outbox data. The proxy issues no receipt.
* Evidence: `docs/audio-withdrawal/run-private-integration.sh` (10 tests) and `test_holoc119_late_replied.py`
  (12 tests).
* Physical deletion is disabled. No remover or removal-success API exists.

**Reply Player** (`apps/reply-player`). Source only; the shipped Application supplies no authority provider and stays
fail-closed.
* List, download and play behind a fresh `earshot-withdrawal.v1` decision (LIST size and LastModified checked against
  the captured generation; digest-verified bytes), and exact quiescence receipts after confirmed stop/release.
* Durable ledger with exact output tokens; `ReplyCredentialGate` epoch fencing (the actual HTTP call is registered and
  cancelled on every credential transition, and a late response is rejected), with revoke-before-cancel ordering.
* Crash-residue recovery: a stale `withdrawal-ledger.new` beside a valid committed ledger is discarded, never adopted;
  every other residue state denies and is left untouched. First enrollment is an explicit `ReplyPlayerEnrollment.bootstrap`
  behind an external one-shot guard that no code installs.
* Independent producer fixture (`ProducerInteropTest`: real Coordinator, Authority and Adapter, typed `Principal`).
  78 offline JVM tests, 0 failures.

**Agent Pad web** (`apps/agent-pad`). Speaks only for this page's browser output, never for native Auto.
* Real entrypoints: `configureBrowserWithdrawal` (opt-in, called by no production code), `withdrawal.ts`,
  `withdrawal-receipts.ts`, `withdrawal-io.ts`, `withdrawal-browser.ts`, `withdrawal-credential.ts`.
* LIST, push `offered` event, queue and play, with playback behind an output token acquired before `src`/`play()`; exact
  receipt reservation and retry with strict echo comparison; the drain denies while any native bridge exists.
* Durable IndexedDB ledger; `CredentialEpoch` lease; cross-tab monotone ledger adoption; adopted retirements fence
  the generations they removed; a lost ledger denies instead of resetting.
* Browser proofs (`tests/withdrawal-web.browser.mjs`, 24 scenarios) run real Chromium `<audio>` and WAV bytes against the
  real HOLOC-120 producer. The same-origin server there is a fixture standing in for the upload proxy's claim and push
  stream, so the browser suite does not exercise the real upload proxy; the proxy's replay is covered by the composed check above.
* 206 unit tests, 0 failures; `tsc --noEmit` exit 0; reviewer probes.

**Android Auto** (`apps/auto`). Source only; no provider is installed, so every REPLY/PROGRESS clip is denied
(`withdrawal_authority_unavailable`) until separately provisioned.
* `AutoWithdrawalController` is wired into the real REPLY (whole and chunked) and PROGRESS paths through `NativeAudioPath`
  and `SpeechHost`; `AudioLease` tokens are reserved durably before queue, prepare or native handoff.
* Durable scope-bound journal (`AutoWithdrawalJournal`), release confirmation and write-ahead, a stuck-handle gate, and
  `SpeechHost`/`SpeechArbiter`/`ReplyPlayer`/`AgentPad` composition. Receipts follow only a confirmed release of
  an observed-active generation with no outstanding token. A web receipt or page snapshot is never trusted.
* 369 unit tests, 0 failures. `SpeechHost` and the `AgentPad` bridge are not executed by any test (they need Android
  `Handler`/`Looper`/`Context`); a mirroring harness and source reading cover them. No Honda/AAOS `PadMode.DRIVING` proof.

## Composed private check

`bash docs/audio-withdrawal/run-private-integration.sh` runs the actual Authority, Coordinator and typed-Principal
Adapter, proxy `Admission` and `Handler._emit_event`, and the Pad `WithdrawalAuthority` in a private network
namespace. It exercises publisher LIST size/timestamp, denial offline, reconnect, withdrawal, withheld-receipt blocking,
same-key newer generation, and rollback refusal. The receipt that permits replacement is **synthetic**, and its Pad
store is an injected in-memory fixture (durable IndexedDB storage is exercised by the web browser suite above).

## Actual Earshot EARS-115 compatibility, bounded

The base's producer files were exported, and two copied Earshot files were verified against Earshot
`e9a304e9e0db7a9931fd1a5c430116b2107e2fa7`: `WithdrawalProtocol.kt` SHA256
`d02556285d311cbc7cfb4b9508763454f2dd6896242cc258c729768295c323d9`, `WithdrawalFence.kt`
`0d7b1a6d6b37399d3e7797289511ff8b6461a18149b9ddb9278e1b44026a6985`. From private scratch, `heavy sh private/run.sh` exited 0.
The retained historical harness (`runtime/holoc-120-contract-interoperability-final.md`), updated to typed `Principal`,
took its wire snapshots through the actual Adapter GET and compiled the actual Earshot decoder, advance and Fence with
Android SDK JSON sources and a compile-time Downloader constant stub. It ran against the base producer files, not
the merged candidate. The report holds the pre-update scripts; the updated harness (`Principal(device,device)` plus a `snap`
helper calling Adapter GET) exists only in scratch that may be pruned, so save fresh artifacts before any rerun. It verified: unresolved LIST
size/digest/timestamp failures; unknown inventory and withheld receipt refusing replacement; the observation, withdrawal
and lease fence; wrong scope; malformed data; an exact synthetic Fence-derived receipt; same-key newer generation; and
rollback refusal. **Limits:** settlement and receipt construction were synthetic, and the receipt went through Authority,
not Adapter. No actual Earshot player, durable store, network transport or device was exercised. Earshot code was not
edited; Earshot-owned changes stay on its board. This is not proof that every Earshot flow is integrated.

## Independent adversarial reviews (source slices, not runtime proof)

Reports are in the main checkout's `runtime/holoc-119-*.md`.
* **Producer** (`5f98725`): PASS, no blocking finding, four Low. Earlier **High** findings fixed: a follow-up or
  delegation lost its late `replied` fact, and one transient save failure blocked the outbox.
* **Reply Player** (`d40faee`): PASS, no High or Medium. Low R-1: after a failed final directory fsync, an equal-bytes retry
  skips the fsync (a durability edge). Low R-2: the bootstrap residue precheck has no shipped test. Earlier **High**
  findings fixed: a bare credential callback accepted a late 200 after revocation, and no source path could bootstrap
  the journal. Earlier Medium findings fixed: crash residue wedged the journal, and the tests did not guard the gate fence.
* **Agent Pad web** (`77aa3db`): PASS for source acceptance, no blocking finding. **Medium F1 (liveness):** an output token
  orphaned by a closed or crashed tab blocks that generation's receipt until it is cleared by hand or recovered. This is
  safe fail-closed, and no clear procedure is documented. Low F2/F3 (test gaps), nits F4/F5.
* **Native Auto** (`cd9749a`): PASS for source acceptance, **NOT enable-ready**. **Medium F1 (enable blocker):** the journal
  history is unbounded, so it hits the 10000-entry decode limit or the 32 MiB encode refusal and then permanently denies
  all REPLY/PROGRESS audio. It fails closed, and needs bounded compaction or an owner-approved migration before
  provisioning. Low F2-F5.

## Checks on merged candidate `d832b88`

Run by the supervising parent on the exact integrated tree before this document commit:

* `bash docs/audio-withdrawal/run-private-integration.sh`: exit 0, 10 tests OK.
* Auto `./gradlew --offline --no-daemon :app:testDebugUnitTest`: BUILD SUCCESSFUL, 369 tests, 0 failures, 0 errors.
* Reply Player, same command: 78 tests, 0 failures, 0 errors.
* Agent Pad `node --test src/*.test.ts`: 206 pass, 0 fail. `tsc --noEmit -p tsconfig.json`: exit 0.
* Full private watcher gate (`TMPDIR=<private scratch> /usr/bin/python3 -B services/inbox-watcher/run-private-gate.py`): exit 0; combined 836 discovered and run, 0 failures, 0 errors; one existing skip `test_inbox_watcher.Pipeline.test_17_pad_tiles_are_all_routable` (no live agent registry on this machine).

## Cross-consumer wire revision

The producer caps the wire revision at `9007199254740991` (`_MAX_WIRE_REVISION`). Beyond the cap it refuses to serve
(`UnresolvedPublication`, HTTP 503, never an empty or rounded snapshot) while the withdrawal itself still commits
durably (`test_wire_revision_boundary_fails_closed_but_withdrawal_remains_durable`). Web, proxy and Reply Player reject
revisions above the cap, and web validates a safe integer. Auto decodes a `Long` and relies on the producer cap.

## Reserved runtime and prerequisites

* Physical deletion is disabled. Unknown, offline or legacy consumers never form an empty quorum. There is no TTL shortcut.
* No credential, enrollment, install, deployment, release, device run or live audio was done. No real inventory was
  attested, and nothing here is live routing proof.
* **Before any provisioning:** resolve or ticket Auto F1 (journal compaction or owner-approved migration) and web F1
  (orphan-token recovery, or a sanctioned operator clear). Auto F3, a token left by a dead process that also wedges that
  key at the producer, needs the owner-approved reconcile step before enablement. Reply Player's ledger rejects more than
  100000 entries on load (re-review L-8), the same class as Auto F1. Also decide whether to address the remaining Low
  findings and test gaps (producer Low-1 to Low-4, Reply Player R-1, R-2 and L-1, L-5 to L-7, web F2 to F5, Auto F2, F4, F5).
* Runtime enrollment, credential and permission changes, authority service install, app release, device driving
  acceptance and rollout to all real consumers remain separately authorized work.
* HOLOC-109 removal and retry wait until complete exact-generation quorums can be proven for the generations involved.
