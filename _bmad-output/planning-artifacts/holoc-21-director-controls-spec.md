# HOLOC-21 / DNET-5: one governed operator-control contract for Director-owned work (cancel first), used first by Holocene

> **SUPERSEDED 2026-12-03 by I-15** (`33GOD/_bmad-output/planning-artifacts/architecture/architecture-33GOD-2026-12-03-operator-control/ARCHITECTURE-SPINE.md`). Three reasons:
> - Direct HTTP control from Holocene is rejected; Holocene is a client and control goes over Bloodbank.
> - The Director service is being retired (2 allocations ever, both its own).
> - HOLOC-21 is now a Stop button that emits `agent.invocation.cancel` (BB-77).
>
> Kept for the evidence in section 1 only.

**Belsky level.** Asked: Approve/cancel/escalate buttons on Holocene's Director page. One level up: *any operator decision on Director-owned work goes through one Director-owned, authenticated, receipted control contract that any operator surface (Holocene, Telegram HQ, a CLI) can call.* Holocene is the first caller. Not two levels up: no generic "control plane for all of 33GOD", no identity, board, lifecycle, model or memory authority moving into Holocene/DeLoHQ.

- Status: Draft spec 2026-12-02. Started on Jarad's direct instruction (overrides the 2026-11-29 triage "keep in Backlog"). Blocked-by (owner side): the Director control contract and route in section 5.
- Ticket: HOLOC-21 (Holocene half). Director half: file as a new DNET ticket in `delonet-company` (DNET-5 / Story 3.2, `_bmad-output/planning-artifacts/epics-and-stories.md:296-362`).
- Related: `delonet-company/docs/contracts/director-read-api-v1.md`, `delonet-company/config/portfolio.yaml`, `holocene/CLAUDE.md` (two-command rule), HOLOC-70 (`apps/api/src/reviews.ts`, `review-delivery.ts`).

## 1. Current state

Paths below are `delonet-company/...` ("DC") or `holocene/...` unless absolute. Live reads 2026-12-03 01:24 UTC.

**Objects the Director owns.** Exactly one stateful object: the capacity work item (`work_items`, keyed `correlation_id`, state `queued|active|released|expired`; DC `src/delonet_director/capacity.py:109-124`). Three slots (`capacity.py:24-28`). Every transition runs in `CapacityScheduler` and writes a receipt row.

**What is controllable today.**

| Transition | Code | Receipt | Callable by |
|---|---|---|---|
| active -> released | `release()` `capacity.py:210-251` | `lease.released` | CLI `capacity release` (`cli.py:208-222`); `DELETE /v1/capacity/allocations/{id}` (`api.py:163-165`, only when `enable_mutations`) |
| queued -> released | same `release()` | `queue.cancelled` (`:240`) | same |
| already released/expired | `capacity.py:222-225` | none (stored result returned) | same; idempotent |

So **cancel already exists** as semantics (`queue.cancelled`, `lease.released`); it lacks a verb name, an actor, auth and tests.

**What does not exist.**
- Nothing waits for approval. No Director state means "needs approval", "paused" or "held"; `queued` waits only on a slot (DC `capacity.py:15,112`). No code in `src/` handles approval or escalation; both appear only as prose (`docs/operating-model.md`).
- Canonical Bloodbank `approval.requested|resolved` and `escalation.raised|resolved` exist, as events only (`bloodbank/schemas/bloodbank/portfolio/`, `schemas/_common/portfolio_data.v1.json:194-259`). The Director supports eight operations and none are these (`_contract_types.py:21-30`). `work_updated.status=awaiting_approval` exists in schema; nothing produces it. `contracts.sqlite3` does not exist; no contract receipts.
- Readiness conflicts are a recomputed projection (`api.py:60-106`), nothing to ack. "Conflict blocks delegation" is prose only; no code ties readiness to the scheduler.
- No write route has auth, actor, CORS or API tests. Handlers do not catch `IdempotencyConflict`/`UnknownCorrelation` (bare 500s) (`api.py:151-165`). `lease.released`/`queue.cancelled` receipts are never asserted in tests. Receipts carry no actor (`details` is `{previous_slot}`, `capacity.py:243`).
- Live API unit runs without `--enable-mutations` (`ops/systemd/delonet-director-api.service:9-23`); runbook says keep it that way (`docs/runbook.md:57-60`).

**Live data.** One item: `DNET-4:director-runtime-activation` on `pipeline-1`, expired 2026-08-15 but still `active` (`needs_reconciliation: true`; defect F5, `director-read-api-v1.md:367`). Queue empty. 5 receipts. This is the only real thing an operator could cancel today.

