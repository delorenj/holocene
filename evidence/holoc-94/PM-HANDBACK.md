# HOLOC-94 PM durable handback

holocene-pm, 2026-12-08. **Source landed; acceptance incomplete.**

## Delivered and verified

- Supervised implementation and repairs are preserved in `8ddc454`, `ec423df`, and exact final candidate `a1cc1d127a6c3a58521d2f4fa8edd0b123e696fa`. PM ran fetch and verified all three are ancestors of `origin/main`. Parent claude-code merged as `7b48d36`; no duplicate merge was made.
- Independent SPEC round three and QUALITY round two recommended scoped source landing. Their actual entrypoint probes verified closure of microphone live-before-ack cancellation, call-hold admission, false recording navigation lock, stale actions after Cancel, destructive mappings, and permission-overlay lifecycle. A recoverable native-private-readback rejection remains documented, not claimed fixed.
- Final full candidate gates: 257 native JVM tests, native lint/debug assembly, 153 Pad tests, Pad/API/web typechecks, 13 actual-bytecode boundary groups and seven built-browser suites. Counts are corroborated by the parent independent clean-checkout review in `parent-review-a1cc1d1.md`. Integrated delivery worker repeated native build/test/lint, packages/API/web checks, Pad checks and boundary groups; did not repeat all browser suites.
- Web/API run https://github.com/delorenj/holocene/actions/runs/47983420609 succeeded. Public frontend returned expected authentication 307. Served Pad is `index-BHoGtzny.js`, SHA-256 `084bc46fce0ef441f7c2d53594b74418cff3f6f77feca073e62ec4f5f021e1d6`, matching reviewed bytes. Served bytes are not authenticated rendered interaction or audible native proof.
- Hub dry run https://github.com/delorenj/holocene/actions/runs/47983632453 succeeded. Real hub run https://github.com/delorenj/holocene/actions/runs/47984963544 succeeded and published Auto 0.2.16/code18, release commit `16cf764e9ca655ae1f1767b145c3308229c6f6f6`. PM read back GitHub completion and the live latest pointer. Device delivery was still **pending**, not installed, when read. Do not bump again; use this candidate's existing hub catch-up.

## Acceptance still open

AC1–6 and AC8 have reviewed source-level coverage; their actual moving-host outcomes remain bounded by AC7. No-grant/revoked microphone under moving NO_SETUP remains a platform refusal, not a working driving counterpart. Earlier permitted consent followed by real moving recording must be demonstrated without bypass.

**AC7 is unproven:** genuine Play-trusted exact-candidate moving Honda, every audit row's wheel/rotary/speech and audible result. Earlier debug simulated installer attribution is explicitly not Play proof. MOBI-56 owns current Play qualification and remains held for input; this PM did not mutate that foreign board.

**AC9 is incomplete:** hub-installed exact native candidate, authenticated rendered Pad/host behavior and delivered parity. Green publication with a pending device does not pass installation.

## Active ownership — do not duplicate

The latest live HOLOC-94 comment assigns post-landing Honda checks and final board disposition to parent claude-code session `e5cd423d`. At PM's final read the ticket remained In Progress, triaged, unassigned, with no hold/review label. Parent explicitly said it would run the simulator recheck and close; PM did not race that owner with another board write or a second simulator session.

`hub-device status --json` showed active foreign lease `l-d844f4f34ff7` on `res-holocene-auto`, reason `HOLOC-94 post-landing Honda check v0.2.16`, Honda reachable, with the hub catch-up waiting. Do not release/steal that lease. A duplicate real deploy started by the delivery worker was cancelled at its gate by the parent before a second bump. No further real dispatch is needed.

## Preservation and executable next step

Parent claude-code owns the next action: from `~/code/33GOD/holocene`, coordinate its existing Honda lease with hub catch-up, read back `https://s3.delo.sh/builds/holocene-auto/latest.json`, and prove installed version/code/signer/source for 0.2.16 using the existing hub-managed install. Follow `evidence/holoc-94/honda-verification-runbook.md` and `AUDIT.md` against the served bundle, recording actual moving restrictions and audible outcomes. Do not substitute `adb -i` attribution or fixtures for genuine Play acceptance. If Play qualification remains blocked, record MOBI-56 as an explicit dependency and hold HOLOC-94 rather than close it. No additional operator approval for ordinary code delivery is required.

The candidate worktree `.worktrees/holoc-94-driving-paths` still contains the parent-annotated uncommitted `evidence/holoc-94/REPAIR-SUPERVISOR.md` (SHA-256 `77f53cf019596d6baa591c33e17bfc1ac641c81c8594f7e608e5f15ea852fec8`). Source is landed; retain that worktree/branch until its annotation owner preserves or disposes of the note. No cleanup/reset/stash was performed. Main owned paths were clean before this handback note. `git unpushed` was run; its global unrelated findings were left untouched, and the retained annotated worktree is disclosed rather than called clean.

Hindsight recalls failed authentication; no project-memory write is claimed. Durable retrieval is this committed note plus `LANDING-DELIVERY.md`, `AUDIT.md`, `CHECKS.md`, `ROUND2-REPAIRS.md`, and `parent-review-a1cc1d1.md` on main. This handback is not ticket completion and does not imply new background work was queued by PM.
