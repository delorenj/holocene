# Public stream check

`check.mjs` checks that a Holocene module stream reaches a signed-in browser over the public path within latency bounds:
Cloudflare's edge, the cloudflared tunnel, Traefik (`google-auth@file`), Next's `/api/modules/*` rewrite, the API's
SSE relay, then the upstream service. It drives the signed-in Chrome through Kapture (`http://127.0.0.1:61822`):
it opens its own tab on the stream URL (Chrome renders `text/event-stream` as growing text), polls the tab's DOM,
notes when each SSE frame is first seen, and asserts

- the first `ping` within `--ping-within` seconds of opening (default 20), and
- for each `--change <cmd>`, a frame of `--event` (default `status`) whose data contains `--expect <text>`, or no
  longer contains `--gone <text>`, within `--frame-within` seconds (default 2) of the command's exit. The time from
  the command's start is printed too.

`--expect`/`--gone` assume each frame carries the module's full state, as mobile-deploy-hub's `status` frames do (so
a frame without the id means the change happened); on a stream of deltas use `--expect` with text only the change
produces. It never reads or copies cookies, and it always closes the tab it opened. Sign in to Holocene in Chrome first.

## When to re-run

After any change to Traefik or its middlewares (`~/docker/core/traefik`), the cloudflared image or tunnel config,
Cloudflare settings for `delo.sh` (caching, compression, Rocket Loader, buffering), or Next / `next.config.mjs`.
A hop that holds frames longer than the relevant ping or change bound causes the check to fail. Buffering shorter
than the bound may pass and is within what this check and the epic's 2 s change bound accept; the check does not prove
that no buffering occurs. A run with no `--change` proves the ping bound only.

## Running it

```sh
# mobile-deploy-hub (Story 16.6): an S24 Lease and its release must each show in a status frame within 2 s.
id="l-$(openssl rand -hex 6)"
release="hub-device release $id --resource s24 --holder holocene-public-stream-check"
mise run check:public-stream -- --url https://holocene.delo.sh/api/modules/mobile-deploy-hub/stream \
  --change "hub-device lease s24 --no-connect --wait 0 --for 10m --why 'public-path check' --holder holocene-public-stream-check --id $id --json" --expect "\"$id\"" \
  --change "$release" --gone "\"$id\"" --cleanup "$release"

# Candybar's task stream: the ping bound only.
mise run check:public-stream -- --url https://holocene.delo.sh/api/modules/candybar/tasks/stream
```

Output is `PUBLIC_STREAM …` lines, then `PUBLIC_STREAM_OK` (exit 0), `PUBLIC_STREAM_FAILED <reason>` (exit 1), or
`PUBLIC_STREAM_SIGNED_OUT <reason>` (exit 2: sign in to Holocene in Chrome). `--cleanup <cmd>` runs on any failure;
`--json` prints the result as one JSON line. Arrival is first-seen at a poll (`--poll-ms`, default 100) on a
monotonic clock, so a latency over-reports by at most one poll interval plus one Kapture DOM read (tens of ms). Each
Kapture call is bounded at 60 s and each command at 120 s; a change still running when the check fails settles before
`--cleanup` runs. Tests: `node --test tools/public-stream/*.test.mjs` (in CI).
