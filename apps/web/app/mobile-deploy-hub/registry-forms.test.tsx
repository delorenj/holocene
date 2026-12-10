import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { act, create, type ReactTestRenderer, type ReactTestInstance } from "react-test-renderer";
import {
  EditForm,
  RegisterPanel,
  ResourceActions,
  RetireForm,
  useRegistryActions,
  type RegistryActions,
} from "./registry-forms";
import { parseStatus, type Resource } from "./board-model";
import { live, registryStatus } from "./fixtures";

const g = globalThis as Record<string, unknown>;
g.React = React;
g.IS_REACT_ACT_ENVIRONMENT = true;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function resources(doc: unknown = registryStatus): Record<string, Resource> {
  const parsed = parseStatus(doc);
  assert.ok(parsed.ok);
  return Object.fromEntries(parsed.status.registry.resources.map((r) => [r.id, r]));
}

// The board's own state holder around a form, so a rerender with a new rev / now / writable keeps pending writes.
function Harness(props: { writable?: boolean; rev: number; now: number; render: (a: RegistryActions) => React.ReactNode }) {
  const { actions, message } = useRegistryActions({ writable: props.writable ?? true, rev: props.rev, now: props.now });
  return (
    <>
      {message && <p role="status">{message}</p>}
      {props.render(actions)}
    </>
  );
}

type Call = { url: string; method: string; body: unknown };
function withFetch(t: { after: (fn: () => void) => void }, answer: (call: Call) => Response | Promise<Response>) {
  const prior = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    return answer(call);
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = prior;
  });
  return calls;
}

const text = (page: ReactTestRenderer) => JSON.stringify(page.toJSON());
const button = (page: ReactTestRenderer, label: string) =>
  page.root.findAll((n) => n.type === "button" && n.children.join("").includes(label))[0];
const field = (page: ReactTestRenderer, name: string): ReactTestInstance =>
  page.root.find((n) => (n.type === "input" || n.type === "textarea" || n.type === "select") && n.props.name === name);
const type = (page: ReactTestRenderer, name: string, value: string) => act(async () => field(page, name).props.onChange({ target: { value } }));
const submit = (page: ReactTestRenderer) => act(async () => page.root.findByType("form").props.onSubmit({ preventDefault() {} }));
const submitDisabled = (page: ReactTestRenderer) => page.root.findByProps({ type: "submit" }).props.disabled as boolean;

async function mount(element: React.ReactElement) {
  let page!: ReactTestRenderer;
  await act(async () => {
    page = create(element);
  });
  return page;
}

const discoveryAnswer = {
  source: { name: "mobile-deploy-hub/discovery", value: "live", ageSeconds: 0, down: false },
  discovery: { format: 1, host: "linux", via: "adb", note: null, devices: [{ id: "192.168.1.9:5555", model: "Pixel 9", serial: "3A1", state: "device" }] },
  predates: [],
};

test("the register form reads discovery when it opens and on Read again, never before", async (t) => {
  const calls = withFetch(t, () => json(discoveryAnswer));
  const page = await mount(<Harness rev={7} now={0} render={(a) => <RegisterPanel actions={a} />} />);
  assert.equal(calls.length, 0);
  await act(async () => button(page, "Register a resource").props.onClick());
  assert.deepEqual(calls.map((c) => c.url), ["/api/modules/mobile-deploy-hub/discovery"]);
  assert.match(text(page), /Pixel 9/);
  assert.match(text(page), /3A1/);
  assert.match(text(page), /Discovery read: /);
  await act(async () => button(page, "Read again").props.onClick());
  assert.equal(calls.length, 2);
  // Using a device prefills the register form.
  await act(async () => button(page, "Use this device").props.onClick());
  assert.deepEqual(
    ["kind", "host", "name", "model", "serial"].map((n) => field(page, n).props.value),
    ["phone", "linux", "pixel-9", "Pixel 9", "3A1"],
  );
  await act(async () => page.unmount());
});

