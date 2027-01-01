import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { createRequire } from "node:module";
import { join } from "node:path";
import { generateKeyPairSync, sign } from "node:crypto";
import { forwardPrivateRead } from "../api/operator-private-read/forward";
import { GenesisRosterContent as GenesisRoster } from "./roster";

const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
const response = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

test("actual React selection ignores a late prior-client response and back works", async () => {
  const original = globalThis.fetch; const a = deferred<Response>(), b = deferred<Response>();
  globalThis.fetch = (async (_input, init) => {
    const url = JSON.parse(String(init?.body)).path as string;
    if (url.endsWith("/roster")) return response({ clients: [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }], checked: null, fetched_at: new Date().toISOString(), overview: "unavailable", fleet_issues: [] });
    return url.includes("/a/") ? a.promise : b.promise;
  }) as typeof fetch;
  let root!: TestRenderer.ReactTestRenderer;
  try {
    const events = [
      { id: "event-a", client_id: "a", type: "event Alpha", collected_at: "2026-01-01" },
      { id: "event-b", client_id: "b", type: "event Beta", collected_at: "2026-01-01" },
      { id: "event-global", client_id: null, type: "event global", collected_at: "2026-01-01" },
    ] as import("./types").GenesisEvent[];
    await act(async () => { root = TestRenderer.create(React.createElement(GenesisRoster, { token: "fixture", events })); await flush(); });
    const labelOf = (x: TestRenderer.ReactTestInstance): string => x.children.map(c => typeof c === "string" ? c : labelOf(c)).join("");
    const button = (label: string) => root.root.findAllByType("button").find(x => labelOf(x).includes(label))!;
    await act(async () => { button("Alpha").props.onClick(); await flush(); });
    await act(async () => { button("Beta").props.onClick(); await flush(); });
    await act(async () => { b.resolve(response({ client_id: "b", fetched_at: new Date().toISOString(), parts: { chat: { state: "available", data: { messages: [{ id: "b1", role: "client", content: "Beta only", created: "2026-01-01" }] } } } })); await flush(); });
    await act(async () => { a.resolve(response({ client_id: "a", fetched_at: new Date().toISOString(), parts: { chat: { state: "available", data: { messages: [{ id: "a1", role: "client", content: "Alpha only", created: "2026-01-01" }] } } } })); await flush(); });
    assert.match(JSON.stringify(root.toJSON()), /Beta only/); assert.doesNotMatch(JSON.stringify(root.toJSON()), /Alpha only/);
    assert.match(JSON.stringify(root.toJSON()), /event Beta/); assert.doesNotMatch(JSON.stringify(root.toJSON()), /event Alpha|event global/);
    await act(async () => { button("Back to clients").props.onClick(); await flush(); });
    assert.doesNotMatch(JSON.stringify(root.toJSON()), /Beta only/);
  } finally { if (root) await act(async () => root.unmount()); globalThis.fetch = original; }
});

test("selection and Back move focus to visible controls and restore the selected client", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (_input, init) => String(JSON.parse(String(init?.body)).path).endsWith("/roster")
    ? response({ clients: [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }], fetched_at: new Date().toISOString(), overview: "unavailable", fleet_issues: [] })
    : response({ client_id: "a", fetched_at: new Date().toISOString(), parts: {} })) as typeof fetch;
  const focused: string[] = [];
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => {
      root = TestRenderer.create(React.createElement(GenesisRoster, { token: "fixture" }), { createNodeMock: element => {
        const child = element.props.children;
        const id = element.type === "input" ? "search" : element.type === "button" && child === "Back to clients" ? "back" : element.type === "button" && Array.isArray(child) && child[0]?.props?.children === "Alpha" ? "alpha" : "other";
        return { focus: () => focused.push(id) };
      } });
      await flush();
    });
    const label = (x: TestRenderer.ReactTestInstance): string => x.children.map(c => typeof c === "string" ? c : label(c)).join("");
    const button = (name: string) => root.root.findAllByType("button").find(x => label(x).includes(name))!;
    await act(async () => { button("Alpha").props.onClick(); await flush(); });
    assert.equal(focused.at(-1), "back");
    await act(async () => { button("Back to clients").props.onClick(); await flush(); });
    assert.equal(focused.at(-1), "alpha");
    await act(async () => { button("Alpha").props.onClick(); await flush(); });
    await act(async () => { root.root.findByType("input").props.onChange({ target: { value: "Beta" } }); await flush(); });
    await act(async () => { button("Back to clients").props.onClick(); await flush(); });
    assert.equal(focused.at(-1), "search");
  } finally { if (root) await act(async () => root.unmount()); globalThis.fetch = original; }
});

