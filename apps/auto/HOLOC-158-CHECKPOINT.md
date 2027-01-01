# HOLOC-158 local-only implementation checkpoint

**Current status (2027-01-01): implemented local source candidate; not runtime acceptance.**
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
