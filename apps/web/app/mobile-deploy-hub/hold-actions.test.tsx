import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { Board } from "./board-view";
import { buildBoard, parsePools, parseStatus, type HubStatus } from "./board-model";
import { checked, holdPools, holdsStatus, own } from "./fixtures";

const g = globalThis as Record<string, unknown>;
g.React = React;
g.IS_REACT_ACT_ENVIRONMENT = true;
const P = "/api/modules/mobile-deploy-hub/";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const NOW = Date.parse(checked);

type Call = { url: string; method: string; body: unknown };
function rig(t: TestContext, answer: (call: Call) => Response | Promise<Response>, ownHolders: string[] | Error = [own]) {
  const saved = new Map(["fetch", "sessionStorage"].map((k) => [k, g[k]]));
  const pages: ReactTestRenderer[] = [];
  t.after(async () => {
    for (const page of pages) await act(async () => page.unmount());
    for (const [k, v] of saved) g[k] = v;
  });
  const calls: Call[] = [];
  const store = new Map<string, string>();
  const storeLog: string[] = [];
  g.sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storeLog.push(`set ${v}`);
      store.set(k, v);
    },
    removeItem: (k: string) => {
      storeLog.push("remove");
      store.delete(k);
    },
  };
  g.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined };
    if (call.url === `${P}identity`) {
      calls.push(call);
      return ownHolders instanceof Error ? json({ code: "MDH_DOWN", detail: "no" }, 502) : json({ holder: "jaradd@gmail.com", own: ownHolders });
    }
    if (call.method === "POST") storeLog.push(`post ${JSON.stringify(call.body)}`);
    calls.push(call);
    return answer(call);
  };
  const parse = (doc: unknown): HubStatus => {
    const parsed = parseStatus(doc);
    assert.ok(parsed.ok);
    return parsed.status;
  };
  let page!: ReactTestRenderer;
  const view = (doc: unknown, opts: { now?: number; writable?: boolean } = {}) => {
    const status = parse(doc);
    return (
      <Board
        board={buildBoard(status, parsePools(holdPools), opts.now ?? NOW)}
        freshness={{ state: opts.writable === false ? "reconnecting" : "live", lastGoodAt: checked, lastGoodAgeSeconds: 0, writable: opts.writable ?? true, detail: undefined }}
        now={opts.now ?? NOW}
        rev={status.registry.rev}
        status={status}
      />
    );
  };
  const mount = async (doc: unknown = holdsStatus, opts?: { now?: number; writable?: boolean }) => {
    await act(async () => {
      page = create(view(doc, opts));
    });
    pages.push(page);
    await settle();
    return page;
  };
  const update = async (doc: unknown, opts?: { now?: number; writable?: boolean }) => {
    await act(async () => page.update(view(doc, opts)));
    await settle();
  };
  return { calls, store, storeLog, mount, update, posts: () => calls.filter((c) => c.method === "POST") };
}
const settle = () =>
  act(async () => {
    for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve));
  });
const text = (page: ReactTestRenderer) => JSON.stringify(page.toJSON());
// The first row with that heading: a Resource row comes before a Pool row of the same name.
const article = (page: ReactTestRenderer, name: string) =>
  page.root.findAll((n) => n.type === "article" && n.findAll((h) => h.type === "h3" && h.children[0] === name).length > 0)[0];
const buttons = (node: ReactTestRenderer["root"], label: string) => node.findAll((n) => n.type === "button" && n.children.join("") === label);
const button = (node: ReactTestRenderer["root"], label: string) => {
  const found = buttons(node, label);
  assert.equal(found.length, 1, `one "${label}" button`);
  return found[0];
};
const field = (node: ReactTestRenderer["root"], name: string) => node.find((n) => n.type === "input" && n.props.name === name);
const type = (node: ReactTestRenderer["root"], name: string, value: string) => act(async () => field(node, name).props.onChange({ target: { value } }));
const submit = (form: ReactTestRenderer["root"]) => act(async () => form.props.onSubmit({ preventDefault() {} }));
const click = (b: ReactTestRenderer["root"]) => act(async () => b.props.onClick());

