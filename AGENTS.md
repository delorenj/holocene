# Holocene agent guide

## App overview

Holocene collects Bloodbank events and renders them through filters and read
projections. Bloodbank owns event distribution; Holocene is a sink for events
and publishes exactly four command types, each only on an explicit operator
click and each through `bb-emit`:

1. `bloodbank.audio.harvest.start` — the Transcripts tab's Harvest button
   (`POST /api/modules/transcripts/:id/harvest`).
2. `bloodbank.review.feedback.send` — the project walkthrough review's
   explicit **Send feedback** action (`POST
   /api/modules/projects/:project/revisions/:revision/feedback`). This is the
   HOLOC-70 exception agreed with BB-67: Holocene owns the durable review,
   immutable submission and outbox, and this one command producer; Bloodbank
   owns contract acceptance, gateway execution and final-answer publication.
   The Send handler freezes the canonical project id, the preserved revision
   and the exact command/routing identity before publication and reuses that
   identity across retries. Viewing, saving, closing and background refresh
   publish nothing.
3. `bloodbank.agent.invocation.cancel` — the **Stop** button on a running
   hermes-gateway turn (hub inspector: an agent's "Gateway turns" and the
   operator panel's "Running turns"), `POST
   /api/modules/agents/invocations/:invocationId/cancel`
   (`apps/api/src/invocation-control.ts`, HOLOC-21 under 33GOD I-15). The
   gateway owns the turn (BB-77): it stops it and answers with
   `agent.invocation.failed error_code=cancelled_by_operator` or
   `agent.invocation.cancel_rejected`, which the row reads back from the
   shared collection. The command id is `uuid5(NAMESPACE_URL,
   "bloodbank:agent.invocation.cancel:<invocation_id>")`, so a double click
   or retry is one stop. Only gateway-produced runs get the button; a finished
   or unknown run is refused locally (409/404) without publishing.
4. `bloodbank.project.device.enroll` — the Mobile Hub tab's explicit **Register** or
   **Replay enrollment** click (`POST /api/modules/mobile-deploy-hub/enrollments`).
   Holocene verifies the selected Android serial and model with the hub again,
   then publishes through `bb-emit --kind command --strict`. The hub owns ADB,
   Registry writes and confirmation. Holocene reads the hub's reply without
   acknowledging the WorkQueue message and joins it to the shared Bloodbank
   collection and hub Registry. Discovery, viewing and refresh publish nothing.

It never publishes domain events, and no other command producer may be added
without a further amendment here. An explicit operator assessment click is relayed
to the platform evaluation inspector; the inspector owns persistence, outbox and
publication. Holocene does not publish evaluation events.

Separately from those three Bloodbank commands, Holocene performs **one operator
action that is not a Bloodbank command** (Jarad, 2026-12-17): the Holocene Auto
Wingman tab's **Crank** button types the operator's own dictated,
read-back-confirmed words into a live crank pane. It goes through
`apps/api/src/wingman.ts` (`/api/wingman/*`, HOLOC-73 device bearer on every
route, routed only by `~/docker/core/traefik/traefik-data/dynamic/agent-pad-wingman.yml`).
`POST /api/wingman/crank/transcribe` issues a single-use attempt bound to the
pane, its process and the exact text. `POST /api/wingman/crank/send` types that
attempt once, through the crank-owned `zcrank-send --operator` (untagged, so it
counts as a human prompt). Nothing sends in the background; nothing under the
public `/upload/*` channel reaches a pane.

The Gateway tab's operator actions are not Bloodbank commands (Jarad,
2026-12-20). On an explicit click, `apps/api/src/gateway.ts` runs `tokies
strategy use|arm|sweep`; apply requires a signed-in identity and a matching,
unexpired single-use preview. Only one action runs at a time; nothing runs in
the background.

The pilot-owned harvest worker (`px harvest
worker`) consumes the harvest command and answers with
`bloodbank.audio.harvest.*` events, which the
Transcripts tab reads back from the shared collection as each row's
`harvest_job`; its review form is served through the `/harvest/review/*`
rewrite in `apps/web/next.config.mjs` (`HARVEST_WORKER_URL`). The Hooks screen is a view of the shared event
collection, not a client of the hook hub's HTTP API or receipt database.

Existing fleet and tooling surfaces also use API services and Redis-backed
stats. New event views must use the shared Bloodbank collection rather than
introducing another producer-specific feed.

## Operating model

Holocene is the 33GOD control-plane dashboard for a single operator. There is
no separate staging lane, no dev/prod handoff, and no second human user group
to protect with release ceremony.

## Production-first rule

Treat the live Holocene deployment as the only target. When you make an
accepted change, propagate it to the production services and verify that it is
served before you call the work done.

- Do not leave finished work only in a dev server.
- Do not describe a future deployment step as completion.
- Do not create separate dev/prod branching, config, or deployment machinery
  unless the user explicitly asks for it.
- Keep local dev servers for implementation and debugging only; they are
  temporary workbenches, not the deliverable.

## Serving path

The live frontend is the `holocene-web` service in the parent platform's
`../33god-platform/compose.yaml`, under Compose project `33god-platform`.
It serves `https://holocene.delo.sh` through Traefik and rebuilds the Next.js
app when the container starts. Verify container Compose labels before deploying;
the component-local `compose.yml` does not own the current live container.

The live API is the user systemd service `holocene-api.service`. It runs
`apps/api/dist/server.js` on port `4000`.

## Change workflow

Use this workflow for normal Holocene changes:

1. Make the smallest scoped change that satisfies the request.
2. Run the relevant checks from the repo root:

   ```bash
   pnpm --filter @holocene/api typecheck
   pnpm --filter @holocene/web typecheck
   ```

3. Commit and push `main`. That push is the deploy. When it touches
   `apps/**`, `packages/**` or the workspace files, the Deploy Web/API workflow
   (`.github/workflows/deploy-web.yml`, self-hosted runner) merges it into the live
   checkout, rebuilds and restarts `holocene-api.service` if API code changed,
   recreates `holocene-web` if web or shared code changed, and verifies both.
   Watch it until it finishes:

   ```bash
   gh run watch "$(gh run list -w deploy-web.yml -L1 --json databaseId -q '.[0].databaseId')" --exit-status
   ```

4. Do not restart anything by hand while that run is going. A second
   `--force-recreate` throws away the web build the run just started (the
   container reinstalls and runs `next build` on every start). It also lets the
   run's check pass against a container you are about to replace. That is what
   recreated `holocene-web` mid-test in HOLOC-24's round 1. Restart by hand
   only when the run failed, or for a change the workflow does not cover
   (`services/**`, the platform compose file):

   ```bash
   pnpm --filter @holocene/api build
   systemctl --user restart holocene-api.service
   curl -fsS http://127.0.0.1:4000/health
   docker compose -f ../33god-platform/compose.yaml -p 33god-platform up -d --no-deps --force-recreate holocene-web
   docker logs --tail 100 holocene-web   # wait for "Ready", after the build
   ```

5. Verify the public route. It sits behind Google sign-in, so a healthy answer
   is a `307` to accounts.google.com. A `404` from the edge means Traefik has
   no healthy `holocene-web` yet: the container is still installing and
   building after a recreate. Wait for its "Ready" log line and ask again.

   ```bash
   curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://holocene.delo.sh/
   ```

For frontend work, use a browser check against the live route when the change
is visual or interactive. For API-backed UI work, verify the relevant API route
and the rendered UI.

## Holocene Auto releases

Mobile app versions ship only through mobile-deploy-hub: `mise run deploy` (dry
run), then `mise run deploy --dry-run false`; never bump, tag, `gh release
create`, upload to TestFlight or install a release build by hand.

In this repo `mise run deploy` and `mise run ship` are the hub front doors for
Holocene Auto (`apps/auto`), and `.github/workflows/deploy.yml` is the hub's
dispatch-only caller. They never deploy the web app or API. Web/API deploys are
the main push above (`deploy-web.yml`), with `mise run deploy:web-api`,
`deploy:api` and `deploy:web` for the by-hand cases.

## Holocene Auto: nothing is parked-only

Core requirement (Jarad, 2026-12-07; pillar `nothing-parked-only` in `PILLARS.md`): **nothing in
Holocene Auto is locked behind a "parked-only" restriction.** For every feature there is a strategy of
speech, navigation, steering-wheel buttons, rotary keys and spoken feedback that lets the driver use it
safely while driving. This applies to the native app and to the Agent Pad and Wingman pages it hosts.

- Honour the car's UX restrictions by replacing the restricted modality, not by removing the feature:
  text becomes speech, typing becomes voice, a dialog becomes a spoken flow, a tap becomes a wheel key.
- A new feature, tab, setting or control is not done until it has a driving path, and its tests and
  evidence show that path in `PadMode.DRIVING` (Honda simulator with a Play-trusted install).
- Never write `if (driving) hide/skip/return` for a feature without the driving counterpart in the same
  change. Reviews reject a parked-only gate as a spec failure.
- Existing parked-only locks (Wingman tab and tab bar, Diagnostics, the RECORD_AUDIO prompt, page
  controls hidden in driving) are tracked in HOLOC-94.

## Repo hygiene

The working tree may contain user or runtime changes unrelated to the current
task. Do not revert unrelated files. If production propagation touches generated
artifacts such as build output or TypeScript cache files, mention that clearly
in the closeout.
