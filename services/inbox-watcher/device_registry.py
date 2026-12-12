"""Reference-only installation registry and its shared fail-closed credential source.

Both the API and Pad digest call this module; it never persists resolved credentials.
"""
from __future__ import annotations

import fcntl
import hashlib
import hmac
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

MAX_FILE = 4 * 1024 * 1024
MAX_ACTIVE = 32
MAX_HISTORY = 10000
AUTH_TIMEOUT = 1.35
ID = re.compile(r"[a-z0-9][a-z0-9-]{0,63}\Z")
REF = re.compile(r"op://DeLoSecrets/[^/?#\r\n]+/[^/?#\r\n]+\Z", re.I)


def _object(pairs):
    result = {}
    for k, v in pairs:
        if k in result:
            raise ValueError("duplicate key")
        result[k] = v
    return result


def _parse(raw):
    data = json.loads(raw, object_pairs_hook=_object)
    if not isinstance(data, dict) or set(data) != {"version", "devices"} or type(data["version"]) is not int or data["version"] != 1 or not isinstance(data["devices"], dict):
        raise ValueError("invalid registry")
    refs, tombstones = set(), set()
    active = history = 0
    for device, item in data["devices"].items():
        if not ID.fullmatch(device) or not isinstance(item, dict):
            raise ValueError("invalid registry entry")
        status = item.get("status")
        expected = {"status", "credential_ref", "credential_digest"}
        if status not in ("enrolled", "revoked") or set(item) != expected:
            raise ValueError("invalid registry entry")
        ref = item["credential_ref"]
        if not isinstance(ref, str) or not REF.fullmatch(ref) or ref.lower() in refs:
            raise ValueError("invalid registry reference")
        refs.add(ref.lower())
        digest = item["credential_digest"]
        if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest) or digest in tombstones:
            raise ValueError("invalid credential digest")
        tombstones.add(digest)
        if status == "enrolled":
            active += 1
        else:
            history += 1
    if active > MAX_ACTIVE or active + history > MAX_HISTORY:
        # Reserve a tombstone for every accepted enrollment, including at capacity.
        raise ValueError("registry capacity")
    return data


def read_registry(path):
    with open(path, "rb") as f:
        raw = f.read(MAX_FILE + 1)
    if len(raw) > MAX_FILE:
        raise ValueError("registry too large")
    return _parse(raw)


def put_device(path, device, reference, reader=None, *, expected_digest=None):
    """Publish a new installation; optionally require the resolved SHA-256 digest."""
    return _mutate(path, device, reference, reader or read_reference, expected_digest=expected_digest)


def revoke_device(path, device):
    """Durably revoke exactly one installation without depending on the vault."""
    return _mutate(path, device, None, None)


def revoke_matching(path, device, reference):
    """Return True for the exact revoked pair, False for unknown or mismatched pair."""
    if not isinstance(device, str) or not ID.fullmatch(device):
        raise ValueError("invalid device")
    if not isinstance(reference, str) or not REF.fullmatch(reference):
        raise ValueError("invalid reference")
    return _mutate(path, device, None, None, matching_ref=reference)


def _mutate(path, device, reference, reader, *, expected_digest=None, matching_ref=None):
    path = Path(path)
    lockpath = path.with_name(path.name + ".lock")
    with open(lockpath, "a+b") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            data = read_registry(path)
        except FileNotFoundError:
            if reference is None:
                raise
            data = {"version": 1, "devices": {}}
        if reference is None:
            if matching_ref is not None:
                item = data["devices"].get(device)
                if item is None or item["credential_ref"] != matching_ref:
                    return False
                if item["status"] == "revoked":
                    with open(path, "rb") as current:
                        os.fsync(current.fileno())
                    directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
                    try:
                        os.fsync(directory)
                    finally:
                        os.close(directory)
                    return True
            elif device not in data["devices"]:
                raise ValueError("unknown device")
            data["devices"][device]["status"] = "revoked"
        else:
            if device in data["devices"]:
                raise ValueError("device exists")
            if not isinstance(reference, str) or not REF.fullmatch(reference):
                raise ValueError("invalid reference")
            if expected_digest is not None and (not isinstance(expected_digest, str) or not re.fullmatch(r"[0-9a-f]{64}", expected_digest)):
                raise ValueError("invalid expected digest")
            secret = reader(reference)
            if not valid_secret(secret):
                raise ValueError("invalid credential")
            digest = hashlib.sha256(secret.encode("ascii")).hexdigest()
            if expected_digest is not None and not hmac.compare_digest(digest, expected_digest):
                raise ValueError("credential digest mismatch")
            data["devices"][device] = {"status": "enrolled", "credential_ref": reference, "credential_digest": digest}
        raw = json.dumps(data, separators=(",", ":"), sort_keys=True).encode()
        if len(raw) > MAX_FILE:
            raise ValueError("registry too large")
        _parse(raw)
        fd, temporary = tempfile.mkstemp(prefix=".device-registry-", dir=path.parent)
        try:
            with os.fdopen(fd, "wb") as out:
                out.write(raw); out.flush(); os.fsync(out.fileno())
            os.replace(temporary, path)
            directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)
        if matching_ref is not None:
            return True