test("identity is read once on mount; an own Lease offers Release and Extend, another's only Force-release", async (t) => {
  const { calls, mount } = rig(t, () => json({}));
  const page = await mount();
  assert.equal(calls.filter((c) => c.url === `${P}identity`).length, 1);
  const s24 = article(page, "S24");
  assert.equal(buttons(s24, "Release").length, 1);
  assert.equal(buttons(s24, "Extend").length, 1);
  assert.equal(buttons(s24, "Force-release…").length, 0);
  const s26 = article(page, "S26");
  assert.equal(buttons(s26, "Force-release…").length, 1);
  assert.equal(buttons(s26, "Release").length, 0);
  assert.equal(buttons(s26, "Extend").length, 0);
  assert.equal(calls.length, 1, "nothing else is read or written on mount");
});

test("before identity answers no Lease action shows; a failed identity read offers force-release only", async (t) => {
  const { mount } = rig(t, () => json({}), new Error("down"));
  const page = await mount();
  assert.equal(buttons(article(page, "S24"), "Release").length, 0);
  assert.equal(buttons(article(page, "S24"), "Force-release…").length, 1);
});

test("Release posts the row's Resource with no confirm and shows the hub's answer", async (t) => {
  const { posts, mount } = rig(t, () => json({ lease_id: "l-000000000024", outcome: "released", resource: "s24", lock: "s24", device: "s24" }));
  const page = await mount();
  await click(button(article(page, "S24"), "Release"));
  assert.deepEqual(posts(), [{ url: `${P}leases/l-000000000024/release`, method: "POST", body: { resource: "s24" } }]);
  assert.match(text(page), /Released l-000000000024: released/);
});

test("Extend sends minutes with no confirm; the override appears only while the board shows waiters and needs a why", async (t) => {
  const { posts, mount, update } = rig(t, () => json({ code: "HUB_LEASE_EXTEND_REFUSED", reason: "waiters", detail: "1 waits", exit: 1 }, 409));
  const page = await mount();
  await click(button(article(page, "S24"), "Extend"));
  const form = article(page, "S24").find((n) => n.type === "form");
  await type(form, "minutes", "45");
  await submit(form);
  assert.deepEqual(posts()[0], { url: `${P}leases/l-000000000024/extend`, method: "POST", body: { resource: "s24", for_ms: 2_700_000 } });
  assert.match(text(page), /HUB_LEASE_EXTEND_REFUSED/);
  assert.equal(field(article(page, "S24"), "minutes").props.value, "45", "the form keeps what was typed");

  await click(button(article(page, "S24"), "Extend over waiters…"));
  const dialog = article(page, "S24").find((n) => n.props.role === "dialog");
  assert.equal(button(dialog, "Extend over waiters").props.disabled, true, "a blank why cannot confirm");
  await submit(dialog);
  assert.equal(posts().length, 1);
  await type(dialog, "why", "demo running");
  assert.equal(button(dialog, "Extend over waiters").props.disabled, false);
  await submit(dialog);
  assert.deepEqual(posts()[1].body, { resource: "s24", for_ms: 2_700_000, override: { why: "demo running" } });

  // With nobody waiting the override is not offered.
  const quiet = { ...holdsStatus, hosts: { ...holdsStatus.hosts, linux: { ...holdsStatus.hosts.linux, waiters: [] } } };
  await update(quiet);
  assert.equal(buttons(article(page, "S24"), "Extend over waiters…").length, 0);
});