**Holocene today.** Read-only: `apps/api/src/director.ts:4-7` ("deliberately no write path"), GET only, refuses to render if `/healthz` mode is not `read-only` (`:310-338`, test `director.test.ts:265`). UI `apps/web/app/director.tsx` has no buttons. Delegations/lanes are keyed by `correlation_id`/`slot_id` (`director.ts:119-160`).

**The holds (what actually bars this).**
- Apply (policy, all owner-side or Holocene-side amendments): read-API contract "Holocene has no write path... must not add one or ask for the flag" (`director-read-api-v1.md:265-267`, `:110`); `holocene_delohq.writes: []` and `external_projection_writes: deferred` (`config/portfolio.yaml:79-83,119-120`); Story 3.2 proof that projection writes fail closed plus amending `docs/architecture.md` (`epics-and-stories.md:350-362`); Holocene's two-command rule in `CLAUDE.md`.
- Do **not** apply: every DNET-4 hold (6/6 agent-runtime criteria, source-review defects, Bloodbank gateway blockers A/B/C, quarantine, receipt daemon). They gate Director *agent* activation (Telegram ingress, systemd gateway, LiteLLM route), not the scheduler or API, which already run without them (`dnet-4-handoff.md:139-141,318-455`, section 3b of the Director map). The handoff is a 2026-08-15 snapshot; live registry has since moved on.

## 2. Identity of the contract

- Name: `director-control-v1` (new doc `DC docs/contracts/director-control-v1.md`; read contract bumps to v1.1 only to advertise controls).
- Owner/executor: Director (delonet-company). Holocene never touches the scheduler or SQLite; it sends an intent and displays the Director's answer.
- Scope: capacity work items only. Cancelling a lease withdraws the Director's capacity grant/queue entry. It does **not** stop delegated child work (Director never mutates child boards; `contracts.py:237`, Krebs owns lifecycle, `ownership-ledger.md:9`). UI copy says so.

## 3. Bounded control contract

Common envelope (request body): `actor` (required, operator identity string), `surface` (`holocene`|`cli`|...), `reason` (optional, <=200 chars), `control_id` (client-minted UUID, reused on retry).

### 3.1 `cancel` (SHIPS FIRST)
- **Target**: work item by `correlation_id`. **Precondition**: caller sends `expected_state` in (`queued`,`active`) from the view it showed; Director rejects if the current state differs (a queued item promoted between render and click would otherwise get a different effect).
- **Effect**: `CapacityScheduler.release()` (existing). `queued` -> `queue.cancelled`; `active` -> `lease.released` (frees the slot; promotion of queued work follows via existing `_promote_locked`, with its own `lease.allocated` receipt). Works on an active-but-expired item (the stale DNET-4 lease).
- **Executor**: Director, in-process, under `BEGIN IMMEDIATE`.
- **Idempotency key**: `director.cancel:<correlation_id>`. Release is already idempotent: terminal items return the stored result with no new receipt. Repeated `control_id` returns the same answer.
- **Authorization**: dedicated route behind its own flag (`enable_controls`, separate from `enable_mutations`, so `POST /v1/capacity/allocations` stays off). Requires `--live` + `DELONET_DIRECTOR_ALLOW_LIVE=1`, loopback bind (existing gate shape, `cli.py:226-243`), plus a bearer token read from the environment (op:// ref in the unit, never a literal), constant-time compared. Holocene server-side holds the token; the browser never does.
- **Route**: `POST /v1/controls/capacity/{correlation_id}/cancel`.
- **Receipt**: the scheduler ledger row (`lease.released` / `queue.cancelled`) gains `details: {previous_slot, actor, surface, reason, control_id}`. CLI release writes `actor: "cli"`. Response: the existing `AllocationResult` plus `verb`, `outcome` (`released`|`queue_cancelled`|`noop_already_terminal`), `receipt_id`. If the Bloodbank adapter is live, the existing `lease.released` event (schema `release_reason` already has `operator`) carries the fact outward; no new event type.
- **Failure answers** (no bare 500s): 401 `unauthorized`; 404 `unknown_correlation`; 409 `state_changed` (body has current state); 422 `invalid_request`; 200 `noop_already_terminal` with the original receipt id (idempotent success); 404 when `enable_controls` is off.

### 3.2 `approve`: DEFERRED
No object awaits approval (section 1). Inventing an "approvable" state would be the Director gaining a lifecycle it does not have. Revisit when a Director-owned object enters `awaiting_approval` (the Bloodbank `approval.requested/resolved` pair is the ready-made vocabulary; Director would need to support those operations first).

### 3.3 `escalate`: DEFERRED
No escalation object or consumer exists; readiness conflicts are a projection with nothing to acknowledge. Same trigger as `approve` (Director supporting `escalation.raised/resolved`).

The deferral is explicit in the contract doc: unsupported verbs return 404 and `/healthz` lists only `controls: ["capacity.cancel"]`.

## 4. Transport decision

**Recommendation: direct HTTP to a gated Director control route, called server-side from `holocene-api`. Not a Bloodbank command.**

| Factor | Direct HTTP | Bloodbank command (bb-emit, HOLOC-70 style) |
|---|---|---|
| System of record | The Director's own SQLite; the route is a thin call into `release()` | Needs a new Director command consumer on `BLOODBANK_COMMANDS`; none exists (Director's only consumer is a one-shot event reader, `contracts.py:296-320`) |
| Answer to the operator | Synchronous 200/404/409 with receipt id | No reply message; answer is an event later, so "state_changed" and "unknown id" arrive as asynchronous facts or not at all |
| Vocabulary | Nothing to add | `COMMAND_ACTIONS` has `cancel`, not `approve`/`escalate`; any `domain: portfolio` command carries unconditional invariants (schema_version, portfolio_id, target_agent_id, matching ids, non-null causation; `validate.py:410-483`); there is no `bloodbank.cmd.portfolio.*` subject |
| Idempotency | Natural (release is idempotent) plus `control_id` | No `Nats-Msg-Id` on any command path; dedupe is gateway-journal or worker `command_id`, not global |
| Receipts | Director ledger row with actor | Same ledger row, plus a second hop to build and review |
| Rules/precedent | Two-command rule governs what Holocene *publishes to Bloodbank*; direct HTTP is already the pattern for Candybar cancel (`candybar.ts:1254-1329`), Genesis ack/reply (`genesis-routes.ts:199-260`), fleet systemctl | Needs a CLAUDE.md amendment, canonical schema PR, allowlist changes, independent review (BB-67 precedent), plus a Director consumer story |
| Cost | One Director route + one Holocene client | Three repos, three reviews |

