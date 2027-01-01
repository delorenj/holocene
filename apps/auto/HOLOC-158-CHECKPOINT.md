# HOLOC-158 local-only implementation checkpoint

## Narrow enrollment reauthorization repair — 2027-01-01

**Local source candidate only; parent independent quality check still required.** This section
belongs to the repair commit whose parent is `bf0573bb9f5fbd6f8f4725ec9f7af6bfb9ac5c80`.
Worktree/branch remain `holoc-158-app-menu-local`. The parent's spec re-review passed, but its
quality re-review (`runtime/holoc-158-quality-rereview.md` in the main checkout, read-only)
found one P1: after Next revoked enrollment admission, a completed generic selection cue
could authorize the enrollment route. Prior legacy fencing, lock recovery and label-budget
repairs are retained without changes. This checkpoint does not supersede independent review.

### Scoped repair

- **Neighbouring level: all enrollment-owned menu routes** (`belsky-doctrine`,
  `nothing-parked-only`). Both the actual Choose control and its handler now distinguish
  Start/Check/Reset/Help enrollment routes from ordinary native selections. Enrollment requires
  the coordinator's current exact-owner/snapshot/selection one-use admission; generic
  `navigationMenuReady` cannot authorize any of those routes.
- Next, non-nominated Previous and both rotary directions on an owned enrollment menu use
  the existing owner-guidance entry path, not generic item-label speech. The old selection is
  closed and a fresh current snapshot's guidance must complete before its exact owned item
  is admitted. Ordinary native menu movement and the nominated two-key Confirm are unchanged.
  No coordinator, renderer, enrollment worker, account, permission or routing contract was replaced.
- Actual Activity/fake-TTS regressions cover owner-guidance reacquisition, old callbacks,
  changed snapshot, direct no-key success, Cancel/pause/reopen and foreign-owner refusal.
  The completed-generic negatives perform actual Next/Previous/rotary first, then deliberately
  offer a real generic cue on a foreign list retaining the same selected item. They complete
  that cue and assert generic readiness really became true, Choose is disabled, and direct
  handler invocation queues zero enrollment tasks. Cancelled owner callbacks cannot adopt the
  foreign list. Reopening through the actual no-key App menu and completing fresh owner
  guidance then captures exactly one intent, never running it.
- The only edited paths are `MainActivity.kt`, `Holoc145JoinedProbe.java`, and this checkpoint.
  No new abstraction, speculative admission gate, broad reimplementation or unrelated repair.

### Actual verification

`TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch`,
`JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64`, `ANDROID_HOME=/home/delorenj/Android/Sdk`,
and `JAVA_TOOL_OPTIONS="-Djava.io.tmpdir=$TMPDIR"`. Builds/dependencies resolved inside this
worktree, not the main checkout; no installation or dependency refresh was run.

| Check actually run | Result |
| --- | --- |
| Before production edits: `heavy ./gradlew :app:compileDebugKotlin :app:testDebugUnitTest --offline --no-daemon --max-workers=1 --rerun-tasks --console=plain` from `apps/auto` | exit 0, 1m 54s; 24 tasks executed, fresh worktree compilation |
| Reviewer's original `Holoc158EnrollmentNextProbe.java`, compiled against those fresh classes and the existing fake framework | **exit 1, defect reproduced**: Next + completed generic cue reported `choose=true ready=true`, queued enrollment task count 1; executor captured but did not run it |
| Expanded `--navigation-only` before production edits | **exit 1, expected new regression failure**: completed generic cue exposed enrollment Choose on a foreign owner |
| Same forced native build/unit command after production edit, before final probes | exit 0, 1m 50s; 24 tasks executed; 56 suites, 473 tests, zero failures/errors/skips |
| `python3 -B apps/auto/tools/check_review_boundaries.py --navigation-only` | exit 0; includes new enrollment navigation/generic-cue negatives and fresh-owner positives, plus unchanged lock/UI/legacy boundaries |
| `python3 -B apps/auto/tools/check_review_boundaries.py` | exit 0; full native fake-effects boundaries |
| `pnpm --filter @holocene/api typecheck`; `pnpm --filter @holocene/web typecheck` | both exit 0; existing npm-token interpolation warning |
| In `apps/agent-pad`: `./node_modules/.bin/tsc --noEmit`; `node --test --test-isolation=none src/*.test.ts` | both exit 0; 230 tests passed |
| In `apps/agent-pad`: `./node_modules/.bin/vite build --configLoader runner --outDir "$TMPDIR/holoc158-p1-pad-dist"` | exit 0; fresh scratch renderer build |
| `python3 -B apps/auto/tools/check_review_boundaries.py --navigation-join` and the same with `HOLOC158_UI_ONLY=1` | both exit 0; wheel/actual Activity/renderer and no-key constructed-control joins, strict and explicit legacy confirmation, zero forbidden fake effects |
| `holoc145-{compat,old-host,pending-pane,summary}.browser.mjs` under `apps/agent-pad/tests` | each exit 0; old-host strict mismatch is fail-closed evidence, not legacy compatibility acceptance |
| `node apps/agent-pad/tests/holoc147-summary-navigation.browser.mjs` | **exit 1**, same line 84 expectation for `Summary text is ready.`; not repaired or declared passed |
| `git diff --quiet 408c3523f0730d8cd8684a862e5cf4e31a288fab -- apps/agent-pad/src apps/agent-pad/tests/holoc147-summary-navigation.browser.mjs` | exit 0; source/test unchanged from original base, not an independent base build or root-cause attribution |
| `git diff --check` | exit 0 |

