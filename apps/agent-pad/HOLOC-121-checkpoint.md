# HOLOC-121 partial containment checkpoint — not acceptance

This is a **partial candidate, not complete and not safe to land as the requested feature**. The authority transport and generation lifecycle are not implemented. Both web and Auto currently deny all bucket replies and progress/hold narration, including legitimately active audio. This is a deliberate conservative containment experiment, not an acceptable substitute for an allowed path or driving parity. Do not deploy, merge, or count HOLOC-121 complete on this commit.

## Source in this checkpoint

* `src/withdrawal.ts` declares the agreed v1 snapshot shape, strict decoder and a source-only `WithdrawalAuthority` with revision, generation, and byte/metadata verification helpers. Its constant false admission is wired into list/push ingestion, progress, reply queue and chunk paths in `main.tsx`. It does **not** connect the helper to production, fetch snapshots there, or supply durable storage, quiescence or receipts. Wire validation alone is not a grant.
* Auto `WithdrawalAdmission.kt` denies unverified replies/progress at `SpeechHost` entry and output boundaries. `ReplyPlayer` accepts an admission callback and rechecks it at asynchronous prepare and focus resume. This does not implement a trusted native authority, dynamic revocation, exact-generation queue invalidation, active halt, or cross-process quiescence.
* `withdrawal.test.ts` also exercises the standalone helper with synthetic generation, withdrawal and overlapping-refresh transitions; `tests/withdrawal.browser.mjs` and `WithdrawalAdmissionTest.kt` exercise unavailable-authority denial. None demonstrates the real consumers' allowed-to-withdrawn flow.

## Contract and dependency

EARS-115's `earshot-withdrawal.v1` requires independently trusted HTTPS authority, route and enrollment epoch, complete revisioned snapshots, immutable generation/request identities, bucket LIST size and LastModified at millisecond precision, independently checked raw-byte size and SHA-256, durable suppression, a quiescent player/work barrier, and idempotent exact receipts only for observed active generations. Earshot rejects `replies`; HOLOC-120's rejected car prototype allows it. HOLOC-120 is not installed and its candidate is rejected; do not treat the prototype as a working authority. No credentials, routing, producer, enrollment, release, live bucket or object deletion were changed.

## Replacement worker follow-up

The replacement worker corrected prototype-named generation/request keys in the standalone ledger and tested restart/retirement for those valid wire identifiers. This does not wire consumers or satisfy acceptance. On the follow-up tree, `node --test src/*.test.ts` passed 171/171; Agent Pad `tsc --noEmit`, and root API and web typechecks exited 0. pnpm warned that `${NPM_TOKEN?}` was missing from npm config, but the checks passed using installed dependencies. No new browser or Auto boundary check was run. Earlier full-suite failures below were fixed in parent candidate `a65f1a1`; they are historical, not current.

## Actual checks (earlier candidate)

* `pnpm --filter './packages/*' build`, then API and web typechecks: exit 0 using frozen offline dependencies in this worktree. Ignored worktree build/typecheck artifacts were generated.
* Agent Pad TypeScript check: exit 0. `node --test src/withdrawal.test.ts`: 3 passed. Scratch-only Vite build: exit 0. `withdrawal.browser.mjs` against that build and synthetic intercepted traffic: browser and native bridge denial passed; no audio download or native offer observed. It did not test push or allowed playback.
* Auto offline Gradle `:app:testDebugUnitTest` focused on `WithdrawalAdmissionTest`, `SummaryFocusTest`, `GrantCueQueueTest`: exit 0. This is not a test of Android MediaPlayer preparation or resume.
* Full Pad `node --test src/*.test.ts`: exit 1, 163 passed / 5 failed. Four callwiring VM fixtures lack injected `withdrawalAdmission`; `heard.test.ts` expects legitimate progress playback which this containment mutes. Do not weaken those assertions; replace blanket denial with a faithful allowed test authority and wire the fixtures.
* Initial direct Vite command was blocked by lifecycle guard scan cap; Node's Vite API successfully built to profile scratch instead. Initial Gradle focused test compiled before the final containment changes; the later focused run compiled the final candidate.

## Required continuation

Implement an injected trusted snapshot source and durable generation state, strict transition validation, actual metadata/byte verification and race-safe admission; attach individual generation identities to chunk/progress/full queues, bridge and native player. On withdrawal or authority loss, invalidate pending decisions, purge ambiguous cache/queues, quiesce active playback and work before durable exact receipts; preserve newer same-key generations. Exercise real browser and native seams with deterministic transports for allowed, withdrawn, stale, failure, blocked decode/download/prepare, focus-resume and restart. Finish full suites and independent review before any source landing. Physical deletion remains disabled.