test("Force-release opens a confirm naming the holder; a refusal shows every problem field and keeps the why", async (t) => {
  const { posts, mount } = rig(t, () => json({ code: "HUB_LEASE_NOT_FOUND", reason: "unknown", detail: "nothing holds l-000000000026", exit: 1 }, 404));
  const page = await mount();
  await click(button(article(page, "S26"), "Force-release…"));
  assert.equal(posts().length, 0, "nothing is sent before the confirm");
  const dialog = article(page, "S26").find((n) => n.props.role === "dialog");
  assert.match(JSON.stringify(dialog.props["aria-label"]), /Force-release l-000000000026 held by agent@pane/);
  await type(dialog, "why", "stuck agent");
  await submit(dialog);
  assert.deepEqual(posts(), [{ url: `${P}leases/l-000000000026/force-release`, method: "POST", body: { resource: "s26", why: "stuck agent" } }]);
  assert.match(text(page), /code: HUB_LEASE_NOT_FOUND/);
  assert.match(text(page), /reason: unknown/);
  assert.equal(field(article(page, "S26"), "why").props.value, "stuck agent");
});

test("an emulator slot Hold is force-released by its slot with only a why", async (t) => {
  const { posts, mount } = rig(t, () => json({ lease_id: "e-0000000000e2", outcome: "force-released", lock: "emulator-2", holder: "someone@else" }));
  const page = await mount();
  await click(button(article(page, "emulator"), "Force-release…"));
  const dialog = article(page, "emulator").find((n) => n.props.role === "dialog");
  await type(dialog, "why", "wedged");
  await submit(dialog);
  assert.deepEqual(posts(), [{ url: `${P}leases/emulator-2/force-release`, method: "POST", body: { why: "wedged" } }]);
  assert.match(text(page), /Force-released e-0000000000e2 \(held by someone@else\)/);
});

test("a Reservation is cancelled through a confirm by its run key and lock; a Job Hold and a deploy waiter link to their runs", async (t) => {
  const { posts, mount } = rig(t, () => json({ run_key: "delorenj--holocene--48502787598", outcome: "force-released" }));
  const page = await mount();
  const auto = article(page, "holocene-auto");
  const links = auto.findAll((n) => n.type === "a").map((a) => a.props.href);
  assert.deepEqual(links, ["https://github.com/delorenj/holocene/actions/runs/48502787598", "https://github.com/delorenj/holocene/actions/runs/48502787599"]);
  assert.equal(buttons(auto, "Cancel").length, 0, "a deploy job's ticket has no Cancel");
  assert.equal(article(page, "local").findAll((n) => n.type === "a").length, 0, "a local run shows its holder only");
  assert.ok(article(page, "local").findAll((n) => n.children.includes("catch-up")).length > 0);
  await click(button(auto, "Cancel reservation…"));
  const dialog = auto.find((n) => n.props.role === "dialog");
  await type(dialog, "why", "runner lost");
  await submit(dialog);
  assert.deepEqual(posts(), [{ url: `${P}reservations/delorenj--holocene--48502787598/force-release`, method: "POST", body: { name: "res-auto", why: "runner lost" } }]);
  assert.match(text(page), /Cancelled reservation delorenj--holocene--48502787598/);
});

test("a queued Lease request and a Pool request are cancelled with no confirm", async (t) => {
  const { posts, mount, update } = rig(t, (call) => json({ request_id: call.url.split("/").at(-2), outcome: "cancelled" }));
  const page = await mount();
  await click(button(article(page, "S24"), "Cancel"));
  const pool = page.root.find((n) => n.type === "article" && n.findAll((h) => h.type === "h3" && h.children[0] === "phone").length > 0);
  await click(button(pool, "Cancel"));
  assert.deepEqual(posts(), [
    { url: `${P}requests/l-0000000000w1/cancel`, method: "POST", body: { resource: "s24" } },
    { url: `${P}requests/l-0000000000p1/cancel`, method: "POST", body: { resource: "phone", pool: "phone" } },
  ]);
  assert.match(text(page), /Cancelled request l-0000000000w1/);
  // The frame that drops the request keeps its answer on the row.
  const cancelled = structuredClone(holdsStatus);
  cancelled.hosts.linux.waiters = cancelled.hosts.linux.waiters.filter((w) => w.lease_id !== "l-0000000000w1" && w.lease_id !== "l-0000000000p1");
  await update(cancelled);
  assert.match(text(page), /Cancelled request l-0000000000w1/);
  assert.match(text(page), /Cancelled request l-0000000000p1/);
});

