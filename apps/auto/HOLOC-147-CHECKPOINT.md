# HOLOC-147 — reviewed Summary/navigation integration checkpoint

This is a **checkpoint, not a release-ready or landed navigation change**. HOLOC-145 owns continuation, old-host compatibility, the unresolved full boundary gate, main landing, Play release and installed Honda driving proof. Do not merge or deploy this checkpoint as-is. The Plane tickets remain the source of lifecycle state.

## Retrieval and scope

- Repository: https://github.com/delorenj/holocene
- Retained branch: `holoc-145-driving-navigation-local`
- Reviewed source and test revision: `38a4660965aea984ca134c3aa507bcc959b7def1`
- History-preserving integration merge: `1f6651df3b80dbf61ff01f3c4ff7d016102d18ee`
- Parents preserved: prior navigation checkpoint `071bd7d8ab5bda41cc1196d8706116f34610e41d` and freshly fetched main `c35c16021a0beaff171944aba6576420d2796ce3`.
- Existing recovery worktree: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-145-driving-navigation-local`. Keep this lane and all held candidates; do not replace or reset them.
- Authority: live HOLOC-147 permits reconciliation and a pushed checkpoint only. No main landing, deployment, release, real audio, private pane requests, enrollment, permission or credential changes occurred.

The reconciliation combines imports, initialization and polling in `apps/agent-pad/src/crank-grid.tsx`. It preserves the upstream `WingmanSummary` owner/observer and cancellation instead of introducing a new player. Polling invalidates navigation's exact heard choice before Summary cancellation can release pending list changes. Navigation retains stale, duplicate and changed-identity invalidation and one-use nonce-bound confirmation. Upstream Summary's existing key-based semantics are preserved, not broadened to duplicate/replacement cancellation.

The separate test commit adds `tests/holoc147-summary-navigation.browser.mjs` and adapts the two existing navigation fixtures to the upstream observer/current-page bridge. `AgentPad.kt` and `tools/check_review_boundaries.py` auto-merges were inspected by implementer and independent reviewer; no native source was manually changed in this task.

## Verification and independent review

All runtime effects were faked. No live audio or private panes were used.

- Implementer: Pad build, Pad TypeScript and 229 unit tests passed; forced native compile/unit run passed with 24 tasks; API/web typechecks passed; combined pending-lifecycle, pending-pane, navigation-only and native-to-renderer joined checks passed.
- Parent independently reran API/web/Pad typechecks and all 229 Pad unit tests: exit 0, zero failed/cancelled. Parent reran combined lifecycle and pending-pane browser fixtures: exit 0. Parent verified both parent revisions are ancestors of the exact candidate and the scoped diff has no whitespace errors.
- Independent SPEC verdict: PASS for this narrow integration checkpoint.
- Independent QUALITY verdict: PASS WITH EXPLICIT HOLD for checkpoint preservation only; no confirmed actionable shared-seam defect. The reviewer built the actual page and reran combined/pending fixtures, navigation-only and native/page joined tests. An extra scratch probe cancelled pane B, began pane A Summary, delivered B's stale response/navigation callback while A remained pending, then verified A succeeded without retargeting or an extra request.
- Independent native compile/unit run passed using reusable outputs; implementer's separate forced run is not represented as the reviewer's forced rebuild.
- **Full native boundary suite FAILS**, independently reproduced on this candidate after 19 passing checks at `ReviewBoundaryProbe.java:292-299`: `actual menu cue never started`. Its assertion tests wording as well as existence, so the message does not establish cause. Main parent passes the full suite. The old navigation parent fails earlier at `grant not queued behind reply` and never reaches this assertion; that is NOT same-failure attribution. Later candidate full-suite checks did not execute. Preserve all assertions and diagnose before any landing.
- Page-level simultaneous pending Summary/navigation coverage and actual native/page joined navigation proof are separate fixtures. They do not prove simultaneous lifecycle behavior through actual native speech, a Play install, Honda restrictions, delivered car input or audible Summary.

Detailed local records in the owning checkout: `runtime/holoc-147-implementation.md` and `runtime/holoc-147-independent-review.md`. This committed document preserves their essential evidence and continuation remotely.

## Acceptance evidence by criterion

1. Both existing histories retained in the named merge, resolving only the explicitly shared page seam; no held candidate replaced.
2. Summary owner/cancellation retained alongside exact readback and stale/duplicate/changed-pane navigation invalidation, checked against both parents.
3. Combined actual-page fake-effect test covers pane removal while Summary and navigation are pending.
4. Stable success, cancellation, removal-return and stale callbacks pass; independent probe verifies old pane callbacks cannot complete a new pane's Summary.
5. Native auto-merges inspected on both parent diffs, with focused native/page checks passing.
6. Independent SPEC and QUALITY review binds to the exact source revision above; unresolved full-gate blocker is explicitly retained, not waived.
7. Checkpoint and executable continuation are retained in the existing branch. This document is a documentation-only addition after review; it does not alter the reviewed source/test tree.
8. No deploy/release/private effect or compatibility/Honda acceptance is claimed.

## Executable continuation for HOLOC-145

Re-read live HOLOC-145 and its holds before work. HOLOC-147 completion does not authorize clearing any other owner hold. Only Krebs redispatches implementation.

```sh
cd /home/delorenj/code/33GOD/holocene
px --workspace 33god --board 727a2b17-a1dd-46f6-b583-afa5a2d2cdae show HOLOC-145 --json
git fetch origin
cd .worktrees/holoc-145-driving-navigation-local
git status --short --branch
git merge-base --is-ancestor 38a4660965aea984ca134c3aa507bcc959b7def1 HEAD
export TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch
export ANDROID_HOME=/home/delorenj/Android/Sdk
export PAD_TEST_DIST="$TMPDIR/holoc147-pad-dist"
export PLAYWRIGHT_MODULE=/home/delorenj/code/gruvato/node_modules/.pnpm/playwright-core@1.63.0/node_modules/playwright-core/index.mjs
export CHROMIUM_PATH=/home/delorenj/.local/bin/google-chrome
(cd apps/agent-pad && heavy ./node_modules/.bin/vite build --outDir "$PAD_TEST_DIST" --emptyOutDir && heavy node tests/holoc147-summary-navigation.browser.mjs && heavy node tests/holoc145-pending-pane.browser.mjs)
(cd apps/auto && heavy ./gradlew :app:compileDebugKotlin :app:testDebugUnitTest --rerun-tasks && heavy python3 tools/check_review_boundaries.py --navigation-join)
(cd apps/auto && heavy python3 tools/check_review_boundaries.py)
```

Next coding work: diagnose the full menu-cue gate without weakening safety assertions and finish reviewed old-host/current-page, new-host/old-page and new-host/new-page compatibility, including delivery/cache/rollback coverage. Reconcile any newly advanced main safely and review the resulting exact candidate before the parent's separately authorized landing/release. Existing shared-page incompatibility remains a deployment blocker. Summary publication/admission and real audible delivery remain their existing owners' scope.

Visual assessment classifies the shared page as visual. No screenshot is supplied: simultaneous pending lifecycle state requires the injected fake native bridge and route harness, and no installed repaired candidate is available; a fresh default page would not show the verified state. Behavioral checks above are not visual or device proof.

Basis: `nothing-parked-only`, `belsky-doctrine`. The shared lifecycle integration serves all existing driving destinations without taking over Summary authority or mistaking a source checkpoint for driving acceptance.
