---
id: SPEC-agents-project-activity
companions:
  - acceptance.md
  - brownfield.md
sources: []
---

# Activity-first Agents and project timelines

## Why

Jarad cannot use the Agents org chart to tell which projects are moving. Lead with recently active projects and their modes, then let him open a project and see bursts and gaps over time. Keep the organizational structure useful without requiring him to arrange nodes.

## Capabilities

- **CAP-1**
  - **intent:** See every project with an open Crank session and every recently acted-on project, including work by a director without a bound repository.
  - **success:** One canonical row per project includes both independently observed sources; actual work recency orders the list, and missing attribution or source failures are explicit.
- **CAP-2**
  - **intent:** Read each project's lifecycle mode at a glance.
  - **success:** Committed develop, launch, polish and live modes render correctly; legacy steady and confirmed absence mean Develop/default; invalid or unreadable declarations say Unavailable.
- **CAP-3**
  - **intent:** Use recent projects as the primary Agents view and open a selected project's details.
  - **success:** The default view leads with project name, mode, last activity and open-Crank state; a project link opens the existing canonical project home.
- **CAP-4**
  - **intent:** Understand a project's recent progress and quiet stretches from its detail page.
  - **success:** A high-level rollup and horizontal, time-proportional timeline show activity, quiet, missing coverage and explicit failures distinctly, while walkthroughs and reviews still work.
- **CAP-5**
  - **intent:** Inspect the operator → departments → projects structure without arranging it.
  - **success:** The secondary hierarchy fits the full tree at the root, fits a selected node and all descendants, and exposes an always-reachable Fit all shortcut.

## Constraints

- Canonical PJangler project identity and `/projects/<encoded canonical id>` remain the single project-home contract. No alias guessing, duplicate project database, producer-specific event feed or new command publication.
- Project history belongs to the project at the time of each fact, not the actor's current repository or the session's latest working directory. An open Crank tab, idle check or registry refresh is not proof of recent work.
- Source age, bounded query coverage and outages remain visible. Silence alone is neither failure nor proof of healthy observation.
- PM coordinates; Krebs alone dispatches implementation. One worker owns each ticket. Independent spec and quality review must precede acceptance.
- This request permits local implementation and tests only: no push, upload, deploy, restart, mode edit, live-system mutation or new schedule. Accepted product delivery ultimately requires the existing production procedure and authenticated live verification; until then keep an honest local checkpoint, not Done.

## Non-goals

- New agent controls, drag-layout customization, lifecycle controls, synthetic activity, automatic stall alarms, new data producers, billing/Live-operations expansion or unlimited historical retention.
- Fixing Hindsight authentication or changing held neighboring tickets.

## Success signal

Jarad opens Agents, immediately finds the projects with real recent work or a live Crank session and their modes, opens a project to see work followed by a visible gap, and can explore any organizational branch or recover the whole tree in one click. Production acceptance requires an authenticated demonstration of those interactions, not an API response or login redirect alone.

## Assumptions

- Reversible initial defaults: recent work covers 3 days, plus every confirmed open Crank project regardless of last work; offer 1h, 24h and 3d timeline windows with 24h default.
- Last actual work sorts newest first, unknown timestamps last, then canonical project id. Crank presence is a separate badge, never a fabricated timestamp.
- Reuse authoritative reporting relationships for department grouping; label missing relationships explicitly rather than inventing departments from repository paths.
