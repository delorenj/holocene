import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });

test("selected empty event window shows stale after a stream frame then stream and poll failure", async () => {
  const original = { fetch: globalThis.fetch, window: globalThis.window, document: globalThis.document, EventSource: globalThis.EventSource, React: (globalThis as { React?: typeof React }).React };
  const oldClientId = process.env.NEXT_PUBLIC_HOLOCENE_AUTO_GOOGLE_AUDIENCE;
  process.env.NEXT_PUBLIC_HOLOCENE_AUTO_GOOGLE_AUDIENCE = "fixture-audience";
  let callback: (value: { credential: string; state: string }) => void = () => {};
  let rejectPoll!: (err: Error) => void;
  let source!: FakeSource;
  class FakeSource {
    listeners = new Map<string, EventListener>();
    constructor(_url: string) { source = this; }
    addEventListener(name: string, listener: EventListener) { this.listeners.set(name, listener); }
    removeEventListener(name: string) { this.listeners.delete(name); }
    close() {}
    emit(name: string, data = "") { this.listeners.get(name)?.({ data } as MessageEvent); }
  }
  Object.assign(globalThis, {
    window: { google: { accounts: { id: { initialize: (x: { callback: typeof callback }) => { callback = x.callback; }, renderButton: (_: unknown, x: { state: string }) => { queueMicrotask(() => callback({ credential: "fixture", state: x.state })); } } } }, localStorage: { getItem: () => null, setItem: () => {} }, location: { pathname: "/genesis", search: "" }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) },
    document: { hidden: false, documentElement: { dataset: {} } }, EventSource: FakeSource, React,
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input) === "/api/operator-private-read" ? String(JSON.parse(String(init?.body)).path) : String(input);
      if (url.endsWith("/overview")) return new Promise<Response>((_, reject) => { rejectPoll = reject; });
      if (url.endsWith("/roster")) return json({ clients: [{ id: "a", name: "Alpha" }], fetched_at: new Date().toISOString(), overview: "unavailable", fleet_issues: [] });
      if (url.endsWith("/context")) return json({ client_id: "a", fetched_at: new Date().toISOString(), parts: {} });
      throw new Error("unexpected fixture URL");
    },
  });
  const oldCss = require.extensions[".css"];
  require.extensions[".css"] = () => {};
  const { GenesisApp } = require("./genesis-app") as typeof import("./genesis-app");
  let root!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { root = TestRenderer.create(React.createElement(GenesisApp), { createNodeMock: () => ({ focus() {}, replaceChildren() {} }) }); await flush(); });
    const frame = { generated_at: new Date().toISOString(), cursor: 1, source: { state: "live", catchingUp: false, lastEventAt: null, error: null }, timeline: [], approvals: [], alerts: [], needs_you: { approvals: [], alerts: [] }, counts: { events: 0, by_type: {}, pending: 0, lapsed: 0, unacknowledged: 0 } };
    await act(async () => { source.emit("overview", JSON.stringify(frame)); await flush(); });
    const text = (node: TestRenderer.ReactTestInstance): string => node.children.map(c => typeof c === "string" ? c : text(c)).join("");
    await act(async () => { root.root.findAllByType("button").find(b => text(b).includes("Alpha"))!.props.onClick(); await flush(); });
    assert.ok(root.root.findAllByType("p").some(p => /snapshot fresh/.test(text(p))));
    await act(async () => { source.emit("error"); rejectPoll(new Error("offline")); await flush(); });
    const content = root.root.findAllByType("p").map(text).join("\n");
    assert.match(content, /Collector at snapshot: live/);
    assert.match(content, /snapshot stale/);
    assert.match(content, /stream reconnecting/);
    assert.match(content, /poll error/);
    assert.match(content, /No attributed events in this window/);
  } finally {
    if (root) await act(async () => root.unmount());
    if (oldCss) require.extensions[".css"] = oldCss; else delete require.extensions[".css"];
    Object.assign(globalThis, original);
    if (oldClientId === undefined) delete process.env.NEXT_PUBLIC_HOLOCENE_AUTO_GOOGLE_AUDIENCE; else process.env.NEXT_PUBLIC_HOLOCENE_AUTO_GOOGLE_AUDIENCE = oldClientId;
  }
});
