import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { CandybarRow } from "./types";

// tsx uses the repo's preserved JSX setting; exercise the real component rather than a rendering double.
(globalThis as typeof globalThis & { React: typeof React }).React = React;
const { DefinitionEditor } = createRequire(import.meta.url)("./definition-editor.tsx") as typeof import("./definition-editor");
const execution = { runner: { kind: "exec", argv: ["/usr/bin/true"] } };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const deferred = () => {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((r) => { resolve = r; });
  return { promise, resolve };
};
let ordinal = 0;
async function rig(t: TestContext, register = false) {
  const row = { id: `definition-${++ordinal}`, name: "proof-job", tags: [], schedule: "0 9 * * *", timezone: "UTC", enabled: false, archived: false } as unknown as CandybarRow;
  const originalFetch = globalThis.fetch;
  const writes: { method: string; body: Record<string, unknown> }[] = [];
  const queue: ReturnType<typeof deferred>[] = [];
  let reloads = 0;
  globalThis.fetch = async (url, init) => {
    if (init?.method === "GET") return response(String(url).endsWith("/runner") ? execution : row);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    writes.push({ method: init?.method ?? "GET", body });
    const gate = queue.shift();
    const result = gate ? await gate.promise : response({ ok: true, candybar: row }, register ? 201 : 200);
    if (result.ok) Object.assign(row, body);
    return result;
  };
  let component: ReactTestRenderer;
  const mount = async () => { await act(async () => { component = create(React.createElement(DefinitionEditor, { row: register ? undefined : { ...row }, onChanged: () => { reloads++; } })); }); };
  await mount();
  const trigger = () => component.root.findByProps({ className: "cb-definition-trigger" });
  const input = () => component.root.findAllByType("input");
  const form = () => component.root.findByType("form");
  const text = () => JSON.stringify(component.toJSON());
  const change = async (index: number, value: string) => { await act(async () => input()[index].props.onChange({ target: { value } })); };
  const open = async () => { await act(async () => trigger().props.onClick()); };
  const submit = () => form().props.onSubmit({ preventDefault() {} }) as Promise<void>;
  const unmount = async () => { await act(async () => component.unmount()); };
  t.after(async () => { await unmount(); globalThis.fetch = originalFetch; });
  return { row, writes, queue, mount, unmount, open, input, form, text, change, submit, reloads: () => reloads, component: () => component };
}

test("pending PATCH survives collapse/filter remount and serializes the next edit", async (t) => {
  const r = await rig(t);
  await r.open(); await r.change(0, "15 9 * * *");
  const gate = deferred(); r.queue.push(gate);
  let first!: Promise<void>;
  await act(async () => { first = r.submit(); });
  await r.unmount(); await r.mount(); await r.open();
  assert.equal(r.input()[0].props.value, "15 9 * * *");
  assert.equal(r.input()[0].props.disabled, true);
  await r.change(0, "30 9 * * *");
  await act(async () => r.submit());
  assert.equal(r.writes.length, 1, "no overlapping PATCH after remount");
  assert.doesNotMatch(r.text(), /Definition saved/);
  await act(async () => { gate.resolve(response({ ok: true, candybar: r.row })); await first; });
  assert.equal(r.row.schedule, "15 9 * * *");
  assert.equal(r.input()[0].props.value, r.row.schedule);
  assert.match(r.text(), /Definition saved/);
  await r.change(0, "30 9 * * *"); await act(async () => r.submit());
  assert.equal(r.row.schedule, "30 9 * * *");
  assert.deepEqual(r.writes.map((w) => w.body), [{ schedule: "15 9 * * *" }, { schedule: "30 9 * * *" }]);
  await act(async () => r.submit());
  assert.equal(r.writes.length, 2, "new baseline makes repeated save a no-op");
});

