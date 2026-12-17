# HOLOC-120 — source-only unfinished authority checkpoint

**Not a candidate for review/landing or rollout.** This branch is a partial ledger spike; the watcher is unchanged and physical deletion remains disabled. The ledger, coordinator and adapter are not imported by production code, installed, or used to authorize a removal. A loopback-only HTTP server exists for source tests but is not started by production. No full-ticket acceptance is claimed.

## Second worker turn

Added a durable generation reservation before the coordinator's fake put, exact LIST metadata conversion, a per-key process lock, and a retained failed intent that blocks same-key re-use after restart. This remains an **unconnected prototype**, not actual Watcher publication/withdrawal serialization: the legacy `publish` method bypasses write-ahead intent and callers can overwrite through the existing real watcher. Cancellation does not yet share the transport lock. The reservation has no safe reconciliation for process death after bytes land. Do not expose or call this for real audio. `withdrawal_http.py` provides a bounded loopback-only server; the adapter holds the existing registry lock during authentication and commit. It is not deployed or wired. A synthetic loopback test exercises the real device registry with an in-memory reference reader and revocation. It does not prove revocation behavior under all races.

Car `replies/` keys can be represented internally, but Earshot's decoder explicitly rejects the `replies` channel. The adapter deliberately refuses to return a snapshot if this channel appears, rather than emitting an invalid Earshot snapshot. Car/proxy need a separate specified contract/transport and consumer integration; the current implementation does not supply it. There is no complete route implementation. The same-key generation guarantees are not proven at a real Watcher entrypoint.

New focused invocation (same sandbox shape below; `/usr/bin/python3 -B -m unittest -v test_withdrawal_authority test_withdrawal_transport`) ran 9 tests, exit 0, 1.063s, including after the DB directory-sync change. Initial run exited 1 because a test variable shadowed the `http` module; fixed before the passing run. No full gate or typechecks.

## Source seams implemented

`withdrawal_authority.py` uses a SQLite file initialized explicitly (existing or missing files cannot silently initialize). Route revisions, enrolled device bindings, immutable nonce-to-generation bindings, active identities, withdrawal requests and per-enrollment receipts are persisted. Active key uniqueness is enforced transactionally. Replacing a key requires withdrawing its active generation first; the old request remains while a new nonce can be active. Exact POST fields are returned only after commit; missing DB, unknown scopes and mismatches fail closed. `withdrawal_adapter.py` accepts an injected registry authorization strategy defaulting to `device_registry.authorize`, and rejects unauthenticated requests, duplicate JSON fields and scope mismatches. It is **not an HTTP server** and has not been exercised against the real registry or Android transport.

`test_withdrawal_authority.py` generates synthetic wire snapshots through the producer, hashes synthetic raw bytes, and exercises restart, same-key generation, concurrent inserts, receipt mismatch and simulated failed receipt commit. A snapshot must have exactly `version`, `route_id`, `enrollment_id`, `revision`, `active`, `withdrawals`. An active entry has `channel`, full `key`, unique `generation`, lowercase raw-byte SHA-256 `sha256`, LIST byte `size` and LIST `published_at` as ISO-8601 UTC milliseconds. A withdrawal has `request_id`, `channel`, `key`, exact `generation`. A receipt has those four identity fields plus `version`, `route_id`, `enrollment_id`, `result: withdrawn`; consumers must durably suppress and quiesce the exact observed-active generation before sending. Snapshot bytes at the same revision are stable, pending withdrawals remain visible, and retries use the identical request binding. This is only a source contract fixture, **not** evidence of real LIST provenance, device admission, live interoperability or rollout. For the bilateral rules and limits see Earshot `docs/verification/ears-115-contract.md` and `WithdrawalProtocol.kt`.

## Blocking work before a reviewable candidate

1. **Actual publication/withdrawal integration is absent.** `publish` trusts its caller's digest, size and timestamp, and database uniqueness does not serialize external upload I/O. Existing uploads can overwrite a key before or after the ledger transaction. Build a shared serialized publication/withdrawal coordination seam across *all* watcher audio destinations, with durable write-ahead intent and exact identity recovery. Real LIST metadata must come from the actual transport, not a publication clock; verify raw bytes/hash. Do not hold the outermost `Watcher.mu` over object I/O. Test blocked transport with another thread taking that mutex, including same-key replacement and process death. The exact locking design and crash reconciliation are not implemented, so this code must not be treated as authority over advertised audio.
2. Integrate after the independently reviewed HOLOC-109 narrow repair arrives via HOLOC-118; preserve its prefix-less stale/cancel behavior and do not overwrite the 118-owned tests. The base here still has the pre-repair `_audio_attempt` path. Coordinate conflicts with the parent, not a wholesale merge of 109.
3. Finish transport adapter/server routing and authorization lifecycle using existing device registry. Re-check authentication at the correct commit/response boundary against revocation races, bind route and enrollment to trusted configuration, and test the actual registry strategy using private fixtures. Decide an independently established mapping for each enrollment, not shared defaults; no enrollment must never imply an empty successful quorum. The current adapter's injectable authorizer test is not proof of registry or HTTP security.
4. Prove directory durability of initial DB creation and SQLite failure/crash behavior. Bound retained snapshot growth without dropping request history; replay and revision behavior require consumer tests against Android's actual decoder/advance. SQLite `publish` accepts supplied LIST metadata: do not expose it until its provenance is enforced. Add retry/failed-removal metadata without enabling `mc rm`; no physical deletion is authorized.
5. Coordinate contract fixtures with HOLOC-121 (Agent Pad/Auto), HOLOC-122 (upload-proxy/Reply Player), Earshot and HOLOC-109; ensure all consumers/advertisers enforce generation-bound barriers, including queued/inflight playback. Legacy/offline/unknown devices remain unresolved with no TTL shortcut. Runtime enrollment, provisioning, credentials, deployment and physical deletion are expressly excluded from this task.
6. Run full isolated watcher suite after HOLOC-118 integration; six focused tests do not make the known-red full suite green. Run API/web typechecks as required. Parent independently reviews exact final commit and handles source landing.

## Focused execution

From worktree root, this real OS-isolated invocation passed **6 tests**, `/usr/bin/python3 -B`, exit 0 (0.435s); scratch was private, repository mounted read-only, no host HOME mounted, network namespace unshared:

```sh
mkdir -p "$TMPDIR/holoc120-ledger"/{home,config,state,cache,tmp}
bwrap --unshare-user --unshare-net --die-with-parent \
  --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /lib64 /lib64 \
  --proc /proc --dev /dev --ro-bind "$PWD" /repo --bind "$TMPDIR/holoc120-ledger" /scratch \
  --chdir /repo/services/inbox-watcher --clearenv --setenv HOME /scratch/home \
  --setenv XDG_CONFIG_HOME /scratch/config --setenv XDG_STATE_HOME /scratch/state \
  --setenv XDG_CACHE_HOME /scratch/cache --setenv TMPDIR /scratch/tmp --setenv PATH /usr/bin:/bin \
  /usr/bin/python3 -B -m unittest -v test_withdrawal_authority
```

No production services, real credentials, network object storage or deletion were touched. No full watcher gate or API/web typecheck was run. This checkpoint deliberately does not claim a clean candidate.
