# HOLOC-77 Phase B local candidate

This is the actual Next application integrated with the accepted A projection
and C hierarchy. The standalone API entrypoint below supplies **explicitly
synthetic, bounded in-memory sources**, not live project evidence. It imports
`createProjectActivity` and its actual GET routes, not operational `server.ts`.
No collectors, real database, PJangler executable, registry edits, Send,
annotation writes or publication are started by this harness. Do not deploy it.
Independent SPEC/QUALITY review and separately authorized authenticated live
verification remain required. No worker acceptance/board-close is implied.

## Boundaries and seams

- Recent projects uses A's complete three-day-work/open-Crank union. All rows
  use canonical IDs, native `projectHref` anchors, declared/default mode details,
  actual last-work timestamps, independent Crank inventory and dated sources.
- Successful HTTP responses with failed work/registry sources retain explicitly
  dated last-good membership/work, joined by ID with newly observed rows. Current
  mode and Crank claims are not silently inherited. Transport failures retain
  the last response with an unavailable warning; first-read failure is unavailable.
- Hierarchy uses the accepted C component unchanged, authoritative org-model and
  the new minimal `/api/modules/project-activity/registered` directory of **all**
  canonical projects (not merely Recent). Current agent focus/pad semantics and
  the separate Projects dependency map are retained.
- Existing canonical project home contains the bounded activity section above
  walkthroughs. Project/window identity guards prevent another resource's stale
  response appearing on route/window changes. Fact selection uses immutable IDs.
- Timeline markers use elapsed-time positions, not evenly spaced cards. Default
  24h, 1h/3d, labelled endpoints/midpoint/now, unknown hatching, explicitly
  observed quiet, explicit failure, separate neutral metadata, keyboard detail
  list, source/retention/cap details. Current connectivity never proves historical
  observation. No private bodies, transcript prose or raw errors are rendered.
- Agent-focus project-name/Open project and inherited/inactive project actions
  also use native canonical home anchors. A separately labelled Dependency map
  anchor retains the old project-focused map destination; agent focus URLs stay.
- Nearby hit targets are measured with ResizeObserver. Up to three neighbouring
  facts use non-overlapping vertical lanes at their exact timestamps; larger
  bursts become a failure-aware count marker at the time-range midpoint, with a
  proportional range line and a selectable full fact list. Clustering changes
  hit targets only, not timestamps, fixed axis, coverage or the all-facts list.
  Picker/selected identity uses immutable fact IDs across polling and resize.
- Existing catalog/revision/annotation/Send/access implementation is unchanged.
  The candidate's home fixture exercises a nonempty catalog and preserved revision
  link, not revision capture or Send. Existing signed proxy tests remain in the
  full web suite; the browser verifies missing-edge-identity refusal.

## Reproduce from this worktree

Use the isolated `holoc-77-project-activity` branch, not shared main. Record
`git rev-parse HEAD`, `git status --short` and `git branch --show-current` before
starting. Expected exact candidate SHA is in the parent checkpoint; don't infer
source identity from an earlier running adapter. Use existing local dependencies;
if missing, install only inside this worktree under separate network authority.
Shared package build outputs and Next `.next` remain worker-local ignored output.

```sh
pnpm --filter @holocene/org-model build
pnpm --filter @holocene/bloodbank-client build
pnpm --filter @holocene/api test
pnpm --filter @holocene/web test
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck
```

Stop any **owned** earlier candidate server before rebuilding. Use a non-login
`/bin/bash --noprofile --norc` child (unset `BASH_ENV`/`ENV` for it) for the commands
below rather than intentionally sourcing shell/mise directory hooks. This does
not sandbox the host terminal backend if it runs its own ambient hooks.
Do not start the
normal API. Both build and start require the loopback rewrites; setting only the
runtime environment can silently use the wrong API. Check the ports are unused;
do not kill another owner's listener.

