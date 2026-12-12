import assert from "node:assert/strict";
import { test } from "node:test";
import { approveCode } from "./approval";

test("approval sends only the code and the ephemeral Google ID token", async () => {
  let calls = 0;
  const send: typeof fetch = async (input, init) => {
    calls++;
    assert.equal(input, "/api/auto-enrollment/approve");
    assert.equal(init?.method, "POST");
    assert.equal(init?.cache, "no-store");
    assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer synthetic-id-token");
    assert.deepEqual(JSON.parse(String(init?.body)), { code: "01234567" });
    return Response.json({ status: "approved" });
  };
  assert.equal(await approveCode("01234567", "synthetic-id-token", send), "approved");
  assert.equal(calls, 1);
  assert.equal(await approveCode("123", "synthetic-id-token", send), "invalid");
  assert.equal(await approveCode("01234567", "", send), "sign-in");
  assert.equal(calls, 1);
});

test("denials, ambiguous replies, redirects and network errors never report approval", async () => {
  for (const [status, expected] of [[400, "invalid"], [409, "invalid"], [401, "sign-in"], [403, "sign-in"], [429, "rate-limit"], [503, "unavailable"], [404, "unavailable"], [302, "unavailable"]] as const) {
    assert.equal(await approveCode("01234567", "synthetic-id-token", async () => new Response(null, { status })), expected);
  }
  assert.equal(await approveCode("01234567", "synthetic-id-token", async () => Response.json({ status: "pending" })), "unavailable");
  assert.equal(await approveCode("01234567", "synthetic-id-token", async () => new Response("oops")), "unavailable");
  assert.equal(await approveCode("01234567", "synthetic-id-token", async () => { throw new Error("offline"); }), "unavailable");
});
