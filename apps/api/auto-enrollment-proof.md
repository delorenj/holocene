# Holocene installation enrollment protocol (HOLOC-105)

This is a **local source candidate**, not an activated or accepted service. No live
registry, vault, credentials, permissions, ingress or services changed. UI/native
work remains separate. See `auto-enrollment-checkpoint.md` for exact checks and
limits; historical `runtime/` reviews and independent probes are frozen.

## Proof and operator authentication

An installation creates a P-256 key and sends its unpadded base64url DER SPKI
`public_key` to `POST /api/auto-enrollment/begin`. The response has a random 128-bit
hexadecimal `request_id`, random 32-byte base64url `challenge`, and Unix millisecond
`expires_at` ten minutes later. `POST /confirm` takes `{request_id, proof}`. Proof
is an unpadded base64url DER `SHA256withECDSA` signature of these ASCII bytes, with
LF separators and **no final LF**:

```
holocene-auto-enrollment-v1\ncreate\n<request_id>\n<challenge>
```

Confirmation returns `pending`, a unique eight-digit speakable `code`, and a fresh
redemption challenge. Operator `POST /approve` takes `{code}`, a Google ID token in
`Authorization: Bearer ...`, exact configured Origin and JSON content type. The API
checks RS256 against Google's pinned JWKS, issuer, audience, expiry, verified email
and the operator allowlist. Forwarded identity and Origin are not authentication.
Approval and status never return a credential.

Native `POST /status` takes `{request_id}`. `POST /redeem` takes `{request_id, proof}`
using the second challenge and `redeem` instead of `create` in the transcript. Only
a still-valid approved request with the stored key's proof receives
`{status:"redeemed", install_id, credential}`. The bearer has 256 bits of fresh
randomness. There is one issuance attempt and at most one successful redemption,
**not** replay-based secret redelivery. All routes reject query strings; responses
are no-store. Native calls must omit Origin. This namespace has no wildcard CORS.
Approval/recovery use the existing same-origin Next rewrite. Native external TLS
routing/edge-auth exemption has not been verified here.

## Durable state and inherited cross-process fence

SQLite FULL-synchronous immediate transactions serialize transitions and fixed-size
minute counters across processes. Its busy handler is installed before first-open
WAL/schema work. Before any effect, issuance records `issuing`, the deterministic
reference `op://DeLoSecrets/Holocene Auto auto-<request_id>/credential`, nonsecret
progress and `fence_version=1`. Enrollment SQLite stores neither signatures nor
credentials.

Each request uses Linux `flock` on
`<canonical-db-path>.effects/<request_id>.lock`. This is an open-file-description
lock, **not a PID check or an expiring lease**. The API retains its descriptor,
effect subprocesses inherit it, and the issuer forwards it to the actual router.
Close, never explicitly unlock: API death/timeout cannot release a surviving local
effect child's fence. Recovery waits up to two seconds; a held fence is retryable
failure, not success. Adapter deadlines kill their dedicated process group, but
the inherited fence remains authoritative even if a child survives cancellation.

Recovery durably marks `recovering` **before** waiting for the fence. The issuer
rechecks state before publication; the API rechecks before credential return. If
publication was already in flight, recovery waits and compensates through the
owner. Crashes after publication or revocation but before SQLite commit can be
recovered. Recovered requests no longer consume the 2,048 non-recovered-request
capacity budget; nonsecret effect identities and lock files remain retained.
There is no archive/compaction operation in this candidate.

Historical effects are not retroactively fenced: schema migration gives old effect
rows `fence_version=0`. `409 legacy_effects_unfenced` refuses to certify an old child
as quiescent. An upgrade from an activated old candidate needs separately proven
old-worker quiescence and owner reconciliation; that migration is not implemented.
No live upgrade or historical-live-effect audit was performed in this pass.

## Final HOLOC-104 owner integration

The adapter imports unmodified `device_registry.py`, not a second registry. Before
issuance it checks the owner API and parses the **existing**, explicitly provisioned
shared registry via `read_registry`. Missing/malformed/unreadable storage is failure,
not an empty registry. `put_device(..., expected_digest=...)` resolves and compares
SHA-256 under the owner's publication lock before writing. Only then may the API
return the issued credential. Existing/revoked identities cannot be re-added.

`revoke_matching(path, id, ref)` returns True for a durably revoked exact pair,
including idempotent retries, and False for absence or reference mismatch. The
adapter checks this result: True means `revoked`; False plus the owner's readable
parsed registry showing no identity means `absent`; False with an existing identity
means `409 recovery_conflict`, never success. I/O, parse errors, timeouts and
uncertain durability mean `503 recovery_failed`, with recovery intent retained.

The owner controls schema, capacity, tombstones and digest binding. Its lock is not
a vault transaction. The `auto-<request_id>` namespace has one publisher: this fenced
protocol. Other consumers may authenticate/revoke but must not mint these IDs
outside its fence. All API processes must use the same durable local SQLite file
and canonical `.effects` directory; never unlink locks or replace the DB during
effects. Filesystems without the required SQLite/flock semantics are unsupported.