```sh
ss -ltnp 'sport = :20477 or sport = :20478 or sport = :20479'
HOLOCENE_API_INTERNAL_URL=http://127.0.0.1:20477 \
HARVEST_WORKER_URL=http://127.0.0.1:20477 NEXT_TELEMETRY_DISABLED=1 \
  pnpm --filter @holocene/web build
```

After build, start the following in two foreground/managed terminals from this
worktree root. No live secret is needed: the random token is a throwaway signing
key used only for the existing proxy's synthetic identity hop. Do not print it or
reuse a live token. The API binds 127.0.0.1 only (default 20477); body limit 4KiB,
fixture history capped at 512, no operational writes. `HOLOC77_FIXTURE_PORT`
overrides its port; update *both* build/start routing environments if changed.

```sh
# Terminal A
HOLOC77_FIXTURE_ACK=local-synthetic-only \
  pnpm --filter @holocene/api exec node --import tsx src/project-activity-candidate.ts

# Terminal B
HOLOCENE_API_INTERNAL_URL=http://127.0.0.1:20477 \
HARVEST_WORKER_URL=http://127.0.0.1:20477 NEXT_TELEMETRY_DISABLED=1 \
HOLOCENE_INTERNAL_SIGNING_KEY="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')" \
  pnpm --filter @holocene/web exec next start --hostname 127.0.0.1 -p 20478
```

Before browser review, read the **Next-facing** provenance and actual routes:

```sh
curl -fsS http://127.0.0.1:20478/api/modules/fixture/provenance
curl -fsS http://127.0.0.1:20478/api/modules/project-activity
curl -fsS http://127.0.0.1:20478/api/modules/project-activity/registered
curl -fsS 'http://127.0.0.1:20478/api/modules/project-activity/alpha/timeline?window=24h'
```

Provenance reports startup SHA, startup dirty flag, Next BUILD_ID, source cwd,
API PID, synthetic clock and fault controls. Match SHA to the checkpoint and
`nextBuildId` to `apps/web/.next/BUILD_ID`; rebuild/start from clean candidate
source. BUILD_ID is a locator, not cryptographic proof of built sources. A loaded
API doesn't hot-reload: stop/restart **that owned workbench process** after source
changes. UI routes: `/?view=agents` (default Recent),
`/?view=agents&agents=hierarchy`, `/?view=agents&focus=director`,
`/?view=projects`, `/projects/alpha`, `/projects/crank-only`.

### Source/poll controls (synthetic adapter only)

`POST /api/modules/fixture/control` accepts JSON:

- `down`: any of `registry`, `crank`, `events`, `mode`, `org`, `catalog`,
  `activity` (whole activity HTTP transport 503). Omit or `[]` to recover.
- `reorder:true`: append a beta work fact; automatic polling reorders Recent
  without losing keyed DOM/focus or hierarchy/fact identity.
- `observedCoverage:true`: **synthetically** labels first 25% observed and rest
  unobserved, to verify quiet-vs-unknown rendering. This isn't live continuity.
- `burst:"coincident"|"near"|"dense"`: replace source rows with 4 equal-time,
  4 one-second-separated, or 500 one-second-separated alpha facts respectively.
  First immutable fact is an explicit failure, others completed. These go through
  the real adapter/GET, not browser interception. `reverseFacts:true` reverses
  source row order without changing IDs/timestamps. `reset:true` restores baseline.
- `reset:true`: reseed initial facts (does not rewind the clock).
- `advanceMs`: advance synthetic time, clamped to 6–600 seconds per control.
  Every request expires A's 5s snapshot cache. Browser polling is 5s foreground,
  20s hidden; manual Refresh is also available. New control requests replace the
  down/observedCoverage controls, so repeat them when combining changes.

```sh
curl -fsS http://127.0.0.1:20478/api/modules/fixture/control \
  -H 'content-type: application/json' -d '{"down":["events","crank"]}'
curl -fsS http://127.0.0.1:20478/api/modules/fixture/control \
  -H 'content-type: application/json' -d '{"reorder":true}'
```

