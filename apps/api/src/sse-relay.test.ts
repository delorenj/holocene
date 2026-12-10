import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { mock, test } from "node:test";
import Fastify from "fastify";
import { createSseRelay, PING_FRAME, readErrorPrefix, withPings, type RelayFetch, type RelayOptions } from "./sse-relay.js";
import { registerCandybarRoutes } from "./candybar.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const hubError = (reason: string) => ({ status: 502, contentType: "application/problem+json", body: { code: "MDH_HUB_DOWN", reason } });
function setup(fetchImpl: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>, options: Partial<RelayOptions> = {}) {
  const app = Fastify({ forceCloseConnections: true });
  const relay = createSseRelay(app, { fetchImpl: fetchImpl as unknown as RelayFetch, upstreamKeepaliveMs: 15_000, pingFromKeepalive: true, renderError: hubError, ...options });
  app.get("/stream", (req, reply) => relay(req, reply, "http://upstream.test/stream"));
  return app;
}

test("hub translates keepalives and preserves frames, reset hooks, and relay-owned headers", async () => {
  const reset = "id: 1\nevent: reset\ndata: {}\n\n";
  const seen: string[] = [];
  const app = setup(async () => new Response(`${reset}: keepalive\n\ndata: hi\n\n`, { headers: { "x-upstream": "secret" } }), { onReset: (frame) => { seen.push(frame); throw new Error("ignored"); } });
  const res = await app.inject("/stream");
  assert.equal(res.body, `${reset}${PING_FRAME}data: hi\n\n`);
  assert.deepEqual(seen, [reset]);
  assert.equal(res.headers["content-type"], "text/event-stream; charset=utf-8");
  assert.equal(res.headers["cache-control"], "no-cache, no-transform");
  assert.equal(res.headers["x-accel-buffering"], "no");
  assert.equal(res.headers["x-upstream"], undefined);
  await app.close();
});

test("a rejecting async reset hook cannot interrupt frames or escape as an unhandled rejection", async () => {
  const frames = "event: reset\ndata: first\n\ndata: second\n\n";
  let calls = 0;
  const app = setup(async () => new Response(frames), { onReset: async () => { calls++; throw new Error("ignored"); } });
  try {
    const res = await app.inject("/stream");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(res.body, frames);
    assert.equal(calls, 1);
  } finally { await app.close(); }
});

test("reset hook follows the last SSE event field exactly", async () => {
  const frames = [
    "event: reset\nevent: update\n\n",
    "event: update\r\nevent: reset\r\n\r\n",
    "event: reset\nevent\n\n",
    "event:  reset\n\n",
    "event: reset \n\n",
    "event:reset\n\n"
  ];
  const seen: string[] = [];
  const app = setup(async () => new Response(frames.join("")), { onReset: (frame) => seen.push(frame) });
  const res = await app.inject("/stream");
  assert.equal(res.body, frames.join(""));
  assert.deepEqual(seen, [frames[1], frames[5]]);
  await app.close();
});

test("Candybar mode leaves keepalive comments intact", async () => {
  const app = setup(async () => new Response(": keepalive\n\n"), { pingFromKeepalive: false });
  assert.equal((await app.inject("/stream")).body, ": keepalive\n\n");
  await app.close();
});

test("Candybar schedule route emits id-less pings at default and injected intervals", async () => {
  for (const [pingMs, atDeadline] of [[undefined, false], [undefined, true], [30, false], [30, true]] as const) {
    mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] });
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    let pulled = false;
    const fetchImpl = (async () => new Response(new ReadableStream<Uint8Array>({
      start(c) { controller = c; }, pull() { pulled = true; }
    }))) as unknown as RelayFetch;
    const app = Fastify();
    registerCandybarRoutes(app, { fetchImpl, baseUrl: "http://candybar.test", ...(pingMs === undefined ? {} : { pingMs }) });
    try {
      const pending = app.inject("/api/modules/candybar/schedule/stream?from=2026-11-03T00%3A00%3A00Z&to=2026-11-04T00%3A00%3A00Z");
      for (let i = 0; i < 100 && !pulled; i++) await new Promise<void>((resolve) => setImmediate(resolve));
      assert.ok(pulled);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const interval = pingMs ?? 15_000;
      for (let i = 0; i < (atDeadline ? 3 : 2); i++) {
        mock.timers.tick(interval / 3);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      controller!.close();
      const res = await pending;
      assert.equal(res.body, atDeadline ? PING_FRAME : "");
    } finally { mock.timers.reset(); await app.close(); }
  }
});

test("resume prefers the header and rejects invalid IDs rather than falling back", async () => {
  const headers: Record<string, string>[] = [];
  const app = setup(async (_url, init) => { headers.push(init.headers); return new Response("ok\n\n"); });
  await app.inject({ url: "/stream?after=query-1", headers: { "last-event-id": "header_1" } });
  await app.inject("/stream?after=query-1");
  await app.inject("/stream?after=x%0D%0AInjected%3A1");
  await app.inject({ url: "/stream?after=query-1", headers: { "last-event-id": "invalid id" } });
  assert.deepEqual(headers.map((h) => h["last-event-id"]), ["header_1", "query-1", undefined, undefined]);
  await app.close();
});