Joined/browser commands used `PAD_TEST_DIST="$TMPDIR/holoc158-p1-pad-dist"`,
`PLAYWRIGHT_MODULE=/home/delorenj/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core/index.mjs`
and `CHROMIUM_PATH=/opt/google/chrome/chrome`. They ran isolated headless fixture browsers,
not the user's live browser; network, TTS, enrollment execution and private effects were faked.
Full logs remain as scratch `holoc158-p1-{baseline-native,baseline-next,baseline-navigation,native,
navigation,boundaries,api,web,pad-typecheck,pad-unit,pad-build,joined-wheel,joined-ui}.log`
and `holoc158-p1-holoc*.log` (ephemeral, not published evidence).

No push, merge, deploy, restart, install, device/account/permission change, real audio, upload,
Plane action, `git unpushed`, or subagent was used. Ignored worktree build/cache output and
scratch fixture files were regenerated locally; no generated output is part of the commit.
HOLOC-145/126 runtime holds remain: installed delivery, Honda host admission, physical inputs,
viewport fit and audible usability are unverified. Parent final independent quality review
owns the candidate verdict.

## Supervised repair of the failed candidate — 2027-01-01

**Local source repair, awaiting the parent's independent spec and quality re-review. Not shipped,
not driver/runtime acceptance.** The repair commit is the commit containing this checkpoint.
Its parent is the retained reviewed candidate `223a51629f550f52ca61ee7b46c41c4044e9951d`.
Worktree and branch remain `holoc-158-app-menu-local`; base and all original ACs below are retained.
The main checkout's full `runtime/holoc-158-spec-review.md` and
`runtime/holoc-158-quality-review.md` were read without modification, along with the reviewer's
scratch delayed-legacy-confirm reproduction. Both prior verdicts are **FAIL**, not superseded approvals.

### Repairs and regression scope

- **Neighbouring level: every native App menu selection and supported current-page confirmation**
  (`belsky-doctrine`, `nothing-parked-only`). No new destination, parked-only lock, maps, split screen,
  producer, service or release machinery.
- **P1 legacy delivery fence:** the explicit no-`nav` route still drives the legacy renderer,
  but its menu confirmation now requires the completed current menu/selection readback and carries
  a native one-use claim bound to the page nonce and that readback's unique token. The actual
  queued WebView script must consume the claim synchronously **at delivery** before calling the
  old renderer's toggle handler. Cancel, Next/Previous, reopening, host/lifetime invalidation,
  capture, and changed/interrupted speech revoke it. Renderer cancellation and selection speech
  revoke the atomic claim before their Activity UI posts execute. Wrong nonce and replay do not
  consume a valid successor claim. Unrelated UI speech cannot re-admit an interrupted selection.
  Strict `navigation_confirm` retains its renderer-owned exact-target/token/nonce semantics;
  the legacy path is an adapter around historical rendering, not a claim that old pages implement v1.