test("private read uses literal colon client IDs and only the bridge", async () => {
  const original = globalThis.fetch; const paths: string[] = [];
  globalThis.fetch = (async (input, init) => {
    assert.equal(String(input), "/api/operator-private-read"); assert.equal(init?.method, "POST");
    assert.equal((init?.headers as Record<string, string>).authorization, "Bearer fixture");
    const path = String(JSON.parse(String(init?.body)).path); paths.push(path);
    return path.endsWith("/roster") ? response({ clients: [{ id: "bot:alpha", name: "Alpha" }], fetched_at: new Date().toISOString(), overview: "unavailable", fleet_issues: [] }) : response({ client_id: "bot:alpha", fetched_at: new Date().toISOString(), parts: {} });
  }) as typeof fetch;
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { root = TestRenderer.create(React.createElement(GenesisRoster, { token: "fixture" })); await flush(); });
    const label = (x: TestRenderer.ReactTestInstance): string => x.children.map(c => typeof c === "string" ? c : label(c)).join("");
    await act(async () => { root.root.findAllByType("button").find(x => label(x).includes("Alpha"))!.props.onClick(); await flush(); });
    assert.deepEqual(paths, ["/api/modules/genesis/roster", "/api/modules/genesis/clients/bot:alpha/context"]);
  } finally { if (root) await act(async () => root.unmount()); globalThis.fetch = original; }
});

