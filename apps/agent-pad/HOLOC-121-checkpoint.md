# HOLOC-121 source candidate — independent review required

This is a source candidate, not a Done, rollout, or deletion authorization. The web and Auto consumers remain default-deny in production: no trusted web transport or native authority/enrollment adapter is configured. HOLOC-120's car authority is a rejected prototype, not a delivered or deployed authority. No live bucket, credentials, provisioning, permissions, release, rollout, or deletion was touched.

## Six acceptance criteria: source evidence and limits

1. **List and push/replay admission:** the Pad preserves LIST key, size and LastModified and admits only an active generation with matching metadata. Pushes without LIST evidence trigger rediscovery; replay/reclaim is gated. Auto independently checks native authority and generation/bytes at its speech boundary, rather than trusting the page. The browser fixture exercises LIST admission, not every push/replay branch end to end.
2. **Queue and playback admission:** Pad rechecks grants and downloaded size/SHA-256 before full reply, chunk and progress handoff, including after asynchronous operations; Auto rechecks independently at queue/player and focus boundaries. A fake-native browser bridge validates handoff shape; native unit tests use injected authority and a fake player backend, not an Android device.
3. **Withdrawn or changed generations:** Pad removes affected queue/cache state and interrupts matching browser playback; Auto's fence invalidates affected clips and the player guards stale prepare/focus callbacks. Identical successful snapshots preserve playback. Source tests cover a withdrawal during download and active synthetic progress, plus native delayed-prepare and queue cases. This is not proof of durable or cross-process quiescence.
4. **Fail closed:** unconfigured, invalid and failed authority decisions deny admission. On web authority failure the page requests native `invalidateWithdrawalAuthority()` and stops browser audio. The browser fixture checks this call and a simulated native active/queued progress stop; it does not exercise the Android bridge/device.
5. **Test doubles and races:** synthetic allowed/withdrawn reply, chunk and progress, bad LIST/bytes, unrelated removal, repeated identical snapshots, failed authority and a download race run against the bundled Pad. Auto partner tests cover source admission and fake player/arbiter races. Full boundary coverage and real native/web integration remain for independent review; a fake bridge is not evidence of a native device stop.
6. **HOLOC-120 alignment and gap:** the v1 snapshot includes route/enrollment, revision and immutable generations; LIST LastModified is compared at millisecond precision and raw bytes checked by size and SHA-256. The prototype allows `replies` for the car, unlike Earshot; `progress` is the channel for `progress/…` keys. The inspected prototype watcher uploads progress and hold clips directly, without authority generation registration. No real HOLOC-120 transport or producer integration has been verified, and its contract may change.

## Bridge and safety limits

`playReply`, `playReplyChunk` and `speechProgress` take trailing generation JSON containing `generation_id`, `key`, `sha256`, `size`, `route_id`, `enrollment_id`, `revision`. The page forwards only authority-fetched raw snapshots to `setWithdrawalSnapshot`, sends affected generation arrays to `revokeGenerations`, and calls `invalidateWithdrawalAuthority()` on authority failure. Native must independently know and verify its authority and scope; page-supplied data is not a trust anchor.

No durable suppression/quiescence receipt is implemented or emitted. Restart-safe durable storage, exact idempotent acknowledgment, end-to-end authority/watcher integration, trusted production native adapter and physical device proof remain open. Nothing here authorizes deletion or deployment.

## Checks for this candidate

* Root `pnpm --filter @holocene/api typecheck` and `pnpm --filter @holocene/web typecheck`: passed.
* `apps/agent-pad`: `pnpm exec tsc --noEmit && pnpm test`: passed, 172 tests.
* Scratch-only Vite build and real bundled Pad synthetic browser fixture: 11 scenarios passed; media and native bridge are fakes. The fixture command is recorded in the candidate handback.
* Native partner reports 330 unit tests passed; this web integration turn did not rerun native tests and did not test a physical Android device.
* pnpm warned that its npm configuration references an unset token; installed dependencies sufficed for the checks. Ignored build artifacts are excluded from this candidate.
