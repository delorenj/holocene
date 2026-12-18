import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { MiniApp } from "./mini-client";

const tree = {
  root: { id: "ceo", displayName: "Chief", title: "CEO", children: [{ id: "dept", displayName: "Engineering", order: 1, children: [{ id: "worker", displayName: "Worker", status: "idle", agentRef: { repo: "example" } }] }] },
  company: { name: "Example" }, totals: { agents: 1, working: 0, idle: 1, needsAttention: 0, unknown: 0 }
};

test("browser Mini fetches the org, renders it and uses direct fleet actions", async () => {
  const oldFetch = globalThis.fetch;
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    if (String(url) === "/api/modules/org/tree") return Response.json(tree);
    return Response.json({ content: "synthetic log" });
  };
  let renderer: ReactTestRenderer | undefined;
  try {
    await act(async () => { renderer = create(<MiniApp />); });
    const root = renderer!.root;
    assert.match(JSON.stringify(renderer!.toJSON()), /Worker/);
    await act(async () => { root.findAllByType("button").find((b) => String(b.props.className ?? "").includes("hq-node-idle"))!.props.onClick(); });
    await act(async () => { root.findAllByType("button").find((b) => b.props.children === "View last 80 lines")!.props.onClick(); });
    assert.match(JSON.stringify(renderer!.toJSON()), /synthetic log/);
    assert.deepEqual(requests.map((r) => r.url), ["/api/modules/org/tree", "/api/modules/hermes-fleet/agents/worker/log?lines=80"]);
    assert.equal(requests[0].init?.redirect, "manual");
    assert.equal(requests[1].init?.redirect, "manual");
  } finally {
    if (renderer) await act(async () => renderer!.unmount());
    globalThis.fetch = oldFetch;
  }
});

test("expired Google session produces the sign-in state", async () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 401 });
  let renderer: ReactTestRenderer | undefined;
  try {
    await act(async () => { renderer = create(<MiniApp />); });
    assert.match(JSON.stringify(renderer!.toJSON()), /Google sign-in expired/);
  } finally {
    if (renderer) await act(async () => renderer!.unmount());
    globalThis.fetch = oldFetch;
  }
});
