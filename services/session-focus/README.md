# HOLOC-36 publication handoff — NOT installed by the candidate

This is Holocene's consumer of Wingman's `docs/session-focus.md`, not a new action
producer. No events, dispatch, terminal access, duty starts, schedules or new
credentials are added. The code remains fail-closed with no device configuration.

## Verified existing credential interfaces

HOLOC-73 main commits `3cdb9d4` and `90dcaff` establish:

- `apps/auto/.../DeviceCredential.kt`: `DeviceCredentials.fromBuild()` maps
  `BuildConfig.DEVICE_ID`/`DEVICE_SECRET`; the hub adapter already resolves
  `op://DeLoSecrets/Holocene Auto digest device/secret` into native build-time
  `HOLOCENE_AUTO_DEVICE_SECRET` for device `holocene-auto`.
- `services/inbox-watcher/device_credentials.py` and `holocene-pad-digest.env.op`:
  `JEV_DIGEST_DEVICE_HOLOCENE_AUTO` is that same device secret. The API consumer
  accepts this convention and legacy `JEV_DIGEST_DEVICES` map; per-device variables
  override JSON entries. Vault references are read server-side and never compared
  as bearer values. Unresolved, short, malformed or inaccessible configuration
  gives no authorization. SHA-256 fixed-size digests use `timingSafeEqual`.
- `services/inbox-watcher/HOLOC-51-focus.md` records the current narrow HTTPS
  digest ingress pattern. No sibling ingress/configuration was edited here.

The new native `SessionFocusClient.production()` uses this exact credential and
`AgentPadPolicy.URL` HTTPS origin. JavaScript gets a request id/status/body/ETag
envelope only. Sidecar CF credentials stay solely in the API's loopback client.
A page nonce, current `isPadUrl`, Wingman surface and visibility are checked on
admission/completion; navigation/tab switch/pause cancel calls and invalidate
queued work. Cancellation cannot undo an already accepted server mutation: use
stable session UUID and revision/history on reconnect, never blindly replay.

## Parent-owned publication steps (after independent review)

1. Land the exact reviewed branch via normal main workflow. Run API/web checks
   and watch its deploy. This worker has not landed or deployed anything.
2. Ensure the API process receives the two variables in `holocene-focus.env.op`.
   A whole-value `op://` ref is supported directly by this consumer via the
   existing machine `op` router, or an existing `op run` wrapper may resolve it
   in memory. Do not add a new secret, put raw credentials in unit properties,
   write a secret file, or use `/usr/bin/op`. Missing configuration must remain 401.
   The API also needs its existing vault access for the Wingman sidecar fields
   `op://DeLoSecrets/hvdwh33bt2zwmf3u3qcbvz46se/{client_id,credential}`.
3. Run Wingman's reviewed `wingman focus-serve --port 8791` on the API's host.
   It binds **127.0.0.1 only** by upstream design. If a durable process is needed,
   the Wingman owner must provide/review its process supervision. No timer,
   recurring scheduler, duty enablement or action-capable edge route is required.
4. The ingress owner may publish **only** the following on the existing native
   Pad HTTPS origin, routing to Holocene API (4000), not port 8791:
   - `GET /api/session-focus/projects`
   - `GET, POST /api/session-focus/sessions`
   - `GET, PATCH, PUT, DELETE /api/session-focus/sessions/<UUID>`
   Match these paths/methods exactly (UUID shape is enforced by API and native).
   Do not expose `/api` generally, a sidecar port, hands, raw server internals or
   new anonymous proxy. Do not forward browser credentials upstream. Native
   requests carry the existing device bearer; API verifies it on every request,
   including unknown resources/methods. Global CORS does not apply to this scope;
   OPTIONS never returns anonymous 204 and all responses are no-store.
5. Build/publish Pad through its normal owner path **after review** (`mise run
   pad:build` deploys, so was deliberately not used here). Publish Auto only via
   mobile-deploy-hub `mise run deploy` dry-run, then approved non-dry invocation.
   No version bump, tag, release creation or device install was done here.
6. Verify through the eventual public HTTPS route: anonymous/wrong bearer 401,
   no ACAO, unknown/action paths fail, correct native-held bearer GET/CRUD with
   ETag/If-Match, 412 reconfirmation and lost-response reconnect. Check built
   live UI and hub-installed native tab/capture/cancellation with other tabs and
   host restrictions preserved. Those are remaining acceptance gates, not
   established by local fixtures.

Desktop fallback is same-origin fetch with **no bearer in JS**. It gets 401 by
default unless an explicitly approved authenticated ingress provides an existing
identity path. This candidate does not provide an anonymous desktop workaround.
