# HOLOC-142 governed native attempt prerequisite (not Summary completion)

## 2026-12-24 integration status (supersedes historical authority gap below)

Landed HOLOC-144 source from main `4bd5fae1fcf57c24cec693530317ca048a361937` is merged. Its explicit V2 authenticated native authority, deadline and `NativeAudioPath.summary` entry now exist. Its handoff `services/inbox-watcher/HOLOC-144-PARTIAL.md` governs their semantics and preserves the 10,000-entry/32 MiB journal limit as a prerequisite to continuous provisioning. No production provider has been installed. The branch remains **incomplete**: no actual governed Summary attempt caller, no per-attempt Summary generation isolation, no composed page replacement/privacy proof, and no passing full boundary runner. REPLY success does not establish any Summary AC.

The current `SpeechHost.play` dispatches `audio.channelOf`/`start`; however, existing `SpeechHost.summary` constructs an unlicensed clip without generation, and `PadDigestBridge`'s legacy fetch has no native authority binding. Do not treat that legacy caller as a delivered governed Summary or infer authority from its expiry. Design and test a dedicated Summary attempt caller using the trusted native V2 provider and unique native queue handles, plus actual host and delayed bridge evaluation tests. Preserve replacement and same-key isolation and independently test preemption outcomes. Never install or provision runtime services in this source slice. Fix the red grant fixture/policy mismatch without deleting coverage. The exact merge candidate and verification results are in `runtime/holoc-142-resume-implementation.md` in the root checkout.

## Fresh producer contract — supersedes older missing-producer statements

Fetched and merged `origin/main` at `dbf0d740b28ddc402a6d3f234d7c79f1c90de3b0`, including accepted HOLOC-141 producer `63fe99b` and repair `764b604`; see `services/inbox-watcher/HOLOC-141-EVIDENCE.md` and `HOLOC-141-CHECKPOINT.md`. The Summary producer and dedicated `summary` channel now exist in source. They are not yet composed with the Wingman API or deployed. The native missing-contract issue below is narrower than missing producer and is not fixed by fixture provisioning.

`Authority.snapshot()` retires expired Summary rows when it executes but emits only channel/key/generation/digest/size/published_at, not the owner deadline or capture binding. `summary_status()` likewise returns only state/generation/channel/key. Native `AutoWithdrawalController.readSnapshot()` returns the last committed snapshot, and `WithdrawalAdmission.refresh()` only rereads that cached value; delayed playback can therefore still see an active pre-deadline snapshot after the producer's deadline passes. A page-supplied deadline is not authenticated. Simply allowing `summary` through `permitsCurrent` would permit stale output and violate the trusted deadline requirement. The native source must instead receive an owner-authenticated, generation-bound deadline (or a specifically agreed authoritative freshness/expiry lease with bounded caching) and enforce it at queue/player admission and ongoing output; the producer/authority owner must define that exact wire and trust semantics with HOLOC-142, and HOLOC-143 must carry it without substituting page input. Do not infer a deadline from publication time. Runtime provider absence alone is not this blocker.

A real producer-generated active and withdrawn wire snapshot from `SummaryProducer`/`Authority` disposable fixtures was run through `WithdrawalAdmissionTest.producerSummaryWireParsesButCannotBeAdmittedWithoutSummaryDeadlineContract`: the native parser accepts the actual snapshot but refuses both the SUMMARY and REPLY admission, as intended pending the missing authenticated expiry binding. The producer fixture was generated in a bubblewrap private network namespace; it does not establish live integration. Full native SUMMARY implementation and actual WebView replacement probe are not delivered.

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

`WithdrawalAdmission.permitsCurrent` accepts only `replies` and `progress`. The newly merged producer issues `summary` generations after validating trusted capture and stores the owner deadline internally, but its snapshot omits that deadline. The exact native-consumable expiry/currentness contract remains to be agreed as described above. Pjangler/pane and transcript/session owners must still supply trusted facts and synchronous invalidation; HOLOC-143 owns composition of the existing producer with preserved API/Pad and native integration. Native production provider is not installed, but that alone does not block private fixture tests. No runtime provisioning or deployment is authorized here.

## Checks (2026-12-23)

- After merging HOLOC-141, full `:app:testDebugUnitTest --rerun-tasks` exit 0: 46 suites, 381 tests, no failures/errors/skips. The producer-generated wire denial regression is included.
- Earlier full offline Android `:app:testDebugUnitTest --rerun-tasks` exit 0, 46 suites, 380 tests, no failures/errors/skips.
- From repo root, `python3 -B apps/auto/tools/check_governed_host.py`: exit 0 after unit compile. Uses real host methods with fixture-injected actual native controller/arbiter/path and fake player backend, generated Android stubs; not actual Android or WebView. Includes late grant and denial after stop, same-request retry and recording active/queued/pending. It also runs cold TTS probe.
- `pnpm --filter @holocene/api typecheck && pnpm --filter @holocene/web typecheck && git diff --check`: exit 0; npm token-config warning only.
- `python3 -B apps/auto/tools/check_review_boundaries.py --grant-cues-only`: exit 1 at `grant not queued behind reply` (line 647); identical failure on freshly compiled archived base was recorded in prior handoff. This is red, not green; probe was not changed. Full runner previously exits at same first failure, later tests not reached.

## Executable continuation

Independently review the repair exact HEAD and rerun commands above. Add a composed real `AgentPadHost` bridge test with delayed evaluation across document/WebView replacement, including old callbacks and nonce installation; do not claim helper-level tests prove it. Resolve Summary authority contracts with named owners, implement actual Summary-specific admission and attempt path, then verify current/stale generation, privacy, preemption and full replacement against that real path. Resolve the preexisting grant-probe mismatch separately without weakening it. No deploy, real speech, device, enrollment, credentials or board mutation is authorized by this checkpoint.
