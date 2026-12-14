# HOLOC-114 independent review preservation

Final source candidate `4cf6f05f7cbfb6327e88e8f7f40306a238f33bec` was accepted by independent final specification and quality re-review. The first candidate's confirmed P2 and its disposition are preserved below. Parent independently reports a fresh Gradle `--rerun-tasks` build with 24 tasks executed and 318 tests in 37 suites, zero failures/errors/skips; standalone grant probes 5 PASS, full boundary probes 39 PASS; API and web typechecks and diff check exit 0. These are parent-reported gates, distinct from the reviewer's own checks reproduced below.

No screenshots: speech-only native boundary; no device capture in this source-only scope. No simulator, install, release, physical audio, Android framework integration, or Honda driving proof is claimed. HOLOC-115 speech policy is outside scope.

The following three reports are preserved verbatim; scratch paths are historical provenance and may be pruned.

---

# HOLOC-114 independent specification review

**Verdict: ACCEPT for source-level HOLOC-114 scope; no actionable findings.**

Candidate: `b3f927534aaf37ef057184612f60a86731ad4a73`  
Base: `1f567d103fb780ae2fcd5c105a21f944a9bd8d95`  
Worktree: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-114-grant-expiry`

## Acceptance and evidence

1. **Expired pending grant behind long reply:** Accepted. `MainActivity.kt:483-500` preserves a current grant and an unexpired pending grant, but invalidates ownership and cancels the old waiting ID before offering a new generation after `CUE_WAIT_MS`. `ReviewBoundaryProbe.java:650-680` checks the deadline boundary and a later eligible event while the same reply remains current; the old cue is removed and the new one starts after the reply. Arbiter idle expiry is also covered by `GrantCueQueueTest.kt` and the recovery probe.
2. **No active speech disruption:** Accepted at source/probe boundary. The activity explicitly leaves a current grant alone; `SpeechArbiter.kt:405-416` cancels only the identified queued item. The long-reply probe asserts the reply stays current and receives no halt; it also asserts an active grant survives its waiting deadline. Framework-level audio output is not measured.
3. **Permanent reset probe:** Accepted. `ReviewBoundaryProbe.java:630-647` invokes `SpeechHost.reset`, forwards its real arbiter decision, checks pending and host callback removal and no self-retry, and tests a retained stale callback after a fresh offer. The probe resets an active pending grant rather than a grant queued behind a reply; the arbiter reset also removes queued entries and this is not claimed as device playback evidence.
4. **Permanent focus-denial probe and no disruption:** Accepted within the available seams. `ReviewBoundaryProbe.java:687-710` denies the stubbed actual `AudioManager.requestAudioFocus` call through production DriveFeedback/SpeechHost, verifies no TTS words, actual host error decision and callback/pending cleanup, no self-retry, then completes a fresh cue. Active reply non-disruption is established separately by the long-reply scenario; this focus probe does not exercise a second simultaneous audible utterance.
5. **Permanent expiry probe with active long reply:** Accepted; the source-side long-reply scenario above includes unchanged timestamp at the exact deadline, stale cancellation through `SpeechHost.decision`, fresh generation, late old decisions/callback, and active grant preservation. Predating fresh-ID decision is intentionally injected at the Activity consumer, not generated as a real host playback decision.
6. **Independently runnable, repeatable recovery/decision checks:** Accepted. `--grant-cues-only` selects four dedicated groups; both the full runner and the standalone runner executed independently as below. `observedVoice` now forwards recorded decisions to the real `SpeechHost.decision` (`ReviewBoundaryProbe.java:254-258`); `SpeechHost.kt:165-174` removes failed callbacks before invoking the Activity consumer. Unique generation IDs and Activity monotonic guard protect its current ownership (`MainActivity.kt:496-505,519-525`).

HOLOC-115 grant/deny speaking policy is not changed in the production diff. No simulator or mobile release was attempted.

## Independently executed checks

All from candidate worktree, with `TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch`; Android run additionally had `ANDROID_HOME=/home/delorenj/Android/Sdk` and unset `HOLOCENE_AUTO_DEVICE_SECRET` and `HOLOCENE_AUTO_DEVICE_ID`.

- `(cd apps/auto && heavy ./gradlew testDebugUnitTest --no-daemon --max-workers=2 --console=plain -Djava.io.tmpdir="$TMPDIR")`: exit 0, BUILD SUCCESSFUL, 24 tasks (4 executed, 20 up-to-date). XML aggregation: 37 suites, 318 tests, 0 failures/errors/skips.
- `python3 -B apps/auto/tools/check_review_boundaries.py --grant-cues-only`: exit 0, 4 PASS groups, repeated twice before and once after Gradle; all three runs passed.
- `python3 -B apps/auto/tools/check_review_boundaries.py`: exit 0, 38 PASS groups, both before and after Gradle. Java emitted four Unsafe warnings and unchecked-operation notes.
- `git diff --check 1f567d103fb780ae2fcd5c105a21f944a9bd8d95 b3f927534aaf37ef057184612f60a86731ad4a73`: exit 0. `git rev-parse HEAD` matched candidate; `git status --short` was empty before and after checks.

## Limits and modifications

Boundary probes run compiled candidate classes with narrow Android framework, clock, focus, TTS and output stubs and some reflection/manual completion; they are not physical audio, device, Android framework integration, Honda driving, or release evidence. No application/test source, board, commit, push, service or device was changed. The unit build wrote local ignored build artifacts; this report is the only deliberately created review artifact.

---

# HOLOC-114 independent quality review

**Candidate:** `b3f927534aaf37ef057184612f60a86731ad4a73`  
**Base:** `1f567d103fb780ae2fcd5c105a21f944a9bd8d95`  
**Verdict:** Request changes — one confirmed P2 boundary defect. This is a narrow timing defect, not evidence of an interrupted reply or incorrect grant/deny wording.

## Finding

### P2 — Activity can cancel a still-unexpired arbiter grant

**Location:** `apps/auto/app/src/main/java/sh/delo/holocene/auto/MainActivity.kt:489-500`; actual queue timestamp is sampled later in `SpeechArbiter.kt:260` and expiration uses that timestamp with strict `>` at `SpeechArbiter.kt:590-595`.

**Trigger and impact:** The Activity samples `permissionGrantCuePendingAt` before calling `voice.cue`, whereas the arbiter independently records its own queue entry timestamp after that call enters the arbiter. If elapsed realtime advances between those two samples (even by 1 ms), a second eligible event in the resulting interval can cause the Activity to cancel and replace an entry whose arbiter wait budget is still unexpired. This violates the explicit unexpired-dedupe boundary, changes the generation and refreshes the underlying queue age. A busy or descheduled main thread widens this interval. The checked-in long-reply probe freezes the clock across both samples and therefore cannot reveal the mismatch.

**Actual real-bytecode reproduction:** A private JVM probe used the candidate's actual Activity, SpeechHost, and SpeechArbiter, forwarded decisions to real `SpeechHost.decision`, held an actual reply current, and advanced the stub monotonic clock between Activity and arbiter sampling. Output (exit 0):

```text
activity_offer=500001 arbiter_entry=500002 now=530002 arbiter_age=30000 limit=30000 old=permission-grant:1 fresh=permission-grant:3 old_cancelled=true
```

At 30,000 ms of actual queue age the arbiter's `>` rule still admits the first cue, yet the Activity cancels it. This is a defect-observation probe, not a positive acceptance test. Private sources: `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc114-clock/Holoc114ExpiryClockProbe.java` and its controllable `android/os/SystemClock.java`; it reuses generated framework stubs/fixture `native-boundaries-q2qeli9d` and compiled candidate classes. The clock advances per read solely to make the real potential scheduling/tick separation deterministic; no Android device was involved.

**Narrow correction:** Use the arbiter's authoritative queue admission timestamp/deadline to decide expiry (or a single shared timestamp passed to both Activity and arbiter), preserving the strict `>` boundary and synchronous failure/decision handling. Add a positive actual-boundary regression with distinct Activity-offer and arbiter-entry times, asserting the original cue survives at its exact arbiter deadline and is replaced only one tick later, with the reply still current.

## Executed checks and review limits

- Confirmed clean tracked worktree, `HEAD` exactly candidate, diff against specified base, and `git diff --check` exit 0. No source/test edits, commit, push, board action, install, simulator, or restart.
- `TMPDIR=.../holocene-pm/cache/scratch python3 -B apps/auto/tools/check_review_boundaries.py --grant-cues-only` initially **failed** at javac with missing candidate class files while another worker was concurrently running Gradle in the same worktree; no probe executed in that run. Retried after compilation: **exit 0, four PASS groups**, including real host reset/decision cleanup, denied-focus traversal, long-reply replacement, and active-cue preservation. Four Unsafe warnings and unchecked-operation notes. The retry does not erase the first failure; it identifies its transient execution limit.
- The permanent common proxy forwards `decision` to real `SpeechHost.decision` but intercepts `play` and `halt`; focus and completion cases explicitly call real host playback. Thus these are JVM fixture/bytecode proofs, not full end-to-end Android or physical audio proofs. Reordered *same-ID* synthetic notifications in the long-reply test enter the Activity directly, while old-ID terminal notifications enter the host; this distinction matters because host callback cleanup precedes forwarding to Activity.
- Traced cancellation, pump, idle expiry, active-grant guard, reset, failed/recording decisions, success callback and generation ownership. Apart from the confirmed clock-boundary defect, no additional actionable issue confirmed. Main-thread reentrancy and Android OS/device behavior were not exhaustively validated. HOLOC-115 policy, simulator and release remain outside scope. Parent owns final gates.

---

# HOLOC-114 independent final quality and specification re-review

**Verdict: ACCEPT for source-level scope; no actionable findings.**  
**Repaired candidate:** `4cf6f05f7cbfb6327e88e8f7f40306a238f33bec`  
**Original base:** `1f567d103fb780ae2fcd5c105a21f944a9bd8d95`  
**Previously reviewed candidate:** `b3f927534aaf37ef057184612f60a86731ad4a73`  
**Worktree:** `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-114-grant-expiry`

## Prior P2 and repaired timing semantics

The prior P2 is fixed at the source and tested bytecode boundary. `MainActivity.kt:489` now asks `SpeechArbiter.queuedWaitExpired(pending)`, not the earlier Activity offer timestamp. `SpeechArbiter.kt:151-157,598-603` uses the exact queued entry's admission timestamp, its own `maxWaitMs`, and the same strict `>` predicate for both the query and pump. Exact deadline remains unexpired; one millisecond later is expired. Active and absent entries return false, so a lookup never treats active speech as waiting. The Activity's earlier timestamp remains only for rejecting predating decision notifications; it is not the expiry clock. Unexpired duplicates do not refresh queue admission; a fresh eligible event beyond the queue deadline invalidates old ownership before synchronously cancelling the queued ID.

**Independent stepped-clock actual-bytecode probe:** exit 0, output:

```text
PASS independent stepped-clock: offer=500001 admission=500002 exact queue deadline retained; +1ms replaced once; absent/active not expired; active reply/grant intact
```

The probe uses the candidate's Activity, arbiter, SpeechHost decision forwarding and stubbed Android framework, not a rewritten expiry algorithm. The private source is `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc114-clock/Holoc114RepairProbe.java`. The candidate's permanent stepped-clock probe separately passes in both runner modes. These are not Android device or audible-output tests.

## Specification revalidation — six original acceptance points

1. **Expired pending behind long reply; unexpired dedupe:** Accepted. The long-reply and stepped-clock probes prove a waiting grant remains unchanged at its own exact arbiter deadline, is cancelled/replaced only after it, and a later eligible permission-family event offers a fresh generation. Idle pump expiry is also exercised. This supersedes the earlier spec review's Activity-offer-time description.
2. **No active speech disruption:** Accepted within fixture boundary. `queuedWaitExpired` only returns true for a queued entry; Activity cancellation targets that ID, and arbiter `cancel` removes a queued item without halting the current reply. Long-reply and independent probe check reply identity/no halt and that an active grant survives its wait budget.
3. **Permanent reset decision probe:** Accepted. The real `SpeechHost.reset` path forwards its terminal decision, clears Activity pending/timestamp and host callback, and allows only a later eligible retry. The probe covers reset of an active grant; queue cancellation is separately exercised.
4. **Permanent denied-focus decision probe:** Accepted within fixture boundary. Actual DriveFeedback focus-request denial reaches real SpeechHost decision cleanup and Activity, no TTS text is spoken, no grant self-retry occurs, and a later event can recover. The audio manager is a stub, not OS audio focus.
5. **Permanent expiry behind a long reply:** Accepted. Dedicated actual Activity/SpeechHost/arbiter long-reply and distinct-admission-time probes cover expiry, fresh generation, same reply remaining current, stale old IDs/heard callbacks, and preserving a grant after it starts. Injected predating same-ID notification is tested at the Activity consumer, not asserted to be a real host playback event.
6. **Independently runnable repeatable decision/recovery checks:** Accepted. Common proxy forwards decisions to the actual `SpeechHost.decision`; standalone and full runners both pass on this exact candidate. The proxy intercepts `play`/`halt`; focused tests explicitly call actual host playback where required. This is not complete device integration evidence.

The change does not alter the HOLOC-115 grant/deny speaking policy. Reviewed active/absent lookup, synchronous failure/decision paths, queue expiry, stale generations and reset; no additional actionable regression confirmed. An absent pending ID is deliberately left alone by the lookup; normal synchronous terminal decisions own cleanup, and this review does not claim proof against fabricated lost decisions or arbitrary cross-thread mutation.

## Independently executed checks

- Verified clean tracked status and exact HEAD, reviewed full diff from base and the repair diff. `git diff --check 1f567d103fb780ae2fcd5c105a21f944a9bd8d95 4cf6f05f7cbfb6327e88e8f7f40306a238f33bec`: exit 0.
- Sequentially, with profile scratch TMPDIR and no Gradle started by this reviewer: `python3 -B apps/auto/tools/check_review_boundaries.py --grant-cues-only` **exit 0, 5 PASS groups**; full runner **exit 0, 39 PASS groups**. Each compile emitted four Unsafe warnings plus unchecked-operation notes. The first review's concurrent-Gradle failure is recorded separately in `holoc-114-quality-review.md`, and is not attributed to this run.
- Independent `Holoc114RepairProbe`: exit 0; output above. No Gradle/build was run in this re-review. The worker reports 318 unit tests and API/web typechecks passing for this repair; those are worker-reported rather than independently rerun here. Parent owns final gates.

No application or permanent test source was changed, and no commit, push, merge, board operation, install, simulator, release or restart was performed. Scratch boundary runs create framework fixtures and compiled probe artifacts; this report and the private probe source are the deliberate review artifacts. No claim is made about physical audio, Android platform integration, a Honda driving path, or a mobile release.
