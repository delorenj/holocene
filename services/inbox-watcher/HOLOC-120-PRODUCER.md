# HOLOC-120 producer contract (source-only, opt-in)

Nothing in this change installs an authority, enrolls a consumer, attests a real
inventory, or enables physical removal (HOLOC-109's quorum-gated remover runs
only when an authority is injected). `Watcher(state)` retains the default
legacy path. Inject `withdrawal_coordinator`, `withdrawal_route` (the car route),
and `withdrawal_routes={physical_bucket: enrolled_route}` only in a private
source integration. Earshot requires its own explicit bucket/route mapping;
car `replies/` must never be represented as an Earshot channel. There is no
fallback to an unjournaled upload when injection is present.

## Public producer seam

- Explicitly initialize `Authority.initialize(path)` once, then `add_route`
  (`kind='car'` or default `earshot`) and synthetic `add_enrollment` for tests.
  Schema **3** is required. Opening a missing or old-schema ledger fails closed.
  Version 2 is not silently migrated or discarded.
- `Coordinator(authority, existing_lock_directory, transport).publish(route,
  channel, full_key, raw_bytes, memo_key=..., owner=..., reserved=...,
  finalize=..., announcing=..., published=..., retiring=...)` reserves a unique immutable nonce **before**
  calling `put`. The complete owner binds `identity=[command_id,responder]`,
  `stamp`, `tile_agent`, and `lock_id`. A pre-dispatch cue has a memo-specific
  pre-dispatch identity, cue lock and cue stamp, never an incomplete null owner.
- Transport implements `canonical_namespace(route)`, `put(route,key,bytes)`,
  `list(route,key)` returning exact `{key,size,last_modified}` entries, and
  `get(route,key)` returning raw bytes. Namespace binds endpoint and physical
  bucket, not an mc alias. One ledger rejects route aliases to the same namespace.
  All writers must share the ledger, namespace identity and key-lock directory.
  Distinct ledgers or dishonest canonical mappings are not supported isolation.
- `McTransport(routes, mc, alias, scratch_dir, canonical_endpoint=...)` provides
  that seam with explicit route-to-bucket mapping. LIST is not `stat`; ambiguous
  bucket-relative versus prefix-relative output is rejected, not guessed.
  This source suite does not validate a live mc endpoint or LIST format.
- Coordinator holds the canonical namespace/full-key file lock across reserve,
  PUT, LIST, raw download verification, finish and announcement. It checks exact
  LIST size and normalizes the actual LIST LastModified instant to UTC epoch
  milliseconds. Independent downloaded raw size/SHA-256 must match the upload.
  Text is UTF-8 raw bytes under the same protocol, not an audio-only exception.

## Recoverable watcher announcement

Every real publisher uses `_coordinated_reply_upload`: car chunks/full replies,
Earshot text/audio (initial mirror and phone retry), narration, and hold cues.
The legacy conservative upload inventory is still saved; the SQLite intent is
the generation-bound write-ahead authority. Retry never adopts `earshot_exists`
by key in authority mode. The mirror captures its rendered owner before the
speaker-decision wait, never relabels old audio after that wait, and cannot
overwrite a newer cursor in the post-coordinator return gap. A successful already-announced exact owner/key/hash
with its exact saved cursor can resume without overwriting bytes. An ambiguous
PUT cannot be converted to success by finding the key later.

Ordering is:

1. Reserve pending nonce and save watcher owner/nonce inventory.
2. Atomically `admit_transport(nonce)` before entering PUT. PUT/LIST/download
   occur with no watcher mutex held. This bit means bytes **may** have landed,
   not that the upload succeeded.
3. `finish_publication` commits **unannounced** active generation, outside mu.
4. Recheck local captured owner/fence under mu, stage only the actual cursor,
   persist cursor and `authority_cursors[route,key]=nonce` with the exact owner.
   Facts, push hints, StatusWriter queue puts and stage-transition status are
   deferred effects, NOT executed by this staging callback; durable fact
   obligations are saved in the outbox as part of staging.