test("closing the register panel forgets the chosen device; reopening starts a fresh form", async (t) => {
  withFetch(t, () => json(discoveryAnswer));
  const page = await mount(<Harness rev={7} now={0} render={(a) => <RegisterPanel actions={a} />} />);
  await act(async () => button(page, "Register a resource").props.onClick());
  await act(async () => button(page, "Use this device").props.onClick());
  assert.equal(field(page, "name").props.value, "pixel-9");
  await act(async () => button(page, "Cancel").props.onClick());
  await act(async () => button(page, "Register a resource").props.onClick());
  assert.equal(field(page, "name").props.value, "");
  assert.equal(field(page, "serial").props.value, "");
});

test("an older hub's discovery and a down hub's cached discovery still leave manual entry", async (t) => {
  let answer: unknown = { source: { value: "live" }, discovery: null, predates: ["route"] };
  withFetch(t, () => json(answer));
  const page = await mount(<Harness rev={7} now={0} render={(a) => <RegisterPanel actions={a} />} />);
  await act(async () => button(page, "Register a resource").props.onClick());
  assert.match(text(page), /predates discovery; register by hand/);
  assert.ok(field(page, "name"));
  answer = { ...discoveryAnswer, source: { value: "stale", ageSeconds: 90, down: true, detail: "timeout" } };
  await act(async () => button(page, "Read again").props.onClick());
  assert.match(text(page), /stale/);
  assert.match(text(page), /hub unreachable, showing the last answer/);
  await act(async () => page.unmount());
});

test("register sends the typed Resource; a refusal shows every problem field and keeps what was typed", async (t) => {
  const calls = withFetch(t, (call) =>
    call.method === "POST"
      ? json({ type: "x", code: "HUB_REGISTRY_DUPLICATE", reason: "serial", detail: "serial is registered", exit: 2, holder: "s26" }, 409)
      : json(discoveryAnswer),
  );
  const page = await mount(<Harness rev={7} now={0} render={(a) => <RegisterPanel actions={a} />} />);
  await act(async () => button(page, "Register a resource").props.onClick());
  await type(page, "name", "pixel-9");
  await type(page, "model", "Pixel 9");
  await type(page, "serial", "3A1");
  await type(page, "capabilities", "nfc=true\nslots=2");
  await type(page, "why", "new phone");
  await submit(page);
  const post = calls.filter((c) => c.method === "POST");
  assert.equal(post[0].url, "/api/modules/mobile-deploy-hub/registry/resources");
  assert.deepEqual(post[0].body, { kind: "phone", name: "pixel-9", host: "linux", identity: { serial: "3A1", model: "Pixel 9" }, capabilities: { nfc: true, slots: 2 }, why: "new phone" });
  for (const line of ["code: HUB_REGISTRY_DUPLICATE", "reason: serial", "detail: serial is registered", "exit: 2", "holder: s26"]) assert.ok(text(page).includes(line), line);
  assert.deepEqual(
    ["name", "model", "serial", "capabilities", "why"].map((n) => field(page, n).props.value),
    ["pixel-9", "Pixel 9", "3A1", "nfc=true\nslots=2", "new phone"],
  );
  assert.equal(submitDisabled(page), false);
  await act(async () => page.unmount());
});

test("a malformed Capabilities line is reported inline and nothing is sent", async (t) => {
  const calls = withFetch(t, () => json(discoveryAnswer));
  const page = await mount(<Harness rev={7} now={0} render={(a) => <RegisterPanel actions={a} />} />);
  await act(async () => button(page, "Register a resource").props.onClick());
  await type(page, "name", "pixel-9");
  await type(page, "capabilities", "nfc");
  await submit(page);
  assert.match(text(page), /Capabilities line 1: say it as key=value/);
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  assert.equal(field(page, "capabilities").props.value, "nfc");
  await act(async () => page.unmount());
});