- **Legacy joined regressions:** both actual constructed no-key controls and WheelSession routing
  hold the real emitted confirmation script, deliver Cancel first, then deliver/replay it after
  close/reopen or another selection. A normal completed legacy confirmation still requests exactly
  one fake pane-a Summary. Capture/send/Crank/audio remain forbidden assertions. The new synchronous
  test bridge consults the actual Java `NativeBridge.consumeLegacyMenuConfirmation`, via a
  fixture-only intercepted synchronous XHR/RPC, rather than granting a fake boolean. Native probes
  also exercise wrong nonce, one-use, and revocation before queued cancellation/selection UI posts.
- **P2 enabled-state recovery:** refresh the native subtree on page capture/terminal events,
  speech/mic transitions, permission offer/results, diagnostic arming/completion/cancel/failure,
  and the existing bounded capture-arming expiry. Its one-shot expiry refresh uses the Activity
  main handler so unrelated diagnostic timer cleanup cannot erase it. Handler-side lock guards
  remain; recording also invalidates native/enrollment selection admission. Actual Activity tests
  exercise recording -> host callback -> stop/cancel/failure/silent/focus-idle/permission-ready ->
  enabled entry and successful no-key click, plus arming expiry, diagnostic cancellation,
  microphone-offer cancellation and fake native permission grant/denial recovery.
- **P2 unknown label budget:** `controlsAllowed` now checks whether `LIMIT_STRING_LENGTH` is
  active, separately from its numeric bound. Active zero/negative/too-short bounds hide native
  controls and selection text; inactive zero and active eight-character bounds remain allowed.
  Unit and actual host-callback/subtree tests cover these cases. Nonvisual destinations remain.
- **SPEC enrollment admission:** completed current guidance grants a separate enrollment-owned,
  exact-list/exact-item capability, not the generic `navigationMenuReady` flag. The real Choose
  control and handler consult it; selection consumes it once before the normal input interruption.
  Interrupted/stale guidance, changed snapshot/context, another owner with identical item values,
  other speech, changed selection, Cancel/pause/reopen and old callbacks cannot lend readiness.
  The real Activity/TTS/control fixture reaches Wingman without hardware keys, completes guidance,
  and queues one enrollment intent through a captured fake executor. No enrollment worker task,
  file/key write, real permission dialog, backend request or device operation executes.
- The vertical layout is unchanged. A compact row was considered, but no speculative physical-fit
  assertion or layout redesign was added to this blocking repair. Actual viewport/Honda fit is unknown.

### Exact verification commands

Run from this retained worktree. Dependencies were already local; no dependency installation was run
in the repair. Native build output and Node dependencies resolve inside this worktree, not main.

```sh
export TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch
export JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64
export ANDROID_HOME=/home/delorenj/Android/Sdk
export JAVA_TOOL_OPTIONS="-Djava.io.tmpdir=$TMPDIR"
# Full forced compilation/unit runs during the repair:
(cd apps/auto && heavy ./gradlew :app:compileDebugKotlin :app:testDebugUnitTest --offline --no-daemon --max-workers=2 --rerun-tasks --console=plain)
# Final compilation/unit run after moving expiry refresh off diagnostic timers:
(cd apps/auto && heavy ./gradlew :app:compileDebugKotlin :app:testDebugUnitTest --offline --no-daemon --max-workers=2 --console=plain)
python3 -B apps/auto/tools/check_review_boundaries.py --navigation-only
python3 -B apps/auto/tools/check_review_boundaries.py
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck
(cd apps/agent-pad && ./node_modules/.bin/tsc --noEmit)
(cd apps/agent-pad && node --test --test-isolation=none src/*.test.ts)
(cd apps/agent-pad && ./node_modules/.bin/vite build --configLoader runner --outDir "$TMPDIR/holoc158-repair-pad-dist")

export PAD_TEST_DIST="$TMPDIR/holoc158-repair-pad-dist"
export PLAYWRIGHT_MODULE=/home/delorenj/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core/index.mjs
export CHROMIUM_PATH=/opt/google/chrome/chrome
python3 -B apps/auto/tools/check_review_boundaries.py --navigation-join
HOLOC158_UI_ONLY=1 python3 -B apps/auto/tools/check_review_boundaries.py --navigation-join
node apps/agent-pad/tests/holoc145-compat.browser.mjs
node apps/agent-pad/tests/holoc145-old-host.browser.mjs
node apps/agent-pad/tests/holoc145-pending-pane.browser.mjs
node apps/agent-pad/tests/holoc145-summary.browser.mjs
node apps/agent-pad/tests/holoc147-summary-navigation.browser.mjs
git diff --check
git diff --exit-code 223a51629f550f52ca61ee7b46c41c4044e9951d -- apps/agent-pad/src apps/agent-pad/tests/holoc147-summary-navigation.browser.mjs
```

