import assert from "node:assert/strict";
import { test } from "node:test";
import { operatorSignIn } from "./operator-auth";

test("abort during delayed GIS load, stale cleanup, failed render and late callbacks", async () => {
  let callback: (response: { credential?: string; state?: string }) => void = () => {};
  let state = "", children = 0, renders = 0, received = 0, errors = 0;
  let script: { onload?: () => void } = {};
  const api = { initialize(options: { callback: typeof callback }) { callback = options.callback; }, renderButton(_element: HTMLElement, options: { state: string }) { state = options.state; children++; renders++; } };
  const previousWindow = (globalThis as { window?: unknown }).window;
  const previousDocument = (globalThis as { document?: unknown }).document;
  const win: { google?: { accounts: { id: typeof api } } } = {};
  Object.assign(globalThis, { window: win, document: { createElement() { return {}; }, head: { appendChild(el: typeof script) { script = el; } } } });
  const element = { replaceChildren() { children = 0; } } as HTMLElement;
  try {
    const abort = new AbortController();
    const pending = operatorSignIn(element, "aud", () => received++, () => errors++, abort.signal);
    abort.abort(); win.google = { accounts: { id: api } }; script.onload!(); await pending;
    assert.equal(renders, 0); assert.equal(received, 0);
    const first = new AbortController(), second = new AbortController();
    const cancelA = await operatorSignIn(element, "aud", () => received++, () => errors++, first.signal);
    const stateA = state;
    await operatorSignIn(element, "aud", () => received++, () => errors++, second.signal);
    const stateB = state; assert.equal(children, 1); cancelA(); assert.equal(children, 1);
    callback({ state: stateA, credential: "stale" }); assert.equal(received, 0);
    callback({ state: stateB, credential: "fixture" }); callback({ state: stateB, credential: "replay" }); assert.equal(received, 1);
    second.abort(); assert.equal(children, 0);
    let failingState = "";
    const failing = { initialize(options: { callback: typeof callback }) { callback = options.callback; }, renderButton(_element: HTMLElement, options: { state: string }) { failingState = options.state; throw new Error("render failed"); } };
    win.google = { accounts: { id: failing } };
    await assert.rejects(operatorSignIn(element, "other", () => received++, () => errors++, new AbortController().signal));
    callback({ state: failingState, credential: "late" }); assert.equal(received, 1); assert.equal(children, 0);
    const brokenInit = { initialize() { throw new Error("initialize failed"); }, renderButton() { throw new Error("unreachable"); } };
    win.google = { accounts: { id: brokenInit } };
    await assert.rejects(operatorSignIn(element, "third", () => received++, () => errors++, new AbortController().signal));
    callback({ state: failingState, credential: "late" }); assert.equal(received, 1);
  } finally {
    if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window; else Object.assign(globalThis, { window: previousWindow });
    if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document; else Object.assign(globalThis, { document: previousDocument });
  }
});
