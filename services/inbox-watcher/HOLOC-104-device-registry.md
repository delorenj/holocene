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
{"version":1,"devices":{"install-a":{"status":"enrolled","credential_ref":"op://DeLoSecrets/aaaaaaaaaaaaaaaaaaaaaaaaaa/credential","credential_digest":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}}}
```

Install IDs use lowercase letters, digits and hyphens, 1–64 characters. Each entry
contains a unique `op://DeLoSecrets/<item>/<field>` reference, status, and lowercase
SHA-256 digest of the originally resolved bearer; no plaintext bearer belongs in the
file. The digest is an offline bearer verifier: protect registry reads, and issue only
cryptographically random high-entropy bearers (at least 256 random bits). Length alone
is not proof of entropy. Never use a password or a low-entropy sideload credential.
There are at most 32 active entries and 10,000 total active plus durable revoked
identities; each active entry reserves its eventual tombstone slot, so revocation
cannot fail due to that limit. At the history limit further enrollment is refused,
not silently compacted. Duplicate JSON keys, references or digests, malformed entries
or unknown statuses deny all requests.
The Python `device_registry.put_device(path, id, ref)` resolves the reference before
binding its digest, and `revoke_device(path, id)` retains the digest without resolving
the revoked reference. Operations serialize writers with a file lock and atomically
fsync/replace the file. They do not create, revoke or write vault secrets. A revoked
ID or bearer cannot be re-added, even under another reference. Treat each installation
reference and credential as immutable: a rotated or reused value at a reference does
not authenticate unless it matches the original digest; provision a fresh ID and
credential through the future issuance flow. Registry storage and the lock parent
must be durable, writable by the future authorized writer and readable by both
consumers; protect the directory against unauthorized access and modification.
No UI or installation tooling is provided in this ticket.

### HOLOC-105 publication and recovery contract

- `put_device(path, id, ref, reader=None, *, expected_digest=None)` preserves the
  existing `None` success return and positional reader argument. When provided,
  `expected_digest` must be a 64-character lowercase hex SHA-256 digest of the
  issued ASCII bearer. Under the registry writer lock, the operation resolves the
  reference and compares its digest before publishing; invalid or mismatched digest
  raises `ValueError` and leaves registry bytes unchanged. Omit the argument (or pass
  `None`) only for existing callers that do not require the issuance guard. Repeated
  puts for the same ID are not idempotent and raise `ValueError`.
- `revoke_matching(path, id, ref)` checks the exact case-sensitive stored ID and
  reference under the same writer lock. It returns `True` only when that exact pair is
  durably revoked, including a retry that fsyncs the existing file and directory without
  replacing the tombstone. It
  returns `False` for a missing ID or reference mismatch, with no registry change.
  Invalid arguments or malformed registry raise `ValueError`; missing or unreadable
  storage and other I/O failures raise their exceptions, never a successful result.
  Revocation does not resolve or mutate the vault. A failure after replacement, such
  as directory fsync failure, can leave the outcome uncertain: retry the exact pair
  and treat only `True` as confirmation. These operations coordinate registry writers,
  not concurrent vault writers; source access and issuance remain HOLOC-105's concern.

Both focus and digest call the *same* `device_registry.py` implementation. Focus
uses a bounded Python subprocess and sends the bearer over stdin, never argv or env.
Every authentication reloads the registry, selects the matching digest, resolves only
that active entry, compares its value, and re-reads the registry after resolution.
Unknown, revoked, malformed, inaccessible or unresolvable matching entries fail closed;
an unavailable revoked or unrelated active reference does not block a healthy entry.
A changed active source value fails closed, including a duplicate of another bearer.
Each router lookup has a 1.35-second budget; focus also has a 2.5-second subprocess
bound. Registry-mode digest starts a 4.2-second total budget, validates the request,
acquires one of two work slots, authenticates the installation, then resolves explicit
Jev delegation. It reserves time for final authentication and bounds upstream HTTP to
1.2 seconds. Summary mode uses a 28-second budget; synthesis
and filesystem operations retain their existing separate limits. These are operational
bounds, not guarantees under hostile filesystem stalls or scheduler overload. Focus
checks at request admission, not after a sidecar call has started, so revocation cannot
cancel an admitted in-flight operation or response. There is no secret or allow cache.
Exact bearer possession proves installation identity, not physical-device ownership;
copying B's bearer permits impersonating B. There is no claimed device ID header.
Existing wire clients can send a unique bearer unchanged; HOLOC-105/107 must ensure
issuance and storage produce distinct high-entropy secrets.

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
a summary resolves it again after rendering and fails closed if it has changed or is
unavailable before a second fetch. No arbitrary installation secret is chosen automatically. Missing, invalid or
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