| Final repair check | Actual result |
| --- | --- |
| Forced isolated native compilation/unit | exit 0, 1m 42s, all 24 tasks executed, including production and unit Kotlin compilation |
| Exact final source compilation/unit after expiry-handler adjustment | exit 0, 1m 24s; production Kotlin compilation and tests executed (4 tasks executed, 20 up-to-date); 56 suites, **473 tests, 0 failures/errors/skips** |
| Navigation-only actual Activity construction/control regressions | exit 0, including enrollment direct no-key success/negatives, capture/permission/expiry refresh, active zero/negative label limits, and native legacy delivery/queued-UI fences |
| Full native fake-effects boundary suite | exit 0, including microphone/enrollment ownership, call/private-audio admission, capture locks/cancellation, page lifetime, permission results, mapping and speech completion |
| Actual Activity/renderer joined wheel and UI-only checks | both exit 0 against final compiled native classes and the scratch Pad build; strict and legacy normal positives, held/reordered Cancel/reopen/selection/replay/unrelated-speech negatives, zero forbidden effects |
| API/web typechecks | both exit 0 |
| Pad typecheck, unit suite and scratch Vite build | all exit 0; **230/230 tests** |
| HOLOC-145 compatible legacy root, old-host strict mismatch, pending-pane and Summary browser checks | each exit 0; old-host strict mismatch is refusal coverage, not proof of compatibility with an installed old binary |
| Additional HOLOC-147 Summary/navigation browser check | **exit 1 at line 84**, still expecting `Summary text is ready.`; unchanged page source and unchanged test (source-diff check exit 0). Not repaired, suppressed, attributed to this patch or declared passed. No independent base build/run in this repair, so unchanged paths are not a green baseline or proof of root cause. |
| Whitespace / unchanged-page source diff | both exit 0 |

Current-source logs are ephemeral files under `$TMPDIR`, not uploaded evidence:
`holoc158-repair-native-{current,exact}.log`, `holoc158-repair-navigation-exact.log`,
`holoc158-repair-boundaries-exact.log`, `holoc158-repair-joined-{wheel,ui}-exact.log`,
`holoc158-repair-{api,web,pad-typecheck,pad-unit,pad-build}.log` and
`holoc158-repair-holoc{145-compat,145-old-host,145-pending-pane,145-summary,147-summary-navigation}.log`.

Intermediate probe failures were retained in scratch logs: the old test helper expected a fake click
to succeed while locked, and a subsequent attempted bridge event was correctly ignored because that
fixture had already torn down its page in Diagnostics. The regression now invokes the actual Activity
observer, asserts the button is disabled, and separately invokes the handler to assert refusal.
No guard/assertion was removed. `heavy` reported systemd-user unavailable and used its own nice/ionice
fallback. Existing Unsafe/deprecation and npm token interpolation warnings are not suppressed.
An advisor executable is unavailable; no advisor/delegated review is claimed. The parent's mandatory
independent reviews remain the next step.

### Scope and outstanding acceptance

All effects above are fake framework/TTS/network/storage/executor effects or local build/typecheck
effects. Tests do not establish actual Android bridge scheduling, installed binary/current-page parity,
physical/Honda layout, host touch permission, delivered wheel/rotary inputs, Play-trusted installation,
audibility, privacy-safe runtime Summary publication or a real enrollment. The real driver's defect
is **not** declared fixed. HOLOC-145 and HOLOC-126 holds are unchanged. No push, merge, landing, deploy,
restart, installation, device/account/permission/audio operation, artifact upload, Plane write,
`git unpushed`, delegation or main-checkout edit is authorized or performed. The candidate is retained
for one parent re-review.

