# HOLOC-81: full-window work reader

The project activity views read the whole three-day window of work events, not a
capped slice of the newest ones. A reader thread keeps a rebuildable scalar index
on scratch disk, attributes complete causal components from it, and folds them
into exact per-project counters. Nothing in the answer depends on how much
unrelated traffic the bus carried.

## Index

The worker opens the shared EventStore read-only and copies only the
project-evidence scalar allowlist (`toWorkFact`) into a SQLite file under the temp
dir. It stores no envelopes, bodies or project declarations, writes nothing to the
source store and publishes nothing.

Facts are grouped into conservative causal components by every relationship the
attribution model can use: event cause, invocation, parent invocation and command
ids, native, correlation, thread and child session ids, and producer-scoped pane
sessions. An extra connection is allowed; splitting a usable edge is not. A late
arrival can merge two earlier components, and the next answer reattributes them.
Redelivery is idempotent in the source store, so it cannot duplicate work.

### Keeping the index true to the source

The index holds every work-type row of the source with `low <= cursor <= high`.
`sync` keeps that statement true in three steps.

1. Roll the window forward. Rows and anchor keys below the window start are
   deleted from the index. This is what the hourly retention prune of telemetry
   older than three days looks like from the reader, and it is not a rebuild.
   The window start is the cursor of the first retained row at or after the window
   start time (`EventStore.windowStartCursor`), not the binary-search result, which
   can land on a hole left by a pruned row. Expiring up to a hole would keep
   pruned rows just above it in the index but not in the count, and the mismatch
   would read as an in-window deletion and force a rebuild.
2. Compare the retained set with the held set. One statement counts the source's
   work-type rows in `[low, high]` (a covering-index range scan, one snapshot) and
   compares it with the index's row count for the same range. Appends land above
   `high`, and cursor holes (a redelivered duplicate still consumes an
   AUTOINCREMENT value) hold no row, so neither moves the count. Other event types
   are not counted.
3. Rebuild only when the counts differ, meaning a row inside the held range was
   deleted or replaced, or when indexed rows sit above the source's newest cursor.
   The rebuild reads the retained source again, so a pruned anchor is never
   resurrected. Deleting only the oldest rows moves the window start and expires
   them from the index instead; the result equals a rebuild.

`WorkIndex.rebuilds` counts rebuilds; a healthy collection never adds to it.
Background backfill steps ask for the window ending now, not the window of the
last request, so a retention edge does not look like a deletion mid-warm-up.

## Memory ceiling

Independent components are batched at 20,000 materialized scalar rows. A single
connected component is never split, so it is materialized whole: one long-lived
zellij pane or one invocation tree shares an evidence key across all of its rows
and becomes one component. The real peak is therefore the larger of 20,000 and
the largest component, bounded by 600,000 rows (`MAX_COMPONENT_ROWS`). A component
over the bound fails the source (`work_component_limit`, reported as the event
source being down); it never truncates and never returns a partial aggregate.
`coverage.reader.materializedRows` reports the peak of each answer. The shared-pane
fixture in `project-activity-index.test.ts` pins this at 20,500 rows.

## Bounds and output caps

Reader bounds:

| Bound | Value |
|---|---|
| Source query | 4,000 cursors, at most 4,000 scalar rows (`WORK_QUERY_CHUNK`) |
| Backward and forward catch-up per request | 1,500 ms plus the current chunk |
| Materialized batch of independent components | 20,000 rows (`WORK_BATCH_ROWS`) |
| One connected component | 600,000 rows (`MAX_COMPONENT_ROWS`) |
| Answer execution, client timeout | 60 s, then the thread is terminated and rebuilt on the next request |
| Scratch SQLite | 2 GiB page limit (524,288 4-KiB pages), 4 MiB page cache, file-backed temp storage |
| Workers and in-flight snapshots | one each |

Disk exhaustion or a timeout is a source failure, never an empty healthy answer.

Output caps (per project unless noted; totals stay exact when detail is sampled):

| Cap | Value |
|---|---|
| Timeline markers per window (1h, 24h, 3d) | 500 (`TIMELINE_WORK_CAP`) |
| Nonempty axis buckets per window | 500 |
| Board links per project | 100 (`WORK_LINK_CAP`) |
| Unattributed samples, whole answer | 50 (`UNATTRIBUTED_SAMPLE_CAP`) |
| Unattributed samples listed in the project list payload | 10 |
| Timeline metadata entries | 200 (`TIMELINE_METADATA_CAP`) |
| Last Crank runs read per binding | 20 (`MAX_LAST_RUNS`) |

Actor counters are scalar totals per observed actor, not raw detail.

## Scratch directory lifecycle

The index is scratch, not a system of record.

- Every `holocene-work-*` directory holds an `owner.json` with the owning pid and
  its kernel start time (`project-activity-scratch.ts`).
- Shutdown: `registerProjectActivityRoutes` adds an `onClose` hook that calls the
  deps' `close`, which terminates the reader thread and removes every scratch
  directory the client created. `server.ts` ends with
  `app.close().then(() => process.exit(0))`, so without this hook the worker's exit
  handler never ran and each deploy left 180-600 MB behind.
- Startup: `defaultProjectActivityDeps` sweeps `holocene-work-*` directories whose
  owner is gone or whose pid was recycled. A directory without `owner.json` (left
  by an earlier build) is removed once it is older than 60 s and no process has a
  file in it open.
- A worker exit or timeout removes that worker's directory.

## Restart and coverage

A restart replays the retained source rows and reports warm-up honestly. Historical
coverage stays unobserved unless continuity was proven: recorded gaps, per-type
retention, disconnection, unknown backlog, staleness and sampling remain distinct,
and a connected collector with an uncapped aggregate is not evidence of observed
quiet.

## Tests and reproduction

```sh
pnpm --filter @holocene/api test
pnpm --filter @holocene/api exec node --import tsx --test src/project-activity-index.test.ts
HOLOC81_OVERFLOW=1 heavy pnpm --filter @holocene/api exec node --import tsx --test src/project-activity-index.test.ts
```

- `project-activity-index.test.ts`: component attribution against the uncapped reference,
  late merges, retention, the opt-in 600k overflow fixture over a file store and
  the production worker, sync regressions (holes, appends racing the head read,
  out-of-window prune, real deletion rebuilds, non-work deletion) and the
  shared-pane ceiling.
- `project-activity-scratch.test.ts`: the owner-aware sweep, shutdown cleanup
  through `app.close()`, and startup sweep plus close through the default deps.
- `project-activity-compiled.test.ts`: compiles the reader with the package's
  tsconfig and drives the compiled `project-activity-worker.js` through the
  compiled client.