test("a Lease mints an id into sessionStorage before the POST, sends no wait, and forgets it once answered", async (t) => {
  const { posts, storeLog, store, mount } = rig(t, (call) => json({ lease_id: (call.body as { id: string }).id, resource: "s26", expires_at: "2026-12-10T13:00:00Z" }));
  const page = await mount();
  await click(button(article(page, "S26"), "Lease"));
  const form = article(page, "S26").find((n) => n.type === "form");
  assert.equal(field(form, "minutes").props.value, "60");
  assert.equal(button(form, "Lease s26").props.disabled, true, "why is required");
  await type(form, "why", "qa pass");
  await submit(form);
  const [post] = posts();
  const body = post.body as Record<string, unknown>;
  assert.equal(post.url, `${P}leases`);
  assert.match(String(body.id), /^l-[0-9a-f]{12}$/);
  assert.deepEqual(body, { id: body.id, resource: "s26", for_ms: 3_600_000, why: "qa pass" });
  assert.equal("wait_ms" in body, false);
  assert.match(storeLog[0], new RegExp(`^set .*"${body.id}"`), "the id is stored first");
  assert.match(storeLog[1], /^post /);
  assert.equal(storeLog[2], "remove");
  assert.equal(store.size, 0);
  assert.match(text(page), new RegExp(`Leased s26 as ${body.id} until 2026-12-10T13:00:00Z`));
  // A second take mints a new id.
  await click(button(article(page, "S26"), "Lease"));
  const again = article(page, "S26").find((n) => n.type === "form");
  await type(again, "why", "again");
  await submit(again);
  assert.notEqual((posts()[1].body as { id: string }).id, body.id);
});

test("the emulator is an e- take; the phone Pool is leased from its Pool row; the emulator gate Pool offers no second Lease", async (t) => {
  const { posts, mount } = rig(t, () => json({ code: "HUB_LOCK_TIMEOUT", reason: "busy", detail: "the emulator pool is full", exit: 1 }, 409));
  const page = await mount();
  await click(button(article(page, "emulator"), "Lease"));
  const form = article(page, "emulator").find((n) => n.type === "form");
  await type(form, "why", "ui test");
  await submit(form);
  assert.match(String((posts()[0].body as { id: string }).id), /^e-[0-9a-f]{12}$/);
  assert.equal((posts()[0].body as { resource: string }).resource, "emulator");
  assert.match(text(page), /HUB_LOCK_TIMEOUT/);
  assert.equal(field(article(page, "emulator"), "why").props.value, "ui test");
  const rows = (name: string) => page.root.findAll((n) => n.type === "article" && n.findAll((h) => h.type === "h3" && h.children[0] === name).length > 0);
  const poolRow = (name: string) => rows(name)[0];
  assert.equal(buttons(poolRow("phone"), "Lease").length, 1);
  const [, gatePool] = rows("emulator");
  assert.equal(buttons(gatePool, "Lease").length, 0, "the registered emulator Resource takes the Lease, not its gate Pool");
  await click(button(poolRow("phone"), "Lease"));
  const pf = poolRow("phone").find((n) => n.type === "form");
  await type(pf, "why", "any phone");
  await submit(pf);
  assert.equal((posts()[1].body as { resource: string }).resource, "phone");
});

test("an emulator take answered by Next's plain 500 is unknown and held for its 900 s bound, not the 25 s one", async (t) => {
  let id = "";
  const { posts, mount, update } = rig(t, (call) => {
    if (call.method === "POST") {
      id = (call.body as { id: string }).id;
      return new Response("Internal Server Error", { status: 500 });
    }
    return json({ code: "HUB_LEASE_NOT_FOUND", reason: "unknown", detail: "not yet", exit: 1 }, 404);
  });
  const page = await mount();
  await click(button(article(page, "emulator"), "Lease"));
  const form = article(page, "emulator").find((n) => n.type === "form");
  await type(form, "why", "ui test");
  await submit(form);
  assert.match(id, /^e-[0-9a-f]{12}$/);
  assert.match(text(page), /In progress: the outcome is unknown/);
  assert.match(text(page), new RegExp(`until the board shows ${id} or 930 s pass`));
  await update(holdsStatus, { now: NOW + 56_000 });
  assert.equal(button(article(page, "emulator"), "Lease").props.disabled, true, "still held past the write bound");
  await update(holdsStatus, { now: NOW + 931_000 });
  assert.match(text(page), new RegExp(`Not taken: the board has not shown ${id} in 930 s`));
  assert.equal(posts().length, 1);
});

