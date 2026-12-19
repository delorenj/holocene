#!/usr/bin/env python3
"""Upload proxy for Agent Pad: accepts audio PUTs, forwards to S3 with credentials.

Static apps can't hold S3 secrets. This tiny proxy accepts the same PUT the
browser was doing anonymously, adds MinIO credentials, and forwards to the
real S3 bucket. Runs inside the agent-pad compose stack.

Only allows writes under holocene-auto/inbox/ and holocene-auto/replies/.

Observability (first hop of the voice memo journey):
- ONE structured JSON log line per request (accepted or rejected) on stdout:
  `docker logs agent-pad-upload` -> {"event":"upload","key":...,"bytes":...,
  "memo_id":...,"status":200,"ms":...}. memo_id is the same uuid5 the inbox
  watcher derives from the key, so a log line joins to the rest of the journey.
- For inbox uploads, a bloodbank.audio.memo.uploaded fact is published over raw
  NATS (stdlib only, fail-open). correlationid = memo_id.

Last hop (playback on the device): the Agent Pad POSTs a tiny beacon to
/upload/played when it starts / finishes playing a spoken reply (or cannot).
The proxy logs it and publishes bloodbank.audio.memo.played (phase started|ended)
or bloodbank.audio.memo.failed (stage playback, retryable). The memo id is parsed
from the reply key replies/<yyyy>/<mm>/<dd>/<HHMMSS>Z-<agent>-<memo_id>.ogg.

First hop (on the device, before any bytes reach us): the pad POSTs /upload/client-event for the
things only it can see: record started/stopped (bytes, duration), recording failed (mic, empty
capture), upload failed after retries. The proxy logs each one (event "client"); the failures also
publish bloodbank.audio.memo.failed (stage record | upload) keyed by the key the memo WOULD have had,
so a memo that never reached S3 still has a memo_id and a place in memo:trace and /voice.
A PUT under inbox/<agent>/ for an agent the gateway cannot route is rejected 422 "unroutable agent <id>" and not
stored, so the pad shows "NOT sent" instead of SENT for a memo the watcher would only hold; it also publishes
failed(stage upload, unknown_agent, retryable false), at most once an hour per key. The routable list is the pad's
own roster (MEMO_PAD_ROSTER_DIR/roster.json, regenerated every 2 min by the pad-roster timer and mounted here as a
DIRECTORY - a single-file bind mount pins the inode, so the old registry mount never saw the writer's os.replace).
An id is refused only on positive knowledge: it is in the roster's `skipped` list, or it is absent from `agents`
while the roster is under ROSTER_FRESH_S old. A missing, unreadable or stale roster fails OPEN (the PUT is
accepted, one log line): a broken check never blocks a memo.
A PUT whose body is shorter than its Content-Length (cell drop mid-upload) is rejected 400 and
published as failed(stage upload) instead of being stored as a complete memo.

Capture levels: the pad measures the input level while it records (peak / RMS in dBFS) and sends them as
the `X-Holocene-Capture` header on the PUT (JSON). They land in audio.memo.uploaded `data.capture`, so a
memo that arrives silent can be told apart from one that was spoken. A recording whose peak stayed under
-60 dBFS never reaches the PUT: the pad holds it back and POSTs `record_silent`, which the proxy logs and
publishes as failed(stage record, error_code silent_capture, retryable false) with `data.capture`.

Earshot (bucket channel that plays on the phone, repo delorenj/earshot): the phone POSTs one beacon per phase
to /upload/heard {channel, key, phase detected|started|finished|failed|missed, at, last_modified, device,
app_version, error?, clock_skew_ms?, audio?, channels?, incall?, call?, playback?, location?}. The proxy validates the shape, logs one JSON line (event
"heard", status 200 | 400) and publishes bloodbank.audio.earshot.<detected|started|ended|failed|skipped>
(finished -> ended, missed -> skipped; data.phase keeps the device's own word), fail-open.
`earshot trace` reads those log lines.
Optional telemetry fields ride on the beacon, all logged and persisted but never published in the Bloodbank
fact (its data stays exactly what it was): `audio` {ringer_mode, interruption_filter, streams{ring,notification,
alarm,music,voice_call: {cur,max}}} is the phone's audio setup (why a drop was silent), `channels` (heartbeats) is every
channel the listener follows, and `incall` + `call` belong to an alarm item that met a phone call: `incall` is the path it
took (speaker | route_only | failed: the built-in speaker was confirmed as the communication device, or it played on
the call's own route, or it could not play at all) and `call` the kind of call (a short snake_case word such as in_call,
in_communication). Both ride on the item's existing phases (started carries `call`, the terminal beacon settles
`incall`), so a proxy that predates them drops them and still accepts the beacon. They are sanitised leniently: a
malformed block is DROPPED and the beacon is still accepted, because a diagnostic must never cost the phone its
liveness ping.
Route diagnostics (EARS-12, same telemetry-only rule): `audio.media_route` (speaker | wired | bluetooth | unknown) is
the active player's output category; a receipt's `playback` {route, media_level?, zero_on_any_start, latest?{route,
media_level?}, last_zero?{route, media_level?}} is the immutable first start plus the latest observation and the
last zero. media_level is an integer index or null when unreadable. Categories and levels only: no device name,
address or id survives, an invalid sub-object is dropped alone, and old clients without them are unchanged.
Where the phone is (EARS-124, same telemetry-only rule): a HEARTBEAT may carry `location` {lat, lon, acc?, at}, the
phone's last fix (at most 120 s old at send time): lat/lon WGS84 degrees (JSON numbers, not bool, finite, within
+-90 / +-180, kept to 6 decimals), acc the horizontal accuracy in metres (0 < acc <= 100000; an acc outside that is
dropped ALONE and the fix is kept, because a fix without its accuracy is still a fix), at the RFC 3339 time of the
FIX itself (not of the send; it must be within one day of the beacon's own `at`). Only the default Earshot edition
sends it, and only on heartbeats: a `location` on any other phase is dropped. A malformed location is DROPPED and the
heartbeat is still accepted (200), never refused; an unknown field inside it is dropped. It is logged and persisted
to the beacon JSONL for the host's active-seat resolver (earshot host/seat.py reads a sample's time from
location.at) and is never part of a Bloodbank fact.
phase "heartbeat" (about one a minute while the listener is alive) is liveness only: validated, logged and
persisted, but it publishes NO Bloodbank fact. `earshot status` reads the persisted heartbeats so a dead
listener is distinguishable from no drops.
Where the beacon came from (EARS-125): every accepted beacon's log line and JSONL record also carries `client_ip` and
`client_ip_src`. The phone reaches this proxy through Cloudflare, cloudflared and traefik, so `remote` (the socket peer)
is always the traefik container; client_ip is the real sender, read by client_ip() from CF-Connecting-IP, else the first
X-Forwarded-For entry, else X-Real-Ip, else the peer (src cf | xff | real-ip | peer), and only when the header value is a
valid IP (IPv4-mapped IPv6 is normalised to IPv4). CF-Connecting-IP is believed only when traefik's X-Forwarded-For (the
true socket peer) shows the request came through cloudflared, a docker bridge address (EARSHOT_CF_HOP_NETS, default
172.16.0.0/12), or has no X-Forwarded-For at all: a LAN or tailnet device that reaches traefik directly cannot forge "cf".
`remote` is unchanged. The host's seat resolver compares client_ip with
the home's public address to tell the home Wi-Fi from the cell network. Telemetry only: it is in EARSHOT_TELEMETRY_ONLY
and never part of a Bloodbank fact.
Every accepted beacon is ALSO appended, one JSON object per line, to EARSHOT_BEACON_JSONL (the compose stack
bind-mounts it at /var/lib/earshot/beacons.jsonl; host side ~/.local/share/earshot/beacons/). The docker log
rotates and dies with the container; this file survives recreation. Rotated at 64 MB with one .old
generation. `earshot trace|status` read it first and fall back to docker logs.

Push channel for the car: GET /upload/events is a Server-Sent Events stream of the memo facts the pad can act on
(received, transcribed, dispatched, narrated, voiced, replied, failed, and agent.invocation.progressed of a memo turn),
read from one core NATS subscription and reduced to ids and keys. See PushHub below and the inbox-watcher README,
"The reply, sentence by sentence, pushed to the car".

Who sent a memo, and is that car live: the pad names its device (X-Holocene-Device, a random id it keeps) and host
(X-Holocene-Host: car | browser) on the PUT and on its push stream (/upload/events?device=&host=). The proxy keeps them
with the memo (in memory, and as S3 metadata on the inbox object, so a restart loses nothing) and in the
audio.memo.uploaded fact (device_id, device_host). GET /upload/presence?memo=<memo_id>&key=<inbox key> answers whether
the memo came from a car whose push stream is open right now. See Presence below.

Who speaks a reply in the cabin, the car or the phone's Earshot copy: POST /upload/claim (ReplyClaims below, one claim
per reply file: a memo's follow-up is a second reply with its own). The car
holds the reply on a renewed lease while it waits and claims its start; the inbox watcher takes it for the phone only
when no car holds it after a grace window. Exactly one of them speaks it (a paired phone plays through the car's
speakers: the same reply twice, or a reply into the next recording), and a car switched off right after the agent
finished lets go within the lease, so the phone still speaks it. Neither speaks without the proxy's yes, so the claims
are written through to CLAIM_STATE_FILE and read back at start, and every take waits CLAIM_SETTLE_S after a start.

Quiet on a call (Jarad, 2026-11-16: "if the phone is on a call, mute, then defer until I hang up"): Earshot's heartbeat
names the call (`call`) while the phone is on one, and the proxy keeps that as the ONE operator-on-call signal
(OperatorCall below; GET /upload/operator, an SSE `call` event on /upload/events on every transition and on connect).
While he is on a call the claims refuse the phone's take and the car's hold and start (on_call true): nothing new is
spoken to him until he hangs up. Unknown or stale is not a call (fail-open); OPERATOR_CALL_GATE=0 reports it but
refuses nothing.
"""
import re

import json
import copy
import math
import os
import queue
import socket
import threading
import time
import urllib.parse
import uuid
import http.server
import socketserver
import subprocess
import tempfile
import hashlib
import http.client
import ipaddress
from datetime import datetime, timezone
from pathlib import Path

S3_ALIAS = "delo"
S3_BUCKET = "holocene-auto"
ALLOWED_PREFIXES = ["inbox/", "replies/"]
PORT = 8080

MC_BIN = os.environ.get("MC_BIN", "/usr/local/bin/mc")
NATS_HOST = os.environ.get("NATS_HOST", "host.docker.internal")
NATS_PORT = int(os.environ.get("NATS_PORT", "4222"))
EMIT_FACTS = os.environ.get("EMIT_FACTS", "1") != "0"
# Wake hint to the inbox watcher: it lists inbox/ with `mc ls` on a 1 s tick (2+ s of listing on a loaded host, so a
# memo waited 0.7 s typical and 6 s p50 under load to be noticed). The proxy knows the moment the object is stored, so it
# tells the watcher (key, size, md5 = the object's etag) and the watcher starts the memo at once. Fail-open: the poll
# still finds every memo. Empty URL turns it off.
WAKE_URL = os.environ.get("WATCHER_WAKE_URL", "http://host.docker.internal:8697/wake")
WAKE_TIMEOUT_S = float(os.environ.get("WATCHER_WAKE_TIMEOUT_S", "0.5"))
WAKE_ETAG_MAX_BYTES = 8 * 1024 * 1024  # a larger object may be a multipart upload, whose etag is not its md5
# The wake beat: every WAKE_BEAT_S the proxy tells the watcher it is here and how many wakes it could not deliver. The
# beat proves the whole proxy -> watcher path (this URL, the Docker host route, the listener), so while beats arrive the
# watcher lists inbox/ only as a slow backstop (inbox_watcher.py WakeChannel); a failed-wake count that grew sends it back
# to the fast listing at once. 0 turns the beat off, and the watcher then lists fast as it always did.
WAKE_BEAT_S = float(os.environ.get("WATCHER_WAKE_BEAT_S", "10"))


def wake_beat_url(wake_url: str) -> str:
    return wake_url.rstrip("/") + "/beat" if wake_url else ""


WAKE_BEAT_URL = os.environ.get("WATCHER_WAKE_BEAT_URL") or wake_beat_url(WAKE_URL)
WAKE_STATS = {"sent": 0, "failed": 0}
WAKE_STATS_LOCK = threading.Lock()
SERVICE = "agent-pad-upload"


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def log(event: str, **fields) -> None:
    rec = {"ts": now_iso(), "svc": SERVICE, "event": event}
    rec.update({k: v for k, v in fields.items() if v is not None})
    print(json.dumps(rec, separators=(",", ":"), default=str), flush=True)


# ---------------------------------------------------------------- memo identity

