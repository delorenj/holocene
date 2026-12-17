# HOLOC-120 producer contract (source-only, opt-in)

Nothing in this change installs an authority, enrolls a consumer, attests a real
inventory, or enables physical removal. `Watcher(state)` retains the default
legacy path. Inject `withdrawal_coordinator`, `withdrawal_route` (the car route),
and `withdrawal_routes={physical_bucket: enrolled_route}` only in a private
source integration. Earshot requires its own explicit bucket/route mapping;
car `replies/` must never be represented as an Earshot channel. There is no
fallback to an unjournaled upload when injection is present.

## Public producer seam

- Explicitly initialize `Authority.initialize(path)` once, then `add_route`
  (`kind='car'` or default `earshot`) and synthetic `add_enrollment` for tests.
  Opening a missing or old-schema ledger fails closed. No migration/drop occurs.
- `Coordinator(authority, existing_lock_directory, transport).publish(route,
  channel, full_key, raw_bytes, memo_key=..., owner=..., reserved=...,
  finalize=..., announcing=...)` reserves a unique immutable nonce **before**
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
2. PUT/LIST/download with no watcher mutex held.
3. `finish_publication` commits **unannounced** active generation, outside mu.
4. Recheck local captured owner/fence under mu, apply real cursor/fact/status,
   persist cursor and `authority_cursors[route,key]=nonce` with the exact owner.
5. Recheck admission, then `mark_announced` outside mu. Only now does the
   authority serve a successful snapshot containing the generation.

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
`announced`, exact nonce/owner/key/channel and withdrawal request for recovery.
This recovery list is not the consumer wire format.

Receipts contain exactly `version,route_id,enrollment_id,request_id,channel,key,
generation,result='withdrawn'`. Authority validates scope and immutable request
binding, persists idempotently before echo. A producer-accepted synthetic receipt
does not establish that a real consumer observed-active and quiesced. Actual
Earshot clients may never acknowledge a generation they did not observe active.
`replace_enrollment` preserves epoch/receipt history and requires a fresh bound
credential identity; no old receipt counts for a new epoch.

`inventory_status` defaults to `unknown`; only an explicit independent
`set_inventory_complete` attestation changes it. Same-key replacement requires
complete **nonempty current** enrollment inventory and exact receipts for every
old withdrawal. Offline/unknown/old/unregistered consumers remain unresolved.
There is no empty-quorum shortcut. No test attests the real inventory.

`removal_inventory` and `record_removal_failure` retain per-generation attempts,
retry timestamp and error across restart; stale results after replacement are
rejected. No success/remover API, key-prefix deletion or physical delete is
implemented/enabled. Withdrawal does not mean bytes were deleted. HOLOC-121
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