---

## Prior candidate checkpoint (retained history; both independent reviews failed)

**Prior status (2027-01-01): implemented local source candidate; not runtime acceptance.**
The commit containing this update retains the baseline commit `be1514385bee082ef107a81aefebe1f68e11e8e7`.
No push, merge, landing, deployment, service restart, device operation, account/permission change,
artifact publication, Plane write or `git unpushed` was performed. Independent spec/quality reviews
are the parent's next steps, not completed by this worker. The additional unchanged HOLOC-147
browser regression below fails; the check set is **not all green**.

## Implementation and boundaries

- Neighbouring level: every existing Holocene Auto surface and its current-page actions
  (`belsky-doctrine`), via one Activity control-construction helper, not one destination-specific fix.
- Renamed the entry **App menu**. Its actual production subtree contains the entry, bounded
  selected-option label, **Next**, **Choose**, **Cancel**. Native selection is visible; page-owned
  private readback is never copied into native text. The page retains its own bounded action label.
  No maps or split screen.
- Startup offers one short purpose cue. Opening gives short actionable help once per Activity,
  then only the newly selected option. Initial/open/resume guidance no longer recites Android key
  tokens or asserts that saved mappings establish two physical buttons. Explicit diagnostic
  binding inspection/editing remains a separate existing capability.
- Buttons are constructed by `makeAppMenuControls`, the same helper attached by `onCreate` and
  exercised by the fake-View probe. No delivered media events are needed in the allowed fixture.
  `menuInput` refuses a closed/paused/locked menu, microphone offer, diagnostic arming or capture.
  It enters the existing Activity admission path rather than sending generic page Record/Send.
  Native Choose waits for the exact completed selection readback. Page Choose uses the unchanged
  `AgentPadHost.confirmPageMenu`: strict nonce/token/one-use confirmation, explicit legacy
  compatibility only on legacy URLs. Stale/hidden buttons cannot turn into idle Record.
- Existing default/custom/rotary inputs and protected-key routing are retained. Opening/exploring
  produces no capture/send/Crank. Cancellation clears local page-menu intent even with legacy
  pages that never report closure.
- Construction policy is **not a vehicle permission detector**. Unknown host, unknown/insufficient
  LIMIT_CONTENT budgets (five displayed elements, actual native submenu depth or page depth two),
  or labels too short for App menu fail closed. Root recovery remains available if only a deeper
  menu exceeds the host depth. NO_SETUP/NO_TEXT/NO_KEYBOARD/NO_VIDEO alone do not make destinations
  parked-only; these are bounded action labels, not text messages/editors/setup. Selection labels
  obey maxLabel. Existing nonvisual navigation remains when visual controls are unavailable.
- **Unresolved actual-usability limit:** if the real host cannot expose controls AND delivers no
  usable wheel/rotary inputs, this candidate cannot manufacture an input route. It reports
  unavailable controls rather than claiming navigation works. Fake HostUx/Views are not proof
  of Honda distraction optimisation, host admission, screen fit, actual hardware or audibility.
  HOLOC-145 and HOLOC-126 runtime holds are unchanged; the driver's defect is not declared fixed.

## Current-source commands and results

All commands ran in this worktree; temporary files/logs use the profile scratch below.
Dependency materialisation and shared-package output stayed local to this worktree; no shared
checkout source/build links were reused or modified.

