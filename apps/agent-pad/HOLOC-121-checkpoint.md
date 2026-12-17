# HOLOC-121 accepted source — independent review PASS

Independent review passed source candidate `456e4f94f5f5b2566bd023ec3979bb31b49b98c7`; the preserved report is `HOLOC-121-independent-review.md`. Source acceptance is not ticket closure, rollout, or deletion authorization.

This is a source candidate, not a Done, rollout, or deletion authorization. The web and Auto consumers remain default-deny in production: no trusted web transport or native authority/enrollment adapter is configured. HOLOC-120's car authority is a rejected prototype, not a delivered or deployed authority. No live bucket, credentials, provisioning, permissions, release, rollout, or deletion was touched.

## Six acceptance criteria: source evidence and limits

1. **List and push/replay admission:** the Pad preserves LIST key, size and LastModified and admits only an active generation with matching metadata. Pushes without LIST evidence trigger rediscovery; replay/reclaim is gated. Auto independently checks native authority and generation/bytes at its speech boundary, rather than trusting the page. The browser fixture exercises LIST admission, not every push/replay branch end to end.
2. **Queue and playback admission:** Pad rechecks grants and downloaded size/SHA-256 before full reply, chunk and progress handoff, including after asynchronous operations; Auto rechecks independently at queue/player and focus boundaries. A fake-native browser bridge validates handoff shape; native unit tests use injected authority and a fake player backend, not an Android device.
3. **Withdrawn or changed generations:** Pad removes affected queue/cache state and interrupts matching browser playback; Auto's fence invalidates affected clips and the player guards stale prepare/focus callbacks. Identical successful snapshots preserve playback. Source tests cover a withdrawal during download and active synthetic progress, plus native delayed-prepare and queue cases. This is not proof of durable or cross-process quiescence.
4. **Fail closed:** unconfigured, invalid and failed authority decisions deny admission. On web authority failure the page requests native `invalidateWithdrawalAuthority()` and stops browser audio. The browser fixture checks this call and a simulated native active/queued progress stop; it does not exercise the Android bridge/device.
5. **Test doubles and races:** synthetic allowed/withdrawn reply, chunk and progress, bad LIST/bytes, unrelated removal, repeated identical snapshots, failed authority and a download race run against the bundled Pad. Auto partner tests cover source admission and fake player/arbiter races. Independent review passed the requested faithful doubles; a fake bridge is not evidence of a native device stop.
6. **HOLOC-120 alignment and gap:** the v1 snapshot includes route/enrollment, revision and immutable generations; LIST LastModified is compared at millisecond precision and raw bytes checked by size and SHA-256. The prototype allows `replies` for the car, unlike Earshot; `progress` is the channel for `progress/…` keys. The inspected prototype watcher uploads progress and hold clips directly, without authority generation registration. No real HOLOC-120 transport or producer integration has been verified, and its contract may change.

## Bridge and safety limits

`playReply`, `playReplyChunk` and `speechProgress` take trailing generation JSON containing `generation_id`, `key`, `sha256`, `size`, `route_id`, `enrollment_id`, `revision`. The page forwards only authority-fetched raw snapshots to `setWithdrawalSnapshot`, sends affected generation arrays to `revokeGenerations`, and calls `invalidateWithdrawalAuthority()` on authority failure. Native must independently know and verify its authority and scope; page-supplied data is not a trust anchor.

No durable suppression/quiescence receipt is implemented or emitted. Restart-safe durable storage, exact idempotent acknowledgment, end-to-end authority/watcher integration, trusted production native adapter and physical device proof remain open. Nothing here authorizes deletion or deployment.

## Independent review repair

Review of `5a6751ba249a346cdc648773c84cd63a0b01eca0` found a hung authority or storage operation left active audio indefinitely, an identical refresh crossing download wedged the reply, and an aged chunk-only head blocked later replies. This candidate bounds the complete refresh to two seconds, globally fences on timeout and rejects stale completions. A storage operation still in flight blocks further storage work; after it settles the ledger is reloaded before admission. Full-reply continuations own a distinct attempt and release only their own claim on temporary denial; successful refresh retriggers the pump. `give_up` is handled before a full-object playback grant is required.

The bundled-Pad browser fixture exercises hanging authority with browser and fake-native playback and late responses, the unchanged-refresh/download race, the existing withdrawal-during-download control, and an aged chunk-only head followed by an admitted full reply. The aged-head assertion timed out against baseline `5a6751b` and passed on this candidate. The storage-save timeout/reload and stale revision path is a unit test. These are source and synthetic fixture results, not real authority or device proof.

## Independent re-review repair

Re-review of `ac65138bad59bf11df5093d544db9ecb471d99e7` found that a chunk stream cleared its ownership gate before processing the answer. A byte-identical authority refresh could suspend the grant while a definitive phone denial arrived; the refresh retry then bypassed the gate and offered audio to native. The stream now retains its gate until the same stream and playing claim process an admissible ownership verdict. A refresh requested while busy is replayed after the attempt returns; stale attempts cannot act on a replacement stream. Full-reply retry remains intact.

The bundled-Pad fixture now crosses an unchanged refresh with phone, car, call and unavailable ownership answers, crosses withdrawal with a stale car answer, and crosses refresh completion with a still-pending car answer. These use synthetic authority, media and native bridge, not the actual service or Android bridge. The phone-denial assertion failed against the prior `ac65138` reviewer fixture bundle (one forbidden offer), and passed with this repair. Independent source review passed candidate `456e4f94f5f5b2566bd023ec3979bb31b49b98c7`.

## Checks for this candidate

After merging `origin/main` at `74fe8730267ffda1c1080eda11e16c0e5de2feb2` into the owned branch (merge `4b9696fdb0536b8dbeafa5aa14f0c75f02b0077b`):

* Root `pnpm --filter @holocene/api typecheck` and `pnpm --filter @holocene/web typecheck`: exit 0.
* `apps/agent-pad`: `pnpm exec tsc --noEmit` and `pnpm test`: exit 0; 173 tests passed.
* Fixture-only Vite build into profile scratch and `tests/withdrawal-positive.browser.mjs` against that bundle: exit 0; 21 synthetic browser/fake-native scenarios passed. The regular Vite build into a separate scratch directory and `tests/withdrawal.browser.mjs`: exit 0; browser and fake-native default-deny controls passed. No shared live `dist` was built.
* `git diff --check origin/main HEAD`: exit 0. Independent final review also passed `:app:testDebugUnitTest :app:compileDebugKotlin --offline --no-daemon`, and forced test execution with `:app:testDebugUnitTest --rerun --offline --no-daemon`; both BUILD SUCCESSFUL. These are fake-backend/unit tests, not a physical device.
* pnpm warned that npm configuration references an unset token; installed dependencies sufficed. No deployment, push, live buckets/audio, or board writes were performed. Ignored build/cache artifacts remain outside the committed candidate.