test("an edit sends if_rev and only what changed, and a success reports the hub's answer", async (t) => {
  const calls = withFetch(t, () => json({ rev: 9, source: "file", resource: { id: "res-pixel", name: "pixel-10" } }));
  const { "res-pixel": pixel } = resources();
  let closed = 0;
  const page = await mount(<Harness rev={8} now={0} render={(a) => <EditForm resource={pixel} actions={a} onClose={() => closed++} />} />);
  assert.equal(field(page, "capabilities").props.value, "nfc=true\nslots=2");
  await type(page, "name", "pixel-10");
  await type(page, "capabilities", "slots=3");
  await submit(page);
  assert.equal(calls[0].url, "/api/modules/mobile-deploy-hub/registry/resources/res-pixel");
  assert.deepEqual(calls[0].body, { if_rev: 8, name: "pixel-10", capabilities: { nfc: null, slots: 3 } });
  assert.match(text(page), /Saved res-pixel \(rev 9\)/);
  assert.equal(closed, 1);
  await act(async () => page.unmount());
});

test("a seeded Resource's retire and identity edit are sent, and the hub's refusal is what shows", async (t) => {
  const calls = withFetch(t, (call) =>
    json({ code: "HUB_REGISTRY_SEEDED", reason: call.url.endsWith("/retire") ? "retire" : "identity", detail: "a hub release changes that" }, 409),
  );
  const { s26 } = resources();
  assert.equal(s26.seeded, true);
  const retire = await mount(<Harness rev={7} now={0} render={(a) => <RetireForm resource={s26} actions={a} onClose={() => {}} />} />);
  await type(retire, "why", "gone");
  await submit(retire);
  assert.deepEqual(calls[0], { url: "/api/modules/mobile-deploy-hub/registry/resources/s26/retire", method: "POST", body: { if_rev: 7, why: "gone" } });
  assert.match(text(retire), /reason: retire/);
  assert.equal(field(retire, "why").props.value, "gone");
  await act(async () => retire.unmount());

  const edit = await mount(<Harness rev={7} now={0} render={(a) => <EditForm resource={s26} actions={a} onClose={() => {}} />} />);
  await type(edit, "model", "Galaxy S26 Ultra");
  await submit(edit);
  assert.deepEqual(calls[1].body, { if_rev: 7, identity: { serial: "R5S26", model: "Galaxy S26 Ultra" } });
  assert.match(text(edit), /code: HUB_REGISTRY_SEEDED/);
  assert.match(text(edit), /reason: identity/);
  assert.equal(field(edit, "model").props.value, "Galaxy S26 Ultra");
  await act(async () => edit.unmount());
});

test("a conflict reaches the form unchanged with the current rev; Use rev moves only the base rev", async (t) => {
  const calls = withFetch(t, () => json({ code: "HUB_REGISTRY_CONFLICT", reason: "stale", rev: 9 }, 409));
  const { "res-pixel": pixel } = resources();
  const page = await mount(<Harness rev={7} now={0} render={(a) => <EditForm resource={pixel} actions={a} onClose={() => {}} />} />);
  await type(page, "name", "new-name");
  await submit(page);
  assert.equal((calls[0].body as { if_rev: number }).if_rev, 7);
  assert.match(text(page), /code: HUB_REGISTRY_CONFLICT/);
  assert.match(text(page), /rev: 9/);
  assert.equal(field(page, "name").props.value, "new-name");
  await act(async () => button(page, "Use rev 9").props.onClick());
  assert.equal(calls.length, 1);
  await submit(page);
  assert.deepEqual(calls[1].body, { if_rev: 9, name: "new-name" });
  await act(async () => page.unmount());
});

