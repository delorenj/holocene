# HOLOC-116 implementation evidence

Base `3df5af8a14763f6d862abc78f420acd7aa050b93`. Source-only JVM boundary proof; no device, release, audible playback or real Android focus claim.

`RealGrantFixture` uses `new SpeechHost(context)`, its constructor-created `SpeechArbiter` and real output methods and `DriveFeedback`. Only Android framework components and the existing Activity/Pad harness are fixtures. The registered native observer records decisions and invokes the actual Activity decision consumer. Four scenarios assert the observer receives the correct terminal ID/action/reason and that both host callback and Activity pending ownership are cleared: reset of an active cue (`halt/reset`), reset of a queued cue (`drop/reset`), expiry queued behind an active reply (`drop/expired`), and actual DriveFeedback focus refusal (`end/error:readback_incomplete`). The old proxy-based observedVoice probes remain unchanged.

## Execution

From `apps/auto`, `heavy ./gradlew testDebugUnitTest` passed, 37 suites / 318 tests, 0 failures, errors or skips. Gradle completed before either bytecode probe.

From repo root with `TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch`:

- `python3 -B apps/auto/tools/check_review_boundaries.py --grant-cues-only` passed all four new scenarios and five existing grant checks.
- `python3 -B apps/auto/tools/check_review_boundaries.py` passed the full runner, including the new scenarios.
- `git diff --check` passed.
- API typecheck attempted but failed because this isolated worktree has no node_modules (missing `@types/node`, `fastify` and others); web typecheck was not reached. Parent should run both in a dependency-provisioned checkout.

## Mutation

The source tree and actual build output were not mutated. A copy of `apps/auto/app/build/tmp/kotlin-classes/debug` was made to `$TMPDIR/holoc-116-mutated`. In the copied `sh/delo/holocene/auto/SpeechArbiter.class`, all seven `invokeinterface Output.decision` instructions (`b9 01 20 02 00`, constant pool index verified with `javap -c -p`) were replaced by `pop2` plus four NOPs (`58 00 00 00 00`). The class verifier accepted and executed the altered bytecode. Running `python3 -B apps/auto/tools/check_review_boundaries.py --grant-cues-only --classes-dir "$TMPDIR/holoc-116-mutated"` exited 1 at the *new* reset scenario: `Activity observer missed halt/reset for permission-grant:1: []`. Running the same command without `--classes-dir` against unmodified compiled classes then passed, followed by the full runner. The mutant was never committed.

## Review boundary

Independent review and landing are the parent's gate. This exercises JVM-compiled production logic with stub framework edges, not a Honda simulator, real focus service, TTS audibility or mobile release.