test("a lost take on the hub's host is held, read back once through leases/<id>, and settled taken; never resent", async (t) => {
  let id = "";
  const { calls, posts, store, mount } = rig(t, (call) => {
    if (call.method === "POST") {
      id = (call.body as { id: string }).id;
      return json({ code: "MDH_UNKNOWN", detail: "the write may have applied; timed out" }, 504);
    }
    return json({ source: { value: "live" }, lease: { lease_id: id, resource: "s26" } });
  });
  const page = await mount();
  await click(button(article(page, "S26"), "Lease"));
  const form = article(page, "S26").find((n) => n.type === "form");
  await type(form, "why", "qa");
  await submit(form);
  await settle();
  assert.equal(posts().length, 1);
  assert.deepEqual(calls.filter((c) => c.url === `${P}leases/${id}`).map((c) => c.method), ["GET"]);
  assert.match(text(page), new RegExp(`Taken: the board shows ${id}`));
  assert.equal(store.size, 0);
});

test("a lost take on the Mac is not read back; the board's frame settles it, or the bound reads not taken", async (t) => {
  let id = "";
  const { calls, posts, store, mount, update } = rig(t, (call) => {
    id = (call.body as { id: string }).id;
    throw new TypeError("network down");
  });
  const page = await mount();
  await click(button(article(page, "ipad"), "Lease"));
  const form = article(page, "ipad").find((n) => n.type === "form");
  await type(form, "why", "ipad qa");
  await submit(form);
  assert.equal(posts().length, 1);
  assert.equal(calls.some((c) => c.url.includes(`leases/${id}`) && c.method === "GET"), false);
  assert.match(text(page), /In progress: the outcome is unknown/);
  assert.equal(button(article(page, "ipad"), "Lease").props.disabled, true);
  assert.equal(store.size, 1, "the id stays stored until resolved");
  await update(holdsStatus, { now: NOW + 54_000 });
  assert.equal(button(article(page, "ipad"), "Lease").props.disabled, true);
  // A bound that passes while the stream is down proves nothing: the id stays held until a live board has had its look.
  await update(holdsStatus, { now: NOW + 56_000, writable: false });
  assert.doesNotMatch(text(page), /Not taken/);
  assert.equal(store.size, 1);
  await update(holdsStatus, { now: NOW + 56_000 });
  assert.match(text(page), new RegExp(`Not taken: the board has not shown ${id} in 55 s`));
  assert.equal(button(article(page, "ipad"), "Lease").props.disabled, false);
  assert.equal(store.size, 0);
  assert.equal(posts().length, 1, "never resent");

  // A second lost take that the Mac's view then shows is settled taken.
  await click(button(article(page, "ipad"), "Lease"));
  const again = article(page, "ipad").find((n) => n.type === "form");
  await submit(again);
  const shown = structuredClone(holdsStatus);
  shown.hosts.mac.locks = [{ resource: "ios-lane", lock: "mac-ios", kind: "lease", lease_id: id, holder: "jaradd@gmail.com" } as never];
  await update(shown, { now: NOW + 57_000 });
  assert.match(text(page), new RegExp(`Taken: the board shows ${id}`));
});

test("a take left in sessionStorage by an earlier load is pending again and resolves from the board", async (t) => {
  const { store, mount, update } = rig(t, () => json({}));
  store.set("mdh-lease-ids", JSON.stringify({ "l-00000000abcd": { target: "s26", host: "linux", at: NOW, boundMs: 25_000 } }));
  const page = await mount();
  assert.equal(button(article(page, "S26"), "Lease").props.disabled, true);
  const shown = structuredClone(holdsStatus);
  shown.hosts.linux.locks[1].lease_id = "l-00000000abcd";
  await update(shown);
  assert.match(text(page), /Taken: the board shows l-00000000abcd/);
  assert.equal(store.size, 0);
});

