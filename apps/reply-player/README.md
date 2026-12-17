# Reply Player

Deterministic voice-out for Hermes agent replies. This app remains independent
of Holocene Auto. It polls the `holocene-auto/replies/` LIST, chooses the newest
eligible immutable generation, and plays one verified local object at a time.
Pausing stops/releases playback; resuming selects the newest eligible reply.
The completed-key cursor prevents draining an older backlog, while a new
immutable generation can still reuse that same key.

## Withdrawal admission (HOLOC-122, source only)

`ReplyWatcherService.createPipeline` composes the actual `ReplyPipeline` used by
the foreground service. The same seam accepts private synthetic authority,
object transport, playback and storage doubles in JVM tests; tests do not use
microphones, devices, real audio or live endpoints.

* Each listing, download, prepare and start obtains a fresh complete
  `earshot-withdrawal.v1` decision. LIST entries must match the **captured**
  immutable generation's size and LastModified (UTC epoch milliseconds).
* Downloads are raw bytes, defensively copied **before** digest validation or
  later authority callbacks. `VerifiedReply` keeps private storage and exposes
  only copies; adapters cannot change its verified internals. The native adapter
  checks the final local payload again before giving its descriptor to MediaPlayer. No object URL or
  range-stream bypass reaches playback.
* A strict decoder and atomic durable journal retain revision, byte-identical
  same-revision wire, immutable metadata, retirement, request binding and
  observed-active generations across restarts. Version 2 also records exact
  in-flight output tokens before any native preparation. A generation cannot resurrect;
  a **new** generation may legitimately reuse its key.
* The existing poll loop refreshes preparing/active playback every 250 ms.
  Withdrawal, indeterminate authority, read/persistence timeout or failed refresh
  stops/releases the player. An unchanged successful refresh keeps it playing.
  Preparation runs off-thread on a shared consumer native lane, with its deadline
  starting before the native call. Pause, stop and destroy do not wait for it;
  late handles are cancelled and released, never started. Only a started, naturally completed generation
  is marked played, never a denied/prepared/withdrawn one.
* Receipt attempts occur only for durable observed-active retirements and after
  stop/release. Failures retry on subsequent existing polls; repeated receipts
  are idempotent at the authority. Replies must echo exactly the bound fields
  (JSON ordering is immaterial). Engine replacement uses the same canonical
  journal scope and retains actual prior handles until confirmed release. Failed
  release or a late pending handle blocks receipts across replacement; subsequent
  existing polls can recover the same handle when release succeeds. A durable
  orphan token with no matching live owner remains uncertain, not acknowledged.
  No receipt confirms other consumers.

The **actual shipped constructor has a null authority**, so it fails closed
before LIST/download/playback. There is no Intent, WebView, preference, environment
or UI switch that turns the positive seam on. `AtomicAdmissionStore` refuses a
missing/corrupt runtime journal; it does not silently re-enroll after data loss.
Authenticated transport, explicit enrollment/scope, journal provisioning and
runtime rollout belong to HOLOC-120 / parent HOLOC-119, not this source ticket.
No real deployment or playback is claimed. Older journal versions fail closed;
there is no silent migration that discards unresolved output obligations.

The independent rejection of `59c91be` is preserved verbatim at
`services/upload-proxy/evidence/HOLOC-122-review-59c91be.md`. Its three findings
are repaired with composed service/lifecycle regressions; independent re-review
of the replacement candidate is still required.

## Private source checks

```sh
export TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch
cd apps/reply-player
ANDROID_HOME=/home/delorenj/Android/Sdk \
GRADLE_USER_HOME=/home/delorenj/.gradle \
heavy bash ./gradlew --offline --no-daemon :app:testDebugUnitTest
```

Tests are JVM-only, with synthetic wire, in-memory durable-store doubles,
synthetic XML/raw bytes and a fake player through the real service factory.
Android MediaPlayer/device audio routing and distribution are separate runtime
acceptance, not inferred from those tests. Mobile versions ship only through
mobile-deploy-hub; this ticket does not bump or install a version.
