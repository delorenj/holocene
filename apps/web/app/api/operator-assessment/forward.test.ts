import assert from "node:assert/strict";
import { test } from "node:test";
import { forwardAssessment } from "./forward";
const origin = "https://operator.example";
const path = "/api/modules/evaluations/private/01234567-89ab-cdef-0123-456789abcdef/assessments";
const request = (p: string, o = origin) => new Request(`${origin}/api/operator-assessment`, { method: "POST", headers: { origin: o, authorization: "Bearer fixture", "content-type": "application/json" }, body: JSON.stringify({ path: p, assessment: { verdict: "valid" } }) });
test("assessment proxy rejects foreign origins and paths before forwarding", async () => { const env = { ...process.env }; const old = globalThis.fetch; let calls = 0; Object.assign(process.env, { HOLOCENE_AUTO_OPERATOR_ORIGIN: origin, HOLOCENE_AUTO_GOOGLE_AUDIENCE: "fixture", HOLOCENE_AUTO_OPERATOR_EMAIL: "fixture" }); globalThis.fetch = (async () => { calls++; return Response.json({ published: false }); }) as typeof fetch; try { assert.equal((await forwardAssessment(request(path, "https://bad.example"))).status, 403); assert.equal((await forwardAssessment(request(path + "?x"))).status, 400); assert.equal(calls, 0); const result = await forwardAssessment(request(path)); assert.equal(result.status, 200); assert.match(result.headers.get("cache-control") ?? "", /no-store/); assert.equal(calls, 1); } finally { process.env = env; globalThis.fetch = old; } });

test("the page can tell a final refusal from an outage", async () => {
  const env = { ...process.env }, old = globalThis.fetch;
  Object.assign(process.env, { HOLOCENE_AUTO_OPERATOR_ORIGIN: origin, HOLOCENE_AUTO_GOOGLE_AUDIENCE: "fixture", HOLOCENE_AUTO_OPERATOR_EMAIL: "fixture" });
  try {
    for (const [status, seen] of [[400, 400], [403, 403], [404, 404], [409, 409], [500, 503], [502, 503]]) {
      globalThis.fetch = (async () => Response.json({ error: "private" }, { status })) as typeof fetch;
      const result = await forwardAssessment(request(path));
      assert.equal(result.status, seen); assert.doesNotMatch(await result.text(), /private/);
    }
  } finally { process.env = env; globalThis.fetch = old; }
});
