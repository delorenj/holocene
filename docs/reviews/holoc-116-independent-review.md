# HOLOC-116 independent review and delivery gates

Reviewer: independent supervised worker (not the implementer), reviewed candidate `f5bd7619ccea2f849bf84e4c20050e55cf70456d` against base `3df5af8a14763f6d862abc78f420acd7aa050b93`.

**SPEC + QUALITY: PASS, no actionable findings.**

## Criteria evidence

1. `RealGrantFixture` constructs `new SpeechHost(context)`; its constructor-owned arbiter and output remain untouched. Four probes drive reset HALT, reset DROP, queued expiry behind a long reply, and denied focus through actual arbiter -> SpeechHost.decision -> registered observer -> actual MainActivity.onMicrophoneSpeechDecision. They check decision identity/action/reason, Activity pending/timestamp/reported cleanup and host heard-callback removal. Existing observedVoice probes remain. The Activity observer is installed by the fixture, matching production's consumer; Activity onCreate registration itself is not exercised.
2. Reviewer independently copied compiled classes into profile scratch, identified seven Output.decision calls with javap, and replaced those invokeinterface instructions in the copy with pop2/NOPs. Running the new probe with --classes-dir pointing to that copy failed at `Activity observer missed halt/reset for permission-grant:1: []`, not a verifier error. Unmodified probes passed afterward. No mutation was committed or left in source/build classes.
3. Reviewer forced `heavy ./gradlew testDebugUnitTest --rerun-tasks`: exit 0, 37 suites / 318 tests, no failures, errors or skips. Grant-only and full boundary runners both exited 0. Working-tree and base-to-candidate diff checks passed; candidate status was clean. Existing Kotlin and four Unsafe warnings remain. Parent independently reran the grant-only runner successfully.
4. Independent review completed before landing. Parent verified both `pnpm --filter @holocene/api typecheck` and `pnpm --filter @holocene/web typecheck` pass in the dependency-provisioned root. This supersedes the implementation worktree's missing-node_modules typecheck failure (web was not reached there). No production source changed, no wiring defect found, and no HOLOC-115-owned files changed.

## Limits

This is repeatable JVM boundary evidence with stub Android context/timing/handler/TTS/AudioManager and existing Activity/Pad fixture objects. It does not prove real Android scheduling, onCreate registration, audible playback, actual focus service or device behavior. Mobile release, device runs, OAuth and credentials are excluded by the live ticket. Visual capture is not applicable: only tests and fixtures changed.

The independent raw review is retained in the owning PM runtime record; this committed report preserves its verdict and execution evidence. Main landing and CI are verified separately in the handback.
