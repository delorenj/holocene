# HOLOC-112 source delivery review

## Candidate and ownership

Reviewed source candidate: `b5e282aa99fc773c45ac5cf738454b7bbe57c055`, based on `3df5af8a14763f6d862abc78f420acd7aa050b93`. Integrated candidate: `7e6275d8f488616f02635c543dae6c03b8c9a8c1`, merging current main `aaeb87b8e93f24218784eccfe8c2d9438495016b` without conflicts. Parent verified the reviewed `apps/api`, `apps/web` and `docs/operator-private-reads.md` contents are unchanged by integration. Source implementation and repairs were delegated; independent spec and quality reviewers were not the implementer.

Owned delivery: API private-read guard and scoped HTTP policy, API/web test lists, shared GIS helper, fixed Next private-read endpoint, synthetic browser harness and seam documentation. No changes to HOLOC-101/106 recovery candidates, Auto application logic, runtime secrets, OAuth, permissions or ingress.

## Independent verdicts

Initial candidate `3a220c700940f3348513e8d5b0a7a6e0697a3338` failed both reviews. Reviewers reproduced final cache directive loss, wildcard CORS on empty-ID context denials, Next automatic method responses without private cache policy, GIS load/render cancellation and stale button cleanup races, an unbounded input read, and a permissive JSON media check. Parent independently reproduced the API cache/CORS defects. Implementer repaired these with positive regressions before re-review.

Independent spec re-review: **source-spec PASS** on `b5e282aa99fc773c45ac5cf738454b7bbe57c055`; all three spec blockers closed, no new blocking spec defects. It ran the focused API suite, web helper/forwarder tests, actual headless browser -> Next -> Fastify synthetic identity check and real Next socket method/body-deadline checks.

Independent quality re-review: **source quality PASS**, no blocking actionable defects on the same candidate. It reran both workspace typechecks, focused API/web tests and independent production-helper/Fastify socket probes. Nonblocking limit: abort prevents late GIS rendering/callbacks but the returned promise need not settle promptly if the GIS script never completes. Consumers must use the required AbortSignal and not wait for that promise as an unmount barrier.

Full initial and re-review reports are preserved locally by holocene-pm at `runtime/verification/holoc-112/source-delivery/` during handback. These are evidence, not permission for reserved runtime changes.

## Actual verification

On repaired candidate, implementer reported both typechecks, 58 focused API tests, 302 full web tests and isolated browser/socket harness passed. On integrated candidate it reran all four gates successfully. Parent independently ran both workspace typechecks on reviewed source, reran the 58 focused API tests on integrated source (zero failures, cancellations or skips), and reran the browser/socket harness successfully. Existing unresolved user npm `NPM_TOKEN` interpolation warning did not fail checks.

Commands and reproducible browser dependency paths are in [the integration seam](../operator-private-reads.md). Browser execution printed:

- Next socket method denials and incomplete body deadline: PASS, no API requests.
- Encoded fixed endpoint with canonical semantic target: HTTP 404.
- Actual GIS helper callback -> browser POST -> Next -> independent API verifier -> synthetic roster: PASS; direct same-origin GET lacked Origin and was denied; literal-colon context succeeded.

`git diff --check` passed. Visual assessment classified this seam as nonvisual; no page/screen consumer was shipped and no public capture/upload was made.

## Proof boundaries and next integration

This is a reviewed source integration seam, **not authenticated live readiness**. Main has no Genesis roster/context handlers until HOLOC-101 integrates its separately owned projection. The bridge fails unavailable rather than substituting an unsigned identity or bypassing an API guard. Synthetic handler counters prove isolation at the fixture boundary, not the eventual HOLOC-101 secret-provider/Genesis transport boundary. HOLOC-101 must install the guard before secrets/upstream and independently prove minimized projections and zero denied-call side effects.

Production Google audience, exact operator and browser origin remain a reserved prerequisite with Jarad and the OAuth/runtime owners on HOLOC-106. Neither synthetic GIS nor an edge sign-in redirect proves that prerequisite. No real Genesis client data was requested, and no enrollment, client send, credential/account/permission/ingress change, public upload or spend was performed.

Source delivery authority: live HOLOC-112 correction plus standing global and owning-repo ordinary delivery policies; main push uses the existing Web/API deploy workflow. No separate deployment machinery or manual parallel restart is authorized/needed. Deployment outcome and live safe-denial checks are recorded separately after the actual run.

Decision basis: `belsky-doctrine` (one shared web operator-identity seam for reads and enrollment), Dogfood the Platform, Build LEGO Not Statues. This is the second concrete use of the existing verifier/GIS pattern, not a new shared credential system.
