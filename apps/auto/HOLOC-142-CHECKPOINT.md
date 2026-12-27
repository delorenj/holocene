# HOLOC-142 checkpoint disposition

**Current source disposition:** [reviewed source acceptance](HOLOC-142-SOURCE-ACCEPTANCE.md) supersedes the historical incomplete and review-pending statements below. Release/restoration and provisioning remain separate.

## 2026-12-24 independent-review repair — targeted recheck pending

The reviewer rejected `0333eeeb460ebf237c7380fa77499b6b0c852247` for transient Summary focus and delayed old nonce installation. Leased Summary now uses stop-on-transient-focus-loss; REPLY retains pause/resume. A volatile native document nonce is checked synchronously by `isDigestPageCurrent` both when installing a page nonce and when dispatching a governed Summary lifecycle callback. This does not rely on queued script execution order. Node replays the actual generated replacement installation, delayed old installation, and old callback in that order, plus positive old/new document deliveries; bridge native-fence results are tested separately. A real bridge/host/path/player fake-backend probe checks focus loss releases and terminalizes the old attempt and the successor ends despite old focus, prepare, completion and cancel callbacks. Platform WebView scheduling and actual Android audio remain untested. Parent independent targeted recheck is pending; no release.

After repair: forced offline native suite exit 0 (406 tests, 48 suites); focused authority/attempt/denial/admission/focus tests exit 0; host, grant-only and full boundary runners exit 0; API and web typechecks exit 0. Exact commands and review scope are in the runtime implementation report.

## 2026-12-24 implementation candidate — historical; review rejected

The resumed branch adds a distinct governed Summary bridge and attempt owner, with unique native handles, native V2 admission, page-scoped cancellation, privacy cancellation and recording preemption. `SpeechHost.play` uses the native leased channel path. A source-only explicit `configuredV2` provider constructor is available; it never installs or provisions itself. The historical incomplete sections below are superseded where they say no Summary caller exists. Legacy digest playback remains separate and is not treated as authority. HOLOC-143 owns producer/page publication composition.

Evidence: full forced offline native suite 48 suites/406 tests, zero failures/errors/skips; 17 actual-producer Summary tests. `check_governed_host.py`, grant-only and full review boundary runners exit 0. Both typechecks exit 0. Native authority test exercises producer output, same-key replacement, stale callback/cancel and privacy refusal through the real native path; framework-stub probe exercises actual SpeechHost and NativeBridge, plus old callback script evaluated in Node against replacement and original nonce. Grant fixture now uses real held TTS cue for constructor-owned queued expiry/reset; separate reply identity tests remain intact. See native handoff for boundaries and exact test commands. **Independent review is pending; no main landing or release.**

Limits: tests do not establish Android WebView, focus, audio/device, publication delivery, or installed provider behavior. Evaluation guard is tested after replacement nonce is installed; racing delayed old nonce installation against new-document installation is not proven. V2 journal 10,000-entry/32 MiB liveness and recovery remains prerequisite before continuous provisioning. No live provisioning, audio, deployment or release performed.

## 2026-12-24 resumed integration — historical

Merged landed `origin/main` `4bd5fae1fcf57c24cec693530317ca048a361937` into the retained branch. The single `NativeAudioPath.kt` conflict was resolved by retaining cancellation-before-denial and the V2 trust-failure fence. HOLOC-144 now supplies authenticated V2 Summary expiry/currentness and the native `NativeAudioPath.summary` primitive; the historical missing-authority description below is superseded. This merge does **not** install a Summary lifecycle caller. `SpeechHost.summary` still queues an unlicensed clip, the digest bridge has no authority generation, and `NativeAudioPath.summary` is not the actual delivery caller. All six Summary criteria below remain unmet or unproved. The legacy digest must not be confused with the governed producer.

On the integrated merge, API and web typechecks, full offline native suite, focused actual-producer `NativeSummaryAuthorityTest` (16 tests), and `check_governed_host.py` pass. Grant-only and full `check_review_boundaries.py` both still fail at `grant not queued behind reply` on freshly compiled classes; no coverage was removed. See `HOLOC-142-NATIVE-HANDOFF.md` for continuation and the implementation report in the root runtime directory for exact commands. No source acceptance, device proof, provider installation, journal provisioning, release or speech restoration is implied. The 10,000-entry/32 MiB V2 journal exhaustion and recovery prerequisite remains before continuous provisioning.

Holocene PM (`holocene-pm`), 2026-12-23. **Incomplete; not accepted for main, deployment, release or speech restoration.**

## Preserved source and ownership

