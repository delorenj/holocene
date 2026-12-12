# Enrolled installation authentication (HOLOC-104)

This is a source capability, **not an activated enrollment or an issuance flow**.
HOLOC-105 owns enrollment protocol/issuance and HOLOC-107 owns native storage.
Neither is implemented here. No service config, credentials or vault state changed.

## Shared registry and source

Set `HOLOCENE_DEVICE_REGISTRY` in **both** the API and digest process to the same
absolute durable JSON file. Merely defining the variable, even empty, selects registry
mode: a missing/unreadable/invalid registry denies; it never falls back to the legacy
map. Without the variable, the pre-existing legacy device map and digest bearer
forwarding are unchanged. In particular, enabling registry mode is a migration, and
legacy sideload builds will be denied unless separately enrolled with a unique
credential. This change does not perform that migration.

The registry schema is exactly:

```json
{"version":1,"devices":{"install-a":{"status":"enrolled","credential_ref":"op://DeLoSecrets/aaaaaaaaaaaaaaaaaaaaaaaaaa/credential"},"install-b":{"status":"revoked","credential_ref":"op://DeLoSecrets/bbbbbbbbbbbbbbbbbbbbbbbbbb/credential"}}}
```

Install IDs use lowercase letters, digits and hyphens, 1–64 characters. Each entry
contains only its unique `op://DeLoSecrets/<item>/<field>` reference and status; no
plaintext bearer belongs in the file. There are at most 32 entries; duplicate JSON
keys, duplicate references, malformed entries or unknown statuses deny all requests.
The Python `device_registry.put_device(path, id, ref)` and `revoke_device(path, id)`
operations serialize writers with a file lock and atomically fsync/replace the file.
They do not create, revoke or write secrets. A revoked ID cannot be re-added. Registry
storage and the lock parent must be durable, writable by the future authorized writer
and readable by both consumers; protect the directory against unauthorized writers.
No UI or installation tooling is provided in this ticket.

Both focus and digest call the *same* `device_registry.py` implementation. Focus
uses a bounded Python subprocess and sends the bearer over stdin, never argv or env.
Every authentication reloads the registry, resolves each reference, requires exactly
one matching unique secret, and re-reads the registry after resolution; malformed,
unknown, revoked, duplicate, inaccessible or unresolvable references fail closed.
Source lookup is bounded to eight seconds; the API bridge has a 30-second outer
process deadline. Focus checks at request admission, not after a sidecar call has
started, so revocation cannot cancel an admitted in-flight operation or response.
There is no secret or allow cache.
An unresolvable reference, including one on a revoked entry, denies all devices: this
prevents ambiguous duplicate bearer identity, at an availability cost. Fix the
reference rather than falling back. Exact bearer possession proves installation
identity, not physical-device ownership; copying B's bearer permits impersonating B.
There is no claimed device ID header. Existing wire clients can send a unique bearer
unchanged; HOLOC-105/107 must ensure issuance and storage produce distinct secrets.

The resolver calls the installed op-router directly in sole mode, with its OpenBao
settings copied into an anonymous memory-only config and `/bin/false` as the only
fallback. It does not call `/usr/bin/op`, modify router config, or use the Redis or
legacy 1Password fallback. The OpenBao value is read on each lookup; router sole mode
regards its OpenBao copy as authoritative, not a live Bitwarden/1Password check. Router
unavailability, missing configuration, kill switch or OpenBao failure deny. The
runtime needs Linux memfd, `/usr/bin/python3`, the installed router, and permission to
read the existing OpenBao token/config; this source does not grant those permissions.
Errors and responses must not include credentials or references.

## Digest delegation in registry mode

`HOLOCENE_JEV_UPSTREAM_REF` must explicitly name a currently Jev-accepted
`op://DeLoSecrets/<item>/<field>` reference. After local enrollment authentication,
the digest consumer resolves it through the same sole-mode source for each Jev fetch;
no arbitrary installation secret is chosen automatically. Missing, invalid or
unresolvable upstream reference returns generic 503; failed local authentication
returns 401. Revocation is rechecked before returning a digest, after synthesis and
before returning summary audio. No in-flight operation can retroactively cancel a
response already sent or an upstream request already dispatched.

This is **delegation**, not per-install authentication by Jev: Jev sees the configured
upstream bearer, not the incoming install identity. An existing legacy key may also
be embedded in a sideloaded client: a server-held copy does **not** make it exclusive
to the server or a dedicated least-privilege service identity. The operator must
assess that trust boundary before future activation; this source does not provision
or rotate it. Legacy mode continues forwarding the incoming bearer unchanged.

## Review and activation boundaries

The test suite uses synthetic references, synthetic loopback OpenBao responses, and
actual Jev producer code; it does not issue/revoke real secrets or test live access.
After independent review and approved main landing, web/API deployment and the
inbox-watcher service propagation are separate from enabling registry mode. Activation
requires coordinated process configuration, a safely provisioned shared registry,
existing source access for both processes, explicit Jev delegation ref, and real
end-to-end verification. Never claim those gates passed on fixture evidence.
