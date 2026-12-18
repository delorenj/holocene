# HOLOC-119 web Agent Pad: receipts, credential epoch and output lifecycle (review candidate)

Scope: `apps/agent-pad/**` only. Native Auto, the reply player and the producer are separate HOLOC-119 slices. This
branch is source only: nothing is enrolled, installed, deployed or enabled. Not landed on main; it waits for
independent review.

## What exists

`configureBrowserWithdrawal` (`src/main.tsx`) is the one opt-in composition. Absent, the Pad has no authority and
every generation is denied (unchanged default). Nothing in the production bundle calls it; a trusted installer must pass
an explicit route, enrollment, `https` endpoint and origin, a `CredentialEpoch` and an `IDBFactory`. It refuses a page
that has a native bridge (`HoloceneNative`), a second configuration, and a revoked credential.

* **Credential epoch lease** (`src/withdrawal-credential.ts`). `CredentialEpoch` is the only credential source the
  bearer request accepts (`withdrawalBearerRequest` throws on a bare callback). `lease()` returns `{bearer, signal,
  current(), release(), abort()}`. `revoke()` is permanent and aborts every in-flight request; `cancelInFlight()` does the
  same without revoking. The authenticated transport checks `lease.current()` after the response head, after every body
  chunk and after the whole body, applies one-shot head and body deadlines that abort the lease, and always releases it.
  Its request type returns the lease with the response, so a transport without one is a type error and a runtime refusal.
  A revoked epoch fences the authority, so a snapshot, grant or receipt echo that was still travelling is never accepted.
  A page is configured once: after a revoke it stays denied (fail closed) until it is reloaded with a new trusted
  configuration. Rotation is a new epoch plus a new enrollment, handed to that fresh configuration; the old epoch is only
  revoked. Both deadlines are raced against the signal too, so a fetcher that ignores `Abort` cannot wedge the drain.
* **Durable receipt controller** (`src/withdrawal-receipts.ts`) on the IndexedDB store (`src/withdrawal-io.ts`).
  `reserveReceipt` is one transaction: the generation must be observed active, retired and bound to the withdrawal
  request, with no output token for it in any tab. The reservation is the durable pending identity and the exact bytes are
  rebuilt from it on every retry. `ackReceipt` records an echo only if it equals the reserved receipt (semantic JSON
  comparison, exactly the 8 string members); an acked receipt is never reserved or sent again. The drain is coalesced and
  retries on the existing paths only: every successful authority refresh (the Pad's own 15 s refresh and explicit
  refreshes) and every confirmed output release. No new timer exists. A vanished, malformed or wrong-scope ledger denies:
  nothing is sent, reset or acknowledged. Every refresh also reloads the committed ledger and refuses a regressed or
  vanished record. Review fixes, each with a test that fails without it: a retirement another tab committed first is
  adopted AND fences the generations it removed (this tab stops its audio); a ledger lost from the store while receipt or
  token rows remain denies on the next cold start instead of silently starting a fresh ledger; a same-revision save from a
  stale base can no longer overwrite another tab's observations (`save()` refuses anything that does not cover the
  committed observed, retired, known and request sets).
* **Native boundary.** A web receipt speaks only for this page's browser output. The drain denies while any native bridge
  exists, `configureBrowserWithdrawal` refuses a native host, and once configured `nativeReply`, `nativeChunks` and
  `nativeSpeech` return null and the ready handler no longer pushes snapshots to native, so a web grant is never delegated.
* **Output lifecycle** (`src/withdrawal-browser.ts`). A token is acquired before `src` is assigned or `play()` starts.
  Stop pauses, removes `src`, calls `load()`, revokes the object URL and reads the element back: paused, no `src`
  attribute, `readyState` 0 and `networkState` EMPTY/NO_SOURCE. Only the last read-back decides; a refused read-back
  keeps the token and the next stop retries. Late acquire and late play are fenced by `cancelled`/validity/ownership
  re-checks. The `<audio>` `ended`/`error` catch-alls stop an output that nothing owns, so a failed teardown is retried
  rather than stranded. `currentSrc` is not read: Chromium keeps the old URL after `load()` (probed in Chromium 1259).

## Checks run (scratch copy of the installed deps, never the live tree)

