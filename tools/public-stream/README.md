# Public stream check

`check.mjs` proves that a Holocene module stream reaches a signed-in browser over the public path without buffering:
Cloudflare's edge, the cloudflared tunnel, Traefik (`google-auth@file`), Next's `/api/modules/*` rewrite, the API's
SSE relay, then the upstream service. It drives the signed-in Chrome through Kapture (`http://127.0.0.1:61822`):
it opens its own tab on the stream URL (Chrome renders `text/event-stream` as growing text), polls the tab's DOM,
notes when each SSE frame is first seen, and asserts

- the first `ping` within `--ping-within` seconds of opening (default 20), and
- for each `--change <cmd>`, a frame of `--event` (default `status`) whose data contains `--expect <text>`, or no
  longer contains `--gone <text>`, within `--frame-within` seconds (default 2) of the command's exit. The time from
  the command's start is printed too.

It never reads or copies cookies, and it always closes the tab it opened. Sign in to Holocene in Chrome first.

## When to re-run

After any change to Traefik or its middlewares (`~/docker/core/traefik`), the cloudflared image or tunnel config,
Cloudflare settings for `delo.sh` (caching, compression, Rocket Loader, buffering), or Next / `next.config.mjs`.
A buffering hop shows up as a missed ping bound, a late change, or pings that first appear in the same poll.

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
`--json` prints the result as one JSON line. Arrival is first-seen at a poll (`--poll-ms`, default 100), so a
latency over-reports by at most one poll interval. Tests: `node --test tools/public-stream/*.test.mjs` (in CI).
