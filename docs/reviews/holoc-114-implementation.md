# HOLOC-114 implementation: pending permission-family grant cue recovery

## Scope and provenance

Implemented in the isolated `holoc-114-grant-expiry` worktree. No push,
merge, board operation, enrollment change, credential operation,
simulator/device operation or deployment was performed.

The starting base is `1f567d103fb780ae2fcd5c105a21f944a9bd8d95`.
The first implementation candidate was `b3f927534aaf37ef057184612f60a86731ad4a73`.
The latest candidate SHA is the commit containing the latest version of this
report, obtainable with `git log -1 --format=%H -- docs/reviews/holoc-114-implementation.md`;
a commit cannot contain its own SHA. The supervisor supplies the exact SHA
in the handoff.

## Independent quality-review repair

Independent spec review accepted the first candidate; quality review found a
P2 timing boundary defect. The original Activity timestamp preceded arbiter
admission, so it could cancel an entry at exactly its still-unexpired queue
age. The Activity now asks `SpeechArbiter.queuedWaitExpired(id)`, which uses
that entry's authoritative admission time, wait budget and the same strict
`>` predicate as `pump()`. Active or absent IDs return false, preserving active
speech and synchronous decision ownership. The Activity's original timestamp
remains solely for filtering predating decisions; it is not an expiry deadline.
No grant/deny `speaking()` policy changed.

The permanent `grantCueAdmissionClock` bytecode probe advances the clock
between Activity sampling and arbiter admission, asserts the old cue survives
at the exact arbiter deadline, and asserts replacement one tick later while
the same reply remains active. It is included in both boundary runner modes.

Repair checks were sequential, with no Gradle build running during probes:

- `ANDROID_HOME=/home/delorenj/Android/Sdk TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch heavy ./gradlew testDebugUnitTest --no-daemon --max-workers=2 --console=plain -Djava.io.tmpdir="$TMPDIR"` from `apps/auto`, after unsetting the two native device variables: exit 0, BUILD SUCCESSFUL, 37 XML suites, 318 tests, 0 failures/errors/skips.
- `python3 -B apps/auto/tools/check_review_boundaries.py`: exit 0, 39 PASS groups.
- `python3 -B apps/auto/tools/check_review_boundaries.py --grant-cues-only`: twice, exit 0, 5 PASS groups each.
- `pnpm --filter @holocene/api typecheck` and `pnpm --filter @holocene/web typecheck`: exit 0 each; existing home npm token-placeholder warning.
- `git diff --check`: exit 0. Probe compilation emitted four existing Unsafe warnings.
- Initial scoped `git add` returned exit 1 because the `/docs` ignore rule matched the report; retried with `git add -f` for that exact report path only.

The quality review's initial concurrent-build probe failure and subsequent
successful retry are recorded in its artifact; the prior candidate's passing
checks below remain historical, not evidence for the repair. The following
original implementation description is superseded where it describes the
Activity timestamp as the expiry clock or says SpeechArbiter was unchanged.

Decision basis: `belsky-doctrine` — recover the shared permission-family grant
cue, not just one native or page notification. All existing callers of
`offerGrantCue` inherit the fix. The existing `speaking()` admission and
grant/deny speech policy remain unchanged; HOLOC-115 is explicitly excluded.
There is no new parked-only restriction.

## Implementation

Reviewed the current Activity, SpeechHost and SpeechArbiter together:

- Activity owned a pending grant ID and generation but no offer timestamp.
  Any pending ID suppressed another eligible event, however old it was.
- The arbiter deliberately does not prune the queue while speech is active.
  A grant waiting behind a long reply could therefore outlive `CUE_WAIT_MS`
  without a terminal expiry decision.
- SpeechHost removes failed/cancelled heard callbacks before forwarding
  `onArbiterDecision`. The common `observedVoice` probe proxy collected
  decisions but did not actually call `SpeechHost.decision`, hiding those
  cleanup effects from probes that used it.

Changes:

1. Activity records `permissionGrantCuePendingAt` from
   `SystemClock.elapsedRealtime()` when offering a grant. A duplicate does not
   refresh this timestamp. Success, failure and observed revocation clear it.
2. A subsequent eligible event dedupes an unexpired pending cue, including at
   exactly `CUE_WAIT_MS`. Beyond that budget, it invalidates and cancels only
   the old waiting grant ID with reason `grant_expired`, then offers a fresh
   generation. Local ownership is invalidated **before** cancellation emits
   its synchronous decision.
3. An already-active grant is never expired by the waiting budget. Cancelling
   a queued grant never cancels the active reply or unrelated speech.
