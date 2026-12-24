# HOLOC-143 Summary integration checkpoint

Pillars: `belsky-doctrine`, `nothing-parked-only`, Dogfood the Platform. The neighboring level is every Wingman Summary button for every pane/project, through one page controller and one governed Summary authority channel.

## Source result at this checkpoint

The Pad Summary button delegates to `WingmanSummary` for all pane keys. The controller displays valid text before considering audio, keeps it on missing/denied/failed audio, requires `summary/` generation keys, fences cancelled/replaced offers and same-key callbacks, and only reports a read after matching asynchronous `started` then `ended`. It does not use local TTS for substantive Summary text. Its positive lifecycle tests use fake effects and are controller tests only.

The API sends the entire displayed text to the configured Grolf Vox voice. It does not silently truncate at 450 characters or substitute an unconfigured stock voice. Auth, render, metadata, download and body waits share the remaining 85-second response target after pane resolution and text generation; a late stage cannot change the returned text/audio decision or initiate the next stage. The API identifies a Vox render as `rendered_admission_unavailable` and returns **no generation**. A real API injection is passed to the real Pad controller in `wingman.test.ts`: text survives and no reply bridge call occurs.

The private producer `services/inbox-watcher/wingman_summary.py` publishes only through `SummaryProducer.prepare/publish` on channel `summary`. Its existing `test_wingman_summary.py` exercises private transport, full narration equality, source revision, cancellation, expiry and withdrawal. This checkpoint neither installs it nor fabricates a generation for API output. The compiled current native bridge has `playReply` for `replies`; it lacks a Summary clip bridge. The JVM fixture verifies unpublished Summary metadata is refused by the real native reply controller/queue and verifies that the page retains text without a publication. No fixture here proves audible Summary success.

## Required composition owned by the other lanes

1. **HOLOC-144 native authority/transport owner:** independently review and land the v2 private Summary snapshot decoder, expiry/currentness, journal and reservation changes. Its branch is not an accepted dependency at this checkpoint. Preserve the `summary` channel and reject stale/withdrawn/same-key replaced generations before queueing and again before playback.
2. **HOLOC-142 native integration owner:** after 144 lands, compose the genuine Summary bridge, callbacks and cancellation into native admission, queue and player. `playSummaryClip(id, b64, ext, generation)`, `__hnSummaryPlayback(id, phase, detail)` and `stopSummaryClip()` are only proposals in this checkpoint, not an agreed or compiled contract. Reconcile them before integration. Cross-document, generation and attempt identity is a required gate: independent review reproduced old key-only `started`/`ended` callbacks marking a same-key replacement document as read. The window-lifetime key set is insufficient. Correct the real native/page boundary and prove full document replacement, remount, same-key generations, late cancel and terminal callbacks before enablement. Do not route Summary through `playReply` or classify it as REPLY. The compiled JVM bridge test must assert the actual signature and exercise matching started/ended, queued and playing holds, call/mic preemption, expiry and withdrawal with fake effects.
3. **HOLOC-143 continuation after its native prerequisites land:** connect the existing governed `SummaryProducer` to the Wingman API at the captured pane/source revision and full narration boundary. Publish to the private Summary fixture transport; return exact owner-issued generation and bytes only while current. On denial or timeout retain text with an audio-specific status. This API integration and the joined positive producer -> API -> compiled native fixture remain this ticket's unfinished source work, not a prerequisite delegated back to its own parent. HOLOC-140 coordinates acceptance and HOLOC-139 owns reserved runtime deployment/release. A render is never an authority grant; an API mock plus a native mock is insufficient.

## Runtime prerequisite handoff, no provisioning performed here

- **Credentials:** the runtime owner verifies the API's `WINGMAN_LLM_KEY_REF` and Vox auth reference resolve through the machine `op` router (Bitwarden DeLoSecrets is the human source), plus the native private transport bearer. Only names/reference reach logs or reports. This source fixture uses fake credentials and no provider request.
- **Permissions and enrollment:** the Android owner verifies device bearer enrollment for `/api/wingman/*`, native private transport access and `RECORD_AUDIO` consent for the Crank/mic path. The Summary tests run without a microphone or speaker. Do not create or rotate an enrollment from this branch.
- **Journal:** the native enrollment owner explicitly provisions the private withdrawal journal with the matching route/enrollment through the authorized native enrollment flow. `AutoWithdrawalFileStore` must fail closed when the journal is absent or corrupt; do not initialize it during a Summary request. The producer authority database and transport must have the same current route/enrollment before acceptance.
- **Release:** HOLOC-139 owns deployment and mobile release through mobile-deploy-hub after independent review and composition. This branch is source-only. Fixtures do not establish live speech or physical driving acceptance.

