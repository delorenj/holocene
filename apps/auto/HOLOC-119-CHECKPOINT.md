# HOLOC-119 native Auto withdrawal — source integration, not enabled

Native Auto now has a real receipt controller wired through the actual REPLY (whole and chunked)
and PROGRESS output paths. **Nothing is enabled in production**: no provider is installed, no
endpoint, scope, credential or journal is provisioned, and an absent provider denies every
REPLY/PROGRESS clip (the page gets `withdrawal_authority_unavailable`). Source delivery only; the
physical Android driving path is not proven here.

## What exists

* `AutoWithdrawalController` (+ `AudioLease`, `NativeWorkers`) over `AutoWithdrawalJournal` and a
  trusted `AutoWithdrawalSource`. It is the only trust root of the native path
  (`WithdrawalAuthority`): `readSnapshot()` is a nonblocking volatile read of the last snapshot that
  was fetched **and** durably committed, and any failed refresh (offline, foreign, regressed, missing
  or corrupt store) sets it to null, which denies. A page snapshot can only trigger `maintain()`;
  it can never grant trust.
* Durable output intents: before a clip may be queued, prepared or handed to a player, an
  `AudioLease` token is reserved in the journal on the controller's single io lane (after a fresh
  refresh, so every admission is also an online freshness check). A lease is single use
  (RESERVED → QUEUED → HANDED → CLOSED), minted only by the controller, registered by token, and
  closes only by `discard()` (nothing ever reached a player) or `confirmReleased()` (the player's
  POSITIVE release, or no handle ever existed). A forged or duplicate lease releases nothing.
* `ReplyPlayer`: backend `prepare` and `release` run on a worker, never the main thread; `play`,
  `stop` and `destroy` never wait. A cancelled handle is never started; a handle that appears late is
  released the moment it appears; a failed release keeps its handle on the lease, and the
  controller (not the possibly-destroyed player or host) keeps retrying it on events and explicit
  `maintain()`.
* `NativeAudioPath` is the only gate for governed audio in `SpeechHost`: durable reservation first,
  claim on the main thread, `WithdrawalAudioFence` adoption of the controller's snapshot, replay of a
  cut PROGRESS clip re-reserves a fresh token, and every exit of the speech queue (drop, supersede,
  reset, abandoned chunk stream) discards the leases that never reached a player. Stop and reset marks
  discard a reservation still in flight. `SpeechHost.reset()` wipes the main queue **before**
  `audio.afterReset()`, which then clears the path's coalescing latches (a wipe deletes the posts that
  would have), so a reset never wedges later reconciliation. A denied REPLY and a denied first chunk of a
  chunked REPLY both reach the page as `withdrawal_authority_unavailable`. A handle whose release is
  unconfirmed (any player, any host of this process) blocks every new clip with
  `player_release_unconfirmed` until the controller confirms it gone.
* Receipts: `AutoWithdrawalJournal.retryReceipts()` sends a receipt only for a generation that was
  observed active, is now withdrawn, and has no outstanding token. Network (snapshot fetch, receipt
  POST) never runs under the journal monitor. Drains are driven by events (a confirmed release,
  `maintain()`, host construction, a page signal) and explicit retry: **no timer, no scheduler, no
  new clock**.
* `NativeWithdrawal` is the explicit composition seam: `configured(endpoint, route, enrollment,
  CredentialResolver, journalFile)` / `fromSource(source, store)` return a provider only for an
  already initialized journal of exactly this scope; a missing, empty, corrupt, truncated or foreign
  journal yields null (deny) and is never created, repaired or reset. `install()` has no caller.

## Proof (JVM, real entrypoints)

`NativeWithdrawalControllerTest`, `NativeWithdrawalResponsivenessTest`,
`NativeWithdrawalCompositionTest` drive the real controller, journal, file store, transport,
`ReplyPlayer` and `NativeAudioPath` over a fake audio backend and the **real producer**
(`tests/native_withdrawal_producer_fixture.py --serve`: Authority + Coordinator + Adapter, bridged
through the app's own HTTP transport). They cover the observed-active withdrawal → release → exact
receipt → same-key republish chain (the real producer refuses a same-key republish until the
receipt is committed), unseen/unknown denial, blocked prepare/network/disk/player responsiveness,
failed release + service replacement + late handle (no false receipt), stop/reset during a
reservation, chunk/progress leases, replay, forged leases, offline/corrupt/missing stores and the
absence of timers (controller, path, journal, composition and `ReplyPlayer`), parked-only gates and
production installs, a reset that wipes the main queue, a denied first chunk, and an end-to-end run on the
shared production workers (withdraw → cut → pool-thread release → receipt). Mutation checks (late handle
never released, release confirmed on failure, no ownership check, monitor held across network, stale
trust, receipt without observed-active or with outstanding tokens, discard-on-drop removed, handle
not attached to its lease, latches left set by a reset, no stuck-handle gate, chunk denial dropped or
sent for every chunk) each fail at least one of these tests. Two mutants survive as equivalent:
`WithdrawalAudioFence.reset()` as a no-op (the adopt path prunes directly) and the explicit
`lease.discard()` in the stuck-handle gate (the queue's own reconcile discards it).

## Genuine remaining gaps

* Enrollment: installing a `NativeWithdrawalProvider` (endpoint, route/enrollment ids, credential
  custody, a preinitialized journal) is a separate authorized step. Until then every REPLY/PROGRESS
  clip is denied.
* No crash-recovery sweep: a token left by a dead process stays outstanding forever. That only
  blocks a receipt (fail-safe), but it needs an owner-approved reconcile step.
* Trust freshness is event-driven: a clip already queued can still play after a withdrawal until the
  next refresh event (an admission, `maintain()`, a page signal). No clock was added by design.
* The journal replays its full history on every operation (pre-existing growth).
* A denied non-first chunk is a gap the stream's own chunk timeout reports, not a second page error.
* `NativeWithdrawal.configured/fromSource` replay the journal from disk: call them from a worker during
  composition (no caller exists today).
* `SpeechHost` is Android-bound; its audio methods are thin calls into `NativeAudioPath`, which the
  tests drive with a host that mirrors them. No Honda/AAOS driving-path proof is included
  (`PadMode.DRIVING` needs a separate Play-trusted device). No parked-only restriction was added.
* The web consumer needs its own enrollment, durable history, output release and receipt; neither
  consumer may vouch for the other. This work does not justify physical removal.