test("an unknown outcome keeps the write off, across closing the form, until the Registry moves or 55 s pass", async (t) => {
  const calls = withFetch(t, () => json({ code: "MDH_UNKNOWN", reason: "unknown", detail: "the write may have applied; timeout" }, 504));
  const { "res-pixel": pixel } = resources();
  const at = 1_000_000;
  const render = (a: RegistryActions) => <ResourceActions resource={pixel} actions={a} />;
  const page = await mount(<Harness rev={8} now={at} render={render} />);
  await act(async () => button(page, "Retire").props.onClick());
  await type(page, "why", "broken");
  await submit(page);
  assert.match(text(page), /may have applied/);
  assert.equal(submitDisabled(page), true);
  assert.equal(field(page, "why").props.value, "broken");
  // Closing and reopening does not re-enable it.
  await act(async () => button(page, "Cancel").props.onClick());
  await act(async () => button(page, "Retire").props.onClick());
  assert.equal(submitDisabled(page), true);
  await submit(page);
  assert.equal(calls.length, 1, "never resent");
  // The bound passing re-enables it.
  await act(async () => page.update(<Harness rev={8} now={at + 55_000} render={render} />));
  assert.equal(submitDisabled(page), false);
  assert.match(text(page), /No Registry change in 55 s/);
  // A second unknown, then a Registry change resolves it.
  await submit(page);
  assert.equal(submitDisabled(page), true);
  await act(async () => page.update(<Harness rev={9} now={at + 56_000} render={render} />));
  assert.equal(submitDisabled(page), false);
  assert.match(text(page), /The Registry changed; check the board/);
  await act(async () => page.unmount());
});

test("a write in flight stays off in a reopened form until its answer arrives", async (t) => {
  let answer!: (r: Response) => void;
  const calls = withFetch(t, () => new Promise<Response>((resolve) => (answer = resolve)));
  const { "res-pixel": pixel } = resources();
  const page = await mount(<Harness rev={8} now={0} render={(a) => <ResourceActions resource={pixel} actions={a} />} />);
  await act(async () => button(page, "Retire").props.onClick());
  // Sent, with no answer yet.
  await act(async () => {
    void page.root.findByType("form").props.onSubmit({ preventDefault() {} });
  });
  await act(async () => button(page, "Cancel").props.onClick());
  await act(async () => button(page, "Retire").props.onClick());
  assert.equal(submitDisabled(page), true);
  assert.match(text(page), /in flight/);
  await submit(page);
  assert.equal(calls.length, 1, "never sent twice");
  await act(async () => answer(json({ code: "HUB_REGISTRY_SEEDED", reason: "retire" }, 409)));
  assert.equal(submitDisabled(page), false);
  await act(async () => page.unmount());
});

test("while the board is not writable the actions are off and an open form keeps its values", async (t) => {
  const calls = withFetch(t, () => json(discoveryAnswer));
  const { "res-pixel": pixel } = resources();
  const render = (a: RegistryActions) => (
    <>
      <RegisterPanel actions={a} />
      <ResourceActions resource={pixel} actions={a} />
    </>
  );
  const page = await mount(<Harness rev={8} now={0} render={render} />);
  await act(async () => button(page, "Edit").props.onClick());
  await type(page, "name", "typed");
  await act(async () => page.update(<Harness writable={false} rev={8} now={0} render={render} />));
  assert.equal(button(page, "Register a resource").props.disabled, true);
  assert.equal(button(page, "Edit").props.disabled, true);
  assert.equal(button(page, "Retire").props.disabled, true);
  assert.equal(submitDisabled(page), true);
  assert.match(text(page), /registry writes are off/);
  await submit(page);
  assert.equal(calls.length, 0);
  assert.equal(field(page, "name").props.value, "typed");
  await act(async () => page.unmount());
});

test("retiring and synthetic rows offer no edit or retire; seeded rows do", async () => {
  const all = resources();
  const base = { writable: true, rev: 7, now: 0 };
  for (const [resource, offered] of [
    [all.s26, true],
    [{ ...all["res-pixel"], retiring: true }, false],
    [{ ...all["res-pixel"], registered: false }, false],
  ] as const) {
    const page = await mount(<Harness {...base} render={(a) => <ResourceActions resource={resource} actions={a} />} />);
    assert.equal(!!button(page, "Edit"), offered);
    await act(async () => page.unmount());
  }
  assert.ok(resources(live).s26.seeded);
});