test("owner inventory refusal survives real route and forwarder into rendered roster classification", async () => {
  const requireApi = createRequire(join(process.cwd(), "../api/package.json"));
  const { default: Fastify } = requireApi("fastify");
  const { registerGenesisRoutes } = requireApi("./src/genesis-routes.ts");
  const { registerHttpPolicy } = requireApi("./src/http-policy.ts");
  const { EventCollector } = requireApi("./src/event-collector.ts");
  const { EventStore } = requireApi("./src/event-store.ts");
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = { ...pair.publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256", use: "sig" };
  const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${enc({ alg: "RS256", kid: "fixture" })}.${enc({ iss: "https://accounts.google.com", aud: "fixture-audience", exp: now + 300, iat: now, email: "operator@example.test", email_verified: true })}`;
  const token = `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), pair.privateKey).toString("base64url")}`;
  const origin = "https://operator.example";
  const envKeys = ["HOLOCENE_AUTO_OPERATOR_ORIGIN", "HOLOCENE_AUTO_GOOGLE_AUDIENCE", "HOLOCENE_AUTO_OPERATOR_EMAIL", "HOLOCENE_API_INTERNAL_URL"] as const;
  const oldEnv = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
  Object.assign(process.env, { HOLOCENE_AUTO_OPERATOR_ORIGIN: origin, HOLOCENE_AUTO_GOOGLE_AUDIENCE: "fixture-audience", HOLOCENE_AUTO_OPERATOR_EMAIL: "operator@example.test", HOLOCENE_API_INTERNAL_URL: "http://fixture.invalid" });
  const oldFetch = globalThis.fetch;
  try {
    for (const mode of [401, 403, 500, "network", "oversized", "stalled"] as const) {
      const app = Fastify(); registerHttpPolicy(app);
      let secretReads = 0; const calls: string[] = []; let routeStatus = 0; let bridgeStatus = 0; let bridgeBody = ""; let cancelled = false;
      registerGenesisRoutes(app, new EventCollector(new EventStore(":memory:")), {
        operatorAuth: { origin, auth: { audience: "fixture-audience", operators: ["operator@example.test"], keys: async () => ({ keys: [key] }) } },
        baseUrl: "https://fixture.invalid", passiveTimeoutMs: 50, secrets: async () => { secretReads++; return "fixture-secret"; },
        http: async (input: RequestInfo | URL) => {
          const path = new URL(String(input)).pathname; calls.push(path);
          if (path === "/api/operator/overview") return response({ checked: null, clients: [] });
          if (mode === "network") throw new Error("synthetic private failure");
          if (mode === "oversized") return new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(1024 * 1024)); c.enqueue(new TextEncoder().encode("synthetic private failure")); }, cancel() { cancelled = true; } }));
          if (mode === "stalled") return new Response(new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } }));
          return Response.json({ error: "synthetic private failure" }, { status: mode });
        },
      });
      globalThis.fetch = (async (input, init) => {
        if (String(input) === "/api/operator-private-read") {
          const h = new Headers(init?.headers); h.set("origin", origin);
          const result = await forwardPrivateRead(new Request(`${origin}/api/operator-private-read`, { ...init, headers: h }));
          bridgeStatus = result.status; bridgeBody = await result.clone().text(); return result;
        }
        assert.equal(String(input), "http://fixture.invalid/api/modules/genesis/roster");
        const h = new Headers(init?.headers);
        const result = await app.inject({ method: "GET", url: "/api/modules/genesis/roster", headers: { origin: h.get("origin")!, authorization: h.get("authorization")! } });
        routeStatus = result.statusCode;
        return new Response(result.body, { status: result.statusCode, headers: { "content-type": "application/json" } });
      }) as typeof fetch;
      let root!: TestRenderer.ReactTestRenderer;
      try {
        await act(async () => { root = TestRenderer.create(React.createElement(GenesisRoster, { token })); });
        // Wait for the rendered refusal, not for a fixed time: a busy runner needs more than one tick.
        for (let i = 0; i < 500 && !/Roster un/.test(JSON.stringify(root.toJSON())); i++) await act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 10)); });
        const body = JSON.stringify(root.toJSON());
        const authorizedFailure = mode === 401 || mode === 403;
        assert.equal(routeStatus, authorizedFailure ? 403 : 502);
        assert.equal(bridgeStatus, authorizedFailure ? 403 : 503);
        const label = (node: TestRenderer.ReactTestInstance): string => node.children.map(c => typeof c === "string" ? c : label(c)).join("");
        const rendered = root.root.findAllByType("p").map(label).join("\n");
        assert.match(rendered, authorizedFailure ? /Roster unauthorized/ : /Roster unavailable/);
        assert.doesNotMatch(body + bridgeBody, /synthetic private failure|fixture-secret/);
        assert.ok(secretReads > 0); assert.ok(calls.includes("/api/operator/clients"));
        assert.ok(calls.every(path => ["/api/operator/clients", "/api/operator/overview"].includes(path)));
        if (mode === 401) assert.equal(calls.filter(path => path === "/api/operator/clients").length, 2);
        if (mode === "oversized" || mode === "stalled") assert.equal(cancelled, true);
      } finally { if (root) await act(async () => root.unmount()); await app.close(); }
    }
  } finally {
    globalThis.fetch = oldFetch;
    for (const k of envKeys) { if (oldEnv[k] === undefined) delete process.env[k]; else process.env[k] = oldEnv[k]; }
  }
});

test("projected conversational roles render while operator notes remain excluded", async () => {
  const requireApi = createRequire(join(process.cwd(), "../api/package.json"));
  const { projectDetailPart } = requireApi("./src/genesis-passive-detail.ts");
  const row = (role: string, content: string) => ({ id: role, role, content, created: "2026-01-01T00:00:00Z" });
  const chat = projectDetailPart("chat", { messages: [row("client", "client says hello"), row("assistant", "assistant replies"), row("note", "fixture-private-note")] });
  const original = globalThis.fetch;
  globalThis.fetch = (async (_input, init) => String(JSON.parse(String(init?.body)).path).endsWith("/roster")
    ? response({ clients: [{ id: "a", name: "Alpha" }], checked: null, fetched_at: new Date().toISOString(), overview: "unavailable", fleet_issues: [] })
    : response({ client_id: "a", fetched_at: new Date().toISOString(), parts: { chat: { state: "available", data: chat } } })) as typeof fetch;
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { root = TestRenderer.create(React.createElement(GenesisRoster, { token: "fixture" })); await flush(); });
    const label = (x: TestRenderer.ReactTestInstance): string => x.children.map(c => typeof c === "string" ? c : label(c)).join("");
    await act(async () => { root.root.findAllByType("button").find(x => label(x).includes("Alpha"))!.props.onClick(); await flush(); });
    const rendered = JSON.stringify(root.toJSON());
    assert.match(rendered, /client says hello/); assert.match(rendered, /assistant replies/);
    assert.doesNotMatch(rendered, /fixture-private-note/);
  } finally { if (root) await act(async () => root.unmount()); globalThis.fetch = original; }
});

test("context failures offer a safe retry and reject mismatched identity", async () => {
  const original = globalThis.fetch; let reads = 0;
  globalThis.fetch = (async (_input, init) => {
    if (String(JSON.parse(String(init?.body)).path).endsWith("/roster")) return response({ clients: [{ id: "a", name: "Alpha" }], checked: null, fetched_at: new Date().toISOString(), overview: "unavailable", fleet_issues: [] });
    reads++;
    if (reads === 1) return response({ client_id: "other", parts: {} });
    return response({ client_id: "a", fetched_at: new Date().toISOString(), parts: { chat: { state: "available", data: { messages: [] } } } });
  }) as typeof fetch;
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { root = TestRenderer.create(React.createElement(GenesisRoster, { token: "fixture" })); await flush(); });
    const label = (x: TestRenderer.ReactTestInstance): string => x.children.map(c => typeof c === "string" ? c : label(c)).join("");
    const button = (s: string) => root.root.findAllByType("button").find(x => label(x).includes(s))!;
    await act(async () => { button("Alpha").props.onClick(); await flush(); });
    assert.match(JSON.stringify(root.toJSON()), /invalid response/);
    await act(async () => { button("Refresh context").props.onClick(); await flush(); });
    assert.ok(root.root.findAllByType("p").some(p => label(p) === "No chat recorded.")); assert.equal(reads, 2);
  } finally { if (root) await act(async () => root.unmount()); globalThis.fetch = original; }
});
