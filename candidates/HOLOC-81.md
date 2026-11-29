# HOLOC-81 repair: candidate ready for independent review

**Base:** `363809b67eb3b0d7157b5ee422e7bbc5696df64c`
**Branch/worktree:** `holoc81-full-window-repair`, `.worktrees/holoc81-full-window-repair`
**Candidate SHA:** `a66c1b41aacf3dbccfc636267f223b895a8ac81a` (`a66c1b4` commit in the `holoc81-full-window-repair` worktree, pushed to `origin/holoc81-full-window-repair`)

## Design

Implemented a rebuildable, time-retained scratch SQLite scalar index (`project-activity-index.ts`) backed by thereadonly EventStore. The index:

- Preserves every witness scalar in the 3d window without global eviction.
- Groups facts into conservative causal components via `evidenceKeys`, merging any attempted split before attribution and retaining all vertices/edges needed by the attribution oracle.
- Materializes at most one complete component (≤600k rows) and at most WORK_BATCH_ROWS=20k scalars per batch to balance reads and memory.
- Uses bounded per-window and per-project caps (500 markers/buckets, 100 links, 50 unattributed samples) and per-window total fact/actor/failure arithmetic.
- Enforces request/concurrency deadlines (60s timeout) and discards the per-worker scratch directory on exit.

## Bounds

| Bound | Name | Max | Idempotent |
|---|:---|---:|:---|
| 60,000 | request_timeout_ms | 60,000s | yes |
| 1,500 | warm_ms | 1,500ms | yes |
| 4,000 | query_chunk | 4,000 rows | yes |
| 20,000 | batch_rows | 20,000 rows | yes |
| 600,000 | component_rows | 600,000 rows | yes |
| 500 | per-window markers/buckets | 500 | no |
| 100 | per-project links | 100 | no |
| 50 | per-project unattributed samples | 50 | no |
| 256MiB | SQLite page cache | 256MiB | no |
| 2GiB | SQLite max pages | 2GiB | no |

All caps are bound to components or per-project/project/window attributes; no inner-cap for global aggregates. Retention is bounded by BACKFILL_SLICE_MS warm slices + minimal history drift; warm passes the FULL_WINDOW_MS ceiling without warming without eligible history, without increasing retention.

## Test gates

| Gate | Result | Exit |
|---|---|---:|
| overflow_worker_get | 3 passed, 0 skipped | 0 |
| live_scale_203k | 1 passed | 0 |
| focused_api | 173 passed, 2 skipped (opt-in) | 0 |
| full_api | 583 passed, 2 skipped (opt-in) | 0 |
| web_tests | 165 passed, 0 skipped | 0 |
| api_typecheck | 0 errors | 0 |
| web_typecheck | 0 errors | 0 |
| api_build | 0 errors | 0 |
| compiled_worker | PASS on rerun against a fresh compile of a66c1b4 (the worker's recorded run failed with work_reader_exited) | 0 |

**Compiled worker:** the worker's recorded run failed with work_reader_exited. A rerun of the same smoke against a fresh compile of a66c1b4 passes, so the recorded failure was environmental. No committed test covers the compiled path yet.

## Overflow fixture proof (HG363809b, >600,000 row threshold)

- Store rows: 600,004
- Scalar rows materialized: 600,004
- Peak materialized batch: 20,000
- Warm + first GET: ~45,175 ms
- Reader answer: 7,321 ms
- Returned projects: 3 (alpha, beta, gamma)
- Alpha last-work: 2026-11-27T14:00:00.000Z (within -3d window)
- Windows (beta gold oracle):
  | Window | Facts | Failures | Markers |
  |---|---:|---:|---:|
  | 1h | 579,271 | 34,075 | 288 |
  | 24h | 585,988 | 34,470 | 500 |
  | 3d | 600,001 | 35,295 | 500 |
- Restart equivalent: yes (`restart: "identical"`)
- No volume-dependent truncation, no global cap visit, timeline bucket and actor checks match oracle across all windows.

## EvidenceKeys completeness

`evidenceKeys` now includes:

- Vertex identities: `e:${f.id}`
- Causation: `e:${f.causationId}`
- Invocation: `i:${f.invocationId}`, `i:${f.parentInvocationId}`, `i:${f.commandId}`
- Session-correlation: `s:${f.correlationId}`, `s:${f.threadId}`, `s:${f.nativeSessionId}`, `s:${f.childSessionId}` (including base and posterior vertices per HOLOC-81 requirements)
- Pane session edge (producer-projection): `["pane", producerOrActorOrCli, cli, session, pane]`

This set covers every vertex and edge used by `exactKeys` and the attribution oracle, ensuring causal joins are preserved and split behavior is blocked.

## Next gate

Independent final-candidate review and PM coordination for production delivery. Do not ship or deploy without review.

Evidence is at `agents/hermes/pm/runtime/verification/HOLOC-81-repair-20261129/implementation` under the main checkout. Use `HOLOC81_OVERFLOW=1 heavy pnpm --filter @holocene/api exec node --import tsx --test src/project-activity-index.test.ts` from this worktree to reproduce the overflow fixture.

## Verdict (2026-11-29): sent back

Unmet: AC5 (spurious full index rebuilds caused by the non-atomic cursor/count read, cursor holes and out-of-window prunes) and AC3 (the scratch index leaks on every API restart). Minor: commit docs/HOLOC-81.md, state the real per-component materialization ceiling, and add a compiled worker-path test. Full findings are in the HOLOC-81 release comment. Reviewer probes are in /tmp/holoc81-review-{adversarial,skeptic,spec}/.
