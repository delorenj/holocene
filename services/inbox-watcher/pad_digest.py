"""Private Jev consumer. No memo, bus, bucket, model or scheduler. Legacy credentials come from
`device_credentials`; opt-in registry mode uses `device_registry` and explicit upstream delegation."""
from __future__ import annotations

import base64
import hashlib
import hmac
import http.client
import ipaddress
import socket
import json
import os
import re
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
import time
import urllib.parse
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from collections.abc import Callable

ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
SESSION = re.compile(r"^[A-Za-z0-9_.:-]{1,160}$")
TTL = 7200
MAX_JSON = 16384
MAX_AUDIO = 2 * 1024 * 1024
FIELDS = ("agentId", "sourceSessionId", "sourceThreadId", "sourceEventIds", "sourceAt", "generatedAt", "asOf", "status")


def read_json(url, bearer, timeout: float = 5):
    """One monotonic budget for connect, headers and body; a dripping peer cannot renew it."""
    target = urllib.parse.urlsplit(url)
    if target.scheme != "http" or target.hostname != "127.0.0.1" or target.username or target.fragment:
        raise ValueError("source origin")
    deadline = time.monotonic() + timeout
    conn = http.client.HTTPConnection(target.hostname, target.port, timeout=timeout)
    alarm = None
    interrupt = None
    try:
        conn.connect()
        # Keep a handle while HTTP/1.0 response ownership moves from the connection to its file.
        interrupt = conn.sock.dup()
        def expire():
            try:
                interrupt.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        # One request-local cancellation, not a recurring clock or background fetch worker.
        alarm = threading.Timer(max(0, deadline - time.monotonic()), expire)
        alarm.daemon = True
        alarm.start()
        conn.request("GET", urllib.parse.urlunsplit(("", "", target.path, target.query, "")),
                     headers={"Authorization": f"Bearer {bearer}"})
        with conn.getresponse() as res:
            body = bytearray()
            while len(body) <= MAX_JSON:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("source deadline")
                chunk = res.read1(MAX_JSON + 1 - len(body))
                if not chunk:
                    break
                body.extend(chunk)
            if time.monotonic() >= deadline:
                raise TimeoutError("source deadline")
            if res.status != 200 or len(body) > MAX_JSON:
                raise ValueError("unavailable")
            value = json.loads(body)
            if time.monotonic() >= deadline:
                raise TimeoutError("source deadline")
            return value
    finally:
        if alarm:
            alarm.cancel()
        conn.close()
        if interrupt:
            interrupt.close()


def stamp(raw):
    if not isinstance(raw, str):
        raise ValueError("timestamp")
    value = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("timezone required")
    return value.timestamp()