## Verified checkpoint and recovery

The preserved source candidate is `9b48ea91596ad575ab3e95b5f4a41d000d25ac80`, based on `5267ee582015ecd05b889df7b8390a6fbdad308f`, on remote branch `holoc-143-summary-integration`. The worktree is `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-143-summary-integration`. Original HOLOC-139 source remains preserved separately. Changed paths are the Pad controller, CrankGrid and its tests/probe; Wingman API and tests; Android test build configuration and `WingmanSummaryContractTest`; this handoff.

Independent reviewer `sa-0-f8d2656d` accepted the exact source only as an inert partial checkpoint, not ticket completion or enablement. Its private tests passed Pad 224, Wingman API 26, producer 19 and Pad typecheck; it reproduced the cross-document stale-callback defect described above. The supervisor separately ran API/web/Pad typechecks and diff checks successfully, inspected all changed paths, and verified the source commit and branch from origin. Worker full Android XML reports 45 suites, 374 tests, zero failures/errors/skips, including three Summary contract tests; the worker's Android run exited successfully. The supervisor inspected those reports, not an independent rerun of Gradle. Worker Pad build also passed. No test proves positive governed Summary-to-native interoperability. Source checks use fake bytes/effects, not actual synthesis or audio playback.

Local supplemental reports: `runtime/holoc-143-implementation.md`, `runtime/holoc-143-independent-review.md` and `runtime/holoc-143-supervision.md`. This remote handoff preserves the essential evidence even if those local reports are unavailable. No main landing, deployment, release, runtime provisioning or restored-speech claim. A main push touching API would trigger deployment, so retain this incomplete checkpoint rather than treating source-landing authority as permission to bypass the parent runtime boundary.

Resume after HOLOC-142's genuine native composition and its HOLOC-144 prerequisite are reviewed and landed: re-read HOLOC-143, HOLOC-142 and HOLOC-144 live with the owning board binding; verify their actual source, then merge current main into this retained worktree (never reset or replace the checkpoint), reconcile the actual bridge/attempt identity, implement the remaining producer/API composition here, and run the joined private positive/negative fixtures and checks below. Obtain independent review before source landing. Native and API composition is engineering-owned; no owner sign-off is requested.

```sh
cd /home/delorenj/code/33GOD/holocene
px --workspace 33god --board 727a2b17-a1dd-46f6-b583-afa5a2d2cdae show HOLOC-143 --json
git fetch origin
cd .worktrees/holoc-143-summary-integration
git status --short
git log --oneline origin/main..HEAD
# Only after verifying upstream completion and a clean owned tree:
git pull --no-rebase origin main
```

Visual assessment identified a visible change; no capture of the authenticated native Summary state is available because this candidate is not deployed. A login or unsupported-host screenshot is not substituted. Capture is not the blocker.

## Reproducible source checks

From the repository root, with existing workspace dependencies available:

```sh
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck
pnpm --filter @holocene/api exec node --import tsx --test src/wingman.test.ts
pnpm --dir apps/agent-pad exec tsc --noEmit
pnpm --dir apps/agent-pad test
pnpm --dir apps/agent-pad exec vite build --configLoader runner --outDir /tmp/holoc143-pad-build
(cd services/inbox-watcher && bwrap --unshare-net --ro-bind / / --dev-bind /dev /dev --tmpfs /tmp --dir /tmp/holoc143-home --setenv HOME /tmp/holoc143-home --setenv XDG_CONFIG_HOME /tmp/holoc143-home/config --setenv XDG_CACHE_HOME /tmp/holoc143-home/cache --setenv TMPDIR /tmp python3 -m unittest -v test_wingman_summary)
(cd apps/auto && ANDROID_HOME=/home/delorenj/Android/Sdk heavy ./gradlew :app:testDebugUnitTest --offline --no-daemon --max-workers=4 --rerun-tasks --console=plain)
```

Re-run the same checks after HOLOC-144/142 composition and add the private producer/API/native positive fixture there. Review must not accept a REPLY-channel positive as Summary interoperability.