5. Recheck admission, then `mark_announced` outside mu. Only now may the
   authority serve a successful snapshot containing the generation.
6. Before mark, persist each managed voiced/narrated fact in the real outbox,
   bound to the generation, owner and stable UUID. After mark succeeds, refresh
   call policy unlocked where applicable, recheck the owner, save and admit its
   gate. The unlocked outbox checks the active announced exact generation,
   current owner and cursor under the gate before sending with `bb-emit --id`
   and `--ack`. Only a matching stream PubAck permits a durable outbox removal.
   Recovery retries the identical event ID and payload; broker deduplication is
   bounded by its configured window, so this is at-least-once, not an
   exactly-once promise. No managed fact is sent for unannounced or retired
   generations. Already-admitted sends are joined before durable retirement.

### Late `replied` facts: captured round, durable release (HOLOC-119 review repair)

`step_mirror` stages the exact-generation `replied` under mu, then (after the staging section, outside mu) saves
and drains. Two rules keep that obligation intact:

* **A follow-up closes the round, it does not stale it.** Quick-answer and delegation follow-ups change the memo's
  command/voice identity and clear the reply round before the staged facts drain. `start_followup` first seals
  each *active* `chunk`/`reply` publication whose owner is the captured closing owner with
  `round_closed={n, command_id, owner}`, under mu, before the round fields are cleared. The outbox drain and
  restart recovery accept a sealed record in place of the mutable round fields (`_round_closed`,
  `_authority_cursor_matches(closed_round=True)`), but still require the active authority row, the active record,
  the exact owner binding, the authority cursor, the staged effect ID, an open gate and an unfenced, uncancelled
  memo. A stale owner (no seal), a record sealed for another owner, a cancelled memo, or a withdrawn generation is
  still dropped. No schema, event type or stale-generation rule changed.
* **Release is tied to a verified durable snapshot, not to one caller's save.** `_late_facts_pending` maps a
  staged event ID to a token taken after its staging section ended (`step_mirror` checkpoints in a `finally`, so an
  exception cannot leave it open). The drain releases the head record only after `_persist()` (a counted
  `State.save`) that *began* after that token has returned. When a save failed and nobody has saved since, the drain
  retries the save itself (outside mu) and blocks, retrying later, if that also fails. An unpersisted fact never
  leaves; a record that is durable is never discarded; after a restart only what reached disk exists and the
  memo's stage re-stages the same deterministic event ID.

Concurrent tick/status requests scrub staged keys before queueing. Each actual
StatusWriter send also checks its immutable nonce-bound gates; a pending stale
document cannot resurrect a retired nonce, and a new nonce at the same bare key
has its own independent gate. Retirement closes admission nonblockingly and
joins already-admitted status object I/O **outside mu, before** durable
retirement. It cannot unsend a previously valid advertisement; consumers still
must fence withdrawals. These process-local gates are not receipts. Narration
is a whole generation-bound frame (`spoken_seq`, `spoken_key`, and `narration`),
not a key-only scrub: the last valid prior frame remains available while a newer
one is staged or retired. Queued frames recheck current ownership at send.
Reply, nested reply and phone status fields likewise revalidate the generation's
exact current cursor and captured owner at send; an independent pending phone
retry is checked against its own saved owner, not the newer follow-up owner.
A whole taken document with a superseded status version or changed command is
suppressed before transport admission. The final version check is the send
admission point: an already-admitted I/O cannot be recalled by a later follow-up.
This status fencing never retires an otherwise valid quick-answer generation.

Hold/narration and phone publishers refresh call state **after** object I/O
(bypassing the pre-PUT call cache), before finish/mark, and before external
advertisement. Final checks under mu use the refreshed cache only. Hold cues
respect the existing valid live-car exemption; phone mirrors do not.