4. The decision consumer requires the current pending ID and ignores
   decisions whose monotonic timestamp predates that offer. Generation/ID
   checks continue to prevent an old heard callback from delivering a newer
   grant. Failed speech does not automatically retry a grant.
5. `observedVoice` now forwards each collected decision to the real
   `SpeechHost.decision`. Removed the grant recovery probe's private duplicate
   output proxy so it exercises this common path.
6. Added independently runnable grant probes, including actual
   `SpeechHost.reset`, actual denied `AudioManager.requestAudioFocus` through
   DriveFeedback/SpeechHost, idle expiry, and expiry/replacement while a long
   reply remains active. The runner's `--grant-cues-only` option runs these
   independently of the rest of the boundary suite.

SpeechHost, SpeechArbiter, DriveFeedback, grant/deny wording, `speaking()`,
enrollment code, manifests and Gradle configuration were not changed.
In particular, the existing incomplete-readback behavior after denied focus
is observed by the probe, not changed as part of HOLOC-114.

## Acceptance mapping

| Acceptance criterion | Repeatable proof |
| --- | --- |
| Expired pending cue behind a long reply can be cancelled; another eligible event offers a fresh cue | `grantCueLongReplyExpiry`: native grant queues behind a reply; page-ready notification at the exact deadline dedupes; a later permission-family event cancels the old ID and queues a fresh one while the same reply remains current. `cancellingExpiredWaitingGrantDoesNotHaltLongReplyOrNewGrant` checks the underlying queue invariant. |
| Unexpired pending cue dedupes without moving its age forward | Long-reply probe checks pending ID, unchanged monotonic offer timestamp and exactly one grant at the exact deadline and again after replacement. |
| Stale/reordered decisions cannot clear newer pending | Long-reply probe sends old-generation drop/halt/error-end decisions through SpeechHost and predating matching-ID notifications directly to the Activity consumer boundary. Neither clears the fresh pending state. Old heard callbacks are retained before cancellation and invoked afterward to verify generation isolation. |
| No disruption of active speech | Long-reply probe checks reply object identity, start list and no halt for the reply; after the fresh grant starts, another deadline passes without cutting or replacing it. `deadlineIsStartWaitBudgetNotActiveSpeechLimit` independently verifies the arbiter boundary. |
| Reset and denied-focus recovery use real SpeechHost decisions | `grantCueHostReset` invokes `SpeechHost.reset` and verifies halt/reset forwarding, callback removal, timestamp cleanup, no automatic retry and recovery on a later eligible event. `grantCueDeniedFocus` refuses the actual focus request, verifies no TTS words were spoken, observes the host's error-end decision and callback cleanup, then completes a fresh grant through real DriveFeedback/SpeechHost completion. |
| Expiry also recovers when the reply ends before another eligible event | Existing `grantCueRecovery` expiry case now uses the fixed common proxy; `idlePumpExpiresWaitingGrantWithMonotonicDecisionTimestamp` checks the arbiter's expired decision and timestamp. |
| Successful delivery still dedupes, revocation opens a new epoch, and retries do not request consent or record | Recovery probes cover completed delivery, stale callbacks, revoke/regrant, reset, focus loss, failed speech, expiry and recording preemption. New probes assert no permission requests or live recording. |
| HOLOC-115 remains untouched | Activity diff changes only pending age/recovery and decision bookkeeping. Existing `speaking()` gates and grant/deny speech policy are unchanged. |

The boundary probes execute this worktree's compiled Activity, SpeechHost,
DriveFeedback and arbiter bytecode with narrow framework/clock/output stubs.
They are **not** Android framework, physical audio, simulator, Honda, install,
release or live acceptance evidence. Predating matching-ID decisions are
deliberate injections at the Activity consumer boundary, not fabricated
playback outcomes.

## Fresh-worktree preparation

- Used the requested
  `TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch`.
- `pnpm install --offline --frozen-lockfile --ignore-scripts` succeeded:
  394 packages reused, none downloaded. No lockfile or manifest edits.
- Built `@holocene/org-model` and `@holocene/bloodbank-client` locally, because
  their declarations are resolved from `dist`. Both builds exited 0.
- Verified API and web workspace links resolve to **this worktree's**
  `packages/org-model`, not another worktree. No other worktree's dependencies
  or generated declarations were modified.
- Used the existing SDK via `ANDROID_HOME=/home/delorenj/Android/Sdk` and
  existing Java 21.0.8. No `local.properties` or Gradle changes were needed.
- Unset `HOLOCENE_AUTO_DEVICE_SECRET` and `HOLOCENE_AUTO_DEVICE_ID` for the unit
  build. Verified both generated BuildConfig fields are empty; no credential
  was resolved or injected.
