# Holocene Auto enrollment candidate (HOLOC-105)

This source is a review candidate, not an enabled service. HOLOC-104 remains unlanded, and the production router issuer has not been exercised against an isolated OpenBao/router fixture. Do not turn on enrollment or claim end-to-end production readiness until the missing integration and independent security review pass.

## Protocol

The native install creates a P-256 key (Android Keystore) and POSTs its unpadded base64url DER SPKI public key as `public_key` to `/api/auto-enrollment/begin`. The server returns a 128-bit lowercase hexadecimal `request_id`, random 32-byte base64url `challenge`, and Unix millisecond `expires_at`. POST `/confirm` with `request_id` and `proof`. Proof is unpadded base64url DER `SHA256withECDSA` signature of these ASCII bytes, with LF separators and no final LF:

```
holocene-auto-enrollment-v1\ncreate\n<request_id>\n<challenge>
```

A valid confirmation yields `pending`, an eight-digit speakable `code`, and a new challenge. The operator POSTs the code to `/approve` using a Google ID token in `Authorization: Bearer ...` and the explicitly configured browser Origin. The browser never receives a credential. Native clients POST `request_id` to `/status` and POST `request_id` plus proof of the second challenge to `/redeem`, with `redeem` replacing `create` in the transcript. All native requests must omit Origin. Successful redemption alone returns `install_id` and `credential`; responses are no-store. There is no wildcard CORS for this namespace. All routes reject query strings.

The server validates the ID token itself against Google's pinned JWKS endpoint, configured exact audience, Google issuer, expiry, verified email and an explicit operator allowlist. Forwarded user and Origin are never authentication. Exact origin and JSON content type are additional browser mutation guards. Failure to resolve JWKS denies approval.

## State and recovery

SQLite persists bounded request state, random challenges and global per-operation fixed-window limits; it does not persist signatures or secrets. Every attempt including malformed request bodies is counted before parsing. `BEGIN IMMEDIATE` makes approval and issuance claims exclusive across connections. Ten-minute requests expire; `issuing` is durably recorded before the first external effect. Any issuer or registry error transitions to `failed`; a crash can leave `issuing`. Neither state is automatically retried: an external write may have succeeded despite a timeout. The operator must inspect the request-specific vault item and registry, revoke/remove any orphan through the owning systems, and begin a new enrollment. A lost successful HTTP response also requires separate recovery; the server never retains the credential for redelivery. Expired and terminal records are pruned only after 24 hours, except `issuing`, which remains for explicit recovery. Global limits can deny legitimate traffic under abuse; there is no IP attribution or trusted-proxy dependence.

The production adapter passes a synthetic/generated credential via stdin to a sole-mode op-router process using an ephemeral memfd router config; it never invokes 1Password or puts a credential in arguments. It derives a request-specific reference. The registry adapter loads HOLOC-104's actual Python module and calls `put_device`, never forks the registry. Those are separate external transactions: an issuer success followed by registry failure can leave an orphan vault item, and a registry success followed by response/storage failure can leave an enrolled credential that the client did not receive. These fail closed for replay but are not transactionally rolled back.

## Configuration and verification gates

Routes are registered only when all of `HOLOCENE_AUTO_ENROLLMENT_DB`, `HOLOCENE_AUTO_REGISTRY_MODULE`, `HOLOCENE_DEVICE_REGISTRY`, `HOLOCENE_AUTO_GOOGLE_AUDIENCE`, `HOLOCENE_AUTO_OPERATOR_EMAIL`, and `HOLOCENE_AUTO_OPERATOR_ORIGIN` are set. Configuration, vault writes, and real enrollment were not performed in this worktree. In particular, verify HTTPS routing for native access and the intended web origin before enablement.

Tests generate private synthetic keys and use an in-memory fake issuer. The explicit `HOLOC104_FIXTURE_MODULE` test points at the unlanded owner's real module and a disposable registry file; without that environment variable the integration case skips. The tests do not yet prove the real sole-mode router create/read round trip, native Android signing, all failure windows, or release integration. Review the direct-public-API logging boundary, route exposure, per-attempt limits, crash outcomes, and operator token handling independently before deploying. Web, native and driving interactions belong to HOLOC-106/107/108.