def project(raw, agent, session=None, now=None):
    """Validate attribution and independent source/projection age, never freshen old substance."""
    now = time.time() if now is None else now
    if not isinstance(raw, dict) or raw.get("agentId") != agent or raw.get("status") not in ("available", "missing", "stale"):
        raise ValueError("attribution")
    if session and raw.get("sourceSessionId") != session:
        # Missing exact sessions may echo the requested session; anything else is never a substitute.
        raise ValueError("session")
    out = {k: raw.get(k) for k in FIELDS}
    if raw["status"] != "available":
        return out
    if not SESSION.fullmatch(str(raw.get("sourceSessionId") or "")) or not SESSION.fullmatch(str(raw.get("sourceThreadId") or "")):
        raise ValueError("session")
    events = raw.get("sourceEventIds")
    if not isinstance(events, list) or not 1 <= len(events) <= 16 or any(not isinstance(e, str) or not SESSION.fullmatch(e) for e in events):
        raise ValueError("evidence")
    ages = [now - stamp(raw.get(k)) for k in ("sourceAt", "generatedAt", "asOf")]
    if any(age < -5 for age in ages):
        raise ValueError("future")
    if any(age >= TTL for age in ages):
        return {**out, "status": "stale"}
    text = raw.get("text")
    if not isinstance(text, str) or not text.strip() or len(text) > 1200 or any(ord(c) < 32 and c not in "\n\t" for c in text):
        raise ValueError("text")
    out["text"] = text.strip()
    out["expiresAt"] = int(min(stamp(raw[k]) + TTL for k in ("sourceAt", "generatedAt", "asOf")) * 1000)
    identity = {k: out[k] for k in ("agentId", "sourceSessionId", "sourceThreadId", "sourceEventIds", "sourceAt", "text")}
    out["digestId"] = hashlib.sha256(json.dumps(identity, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return out


class Consumer:
    def __init__(self, devices, desk, render: Callable[[str, Path, str], bytes], jev_url="http://127.0.0.1:8768", fetch=read_json, clock=time.time, route=None, registry_path=None, upstream_ref=None, reference_reader=None):
        u = urllib.parse.urlsplit(jev_url)
        if u.scheme != "http" or u.hostname != "127.0.0.1" or u.path not in ("", "/") or u.query or u.fragment or u.username:
            raise ValueError("Jev must be loopback")
        self.devices = {k: v for k, v in devices.items() if isinstance(v, str) and len(v) >= 32}
        self.desk, self.render, self.jev_url, self.fetch, self.clock = desk, render, jev_url.rstrip("/"), fetch, clock
        self.route = route
        self.registry_path, self.upstream_ref = registry_path, upstream_ref
        from device_registry import read_reference
        self.reference_reader = reference_reader or read_reference
        self.slots = threading.BoundedSemaphore(2)

    def authorized(self, header, deadline=None):
        if not isinstance(header, str):
            return False
        if self.registry_path is not None:
            from device_registry import authorize
            return len(header) <= 4096 and header.startswith("Bearer ") and bool(authorize(self.registry_path, header[7:], self.reference_reader, deadline))
        return any(hmac.compare_digest(header.encode("utf-8"), f"Bearer {v}".encode("utf-8")) for v in self.devices.values())

    def upstream_bearer(self, header, deadline=None):
        if self.registry_path is None:
            return header[7:]
        from device_registry import AUTH_TIMEOUT, REF, read_reference, valid_secret
        if not isinstance(self.upstream_ref, str) or not REF.fullmatch(self.upstream_ref):
            raise ValueError("upstream unavailable")
        remaining = AUTH_TIMEOUT if deadline is None else min(AUTH_TIMEOUT, deadline - time.monotonic())
        if remaining <= 0:
            raise TimeoutError("upstream unavailable")
        value = self.reference_reader(self.upstream_ref, timeout=remaining) if self.reference_reader is read_reference else self.reference_reader(self.upstream_ref)
        if not valid_secret(value):
            raise ValueError("upstream unavailable")
        return value

    def read(self, path, header):
        summary_request = urllib.parse.urlsplit(path).path == "/v1/pad-summary"
        deadline = time.monotonic() + (28 if summary_request else 4.2) if self.registry_path is not None else None
        upstream = None
        if self.registry_path is not None and self.upstream_ref:
            with ThreadPoolExecutor(max_workers=2) as pool:
                auth = pool.submit(self.authorized, header, deadline)
                delegation = pool.submit(self.upstream_bearer, header, deadline)
                if not auth.result():
                    return 401, {"error": "unauthorized"}
                try:
                    upstream = delegation.result()
                except Exception:
                    return 503, {"error": "unavailable"}
        elif not self.authorized(header, deadline):
            return 401, {"error": "unauthorized"}
        url = urllib.parse.urlsplit(path)
        q = urllib.parse.parse_qs(url.query, keep_blank_values=True)
        summary = url.path == "/v1/pad-summary"
        if url.scheme or url.netloc or url.fragment or url.path not in ("/v1/pad-digest", "/v1/pad-summary") or set(q) - {"agentId", "sourceSessionId", "digestId"} or any(len(v) != 1 for v in q.values()):
            return 400, {"error": "invalid_request"}
        agent, session, version = (q.get(k, [None])[0] for k in ("agentId", "sourceSessionId", "digestId"))
        if not ID.fullmatch(agent or "") or (session is not None and not SESSION.fullmatch(session)) or (summary and (not session or not re.fullmatch(r"[0-9a-f]{64}", version or ""))) or (not summary and version is not None):
            return 400, {"error": "invalid_request"}
        # Registry memo capability is the shared roster authority; no cached/invented identity.
        from memo_common import registry_route
        if not (self.route or registry_route)(agent).get("ok"):
            return 404, {"error": "unavailable"}
        if not self.slots.acquire(blocking=False):
            return 503, {"error": "unavailable"}
        try:
            query = urllib.parse.urlencode({"agentId": agent, **({"sourceSessionId": session} if session else {})})
            upstream = upstream if upstream is not None else self.upstream_bearer(header, deadline)
            target = f"{self.jev_url}/v1/agent-session-digest?{query}"
            remaining = 5 if deadline is None else min(1.2, deadline - time.monotonic() - 1.4)
            if remaining <= 0:
                raise TimeoutError("digest deadline")
            raw = self.fetch(target, upstream, timeout=remaining) if self.fetch is read_json else self.fetch(target, upstream)
            digest = project(raw, agent, session, self.clock())
            if not self.authorized(header, deadline):
                return 401, {"error": "unauthorized"}
            if not summary:
                return 200, project(raw, agent, session, self.clock())
            if digest.get("status") != "available" or digest.get("digestId") != version:
                return 409, {"error": "digest_changed"}
            # Same assignment adapter as Auto replies. Transport-specific overrides were retired:
            # rendered Flume/Hermes tts.voice wins, then the owner's emergency/catalog fallback.
            choice = self.desk.voice_choice(agent, os.environ.get("MEMO_VOX_VOICE", "rick"), check_catalog=True)
            voice = choice.get("effective_voice")
            if not isinstance(voice, str) or not voice:
                return 200, {"agentId": agent, "sourceSessionId": session, "digestId": version, "status": "voice_unavailable"}
            with tempfile.TemporaryDirectory(prefix="pad-summary-") as tmp:
                audio = self.render(digest["text"], Path(tmp), voice)
                if not audio or len(audio) > MAX_AUDIO:
                    raise ValueError("audio")
            # Render latency must not turn a once-fresh digest into eligible speech.
            if not self.authorized(header, deadline):
                return 401, {"error": "unauthorized"}
            remaining = 5 if deadline is None else min(1.2, deadline - time.monotonic() - 1.4)
            if remaining <= 0:
                raise TimeoutError("summary deadline")
            refreshed = self.fetch(target, upstream, timeout=remaining) if self.fetch is read_json else self.fetch(target, upstream)
            if project(refreshed, agent, session, self.clock()).get("digestId") != version:
                return 409, {"error": "digest_changed"}
            after = self.desk.voice_choice(agent, os.environ.get("MEMO_VOX_VOICE", "rick"), check_catalog=True)
            if after.get("effective_voice") != voice or after.get("source") != choice.get("source"):
                return 409, {"error": "voice_changed"}
            encoded = base64.b64encode(audio).decode()
            final = project(refreshed, agent, session, self.clock())
            if final.get("digestId") != version or self.clock() * 1000 >= final["expiresAt"]:
                return 409, {"error": "digest_changed"}
            if not self.authorized(header, deadline):
                return 401, {"error": "unauthorized"}
            if self.clock() * 1000 >= final["expiresAt"] or (deadline is not None and time.monotonic() >= deadline):
                return 409, {"error": "digest_changed"}
            return 200, {"agentId": agent, "sourceSessionId": session, "digestId": version, "status": "available",
                         "expiresAt": final["expiresAt"], "voice": voice, "voiceSource": choice["source"], "ext": "ogg", "audio": encoded}
        except Exception:
            return 503, {"error": "unavailable"}
        finally:
            self.slots.release()


def bind_address(raw) -> str:
    """A literal IP to listen on, loopback by default. Never the unspecified address: the only widening
    allowed is one named interface (the docker0 gateway, so Traefik in Docker can reach it)."""
    address = ipaddress.ip_address(raw or "127.0.0.1")
    if address.is_unspecified or address.is_multicast:
        raise ValueError("bind address must name one interface")
    return str(address)


def server(consumer, port=8769, bind="127.0.0.1"):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            code, body = consumer.read(self.path, self.headers.get("Authorization"))
            payload = json.dumps(body, separators=(",", ":")).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_POST(self):
            self.send_error(405)

        def log_message(self, format, *args):
            pass
    return ThreadingHTTPServer((bind_address(bind), port), Handler)


def main():
    # Opt-in by the unit (HOLOCENE_PAD_DIGEST_ENABLED=1): a bare run still refuses.
    if os.environ.get("HOLOCENE_PAD_DIGEST_ENABLED") != "1":
        raise SystemExit("private digest reads disabled (set HOLOCENE_PAD_DIGEST_ENABLED=1; HOLOC-73)")
    from converse import Desk
    from device_credentials import load_devices
    from inbox_watcher import synthesize, TtsGate
    registry_path = os.environ.get("HOLOCENE_DEVICE_REGISTRY") if "HOLOCENE_DEVICE_REGISTRY" in os.environ else None
    devices = load_devices() if registry_path is None else {}
    if registry_path is None and not devices:
        raise SystemExit("private digest reads disabled: no devices")
    desk = Desk(Path(os.environ.get("MEMO_STATE_DIR", str(Path.home() / ".local/state/holocene-auto"))))
    def render(text, tmp, voice):
        path, _ = synthesize(text, tmp, voice=voice, prio=TtsGate.REPLY, timeout=12, max_bytes=MAX_AUDIO)
        return path.read_bytes()
    # Loopback unless the unit names one interface: Traefik runs in Docker and reaches this process
    # through the docker0 gateway (host.docker.internal), the form-intake/target-watch pattern.
    server(Consumer(devices, desk, render, registry_path=registry_path,
                    upstream_ref=os.environ.get("HOLOCENE_JEV_UPSTREAM_REF")), int(os.environ.get("HOLOCENE_PAD_DIGEST_PORT", "8769")),
           os.environ.get("HOLOCENE_PAD_DIGEST_BIND", "127.0.0.1")).serve_forever()


if __name__ == "__main__":
    main()