test("upstream refusals are read before abort and rendered as problem JSON", async () => {
  let signal: AbortSignal | undefined;
  const app = setup(async (_url, init) => {
    signal = init.signal;
    return new Response(new ReadableStream({ pull(c) { assert.equal(signal?.aborted, false); c.enqueue(new TextEncoder().encode("no access")); c.close(); } }), { status: 403 });
  });
  const res = await app.inject("/stream");
  assert.equal(res.statusCode, 502);
  assert.match(String(res.headers["content-type"]), /^application\/problem\+json/);
  assert.deepEqual(res.json(), { code: "MDH_HUB_DOWN", reason: "HTTP 403: no access" });
  assert.equal(signal?.aborted, true);
  await app.close();
});

test("upstream refusal reasons are limited to 120 characters", async () => {
  const app = setup(async () => new Response("x".repeat(121), { status: 503 }));
  const res = await app.inject("/stream");
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().reason, `HTTP 503: ${"x".repeat(120)}`);
  await app.close();
});

test("a refused upstream that stalls its error body is answered by the deadline and cancelled (DW-31)", async () => {
  let cancelled = false;
  const app = setup(async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode("partial reason")); },
    cancel() { cancelled = true; }
  }), { status: 500 }), { errorBodyMs: 40 });
  try {
    const started = Date.now();
    const res = await app.inject("/stream");
    assert.ok(Date.now() - started < 2_000, "the stalled body must not hold the request open");
    assert.equal(res.statusCode, 502);
    assert.equal(res.json().reason, "HTTP 500: partial reason");
    assert.equal(cancelled, true);
  } finally { await app.close(); }
});

test("a refused upstream with an endless error body is read only up to its prefix cap (DW-31)", async () => {
  let pulled = 0;
  const app = setup(async () => new Response(new ReadableStream({
    pull(c) { pulled++; c.enqueue(new TextEncoder().encode("y".repeat(64 * 1024))); }
  }), { status: 503 }), { errorBodyMs: 5_000 });
  try {
    const res = await app.inject("/stream");
    assert.equal(res.statusCode, 502);
    assert.equal(res.json().reason, `HTTP 503: ${"y".repeat(120)}`);
    assert.ok(pulled <= 3, `read ${pulled} chunks of an endless body`);
  } finally { await app.close(); }
});

test("readErrorPrefix keeps multi-byte characters whole and caps bytes", async () => {
  const body = new Response("é".repeat(10)).body;
  assert.equal(await readErrorPrefix(body, 1_000, 5), "éé");
  assert.equal(await readErrorPrefix(null), "");
});

test("a viewer slower than its upstream pauses the upstream until it drains (DW-35)", async () => {
  const source = new Readable({ read() {} });
  const output = withPings(source, 60_000);
  try {
    const frame = `data: ${"z".repeat(64 * 1024)}\n\n`;
    let pushed = 0;
    while (!source.isPaused() && pushed < 16) {
      source.push(frame);
      pushed++;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.equal(source.isPaused(), true, `the upstream kept flowing into an unread viewer after ${pushed} frames`);
    assert.ok(output.writableLength + output.readableLength <= 4 * frame.length, "the viewer buffer is bounded");
    let received = "";
    output.on("data", (chunk: Buffer) => { received += chunk.toString(); });
    await sleep(20);
    assert.equal(source.isPaused(), false, "a drained viewer resumes the upstream");
    assert.equal(received, frame.repeat(pushed));
  } finally { output.destroy(); source.destroy(); }
});

test("a stalled viewer is destroyed at the silence deadline, with no ping written after end (DW-35 review)", async () => {
  const source = new Readable({ read() {} });
  let silenced = false;
  const output = withPings(source, 20, { silenceMs: 60, onSilence: () => { silenced = true; } });
  const errors: unknown[] = [];
  output.on("error", (err) => errors.push(err));
  let closed = false;
  output.on("close", () => { closed = true; });
  try {
    const frame = `data: ${"q".repeat(64 * 1024)}\n\n`;
    for (let i = 0; i < 16 && !source.isPaused(); i++) {
      source.push(frame + (i % 2 ? "data: incomplete" : ""));
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.equal(source.isPaused(), true);
    await sleep(150);
    assert.equal(silenced, true);
    assert.equal(closed, true, "the stalled viewer's stream must close at the silence deadline");
    assert.equal(source.destroyed, true);
    assert.deepEqual(errors, []);
  } finally { output.destroy(); source.destroy(); }
});

test("connection failures identify their cause", async () => {
  const app = setup(async () => { throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } }); });
  const res = await app.inject("/stream");
  assert.equal(res.statusCode, 502);
  assert.match(res.json().reason, /ECONNREFUSED/);
  await app.close();
});

