import assert from "node:assert/strict";
import { test } from "node:test";
import { webcrypto } from "node:crypto";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import Script from "next/script";
import { EnrollmentApp } from "./enrollment-app";

test("initial approval surface exposes a labeled numeric code and explicit action", () => {
  const html = renderToStaticMarkup(React.createElement(EnrollmentApp, { clientId: "synthetic-client" }));
  assert.match(html, /Approve an installation/);
  assert.match(html, /for="enrollment-code"/);
  assert.match(html, /inputMode="numeric"/i);
  assert.match(html, /Continue/);
  assert.doesNotMatch(html, /Approval sent/);
});

test("mounted GIS buttons reject callbacks from prior attempts and after unmount", async () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const previousFetch = globalThis.fetch;
  type Reply = { credential?: string; state?: string };
  const callbacks: Array<(response: Reply) => Promise<void> | void> = [];
  const buttonStates: Array<string | undefined> = [];
  const stored: string[] = [];
  const requests: string[] = [];
  const google = { accounts: { id: {
    initialize: ({ callback }: { callback: (response: Reply) => Promise<void> | void }) => { callbacks.push(callback); },
    renderButton: (_element: unknown, options: { state?: string }) => { buttonStates.push(options.state); }
  } } };
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    google, crypto: webcrypto, localStorage: { getItem: () => null, setItem: (...args: string[]) => { stored.push(...args); } },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {}, removeEventListener() {}, location: { href: "http://localhost/auto/enroll" }
  } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: {
    documentElement: { dataset: {} },
    createElement: () => ({ addEventListener() {}, setAttribute() {} }),
    body: { appendChild() {} }
  } });
  globalThis.fetch = async (_url, init) => { requests.push(String(init?.body)); return Response.json({ status: "approved" }); };
  let renderer: ReactTestRenderer | undefined;
  try {
    await act(async () => { renderer = create(<EnrollmentApp clientId="synthetic-client" />, { createNodeMock: () => ({ replaceChildren() {} }) }); });
    const root = () => renderer!.root;
    const enter = async (code: string) => {
      await act(async () => { root().findByProps({ id: "enrollment-code" }).props.onChange({ target: { value: code } }); });
      await act(async () => { root().findByType("form").props.onSubmit({ preventDefault() {} }); });
    };
    await enter("11111111");
    await act(async () => { root().findByType(Script).props.onReady(); });
    assert.equal(buttonStates.length, 1);
    const firstCallback = callbacks.at(-1)!;
    const firstState = buttonStates[0];
    await act(async () => { root().findByProps({ children: "Change code" }).props.onClick(); });
    await act(async () => { await firstCallback({ credential: "synthetic", state: firstState }); });
    assert.deepEqual(requests, [], "Change code invalidates the old attempt immediately");
    await enter("22222222");
    const latestCallback = callbacks.at(-1)!;
    assert.equal(callbacks.length, 1, "GIS must not be reinitialized for each code");
    const secondState = buttonStates.at(-1);
    await act(async () => { await latestCallback({ credential: "synthetic", state: firstState }); });
    assert.deepEqual(requests, [], "old Google popup must not approve the replacement code");
    await act(async () => { await firstCallback({ credential: "synthetic", state: firstState }); });
    await act(async () => { await latestCallback({ credential: "synthetic" }); });
    await act(async () => { await latestCallback({ credential: "synthetic", state: "mismatch" }); });
    assert.deepEqual(requests, []);
    assert.ok(firstState && secondState && firstState !== secondState, "button states must be unique and present");
    await act(async () => { await latestCallback({ credential: "synthetic", state: secondState }); });
    assert.deepEqual(requests, ['{"code":"22222222"}']);
    await act(async () => { root().findByProps({ children: "Approve another installation" }).props.onClick(); });
    await enter("33333333");
    const unmountedCallback = callbacks.at(-1)!;
    const unmountedState = buttonStates.at(-1);
    await act(async () => { renderer!.unmount(); });
    renderer = undefined;
    await act(async () => { await unmountedCallback({ credential: "synthetic", state: unmountedState }); });
    assert.deepEqual(requests, ['{"code":"22222222"}']);
    assert.deepEqual(stored, [], "approval attempt and identity are not persisted in localStorage");
  } finally {
    if (renderer) await act(async () => { renderer!.unmount(); });
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow); else Reflect.deleteProperty(globalThis, "window");
    if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument); else Reflect.deleteProperty(globalThis, "document");
    globalThis.fetch = previousFetch;
  }
});
