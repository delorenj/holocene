# HOLOC-121 final independent source review — PASS

Candidate `456e4f94f5f5b2566bd023ec3979bb31b49b98c7`, worktree `.worktrees/holoc-121-consumer-withdrawal-20261217`; fetched `origin/main` remains `74fe8730267ffda1c1080eda11e16c0e5de2feb2`. Reviewed consumer diff against that base, including Pad admission, ownership gate and Auto `ReplyPlayer`, fence and arbiter. Tracked worktree status clean at start and finish. No actionable source/double findings found. This is not deployment, real-authority integration, or deletion acceptance.

## Six criteria

1. **PASS, source/double scope.** LIST metadata and active exact-generation grants precede admission; push lacking LIST evidence rediscoveries and replay/reclaim requires a fresh admitted listing. Positive browser fixture exercises LIST; not every push/replay route is exercised end-to-end.
2. **PASS, source/double scope.** Queue and playback handoffs recheck current grants and size/hash; native independently verifies its authority and bytes at speech/player boundaries. The corrected chunk gate keeps its ownership decision across identical refresh and checks stream ownership. The bundled browser fixture passed phone, call and unavailable negative controls, car positive, and pending-car completion across the refresh.
3. **PASS, source/double scope.** Withdrawal removes affected queue/cache state and stops affected browser/native paths; stale download, late snapshot, native delayed-prepare/focus, and stale car-claim controls do not restart. Identical refresh preserves admitted audio, and the full-reply refresh/download retry and aged chunk head controls pass. The browser bridge is a double; Auto tests exercise real player/arbiter classes with fake backend.
4. **PASS, source/double scope.** Invalid/unavailable authority denies; failed and timed-out refresh fences active paths and late completion cannot revive. Unconfigured production defaults deny. Test results do not prove a real device or deployed service fence.
5. **PASS for requested faithful doubles.** Current candidate passes allowed, withdrawn, bad metadata/bytes, stale, failed and race cases, including the explicitly requested ownership-denial matrix. This is not exhaustive end-to-end push/replay or native bridge/device coverage.
6. **PASS for explicit prototype alignment and recorded limitation.** Checkpoint identifies the rejected HOLOC-120 prototype, route/enrollment, revision and immutable generations, progress channel, and missing watcher registration/real integration. No production transport or native enrollment authority is configured; no receipt is emitted, and no durable quiescence or deletion-ready claim follows. A deployed authority is not an added acceptance prerequisite.

## Checks actually run

All from candidate worktree; browser media, authority, bucket, claims and native bridge synthetic, local fixture only; no live bucket/audio/device. Commands exited 0 unless stated.

- Root: `pnpm --filter @holocene/api typecheck && pnpm --filter @holocene/web typecheck`; both passed, with pre-existing unset `NPM_TOKEN` warning.
- `apps/agent-pad`: `pnpm exec tsc --noEmit && pnpm test`; 173 passed, none failed or skipped.
- `apps/auto`: `ANDROID_HOME=/home/delorenj/Android/Sdk ./gradlew :app:testDebugUnitTest :app:compileDebugKotlin --offline --no-daemon`; BUILD SUCCESSFUL, all tasks up-to-date. Forced actual test execution separately with `ANDROID_HOME=/home/delorenj/Android/Sdk ./gradlew :app:testDebugUnitTest --rerun --offline --no-daemon`; BUILD SUCCESSFUL, test task executed, compile dependencies up-to-date. Fake backend/unit tests, not a device.
- `apps/agent-pad`: `pnpm exec vite build --config tests/vite.withdrawal.config.mjs --outDir /home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc121-final-fixture --emptyOutDir`, then `PAD_TEST_DIST=<that directory> PLAYWRIGHT_MODULE=/home/delorenj/code/gruvato/node_modules/.pnpm/playwright-core@1.63.0/node_modules/playwright-core/index.mjs CHROMIUM_PATH=/home/delorenj/.local/bin/google-chrome node tests/withdrawal-positive.browser.mjs`: all 21 scenarios passed, including six ownership/refresh/withdrawal cases. The first independent review's defect-observation was against earlier `ac65138`, not a positive acceptance test.
- `apps/agent-pad`: normal `pnpm exec vite build --outDir /home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc121-final-default --emptyOutDir`, then same Playwright/Chrome settings and `PAD_TEST_DIST=<that directory> node tests/withdrawal.browser.mjs`: both browser and fake-native default-deny controls passed.
- `git fetch origin main`, `git rev-parse FETCH_HEAD` and `git diff --check origin/main 456e4f94f5f5b2566bd023ec3979bb31b49b98c7`: exit 0; fetched target unchanged.

The shell startup unexpectedly reset `TMPDIR` on the first browser invocations, so their Vite output landed in `/home/delorenj/.claude/tmp/holoc121-final-{fixture,default}` rather than profile scratch. Both runs passed; those two reviewer-created directories were removed. Both browser builds and tests were then rerun successfully using explicit absolute profile-scratch paths above. Shared live `apps/agent-pad/dist` was never built. Test tooling generated ignored build/cache artifacts inside the candidate worktree.

## Scope

No application edits, branch changes, board writes, commit, push, deployment, credentials, provisioning, receipts, live audio, or device actions. This result binds the exact reviewed source and doubles, not real producer/authority integration, cross-process durable suppression, Android WebView bridge on hardware, or physical driving validation. Prior four findings and their reproductions are preserved separately in `runtime/holoc-121-independent-review.md`.
