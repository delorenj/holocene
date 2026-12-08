# HOLOC-94: parent independent review of candidate `ec423df` (2026-12-07)

Candidate: `ec423dff02ddc8e52b899bb45e36013e3b9715cb` on `holoc-94-driving-paths`, which is the supervisor's
checkpoint of repair passes 1-3 (S1-S7, Q1-Q3 and six follow-ups). It merges cleanly onto `origin/main`.
The review ran in a clean detached checkout of that exact commit, not in the implementer's worktree.
Three reviewers worked independently in parallel: a gate rerun, a specification review and a quality
review. Two adversarial skeptics then checked each blocker or major finding, one by reproduction and
one by code trace.

**Result: REQUEST_CHANGES.** The specification review approves, but the quality review has two major
defects. Both skeptics reproduced each defect on the candidate's own compiled bytecode or built page.
The candidate goes back to the same repair supervisor and carrier.

## Gates (rerun from scratch at the exact SHA): all pass

| Gate | Result |
|---|---|
| Native `testDebugUnitTest lintDebug assembleDebug` (fresh build) | 256 tests / 30 suites, 0 failures/errors/skips; lint 0 errors |
| `check_review_boundaries.py` | 11 PASS receipts |
| Pad `node --test` + tsc | 152/152; typecheck clean |
| Fresh Vite build + 7 browser suites | 7/7 suites (44 PASS lines) |
| API/web typecheck | pass (needs `pnpm --filter "./packages/*" build` first on a clean checkout, as deploy-web.yml does) |
| `git diff --check`, `SOURCE-SHA256.txt` | clean; 159/159 |

The following claims did not match what the gate rerun found:

- Pad asset `index-DAZTfT0Q.js` only reproduces with vite 8.4.1 / rolldown 1.3.4. Those versions come from
  the main checkout's `apps/agent-pad/node_modules`, which has drifted from `package-lock.json`. The lockfile
  build (vite 8.3.4) gives `index-LpPd-8H8.js` (sha256 `c5ca20e2…705b`). The source is identical, so the
  difference is the toolchain. AC9 served-pad parity must name the toolchain the build used.
- Debug APK whole-file sha256 differs from the evidence's (`dd484eff…` fresh against `ce440c9f…` incremental),
  but all 32 zip entries match by per-entry hash and the signer is the same. Installed-versus-reviewed parity
  should compare dex and entry hashes.

## Specification review: APPROVE

AC1-AC3, AC5, AC6 and AC8 are met at source level. AC4 is partially met (see F-Q1). AC7 and AC9 are
post-landing and correctly labelled UNPROVEN. No-grant moving NO_SETUP is correctly reported as BLOCKED.
The review found no new command producer and no backend routing change, and the HOLOC-90 safeguards
are kept.

## Quality review: REQUEST_CHANGES. Two reproduced major defects

### F-Q1 [major, reproduced by both skeptics] The permission dialog's pause cancels the pending native Record attempt

- **Location:** `AgentPad.kt:497`. `interruptStart()` now reads `if (!announcing && !state.nativePending) return`;
  main had `if (!announcing) return`.
- **Mechanism:**
  1. `MainActivity.onPause` (`:1044`) calls `pad.interruptStart()`.
  2. The system permission dialog pauses the Activity before `onRequestPermissionsResult` runs.
  3. The pause therefore calls `cancelNativeAttempt()`, and the page shows "Cancelled.".
  4. Then `onPermissionsResult` returns early at `:420`.
- **Effect:** a grant is never announced as "ready, retry", and a denial is silent. This breaks the AC4
  first-use and denial path, and it defeats F3 (attempt-correlated permission result) in practice.
- **Why the implementer's tests missed it:** `ReviewBoundaryProbe.legacyAndPermission` calls
  `onPermissionsResult` without a pause.
- **Repro:** `QualityProbe.java` and `SkepticProbe.java` (paths below) print
  `REPRO: permission grant outcome LOST` and `... denial outcome LOST`.
- **Fix direction:** do not cancel a pending-permission attempt from `onPause` while `MicrophoneConsent`
  is pending for that attempt. Add the pause step to the boundary probe.

### F-Q2 [major, reproduced] Wingman "Menu cancelled." leaves the selected action live

- **Location:** `driving.ts:57`. `ActionNavigator.close()` only sets `open=false`. `apply()` never checks
  `open`.
- **Mechanism:**
  1. In `wingman.tsx:302`, cancel closes the menu and says "Menu cancelled.".
  2. `wingman.tsx:316` `toggle_record` then calls `navigator.apply(current)` with no `open` gate
     (`main.tsx:1999` does gate).
- **Effect:** a browser probe on the built candidate did the following:
  1. Selected "Save focus" and cancelled. The cue was "Menu cancelled." and 0 POSTs had been sent.
  2. Pressed Record once. That sent 1 POST and spoke "focus saved; Wingman is off duty".
- **Severity:** a cancelled action runs on the next key press and writes to the server. This breaks AC2.
- **Fix direction:** clear the selection on close, or make `apply` refuse while closed. Gate Wingman
  `toggle_record`/confirm on `navigator.open`. Add a regression for cancel followed by Record or Confirm.

### Minor issues (should-fix in the same pass, none blocking alone)

- **F-Q3 / R2 (residual of S7):** Wingman capture state is spoken twice, once by native `focusCaptureState` and
  once by the page note effect.
- **F-Q4:** 160-char readback chunks under the strict 10 s DONE guard can falsely end as "Readback incomplete"
  (`SpeechHost.kt:106`).
- **F-Q5:** mapped CANCEL keys are swallowed on the Wingman tab even when there is nothing to cancel.
- **F-Q8:** `private-speech.ts` can lose a single readback after a native silent drop.
- **R1:** `activity.browser.mjs` removed the inherited thinking-pulse driving exception, while CHECKS.md says
  inherited assertions were preserved. Either restore the assertion or correct the claim.
- **R3:** the Pad action "Read selected agent and delivery state" is silent on a call. It should speak a held
  cue rather than nothing.
- **R4:** the native test "every feature has an executable spoken selection" only checks data. It should call
  the real action.
- **Nits:**
  - F-Q6: implicit hold-to-MENU applies even when an explicit MENU mapping exists.
  - F-Q7: cue wording.
  - R5: the parked pre-grant on resume was removed rather than repaired. This is acceptable and should be
    documented.
  - R6: reset-confirm leaves the diagnostics submenu open.

## Artifacts

The full reviewer and skeptic output, and every repro probe, are in the holocene-pm profile scratch:
`~/.hermes/profiles/holocene-pm/cache/scratch/holoc94-parent-review-ec423df/` (`full-review.md`, `probes/`).