All other non-GET operations are refused by the fixture. Never test real Send,
capture, annotation, publication or any operational endpoint with this harness.

### Hidden browser and regression harness

Use only a workspace-owned fresh Chrome, never host Chrome or an existing real
profile. Load `agent-workspace-linux`; orient/check permissions before launch.
`mcporter call --stdio 'agent-workspace-linux mcp --headless' mcp_permissions`
is the ad-hoc permission inspection. Default has no MCP security ceiling; hidden
display isolation is **not** filesystem/network sandboxing. The harness asserts
UI requests remain loopback GET-only. Synthetic control POSTs come from its Node
controller, not UI code. It supplies `reviewer@fixture.invalid` as the existing
proxy's test edge identity only in this fresh loopback browser.

Choose a new existing absolute scratch directory `E` under the active Hermes
profile (not `/tmp`), with no credentials. Example after permission inspection:

```sh
agent-workspace-linux workspace start --id holoc77-b-review --ack-hidden-workspace \
  --purpose 'HOLOC-77 B actual Next synthetic candidate review' --width 1440 --height 1000
agent-workspace-linux workspace launch --id holoc77-b-review --name b-browser \
  --cwd "$E" --env TMPDIR=. -- /opt/google/chrome/chrome \
  --user-data-dir="$E/chrome" --remote-debugging-address=127.0.0.1 \
  --remote-debugging-port=20479 --no-first-run --no-default-browser-check \
  --disable-background-networking --disable-component-update --disable-sync \
  --disable-extensions --ozone-platform=x11 http://127.0.0.1:20478/?view=agents
agent-workspace-linux workspace browser-targets --id holoc77-b-review --app b-browser
agent-workspace-linux workspace browser-snapshot --id holoc77-b-review --app b-browser
HOLOC77_EXPECT_SHA="$(git rev-parse HEAD)" node apps/web/app/activity/browser-check.mjs \
  http://127.0.0.1:20479 http://127.0.0.1:20478 "$E/browser"
```

The browser suite measures actual application DOM/geometry and native Ctrl/middle
new-page targets, keyboard navigation/focus, history, all windows at desktop/
390px/320px, failed markers, coverage gaps, selection through polls/outages,
all-project hierarchy/fit/inspector, dependency map, existing focus deep links,
reduced motion, day/night and catalog/source independence. It also runs
`repair-browser-checks.mjs` for native agent-focus anchors and equal/near/500-fact
failure picking at desktop/390/320 in all windows, hit-target rectangles,
keyboard, poll/reverse/outage identity. No browser response interception is used.
It writes local
screenshots, request list, startup provenance and results even on assertion
failure. Preserve failed runs separately; don't replace original reviewer reports.
The fixture's `quiet` project is absent from Recent but present in Hierarchy.

## Teardown (required)

Ctrl-C/terminate the two **owned** managed terminals; if a wrapper remains, use
`ss -ltnp` plus provenance PID/process cwd to identify only this candidate's child
before SIGTERM. Never kill by a broad name or production port. Then:

```sh
agent-workspace-linux workspace stop --id holoc77-b-review
ss -ltnp 'sport = :20477 or sport = :20478 or sport = :20479'
curl --max-time 2 -sS -o /dev/null http://127.0.0.1:20477/ # expect connection failure
curl --max-time 2 -sS -o /dev/null http://127.0.0.1:20478/ # expect connection failure
curl --max-time 2 -sS -o /dev/null http://127.0.0.1:20479/json/list # expect connection failure
```

Keep worktree/branch/commits/evidence for independent reviewers. No push, upload,
PR, merge, deploy, production restart, mode/schedule or board mutation is part of
this local checkpoint. Synthetic worker evidence is not independent review or
production acceptance.