- Reviewed candidate: `4f9c1b6051762c1bb78c237932a308de61f9e5ba` on `holoc-142-native-summary-lifecycle`.
- Recovery checkout: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-142-native-summary-lifecycle`.
- Owned source/test/tools and executable checks: [native handoff](HOLOC-142-NATIVE-HANDOFF.md). The changed native admission test `app/src/test/java/sh/delo/holocene/auto/WithdrawalAdmissionTest.kt` is also owned by this checkpoint.
- Producer source from HOLOC-141 is present through `dbf0d740b28ddc402a6d3f234d7c79f1c90de3b0`. Earlier statements that no producer exists are superseded. No native governed Summary admission exists yet.
- Ordinary source-delivery authority permits remote branch preservation. Independent review permits **checkpoint preservation only**, not main landing. This branch is retained, not discarded.

## Actual work and independent review

A supervised coding worker implemented native-owned governed REPLY attempt handles, page ownership/callback nonce guards, targeted cancellation, stale admission suppression and queue/player lifecycle fencing. No Summary was reclassified as REPLY. The independent reviewer rejected the initial candidate after reproducing a stop-all reservation stranded without a terminal callback. The same worker repaired it; re-review of the exact candidate confirmed late grant and denial now terminalize once, permit same-request retry and leave later attempts independent in the composed host fixture. Recording independently cancels active, queued and pending REPLY attempts; a later successor completes despite old callbacks.

The reviewer independently forced the offline Android JVM suite: 46 suites, 381 tests, no failures/errors/skips, exit 0. `python3 -B apps/auto/tools/check_governed_host.py` exited 0 with real host methods, controller/journal/path/arbiter and fake output under framework stubs. API/web typechecks passed in the implementation worker; no independent rerun is claimed. Diff whitespace check passed. Full and grant-only boundary runners each exit 1 at `grant not queued behind reply`; the implementation worker reproduced that same assertion on the freshly compiled unchanged base. Those runners remain **red**, not waived or green.

The reviewer additionally exercised actual SummaryProducer/Authority controlled-clock output through the real native controller/journal/decoder using private fixtures: expiry at the owner's deadline withdraws the generation in a newly fetched authoritative snapshot, but native cached refresh performs no source fetch. Summary remains denied. This is a demonstrated missing contract, not evidence of expired Summary playback.

## Remaining criteria and blocker

All six Summary acceptance criteria remain incomplete: positive generation/attempt Summary admission, full document/WebView replacement, Summary same-key isolation, Summary preemption outcomes, complete Summary privacy boundaries, and their actual current/stale regressions. REPLY fixture success is not Summary completion. The native WebView bridge and delayed JavaScript evaluation replacement probe are still undone. No device, simulator, actual WebView, speakers, live credentials/provider, release, deployment or restored speech was exercised.

[HOLOC-144](https://plane.delo.sh/33god/browse/HOLOC-144/) owns the missing authoritative generation-bound native expiry/currentness contract. Owner: Holocene engineering spanning producer/authority and native. The authority stores the trusted deadline internally but omits it from native snapshot rows; later native admission checks cache. Enabling the Summary channel without an authenticated deadline and ordered earlier invalidation would be unsafe. Define/version this contract on existing authority/coordinator/per-install interfaces, preserve strict legacy consumers, enforce at reserve/queue/player/ongoing output, and test exact deadline, failed refresh, earlier revocation, replacements and confirmed release. Do not infer a deadline from publication time or page input. HOLOC-143 is downstream composition, not this prerequisite's owner. Runtime credential/enrollment/journal provisioning remains separately authorized work.

## Executable continuation

```sh
cd /home/delorenj/code/33GOD/holocene
px --workspace 33god --board 727a2b17-a1dd-46f6-b583-afa5a2d2cdae show HOLOC-142 --json
px --workspace 33god --board 727a2b17-a1dd-46f6-b583-afa5a2d2cdae show HOLOC-144 --json
git fetch origin
cd .worktrees/holoc-142-native-summary-lifecycle
git status --short
git log --oneline origin/main..HEAD
```

Once HOLOC-144 delivers its reviewed source contract, reuse this checkpoint; implement actual Summary-specific admission/attempt lifecycle and the real composed replacement/privacy probes, rerun the handoff checks and obtain independent review before ordinary landing. Preserve all unrelated checkout changes and the HOLOC-139 candidate. Actual deployment/release/speech acceptance remains HOLOC-139. Pillars: Dogfood the Platform (reuse authority rather than bypass it), and `belsky-doctrine` (fence every native attempt, not a single page's key).