- Generated Android build output, package `dist`, `node_modules` and web
  TypeScript cache remain ignored/local, not owned source changes.

## Exact verification outcomes

All commands below were run from the worktree root except Gradle, which ran
from `apps/auto`. The same source was compiled for the unit suite and the final
bytecode probes.

| Command | Observed outcome |
| --- | --- |
| `heavy ./gradlew testDebugUnitTest --no-daemon --max-workers=2 --console=plain -Djava.io.tmpdir="$TMPDIR"` | **Exit 0**, `BUILD SUCCESSFUL in 32s`, 24 actionable tasks executed. XML aggregation: **37 suites, 318 tests, 0 failures, 0 errors, 0 skipped**. Includes all **3/3** new `GrantCueQueueTest` cases. |
| `python3 -B apps/auto/tools/check_review_boundaries.py` | **Exit 0**, **38 PASS groups**, including the reset, actual denied-focus and long-reply expiry probes. |
| `python3 -B apps/auto/tools/check_review_boundaries.py --grant-cues-only` | **Exit 0**, **4 PASS groups**. Repeated twice more against the final files: each **exit 0, 4 PASS groups**. |
| `pnpm --filter @holocene/api typecheck` | **Exit 0**, `tsc --noEmit`, no type errors. |
| `pnpm --filter @holocene/web typecheck` | **Exit 0**, `tsc --noEmit`, no type errors. |
| `git diff --check` | **Exit 0**, no whitespace errors. |

The first full boundary run after repairing the proxy failed with a
`NullPointerException` in `microphoneReadinessBoundaries`: that existing probe
looked up a cancelled heard callback *after* real SpeechHost cleanup had
removed it. Fixed the fixture to retain the callback before cancellation,
assert it is removed from SpeechHost, then invoke the retained stale callback.
The subsequent full run passed; after adding the dedicated reset probe the
final full run passed all 38 groups.

Non-fatal diagnostics:

- `heavy` reported that systemd user scopes were unavailable and used its
  `nice/ionice` fallback. The build still ran through `heavy`.
- Kotlin reported the existing ineffective private `@JvmOverloads` and
  deprecated override warnings.
- Java probes reported four existing Unsafe warnings and unchecked-operation
  notes.
- pnpm warned about the unresolved `${NPM_TOKEN?}` placeholder in the existing
  home `.npmrc`. Offline installation and both typechecks succeeded without
  resolving credentials or changing that configuration.

Raw logs remain in the requested scratch directory:

```text
holoc-114-pnpm-install.log
holoc-114-ts-prerequisites.log
holoc-114-android-unit.log
holoc-114-api-typecheck.log
holoc-114-web-typecheck.log
holoc-114-review-boundaries.log            # initial fixture failure
holoc-114-review-boundaries-rerun.log      # first successful full rerun
holoc-114-review-boundaries-final.log      # final 38-group run
holoc-114-grant-probes-final.log           # final 4-group standalone run
holoc-114-grant-repeat-1.log
holoc-114-grant-repeat-2.log
holoc-114-diff-check.log
```

For another verification pass:

```bash
export TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch
export ANDROID_HOME=/home/delorenj/Android/Sdk
unset HOLOCENE_AUTO_DEVICE_SECRET HOLOCENE_AUTO_DEVICE_ID
(
  cd apps/auto
  heavy ./gradlew testDebugUnitTest --no-daemon --max-workers=2 \
    --console=plain -Djava.io.tmpdir="$TMPDIR"
)
python3 -B apps/auto/tools/check_review_boundaries.py --grant-cues-only
python3 -B apps/auto/tools/check_review_boundaries.py
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck
git diff --check
```

## Owned paths for supervisor checkpoint

1. `apps/auto/app/src/main/java/sh/delo/holocene/auto/MainActivity.kt`
2. `apps/auto/app/src/main/java/sh/delo/holocene/auto/SpeechArbiter.kt` (quality-review repair)
3. `apps/auto/app/src/test/java/sh/delo/holocene/auto/GrantCueQueueTest.kt`
4. `apps/auto/tools/review-boundaries/ReviewBoundaryProbe.java`
5. `apps/auto/tools/check_review_boundaries.py`
6. `docs/reviews/holoc-114-implementation.md`

**Checkpoint note:** `.gitignore:39` contains `/docs`, so the report was
explicitly added with `git add -f`; the ignore rule remains unchanged.

Independent supervisor rerun after the carrier exited: Gradle exited 0 with all
24 tasks up to date (the executed 318-test run above remains the suite result);
the full and standalone boundary runners and both typechecks each exited 0.

Runtime acceptance, mobile release and HOLOC-115 policy work remain outside
this task's explicit boundary.
