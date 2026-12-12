# Holocene Auto enrollment: proof primitive (HOLOC-105, partial)

This is a deliberately **unwired primitive**, not an enrollment endpoint. It does not create or approve requests, issue credentials, enforce limits, integrate the registry, or confer authority to do so. Do not enable or ship a caller as a completed enrollment protocol based on these tests alone.

## Proof wire format

- Installation generates a P-256 key in Android Keystore. Send its DER SubjectPublicKeyInfo encoded as unpadded base64url; never transmit the private key.
- Server generates a cryptographically random 32-byte challenge and a unique lowercase 32-hex-character request ID. The challenge is encoded as unpadded base64url.
- The client signs the exact ASCII transcript below with `SHA256withECDSA`; send the DER signature as unpadded base64url:

  ```text
  holocene-auto-enrollment-v1\n<purpose>\n<request-id>\n<challenge>
  ```

  The last line has no trailing newline. Purpose is either `create` or `redeem`. IDs, challenge and purpose are validated before composing the transcript. The server verifies against the stored P-256 public key, not an arbitrary key supplied at redemption. A fresh server challenge must be unique to the request and purpose and must be consumed transactionally. Merely calling the proof helper does not enforce this lifecycle.

## Required follow-on integration

1. Implement persistent, bounded enrollment state: server-generated request identity, nonce and unique speakable code; pending/approved/issuing/redeemed/expired states; atomic approval and single-use redemption. Define expiration and abuse windows with a persisted, bounded limiter applied to all attempts, including malformed or unauthorized requests. Specify trusted network identity and global caps; avoid caller-controlled forwarded headers.
2. Approve only an explicitly authorized operator through a cryptographically authenticated hop from a trusted front door; the existing review proxy uses forwarded identity only at the web edge and a signed API hop. The new flow must prove that edge strips untrusted identity headers and restrict direct backend access. Origin alone or `x-forwarded-user` at the API is not authentication. Protect browser mutations against CSRF and do not return credentials or proof to the browser.
3. Define and implement an issuer adapter with idempotent recovery across crashes and ambiguous secret-store outcomes. Establish a durable issuance intent before an external write, bind it to the request/install, and never persist raw secrets or signatures. Coordinate registry changes through HOLOC-104's `read_registry`, `put_device`, `revoke_device`; do not duplicate its implementation. A successful registry insertion alone is not proof that credential delivery succeeded. Revoked installs must not be silently re-enrolled by a retry. Exact atomic/recovery semantics need independent review.
4. Mount HTTP routes only after trusted operator auth, abuse control, issuer and registry adapters are implemented and fail closed. Return stable classified errors and `Cache-Control: no-store`; ensure access logs and exception paths never include request proof or secret material. Do not put these in URLs.
5. Use real isolated HTTP, concurrent, restart, storage/issuer failure and response/log leak tests, including a private synthetic HOLOC-104 registry. Verify native compatibility separately; web/native/driving interface work is owned by HOLOC-106/107/108.

As of this checkpoint HOLOC-104's owner implementation is in an unlanded worktree, with `put_device` refusing existing identifiers/references. Its source and contract may change; AC6 is not integrated or verified. No real installation, bus, vault or credential was accessed by these proof tests.