Callback, state-save, mark or later enclosing-attempt failure retires the exact
reserved nonce, retaining ambiguity and removal obligations. It does not look
up a replacement by key. Cursor clearing compares the saved nonce, so a stale
owner cannot clear a newer same-key cursor. Killing the process requires no
`finally`: constructor recovery retires unannounced rows and active rows without
a matching durable owner, nonce **and actual cursor**, across every route.
A completed mark with its saved exact cursor survives restart as active.
Recovery must precede new workers; do not concurrently run startup recovery on
a live publisher. Missing/corrupt watcher state conservatively retires active
ledger generations rather than attaching them by bare key.

A pending reservation with `transport_started=0` is provably not admitted to
PUT: cancellation/failure atomically marks it `aborted`, and a later
`admit_transport` refuses it. Startup also aborts such reservations. These rows
remain in history but do not block snapshots or reuse. Once admission commits,
blocked PUT, store-then-throw, cancellation and process death all remain
ambiguous/unresolved. There is no inference of absence from an exception or a
missing object. Routine pre-PUT cancellation thus leaves unrelated active
objects on the route usable without relaxing possible-upload safety.

`cancel_memo` and `retract_reply(..., owner=captured_rendered_owner)` fence local
admission under mu and save queued exact owner cancellation tasks. Cancellation
of a memo covers reply/cue owners, recorded generations and saved phone-retry
owners on every mapped route. The unlocked drain calls durable `cancel_owner`;
SQLite contention and synchronous commits never hold Watcher.mu. `tick` invokes
control-file handling before entering its outer lock. No private RLock release
API or background scheduling is involved. Failed drains raise, keep the local
fence, and retain tasks for restart. Call these entrypoints at their documented
outermost unlocked boundary, not inside a caller-owned watcher mutex.

## Consumer wire and conservative obligations

`Authority.snapshot(route,enrollment,credential_identity)` returns the complete
strict `earshot-withdrawal.v1` object:

```
version, route_id, enrollment_id, revision, active, withdrawals
active[]: channel, key, generation, sha256, size, published_at
withdrawals[]: request_id, channel, key, generation
```

Same revision replays byte-identically; no partial success snapshot exists.
Pending/failed/cancelled uploads and unresolved/unannounced generations raise
`UnresolvedPublication` (HTTP adapter: 503), not a successful empty snapshot.
`publications(route)` includes ownerless unresolved intents and exposes `state`,
`announced`, `transport_started`, `reuse`, exact nonce/owner/key/channel and withdrawal request for recovery.
This recovery list is not the consumer wire format.

Receipts contain exactly `version,route_id,enrollment_id,request_id,channel,key,
generation,result='withdrawn'`. Authority validates scope and immutable request
binding, persists idempotently before echo. A producer-accepted synthetic receipt
does not establish that a real consumer observed-active and quiesced. Actual
Earshot clients may never acknowledge a generation they did not observe active.
`replace_enrollment` preserves epoch/receipt history and requires a fresh bound
credential identity; no old receipt counts for a new epoch. The old epoch's own
proof requirement is never removed merely because it is no longer current.

### Registry/adapter credential binding

`Adapter(..., authorizer=...)` requires an explicit epoch-aware authorizer. There
is no default stable-device-ID-as-credential fallback. The provided
`RegistryAuthorizer(registry_device, reference, installation=stable_installation)`
uses the **existing** registry's real `authorize`/revocation semantics, checks the
immutable expected reference, and returns `Principal(installation, credential)`.
`credential_identity(reference)` is a UUID derived from the vault **reference**,
never from secret bytes. The authority enrollment must bind this exact identity;
Adapter also checks the stable installation. The shared registry lock spans
authorization through snapshot/receipt commit. Only synthetic tests provision
private fixtures; no runtime registry or credential is changed by these APIs.