MEMO_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def memo_id_for(key: str) -> str:
    """Same derivation as services/inbox-watcher/memo_common.py: one id per memo."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"s3://{S3_BUCKET}/{key}"))


def agent_from_key(key: str):
    parts = key.split("/")
    return parts[1] if len(parts) >= 6 and parts[0] == "inbox" and parts[1] else None


# ---------------------------------------------------------------- agent routing (the pad roster, re-read on change)

# The same roster.json the pad's web UI shows (regenerated every 2 min by the holocene-pad-roster timer). The
# compose stack mounts the roster DIRECTORY read-only; outside the container the default is the host path.
PAD_ROSTER_DIR = Path(os.environ.get("MEMO_PAD_ROSTER_DIR", Path.home() / ".local/share/holocene-auto/pad-roster"))
# An id that is absent from `agents` is refused only while the roster itself is this fresh: a stale roster says
# nothing about an agent hired since. (A `skipped` entry is positive knowledge and refuses at any age.)
ROSTER_FRESH_S = int(os.environ.get("MEMO_ROSTER_FRESH_S", "600"))

_roster_cache: dict = {"stamp": None, "roster": None}


def _roster() -> dict | None:
    """Parsed roster.json, re-read whenever the file changes (a directory mount sees the writer's os.replace,
    unlike the old single-file registry mount). None when missing or unreadable."""
    try:
        p = PAD_ROSTER_DIR / "roster.json"
        st = p.stat()
        stamp = (st.st_mtime_ns, st.st_size)
        if _roster_cache["stamp"] != stamp:
            _roster_cache["roster"] = json.loads(p.read_text(encoding="utf-8"))
            _roster_cache["stamp"] = stamp
        return _roster_cache["roster"] if isinstance(_roster_cache["roster"], dict) else None
    except (OSError, ValueError):
        return None


def agent_route(agent: str) -> dict:
    """{ok: True|False|None, reason} from the pad roster. None = could not tell (roster missing, unreadable or
    stale): the caller accepts the upload, so a broken check never blocks a memo."""
    try:
        r = _roster()
    except Exception as e:  # noqa: BLE001 - fail open
        return {"ok": None, "reason": f"route check unavailable: {type(e).__name__}: {e}"[:200]}
    if r is None:
        return {"ok": None, "reason": f"pad roster unreadable: {PAD_ROSTER_DIR}/roster.json"}
    for s in r.get("skipped") or []:
        if isinstance(s, dict) and s.get("id") == agent:
            return {"ok": False, "reason": str(s.get("reason") or f"{agent!r} is skipped in the pad roster")[:200]}
    agents = r.get("agents")
    ids = {a.get("id") for a in agents if isinstance(a, dict)} if isinstance(agents, list) else set()
    if agent in ids:
        return {"ok": True, "reason": None}
    try:
        age = (datetime.now(timezone.utc) - datetime.fromisoformat(str(r.get("generated_at", "")).replace("Z", "+00:00"))).total_seconds()
    except ValueError:
        age = None
    if age is not None and age <= ROSTER_FRESH_S:
        return {"ok": False, "reason": f"{agent!r} is not in the pad roster (generated {int(age)}s ago): the gateway cannot route it"}
    return {"ok": None, "reason": "pad roster is stale; absence from it is not proof of unroutable"}


_UNROUTABLE_PUBLISHED: dict = {}   # key -> time of the last failed fact: the pad re-PUTs a rejected memo every 30 s
UNROUTABLE_FACT_EVERY_S = 3600


# ---------------------------------------------------------------- bloodbank fact

CAPTURE_HEADER = "X-Holocene-Capture"
SILENCE_DBFS = -60.0  # a whole recording quieter than this heard nothing; agreed with the pad and the watcher


def parse_capture(raw):
    """Validated capture levels {peak_dbfs, rms_dbfs, samples?, source?, sent_anyway?} from the pad, or None.

    Accepts the header's JSON text or an already-parsed dict. Anything malformed is dropped, never guessed.
    """
    try:
        c = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
    except ValueError:
        return None
    if not isinstance(c, dict):
        return None
    out = {}
    for name in ("peak_dbfs", "rms_dbfs"):
        v = c.get(name)
        if isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or v in (float("inf"), float("-inf")):
            return None
        out[name] = round(max(-120.0, min(6.0, float(v))), 1)
    samples = c.get("samples")
    if isinstance(samples, int) and not isinstance(samples, bool) and 0 <= samples <= 10_000_000:
        out["samples"] = samples
    if isinstance(c.get("source"), str) and c["source"]:
        out["source"] = c["source"][:20]
    if c.get("sent_anyway") is True:
        out["sent_anyway"] = True
    return out


# ---------------------------------------------------------------- who sent it (device), and is that car live

DEVICE_HEADER = "X-Holocene-Device"
HOST_HEADER = "X-Holocene-Host"
DEVICE_RE = re.compile(r"^[A-Za-z0-9-]{8,64}$")
HOST_KINDS = ("car", "browser")


def clean_device(device, host):
    """(device id or None, host kind or None) from what a pad sent; anything malformed is dropped, never guessed."""
    d = device if isinstance(device, str) and DEVICE_RE.fullmatch(device) else None
    h = host if isinstance(host, str) and host in HOST_KINDS else None
    return d, h


# A pad's stream ends at PUSH_MAX_AGE_S and the pad reconnects about 3 s later (retry: 3000): a device whose last stream
# closed this recently is still live. Kept short because an edge (Cloudflare) can hold a dead client's stream open until
# the proxy itself recycles it, so "live" lags a car that was switched off by at most PUSH_MAX_AGE_S + this.
PRESENCE_GRACE_S = float(os.environ.get("PRESENCE_GRACE_S", "30"))
PRESENCE_MEMOS = 2000


class Presence:
    """Which devices hold a push stream right now (or did a moment ago), and which device sent which memo."""

    def __init__(self, grace_s: float = PRESENCE_GRACE_S, memos_max: int = PRESENCE_MEMOS, notify=None):
        self._lock = threading.Lock()
        self._devices: dict = {}   # device -> {host, streams: [opened_at], since, closed_at}
        self._memos: dict = {}     # memo_id -> (device, host)  (insertion ordered, bounded)
        self.grace_s = grace_s
        self._max = memos_max
        self.notify = notify

    def _live(self, d: dict, now: float) -> dict:
        # Bound even an edge-held stream or a delayed handler by its original open time, not the time we notice it.
        streams = [at for at in d["streams"] if now < at + PUSH_MAX_AGE_S]
        ends = [at + PUSH_MAX_AGE_S for at in d["streams"] if now >= at + PUSH_MAX_AGE_S]
        if d["closed_at"] is not None:
            ends.append(d["closed_at"])
        until = max([at + PUSH_MAX_AGE_S + self.grace_s for at in streams]
                    + [at + self.grace_s for at in ends], default=0)
        ok = bool(streams) or now <= until
        return {"live": ok, "host": d["host"], "streams": len(streams),
                "since": datetime.fromtimestamp(d["since"], timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z") if ok else None,
                "expires_at": until if ok else None}

    def opened(self, device, host, now: float | None = None):
        device, host = clean_device(device, host)
        if not device or not host:
            return None
        now = time.time() if now is None else now
        with self._lock:
            d = self._devices.setdefault(device, {"host": host, "streams": [], "since": now, "closed_at": None})
            if not self._live(d, now)["live"] or d["host"] != host:
                d.update(since=now, host=host, streams=[], closed_at=None)
            d["streams"].append(now)
        if self.notify:
            self.notify()
        return now  # the stream's identity: overlapping reconnects must close their own registration

    def closed(self, device, now: float | None = None, stream=None) -> None:
        now = time.time() if now is None else now
        with self._lock:
            d = self._devices.get(device) if isinstance(device, str) else None
            if not d or not d["streams"]:
                return
            at = d["streams"][0] if stream is None else stream
            if at not in d["streams"]:
                return
            d["streams"].remove(at)
            ended = min(now, at + PUSH_MAX_AGE_S)
            d["closed_at"] = max(d["closed_at"] or ended, ended)
        if self.notify:
            self.notify()

    def sent(self, memo_id: str, device, host) -> None:
        if not memo_id or not (device or host):
            return
        with self._lock:
            self._memos.pop(memo_id, None)
            self._memos[memo_id] = (device, host)
            while len(self._memos) > self._max:
                self._memos.pop(next(iter(self._memos)))

    def sender(self, memo_id: str):
        with self._lock:
            return self._memos.get(memo_id)

    def live(self, device, now: float | None = None) -> dict:
        """{live, host, streams, since} for a device (live: a stream is open, or closed within grace_s)."""
        now = time.time() if now is None else now
        with self._lock:
            d = self._devices.get(device) if device else None
            if not d:
                return {"live": False, "host": None, "streams": 0, "since": None, "expires_at": None}
            return self._live(d, now)

    def devices(self, now: float | None = None) -> list:
        with self._lock:
            names = list(self._devices)
        return [{"device": n, **self.live(n, now)} for n in names]


PRESENCE = Presence()


def car_presence(now: float | None = None, presence: "Presence | None" = None) -> dict:
    """One car-policy answer, only from validated push registrations (never uploads or User-Agent).
    Multiple live cars: report the lexicographically smallest device id, regardless of connection order.
    car_expires_at bounds consumers' cached exemption even if the stream or operator feed goes silent.
    """
    cars = [d for d in (presence or PRESENCE).devices(now)
            if d["live"] is True and clean_device(d["device"], d["host"]) == (d["device"], "car")]
    car = min(cars, key=lambda d: d["device"]) if cars else None
    return {"in_car": bool(car), "car_device": car["device"] if car else None,
            "car_since": car["since"] if car else None, "car_expires_at": car["expires_at"] if car else None}


def valid_car_presence(view, now: float) -> bool:
    """Fail closed if a presence provider cannot supply the same bounded evidence sent to the pad and watcher."""
    if not isinstance(view, dict) or view.get("in_car") is not True:
        return False
    device, since, until = (view.get(k) for k in ("car_device", "car_since", "car_expires_at"))
    if clean_device(device, "car") != (device, "car") or not isinstance(since, str) or not re.fullmatch(
            r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", since):
        return False
    if isinstance(until, bool) or not isinstance(until, (float, int)) or not now < until < float("inf"):
        return False
    try:
        return datetime.fromisoformat(since.replace("Z", "+00:00")).timestamp() < until
    except (ValueError, OverflowError):
        return False


# ---------------------------------------------------------------- reply claims: who speaks a reply in the cabin

# The car that sent a memo speaks its reply itself, and a phone paired with that car plays the reply's Earshot copy
# through the same speakers. Exactly one of them may speak it, so both ask here and the answer is atomic:
# - The car (the pad page, host "car") HOLDS the reply as soon as it knows of it and renews the hold every few seconds
#   while it waits in its queue (behind a recording or another reply); it STARTS it when it plays it. A hold is a
#   lease: it lapses CLAIM_LEASE_S after the last renewal, so a car that was switched off lets go within that time
#   (presence could not tell: an edge keeps a dead car's push stream open for minutes).
# - The inbox watcher OFFERS the reply when its audio is up (a one-file reply is also pushed to the car right then),
#   and TAKES it for the phone once the car's grace window passed with no live hold. A take is refused while the car
#   holds or has started the reply. Granted, it is final: a car that comes back later is refused its hold and its
#   start, and leaves the reply to the phone. The car is the one that skips, because the page is deployed live here
#   and the phone (Earshot) plays whatever lands in its channel.
# The car's playback beacons and speech-queue starts also count as a start: a page from before claims still wins.
#
# Neither side speaks without this arbiter's yes, so it must never forget and never answer from a blank memory:
# - The state is written through to CLAIM_STATE_FILE (a host-mounted directory) on every change and read back at
#   start, so a restart keeps every hold, start and take (a take forgotten by a restart would let a car that comes back
#   speak a reply the phone already played; a start forgotten would let the phone take a reply the car is speaking).
# - For CLAIM_SETTLE_S after a start every take is refused ("settling"): a car that played a reply on its live hold
#   while the proxy was down re-sends its start, and a waiting car renews its holds, within a few seconds of the proxy
#   answering again, so they land before the phone can take what the car already has.
CLAIM_LEASE_S = float(os.environ.get("CLAIM_LEASE_S", "20"))
CLAIM_SETTLE_S = float(os.environ.get("CLAIM_SETTLE_S", "10"))
CLAIM_STATE_FILE = os.environ.get("CLAIM_STATE_FILE", "")  # empty: memory only
# What a save writes: only the claims touched within this long of the newest one. The whole table (2000 claims, 120 KB)
# was rewritten under the lock on every hold / start / end - 15-30 ms each on a loaded host, on the car's way to the
# first audible word - and a claim older than a couple of hours is never asked about again. Memory keeps them all.
CLAIM_PERSIST_S = float(os.environ.get("CLAIM_PERSIST_S", "7200"))
CLAIM_KEEP_S = 2 * 86400  # a claim this old is not read back (the car never plays a reply that old)
CLAIM_MEMOS = 2000  # claims kept (one per reply file; a memo with a follow-up has two)
CLAIM_ACTIONS = {"car": ("hold", "start", "end", "release"), "watcher": ("offer", "take", "release")}
CLAIM_FIELDS = ("owner", "car", "lease_until", "held_at", "started_at", "device", "offered_at", "phone_at", "released_at",
                "touched", "memo_id", "reply_key")
# A claim is PER REPLY FILE, not per memo (2026-10-22 review): a memo's answer-then-background follow-up is a second reply
# file of the same memo. Kept per memo, the quick answer's "car ended" decided the follow-up too: the watcher read
# car_spoke at once and the phone never got a follow-up that landed after the car was switched off. Every request that
# names the reply (reply_key: the car always, the watcher's offer/take/release/poll, the pad's ?reply= look) gets that
# reply's own claim. One that names only the memo (a page or watcher from before this) gets the memo's newest claim.


class ReplyClaims:
    """Per reply file: who owns it (car | phone | nobody yet), and the car's hold lease. Bounded; written through to
    state_file (when given) on every change and read back at start; every take refused for settle_s after boot_at.
    Every method takes the memo id and, optionally, the reply key: with it the claim is that reply's own; without it, the
    memo's newest claim (see CLAIM_FIELDS)."""

    def __init__(self, lease_s: float = CLAIM_LEASE_S, memos_max: int = CLAIM_MEMOS, state_file: str | None = None,
                 settle_s: float = CLAIM_SETTLE_S, boot_at: float | None = None, quiet=None, in_car=None):
        self._lock = threading.Lock()
        self._m: dict = {}   # reply key (or, for a memo-only claim, memo id) -> state (insertion ordered, bounded)
        self.lease_s = lease_s
        self._max = memos_max
        self.state_file = state_file or None
        self.settle_s = settle_s
        self.boot_at = time.time() if boot_at is None else boot_at
        # quiet(now) -> True while the operator is on a phone call and the gate is on (OperatorCall.refuses): nobody may
        # START speaking a reply then. None (a bare arbiter, every test that is not about calls): never quiet.
        self.quiet = quiet
        self.in_car = in_car
        self.loaded = self._load()  # claims read back (0: no file yet), None: the file could not be read

    @staticmethod
    def _key_memo(ck: str):
        """The memo id a claim key belongs to (a memo id, or a reply key), or None for a key that is neither."""
        if isinstance(ck, str) and MEMO_UUID_RE.match(ck):
            return ck
        parsed = parse_reply_key(ck) if isinstance(ck, str) else None
        return parsed[0] if parsed else None

    def _load(self) -> int | None:
        if not self.state_file:
            return 0
        try:
            with open(self.state_file, encoding="utf-8") as f:
                doc = json.load(f)
        except FileNotFoundError:
            return 0
        except (OSError, ValueError) as e:
            log("claims_load_failed", file=self.state_file, error=str(e)[:200],
                note="starting empty; every take waits out the settle window")
            return None
        memos = doc.get("memos") if isinstance(doc, dict) else None
        if not isinstance(memos, dict):
            log("claims_load_failed", file=self.state_file, error="no memos object")
            return None
        cutoff = self.boot_at - CLAIM_KEEP_S
        for ck, st in memos.items():
            mid = self._key_memo(ck)
            if mid and isinstance(st, dict) and (st.get("touched") or 0) >= cutoff:
                # a v1 file is keyed by memo id: such a claim stays the memo's (memo-only lookups), not any reply's
                self._m[ck] = {**{k: st.get(k) for k in CLAIM_FIELDS}, "memo_id": mid,
                               "reply_key": ck if ck != mid else None}
        while len(self._m) > self._max:
            self._m.pop(next(iter(self._m)))
        return len(self._m)

    def _save(self) -> None:
        """Write the whole state through (atomic rename), under the lock, before the answer goes out."""
        if not self.state_file:
            return
        tmp = f"{self.state_file}.tmp"
        try:
            newest = max((st.get("touched") or 0 for st in self._m.values()), default=0)
            keep = {ck: st for ck, st in self._m.items() if not st.get("touched") or st["touched"] >= newest - CLAIM_PERSIST_S}
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"v": 2, "saved_at": time.time(), "memos": keep}, f, separators=(",", ":"))
            os.replace(tmp, self.state_file)
        except OSError as e:
            log("claims_save_failed", file=self.state_file, error=str(e)[:200])

    def _claims_of(self, memo_id: str) -> list:
        return [ck for ck, st in self._m.items() if st.get("memo_id") == memo_id]

    def _find(self, memo_id: str, reply_key: str | None, prefer_phone: bool = False) -> tuple[str, dict | None]:
        """(claim key, state or None). The reply's own claim; memo-only: the memo's newest one (prefer_phone: the one the
        phone owns, if any: a pad from before ?reply= asks whether the phone still has the reply it left to it)."""
        if reply_key:
            return reply_key, self._m.get(reply_key)
        cks = self._claims_of(memo_id)
        if prefer_phone:
            owned = [ck for ck in cks if self._m[ck].get("owner") == "phone"]
            cks = owned or cks
        return (cks[-1], self._m[cks[-1]]) if cks else (memo_id, None)

    def _state(self, memo_id: str, reply_key: str | None = None) -> dict:
        ck, st = self._find(memo_id, reply_key)
        if st is None:
            st = {k: None for k in CLAIM_FIELDS}
            st["memo_id"], st["reply_key"] = memo_id, reply_key
            self._m[ck] = st
            while len(self._m) > self._max:
                self._m.pop(next(iter(self._m)))
        return st

    def _view(self, memo_id: str, st: dict | None, now: float, reply_key: str | None = None) -> dict:
        st = st or {}
        left = (st["lease_until"] - now) if st.get("car") == "held" and st.get("lease_until") else 0.0
        return {"memo_id": memo_id, "reply_key": st.get("reply_key") or reply_key, "owner": st.get("owner"),
                "car": st.get("car"), "car_holds": left > 0,
                "lease_left_s": round(max(0.0, left), 1), "held_ever": st.get("held_at") is not None,
                "device": st.get("device"), "offered": st.get("offered_at") is not None,
                "released": st.get("released_at") is not None,
                "since_offer_s": round(now - st["offered_at"], 1) if st.get("offered_at") else None,
                "settling_s": round(max(0.0, self.boot_at + self.settle_s - now), 1)}

    def view(self, memo_id: str, now: float | None = None, reply_key: str | None = None,
             prefer_phone: bool = False) -> dict:
        now = time.time() if now is None else now
        with self._lock:
            return self._view(memo_id, self._find(memo_id, reply_key, prefer_phone)[1], now, reply_key)

    def _quiet(self, now: float) -> bool:
        try:
            return bool(self.quiet and self.quiet(now))
        except Exception as e:  # noqa: BLE001 - fail-open: a broken call signal never silences the cabin for good
            log("operator_call_check_failed", error=f"{type(e).__name__}: {e}"[:200])
            return False

    def car(self, memo_id: str, action: str, device=None, now: float | None = None, reply_key: str | None = None,
            gate: bool = True) -> dict:
        """The car holds (renews its lease), starts or ends the reply. ok False: the phone took it, the car leaves it.
        ok False with on_call True: while the operator is on a phone call without valid live car-host presence,
        the car may neither hold nor start the reply, not even renew a live lease; nothing is recorded, and the car
        keeps the reply at the head of its queue until presence returns or the call ends. A live car-host presence
        exempts only this car claim; the phone take stays held. gate False (a played beacon / speech start: already
        played) bypasses the request gate but never changes the ownership arbiter."""
        now = time.time() if now is None else now
        try:
            exempt = self.in_car is not None and valid_car_presence(self.in_car(now), now)
        except Exception:  # malformed/missing presence cannot exempt an otherwise known call
            exempt = False
        quiet = gate and action in ("hold", "start") and self._quiet(now) and not exempt
        with self._lock:
            st = self._state(memo_id, reply_key)
            if st["owner"] == "phone":
                return {**self._view(memo_id, st, now), "ok": False}
            if quiet:
                return {**self._view(memo_id, st, now), "ok": False, "on_call": True}
            st["owner"] = "car"
            st["device"] = device or st["device"]
            st["held_at"] = st["held_at"] or now
            if action == "hold":
                if st["car"] not in ("started", "ended"):
                    st["car"], st["lease_until"] = "held", now + self.lease_s
            elif action == "start":
                if st["car"] != "ended":
                    st["car"] = "started"
                st["started_at"] = st["started_at"] or now
            elif action == "end":
                st["car"] = "ended"
                st["started_at"] = st["started_at"] or now
            elif action == "release":
                # The car gives the reply up before it started it (playback failed, or it will not play it): the hold
                # ends now, so the phone may take it at once instead of after the lease lapses. A reply the car started
                # is not released: it was heard.
                if st["car"] not in ("started", "ended"):
                    st["car"], st["lease_until"], st["owner"] = None, None, None
            st["touched"] = now
            self._save()
            return {**self._view(memo_id, st, now), "ok": True}

    def played(self, memo_id: str, phase: str, device=None, now: float | None = None, reply_key: str | None = None) -> bool:
        """The car reports it played the reply (beacon / speech start): recorded as its start or end. False: the phone
        had taken it (a page from before claims, or a car that ignored the refusal): the reply was heard twice."""
        if phase not in ("start", "end"):
            return True
        now = time.time() if now is None else now
        with self._lock:
            st = self._find(memo_id, reply_key)[1]
            if st is not None and st["owner"] == "phone":
                return False
        # a played report is a fact, not a request: it is recorded on a call too (the call gate holds back what is to
        # come, it never rewrites what was heard)
        return self.car(memo_id, phase, device, now, reply_key, gate=False)["ok"]

    def offer(self, memo_id: str, now: float | None = None, reply_key: str | None = None) -> dict:
        now = time.time() if now is None else now
        with self._lock:
            st = self._state(memo_id, reply_key)
            if not st["offered_at"]:
                st["offered_at"] = st["touched"] = now
                self._save()
            return {**self._view(memo_id, st, now), "ok": True}

    def release(self, memo_id: str, now: float | None = None, reply_key: str | None = None) -> dict:
        """The watcher gives the phone's take back (the Earshot drop failed, so the phone has nothing to play): the car may
        hold and start the reply again. Only the phone's take is released; a reply the car owns is left as it is."""
        now = time.time() if now is None else now
        with self._lock:
            st = self._state(memo_id, reply_key)
            if st["owner"] == "phone":
                st["owner"], st["phone_at"], st["released_at"], st["touched"] = None, None, now, now
                self._save()
            return {**self._view(memo_id, st, now), "ok": True}

    def take(self, memo_id: str, now: float | None = None, reply_key: str | None = None) -> dict:
        """The phone takes the reply: granted unless the car holds a live lease on it, or started (or ended) it, and
        never while the arbiter is settling after a start (a car's re-sent start or hold may still be on its way).
        Never while the operator is on a phone call either (on_call True): the Earshot copy would ring through the call.
        That refusal transfers nothing and holds even for a reply the phone already took: the watcher waits for the
        hang-up and asks again."""
        now = time.time() if now is None else now
        quiet = self._quiet(now)
        with self._lock:
            st = self._state(memo_id, reply_key)
            if quiet:
                return {**self._view(memo_id, st, now), "ok": False, "on_call": True}
            if st["owner"] != "phone":
                if st["car"] in ("started", "ended") or (st["car"] == "held" and (st["lease_until"] or 0) > now):
                    return {**self._view(memo_id, st, now), "ok": False}
                if now < self.boot_at + self.settle_s:
                    return {**self._view(memo_id, st, now), "ok": False, "settling": True}
                st["owner"], st["phone_at"], st["touched"] = "phone", now, now
                self._save()
            return {**self._view(memo_id, st, now), "ok": True}


