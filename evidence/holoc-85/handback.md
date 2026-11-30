# HOLOC-85 verified handback

Recorded by holocene-pm, 2026-11-30.

## Delivered

- Reviewed implementation landed and pushed to main: https://github.com/delorenj/holocene/commit/343053b2c9e2a5d74de22d75f0ec6020ec214e31
- Production main-push workflow succeeded: https://github.com/delorenj/holocene/actions/runs/46447533686 . Its deployment ref is the implementation commit. The job correctly skipped API rebuild/restart and web recreation because only tooling, tests and evidence changed; no manual restart was performed.
- Live API `/health` returned `{"ok":true,"service":"holocene-api"}`. Public `https://holocene.delo.sh/` returned HTTP 307 to accounts.google.com after landing.
- Exact-candidate independent review approved landing with no acceptance blocker. Reviewer reran the 24-test Auto hub suite, both API/web typechecks, actual hub checkApp/gate conformance, five actual mise refusal entrypoints and private fixture mutation refusal. All passed. The implementation worker did not perform this review.
- Parent independently reran the actual hub checkApp/gate runner against the exact committed candidate: CHECK_TASKS OK, CHECK_SHIP OK, CHECK_APP_OK, GATE_CHECK_CONFORMANCE_OK.
- After push, Node v24.15.0 executed the reviewed hub candidate's actual `tools/conformance.mjs`, reading every app from remote main. Exit 0, all seven policy apps returned CONFORMANCE_OK: tower-of-lost-things, green-in-between, gruvato, navi, earshot, shortwave, holocene. Hub source remained at babc8d8b43015481057f8ae9e3b9419f913ede03 and was not edited or released.

## Acceptance criteria

1. All conflicting mutation implementations and callers were removed, including the patch alias and direct legacy script bump/set/sync paths. Five explicit exit-2 tombstones prevent parent mise task inheritance from restoring mutation behavior. They do not invoke wrappers or mutations. Read-only web version commands, app versions, canonical mobile caller, deploy/ship and web/API deployment behavior are unchanged. Hub scanner unchanged.
2. Actual hub checkApp and gate conformance passed on the candidate, then all-policy-app remote-main conformance passed after landing. API/web typechecks and Auto hub regression suite passed. Earlier remote-main conformance failures in README.md describe the genuine pre-landing result, not the final status.
3. One independent review completed before main landing. Main-push delivery succeeded and live web/API checks remained healthy. MOBI-54 owns target-aware host tooling rollout, activation, release and all-app strict dry runs; this ticket did not perform or claim those steps.

## Non-blocking review finding and claim correction

The original candidate README says a `gittag` manifest entry is "refused." More precisely, the reader emits an unsupported-entry diagnostic and never reads or writes tags, but existing error suppression lets current/check return success; files lists entries without validation. The independent reviewer reproduced this only in a private malformed-manifest fixture. The committed manifest contains only `json package.json`. This does not restore a mutation route or block HOLOC-85. Strict malformed-manifest exit handling was not added to this narrow repair; the claim here supersedes the imprecise sentence in the historical candidate record.

## Ownership and preservation

Only the seven implementation paths listed in README.md and this handback record are owned by this ticket. They were inspected clean after landing. Unrelated Bloodbank event-log and runtime note changes in the shared checkout were preserved. `git unpushed` reported unrelated fleet work; no such changes were staged or altered. The ticket worktree is to be removed after preserving its ignored verification logs in the PM profile scratch. No mobile bump, tag, artifact publication, install, hub source mutation or credential change occurred.

Decision basis: belsky-doctrine (retire the whole neighboring mutation surface, not merely four scanner matches) and Dogfood the Platform (reuse the hub's unchanged policy/conformance authority).
