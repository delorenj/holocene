# HOLOC-36 session focus: publication record

**Installed 2026-12-04** (steps 2-5 below, except the Auto release, which waits on MOBI-54):
- API env: `deploy/systemd/holocene-api.service.d/40-session-focus.conf`, linked into
  `~/.config/systemd/user/holocene-api.service.d/` (op:// references only).
- `wingman-focus.service`: this directory's unit, linked into `~/.config/systemd/user/` and enabled.
- Ingress: `~/docker/core/traefik/traefik-data/dynamic/agent-pad-session-focus.yml`, exact paths and methods only.
- Pad: `mise run pad:build`, so agent-pad.delo.sh serves the Wingman surface.

Verified at the edge: anonymous and wrong-bearer requests get 401 with no ACAO, OPTIONS gets 405,
unrouted paths and methods get 404, and the device bearer gets 200 with `cache-control: no-store`.


This is Holocene's consumer of Wingman's `docs/session-focus.md`, not a new action
producer. For opt-in enrolled installation authentication and the distinct Jev
delegation trust boundary, see `services/inbox-watcher/HOLOC-104-device-registry.md`.
No events, dispatch, terminal access, duty starts, schedules or new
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
   It binds **127.0.0.1 only** by upstream design. Optional Holocene-owned runner:
   `wingman-focus.service` in this directory (not installed/enabled here). It is
   a foreground HTTP service with failure restart only: no timer, survey, duty,
   recurring scheduler, action-capable edge route, or dependency on a duty unit.
   See the executable handoff below.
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

## Optional service-runner handoff (commands for the reviewed landing owner only)

Read-only verification on this host: `command -v wingman` returned
`/home/delorenj/.local/bin/wingman`, resolving to
`/home/delorenj/.local/share/uv/tools/wingman/bin/wingman`; `test -x` passed and
`/home/delorenj/.local/bin/wingman focus-serve --help` returned the real
`--port PORT` interface without starting a process or resolving credentials.
The user unit uses `%h/.local/bin/wingman` and explicit PATH including the
existing `%h/.local/bin/op` router. Recheck that installed executable against
the reviewed Wingman source before publication; do not assume a checkout change
updates a uv-installed tool. WorkingDirectory is the existing `%h/code/Wingman`.
The process reads existing Wingman state/config and holds its sidecar pair in
memory; the unit contains no secrets, new credential refs, duty activation or
scheduler. It must share the API's host/loopback namespace.

After independent review and accepted landing, the owning operator may run from
the Holocene checkout (these install/start commands were **not** run here):

```sh
systemd-analyze --user verify services/session-focus/wingman-focus.service
install -D -m 0644 services/session-focus/wingman-focus.service \
  "$HOME/.config/systemd/user/wingman-focus.service"
systemctl --user daemon-reload
systemctl --user enable --now wingman-focus.service
systemctl --user is-active wingman-focus.service
# An unauthenticated request must be 401, not a monitoring result.
curl --noproxy '*' -sS -o /dev/null -w '%{http_code}\n' \
  http://127.0.0.1:8791/v1/session-focus/projects
```

There is no `.timer`, duty dependency, survey/voice/hands startup or edge
publication in this template. A refused start due to missing existing vault
access is a blocker, not permission to mint/relax credentials. Stopping this
service stops only the focus HTTP scope; it must not stop global Wingman duty.

## Pending-create and monitoring recovery

The native prefs allowlist includes separate `wingman.pending_create_id` and
`wingman.pending_create_draft` keys; the latter contains the exact UUID-bound
text and ordered picks (native cap: 65,536 UTF-16 characters; wire cap: 64 KiB).
A confirmed
`wingman.session_id` is not overwritten until session readback succeeds.
On cold start a pending UUID is GET-only until the authenticated loopback
producer returns `404 {"error":"session not found"}`. Only then does the UI
restore the draft and offer **Reconfirm create with same UUID**. Reconfirmation
GETs again before POST. 503, 401, generic ingress/router 404, invalid ETag or
lost response never trigger automatic creation/replay. Native/JS storage
readback must confirm the exact draft/id before POST (old hosts fail closed).

Retained guidance remains visible on refresh failure, but monitoring switches
to unavailable/historical immediately. Rendered observations also expire using
Wingman's own `max_age_seconds`, `as_of` and `observed_at`, including while a
refresh is stalled. This is page presentation expiry only: no watcher,
classifier, duty inference, or monitoring scheduler is added.