# ---------------------------------------------------------------- the operator is on a phone call: nobody talks to him

# "If the phone is on a call, mute, then defer until I hang up" (Jarad, 2026-11-16). ONE signal, sourced from his phone,
# that every Holocene voice surface honours: the watcher's Earshot phone copy and car cues, and the car's replies.
# - Source: Earshot's heartbeat beacon (POST /upload/heard, phase heartbeat) carries `call` (in_call, in_communication,
#   ringing, ...) while the phone is on a call and omits it when not; Earshot sends one every 60 s plus one at once on
#   every on/off transition. Only heartbeats feed this: an alarm item's `call` describes the call that alarm met.
# - on_call: some device's LATEST heartbeat names a call, it arrived within CALL_FRESH_S (2.5 beats: one lost beacon is
#   not a hang-up, a dead phone is not a call for ever), and that call started within CALL_HOLD_MAX_S (a stuck mode
#   cannot mute the car for a day). Anything unknown or stale is NOT on a call: fail-open, the car still talks.
# - Written through to CALL_STATE_FILE (beside the claims) so a proxy restart mid-call keeps quiet.
# - Read: GET /upload/operator. Pushed: one SSE `call` event on every transition (and the current state when a stream
#   opens); a transition that only staleness causes (no beacon at all) is found by the streams' 15 s beat (check()).
# - Gate: during a call the phone's take remains refused; the car's hold / start is refused unless validated live
#   car-host push presence exempts car-only speech. OPERATOR_CALL_GATE=0 reports the call but refuses neither.
CALL_FRESH_S = float(os.environ.get("CALL_FRESH_S", "150"))
# 3 h = the watcher's MEMO_CALL_HOLD_MAX_S. Was 1 h: the first real call (2026-11-17, Groundwire, ringing at 01:43 UTC,
# hung up 02:48) outlived it, and the cap let speech back in 4.5 min before the hang-up. A stuck mode costs 3 h of quiet.
CALL_HOLD_MAX_S = float(os.environ.get("CALL_HOLD_MAX_S", "10800"))
CALL_STATE_FILE = os.environ.get("CALL_STATE_FILE") or (
    os.path.join(os.path.dirname(CLAIM_STATE_FILE), "operator-call.json") if CLAIM_STATE_FILE else "")  # empty: memory only
OPERATOR_CALL_GATE = os.environ.get("OPERATOR_CALL_GATE", "1") != "0"
CALL_DEVICES = 16   # heartbeat devices remembered (one phone in practice; a reinstall mints a new id)
CALL_KIND_RE = re.compile(r"^[a-z][a-z_]{0,31}$")   # the kind of call: in_call, in_communication, ringing, ...


def _call_kind(v):
    """A clean call kind, or None (absent or malformed: not a call)."""
    return v if isinstance(v, str) and CALL_KIND_RE.fullmatch(v) else None


class OperatorCall:
    """Is the operator on a phone call, from the newest Earshot heartbeat of each device. Thread-safe; notify(view) is
    called (outside the lock) on every on_call transition with {on_call, call, since}."""

    def __init__(self, fresh_s: float = CALL_FRESH_S, hold_max_s: float = CALL_HOLD_MAX_S, state_file: str | None = None,
                 gate: bool = OPERATOR_CALL_GATE, notify=None, now: float | None = None, presence=None):
        self._lock = threading.Lock()
        # Held across a transition AND its announcement (outside _lock, so notify may take the push hub's lock): two
        # beats handled on two threads (ring, then an instant decline) are announced in the order they were decided,
        # never off-then-on. Order is always _order -> _lock -> push hub; nothing takes them the other way round.
        self._order = threading.Lock()
        self._dev: dict = {}   # device -> {"call": kind | None, "since": call start | None, "at": last heartbeat}
        self._checked = 0.0    # the latest time check() decided at: it never decides earlier (see check)
        self.fresh_s, self.hold_max_s, self.gate = fresh_s, hold_max_s, gate
        self.state_file = state_file or None
        self.notify = notify
        self.presence = presence or car_presence
        self.loaded = self._load()
        # Presence is state too: connect/expiry can change policy during the SAME phone call.
        self._last = self._signature(self._eval(time.time() if now is None else now))

    def _load(self) -> int | None:
        if not self.state_file:
            return 0
        try:
            with open(self.state_file, encoding="utf-8") as f:
                doc = json.load(f)
        except FileNotFoundError:
            return 0
        except (OSError, ValueError) as e:
            log("operator_call_load_failed", file=self.state_file, error=str(e)[:200], note="starting as not on a call")
            return None
        devs = doc.get("devices") if isinstance(doc, dict) else None
        for d, st in (devs.items() if isinstance(devs, dict) else ()):
            if (isinstance(d, str) and isinstance(st, dict) and isinstance(st.get("at"), (int, float))
                    and (st.get("call") is None or _call_kind(st.get("call")))):
                since = st.get("since") if isinstance(st.get("since"), (int, float)) else None
                self._dev[d[:80]] = {"call": st.get("call"), "since": since if st.get("call") else None, "at": float(st["at"])}
                if isinstance(st.get("sent"), (int, float)):
                    self._dev[d[:80]]["sent"] = float(st["sent"])   # a late beat after a restart is still late
        return len(self._dev)

    def _save(self) -> None:
        if not self.state_file:
            return
        tmp = f"{self.state_file}.tmp"
        try:
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"v": 1, "saved_at": time.time(), "devices": self._dev}, f, separators=(",", ":"))
            os.replace(tmp, self.state_file)
        except OSError as e:
            log("operator_call_save_failed", file=self.state_file, error=str(e)[:200])

    def _eval(self, now: float) -> dict:
        """The answer of GET /upload/operator (lock held or not needed: reads only). Off a call, device / age_s still
        name the freshest heartbeat, so "is Earshot reporting at all" is answerable from the same route."""
        car = self.presence(now)
        live = [(st["at"], d, st) for d, st in self._dev.items()
                if st["call"] and now - st["at"] <= self.fresh_s and st["since"] is not None
                and now - st["since"] <= self.hold_max_s]
        if live:
            at, d, st = max(live, key=lambda x: x[0])
            return {"on_call": True, "call": st["call"], "since": round(st["since"], 3), "device": d,
                    "age_s": round(max(0.0, now - at), 1), "gate": self.gate, **car}
        newest = max(((st["at"], d) for d, st in self._dev.items()), default=None)
        return {"on_call": False, "call": None, "since": None, "device": newest[1] if newest else None,
                "age_s": round(max(0.0, now - newest[0]), 1) if newest else None, "gate": self.gate, **car}

    @staticmethod
    def event(view: dict) -> dict:
        """The SSE `call` state; call and car metadata are separate. No replay id."""
        return {k: view[k] for k in ("on_call", "call", "since", "gate", "in_car", "car_device", "car_since", "car_expires_at")}

    @staticmethod
    def _signature(view: dict):
        # Ignore heartbeat age and call-kind changes, but refresh the car deadline on close/reconnect.
        return tuple(view[k] for k in ("on_call", "in_car", "car_device", "car_since", "car_expires_at"))

    def _transition(self, now: float):
        """Lock held: the view, and whether call/presence policy changed since its last announcement."""
        view = self._eval(now)
        signature = self._signature(view)
        changed = signature != self._last
        self._last = signature
        return view, changed

    def _announce(self, view: dict, why: str) -> None:
        log("operator_call", on_call=view["on_call"], call=view["call"], device=view["device"], since=view["since"],
            gate=view["gate"], in_car=view["in_car"], car_device=view["car_device"], car_since=view["car_since"], reason=why)
        if self.notify:
            try:
                self.notify(self.event(view))
            except Exception as e:  # noqa: BLE001 - the pad also reads GET /upload/operator on every (re)connect
                log("operator_call_notify_failed", error=f"{type(e).__name__}: {e}"[:200])

    def heartbeat(self, device: str, call, now: float | None = None, sent: float | None = None) -> dict:
        """An Earshot heartbeat from `device`: call is the kind of call (a clean snake_case word) or None (off a call).
        sent: the beacon's own `at` (the phone's clock), used only to order this device's beats against each other."""
        call = _call_kind(call)
        with self._order:
            # read the clock inside _order: two callers decide in the order they announce, never a later `now` first
            return self._heartbeat(device, call, time.time() if now is None else now, sent)

    def _heartbeat(self, device: str, call, now: float, sent: float | None = None) -> dict:
        with self._lock:
            last_sent = (self._dev.get(device) or {}).get("sent")
            # A beat that left the phone before the one already applied is late (a periodic off-call beat stalled on
            # the network while the ring beat went through): applying it would announce off in the middle of the
            # ring. Only within CALL_FRESH_S: a phone clock stepped back further than that is a reset, not a late beat.
            if sent is not None and last_sent is not None and last_sent - self.fresh_s <= sent < last_sent:
                view = self._eval(now)
                log("operator_call_late_beat", device=device, call=call, sent=sent, last_sent=last_sent)
                return view
            prev = self._dev.pop(device, None) or {"call": None, "since": None}
            # ringing -> in_call is one call: its start (and with it CALL_HOLD_MAX_S) runs from the first beat of it. Only
            # while the previous beat is still fresh: a call whose off-call beat never arrived (the phone died or went
            # dark) must not hand its start to the next call, or that one would begin already past the hold cap and
            # nothing would be gated for the whole of it.
            cont = bool(prev["call"] and prev["since"] is not None and now - (prev.get("at") or 0) <= self.fresh_s)
            since = (prev["since"] if cont else now) if call else None
            self._dev[device] = {"call": call, "since": since, "at": now}
            if sent is not None:
                self._dev[device]["sent"] = sent
            while len(self._dev) > CALL_DEVICES:
                self._dev.pop(next(iter(self._dev)))
            self._save()
            view, changed = self._transition(now)
        if changed:
            self._announce(view, "heartbeat")
        return view

    def check(self, now: float | None = None) -> dict:
        """The state now, announcing a transition that happened without a beacon (a stale heartbeat, the hold cap)."""
        with self._order:
            now = time.time() if now is None else now   # inside _order, as in heartbeat()
            # never decide at an earlier time than the last decision: a claim reads its clock before it reaches _order
            # (ReplyClaims passes `now` down), and evaluating it after a later check would announce off-then-on
            now = self._checked = max(now, self._checked)
            with self._lock:
                view, changed = self._transition(now)
                capped = not view["on_call"] and any(
                    st["call"] and st["since"] is not None and now - st["at"] <= self.fresh_s
                    and now - st["since"] > self.hold_max_s for st in self._dev.values())
            if changed:
                # hold_cap: the phone still says call but CALL_HOLD_MAX_S ran out; stale: the phone stopped reporting
                self._announce(view, ("hold_cap" if capped else "stale") if not view["on_call"] else "check")
        return view

    def refuses(self, now: float | None = None) -> bool:
        """True while the claims must refuse: on a call and the gate on."""
        return self.gate and self.check(now)["on_call"]