For a replacement epoch, publish a distinct existing registry entry/reference
through the registry owner's provisioning path, bind its new reference identity
with `replace_enrollment`, and explicitly bind the adapter authorizer to that
entry/reference and the same stable installation. This source seam does not add
a registry rotation API or re-enable revoked credentials. Synthetic/custom
authorizers must return a typed `Principal`, not an unversioned installation
string. Old credentials/old-epoch receipt submissions remain denied after
replacement/revocation; proof already committed before revocation is retained.

`inventory_status` defaults to `unknown`; only an explicit independent
`set_inventory_complete` attestation changes it. Same-key replacement requires
complete **nonempty** enrollment inventory and exact receipts for **every
historical epoch** and every old withdrawal. This deliberately conservative
policy can block forever: an unseen new epoch cannot truthfully acknowledge an
old generation, and an old revoked epoch cannot create new proof here. No safe
retirement override or retrospective historical proof ingress is supplied.
Only previously committed historical proof is reusable, never reassigned to a
replacement. Tests that inject synthetic receipts exercise producer binding,
not actual observed-active/quiescent consumer acceptance.
Offline/unknown/old/unregistered consumers remain unresolved.
There is no empty-quorum shortcut. No test attests the real inventory.

Every same-key reuse reservation freezes `add_enrollment`, `replace_enrollment`
and `set_inventory_complete` for its route in the **same SQLite transaction**
used to reserve/mutate. Mutations are refused from reserve through actual
overwrite/mark and while a reuse remains ambiguous after failure or restart.
There is no unlocked quorum recheck race. A proven unstarted abort releases the
freeze; fresh-key publications do not freeze unrelated quorum mutations.

`removal_inventory` and `record_removal_failure` retain per-generation attempts,
retry timestamp and error across restart; stale results after replacement are
rejected atomically as soon as any newer publication intent exists, including
before PUT and pending/failed/cancelled outcomes after bytes land. Old obligations
are retained unchanged, not cleared or retargeted to the newer generation.
HOLOC-109 adds the only remover behind this ledger (`removal_eligible`,
`eligible_removals`, `record_removal_success`, `Coordinator.remove`,
`McTransport.remove`): one exact key per retired generation, only after every
enrollment epoch receipted it on a complete, unfenced inventory, under the
publication key lock and outside `Watcher.mu`; see `HOLOC-109-removal-worker.md`.
There is still no key-prefix deletion, and nothing is enabled until an authority
is injected (production runs containment). Withdrawal does not mean bytes were
deleted. HOLOC-121
owns web/Auto barriers, HOLOC-122 proxy/reply-player, HOLOC-118 the private gate;
HOLOC-109 remains subject to parent HOLOC-119's separate deletion authority.

## Checks

`test_holoc120_watcher` exercises real entrypoints with synthetic transports and
private enrollment only, including blocked PUT/LIST/GET, SQLite write contention
at cancel/retract/tick, announcement failure and process exits at PUT, authority
finish, cursor save, mark and coordinator return. Authority/mc tests cover exact
receipts, aliasing, metadata/digest mismatch, replacement, failed removals and
restart. Run the complete committed-tree gate per `WATCHER-GATE.md`; the outer
runner must not use `heavy`. The existing live-registry skip is not live routing
proof. No private check authorizes deployment or deletion.

`test_holoc119_late_replied` runs actual `step_speak` + `step_mirror` and `_exec`: background and delegation
follow-ups emit the captured `replied` once (also with the bus down, and across a restart), with stale-owner, cancel,
withdrawn-generation and foreign-seal controls; and one injected `State.save` failure (then healthy retry, drain-side
retry, persistent failure and crash/restart) never strands or leaks the obligation.

`test_withdrawal_review_repairs` adds positive regressions for the independent
authority and watcher reviews: quorum mutations during reuse, historical proof,
pending-intent staleness, actual private registry/adapter epoch replacement and
revocation locking, real asynchronous StatusWriter failures/retirement, real
pre-PUT cancel/restart with unrelated active audio, and real `start_hold_cues`
workers across call onset/end/no-call/live-car/expired-car policies.