test("a lost release resolves when the Hold leaves the board", async (t) => {
  const { posts, mount, update } = rig(t, () => new Response("Internal Server Error", { status: 500 }));
  const page = await mount();
  await click(button(article(page, "S24"), "Release"));
  assert.equal(button(article(page, "S24"), "Release").props.disabled, true);
  assert.equal(button(article(page, "S24"), "Extend").props.disabled, true);
  const gone = structuredClone(holdsStatus);
  gone.hosts.linux.locks = gone.hosts.linux.locks.filter((r) => r.lease_id !== "l-000000000024");
  gone.hosts.linux.phones = gone.hosts.linux.phones.filter((r) => r.lease_id !== "l-000000000024");
  await update(gone);
  assert.match(text(page), /Released: the board no longer shows l-000000000024/);
  assert.equal(posts().length, 1);
});

test("while the board is not writable every hold action is off with the reason; an open form keeps its values", async (t) => {
  const { posts, mount, update } = rig(t, () => json({}));
  const page = await mount();
  await click(button(article(page, "S26"), "Lease"));
  await type(article(page, "S26").find((n) => n.type === "form"), "why", "keep me");
  await update(holdsStatus, { writable: false });
  assert.match(text(page), /Hub API unreachable or stream not live: hold actions are off/);
  for (const label of ["Lease", "Release", "Extend", "Force-release…", "Cancel reservation…", "Lease s26"])
    assert.ok(buttons(page.root, label).every((b) => b.props.disabled === true), label);
  assert.ok(buttons(page.root, "Cancel").filter((b) => b.props.className === "hub-btn is-ghost" && b.parent?.type === "span").every((b) => b.props.disabled === true));
  assert.equal(field(article(page, "S26"), "why").props.value, "keep me");
  await submit(article(page, "S26").find((n) => n.type === "form"));
  assert.deepEqual(posts(), []);
});

test("a Pool request alone in the Resource's lock queue offers the override; it goes when the request does", async (t) => {
  const { mount, update } = rig(t, () => json({}));
  const poolOnly = structuredClone(holdsStatus);
  poolOnly.hosts.linux.waiters = poolOnly.hosts.linux.waiters.filter((w) => w.lease_id !== "l-0000000000w1");
  const page = await mount(poolOnly);
  await click(button(article(page, "S24"), "Extend"));
  assert.equal(buttons(article(page, "S24"), "Extend over waiters…").length, 1);
  const none = structuredClone(poolOnly);
  none.hosts.linux.waiters = none.hosts.linux.waiters.filter((w) => w.lease_id !== "l-0000000000p1");
  await update(none);
  assert.equal(buttons(article(page, "S24"), "Extend over waiters…").length, 0);
});

test("a request waiting on the Mac offers no Cancel; a Pool only a waiter names offers no Lease but its request can be cancelled", async (t) => {
  const { mount } = rig(t, () => json({}));
  const doc = structuredClone(holdsStatus);
  doc.hosts.mac.waiters = [{ resource: "ios-lane", lock: "mac-ios", kind: "lease", lease_id: "l-00000000mac1", holder: "someone@mac", position: 1 } as never];
  doc.hosts.linux.waiters.push({ kind: "lease", lease_id: "l-0000000000m1", holder: "agent@pane", pool: "match:kind=phone", request: "l-0000000000m1", positions: { s24: 3 } } as never);
  const page = await mount(doc);
  const ipad = article(page, "ipad");
  assert.ok(ipad.findAll((n) => n.children.includes("someone@mac")).length > 0, "the Mac request shows");
  assert.equal(buttons(ipad, "Cancel").length, 0);
  const match = article(page, "match:kind=phone");
  assert.equal(buttons(match, "Lease").length, 0);
  assert.equal(buttons(match, "Cancel").length, 1);
});
