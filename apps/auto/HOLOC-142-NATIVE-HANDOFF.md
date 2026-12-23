# HOLOC-142 governed native attempt prerequisite (not Summary completion)

This branch is a source checkpoint for independent review, not a deployment or speech restoration. Base `99c30e41592948ad0f20367ea51c516ff89217d0`; prior commits `121947875291d6b7e05d069d84250de975d3f4da` and `5fdc956da27f10a5253f35253a71811da1876bb9`. Independent review rejected `5fdc956` (confirmed stop-all pending reservation stranded, recording composition mismatch, missing Summary admission and page-boundary evidence). This repair commit follows it; identify the exact candidate with `git rev-parse HEAD` when checking out this document.

## Owned files

`apps/auto/app/src/main/java/sh/delo/holocene/auto/{AgentPad,GovernedReplyAttempts,NativeAudioPath,SpeechArbiter,SpeechHost}.kt`, tests `apps/auto/app/src/test/java/sh/delo/holocene/auto/{GovernedReplyAttemptsTest,NativeAdmissionStaleDenialTest}.kt`, and `apps/auto/tools/{check_governed_host.py,review-boundaries/GovernedHostProbe.java}` plus this document.

## Reviewed repair and behavioral contract

`SpeechHost.stopReply(null)` now terminalizes all governed handles before the stop fence can suppress late reservation completions. Cancellation first invalidates all selected permits, then stops, so cancelling a current utterance cannot pump another still-valid selected utterance. The same operation on a known handle terminalizes only that handle. Recording policy is explicit: arming/recording cancels all active, queued and pending governed REPLY attempts, each with exactly one `cancelled` terminal. A new offer after recording ends is independent; stale callbacks do not finish it. This is not the direct-arbiter test's `interrupted` path.

`governedReplyVersion=1` is only a governed REPLY API. A visible trusted page offers `(request,b64,ext,generation,nonce)` via `offerGovernedReply`; native sends `__hnGovernedReply(request,handle,phase)` with `reserved` meaning correlation only. Phases are `started`, `ended`, `unavailable`, `interrupted`, `cancelled`; `cancelGovernedReply(handle,nonce)` is page-and-attempt scoped. Invalid/duplicate requests are silent; consumers need a timeout. Callback script checks the page nonce again when evaluated. Existing digest Summary is unrelated and must stay separate.

## Acceptance mapping: incomplete

1. Governed REPLY fixture tests cover current generation admission and stale/current rejection. **No governed SUMMARY entry or authority exists**, so Summary AC1 is not met.
2. Native page ownership, stop, and late callback tests cover equivalent REPLY identity; actual composed WebView navigation and delayed JavaScript execution were not tested. Summary AC2 not met.
3. Same-key `g1` to `g2`, old pending grant, 520 stop-id events and stale cancel are tested with real native controller/queue/player fixtures; delayed preparation/release and same-request retry tested separately. Summary AC3 not met.
4. Stubbed framework probe invokes actual `SpeechHost.recordingStarted` with real controller/path/arbiter and fake backend: active, queued and pending each independently cancel; after recording, new attempt completes despite late old completion. Summary AC4 not met.
5. Native fixture privacy rejection/callback/diagnostics excludes test content; full real WebView/diagnostics boundary is unproved. Summary AC5 not met.
6. Unit tests and composed host probe pass below; actual Summary regressions and full document replacement remain absent. Summary AC6 not met.

## Exact missing authority and ownership

`WithdrawalAdmission.permitsCurrent` accepts only `replies` and `progress`, and `AudioGeneration` binds route/enrollment, key/generation, byte digest/size and authority revision, not trusted pane/process/session/source revision or expiry. Current authenticated withdrawal schema has no governed Summary channel or Summary source-currentness rule. Native production withdrawal provider is not installed. HOLOC-141 producer owner must specify and implement authoritative pane/process/session/source-revision binding, expiry, and atomic currentness/generation issuance. Native authority owner must agree Summary channel, scope, validation and lease/withdrawal semantics and install an appropriate authenticated provider; HOLOC-143 owns integration of preserved API/Pad/native fixtures against that contract. None of those guarantees can be inferred from a digest Summary or a private REPLY fixture. Do not relabel SUMMARY, fabricate metadata or weaken the gate.

## Checks (2026-12-23)

- From `apps/auto`, `heavy env JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 ANDROID_HOME=/home/delorenj/Android/Sdk JAVA_TOOL_OPTIONS=-Djava.io.tmpdir=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch ./gradlew --offline --no-daemon --max-workers=2 :app:testDebugUnitTest --rerun-tasks`: exit 0, 46 suites, 380 tests, no failures/errors/skips.
- From repo root, `python3 -B apps/auto/tools/check_governed_host.py`: exit 0 after unit compile. Uses real host methods with fixture-injected actual native controller/arbiter/path and fake player backend, generated Android stubs; not actual Android or WebView. Includes late grant and denial after stop, same-request retry and recording active/queued/pending. It also runs cold TTS probe.
- `pnpm --filter @holocene/api typecheck && pnpm --filter @holocene/web typecheck && git diff --check`: exit 0; npm token-config warning only.
- `python3 -B apps/auto/tools/check_review_boundaries.py --grant-cues-only`: exit 1 at `grant not queued behind reply` (line 647); identical failure on freshly compiled archived base was recorded in prior handoff. This is red, not green; probe was not changed. Full runner previously exits at same first failure, later tests not reached.

## Executable continuation

Independently review the repair exact HEAD and rerun commands above. Add a composed real `AgentPadHost` bridge test with delayed evaluation across document/WebView replacement, including old callbacks and nonce installation; do not claim helper-level tests prove it. Resolve Summary authority contracts with named owners, implement actual Summary-specific admission and attempt path, then verify current/stale generation, privacy, preemption and full replacement against that real path. Resolve the preexisting grant-probe mismatch separately without weakening it. No deploy, real speech, device, enrollment, credentials or board mutation is authorized by this checkpoint.