test("connection timeout aborts an unresponsive fetch after ten seconds", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  let signal: AbortSignal | undefined;
  const app = setup(async (_url, init) => { signal = init.signal; return new Promise(() => {}); });
  try {
    const pending = app.inject("/stream");
    for (let i = 0; i < 100 && !signal; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    assert.ok(signal);
    mock.timers.tick(10_000);
    const res = await pending;
    assert.equal(res.statusCode, 502);
    assert.equal(res.json().reason, "timed out after 10000ms");
    assert.equal(signal.aborted, true);
  } finally { mock.timers.reset(); await app.close(); }
});

test("pings never split a frame; upstream silence ends and aborts even when pings flow", async () => {
  let signal: AbortSignal | undefined;
  const app = setup(async (_url, init) => {
    signal = init.signal;
    return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("data: partial")); } }));
  }, { upstreamKeepaliveMs: 20, pingMs: 10 });
  const res = await app.inject("/stream");
  assert.equal(res.body, "");
  assert.equal(signal?.aborted, true);
  await app.close();
  async function* frames() { yield "data: whole\n\n"; await sleep(35); yield "data: half"; await sleep(35); yield " end\n\n"; }
  let output = "";
  for await (const chunk of withPings(Readable.from(frames()), 10)) output += chunk;
  assert.match(output, /data: whole\n\n(?:event: ping\ndata: \{\}\n\n)+data: half end\n\n$/);
});

test("a successful response without a body is refused", async () => {
  const app = setup(async () => new Response(null, { status: 204 }));
  const res = await app.inject("/stream");
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().reason, "HTTP 204");
  await app.close();
});

test("the silence deadline resets on every upstream chunk", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const source = new Readable({ read() {} });
  let aborted = false;
  const output = withPings(source, 10, { silenceMs: 60, onSilence: () => { aborted = true; } });
  output.resume();
  try {
    mock.timers.tick(50);
    source.push("data: partial");
    await new Promise<void>((resolve) => setImmediate(resolve));
    mock.timers.tick(59);
    assert.equal(aborted, false);
    mock.timers.tick(1);
    assert.equal(aborted, true);
  } finally { output.destroy(); source.destroy(); mock.timers.reset(); }
});

async function assertSilentDeadline(candybar: boolean) {
  mock.timers.enable({ apis: ["setTimeout"] });
  let signal: AbortSignal | undefined;
  let pulled = false;
  let ended = false;
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    signal = init?.signal ?? undefined;
    return new Response(new ReadableStream({ pull() { pulled = true; } }));
  });
  const app = candybar ? Fastify() : setup(fetchImpl, { upstreamKeepaliveMs: 15_000 });
  if (candybar) registerCandybarRoutes(app, { fetchImpl: fetchImpl as unknown as RelayFetch, baseUrl: "http://candybar.test" });
  const path = candybar
    ? "/api/modules/candybar/schedule/stream?from=2026-11-03T00%3A00%3A00Z&to=2026-11-04T00%3A00%3A00Z"
    : "/stream";
  try {
    const pending = app.inject(path).then((response) => { ended = true; return response; });
    for (let i = 0; i < 100 && !pulled; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    assert.ok(pulled, "upstream must be connected before advancing time");
    await new Promise<void>((resolve) => setImmediate(resolve));
    const deadline = candybar ? 180_000 : 45_000;
    mock.timers.tick(deadline - 1);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(ended, false);
    assert.equal(signal?.aborted, false);
    mock.timers.tick(1);
    const res = await pending;
    assert.equal(res.statusCode, 200);
    assert.equal(ended, true);
    assert.equal(signal?.aborted, true);
  } finally { mock.timers.reset(); await app.close(); }
}

test("relay ends after exactly three upstream keepalive intervals", async () => {
  await assertSilentDeadline(false);
});

test("Candybar schedule stream ends after 180 seconds of upstream silence", async () => {
  await assertSilentDeadline(true);
});

test("viewer disconnect and app shutdown abort their own upstreams", async () => {
  const signals: AbortSignal[] = [];
  const app = setup(async (_url, init) => {
    signals.push(init.signal);
    return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("data: hi\n\n")); } }));
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const port = (app.server.address() as AddressInfo).port;
  const open = () => new Promise<ReturnType<typeof httpRequest>>((resolve) => {
    const req = httpRequest({ host: "127.0.0.1", port, path: "/stream" }, (res) => { res.once("data", () => resolve(req)); res.on("error", () => {}); });
    req.on("error", () => {}); req.end();
  });
  const first = await open();
  const second = await open();
  first.destroy();
  for (let n = 0; n < 50 && !signals[0].aborted; n++) await sleep(10);
  assert.equal(signals[0].aborted, true);
  assert.equal(signals[1].aborted, false);
  await app.close();
  assert.equal(signals[1].aborted, true);
  second.destroy();
});
