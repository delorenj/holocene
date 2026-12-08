# HOLOC-90: landed, served and Honda simulator check (2026-12-05)

## Landing and reviews

- Candidate `6e823c7` (repair of `1679190`) fast-forwarded onto `main` and pushed.
- PM independent spec re-review: APPROVE (`holoc90-spec-rereview-6e823c.md`, 14:14 EST).
- PM independent quality re-review: APPROVE, no remaining actionable findings (`holoc90-quality-r2-review.md`).
  Both reports live in the holocene-pm profile scratch (`~/.hermes/profiles/holocene-pm/cache/scratch/`).

## Served Agent Pad

- `mise run pad:build` (nginx serves `apps/agent-pad/dist`): `https://agent-pad.delo.sh/` now serves
  `assets/index-wLk1d4eZ.js`, SHA-256 `299f45233b12b1a2c59866c3df25baf527172b7f60e160f99639124869c15372`.
- The reviewers built the same commit as `index-CDuxj9ap.js`. Same source, different toolchain: the main tree's
  `apps/agent-pad/node_modules` has vite 8.3.4, the review worktree's pnpm install has vite 8.4.1, and the
  bundler's interop helpers differ. To close that gap the reviewed browser suites were run against the served bytes
  (`PAD_TEST_DIST=apps/agent-pad/dist`): `tests/tile-stability.browser.mjs` 8/8 PASS and
  `tests/activity.browser.mjs` 10/10 PASS, including host cap under held touch, off-tile/empty-page release,
  removed touched tile, wheel with the button down and recording target retention.
- Later the same afternoon (14:35 EST) the live `dist` was rebuilt from the same `6e823c7` source with vite 8.4.1;
  since then the site serves `assets/index-CDuxj9ap.js`, byte-for-byte the reviewed build.
- `agent-pad-web` access log: the Honda WebView (`IVI-SYSTEM ... wv`) fetched `/assets/index-wLk1d4eZ.js` (200) at
  19:32:25Z after the app was relaunched.

## Honda simulator (emulator-5554, HOLOC_9_Honda_API33, user 10, Holocene Auto 0.2.15 from the hub, parked)

No native change; the installed app hosts the served pad.

Tap right after live reorders: eight trials, each "← All agents", wait 2.5 s, screenshot, tap a first-row slot.
The agent the app requested is the `agentId` of `GET /v1/pad-digest` captured on the pad-digest hop (tcpdump, port
8769). The live roster reordered between every trial (`honda-tap-after-reorder-montage.png`).

| Trial | Slot | Tile under the finger | Requested agentId |
|---|---|---|---|
| 1 | 1 | Mobile-Deploy-Hub | mobile-deploy-hub-pm |
| 2 | 4 | 33god Art-Director | 33god-art-director |
| 3 | 5 | Lost-Things-Forge | lost-things-forge-pm |
| 4 | 2 | Lost-Things-Forge (moved from slot 5) | lost-things-forge-pm |
| 5 | 3 | 33god Art-Director | 33god-art-director |
| 6 | 1 | Mobile-Deploy-Hub | mobile-deploy-hub-pm |
| 7 | 5 | Tolt | tolt-pm |
| 8 | 4 | Green-In-Between | green-in-between-pm |

8/8 match. A first tap on Holocene opened its focus view and requested `holocene-pm` (`honda-focus-holocene.png`).

Held touch (`input motionevent DOWN` on slot 3, 9.5 s, then UP; `honda-held-touch-montage.png`): the first row stayed
identical for the whole hold while 7 agents were thinking. After release the order resumed without reload (Mobile-Deploy-Hub
first, Green-In-Between moved to row 2; `honda-after-release.png`).

Observation, not a regression: on the Android WebView a press longer than the system long-press timeout ends without a
`click`, so the 9.5 s hold selected nothing (no digest request) and the previous selection stayed. Selection has always
been click-driven; that is unchanged here, and nothing wrong was selected.

Not exercised on the simulator: driving mode. This simulator build is a sideload ("SIDELOAD: blocked while driving"),
so the driving cap was covered by the browser suites against the served bytes above, not by the Honda.