def _publish_call(data: dict) -> None:
    PUSH.signal("call", data)   # PUSH is built further down; resolved when a transition happens


OPERATOR_CALL = OperatorCall(state_file=CALL_STATE_FILE, notify=_publish_call)
# Notify outside Presence's lock; OperatorCall serializes its state and announcements before taking PushHub's lock.
PRESENCE.notify = lambda: OPERATOR_CALL.check()


# CLAIMS (the live arbiter) is built below parse_reply_key: reading a v2 state file back needs it.


def claim_request(body, claims: "ReplyClaims" = None, presence: "Presence" = None, lookup=None, hub=None):
    """POST /upload/claim, pure: (status, answer). See ReplyClaims. The watcher's offer also answers who sent the memo
    (sender_host car | browser | null) and, with announce, pushes a one-file reply to the car at once."""
    claims = claims or CLAIMS
    if not isinstance(body, dict):
        return 400, {"error": "not an object"}
    by, action = body.get("by"), body.get("action")
    if action not in CLAIM_ACTIONS.get(by, ()):
        return 400, {"error": "bad by/action"}
    reply_key = body.get("reply_key") if isinstance(body.get("reply_key"), str) else None
    parsed = parse_reply_key(reply_key) if reply_key else None
    memo_id = body.get("memo_id") if isinstance(body.get("memo_id"), str) else (parsed[0] if parsed else None)
    if not memo_id or not MEMO_UUID_RE.match(memo_id) or (parsed and parsed[0] != memo_id):
        return 400, {"error": "bad memo id or reply key"}
    rk = reply_key if parsed else None  # the reply's own claim; a memo-only request gets the memo's newest
    if by == "car":
        device, _ = clean_device(body.get("device"), None)
        return 200, claims.car(memo_id, action, device, reply_key=rk)
    if action == "take":
        return 200, claims.take(memo_id, reply_key=rk)
    if action == "release":
        ans = claims.release(memo_id, reply_key=rk)
        if parsed and ans.get("owner") is None:
            # the car that left the reply to the phone listens for this: it plays the reply after all
            (hub or PUSH).publish({"fact": "released", "memo_id": memo_id, "at": now_iso(), "reply_s3_key": reply_key,
                                   **({"agent": parsed[1][:80]} if parsed[1] else {})})
        return 200, ans
    ans = claims.offer(memo_id, reply_key=rk)
    key = body.get("key") if isinstance(body.get("key"), str) and KEY_RE.match(body.get("key")) else None
    device, host = memo_sender(memo_id, key, presence, lookup)
    ans.update({"sender_host": host, "sender_device": device})
    if body.get("announce") is True and parsed:
        (hub or PUSH).publish({"fact": "offered", "memo_id": memo_id, "at": now_iso(), "reply_s3_key": reply_key,
                               **({"agent": parsed[1][:80]} if parsed[1] else {})})
        ans["announced"] = True
    return 200, ans


def stored_sender(key: str):
    """(device, host) from the inbox object's S3 metadata (the PUT stores them), for a memo uploaded before a restart."""
    try:
        r = subprocess.run([MC_BIN, "stat", "--json", f"{S3_ALIAS}/{S3_BUCKET}/{key}"], capture_output=True, text=True, timeout=10)
        meta = (json.loads(r.stdout.strip().splitlines()[-1]).get("metadata") or {}) if r.returncode == 0 else {}
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return None
    low = {str(k).lower(): v for k, v in meta.items()}
    d, h = clean_device(low.get("x-amz-meta-holocene-device"), low.get("x-amz-meta-holocene-host"))
    return (d, h) if d or h else None


def memo_sender(memo_id: str, key: str | None, presence: "Presence" = None, lookup=None, source: list | None = None):
    """(device, host) that uploaded the memo: from this process's memory, else the inbox object's S3 metadata."""
    presence = presence or PRESENCE
    who = presence.sender(memo_id)
    src = "upload" if who else None
    if not who and key:
        who = (lookup or stored_sender)(key)
        if who:
            src = "s3_metadata"
            presence.sent(memo_id, *who)
    if source is not None:
        source.append(src)
    return who or (None, None)


def presence_answer(memo_id: str, key: str | None, presence: "Presence" = None, lookup=None) -> dict:
    """GET /upload/presence: did this memo come from a car whose push stream is live? Unknown sender: car_live false."""
    presence = presence or PRESENCE
    src: list = []
    device, host = memo_sender(memo_id, key, presence, lookup, src)
    source = src[0]
    state = presence.live(device) if device else {"live": False, "host": None, "streams": 0, "since": None}
    return {"memo_id": memo_id, "device": device, "host": host, "source": source, **state,
            "car_live": host == "car" and state["live"]}


def build_uploaded_envelope(key: str, size: int, content_type: str, user_agent: str, upload_ms: float, capture=None,
                            device=None, host=None) -> dict:
    memo_id = memo_id_for(key)
    ce_type = "bloodbank.audio.memo.uploaded"
    env = {
        "specversion": "1.0",
        "id": str(uuid.uuid4()),
        "source": f"urn:33god:service:{SERVICE}",
        "type": ce_type,
        "subject": "bloodbank.evt.audio.memo.uploaded",
        "time": now_iso(),
        "datacontenttype": "application/json",
        "correlationid": memo_id,
        "causationid": None,
        "producer": SERVICE,
        "service": SERVICE,
        "domain": "audio",
        "schemaref": f"{ce_type}.v1",
        "dataschema": f"apicurio://holyfields/{ce_type}/versions/1",
        "kind": "event",
        "actor": {"type": "service", "agent_id": f"bloodbank.service.{SERVICE}", "cli": None, "provider": None, "model": None},
        "ordering_key": f"memo:{memo_id}",
        "data": {
            "memo_id": memo_id, "s3_key": key, "target_agent_id": agent_from_key(key),
            "occurred_at": now_iso(), "bytes": size, "content_type": content_type,
            "client_user_agent": user_agent, "upload_ms": round(upload_ms, 1),
        },
    }
    if capture:
        env["data"]["capture"] = capture
    if device:
        env["data"]["device_id"] = device
    if host:
        env["data"]["device_host"] = host
    return env


# ---------------------------------------------------------------- playback beacon

REPLY_KEY_RE = re.compile(
    r"^replies/(\d{4})/(\d{2})/(\d{2})/(\d{2})(\d{2})(\d{2})Z-(?P<agent>.+)-(?P<memo>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(ogg|webm|m4a|mp3)$")
PHASES = ("started", "ended", "blocked", "error", "skipped")


def parse_reply_key(key: str):
    """(memo_id, agent, rendered_at) from a reply key, or None for keys without a full memo id."""
    m = REPLY_KEY_RE.match(key or "")
    if not m:
        return None
    y, mo, d, h, mi, sec = (int(m.group(i)) for i in range(1, 7))
    try:
        rendered = datetime(y, mo, d, h, mi, sec, tzinfo=timezone.utc)
    except ValueError:
        rendered = None
    return m.group("memo"), m.group("agent"), rendered


# The live arbiter, read back from CLAIM_STATE_FILE: built here, after parse_reply_key, which reading its keys needs.
CLAIMS = ReplyClaims(state_file=CLAIM_STATE_FILE, quiet=OPERATOR_CALL.refuses, in_car=car_presence)


def _envelope(action: str, memo_id: str, data: dict) -> dict:
    ce_type = f"bloodbank.audio.memo.{action}"
    return {
        "specversion": "1.0", "id": str(uuid.uuid4()), "source": f"urn:33god:service:{SERVICE}",
        "type": ce_type, "subject": f"bloodbank.evt.audio.memo.{action}", "time": now_iso(),
        "datacontenttype": "application/json", "correlationid": memo_id, "causationid": None,
        "producer": SERVICE, "service": SERVICE, "domain": "audio",
        "schemaref": f"{ce_type}.v1", "dataschema": f"apicurio://holyfields/{ce_type}/versions/1", "kind": "event",
        "actor": {"type": "service", "agent_id": f"bloodbank.service.{SERVICE}", "cli": None, "provider": None, "model": None},
        "ordering_key": f"memo:{memo_id}", "data": {"memo_id": memo_id, "occurred_at": now_iso(), **data},
    }


def deliberate_skip(beacon: dict) -> bool:
    """The pad dropped a reply because the driver started a note over the fast desk's answer (beacon skipped, error
    barged_in). That is the driver's own choice, not a failure: no audio.memo.failed (ntfy-router pages the phone for
    every failed fact, and memo:trace would print FAILED). The car's speech fact (audio.memo.notified, halt) records it."""
    return beacon.get("phase") == "skipped" and str(beacon.get("error") or "").strip() == "barged_in"


def build_playback_envelope(beacon: dict, user_agent: str):
    """Bloodbank envelope for a pad playback beacon, or None when the beacon cannot be tied to a memo."""
    key = beacon.get("reply_key")
    parsed = parse_reply_key(key)
    phase = beacon.get("phase")
    if not parsed or phase not in PHASES:
        return None
    memo_id, agent, rendered = parsed
    age_ms = int((datetime.now(timezone.utc) - rendered).total_seconds() * 1000) if rendered else None
    if phase in ("started", "ended"):
        secs = beacon.get("seconds")
        chunks = beacon.get("chunks")
        return _envelope("played", memo_id, {
            "target_agent_id": agent, "reply_s3_key": key, "phase": phase,
            "played_seconds": round(float(secs), 2) if isinstance(secs, (int, float)) and secs >= 0 else None,
            "client_user_agent": user_agent[:200], "reply_age_ms": age_ms if age_ms is None or age_ms >= 0 else 0,
            # the car spoke this reply from its chunks (replies/...-cNNofMM.opus) rather than the full file
            **({"chunks": chunks} if isinstance(chunks, int) and not isinstance(chunks, bool) and 1 < chunks <= 99 else {})})
    code = {"blocked": "autoplay_blocked", "skipped": "not_played"}.get(phase, "playback_error")
    default_msg = {"blocked": "sound is locked: tap the pad once",
                   "skipped": "the pad chose not to play this reply"}.get(phase, "audio element error")
    return _envelope("failed", memo_id, {
        "target_agent_id": agent, "s3_key": key, "reply_s3_key": key, "stage": "playback", "error_code": code,
        "error_message": str(beacon.get("error") or default_msg)[:300],
        "retryable": True, "attempt": 1, "client_user_agent": user_agent[:200]})


WHEEL_KEYS_MAX_BYTES = 32768
WHEEL_KEYS_MAX_LINES = 200


def wheel_key_lines(ev: dict) -> list:
    """The inspector lines of a wheel_keys upload: strings only, bounded count and length, control chars dropped."""
    raw = ev.get("lines")
    if not isinstance(raw, list):
        return []
    return [re.sub(r"[\x00-\x1f\x7f]", " ", x)[:300] for x in raw[:WHEEL_KEYS_MAX_LINES] if isinstance(x, str)]


CLIENT_EVENTS = ("record_started", "record_stopped", "record_failed", "record_silent", "upload_failed", "upload_recovered")
KEY_RE = re.compile(r"^inbox/[^/]+/\d{4}/\d{2}/\d{2}/[^/]+\.(ogg|webm|m4a|mp3|wav|opus|mp4)$")


SPEECH_ACTIONS = ("queued", "deferred", "start", "end", "halt", "drop", "ignored", "mic", "chunk", "wait")
SPEECH_MEMO_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def speech_decision(raw):
    """A speech-queue decision from the car, bounded and typed, or None."""
    if not isinstance(raw, dict) or raw.get("action") not in SPEECH_ACTIONS:
        return None
    clean = lambda v, n: re.sub(r"[\x00-\x1f\x7f]", " ", v)[:n] if isinstance(v, str) else None
    out = {"speech_action": raw["action"], "speech_kind": clean(raw.get("kind"), 20), "speech_id": clean(raw.get("id"), 200),
           "speech_reason": clean(raw.get("reason"), 80), "mic": clean(raw.get("mic"), 12)}
    for k in ("seq", "at", "mono_ms"):
        v = raw.get(k)
        if isinstance(v, int) and not isinstance(v, bool):
            out["device_at" if k == "at" else k] = v
    memo = raw.get("memo_id")
    if isinstance(memo, str) and SPEECH_MEMO_RE.match(memo):
        out["memo_id"] = memo
    return out


# Published as facts: what was said (or refused) for a memo. "queued" is the arbiter's bookkeeping (the start that
# follows carries waited_ms), "ignored" names no utterance and "mic" no memo, "chunk" / "wait" are the steps inside one
# chunked reply (seq = the chunk): those stay in the log.
SPEECH_FACT_ACTIONS = ("start", "end", "halt", "drop", "deferred")


