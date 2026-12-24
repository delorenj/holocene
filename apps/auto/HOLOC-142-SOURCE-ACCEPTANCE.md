# HOLOC-142 reviewed source acceptance

Holocene PM (`holocene-pm`), 2026-12-24. Independently reviewed implementation: `d5b6cb978ab00cf835cad2880088bc0d2657a446`, against main `4bd5fae1fcf57c24cec693530317ca048a361937`. This disposition supersedes the historical incomplete/review-pending checkpoint sections for source acceptance. Ordinary source landing is authorized by standing owner policy; release deployment is outside this ticket.

## Acceptance evidence

1. **Admission:** governed Summary has a separate bridge/channel and opaque native attempt identity. Actual producer-backed V2 generation/content authority tests and composed bridge/host/path tests exercise accepted and refused attempts. No Summary is reclassified as REPLY.
2. **Replacement:** page cancellation and native execution-time document currentness prevent old callbacks or cancellation changing the successor. Actual generated scripts replay new installation, delayed old installation and old callback, plus both positive document controls.
3. **Same-key reuse:** producer-backed distinct-generation and composed same-generation/new-attempt tests show old preparation/completion/cancellation do not affect the successor.
4. **Preemption:** recording and transient-focus loss terminalize the prior Summary independently; successor completes despite stale focus, preparation, completion and cancel callbacks. REPLY pause/resume policy remains unchanged.
5. **Privacy:** bounded synthetic checks verify Summary content, encoded bytes and authority delivery key absent from lifecycle scripts and captured host diagnostics. Admission and cancellation use privacy gates; emitted attempt handles are opaque.
6. **Regression coverage:** native unit suite and actual compiled host/boundary probes cover current/stale controlled schedules. These are source-level tests with fake media/framework, not physical playback or a complete external diagnostics audit.

## Independent review

A reviewer who did not implement the change rejected initial candidate `0333eeeb460ebf237c7380fa77499b6b0c852247` after actual-path transient-focus and conditional delayed-script reproductions. The same implementation worker repaired both. The independent reviewer accepted exact `d5b6cb978ab00cf835cad2880088bc0d2657a446` after inspecting the repair and rerunning `python3 -B apps/auto/tools/check_governed_host.py`. No remaining source blocker was reported. Detailed owning-PM records: `runtime/holoc-142-resume-independent-review.md` and `runtime/holoc-142-resume-final-independent-review.md` (local operational records, not release artifacts).

## PM execution on the exact repaired source

From the isolated candidate checkout:

- `pnpm --filter @holocene/api typecheck` and `pnpm --filter @holocene/web typecheck`: each exit 0. Existing npm environment warning did not fail typechecks.
- From `apps/auto`, `heavy env JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 ANDROID_HOME=/home/delorenj/Android/Sdk JAVA_TOOL_OPTIONS=-Djava.io.tmpdir=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch ./gradlew :app:testDebugUnitTest --offline --no-daemon --max-workers=2 --rerun-tasks --console=plain`: exit 0, all 24 tasks executed. XML readback: 48 suites, 406 tests, zero failures/errors/skips.
- Sequentially after that fresh compilation: `python3 -B apps/auto/tools/check_governed_host.py`, `python3 -B apps/auto/tools/check_review_boundaries.py --grant-cues-only`, and `python3 -B apps/auto/tools/check_review_boundaries.py`: each exit 0. Framework probes emitted expected Unsafe warnings.
- Scoped diff whitespace check exit 0; candidate checkout status clean before this documentation record. `open-capture assess-pr` returned `non_visual`; no screenshot claimed.
- Separate scratch-copy forwarding-mutant sensitivity was not rerun; no claim that it passed.

## Delivery and remaining boundaries

Parent lands only reviewed source and this disposition, verifies remote ancestry, then closes the source ticket. HOLOC-143 owns downstream preserved-candidate/private interoperability composition; HOLOC-139 owns restoration/release. No mobile install/release, provider activation, enrollment, credential/permission change, journal provisioning, real WebView/Android focus or audible output occurred. The disclosed V2 journal 10,000-entry/32 MiB capacity/recovery prerequisite remains before continuous provisioning. Source acceptance does not waive that prerequisite.

Basis: Dogfood the Platform and `belsky-doctrine`: one native governed-attempt lifecycle fence for every Summary, using existing authority rather than page-provided trust.
