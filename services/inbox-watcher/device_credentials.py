"""Per-device credentials for Holocene Auto native-host consumers (HOLOC-73).

One device-id -> secret map serves every private consumer a native host talks to: the Agent Pad
session digest (`pad_digest.py`) reads it first, the Wingman session-focus routes (HOLOC-36) are next.
A device is provisioned by one line in the consumer's `op run` env file:

    JEV_DIGEST_DEVICE_<ID>=op://DeLoSecrets/<item>/<field>

`<ID>` lower-cased with `_` as `-` is the device id (JEV_DIGEST_DEVICE_HOLOCENE_AUTO is
"holocene-auto"). `op run` resolves only whole-value refs, so this is how a vault-held secret reaches
the map with nothing at rest on disk. The `JEV_DIGEST_DEVICES` JSON map is still read and a variable
overrides a JSON entry of the same id. Jev reads the same names (jev_session_digest.device_credentials)
because the digest consumer forwards the device bearer to Jev; a device is the same id on both sides.
"""
from __future__ import annotations

import json
import os

PREFIX = "JEV_DIGEST_DEVICE_"
MIN_SECRET = 32


def load_devices(environ=None) -> dict[str, str]:
    """The device map from the environment. Fails closed: an unresolved `op://` ref is refused
    (it is long enough, and public enough, to pass for a secret), and a short secret never counts."""
    environ = os.environ if environ is None else environ
    devices = json.loads(environ.get("JEV_DIGEST_DEVICES") or "{}")
    if not isinstance(devices, dict):
        raise ValueError("invalid device credentials")
    for name, value in environ.items():
        if name.startswith(PREFIX) and name != PREFIX and value:
            if value.startswith("op://"):
                raise ValueError("unresolved device credential reference")
            devices[name[len(PREFIX):].lower().replace("_", "-")] = value
    return {k: v for k, v in devices.items() if isinstance(k, str) and isinstance(v, str) and len(v) >= MIN_SECRET}
