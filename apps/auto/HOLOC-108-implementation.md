# HOLOC-108 supervised implementation checkpoint — incomplete, not review-ready

- Base: `0d180659e088e537bca53355bfab79b99eba232e`; branch `holoc-108-enrollment-needed`; worktree `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-108-enrollment-needed`. This file and candidate source are identified by the containing commit.
- No push, merge, release, production configuration, live enrollment, credentials, permissions, board writes or device install. Shared main runtime notes are not owned by this task. `belsky-doctrine`: target is every credential-less Auto installation, not only Wingman.

## What is implemented

Native access state uses the existing application-owned resolver/controller and distinguishes usable credentials, enrollment-needed and recovery-needed. Wingman selects a native enrollment message instead of a web reconnect when missing a credential. A native parked action and wheel-menu routes call existing `start`/`check` off the UI thread. Pending short code is read digit by digit with the `/auto/enroll` phone-approval direction. Controller completion rechecks the existing resolver and allows the normal Wingman surface. Native authenticated transports and durable storage are unchanged.

## Acceptance mapping and known gaps — do not mark accepted

1. **Incomplete:** the explicit missing-credential state is shown on Wingman, but Agent Pad's digest consumer still presents generic unavailable instead of an actionable enrollment state. The requirement applies to every Auto install and private consumer.
2. **Partial:** native Wingman start/check controls and phone directions exist; recovery paths need more precise action availability and live approval is owner-held. Pending/uncertain/reset paths need composed verification against actual controller custody states.
3. **Partial:** wheel routes and spoken output are wired but no end-to-end driving invocation, audio delivery or real input proof was run. The driver can lose enrollment menu on navigation/mode changes; re-entry and speech arbitration need adversarial verification.
4. **Partial:** usable credential state takes precedence over enrollment phase, preserving ordinary WebView connectivity error handling. No real joined failure test proves every transient network/service condition.
5. **Partial:** completion dynamically rechecks resolver and restores Wingman. The new tests assert presentation but do not exercise actual Activity/controller transition.
6. **Existing boundary preserved, not newly proven:** private client admission/credential code unchanged; existing HOLOC-107 tests run. The new enrollment UI has not been joined to both private transports and checked for stale digest or admission behavior.

Known candidate issues for continuation: recovery-needed currently shows a generic start/check button even if reset/repair is required; `showEnrollment` on a driving-to-parked transition requires lifecycle testing; Activity destruction and asynchronous enrollment completion need precise ownership tests. Selection of Wingman by non-menu driving inputs must be checked. The message for a missing credential can mask an unrelated main-frame error on Wingman; the interaction must be tested without changing failure classification. These are reasons this checkpoint is explicitly **not** an implementation handback.

## Actual checks

- `heavy pnpm install --offline --frozen-lockfile --ignore-scripts`: exit 0, generated ignored worktree dependencies.
- Initial API/web typechecks: exit 2 each before workspace package builds (output redirected into shell-selected location, unavailable); after `heavy pnpm --filter './packages/**' -r build`, `heavy pnpm --filter @holocene/api typecheck` and `heavy pnpm --filter @holocene/web typecheck`: all exit 0. Existing `${NPM_TOKEN?}` npm config warning.
- Sanitized Gradle `heavy env -u HOLOCENE_AUTO_DEVICE_ID -u HOLOCENE_AUTO_DEVICE_SECRET -u HOLOCENE_AUTO_RELEASE_KEYSTORE -u HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD -u HOLOCENE_AUTO_RELEASE_KEY_ALIAS -u HOLOCENE_AUTO_RELEASE_KEY_PASSWORD ANDROID_HOME=/home/delorenj/Android/Sdk ./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug --offline --no-daemon --max-workers=4 --console=plain`: exit 0. XML: 34 suites, 301 tests, 0 failures/errors/skips. Initial run failed one existing exhaustive spoken-route test; updated its dynamic route enumeration and reran. Test counts include four new presentation-level tests, not all six integrated acceptance criteria.
- `git diff --check`: exit 0. Build/test/dependency outputs are ignored and uncommitted in this worktree.
- `open-capture assess-pr` returned visual; no screenshot: native app, no safely isolated installed candidate available. No live browser used. `adb devices -l` listed a phone but no Honda simulator; no device operation performed. Play-trusted Honda simulator driving evidence requires a genuine Play-trusted install of the reviewed candidate and appropriate owned/leased simulator; not authorized in this initial phase. Do not substitute debug installer attribution.

## Resume

Continue in this worktree, retain this checkpoint, complete every-install presentation and composed regression tests for all six criteria, exercise real activity-to-controller/driving dispatch and request gating, rerun invalidated checks, and obtain independent review. HOLOC-106 production activation and credentials remain owner-held. Do not push/merge/deploy before parent authorization.
