
- source_spec: `_bmad-output/implementation-artifacts/spec-holoc-24-candybar-surface.md`
  summary: Build the rest of HOLOC-24 on the Candybar tab: the live Schedule view over SSE, skip one/skip rest of day, noise add/remove, and create from Definitions.
  evidence: The user asked only to show active and inactive candybars; the slice shipped is the read-only Definitions list.
  status: mostly done, checked 2026-11-28. The live Schedule view over SSE, skip one fire, skip rest of day and noise add/remove all shipped in HOLOC-24's later slices (fire-actions.ts, schedule-stream.ts, bf3eb22 and 7be6c3e). Only create-from-Definitions is left; it is tracked in the create/edit item below.
- source_spec: `_bmad-output/implementation-artifacts/spec-holoc-24-candybar-surface.md`
  summary: Flag a last run with `result: null` as stuck when it has been "running" far longer than its runner timeout.
  evidence: maybe-false, would be medium: a claim row whose executor died reads "running" forever and hides from the failing count; no stuck claim exists live on 2026-11-03, so it is unverified. A row older than its timeout_s in /candybars/{id}/invocations would prove it.
  status: checked 2026-11-28, not seen. Across the 50 newest invocations of all 163 live candybars, nothing has been unfinished for 6 h or more. The one running row (restic-dbdumps, about 3 h) matches its usual runtime. Keep this deferred until a stuck row shows up.
  status: done 2026-11-28, proven with fixtures rather than a live stuck row. A running last run is stuck when it is past its runner's kill-after plus 15 min. The kill-after is read from GET /candybars/{id}/runner, for running rows only, and kept for 60 s: hermes is timeout_s (default 3600) + 60 s, n8n is timeout_s (default 3600) + 30 s, and exec counts only when it sets timeout_s. A `retry-on-abandon` candybar gets 1 h more, because a redelivered re-run keeps the first startedAt (CAND-57). The extra hour was dropped 2027-01-01: a resumed run now restarts startedAt. With no kill-after (systemd, a bare entrypoint, exec without timeout_s, or an unreadable runner), the bound is 3× the longest of the last 30 finished runs, never under 6 h, or 24 h when none finished. A stuck run counts as failing (Failing view, counts.failing, Fix, never hidden as noise) and shows "stuck" with the reason. counts.stuck names how many. The Schedule tab cannot see one: it only knows runs that start while it is open. Tests: apps/api/src/candybar-stuck.test.ts and candybar-model.test.ts. A dry run of the new read against live Candybar flagged nothing.
- source_spec: `_bmad-output/implementation-artifacts/spec-holoc-24-candybar-surface.md`
  summary: Show a date for weekly and monthly candybars' next fire instead of "after 24h".
  evidence: Six live candybars fire less than daily; the 25 h window cannot reach them, and a longer window would need many more /schedule slices.
  status: done 2027-01-01. Candybar now puts a skip-aware nextFire on each GET /candybars row (CAND-56); the page shows it however far out it is, and Holocene no longer reads the 25 h window for it.
- source_spec: `_bmad-output/implementation-artifacts/spec-holoc-24-candybar-live-schedule.md`
  summary: Add the Schedule tab's write actions from the HOLOC-24 brief (skip one fire, skip rest of day, noise add/remove), which need a Holocene write path to Candybar.
  evidence: The live view shipped read-only; Holocene has no write route to Candybar yet and every skip still goes through `candybar skip`.
  status: done (HOLOC-24 row-actions slice, bf3eb22 and 7be6c3e, 2026-11-03/04). Each Schedule row offers Skip and Skip rest of day for an upcoming fire, and Mark/Unmark noise for any fire, through POST /api/modules/candybar/:id/{skip,skip-rest-of-day,noise}. Confirmed in the source on 2026-11-28; this entry had gone stale.
