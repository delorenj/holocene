import assert from "node:assert/strict";
import { test } from "node:test";
import { operatorSignIn } from "./operator-auth";

test("GIS helper binds one callback to the current attempt and cancels late callbacks", async () => {
  let callback: (response: { credential?: string; state?: string }) => void = () => {};
  let state = ""; let received = ""; let errors = 0;
  const api = { initialize(options: { callback: typeof callback }) { callback = options.callback; }, renderButton(_element: HTMLElement, options: { state: string }) { state = options.state; } };
  const prior = (globalThis as { window?: unknown }).window;
  Object.assign(globalThis, { window: { google: { accounts: { id: api } } } });
  const element = { replaceChildren() {} } as HTMLElement;
  try {
    const cancel = await operatorSignIn(element, "aud", value => { received = value; }, () => { errors++; });
    callback({ state: "wrong", credential: "bad" }); assert.equal(received, "");
    callback({ state, credential: "synthetic" }); callback({ state, credential: "replayed" }); assert.equal(received, "synthetic");
    cancel();
    const cancelSecond = await operatorSignIn(element, "aud", value => { received = value; }, () => { errors++; });
    const second = state; cancelSecond(); callback({ state: second, credential: "late" }); assert.equal(received, "synthetic"); assert.equal(errors, 0);
  } finally { if (prior === undefined) delete (globalThis as { window?: unknown }).window; else Object.assign(globalThis, { window: prior }); }
});
