# HOLOC-144 source acceptance

Reviewed source candidate: `2486dd1404e475c3af62c368cb925935bbc75d9c`.
Base: `5267ee582015ecd05b889df7b8390a6fbdad308f`.

This record is documentation only. Implementation was delegated to supervised coding workers; independent review was performed by a separate worker. Holocene PM verified the actual candidate, remote branch, diff, owned-path cleanliness and required checks before landing. Source acceptance is not deployed speech restoration.

## Acceptance criteria and evidence

1. The existing authority/coordinator exports explicit authenticated V2 installation-bound snapshots with immutable generation/content/deadline binding. Request-start wall and elapsed timing enforce exclusive currentness/expiry; cache replay cannot renew the lease. Earlier invalidation preserves authority transaction ordering. Remote currentness is explicitly bounded by an at-most-five-second lease or earlier generation deadline, not instantaneous network revocation.
2. V1 remains strict and default; V2 is explicitly negotiated with no downgrade. Missing/malformed/foreign/rolled-back/equivocating/unavailable authority fails closed. Restart preserves history but cannot restore a live monotonic lease from disk.
3. `NativeSummaryAuthorityTest` runs actual producer/coordinator/authority/adapter output through native transport, decoding, journal, controller, admission and output ownership using disposable state and a fake physical backend. Tests cover fresh positive admission, exact/late expiry, queued/preparing/playing expiry, delayed/missing/in-flight refresh, earlier withdrawal/context changes, same-key replacement and confirmed release before receipt. Regressions also cover failed-then-successful refresh before owner dispatch and exactly-once unavailable denial for pending V1/Summary grants.
4. Independent review accepted the exact source candidate below. `HOLOC-144-PARTIAL.md` is the executable source-contract handoff despite its retained historical filename; `check-holoc144-source.sh` runs the required checks. HOLOC-142 owns lifecycle/SpeechHost composition. No credentials, enrollment, permissions or production journals were provisioned, and no deployment/release/restored-speech claim is made.

## PM checks on the exact source candidate

From the isolated candidate worktree, `git fetch origin`, actual HEAD and main resolution, owned status and `git diff --check origin/main...HEAD` succeeded. Then `./services/inbox-watcher/check-holoc144-source.sh` exited 0:

- Real bwrap network-isolated watcher checks: 83 tests, OK, exit 0.
- API and web typechecks: both exit 0.
- Android `:app:testDebugUnitTest --offline --no-daemon --max-workers=4 --rerun-tasks`: build successful, exit 0. Independent review aggregated 46 suites / 395 tests, no failures, errors or skips.

Observed warnings: Python SQLite ResourceWarnings, npm unset NPM_TOKEN interpolation, existing Kotlin warnings. Earlier rejected candidates were repaired, not represented as accepted. The final independent check and PM run passed.

`open-capture assess-pr` classified the source-contract changes non-visual. No rendered UI changed or screenshots were required. No generated audio or real playback was used.

## Independent verdict (faithfully retained)

Reviewer: independent delegated worker `sa-0-21133016`; implementation was performed by different workers/Codex carrier. Final report:

**Verdict: ACCEPT the source candidate** `2486dd1404e475c3af62c368cb925935bbc75d9c` against base `5267ee582015ecd05b889df7b8390a6fbdad308f`. No remaining actionable blocker found in this targeted recheck. This is source acceptance, **not** main landing, installed-provider acceptance, deployment, or restored live speech.

- Reran both previous pending-grant probes against the exact candidate's freshly built classes, changing their scratch assertions from defect observation to the expected corrected result. Real V1 reply and actual SummaryProducer → authenticated native Summary paths both returned **exactly one** `withdrawal_authority_unavailable`, with `playing=false`, `phases=[]`, `tokens={}`, and `clips=0`. A second owner-queue pump produced no duplicate callback. Both probes exited 0. They use synthetic bytes and a fake backend, not physical playback.
- Reran the original coalesced failed→successful refresh-before-owner-pump probe: initial playback was true, the failed refresh made trust null, the next refresh restored trust, and **after pump the old output was no longer playing**; exit 0. The full suite's `failedThenRenewedBeforeOwnerDispatchHaltsAndRetainsReleaseFence` exercises refused release and asserts no receipt/same-key replacement until release confirmation, then `released` → `receipt`.
- Reviewed the delta from rejected `84eb785...`: the only production change separates intentional stop/reset's silent discard from trust-epoch mismatch's discard plus denial. New V1 whole/first/later-chunk and Summary tests include callback counts, stop/reset precedence, successful-renewal controls, and independent retries. Cumulative prior source review and original bounded lease contract remain applicable.
- Independently ran `HOLOC144_LOG_DIR="$TMPDIR/holoc144-final-review" ./services/inbox-watcher/check-holoc144-source.sh` from the candidate worktree root: **exit 0**. Captured output: private bwrap watcher **83 tests passed**; API and web typechecks **exit 0**; full native Gradle stage **exit 0**. Immediate XML aggregation: **46 suites, 395 tests, 0 failures/errors/skips**. The full run included the two focused suites: **19 V1/controller + 16 joined Summary = 35 tests**, all passing. This is the full-run selection, not a separate focused rerun.
- Candidate HEAD and clean worktree verified; remote branch still exactly `2486dd1...` and remote main still the named base. `git diff --check BASE HEAD` exit 0. Gradle wrote build/test caches only; no application-source edits, commit, push, board changes, live services, real credentials, real audio generation or physical playback. Existing SQLite ResourceWarnings, npm interpolation warning and Kotlin warnings were observed.

## Remaining integration boundaries

- Currentness is a bounded authenticated at-most-five-second request-start lease or earlier generation deadline, subject to owner ordering, UTC/elapsed assumptions and normal dispatch scheduling.
- Journal history's 10,000-entry / 32 MiB limit remains a pre-provisioning sizing/recovery prerequisite for HOLOC-142/composition, not permission to enable continuous refresh blindly. Preserve fail-closed behavior and existing durable output tokens; do not reset journals as a shortcut.
- HOLOC-142 owns actual Summary lifecycle/SpeechHost integration and installed driving-path evidence. HOLOC-139 owns remaining runtime delivery. This source ticket grants no runtime provisioning or deployment.
- Required source caches/build output were worktree-local and untracked. Shared checkout's pre-existing `.project.json`, event log and runtime changes were left untouched. Global `git unpushed` contains unrelated repositories/worktrees; no authority to clean them was inferred.

Basis: `belsky-doctrine`, Dogfood the Platform, Build LEGO Not Statues — one existing authority/native seam for all governed Summary generations, not a special-case bypass.