- source_spec: `_bmad-output/implementation-artifacts/spec-holoc-24-candybar-live-schedule.md`
  summary: Opening a candybar from a Schedule row should scroll its Definitions row into view.
  evidence: The row opens, but in a long Active list it can sit below the fold.
  status: done 2026-11-28. The row scrolls to the top of the view and takes focus. When the current view, the noise filter or the search would hide it, Definitions switches to a view that lists it (revealPatch). A ?tab=definitions&open=<id> link scrolls to its row too.
- source_spec: `_bmad-output/implementation-artifacts/spec-holoc-24-candybar-row-actions.md`
  summary: Create a candybar from Definitions, and edit its schedule or runner, through the Holocene write path.
  evidence: The row actions cover skip, noise, enable, archive and the steward; registering and editing stay with `candybar register` and `candybar edit`.
  status: unblocked on the Candybar side, checked 2026-11-28. POST /candybars and PATCH /candybars/{id} exist, and Candybar's README expects edits made directly in Holocene or the API (a saved authoritative manifest can replace them, and a new registration starts paused). Not started: it is a new operator feature with no ticket, so it needs the PM to accept one first.
- source_spec: `_bmad-output/implementation-artifacts/spec-holoc-24-candybar-row-actions.md`
  summary: Show the steward's queued, running and finished task transitions live instead of on the 15 s list poll.
  evidence: Task state comes from `GET /steward/tasks` per list refresh (10 s cache); Candybar publishes `bloodbank.cron.steward.task.*` facts that a stream could relay.
  status: done 2026-11-28. GET /api/modules/candybar/tasks/stream relays `bloodbank.cron.steward_task.*` (the real type prefix) from Holocene's shared event collection as SSE `task` frames with cursor ids, so a reconnect resumes with Last-Event-ID. A new fact drops the cached tasks and profiles, and the page re-reads the list at once (task-stream.ts). The 15 s poll stays as the fallback.
- source_spec: `_bmad-output/implementation-artifacts/spec-holoc-24-candybar-row-actions.md`
  summary: Let the operator override a candybar's project (`PUT /candybars/{id}/profile` with `method: "manual"`) from the panel.
  evidence: The contract allows a manual project; Holocene only displays the steward's choice.
  status: done 2026-11-28. The panel's Project row is now a picker over the canonical PJangler projects (GET /api/modules/projects). POST /api/modules/candybar/:id/project resolves the id against the registry and writes method "manual"; null clears it. The steward keeps a manual project when it enriches again (candybar steward/worker.py).
- source_spec: `_bmad-output/implementation-artifacts/spec-holoc-24-candybar-row-actions.md`
  summary: Verify the write proxies and the profile/task panels against the real Candybar steward routes.
  evidence: When this slice shipped, https://candybar.delo.sh answered 404 for `/profiles` and `/steward/tasks`; the routes were tested against contract fakes and a local fake Candybar only.
  status: done 2026-11-03 (round 1). Verified live: profiles, tasks, archive, unarchive, enable, noise and skip through the UI. The steward POST (Enrich/Evaluate/Fix) is left to the integrator's live run.
- source_spec: `_bmad-output/implementation-artifacts/spec-holoc-24-candybar-row-actions.md`
  summary: Offer Cancel for a queued or running steward task (`POST /steward/tasks/{taskId}/cancel`, contract v1.1) beside the "queued 5m: is candybar-steward running?" hint.
  evidence: The route landed in candybar d1b3796 during round 1. Holocene only says the steward may be down, and the way out is still `candybar steward cancel <task-id>`.
  status: done (HOLOC-24 round 2, N2): the Cancel button and the /api/modules/candybar/tasks/:taskId/cancel proxy.
- source_spec: `_bmad-output/implementation-artifacts/spec-holoc-24-candybar-row-actions.md`
  summary: Read active tasks with `GET /steward/tasks?active=1` as well as the newest 200, so an old stuck task still holds its button.
  evidence: maybe-false, would be low. The list reads `?limit=200` across all candybars, so a queued task older than the 200 newest would not show. Candybar's startup reaper now fails expired queued tasks, which makes this unlikely.
  status: done 2026-11-28. Each list refresh reads `?limit=200` and `?active=1&limit=200` together and adds any active task the newest read missed (once, by id). A failed active read leaves the newest list as it was, with no warning.