```sh
export TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch
export JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64
export ANDROID_HOME=/home/delorenj/Android/Sdk
export JAVA_TOOL_OPTIONS="-Djava.io.tmpdir=$TMPDIR"
(cd apps/auto && heavy ./gradlew :app:compileDebugKotlin :app:testDebugUnitTest --offline --no-daemon --max-workers=2 --console=plain)
pnpm install --offline --frozen-lockfile --ignore-scripts --virtual-store-dir=node_modules/.pnpm
pnpm --filter @holocene/bloodbank-client... --filter @holocene/org-model build
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck
(cd apps/agent-pad && npm ci --offline --ignore-scripts --no-audit --no-fund)
(cd apps/agent-pad && ./node_modules/.bin/tsc --noEmit)
(cd apps/agent-pad && node --test --test-isolation=none src/*.test.ts)
(cd apps/agent-pad && ./node_modules/.bin/vite build --configLoader runner --outDir "$TMPDIR/holoc158-pad-dist")
python3 -B apps/auto/tools/check_review_boundaries.py
python3 -B apps/auto/tools/check_review_boundaries.py --navigation-only

export PAD_TEST_DIST="$TMPDIR/holoc158-pad-dist"
export PLAYWRIGHT_MODULE=/home/delorenj/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core/index.mjs
export CHROMIUM_PATH=/opt/google/chrome/chrome
python3 -B apps/auto/tools/check_review_boundaries.py --navigation-join
HOLOC158_UI_ONLY=1 python3 -B apps/auto/tools/check_review_boundaries.py --navigation-join
node apps/agent-pad/tests/holoc145-compat.browser.mjs
node apps/agent-pad/tests/holoc145-old-host.browser.mjs
node apps/agent-pad/tests/holoc145-pending-pane.browser.mjs
node apps/agent-pad/tests/holoc145-summary.browser.mjs
node apps/agent-pad/tests/holoc147-summary-navigation.browser.mjs
git diff --check
git diff --exit-code 408c3523f0730d8cd8684a862e5cf4e31a288fab -- apps/agent-pad/src apps/agent-pad/tests/holoc147-summary-navigation.browser.mjs
```

| Check | Actual result |
| --- | --- |
| Pre-edit native compile/unit command | exit 0, 10s, all 24 tasks up-to-date against this worktree's previously fresh baseline |
| Final edited native compile/unit | exit 0, 1m 33s; 56 suites, 471 tests, zero failures/errors/skips; actual Kotlin/test compilation ran |
| Offline pnpm/npm dependencies and shared-package builds | exit 0; no downloads in pnpm run, 394 cached packages reused; Pad npm added 24 packages offline |
| API/web typechecks after local package build | both exit 0 |
| Pad typecheck/unit/scratch build | all exit 0; 230/230 unit tests |
| Full native fake-effects boundary suite | exit 0, including permission/enrollment ownership, calls/private audio admission, locks, mapping, page lifetime and speech completion |
| Navigation-only production-construction probe | exit 0: visible controls/selection, all surfaces, no-key controls, custom mappings/rotary, unknown/limited host nonvisual paths, nested-depth/root recovery, interrupted/stale/cancel/reopen readbacks, stale clicks and arming |
| Joined wheel/Activity/renderer | exit 0: strict and explicit legacy pages, selected pane-b, one fake Summary, stale/repeated confirmations refused |
| Joined UI-only Activity/renderer | exit 0: no hardware events; actual constructed controls, strict and explicit legacy pages, interruption, restricted host, cancel/reopen and one-use fake pane-a Summary |
| HOLOC-145 compat / old-host mismatch / pending-pane / Summary browser tests | each exit 0; legacy protocol compatibility and strict mismatch refusal, target identity/removal/replacement, fake Summary |
| Extra HOLOC-147 pending Summary/navigation browser test | **exit 1**, line 84 expects a “Summary text is ready.” cue after duplicate/replaced pane identity; actual false. Page source and this test have zero diff from base (last command exit 0); this standalone browser test invokes no native candidate code. Not repaired or declared passed. Parent must disposition this unchanged-path failure. |
| Whitespace/diff checks | exit 0 |

Intermediate failures were not suppressed: initial API/web typechecks after dependency installation still
needed generated workspace package declarations; building module-sdk/bloodbank-client/org-model locally
made both pass. Full native probes initially exposed an Unsafe fixture missing production's hostUx
initializer and an assertion pinned to the removed lecture; fixture initialization and exact new-wording
assertions were updated. Expanded navigation tests initially used a short selection key instead of its
delivered hold and assumed Diagnostics refresh left no menu; they now deliver actual repeat events and
explicitly return to Pad before the arming negative. No safety assertions were removed. Final reruns
passed. Playwright-cache Chromium initially failed its sandbox startup; existing system Chrome ran the
sandbox-enabled suites without host permission/configuration changes. No sandbox flags were relaxed.

