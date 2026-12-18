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

The shipped Android Application does not implement `ReplyPlayerAuthorityProvider`,
so it remains fail-closed before LIST/download/playback. A trusted native
Application can supply an HTTPS `/v1/withdrawal` endpoint bound by its adapter to
one route/enrollment and a `ReplyCredentialGate.forScope(route, enrollment)`.
Custody must use that canonical process gate's `change` fence for every durable
local replacement or revocation, including same-value replacements, and publish
the selected value through `replace` within that transition. The gate atomically registers the
actual HTTP call; transitions cancel it and invalidate late responses. Snapshot
validation and durable state commit are fenced with the same gate. Previously
committed server-side POSTs cannot be undone by cancellation. This gate does not
create, store durably, enroll or revoke a registry credential; secure custody and
cross-process coordination remain prerequisites. No UI, Intent, WebView or
preference enables it. The client disallows redirects, cleartext and
connection-failure retries (`retryOnConnectionFailure(false)`); it does not
claim to suppress every HTTP-level re-request.

`ReplyPlayerEnrollment.bootstrap(context, config, guard)` is a separate explicit
native first-enrollment operation, never called by ordinary service startup. It
requires an authenticated scoped snapshot and an external, atomically consumed,
durable one-shot first-enrollment claim before creating a marker-first version-2
journal. Missing, corrupt, partial, wrong-scope or already present state is not
reset. Losing both local files or clearing app data cannot prove first enrollment;
the guard must live outside that failure domain and refuse previous or uncertain
claims. No real guard implementation is installed here: host custody must provide
one before enabling this API. Once consumed, even a failed bootstrap remains held
for external recovery. Journal provisioning, endpoint exposure, provider enablement
and runtime rollout remain separate work; none was performed here. Older journals
do not silently migrate and orphan output obligations are never discarded.

The journal's only commit point is the atomic rename of `withdrawal-ledger.new`
over `withdrawal-ledger`. A `.new` file beside a valid marker and a ledger that
decodes for exactly this route/enrollment is therefore never authoritative: it is
residue of an ordinary save that was killed or failed before the rename. The next
`load` or `save` (every poll, reserve, clear, acknowledge and refresh) discards
that residue under the store lock and carries on with the committed ledger. It
adopts nothing from it, resets nothing and rewrites nothing, and an unchanged
ledger is not rewritten or fsynced at all. A save that fails without killing the
process removes its own `.new`. Recovery is deliberately **not** attempted, and the
journal stays denied with every file left as found, for: a `.bak`; a `.new` that is
not a plain file; a `.new` beside a missing, empty, partial or wrong-scope marker;
a `.new` beside a missing, empty, damaged or foreign ledger; and every state during
first enrollment. Those need external recovery. The one-shot guard stays consumed, so
bootstrap is refused until the operator restores the journal files. Recovery
assumes one process owns the journal directory; cross-process coordination is
still custody's prerequisite.

`ReplyFirstEnrollmentGuard.claim` runs after the authenticated snapshot is
validated and while the credential gate's lock is held (the same fence that makes a
late response lose to `replace`). A host guard must not wait on a lock that a
thread calling `replace`/`change` can be holding, and a slow `claim` delays
revocation by that long.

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

Private JVM checks use synthetic object bytes and playback through the service
factory. `ProducerInteropTest` also invokes the real Python Coordinator,
Authority and Adapter with a typed synthetic Principal in private user/network
namespaces; an OkHttp interceptor bridges requests to the adapter rather than
opening a socket. It tests producer wire, exact receipt echo and same-key reuse,
not TLS, an actual Android process crash, MediaPlayer or a real device. Android
MediaPlayer/device audio routing and distribution are separate runtime acceptance.
Mobile versions ship only through mobile-deploy-hub; this ticket does not bump
or install a version.