- source_spec: `_bmad-output/implementation-artifacts/spec-holoc-24-candybar-row-actions.md`
  summary: Run the impeccable detector as a URL scan of the live Candybar tab at 1440 and 390.
  evidence: The file scan of every changed web file returns []. The URL scan needs puppeteer, which is not installed for the skill's scripts.
  status: done 2026-11-28. Scanned Schedule and Definitions at 1440 and 390 against the live holocene-web container, with puppeteer in a scratch copy of the detector. Two traps: Chrome needs `CI=1` (no unprivileged user namespaces here), and the CLI waits for networkidle0, which never comes while the page holds its SSE streams, so it times out and still prints `[]`. Run `detectUrl` with `waitUntil: "networkidle2"`. Fixed: chips and state badges 10.5px to the 11px floor, phone-width fire names wrap instead of truncating (139 rows), and the Candybar note, hub error line and every module's footer prose stop at 80ch. Left as design intent: the cream page, 11.5px mono meta text, and the segmented tab groups flagged for flush children. The rescan after deploy still lists line-length on those 80ch blocks: the rule assumes 0.5em per character, which overcounts monospace (about 101 estimated for 80 real). It also flags the hub statement, which is capped at 110ch on purpose.
- source_spec: `_bmad-output/implementation-artifacts/spec-holoc-24-candybar-row-actions.md`
  summary: Find what recreates holocene-web outside a deploy. It was recreated twice during round 1's live pass, the IP moved between 172.19.0.91 and .96, and an in-flight Enable was cut.
  evidence: `docker inspect` showed holocene-web created 23:03:52 EST, mid-run, with no recreate from this session. The cut request left deploy-smoke-exec unarchived but disabled until it was re-enabled through the UI. Docker events did not name the actor.
  status: found 2026-11-28. The actor is the Deploy Web/API workflow (.github/workflows/deploy-web.yml, formerly deploy.yml). Every push to main that touches apps/** recreates holocene-web on the self-hosted runner, and round 1's own pushes (b9e487f 22:56, 1cd8e60 23:02) started the 23:03:52 recreate. The same race happened again on 2026-11-28: the push of 0fe4b7e recreated the container while a manual recreate was running. AGENTS.md "Change workflow" now says the push is the deploy. Watch it with gh run watch, and restart by hand only when the run failed or the change falls outside what the workflow covers.
- source_spec: `evidence/holoc-95/honda-driving-check-v0.2.17.md`
  summary: Wingman on the Honda simulator could not read the saved focus on 0.2.17 (N8). Boot `reconnect` returned `unavailable`, and the record action was missing, so the F-Q3 Wingman capture and page-initiated Cancel cue could not be checked on the device.
  evidence: The sim spoke "Cannot read your saved focus. Retry reconnect; no new session was created." (`sim-0.2.17/say-lines.txt`, private:1). `/api/session-focus` through agent-pad.delo.sh answers 401 without the device secret, so the service is up. Round 4 changed only the cancel grace in `wingman.tsx`, and the `wingman` and `holoc95-native fq3cancel` browser suites pass on the served build. Next step: capture the Wingman request on the sim with device auth (status code and the stored session id), fix the cause, then run the F-Q3 device check.
  status: open
- source_spec: `evidence/holoc-95/parent-review-b893244.md`
  summary: HOLOC-95 round-4.2 review nits R4-2-N1 to N3, plus the on-device gaps from the 0.2.17 Honda run.
  evidence: The nits are R4-2-N1 (a Replay clip that fails after `playing` gets no spoken cue), R4-2-N2 (a stalled render is spoken only after 35 s) and R4-2-N3 (a `SpeechHost.heardCallbacks` entry is never removed when a cue is refused or expires). Still unproven on the device: the SR-3 repair notice (a release build has no `run-as`), R3 during a call, the SR-2 page-route attribution and the N4 play branch. Each has executable regression coverage, and none has failed.
  status: open
