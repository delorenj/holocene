import { test } from "node:test";
import assert from "node:assert/strict";
import { postWrite, REGISTRY_PATHS } from "./write-client";

const response = (body: string, status: number) => (async () => new Response(body, { status })) as typeof fetch;

test("a module body is ok, a coded problem is a refusal kept whole, anything else is unknown", async () => {
  assert.deepEqual(await postWrite("/", {}, response('{"rev":8}', 201)), { kind: "ok", status: 201, body: { rev: 8 } });
  const problem = { type: "urn:x", code: "HUB_REGISTRY_CONFLICT", reason: "stale", exit: 1, rev: 9 };
  assert.deepEqual(await postWrite("/", {}, response(JSON.stringify(problem), 409)), { kind: "refused", problem });
  for (const fetcher of [
    response('{"code":"MDH_UNKNOWN","detail":"the write may have applied"}', 504),
    response("Internal Server Error", 500),
    response('{"no":"code"}', 502),
    response("[1]", 200),
    (async () => {
      throw new Error("offline");
    }) as typeof fetch,
  ])
    assert.equal((await postWrite("/", {}, fetcher)).kind, "unknown");
});

test("a write is one JSON POST to the module path", async () => {
  const seen: [string, RequestInit | undefined][] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push([String(input), init]);
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  await postWrite(REGISTRY_PATHS.retire("res-a b"), { if_rev: 3 }, fetcher);
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], "/api/modules/mobile-deploy-hub/registry/resources/res-a%20b/retire");
  assert.equal(seen[0][1]?.method, "POST");
  assert.equal(seen[0][1]?.body, '{"if_rev":3}');
  assert.equal(REGISTRY_PATHS.register, "/api/modules/mobile-deploy-hub/registry/resources");
  assert.equal(REGISTRY_PATHS.edit("s26"), "/api/modules/mobile-deploy-hub/registry/resources/s26");
});
