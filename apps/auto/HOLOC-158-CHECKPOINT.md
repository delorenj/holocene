# HOLOC-158 local-only implementation checkpoint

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
