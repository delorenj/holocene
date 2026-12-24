# HOLOC-145 rejected source checkpoint — 2026-12-24

Owner: holocene-pm supervising coding workers. **Incomplete; do not merge or deploy this branch.**

## Retrieval and authority

- Repo: `https://github.com/delorenj/holocene`.
- Checkpoint branch: `holoc-145-driving-navigation-local` (name retained from the original recovery lane; latest live ticket superseded its old local-only restriction).
- Source candidate: `e82926f822061e19773b9d8b7696baf2d0e5613f`.
- Recovery worktree: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-145-driving-navigation-local`.
- Base: `5267ee582015ecd05b889df7b8390a6fbdad308f`.
- Intermediate repaired source: `4689298ad9f1298d7b7e090adcbb7a41966a5615`.
- Live ticket was In Progress, triaged, empty assignee, no holds/human/review before implementation and rechecked at handback. Source delivery authority: live ticket explicitly supersedes prior local-only grant plus standing owner policy in `~/.agents/AGENTS.md` and repo `AGENTS.md`. Remote branch preservation is permitted; failed independent review prevents main landing. No release, installation, deployment, credential/permission change or real audio was performed.

## Changed scope

Fifteen source/test paths under `apps/auto` and `apps/agent-pad` (enumerate with `git diff --name-only 5267ee582015ecd05b889df7b8390a6fbdad308f e82926f822061e19773b9d8b7696baf2d0e5613f`). Native navigation offers no longer steal ordinary selections. Explicit Navigation entry temporarily routes the nominated keys; custom aliases and rotary retain selection. Strict selection-specific completed readback gates both native and renderer confirmation; one-use `navigation_confirm` cannot turn into Record/Send when a page closes. Cancel/page/target changes invalidate readiness. Known pane removal/replacement invalidates a choice immediately, even when visible list ordering is frozen.

Summary synthesis, playback authority, enrollment and held HOLOC-139/140/142/144 candidates remain with their owners. No held candidate was merged.

## Actual checks and review

- Parent reran native compile/unit with `--rerun-tasks`: exit 0, 24 Gradle tasks executed. Source native files unchanged after this check; later edits were page-only.
- Pad unit tests: 210 pass, zero failed/cancelled; Pad tsc passes. API and web typechecks pass.
- Actual native navigation regression: passes after fixing missing framework fakes.
- Joined Activity/WheelSession/showView emitted scripts -> actual built Wingman renderer -> exactly one fake pane-b Summary: passes. Parent independently reran final page with native candidate. Fake strict TTS and all network/effects intercepted; zero capture/memo/Crank/audio. Not device or audible proof.
- Pending-pane browser regressions: parent and independent reviewer reran final page; pass Summary/Crank removal/replacement/return negatives and stable-target positive control.
- Old-host browser negative control: passes ONLY by demonstrating the blocker: existing native hosts without `navigationCue` cannot confirm menu actions. It is NOT compatibility evidence.
- Full native framework boundary suite: exit 1 at `grant not queued behind reply`. Same failure independently reproduced by implementation worker on unchanged base. Root cause remains unproven; gate is red and later checks did not execute. No guard weakened.
- Independent spec and quality review: REJECT intermediate candidate; final focused independent review closes known pane race but **still REJECTS landing/deployment for old-host compatibility**.
- Parent resolved exact final candidate, inspected diff/stat and final page diff; `git diff --check` passes and worktree source clean before this documentation-only checkpoint.
- Visual assessment: `open-capture assess-pr` reports visual. No native screenshot captured: no installed candidate available to prove native navigation, and a web-only shot cannot demonstrate host-permitted driving access. Capture is not the blocker.

Detailed local reports in the owning checkout: `runtime/holoc-145-repaired-worker.md`, `runtime/holoc-145-repaired-independent-review.md`, `runtime/holoc-145-final-repair.md`, `runtime/holoc-145-final-independent-review.md`, and `runtime/holoc-145-codex-repair.md`. Earlier Codex carrier attempts timed out twice and were resumed; it left uncompiled source due to its own injected no-build/no-Git instruction. A separate supervised worker completed builds, fixtures and scoped commits. No claim that the interrupted carrier completed tests.

## Acceptance disposition

1. Cold/unknown/transition destination route has source regressions, but actual driving-host permission for the Navigation button remains unknown. Not accepted.
2. Keys/callbacks/rotary/custom maps exercised with fake framework; old-host migration unresolved. Not accepted across supported installations.
3. Joined isolated fake-effects Wingman/pane/actions/one Summary test passes.
4. Heard/cancel/stale-page and known-target fences improved; supported-version compatibility and full gate prevent acceptance.
5. Focused checks pass, full boundary red, independent source verdict reject. Incomplete.
6. Play-installed actual Honda restrictions, delivered input, navigation and Summary request unperformed. Audible Summary remains separate owner work.

## Blocker, owner and executable continuation

**Holocene engineering owns the compatibility blocker.** The new shared page requires a bridge older installed apps do not have; telling the driver to update is fail-closed but not compatibility. Do not deploy it at the existing shared URL. Implement versioned page delivery preserving a compatible page for existing native clients and serving the strict protocol to capable clients. Verify old-host/current-page, new-host/old-page and new-host/new-page combinations, routing, cache, rollback and installed-client coverage. Never restore generic unheard confirmation to get a green test.

No worker remains queued or running. Resume from this branch/worktree after live ticket/holds/ownership read; do not replace it or duplicate Summary work. The coding worker must implement migration and obtain independent review. A source pass alone does not close this ticket; then use the hub's dry-run and real Play route and verify the installed Honda candidate without unsolicited car playback.

```sh
cd /home/delorenj/code/33GOD/holocene
px --workspace 33god --board 727a2b17-a1dd-46f6-b583-afa5a2d2cdae show HOLOC-145 --json
cd .worktrees/holoc-145-driving-navigation-local
export TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch
export ANDROID_HOME=/home/delorenj/Android/Sdk
git status --short
# Read this checkpoint and the final independent review, then delegate migration implementation.
# Existing focused fake-effects proof after building Pad into $TMPDIR/holoc145-final-pad-dist:
cd apps/auto
env PLAYWRIGHT_MODULE=/home/delorenj/code/gruvato/node_modules/.pnpm/playwright-core@1.63.0/node_modules/playwright-core/index.mjs \
 CHROMIUM_PATH=/home/delorenj/.local/bin/google-chrome \
 PAD_TEST_DIST="$TMPDIR/holoc145-final-pad-dist" \
 python3 tools/check_review_boundaries.py --navigation-join
```

Basis: `nothing-parked-only`, `belsky-doctrine`, `it-behaves-like-it-looks`. Preserving strict confirmation and old-client function outranks claiming a source-test pass as delivery. Shared main's unrelated binding/event/runtime changes were left untouched. Generated ignored Gradle/TypeScript outputs and scratch builds remain, not a whole-checkout cleanliness claim.
