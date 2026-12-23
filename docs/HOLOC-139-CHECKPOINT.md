# HOLOC-139 blocked source checkpoint

## Disposition and ownership

Holocene PM (`holocene-pm`), 2026-12-23. **Not an accepted fix. Nothing landed on main or deployed.** HOLOC-139 remains In Progress, unassigned, with `lifecycle:blocked`; [HOLOC-140](https://plane.delo.sh/33god/browse/HOLOC-140/) is the verified directional prerequisite. Holocene engineering owns the missing producer/native integration. Krebs owns its triage and dispatch; no duplicate implementation is running.

Ordinary source delivery was verified from the live ticket and standing owner/repository policy. That authority permits preserving unfinished source on this remote branch; it does not permit credentials, permissions, enrollment or reserved live provisioning. HOLOC-54's held broader voice assignment/Telegram work remains untouched. Pillars: `belsky-doctrine` (all Wingman Summary buttons), `it-behaves-like-it-looks` (text availability is not audio delivery), and Dogfood the Platform (use the existing owner, not a duplicate authority).

## Retrievable candidate

- Repository: https://github.com/delorenj/holocene
- Branch: `holoc-139-wingman-summary` (pushed and independently read back).
- Original base: `99c30e41592948ad0f20367ea51c516ff89217d0`.
- First partial: `958a0769c0ff801cf5c293d0136698a953d402dc`.
- Repaired source: `8b1bb5e7dc13f7b837c78cc50243cb27687af617`.
- Recovery worktree retained: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-139-wingman-summary`.
- Parent reports: `runtime/holoc-139-implementation.md`, `runtime/holoc-139-repair.md`, `runtime/holoc-139-independent-review.md`, `runtime/holoc-139-repaired-independent-review.md`, and `runtime/holoc-139-supervision.md`. These local reports supplement this remotely preserved checkpoint.

Codex implemented two scoped commits. An independent reviewer did not implement either; it rejected the first candidate, then accepted the repair **only as an incomplete, non-deployable checkpoint**, not whole-ticket completion. Both workers are terminal. No application source was edited by PM.

## Changed source paths

- `apps/agent-pad/src/crank-grid.tsx`
- `apps/agent-pad/src/wingman-summary.ts`
- `apps/agent-pad/src/wingman-summary.test.ts`
- `apps/agent-pad/tests/wingman-summary-native-probe.mjs`
- `apps/api/src/wingman.ts`
- `apps/api/src/wingman.test.ts`
- `apps/auto/app/build.gradle.kts`
- `apps/auto/app/src/test/java/sh/delo/holocene/auto/WingmanSummaryContractTest.kt`

Android changes are test-only; no native runtime source, version, signing or provisioning changed. Dependency/build caches were generated only for testing, not staged. Unrelated parent `.project.json`, event log, planning and runtime changes were preserved; no whole-checkout cleanliness claim.

## What is implemented and actually checked

The candidate separates valid text from audio-specific errors, removes substantive local UI-TTS fallback, uses four-argument native offers only with owner metadata, observes asynchronous phases and cancels stale selections. It submits the full displayed text to the existing Grolf-profile Vox route, fixes flat-before-nested profile voice precedence, checks synthesis metadata/bytes, and never invents a generation.

The repair conservatively fences offered keys for the window lifetime, requires started before ended, bounds completion, stops pending native reservations on timeout/cancel, and bounds the complete optional audio stage to the remaining response budget. Real baseline assertions failed before each repair; missing-helper/setup errors were not counted as regressions.

Independent execution on exact repaired source returned exit 0 for:

- API and web typechecks; AgentPad TypeScript check.
- AgentPad focused tests: 19 passed; full suite: 225 passed, no skips.
- Focused Wingman API tests: 25 passed, no skips.
- Applicable Android/JVM selection: 99 passed, no failures/errors/skips, test task explicitly rerun.
- Worker API build and isolated AgentPad build; `git diff --check`.

The JVM contract reflects actual compiled Android arity, drives the real page controller and producer/native decoder/controller/queue/player with private storage/auth/transport and a fake audio backend. Observed phases are manually forwarded by a JSON-line test adapter: not a real Android WebView, installed device, live synthesis or acoustic proof. No real audio sample was produced; audio-ear therefore had nothing to assess. No broadcast to Jarad, car or host speakers occurred.

## Why the ticket is still blocked

The actual API returns a transient Vox render and no owner-issued generation. `NativeAudioPath` requires real generation-bound authority and a durable output lease. `NativeWithdrawal` deliberately has no production provider installed; its endpoint, scope, enrollment and preinitialized journal remain reserved. A successful fixture cannot provide this runtime authority. No null metadata, forged generation, empty quorum or ungoverned SUMMARY reclassification was used.

Remaining acceptance:

1. AC1 has strict source regression/admission fixtures, not physical Civic reproduction.
2. AC2 text/audio separation is implemented, but the supported substantive playback path is not restored.
3. AC3 cannot pass without real producer/source binding, native authority, expiry/withdrawal/private-source integration and inspected actual synthesis. The whole-text input check is not audible parity.
4. AC4 code/check/review checkpoint exists, but main landing, actual API/Pad deploy, live asset parity and relevant authenticated rendered/native acceptance are undone. No release was attempted.

Residual enablement constraints: window-only key fencing is not cross-document callback identity or safe same-key regeneration. Optional-audio deadline bounding is not an end-to-end native90s guarantee when pre-text/auth/transport exceeds budget. HOLOC-140 explicitly owns these integration requirements.

## Executable continuation

From the owning repository, re-read HOLOC-139 and HOLOC-140 live before touching source. Keep the remote checkpoint and reuse it; do not duplicate the text/controller work. HOLOC-140 must establish and review the actual owner publication/native contract and name exact reserved runtime operations. Provisioning still requires its applicable separate authority; this checkpoint grants none.

```sh
cd /home/delorenj/code/33GOD/holocene
px --workspace 33god --board 727a2b17-a1dd-46f6-b583-afa5a2d2cdae show HOLOC-140 --json
git fetch origin
cd .worktrees/holoc-139-wingman-summary
git log --oneline origin/main..HEAD
(cd apps/agent-pad && npm test)
(cd apps/api && node --import tsx --test src/wingman.test.ts)
```

Once the real prerequisite and applicable runtime authority are satisfied, review the resulting exact candidate and land using the owning repo workflow. Push main and watch its matching deploy-web run; do not restart against that run. AgentPad is separate: verify `agent-pad-web` bind mount, then `mise run pad:build` from the reviewed live checkout and compare public index plus referenced hashed assets against local dist. The deploy-web workflow does not build AgentPad. If native runtime changes are needed, use mobile-deploy-hub dry then real Play-enabled release only.

Visual evidence: assess-pr identified a visible change, but the changed Wingman state requires the native authenticated route and the candidate is not deployed. No screenshot of a generic/login/unsupported-host page is represented as evidence; capture the actual state after integration. Capture is not the blocker.