test("failed in-flight draft survives unmount and Edit trigger until explicit Cancel", async (t) => {
  const r = await rig(t);
  await r.open(); await r.change(0, "15 9 * * *");
  const gate = deferred(); r.queue.push(gate);
  let pending!: Promise<void>;
  await act(async () => { pending = r.submit(); });
  await r.unmount();
  await act(async () => { gate.resolve(response({ error: "unavailable" }, 503)); await pending; });
  await r.mount(); await r.open();
  assert.equal(r.input()[0].props.value, "15 9 * * *");
  assert.match(r.text(), /503.*Draft retained/);
  assert.equal(r.reloads(), 0);
  await act(async () => r.component().root.findAllByType("button").find((b) => b.children.includes("Cancel"))!.props.onClick());
  await r.open();
  assert.equal(r.input()[0].props.value, "0 9 * * *");
  assert.equal(r.writes.length, 1);
});

test("edit and registration freeze every draft control while submitting", async (t) => {
  for (const register of [false, true]) {
    await t.test(register ? "registration" : "edit", async (t) => {
      const r = await rig(t, register);
      await r.open();
      if (register) { await r.change(0, "proof-job"); await r.change(1, "15 9 * * *"); }
      else await r.change(0, "15 9 * * *");
      const gate = deferred(); r.queue.push(gate);
      let pending!: Promise<void>;
      await act(async () => { pending = r.submit(); });
      await r.unmount(); await r.mount(); await r.open();
      const controls = r.component().root.findAll((n) => ["input", "select", "textarea"].includes(String(n.type)));
      for (const control of controls) assert.equal(control.props.disabled, true);
      await r.change(0, register ? "new-unsaved-job" : "30 9 * * *");
      await act(async () => r.component().root.findByType("select").props.onChange({ target: { value: "systemd" } }));
      await act(async () => r.component().root.findByType("textarea").props.onChange({ target: { value: "changed" } }));
      await act(async () => r.submit());
      assert.equal(r.writes.length, 1);
      assert.equal(r.input()[0].props.value, register ? "proof-job" : "15 9 * * *");
      await act(async () => { gate.resolve(response({ ok: true, candybar: r.row }, register ? 201 : 200)); await pending; });
      assert.equal(r.reloads(), 1);
      if (register) {
        assert.equal(r.component().root.findAllByType("form").length, 0);
        assert.match(r.text(), /Registered paused/);
        assert.equal(r.writes[0].body.name, "proof-job");
        assert.equal(r.writes[0].body.enabled, false);
      } else {
        assert.equal(r.input()[0].props.value, r.row.schedule);
        assert.match(r.text(), /Definition saved/);
      }
    });
  }
});

test("an old failed read cannot replace a reopened editor's successful current read", async (t) => {
  const r = await rig(t);
  const gate = deferred();
  const normal = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = async (url, init) => init?.method === "GET" && ++reads <= 2 ? gate.promise : normal(url, init);
  let first!: Promise<void>;
  await act(async () => { first = r.component().root.findByProps({ className: "cb-definition-trigger" }).props.onClick(); });
  assert.match(r.text(), /Reading current runner/);
  assert.equal(r.component().root.findByProps({ type: "submit" }).props.disabled, true);
  await act(async () => r.component().root.findAllByType("button").find((b) => b.children.includes("Cancel"))!.props.onClick());
  await r.open();
  await act(async () => { gate.resolve(response({ error: "old unavailable" }, 503)); await first; });
  assert.doesNotMatch(r.text(), /old unavailable/);
  assert.equal(r.input()[0].props.value, r.row.schedule);
  await act(async () => r.submit());
  assert.equal(r.writes.length, 0);
});

test("failed runner read leaves save unavailable and sends no replacement", async (t) => {
  const r = await rig(t);
  const normal = globalThis.fetch;
  globalThis.fetch = async (url, init) => String(url).endsWith("/runner") ? response({ error: "runner unavailable" }, 503) : normal(url, init);
  await r.open();
  assert.match(r.text(), /Cannot load.*503.*Nothing was replaced/);
  assert.equal(r.component().root.findByProps({ type: "submit" }).props.disabled, true);
  await act(async () => r.submit());
  assert.equal(r.writes.length, 0);
});

test("object-key-only edits send no network write in the actual form", async (t) => {
  const r = await rig(t); await r.open();
  await act(async () => r.component().root.findByType("textarea").props.onChange({ target: { value: '{"argv":["/usr/bin/true"],"kind":"exec"}' } }));
  await act(async () => r.submit());
  assert.equal(r.writes.length, 0);
  assert.match(r.text(), /No changes to save/);
});
