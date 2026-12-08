# HOLOC-94: independent parent review of round-2 candidate a1cc1d1

- Candidate: `a1cc1d127a6c3a58521d2f4fa8edd0b123e696fa` on `holoc-94-driving-paths`. It is the round-2 repair of `ec423df`
  (reviewed in `parent-review-ec423df.md`: spec APPROVE, quality REQUEST_CHANGES on F-Q1 and F-Q2). Base `1b40f4a`.
- Reviewer: the parent claude-code session `e5cd423d`. This review is independent of the holocene-pm supervisor and its carrier, and
  the supervisor stayed the sole repair owner. Workflow run `wf_86149d32-ba2`, 2026-12-07 22:43-23:03 EST.
- Checkout: a clean detached worktree of the exact SHA. One intentional deviation: `apps/agent-pad/package-lock.json` was
  main `45e6c1d`'s lock (the toolchain production serves). The merge carries that lock unchanged.
- Verdict: **gates all pass, spec APPROVE, quality APPROVE, no blocker or major finding**. Landed as merge `7b48d36`.

## Gates (rerun independently on the clean checkout)

| Gate | Result |
|---|---|
| Native `testDebugUnitTest lintDebug assembleDebug --max-workers=1` (fresh build, `heavy`) | PASS: 257 tests / 30 suites, 0 failures/errors/skips; lint 0 errors |
| `check_review_boundaries.py` (compiled bytecode) | PASS: 13 receipts, including the new R2-S1 and R2-S3 full-Activity receipts |
| Agent Pad node tests / tsc | PASS: 153/153; tsc clean |
| Fresh programmatic Vite build (vite 8.4.1, main's lock) | `index-BHoGtzny.js`, sha256 `084bc46fce0ef441f7c2d53594b74418cff3f6f77feca073e62ec4f5f021e1d6` (matches the claim) |
| Seven browser suites against that build | PASS: driving 3, cold-audio 6, focus 1, wingman 2, tile-stability 8, activity 10, review-repairs 17 |
| Packages build + API/web typecheck | PASS |
| `git diff --check` (full and round-2 diffs) | PASS |
| `sha256sum -c evidence/holoc-94/SOURCE-SHA256.txt` | PASS: 159/159 |

Discrepancy (evidence identity, not code): the claimed debug APK sha256 `ce2152cf…` is an incrementally packaged build.
A clean build gives `77cab39dda06e5d9f9e7db099f627488729dd3df09d1895ec54128a117ae8e11`. Both have the same 32 entries
with identical CRC-32s and the same signer and version 0.2.15/17. Use per-entry/dex hashes, never whole-file hashes, for parity.

## Round-2 items

| Item | Status | How it was checked |
|---|---|---|
| R2-S1: menu operation must stay complete (MENU, selection, Confirm, Cancel) | fixed | PM `R2SpecConfirmProbe` unchanged now fails its bug assertion; removal/Learn/overwrite/text-save of the last Confirm, Cancel or selection is refused, a MENU-only map is refused, valid rebinds and Reset persist |
| R2-S2 = F-Q2: Wingman Cancel, then Confirm/Record runs the stale selection | fixed | PM cancel probe and parent `probe.mjs`: 0 POSTs; Save/amend/replace/end/Confirm-end/readback all refused after Cancel; reselecting Save still POSTs once |
| R2-S3 = F-Q1: the permission dialog's own pause cancels the attempt | fixed | Full compiled `MainActivity` onPause, then result, then onResume: grant and deny reach the original attempt, a grant never records, Home during the dialog gives no stale outcome and no re-prompt; re-adding the old `interruptStart()` makes the probe fail again |
| Live-note pause handoff | fixed | A live native note is Stop & Sent exactly once with the recorder released; onStop, late arming and resume cannot reopen the mic or redeliver; page note keeps host Stop |
| S1-S7, Q1-Q3 | no regression | suites, receipts and probes |

## Residual minors and nits (non-blocking; follow-up ticket)

- **SR-1 / QR-2 (minor):** the grant cue "Microphone granted. Ready; explicitly retry recording." is spoken twice: native `speakUi`
  (AgentPad.kt:421), then the page's `ready` host event through `DriveSpeech.forEvent` (DriveControls.kt:396). This is the same class as
  S7/F-Q3. It became reachable now that F-Q1 is fixed.
- **SR-2 / QR-1 (minor):** the page's 20 s start watchdog (main.tsx:1714) keeps running while the permission dialog is open. If the driver
  answers after 20 s, they hear "Cancelled." and the grant/deny cue is dropped. Nothing records, and an explicit retry works.
- **SR-3 (minor):** a mapping that was already incomplete when stored by an older build loads without validation (MainActivity.kt:107).
  It is disclosed in ROUND2-REPAIRS.md.
- **SR-5 (nit):** R2-S3 assumes the permission UI pauses without stopping the host. The Honda simulator shows a translucent overlay;
  check it in the AC7 Honda run.
- **QR-3 (nit):** Reset persists a DEFAULT snapshot, so later DEFAULT changes never reach users who reset; `resetMapping` is now dead code.
- **QR-4 (nit):** the review-repairs "cancelled confirmation must not mutate" writes assertion is vacuous (it also passes on ec423df).
- **QR-5 (nit):** the native replacement receipt bypasses `onPageStarted`, which has no `view === web` guard.
- Carried from `parent-review-ec423df.md`, not fixed and not claimed fixed:
  - F-Q3/R2: Wingman capture state is spoken twice.
  - F-Q4: 160-char chunks against the strict 10 s DONE guard.
  - F-Q5: a mapped CANCEL is swallowed on the Wingman tab.
  - F-Q8: a single readback is lost after a native silent drop.
  - R1: the thinking-pulse expectation changed to `none` while REVIEW-REPAIRS.md:136 still says "all inherited assertions preserved";
    the behaviour itself complies with NO_VIDEO.
  - R3: the Pad state readback is silent on a call.
  - R4: the native feature map checks data only.
  - R6: the reset-confirm submenu stays open.
  - Nits F-Q6, F-Q7, R5.

## Acceptance criteria after this review

- AC1-AC6 and AC8 are met at source level.
- AC7 (genuine Play-installed moving Honda) is still UNPROVEN, by design: it is a post-landing check.
- AC9 (served Pad and hub-installed native parity) is still UNPROVEN, by design: it is a post-landing check.
- A fresh or revoked no-grant mic under moving NO_SETUP is platform-BLOCKED: one spoken refusal, no dialog, no bypass.

Raw reviewer output: workflow journal `subagents/workflows/wf_86149d32-ba2/journal.jsonl` in the parent session. Probes:
`/tmp/claude-1000/holoc94/a1-scratch-{specrev,qreviewer}/`. Gate logs: `/tmp/claude-1000/holoc94/a1-gates/logs/`.
