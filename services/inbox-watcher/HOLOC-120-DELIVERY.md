# HOLOC-120 verified source-delivery receipt

## Accepted scope

Reviewed source candidate: `4915e6cac8910c8568c65a9f570406373328f3ae`, based on current remote main `7cf22af68c9c570ab7ed4b73d12b23ed1a0eaeb1`. The evidence-only commit containing this receipt does not change application source. Ordinary source delivery is authorized under the standing owner policy; the live ticket explicitly excludes release/deployment, runtime enrollment and physical deletion. No service restart, live bucket access, actual credential/permission change or operational enablement was performed.

## Acceptance criteria, in plain words

1. **Generation-bound producer contract:** `HOLOC-120-PRODUCER.md` and the strict authority adapter describe complete route/enrollment snapshots, immutable generations, exact receipts, real LIST timestamp/size and independent raw-byte digest checks. A private fixture executed the actual Earshot decoder, advance and Fence against the final producer source. This is source interoperability, not actual phone settlement or live transport.
2. **Durable recovery and failed-removal obligations:** SQLite persists possible uploads, exact owner/generation, enrollment history, withdrawal receipts and failed-removal attempt/retry/error. Real State outbox preserves nonce-bound voiced/narrated effects and stable event IDs across mark/send/ack process exits. Old-schema ledgers fail closed rather than dropping history.
3. **Publication/withdrawal serialization:** canonical physical namespace/key fencing, frozen replacement quorum and historically applicable receipts prevent stale work from authorizing newer replacement. Proven pre-transport cancellation is distinguished from ambiguous in-flight upload; no empty quorum or inferred absent object. Queued status/facts recheck exact owner/cursor/version and join admitted sends before retirement. The physical remover is not implemented or enabled here.
4. **Object I/O outside watcher mutex:** private blocked PUT/LIST/GET, SQLite contention and status/effect-send probes exercise actual cancellation, retract, tick and publication boundaries; another thread obtains the watcher mutex while those boundaries wait. No private RLock release trick is used.
5. **Automated regression evidence:** final parent-run complete private gate and independent adversarial review pass as below, including real-process crashes, same-key/stale ownership, failed storage/mark/save/send, retry, call onset and asynchronous status races. Coverage is bounded to exercised schedules, not a proof of every interleaving.
6. **Coordinated ownership:** this ticket changes producer authority/watcher/tests/docs only. HOLOC-121 owns web/Auto, HOLOC-122 proxy/Reply Player; their landed source is retained via ordinary merges. HOLOC-118 runner/fixtures are unchanged. HOLOC-109 remains subject to parent HOLOC-119's separate per-key removal/runtime prerequisites.

## Parent-verified checks

From the clean committed final source worktree:

```
TMPDIR=/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch /usr/bin/python3 -B services/inbox-watcher/run-private-gate.py
```

Actual exit **0**. Combined receipt **822 discovered / 822 run / 0 failures / 0 errors**, exact partition true, latency exit0 and bulk exit0. Bulk **821 tests in 222.375s**, OK with exactly one preexisting skip: `test_inbox_watcher.Pipeline.test_17_pad_tiles_are_all_routable` because no live agent registry is supplied. No unexpected skips or expected failures. The unchanged HOLOC-118 runner exercised OS user/network/PID isolation, read-only Git snapshot and pinned non-secret sources; the outer runner was not wrapped in heavy. Test output contains only private fixture transport effects, not real sends.

Both commands executed by the parent on final `4915e6c`, actual exit **0**:

```
pnpm --filter @holocene/api typecheck
pnpm --filter @holocene/web typecheck
```

Existing missing `NPM_TOKEN` interpolation warning remains; no credential changed. Initially missing worktree workspace build declarations were corrected by locked dependency installation and the existing module-sdk/org-model/bloodbank-client build commands, not source edits.

The parent independently re-exported `4915e6c` producer source into private scratch and ran the actual Earshot source harness, actual exit **0**. Unknown inventory and withheld receipt prevented overwrite; LIST size, raw digest, malformed timestamp and wrong epoch were refused; exact Fence-derived synthetic receipt was idempotent and allowed private complete-inventory same-key replacement. Actual Earshot decode/advance/Fence rejected rollback and unseen-generation receipt readiness. Producer settlement/receipt construction is synthetic; no actual consumer quiescence or complete real inventory is claimed. Earshot source is pinned at `e9a304e9e0db7a9931fd1a5c430116b2107e2fa7`, decoder SHA256 `d02556285d311cbc7cfb4b9508763454f2dd6896242cc258c729768295c323d9`, Fence `0d7b1a6d6b37399d3e7797289511ff8b6461a18149b9ddb9278e1b44026a6985`.

Independent authority/coordinator source **PASS**: [unaltered review](evidence/HOLOC-120-authority-review.md), pinned `023ff79`; authority/coordinator/adapter byte equality to final candidate verified. Independent watcher source **PASS** on exact `4915e6c`: [unaltered review](evidence/HOLOC-120-watcher-review.md), six independent positive probes plus five actual status-admission tests; prior crash/frame checks are explicitly historical, with the full final source gate rerun above. No implementer served as reviewer. Worker check history, including actual earlier failures and the native carrier quota exit, is retained in [worker receipt](evidence/HOLOC-120-worker-checks.md) and prior checkpoint docs.

## Reserved runtime work

No actual consumer inventory was attested, credentials enrolled, authority service installed or consumer rollout performed. Unknown/offline/historical missing proof remains unresolved; no TTL shortcut. Broker retry identity is at-least-once with bounded deduplication, never a global exactly-once claim. No physical deletion or removal success API is enabled. HOLOC-119 owns source integration/coverage disposition and the separately reserved runtime prerequisites; HOLOC-109 owns later per-key removal/retry only after its own authority and evidence gates.

Only `services/inbox-watcher/**` producer/evidence paths are delivered. Current deploy-web workflow triggers apps/packages/workspace changes, not these paths; no deploy is initiated for this ticket. This is internal nonvisual source behavior, so there is no new rendered artifact requiring capture. Unrelated dirty `.project.json`, runtime notes and other worktrees are not staged, cleaned or claimed clean.