* `tsc --noEmit -p .` clean; `node --test src/*.test.ts`: 206 pass, 0 fail (175 before this work).
* `tests/withdrawal-web.browser.mjs`, real Chromium with real `<audio>` and real WAV bytes, the REAL HOLOC-120 producer
  (`services/inbox-watcher` Authority + Coordinator + Adapter + RegistryAuthorizer + `withdrawal_http`) started by
  `tests/producer-harness.mjs`/`producer_fixture.py` with synthetic credentials. Only the two cross-origin hosts are
  answered by Playwright from the producer. 24 scenarios pass: positive path (producer publish, snapshot refresh, push
  `offered` event, list, ingest, queue, play with a token, producer withdraw, refresh, confirmed stop, token released,
  exact receipt POST, Adapter echo accepted, producer `/state` records it, never resent); unseen; offline; 9 bad echoes
  plus a semantically equal echo; restart; restart holding a live token; failed stop (pause and load ignored); failed
  detach (load ignored); stale preparation; same key g1 then g2; credential revoked mid-snapshot and mid-receipt; rotation
  (old secret 401, token released, nothing accepted afterwards); revoke while playing (the fence stops the audio within
  3 s with no request and no refresh); native present at configure, appearing later, and a new reply offered after it
  appears (no `playReply`, no snapshot to native); IDB deleted ledger, wrong scope and malformed ledger; IDB deleted ledger
  then restart; another tab retired it first; cross-tab token; absent config. The failed-stop and failed-detach scenarios
  wait 4 s for the ack, so the release-triggered drain is proven, not the 15 s periodic refresh.
* Mutations confirmed to be caught: echo comparison removed (both layers), observed check removed (both layers), token
  check removed, detach read-back dropped, release before confirmation, the `onRevoke` fence wiring, the release-triggered
  drain hint, the play join before release, either half of the `confirmDetached` read-back, the native non-delegation
  guard, the adopted-retirement fence, the lost-ledger denial and the stale-save coverage check.
* An adversarial review (four independent reviewers: receipts, credential, output, tests) ran over `75116d2`; every
  finding that reproduced is fixed above, the rest were test-strength nits (now tests).
* `tests/withdrawal-io.browser.mjs` (IDB scope, stale/conflicting writes, lease API, token journal, receipt reservation,
  strict ack, never downgraded, monotone ledger, a lost ledger with history denies), `tests/producer-harness.smoke.mjs
  <abs services/inbox-watcher>` (16 checks, no browser).
* `tests/withdrawal-positive.browser.mjs` (21 modes) and `tests/withdrawal.browser.mjs` (default deny) pass. Both failed
  at the base commit for pre-existing reasons (the fixture never configured a browser output; a static test server wrote
  a 404 after a 200 head), fixed in the fixture and server. The other `tests/*.browser.mjs` (cold-audio, wingman,
  driving, holoc95-native, review-repairs) fail identically at the base commit and with this change; activity, focus and
  tile-stability pass in both.

Run recipe (scratch only): copy `apps/agent-pad` to a scratch dir with the installed `node_modules`, then
`vite build -c tests/vite.withdrawal-web.config.mjs --outDir <dist>` and
`PLAYWRIGHT_MODULE=<playwright-core/index.mjs> CHROMIUM_PATH=<chrome> PAD_TEST_DIST=<dist> PAD_SERVICES=<abs services/inbox-watcher> node tests/withdrawal-web.browser.mjs [name filter]`.

## Limits and decisions to know about

* An output token left by a crashed tab blocks that generation's receipt forever. Conservative: a crash is not proof the
  sound stopped, and there is no Web Locks reclaim. A person clears it by hand; the producer keeps blocking same-key reuse
  until then.
* A failed teardown leaves audio possibly sounding and no receipt goes out; the retry happens on the next stop (the
  element's `ended`/`error`, the next fence, interrupt or finish), not on a timer.
* The page is configured once. After a revoke it stays denied until reloaded with a new trusted configuration; there is
  no in-page rotation path.
* The trusted composition runs after the Pad mounted, and installing the authority fences the quiet autoplay unlock the Pad
  starts at mount, so a person taps "Enable reply sound" once. The browser tests do the same real click.
* Browser chunks are not played by this page; chunk playback is native-only.
* Same-key reuse depends on the producer gate (inventory complete plus a receipt for every earlier withdrawal).
* Not proven: a real Chromium on a car head unit, real network, real S3, deployed `agent-pad.delo.sh`. No install,
  enrollment, credential, deploy, restart, live audio, physical deletion or board write was done.