Captured final logs: `$TMPDIR/holoc158-native-final.log`, `holoc158-api-final.log`,
`holoc158-web-final.log`, `holoc158-pad-{typecheck,unit,build}.log`,
`holoc158-boundaries-final.log`, `holoc158-navigation-final.log`,
`holoc158-joined-{wheel,ui}-final.log`, and `holoc158-holoc*-chrome.log`.
Logs are ephemeral, not published evidence. Native framework/Views, TTS, network and pane effects are
fakes. Compatibility testing here does not establish installed old binary/current page parity.

## Historical baseline checkpoint (retained, superseded by the implementation above)

**Status: incomplete; no source implementation or acceptance candidate. Do not merge, push, deploy, install, or treat this checkpoint as a fix.**

- Worktree: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-158-app-menu-local`
- Branch: `holoc-158-app-menu-local`; base: `408c3523f0730d8cd8684a862e5cf4e31a288fab`.
- Scope: all existing Auto destinations and current-page menu actions; no maps, split screen or unrelated feature changes. No Plane changes, live audio, devices, permissions or private network effects.
- Source diagnosis: `runtime/navigation-ux-20270101-source-review.md` in the main checkout (read-only); `apps/auto/HOLOC-145-SOURCE-ACCEPTANCE.md` describes the landed compatibility contract and its runtime limits.

## Actual checks at the unchanged base

Run from the worktree, with scratch under the active profile:

```sh
export TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch
export JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64
export ANDROID_HOME=/home/delorenj/Android/Sdk
(cd apps/auto && env JAVA_TOOL_OPTIONS="-Djava.io.tmpdir=$TMPDIR" heavy ./gradlew :app:compileDebugKotlin :app:testDebugUnitTest --offline --no-daemon --max-workers=2 --rerun-tasks --console=plain)
python3 -B apps/auto/tools/check_review_boundaries.py --navigation-only
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck
```

- Fresh isolated worktree native build and unit suite: **exit 0**, 24 tasks executed, 2m 23s. Ignored build output was generated only in this worktree; no installed application was modified.
- Existing navigation-only fake-effects Activity/button/MediaSession regression: **exit 0** against the fresh worktree classes. This is existing behavior, not evidence of an HOLOC-158 repair, and its fixture constructs the navigation button independently rather than verifying the complete Activity layout.
- API and web typechecks: **each exit 2**, with missing worktree `node_modules` and errors resolving dependencies (`fastify`, Node types, React). Full captured output: `/home/delorenj/.hermes/profiles/holocene-pm/cache/terminal-output/out-1798836329-1608845-f6f0.log` and `/home/delorenj/.hermes/profiles/holocene-pm/cache/terminal-output/out-1798836333-1608845-6520.log`. Those logs are ephemeral. Not attributed to source or declared baseline failures: dependencies were absent. Recreate local dependencies without touching the shared checkout and rerun.

## Required continuation

1. Implement the bounded App menu with explicit understandable current choice and short progressive instructions, plus operable next/choose/cancel where the host permits; do not infer physical input delivery from saved Android key mappings. Preserve non-touch paths, including current-page actions, and handle no delivered media events without a spoken dead end. Host permission to display or operate controls is not proved merely by a fake fixture or by `HostUx` text flags.
2. Preserve exact-selection completed-readback gating, page nonce/identity and one-use confirmation, cancellation/reopening, rotary/custom mappings, recording/arming locks and microphone/enrollment/audio/call/privacy priorities. Exploring must never record, send or Crank. Respect both legacy page compatibility and strict protocol semantics from HOLOC-145.
3. Add joined fake-effects tests using the actual Activity's constructed controls, MediaSession, speech, page bridge and renderer. Exercise allowed/restricted host states, no media keys, interrupted/stale readbacks, cancellation, mappings, destinations and old/new compatibility. Run freshly compiled isolated native checks and Pad/browser regressions, and rerun API/web typechecks with dependencies present. Record every result, including failures; do not weaken assertions.
4. Commit only explicit owned source/test/doc paths. Obtain separate independent spec and quality review of that exact candidate. Source fixtures are not evidence of Play store delivery, installed bytes, Honda host-permitted controls, physical inputs or audible usability; HOLOC-145/126 retain runtime ownership and holds.

No HOLOC-158 source changes or candidate commit were produced in this checkpoint. No promise is made that the existing behavior satisfies any HOLOC-158 acceptance criterion.
