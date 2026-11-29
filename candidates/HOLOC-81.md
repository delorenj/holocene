# HOLOC-81 round 3 (fix pass 2): candidate ready for independent review

**Base:** `363809b67eb3b0d7157b5ee422e7bbc5696df64c`
**Branch/worktree:** `holoc81-full-window-repair`, `.worktrees/holoc81-full-window-repair`
**Candidate SHA:** `8676c67c977a4d2f40b608547bd9c99db274f54f` (pushed to `origin/holoc81-full-window-repair`; follows `a66c1b4`, the round 2 candidate that was sent back)

## What changed since a66c1b4

- **AC5, spurious rebuilds.** `WorkIndex.sync` no longer infers deletions from cursor arithmetic. It expires rows below the window start, then compares the source's retained work-type rows in `[low, high]` (one covering-index count, one snapshot) with the indexed rows in the same range. Appends racing the head read, cursor holes from redelivered duplicates and the hourly prune of telemetry older than three days leave that equality intact, so none of them rebuilds. A deletion inside the held range, or indexed rows above the source's newest cursor, still rebuilds. Background backfill steps now ask for the window ending now, not the last request's window. `WorkIndex.rebuilds` exposes the count. Overflow fixture warm-up fell from ~45 s to ~21 s.
- **AC3, scratch leak.** `registerProjectActivityRoutes` adds an `onClose` hook that calls the deps' `close`, which terminates the reader thread and removes every scratch directory the client created (so `app.close().then(process.exit)` in `server.ts` no longer orphans the index). Scratch directories carry `owner.json` (pid plus kernel start time); `defaultProjectActivityDeps` sweeps `holocene-work-*` directories at startup that no live process owns, including legacy directories with no owner file that are idle and not held open.
- **m1.** `docs/HOLOC-81.md` is committed (force-added; `/docs` is gitignored) with the reader bounds and the output-cap list.
- **m2.** The real memory ceiling is the largest connected component, up to 600,000 rows, not 20,000. Stated in the work and index comments and the doc; a shared-pane fixture (20,500 rows on one pane) asserts `materializedRows` equals the whole component.
- **m3.** `project-activity-compiled.test.ts` compiles the reader with the package tsconfig into a scratch outDir and drives the compiled `project-activity-worker.js` through the compiled client, then checks shutdown cleanup. `/tmp/h81smoke.mjs` against the real `apps/api/dist` also passes.

## Test gates

| Gate | Result |
|---|---|
| `pnpm --filter @holocene/api test` | 595 passed, 0 failed, 2 skipped (opt-in) |
| overflow fixture (`HOLOC81_OVERFLOW=1`, 600,004 rows, production worker, real GET) | pass, identical after restart |
| live-scale fixture (`HOLOC81_LIVE_SCALE=1`) | pass |
| `pnpm --filter @holocene/api typecheck` | 0 errors |
| `pnpm --filter @holocene/web typecheck` | 0 errors |
| `pnpm --filter @holocene/api build` + `/tmp/h81smoke.mjs` | pass (`facts:1`) |
| `git diff --check` | clean |

New regressions: holes and appends (no rebuild), a row committed between the cursor and count reads (no rebuild), out-of-window prune through `pruneEvents` (no rebuild, matches reference), a real in-window deletion (one rebuild, anchor not resurrected), deleting only the oldest rows (no rebuild), a non-work deletion (no rebuild), the owner-aware sweep, shutdown through `app.close()`, startup sweep plus close through the default deps, the compiled worker.

## Kept from round 2

AC1 (three-day window, old projects kept), AC2 (exact timelines; the randomized differential test is unchanged and green), AC4 (attribution under late arrivals, replay, restart) and AC6 are untouched in behavior.

## Next gate

Independent final-candidate review. Do not ship or deploy without review.