Bloodbank still gets the fact: the Director's existing `lease.released` event covers it when the adapter is live. If a later control has no synchronous answer (e.g. a long-running approval), revisit; cancel does not need it. Holocene `CLAUDE.md` still gets a short amendment stating this is an operator-click HTTP control owned by the Director, so the guide stays the record of every write Holocene can make.

## 5. Split and acceptance criteria

### 5.1 Director story (delonet-company, owner: Director/DNET PM). Not implemented by Holocene.
Title: "DNET-5a: `director-control-v1`, capacity cancel with actor receipts".
1. `docs/contracts/director-control-v1.md` written and reviewed by the Director owner: verbs (`capacity.cancel` shipped; `approve`, `escalate` listed DEFERRED with trigger), auth, receipts, failure answers as in section 3.
2. `POST /v1/controls/capacity/{id}/cancel` behind `enable_controls`; absent (404) otherwise. Bearer-token auth; loopback + live gates enforced for the flag; `enable_mutations` stays off in the unit.
3. `release()` accepts `actor/surface/reason/control_id` and writes them into receipt `details`; CLI passes `actor: "cli"`. Existing receipt shape stays backward compatible.
4. Handlers map `UnknownCorrelation`, `IdempotencyConflict`, state mismatch and validation to the 401/404/409/422 answers; no bare 500s.
5. `expected_state` check; terminal items return `noop_already_terminal` with the original receipt id; no duplicate receipt.
6. Tests with controls enabled: queued cancel (`queue.cancelled`), active cancel (`lease.released` + promotion receipt), expired-active cancel, double cancel, unknown id, wrong `expected_state`, bad/missing token, flag off => 404, `enable_mutations` off while controls on => allocation POST 404, actor present in receipt.
7. `/healthz` advertises `controls: ["capacity.cancel"]` (read contract bumped to v1.1; `mode` semantics defined so Holocene can assert exact set).
8. Holds reconciled in the same pass: `config/portfolio.yaml` `holocene_delohq.writes: ["capacity.cancel"]` (nothing else), `external_projection_writes` annotated "controls only, projection stays read-only"; `docs/architecture.md` "Deferred integrations" and the readiness assessment updated; read-API "no writes" clause amended to point at the control contract; ownership ledger row for Holocene/DeLoHQ updated. DNET-4 agent-runtime holds recorded as not applicable to this path, with this spec as the cite.
9. Live: the API unit gets `--enable-controls` and the token; `curl` proves cancel of the stale `DNET-4:director-runtime-activation` lease writes a `lease.released` receipt with `actor` and `/v1/capacity` shows the slot freed.

