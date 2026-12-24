# HOLOC-143 Summary integration checkpoint

Pillars: `belsky-doctrine`, `nothing-parked-only`, Dogfood the Platform. The neighboring level is every Wingman Summary button for every pane/project, through one page controller and one governed Summary authority channel.

## Source result at this checkpoint

The Pad Summary button delegates to `WingmanSummary` for all pane keys. The controller displays valid text before considering audio, keeps it on missing/denied/failed audio, requires `summary/` generation keys, fences cancelled/replaced offers and same-key callbacks, and only reports a read after matching asynchronous `started` then `ended`. It does not use local TTS for substantive Summary text. Its positive lifecycle tests use fake effects and are controller tests only.

The API sends the entire displayed text to the configured Grolf Vox voice. It does not silently truncate at 450 characters or substitute an unconfigured stock voice. Auth, render, metadata, download and body waits share the remaining 85-second response target after pane resolution and text generation; a late stage cannot change the returned text/audio decision or initiate the next stage. The API identifies a Vox render as `rendered_admission_unavailable` and returns **no generation**. A real API injection is passed to the real Pad controller in `wingman.test.ts`: text survives and no reply bridge call occurs.

The private producer `services/inbox-watcher/wingman_summary.py` publishes only through `SummaryProducer.prepare/publish` on channel `summary`. Its existing `test_wingman_summary.py` exercises private transport, full narration equality, source revision, cancellation, expiry and withdrawal. This checkpoint neither installs it nor fabricates a generation for API output. The compiled current native bridge has `playReply` for `replies`; it lacks a Summary clip bridge. The JVM fixture verifies unpublished Summary metadata is refused by the real native reply controller/queue and verifies that the page retains text without a publication. No fixture here proves audible Summary success.

## Required composition owned by the other lanes

1. **HOLOC-144 native authority/transport owner:** independently review and land the v2 private Summary snapshot decoder, expiry/currentness, journal and reservation changes. Its branch is not an accepted dependency at this checkpoint. Preserve the `summary` channel and reject stale/withdrawn/same-key replaced generations before queueing and again before playback.
2. **HOLOC-142 native integration owner:** after 144 lands, add a dedicated four-argument `playSummaryClip(id, b64, ext, generation)` bridge, asynchronous `__hnSummaryPlayback(id, phase, detail)` and `stopSummaryClip()` cancellation that reaches the Summary reservation, queue and player. These names are the page integration contract in this checkpoint; reconcile exact names with its native implementation before landing. Do not route Summary through `playReply` or classify it as REPLY. The compiled JVM bridge test must then assert the exact signature and exercise matching started/ended, queued and playing holds, call/mic preemption, expiry, withdrawal, delayed callbacks, remount and same-key generations with fake audio effects.
3. **HOLOC-140/139 runtime owner:** connect the actual governed `SummaryProducer` to the Wingman API at the captured pane/source revision and full narration boundary. Publish to the private Summary transport; return the exact owner-issued generation and bytes only while that publication is current. On denial or timeout return text with an audio-specific status. The current API has no governed publication seam, so do not interpret its Vox render bytes as an authority grant. Run a private producer -> API -> compiled native fixture after composition; an API mock plus a native mock is insufficient.

## Runtime prerequisite handoff, no provisioning performed here

- **Credentials:** the runtime owner verifies the API's `WINGMAN_LLM_KEY_REF` and Vox auth reference resolve through the machine `op` router (Bitwarden DeLoSecrets is the human source), plus the native private transport bearer. Only names/reference reach logs or reports. This source fixture uses fake credentials and no provider request.
- **Permissions and enrollment:** the Android owner verifies device bearer enrollment for `/api/wingman/*`, native private transport access and `RECORD_AUDIO` consent for the Crank/mic path. The Summary tests run without a microphone or speaker. Do not create or rotate an enrollment from this branch.
- **Journal:** the native enrollment owner explicitly provisions the private withdrawal journal with the matching route/enrollment through the authorized native enrollment flow. `AutoWithdrawalFileStore` must fail closed when the journal is absent or corrupt; do not initialize it during a Summary request. The producer authority database and transport must have the same current route/enrollment before acceptance.
- **Release:** HOLOC-139 owns deployment and mobile release through mobile-deploy-hub after independent review and composition. This branch is source-only. Fixtures do not establish live speech or physical driving acceptance.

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
