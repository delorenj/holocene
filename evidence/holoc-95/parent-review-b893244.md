# HOLOC-95: independent parent review and delivery of b893244

- Candidate: `b893244729847cb9521fd2b748a8db2cd7006c30` on `holoc-95`. This is round 4.2, which fixes the round-3 residual items on top of
  main `a7c8489`. Round 4.1 (`02350e1`) received REQUEST_CHANGES and was then repaired by 4.2.
- Reviewer: the parent claude-code session `e5cd423d`, workflow run `wf_e8f18720-d60`. Each lane used a clean, detached worktree at the exact SHA.
- Verdict: **all gates pass, spec/quality review APPROVE, no blocker or major finding**.

## Gates (independent rerun at b893244)

| Gate | Result |
|---|---|
| Native `testDebugUnitTest lintDebug assembleDebug --max-workers=1` (clean build, `heavy`) | PASS: 267 tests in 31 suites, 0 failures, errors or skips. Lint: 0 errors |
| `check_review_boundaries.py` (compiled bytecode) | PASS: 28 receipts |
| Agent Pad node tests and tsc | PASS: 161/161; tsc clean |
| Fresh programmatic Vite build | `index-CBfVcTzA.js`, sha256 `d3dc41e688843d6383b80df5b96f9e997bc2adbe7e9cfc659e00a6b7b166d8e7` |
| Browser suites, 8 | PASS: driving 3, cold-audio 6, focus 1, wingman 2, tile-stability 8, activity 10, review-repairs 22, holoc95-native 5 |
| Packages build, API typecheck, web typecheck | PASS |
| Operator-edit-only files | untouched |

Fail-without-fix checks were run by local reverts, none committed. Each of these fails without its fix:
- `fq3cancel` (cancel spoken twice)
- `n4` (summary never said aloud)
- the 8 s render wait (fails at the 12 s render)
- the restored hidden cue
- QR3-PARKED
- FQ8-IDCOLLIDE
- FQ5 re-select
- the repair notice consumed at offer
- the inspector Cancel block

## Round-3 items

All ten are fixed: QR3-PARKED, F-Q3-CANCEL, N4-SILENT, N4-HIDDEN-CUE, FQ6-DOC, FQ5-RESELECT, FQ8-IDCOLLIDE, NIT-INSPECT-NAV,
NIT-MENU-REPORTED and NIT-REPAIR-NOTICE. Per-item evidence is in `CHANGES.md` and `CHECKS.md` (round 4 sections).

## Residual nits (non-blocking, recorded, not fixed)

- **R4-2-N1:** the Replay wait settles on `playing`. If the clip fails later, the driver gets only a visible status, with no spoken cue
  (`main.tsx:1990`). This case is narrower than N4-SILENT.
- **R4-2-N2:** a native drop that happens silently after `loading` is spoken only after the 35 s render wait (`main.tsx:1976`,
  `PadDigestBridge.kt:71-79`). This trade-off is documented.
- **R4-2-N3:** `SpeechHost.heardCallbacks` keeps an entry when a cue is refused, or expires outside `dropFeedback` (`SpeechHost.kt:176`).
  The entry is tiny and never fires wrongly.
- Documented limits:
  - The F-Q3 grace is a 500 ms timer, not a handshake.
  - The parked Reset button closure and the onResume repair-notice offer are covered through their shared helpers only.

## Delivery

| Step | Result |
|---|---|
| Merge to main | `f79e5d3` (`--no-ff` of b893244), pushed |
| deploy-web | run 48110027036: success; `https://holocene.delo.sh/` gives 307; API `/health` ok |
| Served Agent Pad (`mise run pad:build`) | `https://agent-pad.delo.sh/` serves `assets/index-CBfVcTzA.js`, sha256 `d3dc41e6…66d8e7`, identical to the reviewed build |
| Hub dry run | run 48110201574: success |
| Hub real release (single dispatch, no duplicate in flight) | run 48112738052: success. Holocene Auto **0.2.17 / code 19**, release commit `2f319de`, APK `holocene-auto-0.2.17-19.apk` sha256 `527e9e4bbb13fe2e94a6759e098a50db92203119916c5a41aa61879244cdaa76` |

The Honda DRIVING and N5 evidence for that exact APK is in `honda-driving-check-v0.2.17.md`.