### 5.2 Holocene story (HOLOC-21)
Title: "Director page: Cancel/Release control, explicit click only".
1. `apps/api/src/director.ts` read path stays GET-only and keeps its `read-only` refusal semantics, updated to accept exactly the contract's advertised set. A test proves the snapshot/refresh path never issues a non-GET. (This is Story 3.2's "projection fails closed" proof.)
2. New module `director-controls.ts` (separate file from the projection) with one function, `cancelCapacityItem`, called only from one POST route `POST /api/modules/director/capacity/:correlationId/cancel`. Static test: it has no call sites besides that route (HOLOC-70 pattern).
3. Operator identity: reuse the signed review-proxy pattern (`review-proxy.ts`: `x-forwarded-user` -> HMAC bound to method/path/body/user/time; 30 s freshness) via a Next proxy for this route. The verified email becomes `actor`. The unsigned `/api/modules/*` rewrite is not used for this route.
4. Route sends `expected_state` from the displayed row, a `control_id` minted once per click and reused on retry; token from env/op ref; 4 s timeout; Director 4xx/409 bodies pass through as typed outcomes, timeout is `unconfirmed` (never "failed"), retried with the same `control_id`.
5. UI: button only on delegations/lanes rows in `queued` or `active`; confirm dialog states the effect ("Releases Director capacity. Does not stop the child work.") and shows `correlation_id` and slot; after click shows outcome (`released`, `queue_cancelled`, `noop_already_terminal`, `state_changed`, `unconfirmed`) with receipt id; snapshot refresh invalidates the SWR cache. View, polling and refresh never act.
6. Control hidden unless snapshot reports the Director advertises `capacity.cancel`; never shown for the Director's own `read-only`-only deployments.
7. Tests: route (success, 409, 404, 401, timeout/unconfirmed, replay with same `control_id`), proxy signature, UI states, "no write on load/poll".
8. `CLAUDE.md` amended: the two-command rule is unchanged; new paragraph names the Director cancel control as an operator-click, direct-HTTP, Director-owned write with its route. Director page header note changed from "cannot change it" to "reads state; the only action is Cancel/Release".
9. Done = pushed to main, Deploy Web/API run green, served on `https://holocene.delo.sh`, and the stale DNET-4 lease cancelled from the UI as the first real use (receipt shows the operator).

### 5.3 Bloodbank schema story: NOT chosen
Only if Jarad overrides the transport: `bloodbank.cmd.portfolio.work.cancel` (or `...lease.cancel`) schema with `COMMAND_ACTIONS`/entity allowlist check, portfolio-invariant fixtures, PubAck-based publish path, a Director durable consumer on `BLOODBANK_COMMANDS`, a reply/outcome event, Holocene CLAUDE.md "third command" amendment, independent review per BB-67. Roughly three times the work of 5.1 + 5.2 for no added capability.

## 6. Decisions for Jarad

1. **Verb set for v1.** Recommend: `cancel` only. `approve` and `escalate` have no object to act on and stay DEFERRED until the Director owns an approvable/escalatable state. (Alternative: ship nothing until all three exist; rejected, the first real control is also the test for the contract.)
2. **Waive/amend the holds for this narrow path.** Recommend yes, narrowly: the DNET-4 agent-runtime holds do not apply (scheduler and API do not depend on them), and the Director owner amends the read contract, `holocene_delohq.writes` and Story 3.2 gate to allow exactly `capacity.cancel`. Without this approval the Director story cannot start, because the current contracts say Holocene "must not ask for the flag".
3. **Transport.** Recommend direct HTTP (section 4). Confirm because overriding it adds a Bloodbank schema story and a Director command consumer.

(Housekeeping, not a decision: the stale DNET-4 lease holds 1 of 3 slots. Recommend leaving it as the first live test of the cancel control rather than releasing it by CLI now.)

## 7. First unblocked step today

Director side, no policy hold applies because behaviour is unchanged and the flag stays off: in `delonet-company`, file the DNET story from 5.1 with this section 3 as the draft `director-control-v1`, and land items 3, 4 and 6 (actor-capable `release()`, error mapping, and the missing tests, including `lease.released`/`queue.cancelled` receipt assertions and an `enable_mutations=True` API test). Nothing on the Holocene side should be built until the Director owner reviews the contract and decision 2 is given; the read contract currently forbids it.
