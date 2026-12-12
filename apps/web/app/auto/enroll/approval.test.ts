import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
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

test("a stalled HTTP response body is aborted and remains unconfirmed, without retry", { timeout: 5000 }, async () => {
  let requests = 0;
  let disconnected = false;
  const server = createServer((_req, res) => {
    requests++;
    res.on("close", () => { disconnected = true; });
    res.writeHead(200, { "content-type": "application/json" });
    res.write('{"status":');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send: typeof fetch = (input, init) => fetch(new URL(String(input), base), init);
  try {
    const start = Date.now();
    assert.equal(await approveCode("01234567", "synthetic-id-token", send, 300), "unavailable");
    assert.ok(Date.now() - start < 3000, "stalled body must not hang");
    assert.equal(requests, 1, "no automatic retry");
    for (let i = 0; i < 20 && !disconnected; i++) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(disconnected, true, "request aborted");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("deadline bounds a sender that never returns headers, even if it ignores abort", { timeout: 3000 }, async () => {
  let calls = 0;
  let signal: AbortSignal | null | undefined;
  const send: typeof fetch = async (_input, init) => { calls++; signal = init?.signal; return new Promise<Response>(() => {}); };
  assert.equal(await approveCode("01234567", "synthetic-id-token", send, 50), "unavailable");
  assert.equal(calls, 1);
  assert.equal(signal?.aborted, true);
});