The issuer executes installed op-router in sole mode via a memory-only config and
`/bin/false` fallback. Secret input uses stdin, never argv/env. Adapter environments
allow only HOME and PATH. Raw stdout/stderr/errors are suppressed; registry output
is a bounded fixed vocabulary. Verification uses only synthetic HOME/config/token
and loopback KV, never the live source.

## Recovery wire contract and orphan lifecycle

Authenticated, same-origin `POST /api/auto-enrollment/recover` takes `{request_id}`
for `issuing`, `failed`, `redeemed`, `recovering` or `recovered`. It never mints or
returns a bearer. Success is:

```json
{
  "status": "recovered",
  "install_id": "auto-<request_id>",
  "reference": "op://DeLoSecrets/Holocene Auto auto-<request_id>/credential",
  "registry_disposition": "revoked",
  "vault_disposition": "quarantined_unregistered"
}
```

`registry_disposition` can instead be `absent`. Repetition rechecks the owner and is
idempotent. The reference is nonsecret cleanup inventory, not an authorization grant.
Replacement requires a fresh request/proof/approval and reference; the retired
reference is never retried or reused by this protocol.

**Quarantine is NOT vault deletion.** A remote KV write can commit after its router
client was killed and even after recovery returns. Tests exercise this window.
It cannot publish a registry entry, be delivered by replay or authorize through
HOLOC-104. Vault bytes may remain as an unregistered orphan, including an item whose
title index never committed. Blind delete/retry would falsely certify remote
quiescence and could race a late write. Physical removal requires a vault-owner
reconciliation/fencing contract absent from this router interface; it is **not
implemented**. `recovered` does not mean deleted or externally quiescent. If
acceptance requires physical deletion rather than permanent non-authorizing
quarantine, that remains a blocker, not a claimed completion.

Errors are generic `{error:code}`, without proofs, tokens, values, references or
raw child exceptions:

| HTTP/code | Meaning/action |
| --- | --- |
| `400 invalid_request` | Invalid input/proof; do not retry unchanged. |
| `403 forbidden` / `origin_forbidden` | Operator auth/browser policy or native Origin denial. |
| `404 not_found` | Unknown request at status. |
| `409 unavailable` | Wrong/expired state, premature or repeated redemption/approval. No new issuance. |
| `409 recovery_conflict` | Different stored reference; remains recovering. Owner/operator reconciliation, not overwrite. |
| `409 legacy_effects_unfenced` | Historical effects cannot be automatically certified. |
| `429 rate_limited` | Persistent minute budget exhausted. |
| `503 registry_contract_unavailable` | Owner API/storage unavailable before issuance; this attempt started no issuer effect. |
| `503 issuance_failed` | External effects may exist. Use status and operator recovery, never reissue this request. |
| `503 effects_busy` | Fence held; `Retry-After: 2`. Recovery intent persists. |
| `503 recovery_failed` | Recovery unconfirmed; remains recovering. Restore dependency and retry. |
| `503 capacity` / `unavailable` | Request capacity or unclassified dependency failure; not success. |

## Abuse, configuration and evidence boundaries

Minute budgets: create/confirm share 30; redeem 60; status 120; anonymous operator
failures 30; authenticated approval 30; authenticated recovery 30. They persist.
Invalid bearer traffic does not debit trusted operator budgets. The old eight-slot
async verifier pool is removed: JWKS I/O is coalesced, pinned, size/time bounded and
cached five minutes; signature verification is local. Concurrent forged-token tests
show trusted approval proceeds despite pending invalid verification/anonymous quota
exhaustion. This is not a general connection/CPU/network DDoS guarantee; no production
ingress load test or new upstream admission layer was supplied.

Registration requires `HOLOCENE_AUTO_ENROLLMENT_ENABLED=true` plus
`HOLOCENE_AUTO_ENROLLMENT_DB`, `HOLOCENE_AUTO_REGISTRY_MODULE`,
`HOLOCENE_DEVICE_REGISTRY`, `HOLOCENE_AUTO_GOOGLE_AUDIENCE`,
`HOLOCENE_AUTO_OPERATOR_EMAIL`, `HOLOCENE_AUTO_OPERATOR_ORIGIN`. DB/module/registry
paths must be absolute; `:memory:` is not an enabled serving config.

Tests execute the installed router and final owner against a synthetic KV-v2 subset:
usable credentials, mismatch, revocation, real OS-process concurrency/restarts,
crash windows, socket loss, recovery interruption and late effects. This is real
adapter integration, not production OpenBao conformance/load testing or deployment
acceptance. Google tokens/keys are synthetic signed fixtures. Live Google login,
edge logging, native Keystore, external ingress and device/driving acceptance are
outside this pass. Decision basis: `belsky-doctrine` and `it-behaves-like-it-looks`:
one shared protocol for every installation, successful integration proof, explicit
residual boundaries instead of synthetic completion.