def build_speech_envelope(d: dict, memo_id: str, key: str | None, user_agent: str):
    """bloodbank.audio.memo.notified for one memo-tied speech decision, or None for log-only ones."""
    if d.get("speech_action") not in SPEECH_FACT_ACTIONS:
        return None
    at = d.get("device_at")
    device_at = None
    if isinstance(at, int) and 1_000_000_000_000 <= at < 10_000_000_000_000:  # epoch milliseconds
        device_at = datetime.fromtimestamp(at / 1000, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    mic = d.get("mic")
    return _envelope("notified", memo_id, {
        "s3_key": key, "target_agent_id": agent_from_key(key) if key else None,
        "utterance": d.get("speech_kind") or "unknown", "decision": d["speech_action"],
        "reason": d.get("speech_reason") or None, "utterance_id": d.get("speech_id") or None,
        "device_at": device_at, "recording": (mic in ("arming", "recording")) if isinstance(mic, str) else None,
        "mic": mic, "seq": d.get("seq"), "mono_ms": d.get("mono_ms"),
        "client_user_agent": user_agent[:200] or None, "source": "holocene-auto"})


def build_client_envelope(ev: dict, user_agent: str):
    """failed(stage record|upload) for a device-side failure, or None for log-only events / bad input."""
    key = ev.get("key")
    kind = ev.get("event")
    if not isinstance(key, str) or not KEY_RE.match(key) or kind not in ("record_failed", "record_silent", "upload_failed"):
        return None
    stage = "upload" if kind == "upload_failed" else "record"
    attempts = ev.get("attempts")
    capture = parse_capture(ev.get("capture"))
    if kind == "record_silent":
        # The pad held the recording back: nothing was uploaded, so this is the whole story of the memo.
        peak = capture["peak_dbfs"] if capture else None
        return _envelope("failed", memo_id_for(key), {
            "target_agent_id": agent_from_key(key), "s3_key": key, "stage": "record", "error_code": "silent_capture",
            "error_message": ("no sound reached the microphone"
                              + (f" (peak {peak} dBFS, threshold {SILENCE_DBFS:g})" if peak is not None else ""))[:300],
            "retryable": False, "attempt": 1, "client_user_agent": user_agent[:200], "source": "agent-pad",
            **({"capture": capture} if capture else {})})
    return _envelope("failed", memo_id_for(key), {
        "target_agent_id": agent_from_key(key), "s3_key": key, "stage": stage,
        "error_code": str(ev.get("code") or kind)[:60], "error_message": str(ev.get("error") or kind)[:300],
        "retryable": bool(ev.get("retryable", kind == "upload_failed")),
        "attempt": attempts if isinstance(attempts, int) and attempts >= 1 else 1,
        "client_user_agent": user_agent[:200], "source": "agent-pad", **({"capture": capture} if capture else {})})


# ---------------------------------------------------------------- earshot beacon

EARSHOT_BUCKET = "earshot"
EARSHOT_PHASES = {"detected": "detected", "started": "started", "finished": "ended", "failed": "failed", "missed": "skipped"}
HEARTBEAT_PHASE = "heartbeat"   # liveness only: logged + persisted, never published as a fact
EARSHOT_CHANNEL_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
EARSHOT_TELEMETRY_ONLY = ("audio", "channels", "incall", "call", "playback", "location",
                          "client_ip", "client_ip_src")   # logged and persisted, never part of a Bloodbank fact
RFC3339_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$")
MAX_SKEW_MS = 86_400_000        # a phone more than a day off its clock has bigger problems
# Compose bind-mounts this into the container; empty = stdout logging only (dev).
EARSHOT_JSONL = os.environ.get("EARSHOT_BEACON_JSONL", "")
EARSHOT_JSONL_MAX_BYTES = 64 * 1024 * 1024


def persist_heard(rec: dict) -> None:
    """Append one accepted beacon to the durable JSONL (host-mounted volume). Fail-open: a mount or
    disk problem must never cost the phone its 200."""
    if not EARSHOT_JSONL:
        return
    try:
        p = Path(EARSHOT_JSONL)
        try:
            if p.stat().st_size > EARSHOT_JSONL_MAX_BYTES:
                old = p.with_name(p.name + ".old")
                try:
                    old.unlink()
                except OSError:
                    pass
                os.replace(p, old)
        except OSError:
            pass  # missing file on first write is normal
        with open(p, "a", encoding="utf-8") as f:
            f.write(json.dumps(rec, separators=(",", ":"), default=str) + "\n")
    except OSError as e:
        log("beacon_jsonl_failed", error=str(e)[:200], path=EARSHOT_JSONL)


def earshot_event_id(key: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"s3://{EARSHOT_BUCKET}/{key}"))


def _epoch(v: str) -> float | None:
    """An RFC 3339 timestamp (already validated) as epoch seconds, or None."""
    try:
        return datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp()
    except (AttributeError, ValueError):
        return None


def _rfc3339(v) -> bool:
    if not isinstance(v, str) or not RFC3339_RE.match(v):
        return False
    try:
        datetime.fromisoformat(v.replace("Z", "+00:00"))
    except ValueError:
        return False
    return True


def _clean_skew(v):
    """(ms, None) for a sane clock_skew_ms, else (None, reason)."""
    if v is None:
        return None, None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or v in (float("inf"), float("-inf")):
        return None, "bad clock_skew_ms"
    ms = int(round(v))
    if abs(ms) > MAX_SKEW_MS:
        return None, "bad clock_skew_ms"
    return ms, None


EARSHOT_RINGER_MODES = ("normal", "vibrate", "silent")
EARSHOT_INTERRUPTION_FILTERS = ("all", "priority", "alarms", "none", "unknown")
EARSHOT_AUDIO_STREAMS = ("ring", "notification", "alarm", "music", "voice_call")
EARSHOT_INCALL_PATHS = ("speaker", "route_only", "failed")   # how loud an alarm that met a phone call managed to be
EARSHOT_CALL_RE = CALL_KIND_RE                              # the kind of call: in_call, in_communication, ...
EARSHOT_MEDIA_ROUTES = ("speaker", "wired", "bluetooth", "unknown")   # route category only, never a device name or address
MAX_STREAM_INDEX = 1000          # AudioManager indexes are single or double digits; this only rejects garbage
MAX_FOLLOWED_CHANNELS = 16


def _clean_audio(v):
    """The phone's audio setup as a clean dict, or None when absent or malformed (lenient: the caller drops it
    and still accepts the beacon). Keeps only the known fields; every stream needs integer cur <= max."""
    if not isinstance(v, dict):
        return None
    ringer, dnd, streams = v.get("ringer_mode"), v.get("interruption_filter"), v.get("streams")
    if ringer not in EARSHOT_RINGER_MODES or dnd not in EARSHOT_INTERRUPTION_FILTERS or not isinstance(streams, dict):
        return None
    clean_streams = {}
    for name in EARSHOT_AUDIO_STREAMS:
        s = streams.get(name)
        if s is None:
            continue
        cur, mx = (s.get("cur"), s.get("max")) if isinstance(s, dict) else (None, None)
        ok = all(isinstance(n, int) and not isinstance(n, bool) and 0 <= n <= MAX_STREAM_INDEX for n in (cur, mx))
        if not ok or cur > mx:
            return None
        clean_streams[name] = {"cur": cur, "max": mx}
    clean = {"ringer_mode": ringer, "interruption_filter": dnd, "streams": clean_streams}
    route = v.get("media_route")
    if isinstance(route, str) and route in EARSHOT_MEDIA_ROUTES:   # an unknown route word is dropped, never the audio block
        clean["media_route"] = route
    return clean


def _clean_media_output(v):
    """One playback observation {route, media_level} or None when its route is missing or not a known category.
    An unreadable level (absent, null, negative, non-integer or out of range) is kept as an explicit None."""
    if not isinstance(v, dict) or not isinstance(v.get("route"), str) or v["route"] not in EARSHOT_MEDIA_ROUTES:
        return None
    level = v.get("media_level")
    ok = isinstance(level, int) and not isinstance(level, bool) and 0 <= level <= MAX_STREAM_INDEX
    return {"route": v["route"], "media_level": level if ok else None}


def _clean_playback(v):
    """The EARS-12 playback diagnostic of a receipt, or None when absent or malformed (lenient, like _clean_audio).

    Wire shape: {route, media_level?, zero_on_any_start, latest?: {route, media_level?}, last_zero?: {...}}. The
    top level is the immutable first start; `latest` and `last_zero` are dropped alone when invalid. Without a
    valid first observation and a boolean zero_on_any_start the whole block goes: nothing is guessed."""
    first = _clean_media_output(v)
    if first is None or not isinstance(v.get("zero_on_any_start"), bool):
        return None
    clean = {**first, "zero_on_any_start": v["zero_on_any_start"]}
    for name in ("latest", "last_zero"):
        observed = _clean_media_output(v.get(name))
        if observed is not None:
            clean[name] = observed
    return clean


def _clean_channels(v):
    """The channels a listener follows, or None when absent or malformed (lenient, like _clean_audio)."""
    if not isinstance(v, list) or not 0 < len(v) <= MAX_FOLLOWED_CHANNELS:
        return None
    if not all(isinstance(c, str) and EARSHOT_CHANNEL_RE.match(c) for c in v):
        return None
    return list(dict.fromkeys(v))


def _clean_incall(v):
    """The in-call path of an alarm item (speaker | route_only | failed), or None when absent or unknown (lenient)."""
    return v if isinstance(v, str) and v in EARSHOT_INCALL_PATHS else None


def _clean_call(v):
    """The kind of call an alarm item met, or None when absent or malformed (lenient, like _clean_audio)."""
    return v if isinstance(v, str) and EARSHOT_CALL_RE.fullmatch(v) else None


LOCATION_MAX_ACC_M = 100_000        # horizontal accuracy in metres; a fix worse than 100 km is not a fix
LOCATION_MAX_AT_SKEW_S = 86_400     # the fix's own time may differ from the beacon's by at most a day
LOCATION_DECIMALS = 6               # ~0.1 m; the phone already sends 5, this only caps a client that does not