def valid_secret(value):
    return isinstance(value, str) and 32 <= len(value) <= 256 and value.isascii() and all(33 <= ord(c) <= 126 for c in value) and not value.startswith("op://")


def read_reference(ref, timeout=8):
    """Call op-router directly with an ephemeral sole-mode config and no legacy command.

    The memfd holds only router configuration, never token or resolved secret. No global
    policy is changed. /bin/false makes missing configuration or a router bypass deny.
    """
    if not isinstance(ref, str) or not REF.fullmatch(ref):
        raise ValueError("invalid reference")
    config_path = os.environ.get("OP_ROUTER_CONFIG") or str(Path.home() / ".config/op/router.json")
    with open(config_path, "rb") as f:
        raw = f.read(65537)
    if len(raw) > 65536:
        raise ValueError("invalid router config")
    config = json.loads(raw, object_pairs_hook=_object)
    if not isinstance(config, dict):
        raise ValueError("invalid router config")
    config["mode"] = "sole"
    fd = os.memfd_create("holocene-router-config", 0)
    try:
        os.write(fd, json.dumps(config).encode())
        env = dict(os.environ)
        env.pop("OP_ROUTER_BYPASS", None)
        env.pop("OP_ROUTER_REENTRY", None)
        env["OP_ROUTER_CONFIG"] = f"/proc/self/fd/{fd}"
        env["OP_ROUTER_BOOT_WINDOW"] = "0"
        env["OP_CACHE"] = "off"
        router = str(Path.home() / ".config/zshyzsh/bin/op-router")
        result = subprocess.run(["/usr/bin/python3", "-IS", router, "__wrap", "/bin/false", "--", "read", "--no-newline", ref], env=env, pass_fds=(fd,), capture_output=True, timeout=timeout, check=True)
        value = result.stdout.decode("utf-8").strip()
        if not valid_secret(value):
            raise ValueError("invalid credential")
        return value
    finally:
        os.close(fd)


def authorize(path, bearer, reader=read_reference, deadline=None):
    """Return an installation id only for exactly one unique enrolled secret."""
    if not valid_secret(bearer):
        return None
    try:
        data = read_registry(path)
        digest = hashlib.sha256(bearer.encode("ascii")).hexdigest()
        match = next(((device, item) for device, item in data["devices"].items()
                      if hmac.compare_digest(item["credential_digest"], digest)), None)
        if not match or match[1]["status"] != "enrolled":
            return None
        device, item = match
        remaining = AUTH_TIMEOUT if deadline is None else min(AUTH_TIMEOUT, deadline - time.monotonic())
        if remaining <= 0:
            return None
        secret = reader(item["credential_ref"], timeout=remaining) if reader is read_reference else reader(item["credential_ref"])
        if deadline is not None and time.monotonic() >= deadline:
            return None
        if not valid_secret(secret) or not hmac.compare_digest(secret, bearer):
            return None
        return device if read_registry(path) == data else None
    except Exception:
        return None


def main():
    # Secret is carried over stdin, never an argument, environment variable or log.
    try:
        request = json.loads(sys.stdin.buffer.read(8193))
        result = authorize(os.environ["HOLOCENE_DEVICE_REGISTRY"], request["bearer"])
        print(json.dumps({"authorized": result is not None}))
    except Exception:
        print('{"authorized":false}')


if __name__ == "__main__":
    main()
