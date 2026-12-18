# HOLOC-119 native withdrawal checkpoint — incomplete, not deployable

This branch contains an **uninstalled source-only transport and journal**, not an Auto
receipt controller or a complete receipt implementation. The journal persists scope-bound
snapshot history, exact output tokens and receipt retry outcomes in a checksummed atomic
file; its low-level release call assumes that a future controller has independently
confirmed actual output release. It is not wired to a player or trusted for deployment.
`NativeWithdrawalTransport` uses an explicitly provided
native scope and existing credential resolver, denies cleartext outside an
explicit loopback test factory, disallows redirects, bounds response size/time,
and requires the producer's exact semantic receipt echo. It never derives its
scope, endpoint or credentials from the page. No runtime configuration or
credential is provisioned. `SpeechHost` still uses the unconfigured, process-local
`WithdrawalAdmission`; no receipt is sent by the app. The transport's receipt
method does **not** establish eligibility or quiescence and must not be installed
until the remaining barriers below are implemented and independently reviewed.

Remaining blockers for every enrolled native audio consumer:

* Persist the scope-bound complete snapshot history, observed-active bindings,
  retired generations, immutable requests and receipt retry state before any
  eligible effect; missing/corrupt history must fail closed. Never infer
  observed-active from a withdrawal or a page callback.
* Put durable output intents before every queue, native preparation and player
  handoff. Fence queue and stream chunks against the exact identity, and retain
  uncertainty across activity/engine/process replacement. An exception or an
  orphaned intent is not confirmed release.
* Rework `ReplyPlayer` preparation and release: current preparation executes on
  the main thread. The backend now reports release success and the player retains
  failed handles in its own instance, but release itself is still synchronous and
  that registry does not survive host replacement. It is not a receipt barrier.
  A blocked or
  late prepare and failed release must not block stop/destroy, start late, clear
  an intent, or permit a receipt. Confirm all owned handles and outputs released
  before recording settlement. Ensure byte ownership survives all handoffs.
* Compose authenticated snapshots and receipt retries independently of WebView,
  asynchronously and with bounded/fenced completion. No network or disk I/O may
  hold the queue/policy monitor. Use existing credential custody transitions and
  explicitly configured scope; absent configuration remains deny. Do not let a
  web callback provide native settlement or acknowledge the native enrollment.
* Complete restart, failed-release, delayed-preparation, offline/reconnect and
  same-key generation controls through the actual host/arbiter/player boundary,
  including real producer-generated wire. A synthetic producer echo proves only
  wire interoperability. Physical Android driving-path proof requires a separate
  authorized Play-trusted device and is not included here.

The web and native consumers each need their own enrollment, durable history,
output release and receipt; neither may vouch for the other. This checkpoint
changes no web bridge API and must not be used to justify physical removal.