def _real(v):
    """v as a finite float, or None for a bool, a non-number, NaN, an infinity or an int too big for a float."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    try:
        f = float(v)
    except OverflowError:
        return None
    return f if math.isfinite(f) else None


def _clean_location(v, beacon_at):
    """The phone's last fix as a clean {lat, lon, acc?, at} (EARS-124), or None when absent or malformed (lenient,
    like _clean_audio: the caller drops it and still accepts the beacon).

    lat and lon are required real numbers within +-90 / +-180 (bool, NaN and infinity are not numbers here) and are
    capped to LOCATION_DECIMALS. `at` is the time of the FIX itself: required, RFC 3339, and within
    LOCATION_MAX_AT_SKEW_S of `beacon_at` (the beacon's own, already validated, `at`). acc is optional and is
    dropped ALONE when it is not a finite number in (0, LOCATION_MAX_ACC_M]: the fix is still worth keeping, and the
    seat resolver treats a missing accuracy as the 50 m floor. Unknown fields are dropped."""
    if not isinstance(v, dict):
        return None
    lat, lon = _real(v.get("lat")), _real(v.get("lon"))
    if lat is None or lon is None or not -90 <= lat <= 90 or not -180 <= lon <= 180:
        return None
    fix_at = v.get("at")
    fix_epoch, beacon_epoch = (_epoch(fix_at) if _rfc3339(fix_at) else None), _epoch(beacon_at)
    if fix_epoch is None or beacon_epoch is None or abs(fix_epoch - beacon_epoch) > LOCATION_MAX_AT_SKEW_S:
        return None
    clean = {"lat": round(lat, LOCATION_DECIMALS), "lon": round(lon, LOCATION_DECIMALS)}
    acc = _real(v.get("acc"))
    if acc is not None and 0 < acc <= LOCATION_MAX_ACC_M:
        clean["acc"] = acc
    clean["at"] = fix_at
    return clean


def validate_heard(beacon):
    """(clean beacon, None) for a well-formed earshot beacon, else (None, reason).

    Required: channel, phase, at, device, app_version. For the five playback phases also key (under
    that channel) and last_modified. phase "heartbeat" is liveness: key and last_modified optional
    (validated when present). Optional on every beacon: error, clock_skew_ms (phone clock minus
    server clock, ms), audio (the phone's audio setup), channels (the channels it follows), and for an alarm
    item that met a phone call incall (speaker | route_only | failed) and call (the kind of call), and on a
    receipt playback (route category and media level at start), and on a heartbeat location {lat, lon, acc?, at}
    (the phone's last fix, EARS-124; heartbeats only); those six are dropped, not refused, when malformed.
    Anything else is dropped.
    """
    if not isinstance(beacon, dict):
        return None, "body is not a JSON object"
    channel, key, phase = beacon.get("channel"), beacon.get("key"), beacon.get("phase")
    if not isinstance(channel, str) or not EARSHOT_CHANNEL_RE.match(channel):
        return None, "bad channel"
    heartbeat = phase == HEARTBEAT_PHASE
    if phase not in EARSHOT_PHASES and not heartbeat:
        return None, "bad phase"
    key_bad = (not isinstance(key, str) or not 0 < len(key) <= 512 or not key.startswith(channel + "/")
               or len(key) == len(channel) + 1 or ".." in key.split("/") or re.search(r"[\x00-\x1f\x7f]", key))
    if key is None:
        if not heartbeat:
            return None, "bad key"
    elif key_bad:
        return None, "bad key"
    last_modified = beacon.get("last_modified")
    if last_modified is None:
        if not heartbeat:
            return None, "bad last_modified"
    elif not _rfc3339(last_modified):
        return None, "bad last_modified"
    if not _rfc3339(beacon.get("at")):
        return None, "bad at"
    for f in ("device", "app_version"):
        v = beacon.get(f)
        if not isinstance(v, str) or not 0 < len(v) <= 80:
            return None, f"bad {f}"
    err = beacon.get("error")
    if err is not None and not isinstance(err, str):
        return None, "bad error"
    skew, why = _clean_skew(beacon.get("clock_skew_ms"))
    if why:
        return None, why
    clean = {"channel": channel, "phase": phase, "at": beacon["at"],
             "device": beacon["device"], "app_version": beacon["app_version"]}
    if key is not None:
        clean["key"] = key
    if last_modified is not None:
        clean["last_modified"] = last_modified
    if err:
        clean["error"] = re.sub(r"[\x00-\x1f\x7f]", " ", err)[:300]
    if skew is not None:
        clean["clock_skew_ms"] = skew
    audio = _clean_audio(beacon.get("audio"))
    if audio is not None:
        clean["audio"] = audio
    channels = _clean_channels(beacon.get("channels"))
    if channels is not None:
        clean["channels"] = channels
    incall = _clean_incall(beacon.get("incall"))
    if incall is not None:
        clean["incall"] = incall
    call = _clean_call(beacon.get("call"))
    if call is not None:
        clean["call"] = call
    playback = None if heartbeat else _clean_playback(beacon.get("playback"))   # a receipt's, never a heartbeat's
    if playback is not None:
        clean["playback"] = playback
    location = _clean_location(beacon.get("location"), beacon["at"]) if heartbeat else None   # a heartbeat's, never a playback beacon's
    if location is not None:
        clean["location"] = location
    return clean, None


def build_heard_envelope(beacon: dict, user_agent: str) -> dict:
    """bloodbank.audio.earshot.<action> fact for a validated beacon (see validate_heard)."""
    action = EARSHOT_PHASES[beacon["phase"]]
    event_id = earshot_event_id(beacon["key"])
    ce_type = f"bloodbank.audio.earshot.{action}"
    return {
        "specversion": "1.0", "id": str(uuid.uuid4()), "source": f"urn:33god:service:{SERVICE}",
        "type": ce_type, "subject": f"bloodbank.evt.audio.earshot.{action}", "time": now_iso(),
        "datacontenttype": "application/json", "correlationid": event_id, "causationid": None,
        "producer": SERVICE, "service": SERVICE, "domain": "audio",
        "schemaref": f"{ce_type}.v1", "dataschema": f"apicurio://holyfields/{ce_type}/versions/1", "kind": "event",
        "actor": {"type": "service", "agent_id": f"bloodbank.service.{SERVICE}", "cli": None, "provider": None, "model": None},
        "ordering_key": f"earshot:{event_id}",
        # audio, channels, incall, call, playback and location are device telemetry for `earshot status|trace` and the
        # seat resolver; the fact's data stays what its schema says. Everything in EARSHOT_TELEMETRY_ONLY is stripped
        # here, so a location (a heartbeat's field, and heartbeats are never published) can never reach a fact.
        "data": {**{k: v for k, v in beacon.items() if k not in EARSHOT_TELEMETRY_ONLY},
                 "event_id": event_id, "occurred_at": now_iso(), "client_user_agent": user_agent[:200]},
    }


def publish_async(env: dict, key: str) -> None:
    if not EMIT_FACTS:
        return

    def work():
        try:
            nats_publish(env["subject"], json.dumps(env, separators=(",", ":")).encode())
            log("fact_published", key=key, memo_id=env["correlationid"], fact=env["type"][len("bloodbank."):],
                fact_id=env["id"])
        except Exception as e:  # noqa: BLE001 - fail open
            log("fact_failed", key=key, memo_id=env["correlationid"], error=str(e)[:200], nats=f"{NATS_HOST}:{NATS_PORT}")
    threading.Thread(target=work, daemon=True).start()


def nats_publish(subject: str, body: bytes, timeout: float = 3.0) -> None:
    with socket.create_connection((NATS_HOST, NATS_PORT), timeout=timeout) as s:
        f = s.makefile("rwb", buffering=0)
        f.readline()  # INFO
        f.write(b'CONNECT {"verbose":false,"pedantic":false,"name":"agent-pad-upload","lang":"py-stdlib"}\r\n')
        f.write(b"PUB " + subject.encode() + b" " + str(len(body)).encode() + b"\r\n" + body + b"\r\n")
        f.write(b"PING\r\n")
        f.flush()
        while True:
            line = f.readline()
            if not line:
                raise IOError("NATS closed before PONG")
            if line.startswith(b"PONG"):
                return
            if line.startswith(b"-ERR"):
                raise IOError(line.decode(errors="replace").strip())


def build_wake_hint(key: str, body: bytes, device=None, host=None) -> dict:
    """What the watcher needs to start a memo without listing S3: the same fields its listing yields."""
    hint = {"key": key, "size": len(body), "uploaded_at": now_iso(), "memo_id": memo_id_for(key)}
    if len(body) <= WAKE_ETAG_MAX_BYTES:
        hint["etag"] = hashlib.md5(body).hexdigest()
    if device:
        hint["device"] = device
    if host:
        hint["host"] = host
    return hint


def wake_post(url: str, hint: dict, timeout: float) -> int:
    """POST the hint (http only, stdlib). Returns the status; raises on a refused or slow watcher."""
    u = urllib.parse.urlparse(url)
    c = http.client.HTTPConnection(u.hostname, u.port or 80, timeout=timeout)
    try:
        c.request("POST", u.path or "/", body=json.dumps(hint, separators=(",", ":")).encode(),
                  headers={"Content-Type": "application/json"})
        r = c.getresponse()
        r.read()
        return r.status
    finally:
        c.close()


def wake_watcher_async(key: str, body: bytes, device=None, host=None, url: str | None = None) -> None:
    """Tell the inbox watcher a memo just landed (see WAKE_URL). A thread, so the PUT's own answer never waits on it."""
    url = WAKE_URL if url is None else url
    if not url or not key.startswith("inbox/") or agent_from_key(key) is None:
        return
    t0 = time.time()

    def work():
        ok = False
        try:
            hint = build_wake_hint(key, body, device, host)
            status = wake_post(url, hint, WAKE_TIMEOUT_S)
            ok = status == 202
            log("wake_hint", key=key, memo_id=hint["memo_id"], status=status, ms=int((time.time() - t0) * 1000))
        except Exception as e:  # noqa: BLE001 - fail open: the watcher's own poll finds the memo
            log("wake_hint", key=key, memo_id=memo_id_for(key), status=0, error=f"{type(e).__name__}: {e}"[:160],
                ms=int((time.time() - t0) * 1000))
        finally:
            with WAKE_STATS_LOCK:
                WAKE_STATS["sent" if ok else "failed"] += 1

    threading.Thread(target=work, daemon=True).start()


def wake_beat_once(url: str | None = None, timeout: float | None = None) -> int:
    """POST one beat {boot, wake_sent, wake_failed} to the watcher. The status; raises on a refused or slow watcher."""
    with WAKE_STATS_LOCK:
        stats = dict(WAKE_STATS)
    return wake_post(WAKE_BEAT_URL if url is None else url,
                     {"boot": PUSH.boot, "wake_sent": stats["sent"], "wake_failed": stats["failed"]},
                     WAKE_TIMEOUT_S if timeout is None else timeout)


def wake_beat_forever(stop: threading.Event | None = None) -> None:
    """Beat every WAKE_BEAT_S; logs only when the watcher starts or stops answering, never every beat."""
    if not WAKE_BEAT_URL or WAKE_BEAT_S <= 0:
        return
    stop = stop or threading.Event()
    up = None
    while not stop.is_set():
        try:
            status, err = wake_beat_once(), None
        except Exception as e:  # noqa: BLE001 - the watcher is down or restarting: it lists fast on its own then
            status, err = 0, f"{type(e).__name__}: {e}"[:160]
        now_up = status == 202
        if now_up != up:
            log("wake_beat", status=status, up=now_up, error=err, url=WAKE_BEAT_URL)
            up = now_up
        stop.wait(WAKE_BEAT_S)


def emit_uploaded_async(key: str, size: int, content_type: str, user_agent: str, upload_ms: float, capture=None,
                        device=None, host=None) -> None:
    if not EMIT_FACTS or not key.startswith("inbox/") or agent_from_key(key) is None:
        return

    def work():
        env = build_uploaded_envelope(key, size, content_type, user_agent, upload_ms, capture, device, host)
        try:
            nats_publish(env["subject"], json.dumps(env, separators=(",", ":")).encode())
            log("fact_published", key=key, memo_id=env["correlationid"], fact="audio.memo.uploaded", fact_id=env["id"])
        except Exception as e:  # noqa: BLE001 — fail open: the upload already succeeded
            log("fact_failed", key=key, memo_id=env["correlationid"], fact="audio.memo.uploaded", error=str(e)[:200],
                nats=f"{NATS_HOST}:{NATS_PORT}")

    threading.Thread(target=work, daemon=True).start()


# ---------------------------------------------------------------- push channel for the car (SSE)
#
# GET /upload/events is a Server-Sent Events stream: one `memo` event per voice-memo fact the car can act on, read from
# NATS (core subscription, stdlib) and reduced to the ids and keys the pad needs, so a new reply, reply chunk, progress
# clip or stage change reaches the car the moment it is published instead of on the pad's next 2 s poll. The pad keeps
# polling as the fallback; this only makes it early. A `beat` event every PUSH_HEARTBEAT_S keeps Cloudflare and Traefik
# from closing an idle stream and tells the pad whether NATS is behind it; every event has an id (<boot>-<n>) so a
# reconnect with Last-Event-ID replays what it missed from a short ring (a new boot replays nothing: the pad re-polls).

PUSH_SUBJECTS = ("bloodbank.evt.audio.memo.>", "bloodbank.evt.agent.invocation.progressed")
# What the car can act on. uploaded / notified / played are the pad's own doing: never echoed back to it.
PUSH_FACTS = ("received", "transcribed", "dispatched", "narrated", "voiced", "replied", "failed")
PUSH_HEARTBEAT_S = float(os.environ.get("PUSH_HEARTBEAT_S", "15"))
PUSH_MAX_CLIENTS = int(os.environ.get("PUSH_MAX_CLIENTS", "32"))
# A stream is recycled (the client reconnects ~3 s later and Last-Event-ID replays the gap). Short, so a stream an edge
# keeps open for a client that is gone (Cloudflare held one for 10 min) stops counting as a live car soon (Presence).
PUSH_MAX_AGE_S = float(os.environ.get("PUSH_MAX_AGE_S", "180"))
PUSH_RING = 200
PUSH_NATS_IDLE_S = 150.0   # the server PINGs every 2 min: silence longer than this is a dead connection
PUSH_KEY_PREFIX = {"reply_s3_key": "replies/", "chunk_s3_key": "replies/", "progress_s3_key": "progress/"}


def push_event(env) -> dict | None:
    """The compact event the car gets for one NATS envelope, or None when it is nothing the car acts on."""
    if not isinstance(env, dict):
        return None
    ce_type = env.get("type") if isinstance(env.get("type"), str) else ""
    data = env.get("data") if isinstance(env.get("data"), dict) else {}
    at = env.get("time") if isinstance(env.get("time"), str) else None
    if ce_type == "bloodbank.agent.invocation.progressed":
        ctx = data.get("context") if isinstance(data.get("context"), dict) else {}
        memo = ctx.get("memo_id")
        if not isinstance(memo, str) or not MEMO_UUID_RE.match(memo):
            return None  # a turn that is not a voice memo's
        seq = data.get("seq")
        return {"fact": "progressed", "memo_id": memo, "at": at,
                **({"seq": seq} if isinstance(seq, int) and not isinstance(seq, bool) else {})}
    if not ce_type.startswith("bloodbank.audio.memo."):
        return None
    action = ce_type.rsplit(".", 1)[1]
    if action not in PUSH_FACTS:
        return None
    memo = data.get("memo_id") or env.get("correlationid")
    if not isinstance(memo, str) or not MEMO_UUID_RE.match(memo):
        return None
    out = {"fact": action, "memo_id": memo, "at": at}
    agent = data.get("target_agent_id")
    if isinstance(agent, str) and agent:
        out["agent"] = agent[:80]
    for k, prefix in PUSH_KEY_PREFIX.items():
        v = data.get(k)
        if isinstance(v, str) and v.startswith(prefix) and ".." not in v.split("/") and len(v) <= 300:
            out[k] = v
    generations = data.get("audio_generations")
    if isinstance(generations, dict):
        # A voiced chunk may carry a future full-reply key as correlation. It
        # is not yet an audio grant: never forward it as an admitted key.
        out["audio_generations"] = {k: generations[k] for k in PUSH_KEY_PREFIX
                                    if k in out and isinstance(generations.get(k), str)
                                    and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", generations[k])}
        for field in PUSH_KEY_PREFIX:
            if field not in out["audio_generations"]:
                out.pop(field, None)
    for k in ("chunk", "chunks", "narration", "seq"):
        v = data.get(k)
        if isinstance(v, int) and not isinstance(v, bool) and v >= 0:
            out[k] = v
    for k in ("stage", "error_code"):
        v = data.get(k)
        if action == "failed" and isinstance(v, str):
            out[k] = v[:60]
    return out


class PushClient:
    def __init__(self):
        self.q = queue.Queue(maxsize=256)
        self.overflow = False   # events were dropped: the client is told to re-poll


class PushSignal:
    """A named SSE event that is state, not a memo fact (the operator's `call`): no id, not in the replay ring (a stream
    that opens gets the current state instead), and the pad's memo parser never sees it."""
    __slots__ = ("name", "data")

    def __init__(self, name: str, data: dict):
        self.name, self.data = name, data


class PushHub:
    """Fan-out of push events to every open stream, plus a short replay ring."""

    def __init__(self, ring: int = PUSH_RING, max_clients: int = PUSH_MAX_CLIENTS):
        self._lock = threading.Lock()
        self._clients: set = set()
        self._ring: list = []
        self._ring_max = ring
        self._max = max_clients
        self._n = 0
        self.boot = uuid.uuid4().hex[:8]
        self.nats_up = False
        self.published = 0

    def publish(self, ev: dict) -> str:
        ev = copy.deepcopy(ev)  # immutable generation binding survives caller mutation
        with self._lock:
            self._n += 1
            ev_id = f"{self.boot}-{self._n}"
            self._ring.append((self._n, ev_id, ev))
            del self._ring[:-self._ring_max]
            self.published += 1
            for c in self._clients:
                try:
                    c.q.put_nowait((ev_id, ev))
                except Exception:  # noqa: BLE001 - full: drop, the client re-polls
                    c.overflow = True
        return ev_id

    def signal(self, name: str, data: dict) -> int:
        """Send a named state event (PushSignal) to every open stream now. The number of streams it was queued for."""
        n = 0
        with self._lock:
            for c in self._clients:
                try:
                    c.q.put_nowait((None, PushSignal(name, data)))
                    n += 1
                except Exception:  # noqa: BLE001 - full: the client re-polls, and its reconnect gets the state
                    c.overflow = True
        return n

    def subscribe(self, last_id: str | None):
        """(client, backlog) or None when the hub is full. The backlog is what a reconnect with Last-Event-ID missed."""
        with self._lock:
            if len(self._clients) >= self._max:
                return None
            c = PushClient()
            self._clients.add(c)
            backlog = []
            if isinstance(last_id, str) and "-" in last_id:
                boot, _, n = last_id.rpartition("-")
                if boot == self.boot and n.isdigit():
                    backlog = [(i, e) for k, i, e in self._ring if k > int(n)]
            return c, backlog

    def unsubscribe(self, c) -> None:
        with self._lock:
            self._clients.discard(c)

    def clients(self) -> int:
        with self._lock:
            return len(self._clients)


PUSH = PushHub()

# No production authority is enrolled here. A trusted source integration may
# inject an Admission in-process; there is deliberately no configuration route.
AUDIO_ADMISSION = None


def admitted_push_event(event, admission=None):
    """Remove audio identities unless every one is freshly generation-admitted."""
    if not isinstance(event, dict):
        return event
    keys = [(field, event[field]) for field in PUSH_KEY_PREFIX if field in event]
    if not keys:
        return event
    generations = event.get("audio_generations")
    checker = admission if admission is not None else AUDIO_ADMISSION
    try:
        allowed = isinstance(generations, dict) and all(field in generations for field, _ in keys) and checker is not None and checker.permits([(key, generations[field]) for field, key in keys])
    except Exception:
        allowed = False
    if allowed:
        return event
    return {k: v for k, v in event.items() if k not in PUSH_KEY_PREFIX and k != "audio_generations"}


def sse_frame(event: str, data: dict, ev_id: str | None = None) -> bytes:
    head = f"id: {ev_id}\n" if ev_id else ""
    return f"{head}event: {event}\ndata: {json.dumps(data, separators=(',', ':'))}\n\n".encode()


# Early push: the watcher's fact reaches the car through bb-emit -> NATS -> this proxy, which costs a subprocess (0.12-0.25 s
# for voiced) before the pad hears of the chunk it can already fetch. POST /internal/push {action, memo_id, data} (the same
# `data` the watcher gives bb-emit) publishes the compact event to the open streams at once, and the fact that follows
# over NATS is dropped as the duplicate it is. Not under /upload/, so Traefik never routes it: only a local caller (the
# container's published 127.0.0.1 port) can reach it.
HINT_ACTIONS = tuple(a for a in PUSH_FACTS if a != "failed")  # an error is never pushed ahead of its fact
HINT_TTL_S = 120.0
_HINTED: dict = {}
_HINTED_LOCK = threading.Lock()


def push_ident(ev: dict) -> tuple:
    """What makes two push events the same fact: the fact, the memo and whichever key / index names the audio."""
    key = ev.get("chunk_s3_key") or ev.get("reply_s3_key") or ev.get("progress_s3_key")
    bindings = ev.get("audio_generations")
    exact = tuple(sorted(bindings.items())) if isinstance(bindings, dict) else ()
    return (ev.get("fact"), ev.get("memo_id"), key, None if key else (ev.get("chunk"), ev.get("narration"), ev.get("seq")), exact)


def hint_push(body, hub: PushHub = PUSH, now: float | None = None) -> dict | None:
    """Publish one fact's push event early (see HINT_ACTIONS). The event, or None for a body that is not one."""
    if not isinstance(body, dict) or body.get("action") not in HINT_ACTIONS or not isinstance(body.get("data"), dict):
        return None
    memo = body.get("memo_id") or body["data"].get("memo_id")
    if not isinstance(memo, str) or not MEMO_UUID_RE.match(memo):
        return None
    now = time.time() if now is None else now
    ev = push_event({"type": f"bloodbank.audio.memo.{body['action']}", "time": now_iso(), "correlationid": memo,
                     "data": {**body["data"], "memo_id": memo}})
    if not ev:
        return None
    with _HINTED_LOCK:
        for k in [k for k, t in _HINTED.items() if now - t > HINT_TTL_S]:
            del _HINTED[k]
        _HINTED[push_ident(ev)] = now
    hub.publish(ev)
    return ev


def _already_pushed(ev: dict, now: float | None = None) -> bool:
    """True once, for the NATS copy of an event hint_push already sent."""
    now = time.time() if now is None else now
    with _HINTED_LOCK:
        t = _HINTED.pop(push_ident(ev), None)
    return t is not None and now - t <= HINT_TTL_S


def handle_nats_msg(subject: str, payload: bytes, hub: PushHub = PUSH) -> dict | None:
    try:
        env = json.loads(payload)
    except ValueError:
        return None
    ev = push_event(env)
    if ev and _already_pushed(ev):
        return None  # the car heard of it from the watcher's early push
    if ev:
        hub.publish(ev)
    return ev


def nats_read_loop(rf, write, hub: PushHub = PUSH) -> None:
    """Read NATS protocol lines until the connection ends: MSG -> handle, PING -> PONG, -ERR -> raise."""
    while True:
        line = rf.readline()
        if not line:
            raise IOError("NATS closed the connection")
        if line.startswith(b"MSG "):
            parts = line.split()
            size = int(parts[-1])
            payload = rf.read(size + 2)[:size]
            handle_nats_msg(parts[1].decode(errors="replace"), payload, hub)
        elif line.startswith(b"PING"):
            write(b"PONG\r\n")
        elif line.startswith(b"-ERR"):
            raise IOError(line.decode(errors="replace").strip())


def nats_subscribe_forever(hub: PushHub = PUSH) -> None:
    """Keep one core NATS subscription to the memo facts alive for the push channel (reconnect with backoff)."""
    backoff, last_err = 1.0, None
    while True:
        try:
            with socket.create_connection((NATS_HOST, NATS_PORT), timeout=10) as s:
                s.settimeout(PUSH_NATS_IDLE_S)
                rf = s.makefile("rb")
                rf.readline()  # INFO
                subs = "".join(f"SUB {subj} {i}\r\n" for i, subj in enumerate(PUSH_SUBJECTS, 1))
                s.sendall(b'CONNECT {"verbose":false,"pedantic":false,"name":"agent-pad-push","lang":"py-stdlib"}\r\n'
                          + subs.encode() + b"PING\r\n")
                hub.nats_up = True
                backoff = 1.0
                if last_err is not None:
                    log("push_nats_up", nats=f"{NATS_HOST}:{NATS_PORT}", subjects=list(PUSH_SUBJECTS))
                    last_err = None
                nats_read_loop(rf, s.sendall, hub)
        except Exception as e:  # noqa: BLE001 - the pad keeps polling; this only makes it early
            hub.nats_up = False
            err = f"{type(e).__name__}: {e}"[:200]
            if err != last_err:
                log("push_nats_down", error=err, nats=f"{NATS_HOST}:{NATS_PORT}", retry_s=backoff)
            last_err = err
            time.sleep(backoff)
            backoff = min(backoff * 2, 15.0)


# ---------------------------------------------------------------- http

CLIENT_IP_MAX_LEN = 64   # longest textual IPv6 (a full IPv4-mapped form) is 45 chars; anything past 64 is not an address


def _clean_ip(value):
    """A header or peer value as a normalised IP string, else None. Strict: it must parse as exactly one IPv4 or IPv6
    address (no list, no port, no scope id, no text around it) and fit CLIENT_IP_MAX_LEN. IPv4-mapped IPv6
    (::ffff:a.b.c.d) comes back as plain IPv4; IPv6 comes back in its compressed lowercase form."""
    if not isinstance(value, str) or len(value) > CLIENT_IP_MAX_LEN:
        return None
    value = value.strip()
    if not value or "%" in value:
        return None
    try:
        ip = ipaddress.ip_address(value)
    except ValueError:
        return None
    if ip.version == 6 and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return str(ip)


def _hop_nets(spec: str) -> tuple:
    """The networks in a comma-separated list, skipping any entry that is not a network."""
    nets = []
    for part in spec.split(","):
        try:
            nets.append(ipaddress.ip_network(part.strip()))
        except ValueError:
            continue
    return tuple(nets)


# Where cloudflared (the one hop that forwards Cloudflare's CF-Connecting-IP) can sit: a docker bridge network. Docker's
# default pool is 172.16.0.0/12 (cloudflared is 172.19.0.22 on the `proxy` network); override for a stack on another pool.
CF_HOP_NETS = _hop_nets(os.environ.get("EARSHOT_CF_HOP_NETS", "172.16.0.0/12"))


def _from_cloudflared(xff_raw, xff_ip) -> bool:
    """May the CF-Connecting-IP of this request be believed? Traefik has no trustedIPs, so it OVERWRITES X-Forwarded-For
    with the true socket peer. Through Cloudflare that peer is cloudflared (a docker bridge address, CF_HOP_NETS). A client
    that reaches traefik directly (a LAN or tailnet device on the published 443, with a CF-Connecting-IP it made up) shows
    up in X-Forwarded-For as its own address, which is not a cloudflared hop. No X-Forwarded-For at all is a request that
    never passed traefik (the container's own loopback port, a dev run): only the host can send that one."""
    if not isinstance(xff_raw, str) or not xff_raw.strip():
        return True
    if xff_ip is None:
        return False
    addr = ipaddress.ip_address(xff_ip)
    return any(addr in net for net in CF_HOP_NETS)


def client_ip(handler) -> tuple[str, str]:
    """(ip, source) for who really sent this request, where source is "cf" | "xff" | "real-ip" | "peer".

    On the road the phone reaches us as phone -> Cloudflare edge -> cloudflared -> traefik -> here, so the socket peer is
    the traefik container, never the phone. The trustworthy hop is Cloudflare's CF-Connecting-IP (the edge sets it, and
    cloudflared and traefik pass it through untouched; traefik overwrites X-Forwarded-For with the cloudflared peer).
    Order: CF-Connecting-IP, then the FIRST entry of X-Forwarded-For, then X-Real-Ip, then the socket peer. A header
    counts only when its value parses as an IP address (see _clean_ip); anything else (a list in CF-Connecting-IP, markup,
    an empty or over-long value) is ignored and the next source is tried, so a header can never put free text into a
    record.
    CF-Connecting-IP is believed only when the request really came through cloudflared (see _from_cloudflared). Traefik
    also listens on the LAN, the tailnet and loopback, and the container's own port is published on loopback, so a device
    that reaches them directly can send any CF-Connecting-IP it likes; there traefik's X-Forwarded-For carries its true
    address, so the header is skipped and that address is reported as "xff".
    This is telemetry for the seat resolver (is the phone on the home Wi-Fi?), never an access decision, and it
    is never part of a Bloodbank fact. A request that bypasses Cloudflare (the host's own, via /etc/hosts) has no CF header
    and falls to the peer.
    """
    headers = getattr(handler, "headers", None)

    def header(name):
        value = headers.get(name) if headers is not None else None
        return value if isinstance(value, str) else None

    xff_raw = header("X-Forwarded-For")
    xff_ip = _clean_ip(xff_raw.split(",", 1)[0]) if xff_raw is not None else None
    cf_ip = _clean_ip(header("CF-Connecting-IP"))
    if cf_ip and _from_cloudflared(xff_raw, xff_ip):
        return cf_ip, "cf"
    real_ip = _clean_ip(header("X-Real-Ip"))
    for ip, src in ((xff_ip, "xff"), (real_ip, "real-ip")):
        if ip:
            return ip, src
    peer = (getattr(handler, "client_address", None) or ("",))[0]
    return _clean_ip(peer) or str(peer)[:CLIENT_IP_MAX_LEN], "peer"


class Handler(http.server.BaseHTTPRequestHandler):
    def _reject(self, code: int, reason: str, key=None, **extra):
        log("upload", key=key, memo_id=memo_id_for(key) if key else None, status=code, reason=reason,
            remote=self.client_address[0], ua=self.headers.get("User-Agent"), **extra)
        self.send_error(code, reason)

    def _reject_unroutable(self, key: str, agent: str, reason: str, ua: str):
        """422 for a memo no agent will ever answer. Not stored (the watcher would only hold it); the body was already
        read, so the pad sees the status instead of a reset connection."""
        shown = re.sub(r"[^A-Za-z0-9_.-]", "?", agent)[:40]
        log("upload", key=key, memo_id=memo_id_for(key), agent=agent, status=422, reason="unroutable_agent", detail=reason,
            remote=self.client_address[0], ua=ua)
        now = time.time()
        if len(_UNROUTABLE_PUBLISHED) > 1000:
            _UNROUTABLE_PUBLISHED.clear()
        if now - _UNROUTABLE_PUBLISHED.get(key, 0) >= UNROUTABLE_FACT_EVERY_S:
            _UNROUTABLE_PUBLISHED[key] = now
            publish_async(_envelope("failed", memo_id_for(key), {
                "target_agent_id": agent, "s3_key": key, "stage": "upload", "error_code": "unknown_agent",
                "error_message": reason[:300], "retryable": False, "attempt": 1, "client_user_agent": ua[:200],
                "source": "agent-pad"}), key)
        try:
            # JSON body: over HTTP/2 (Cloudflare, Traefik) the status line's reason phrase does not reach the pad.
            body = json.dumps({"error": "unroutable_agent", "reason": f"unroutable agent {shown}"}).encode()
            self.send_response(422, f"unroutable agent {shown}")
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except OSError:
            pass

    def do_PUT(self):
        t0 = time.time()
        # Parse the path: /upload/<key>
        if not self.path.startswith("/upload/"):
            return self._reject(404, "not found")

        key = urllib.parse.unquote(self.path[len("/upload/"):])
        if not any(key.startswith(p) for p in ALLOWED_PREFIXES) or ".." in key.split("/"):
            return self._reject(403, "key not allowed", key=key)

        content_length = int(self.headers.get("Content-Length", 0))
        if content_length <= 0 or content_length > 50 * 1024 * 1024:
            return self._reject(400, "invalid content length", key=key, content_length=content_length)

        body = self.rfile.read(content_length)
        content_type = self.headers.get("Content-Type", "application/octet-stream")
        ua = self.headers.get("User-Agent", "")
        raw_capture = self.headers.get(CAPTURE_HEADER)
        capture = parse_capture(raw_capture[:512]) if raw_capture else None
        device, host = clean_device(self.headers.get(DEVICE_HEADER), self.headers.get(HOST_HEADER))
        if len(body) != content_length:
            # The client went away mid-body (a cell drop in the car). Storing the prefix would hand the
            # watcher a cut-off recording and dispatch half a sentence to an agent as a real prompt.
            log("upload", key=key, memo_id=memo_id_for(key), agent=agent_from_key(key), status=400, reason="short_body",
                bytes=len(body), content_length=content_length, ms=int((time.time() - t0) * 1000),
                remote=self.client_address[0], ua=ua)
            if key.startswith("inbox/") and agent_from_key(key):
                publish_async(_envelope("failed", memo_id_for(key), {
                    "target_agent_id": agent_from_key(key), "s3_key": key, "stage": "upload", "error_code": "short_body",
                    "error_message": f"connection ended after {len(body)} of {content_length} bytes; nothing was stored",
                    "retryable": True, "attempt": 1, "client_user_agent": ua[:200]}), key)
            try:
                self.send_error(400, "short body")
            except OSError:
                pass
            return
        if key.endswith(".ogg") and not body.startswith(b"OggS"):
            return self._reject(400, "not_ogg", key=key, bytes=len(body))
        agent = agent_from_key(key) if key.startswith("inbox/") else None
        if agent:
            route = agent_route(agent)
            if route["ok"] is False:
                return self._reject_unroutable(key, agent, route["reason"], ua)
            if route["ok"] is None:
                log("route_check_skipped", key=key, memo_id=memo_id_for(key), agent=agent, reason=route["reason"],
                    note="accepted: the route check fails open")

        # Write to temp file, then mc cp
        with tempfile.NamedTemporaryFile(delete=False, suffix=Path(key).suffix) as f:
            f.write(body)
            tmp_path = f.name

        try:
            t1 = time.time()
            # Who sent it rides along as object metadata, so it outlives this process (Presence, stored_sender).
            attrs = ";".join(f"X-Amz-Meta-Holocene-{n}={v}" for n, v in (("Device", device), ("Host", host)) if v)
            result = subprocess.run(
                [MC_BIN, "cp", "--quiet", *(["--attr", attrs] if attrs and key.startswith("inbox/") else []),
                 tmp_path, f"{S3_ALIAS}/{S3_BUCKET}/{key}"],
                capture_output=True, text=True, timeout=30,
            )
            s3_ms = (time.time() - t1) * 1000
            if result.returncode != 0:
                log("upload", key=key, memo_id=memo_id_for(key), bytes=len(body), status=502, reason="s3 upload failed",
                    error=result.stderr.strip()[:200], ms=int((time.time() - t0) * 1000), ua=ua)
                self.send_error(502, f"s3 upload failed: {result.stderr[:100]}")
                return
            log("upload", key=key, memo_id=memo_id_for(key), agent=agent_from_key(key), bytes=len(body), status=200,
                content_type=content_type, s3_ms=int(s3_ms), ms=int((time.time() - t0) * 1000),
                peak_dbfs=capture and capture["peak_dbfs"], rms_dbfs=capture and capture["rms_dbfs"],
                sent_anyway=capture and capture.get("sent_anyway"), device=device, host=host,
                remote=self.client_address[0], ua=ua)
            if key.startswith("inbox/"):
                PRESENCE.sent(memo_id_for(key), device, host)  # before the hint: the watcher asks for it at once
                wake_watcher_async(key, body, device, host)
            self.send_response(200)
            self.send_header("Content-Length", "0")
            self.end_headers()
            emit_uploaded_async(key, len(body), content_type, ua, s3_ms, capture, device, host)
        finally:
            os.unlink(tmp_path)

    def _push_hint(self):
        """POST /internal/push {action, memo_id, data}: see hint_push. 202 pushed, 400 not a pushable fact."""
        try:
            n = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(min(n, 8192)) or b"{}")
        except (ValueError, json.JSONDecodeError):
            body = None
        ev = hint_push(body)
        self.send_response(202 if ev else 400)
        self.send_header("Content-Length", "0")
        self.end_headers()
        if ev:
            log("push_hint", memo_id=ev["memo_id"], fact=ev["fact"], streams=PUSH.clients())

    def _client_event(self):
        """Device-side event: POST /upload/client-event {event, key, error?, code?, bytes?, duration_ms?, attempts?, retryable?, capture?}."""
        try:
            n = int(self.headers.get("Content-Length", 0))
            ev = json.loads(self.rfile.read(min(n, WHEEL_KEYS_MAX_BYTES)) or b"{}")
            if not isinstance(ev, dict):
                raise ValueError("not an object")
        except (ValueError, json.JSONDecodeError):
            log("client", status=400, reason="bad json", remote=self.client_address[0])
            return self.send_error(400, "bad json")
        ua = self.headers.get("User-Agent", "")
        if ev.get("event") == "wheel_keys":
            return self._wheel_keys(ev, ua)
        if ev.get("event") == "speech":
            return self._speech(ev, ua)
        key, kind = ev.get("key"), ev.get("event")
        capture = parse_capture(ev.get("capture"))
        ok = isinstance(key, str) and KEY_RE.match(key) and kind in CLIENT_EVENTS
        log("client", key=key if ok else str(key)[:200], memo_id=memo_id_for(key) if ok else None, agent=agent_from_key(key) if ok else None,
            client_event=kind, status=200 if ok else 202, error=ev.get("error"), code=ev.get("code"), bytes=ev.get("bytes"),
            duration_ms=ev.get("duration_ms"), attempts=ev.get("attempts"),
            peak_dbfs=capture and capture["peak_dbfs"], rms_dbfs=capture and capture["rms_dbfs"], remote=self.client_address[0], ua=ua)
        self.send_response(200 if ok else 202)
        self.send_header("Content-Length", "0")
        self.end_headers()
        env = build_client_envelope(ev, ua) if ok else None
        if env:
            publish_async(env, key)

    def _speech(self, ev: dict, ua: str):
        """One decision of the car's speech queue (SpeechArbiter): logged, and published as audio.memo.notified when it
        is tied to a memo. With the device's wall clock `at` on every start/end/halt, overlap between utterances (or with
        a recording) is auditable from here; the fact puts the ack / echo / progress / reply timing on the memo's
        journey (memo:trace, Holocene /voice). `mic` decisions name no memo: log only."""
        d = speech_decision(ev.get("speech"))
        key = ev.get("key")
        key = key if isinstance(key, str) and KEY_RE.match(key) else None
        memo_id = (d or {}).get("memo_id") or (memo_id_for(key) if key else None)
        log("speech", status=200 if d else 202, key=key, memo_id=memo_id,
            remote=self.client_address[0], ua=ua[:120], **{k: v for k, v in (d or {}).items() if k != "memo_id"})
        self.send_response(200 if d else 202)
        self.send_header("Content-Length", "0")
        self.end_headers()
        env = build_speech_envelope(d, memo_id, key, ua) if d and memo_id else None
        if env:
            publish_async(env, key or memo_id)
        if d and memo_id and d.get("speech_kind") == "reply" and d.get("speech_action") in ("start", "end"):
            # The reply utterance's id is its reply key: settle THAT reply's claim, not the memo's newest (a quick
            # answer's late start must not land on its follow-up). Ids that are not a full reply key fall back to the memo.
            parsed = parse_reply_key(d.get("speech_id") or "")
            rkey = d["speech_id"] if parsed and parsed[0] == memo_id else None
            if not CLAIMS.played(memo_id, d["speech_action"], reply_key=rkey):
                log("claim_conflict", memo_id=memo_id, by="car", action=d["speech_action"], source="speech", key=rkey,
                    note="the car spoke a reply the phone had taken: it was heard twice")

    def _heard(self):
        """Earshot device beacon: POST /upload/heard {channel,key?,phase,at,last_modified?,device,
        app_version,error?,clock_skew_ms?,audio?,channels?,incall?,call?,playback?,location?}. Every accepted beacon is logged AND persisted to the
        mounted JSONL (history survives container recreation). Heartbeats stop there: one a minute
        per device must not flood the bus, so no Bloodbank fact for them. A heartbeat's `location` (EARS-124) is
        telemetry like the other optional blocks: kept when well formed, dropped when not, never refusing the beacon.
        Every persisted record also carries `client_ip` + `client_ip_src` (cf | xff | real-ip | peer, see client_ip) next to
        the unchanged socket-peer `remote`; the same two fields ride on the 400 log line."""
        ua = self.headers.get("User-Agent", "")
        try:
            n = int(self.headers.get("Content-Length", 0))
            raw = json.loads(self.rfile.read(min(n, 4096)) or b"{}")
        except (ValueError, json.JSONDecodeError):
            raw = None
        beacon, why = validate_heard(raw) if raw is not None else (None, "bad json")
        ip, ip_src = client_ip(self)
        if beacon is None:
            log("heard", status=400, reason=why, remote=self.client_address[0], client_ip=ip, client_ip_src=ip_src, ua=ua[:120])
            return self.send_error(400, why)
        # `remote` stays the raw socket peer (earshot trace|status read it); client_ip is the address that sent the beacon
        # (see client_ip). validate_heard already drops a phone-sent client_ip; it still goes last, after **beacon, so a
        # beacon field can never overwrite it even if validation ever lets one through (a test pins both)
        rec = {"ts": now_iso(), "svc": SERVICE, "event": "heard", "status": 200,
               "remote": self.client_address[0], "ua": ua[:120], **beacon, "client_ip": ip, "client_ip_src": ip_src}
        if beacon.get("phase") == HEARTBEAT_PHASE:
            print(json.dumps(rec, separators=(",", ":"), default=str), flush=True)
            persist_heard(rec)
            # the operator-on-call signal: a heartbeat with `call` is on a call, one without it is off (OperatorCall)
            OPERATOR_CALL.heartbeat(beacon["device"], beacon.get("call"), sent=_epoch(beacon["at"]))
            self.send_response(200)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        env = build_heard_envelope(beacon, ua)
        rec["event_id"] = env["correlationid"]
        print(json.dumps(rec, separators=(",", ":"), default=str), flush=True)
        persist_heard(rec)
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()
        publish_async(env, beacon["key"])

    def _wheel_keys(self, ev: dict, ua: str):
        """Steering-wheel key inspector upload from Holocene Auto (Diagnostics, parked): key/scroll/session lines.

        Log-only: one `wheel_keys` line per upload and one `wheel_key` line per input, so
        `docker logs agent-pad-upload | grep wheel_key` shows which codes the Civic's buttons really send.
        No audio, no memo, nothing published.
        """
        lines = wheel_key_lines(ev)
        log("wheel_keys", status=200, lines=len(lines), app=str(ev.get("app"))[:80], device=str(ev.get("device"))[:80],
            installer=str(ev.get("installer"))[:60], session=str(ev.get("session"))[:10], mapping=str(ev.get("mapping"))[:400],
            remote=self.client_address[0], ua=ua[:120])
        for line in lines:
            log("wheel_key", line=line)
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _json_reply(self, code: int, body: dict) -> None:
        raw = json.dumps(body, separators=(",", ":")).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _claim(self):
        """POST /upload/claim {by: car|watcher, action: hold|start|end|offer|take, memo_id | reply_key, device?, key?,
        announce?}: who speaks the reply in the cabin (ReplyClaims). GET /upload/claim?memo=<id>: where it stands."""
        if self.command == "GET":
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            memo = (q.get("memo") or [""])[0]
            reply = (q.get("reply") or [""])[0] or None
            parsed = parse_reply_key(reply) if reply else None
            if not MEMO_UUID_RE.match(memo) or (reply and (not parsed or parsed[0] != memo)):
                return self.send_error(400, "bad memo id or reply key")
            # ?reply=: that reply's own claim. Memo only (a pad from before per-reply claims asking whether the phone
            # still has the reply it left to it): the claim the phone owns, else the memo's newest.
            return self._json_reply(200, CLAIMS.view(memo, reply_key=reply, prefer_phone=reply is None))
        try:
            n = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(min(n, 4096)) or b"{}")
        except (ValueError, json.JSONDecodeError):
            body = None
        code, ans = claim_request(body)
        b = body if isinstance(body, dict) else {}
        log("claim", status=code, memo_id=ans.get("memo_id"), reply_key=ans.get("reply_key"), by=str(b.get("by"))[:10],
            action=str(b.get("action"))[:10],
            ok=ans.get("ok"), on_call=ans.get("on_call"), owner=ans.get("owner"), car=ans.get("car"),
            lease_left_s=ans.get("lease_left_s"),
            device=ans.get("device"), sender_host=ans.get("sender_host"), announced=ans.get("announced"),
            error=ans.get("error"), remote=self.client_address[0])
        self._json_reply(code, ans)

    def do_POST(self):
        """Playback beacon from the pad: POST /upload/played {reply_key, phase, seconds?, error?}."""
        if self.path == "/internal/push":
            return self._push_hint()
        if self.path == "/upload/client-event":
            return self._client_event()
        if self.path == "/upload/heard":
            return self._heard()
        if self.path == "/upload/claim":
            return self._claim()
        if self.path != "/upload/played":
            return self._reject(404, "not found")
        try:
            n = int(self.headers.get("Content-Length", 0))
            beacon = json.loads(self.rfile.read(min(n, 4096)) or b"{}")
        except (ValueError, json.JSONDecodeError):
            log("playback", status=400, reason="bad json", remote=self.client_address[0])
            return self.send_error(400, "bad json")
        ua = self.headers.get("User-Agent", "")
        env = build_playback_envelope(beacon if isinstance(beacon, dict) else {}, ua)
        if env is None:
            log("playback", status=202, reason="ignored: reply key has no memo id or phase unknown",
                reply_key=str(beacon.get("reply_key"))[:200] if isinstance(beacon, dict) else None,
                phase=beacon.get("phase") if isinstance(beacon, dict) else None, remote=self.client_address[0])
            self.send_response(202)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        log("playback", key=beacon["reply_key"], memo_id=env["correlationid"], phase=beacon["phase"], status=200,
            error=beacon.get("error"), remote=self.client_address[0], ua=ua)
        if deliberate_skip(beacon):
            log("playback_fact_skipped", key=beacon["reply_key"], memo_id=env["correlationid"], reason="barged_in",
                note="the driver spoke over the reply on purpose: no audio.memo.failed (no phone push)")
            self.send_response(200)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        phase = {"started": "start", "ended": "end"}.get(beacon["phase"])
        if phase and not CLAIMS.played(env["correlationid"], phase, reply_key=beacon["reply_key"]):
            log("claim_conflict", memo_id=env["correlationid"], by="car", action=phase, source="playback",
                key=beacon["reply_key"], note="the car played a reply the phone had taken: it was heard twice")
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()
        if EMIT_FACTS:
            def work():
                try:
                    nats_publish(env["subject"], json.dumps(env, separators=(",", ":")).encode())
                    log("fact_published", key=beacon["reply_key"], memo_id=env["correlationid"],
                        fact=f"audio.memo.{env['type'].rsplit('.', 1)[1]}", fact_id=env["id"])
                except Exception as e:  # noqa: BLE001 — fail open
                    log("fact_failed", key=beacon["reply_key"], memo_id=env["correlationid"], error=str(e)[:200],
                        nats=f"{NATS_HOST}:{NATS_PORT}")
            threading.Thread(target=work, daemon=True).start()

    def do_GET(self):
        if self.path == "/upload/events" or self.path.startswith("/upload/events?"):
            return self._events()
        if self.path == "/upload/presence" or self.path.startswith("/upload/presence?"):
            return self._presence()
        if self.path.startswith("/upload/claim?"):
            return self._claim()
        if self.path == "/upload/operator" or self.path.startswith("/upload/operator?"):
            # Is the operator on a phone call (OperatorCall): the pad at boot and on every stream reconnect, the watcher
            # before an Earshot drop or a car cue. Not logged: the transitions are (operator_call).
            return self._json_reply(200, OPERATOR_CALL.check())
        if self.path == "/health":
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"ok")
        else:
            self.send_error(404, "not found")

    def _presence(self):
        """GET /upload/presence?memo=<memo_id>[&key=<inbox key>]: was this memo sent from a car whose push stream is live
        (the watcher skips the Earshot phone copy then). Without memo: every device the proxy has seen, for debugging."""
        q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        memo = (q.get("memo") or [""])[0]
        key = (q.get("key") or [""])[0]
        key = key if KEY_RE.match(key) else None
        if memo and not MEMO_UUID_RE.match(memo):
            return self.send_error(400, "bad memo id")
        body = presence_answer(memo, key) if memo else {"devices": PRESENCE.devices()}
        raw = json.dumps(body, separators=(",", ":")).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)
        if memo:
            log("presence", memo_id=memo, key=key, device=body.get("device"), host=body.get("host"), live=body.get("live"),
                car_live=body.get("car_live"), source=body.get("source"), remote=self.client_address[0])

    def _emit_event(self, event, ev_id):
        """Both backlog and live queue use a fresh final generation decision."""
        event = copy.deepcopy(event)
        stripped = {k: v for k, v in event.items() if k not in PUSH_KEY_PREFIX and k != "audio_generations"}
        fields = [(field, event[field]) for field in PUSH_KEY_PREFIX if field in event]
        generations = event.get("audio_generations")
        if fields and isinstance(generations, dict) and AUDIO_ADMISSION is not None and all(field in generations for field, _ in fields):
            # Build bytes before the final read: no deferred serialization after authorization.
            frame = sse_frame("memo", event, ev_id)
            if AUDIO_ADMISSION.deliver([(key, generations[field]) for field, key in fields], lambda: self.wfile.write(frame)):
                return
        self.wfile.write(sse_frame("memo", stripped, ev_id))

    def _events(self):
        """GET /upload/events: the car's push channel (Server-Sent Events). See PushHub."""
        # Socket writes must not hold the enrollment handoff indefinitely.
        if hasattr(self, "connection"):
            self.connection.settimeout(2.0)
        q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        last = self.headers.get("Last-Event-ID") or (q.get("last") or [None])[0]
        ua = (self.headers.get("User-Agent") or "")[:120]
        device, host = clean_device((q.get("device") or [None])[0], (q.get("host") or [None])[0])
        sub = PUSH.subscribe(last)
        if sub is None:
            log("push", status=503, reason="too many streams", remote=self.client_address[0], ua=ua)
            return self.send_error(503, "too many streams")
        client, backlog = sub
        stream = PRESENCE.opened(device, host)
        t0 = time.time()
        sent = 0
        why = "closed"
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache, no-transform")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            # retry: the browser's reconnect delay. The comment line pushes the first bytes through any buffering hop.
            self.wfile.write(b"retry: 3000\n: " + b" " * 2048 + b"\n\n")
            self.wfile.write(sse_frame("hello", {"boot": PUSH.boot, "nats": PUSH.nats_up, "replayed": len(backlog),
                                                 "beat_s": PUSH_HEARTBEAT_S}))
            # the operator's call state, now, BEFORE the backlog: the pad mutes before it plays anything this stream
            # brings (a replayed progress / hold-cue clip is not claim-gated). No id: it is state, and a reconnect gets
            # it afresh here.
            self.wfile.write(sse_frame("call", OperatorCall.event(OPERATOR_CALL.check())))
            for ev_id, ev in backlog:
                self._emit_event(ev, ev_id)
                sent += 1
            log("push", status=200, phase="open", replayed=len(backlog), streams=PUSH.clients(), nats=PUSH.nats_up,
                device=device, host=host, remote=self.client_address[0], ua=ua)
            while time.time() - t0 < PUSH_MAX_AGE_S:
                try:
                    ev_id, ev = client.q.get(timeout=PUSH_HEARTBEAT_S)
                    if isinstance(ev, PushSignal):
                        self.wfile.write(sse_frame(ev.name, ev.data))
                    else:
                        self._emit_event(ev, ev_id)
                        sent += 1
                except queue.Empty:
                    self.wfile.write(sse_frame("beat", {"nats": PUSH.nats_up, "t": now_iso()}))
                # A call that ended with no beacon (the phone died, Earshot was killed) is over once its heartbeat is
                # stale: found here (every event, at the latest every beat) and pushed to every stream by the transition.
                OPERATOR_CALL.check()
                if client.overflow:
                    client.overflow = False
                    self.wfile.write(sse_frame("resync", {"reason": "overflow"}))
            why = "max_age"
        except OSError:
            why = "client_gone"
        finally:
            PUSH.unsubscribe(client)
            if stream is not None:
                PRESENCE.closed(device, stream=stream)
            log("push", status=200, phase="close", reason=why, sent=sent, s=int(time.time() - t0),
                device=device, remote=self.client_address[0])

    def log_message(self, format, *args):
        pass  # structured logging above replaces the default access log


class ThreadedServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


def install_configured_audio_admission(env, reader):
    """Explicit source composition; failures leave the process default-deny."""
    global AUDIO_ADMISSION
    AUDIO_ADMISSION = None
    from withdrawal_client import configured_admission
    AUDIO_ADMISSION = configured_admission(env, reader)
    return AUDIO_ADMISSION


if __name__ == "__main__":
    # The registry's existing reference reader must be available on PYTHONPATH
    # only when explicitly configured. No credentials or journal are created.
    if any(os.environ.get(name) for name in ('HOLOC_WITHDRAWAL_URL', 'HOLOC_WITHDRAWAL_ROUTE',
           'HOLOC_WITHDRAWAL_ENROLLMENT', 'HOLOC_WITHDRAWAL_CREDENTIAL_REF', 'HOLOC_WITHDRAWAL_JOURNAL')):
        try:
            from device_registry import read_reference
            install_configured_audio_admission(os.environ, read_reference)
        except Exception:
            log('withdrawal_admission_unavailable', severity='warn')
    log("starting", port=PORT, nats=f"{NATS_HOST}:{NATS_PORT}", emit_facts=EMIT_FACTS, push_boot=PUSH.boot,
        claims_file=CLAIM_STATE_FILE or None, claims_loaded=CLAIMS.loaded, claims_settle_s=CLAIMS.settle_s,
        call_file=CALL_STATE_FILE or None, call_loaded=OPERATOR_CALL.loaded, call_gate=OPERATOR_CALL_GATE,
        on_call=OPERATOR_CALL.check()["on_call"])
    threading.Thread(target=nats_subscribe_forever, name="push-nats", daemon=True).start()
    threading.Thread(target=wake_beat_forever, name="wake-beat", daemon=True).start()
    with ThreadedServer(("", PORT), Handler) as srv:
        srv.serve_forever()
