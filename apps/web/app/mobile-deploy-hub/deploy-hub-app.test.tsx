import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { CapacityPanel } from "./capacity-panel";
import { DeployHubApp } from "./deploy-hub-app";
import { MobileApp } from "../mobile/mobile-app";
import { ConfirmDialog } from "./hold-actions";
import { SignalsStrip } from "./signals-view";
import { capacityAnswer, capacityPredates, checked, holdPools, holdsStatus, live, own, poolAnswer, registryStatus, signalled, snapshot, utilisationAnswer } from "./fixtures";

// The mounted page, not its parts: the browser globals it reaches for (fetch, EventSource, rAF, matchMedia,
// localStorage, the theme's documentElement) are swapped for fakes, so a frame on the stream has to travel through React state to the markup.
const g = globalThis as Record<string, unknown>;
g.React = React;
g.IS_REACT_ACT_ENVIRONMENT = true;

class FakeSource extends EventTarget {
  static all: FakeSource[] = [];
  closed = false;
  constructor(readonly url: string) {
    super();
    FakeSource.all.push(this);
  }
  close() {
    this.closed = true;
  }
  emit(name: string, data?: unknown, id = "") {
    this.dispatchEvent(
      data === undefined
        ? new Event(name)
        : new MessageEvent(name, { data: JSON.stringify(data), lastEventId: id }),
    );
  }
}

function rig(t: TestContext, answer: (url: string, init?: RequestInit) => Response) {
  const pages: ReactTestRenderer[] = [];
  const saved = new Map(
    ["window", "document", "fetch", "EventSource", "requestAnimationFrame", "cancelAnimationFrame"].map((k) => [k, g[k]]),
  );
  t.after(async () => {
    // An assertion that fails mid-test must not leave the page's 1 s tick running, or the run never ends.
    for (const page of pages) await act(async () => page.unmount());
    for (const [k, v] of saved) g[k] = v;
  });
  FakeSource.all = [];
  const requests: string[] = [];
  g.window = Object.assign(Object.create(globalThis), {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    localStorage: { getItem: () => null, setItem() {} },
  });
  g.document = { documentElement: { dataset: {} } };
  g.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(String(input));
    return answer(String(input), init);
  };
  g.EventSource = FakeSource;
  g.requestAnimationFrame = (fn: () => void) => setImmediate(fn) as unknown as number;
  g.cancelAnimationFrame = (handle: number) => clearImmediate(handle as unknown as NodeJS.Immediate);
  const mount = async (app = <DeployHubApp />) => {
    let page!: ReactTestRenderer;
    await act(async () => {
      page = create(app);
    });
    pages.push(page);
    await settle();
    return page;
  };
  return { requests, mount };
}

const settle = () =>
  act(async () => {
    for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve));
  });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const text = (page: ReactTestRenderer) => JSON.stringify(page.toJSON());

test("Add device discovers without a command and only labels hub readback verified", async (t) => {
  const writes: string[] = [];
  const { mount } = rig(t, (url, init) => {
    if (init?.method === "POST") {
      writes.push(url);
      return json({ outcome: "verified", verified: true, checked_at: new Date().toISOString(), observed: { serial: "ABC123", model: "Pixel 9" } });
    }
    if (url.endsWith("/discovery")) return json({ source: { value: "live" }, discovery: { devices: [
      { id: "ABC123", serial: "ABC123", model: "Pixel 9", state: "device" },
      { id: "XYZ", state: "unauthorized", model: "Phone" },
    ] } });
    return json(url.endsWith("/status") ? snapshot : poolAnswer);
  });
  const page = await mount();
  await act(async () => page.root.findAllByType("button").find(button => button.children.includes("Add device"))!.props.onClick());
  assert.match(text(page), /Needs pairing \(HOLOC-83\)/);
  assert.doesNotMatch(text(page), /Hub verified serial/);
  assert.deepEqual(writes, []);
  await act(async () => page.root.findAllByType("button").find(button => button.children.includes("Verify identity"))!.props.onClick());
  assert.match(text(page), /Hub verified serial/);
  assert.deepEqual(writes, ["/api/modules/mobile-deploy-hub/identity/verify"]);
  assert.match(text(page), /Enter a display name/);
});

test("the Mobile page carries Add device: opening, refreshing and closing it sends no command", async (t) => {
  const writes: string[] = [];
  const { mount } = rig(t, (url, init) => {
    if (init?.method && init.method !== "GET") writes.push(url);
    if (url.endsWith("/discovery")) return json({ source: { value: "live" }, discovery: { devices: [{ id: "ABC123", serial: "ABC123", model: "Pixel 9", state: "device" }] } });
    return json({ error: "down" }, 503);
  });
  const page = await mount(<MobileApp />);
  const press = (label: string) => act(async () => page.root.findAllByType("button").find(button => button.children.includes(label))!.props.onClick());
  await press("Add device");
  assert.match(text(page), /Pixel 9/);
  await press("Refresh discovery");
  await press("Close Add device");
  assert.doesNotMatch(text(page), /Pixel 9/);
  assert.deepEqual(writes, []);
});

test("the mounted page shows the snapshot, then each stream frame's board, and re-reads pools on a new rev", async (t) => {
  const { requests, mount } = rig(t, (url) => json(url.endsWith("/status") ? snapshot : poolAnswer));
  const page = await mount();
  assert.equal(FakeSource.all[0].url, "/api/modules/mobile-deploy-hub/stream");
  assert.match(text(page), /"S26"/);
  assert.match(text(page), /"emulators"/);
  await act(async () => FakeSource.all[0].emit("open"));
  assert.match(text(page), /"Live"/);

  // Same rev, no pools read: only the frame's render request can put the new board on screen.
  const gone = { ...live, hosts: { linux: {}, mac: {} }, registry: { rev: 7, resources: [live.registry.resources[1]] }, signals: { away: [{ resource: "frame-only-resource", flag_at: checked }] } };
  await act(async () => FakeSource.all[0].emit("status", { type: "status", seq: 2, status: gone }, "b-2"));
  await settle();
  assert.doesNotMatch(text(page), /"S26"/);
  assert.match(text(page), /frame-only-resource/);
  await act(async () => FakeSource.all[0].emit("status", { type: "status", seq: 3, status: { ...gone, signals: {} } }, "b-3"));
  await settle();
  assert.doesNotMatch(text(page), /frame-only-resource/);
  // The identity read happens once, when the board mounts; frames read nothing.
  const reads = () => requests.filter((url) => !url.endsWith("/identity"));
  assert.equal(requests.filter((url) => url.endsWith("/identity")).length, 1);
  assert.equal(reads().length, 2);

  // A new rev reads pools again.
  await act(async () => FakeSource.all[0].emit("status", { type: "status", seq: 4, status: { ...gone, registry: { ...gone.registry, rev: 8 } } }, "b-4"));
  await settle();
  assert.deepEqual(reads(), [
    "/api/modules/mobile-deploy-hub/status",
    "/api/modules/mobile-deploy-hub/pools",
    "/api/modules/mobile-deploy-hub/pools",
  ]);
  assert.equal(requests.filter((url) => url.endsWith("/identity")).length, 1);
  await act(async () => page.unmount());
  assert.equal(FakeSource.all[0].closed, true);
});

test("the history and capacity panel reads only when opened, on a window change or on Refresh; never on a frame or the tick", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.parse(checked) });
  const { requests, mount } = rig(t, (url) =>
    json(url.includes("/capacity?") ? capacityAnswer : url.includes("/utilisation?") ? utilisationAnswer : url.endsWith("/status") ? snapshot : poolAnswer),
  );
  const page = await mount();
  await act(async () => FakeSource.all[0].emit("open"));
  const reads = () => requests.filter((url) => /\/(capacity|utilisation)\?/.test(url));
  assert.deepEqual(reads(), [], "a closed panel reads nothing on mount");
  await act(async () => control(page, "History and capacity")[0].props.onClick());
  await settle();
  assert.deepEqual(reads(), ["/api/modules/mobile-deploy-hub/capacity?window=14", "/api/modules/mobile-deploy-hub/utilisation?window=14"]);
  assert.match(text(page), /One more device saves 3.5–4.4 hours of waiting per week/);

  // Frames and five ticks of the page clock re-render everything and read nothing.
  await act(async () => FakeSource.all[0].emit("status", { type: "status", seq: 2, status: live }, "b-2"));
  await settle();
  for (let i = 0; i < 5; i++) await act(async () => t.mock.timers.tick(1000));
  await settle();
  assert.equal(reads().length, 2);

  await act(async () => page.root.find((n) => n.type === "select").props.onChange({ target: { value: "7" } }));
  await settle();
  assert.deepEqual(reads().slice(2), ["/api/modules/mobile-deploy-hub/capacity?window=7", "/api/modules/mobile-deploy-hub/utilisation?window=7"]);
  await act(async () => control(page, "Refresh")[0].props.onClick());
  await settle();
  assert.deepEqual(reads().slice(4), ["/api/modules/mobile-deploy-hub/capacity?window=7", "/api/modules/mobile-deploy-hub/utilisation?window=7"]);
  // Closing reads nothing; reopening is an open, so it reads the chosen window again.
  await act(async () => control(page, "History and capacity")[0].props.onClick());
  assert.equal(reads().length, 6);
  await act(async () => control(page, "History and capacity")[0].props.onClick());
  await settle();
  assert.equal(reads().length, 8);
  assert.ok(reads().slice(6).every((url) => url.endsWith("window=7")));
});

test("on an older hub the mounted panel says the hub predates the capacity estimate and still shows utilisation", async (t) => {
  const { mount } = rig(t, (url) =>
    json(url.includes("/capacity?") ? capacityPredates : url.includes("/utilisation?") ? utilisationAnswer : url.endsWith("/status") ? snapshot : poolAnswer),
  );
  const page = await mount();
  await act(async () => control(page, "History and capacity")[0].props.onClick());
  await settle();
  assert.match(text(page), /The hub predates the capacity estimate/);
  assert.match(text(page), /S26 · phone · linux/);
  assert.match(text(page), /"S26"/, "the board still renders");
});

test("registration reads discovery and renders only after a stream frame", async (t) => {
  const writes: unknown[] = [];
  const { requests, mount } = rig(t, (url, init) => {
    if (init?.method === "POST") { writes.push(JSON.parse(String(init.body))); return json({ rev: 8, resource: { id: "res-pixel" } }, 201); }
    if (url.endsWith("/discovery")) return json({ source: { value: "live" }, discovery: { host: "linux", devices: [{ model: "Pixel 9", serial: "123", state: "device" }] } });
    return json(url.endsWith("/status") ? snapshot : poolAnswer);
  });
  const page = await mount();
  await act(async () => FakeSource.all[0].emit("open"));
  await act(async () => page.root.findAllByType("button").find(b => b.children.includes("Register a resource"))!.props.onClick());
  assert.equal(requests.filter(u => u.endsWith("/discovery")).length, 1);
  await act(async () => page.root.findAllByType("button").find(b => b.children.includes("Use this device"))!.props.onClick());
  await act(async () => page.root.findByType("form").props.onSubmit({ preventDefault() {} }));
  assert.deepEqual(writes[0], { kind: "phone", host: "linux", name: "pixel-9", identity: { serial: "123", model: "Pixel 9" } });
  assert.match(text(page), /Registered pixel-9 as res-pixel/);
  const next = { ...live, registry: { rev: 8, resources: [...live.registry.resources, { id: "res-pixel", name: "pixel-9", kind: "phone", host: "linux" }] } };
  await act(async () => FakeSource.all[0].emit("status", { type: "status", seq: 2, status: next }, "b-2"));
  await settle();
  assert.ok(page.root.findAllByType("h3").some(h => h.children.includes("pixel-9")));
});

test("each registered row on the mounted board offers Edit and Retire for its own Resource", async (t) => {
  const { mount } = rig(t, (url) => json(url.endsWith("/status") ? { ...snapshot, status: registryStatus } : poolAnswer));
  const page = await mount();
  await act(async () => FakeSource.all[0].emit("open"));
  const buttons = (label: string) => page.root.findAll((n) => n.type === "button" && n.children.join("") === label);
  assert.equal(buttons("Edit").length, 2);
  assert.equal(buttons("Retire").length, 2);
  assert.ok(buttons("Edit").every((b) => b.props.disabled === false));
  await act(async () => buttons("Edit")[1].props.onClick());
  assert.match(text(page), /Edit res-pixel/);
  assert.match(text(page), /Based on registry rev ","8"/);
  await act(async () => buttons("Retire")[0].props.onClick());
  assert.match(text(page), /Retire s26/);
  assert.match(text(page), /From devices.json: a hub/);
});

const control = (page: ReactTestRenderer, label: string) =>
  page.root.findAll((n) => n.type === "button" && n.children.join("") === label);
const nameField = (page: ReactTestRenderer) => page.root.find((n) => n.type === "input" && n.props.name === "name");

test("a stream that stops being live turns registry writes off on the mounted page; an open form keeps its values", async (t) => {
  const posts: unknown[] = [];
  const { mount } = rig(t, (url, init) => {
    if (init?.method === "POST") { posts.push(url); return json({ rev: 9, resource: { id: "res-pixel" } }); }
    return json(url.endsWith("/status") ? { ...snapshot, status: registryStatus } : poolAnswer);
  });
  const page = await mount();
  await act(async () => FakeSource.all[0].emit("open"));
  await act(async () => control(page, "Edit")[1].props.onClick());
  await act(async () => nameField(page).props.onChange({ target: { value: "pixel-10" } }));
  assert.equal(control(page, "Save")[0].props.disabled, false);

  await act(async () => FakeSource.all[0].emit("error"));
  await settle();
  assert.equal(control(page, "Register a resource")[0].props.disabled, true);
  assert.ok([...control(page, "Edit"), ...control(page, "Retire"), ...control(page, "Save")].every((b) => b.props.disabled === true));
  assert.match(text(page), /Hub API unreachable or stream not live: registry writes are off/);
  assert.equal(nameField(page).props.value, "pixel-10");
  await act(async () => page.root.findByType("form").props.onSubmit({ preventDefault() {} }));
  assert.deepEqual(posts, []);
});

test("an unknown edit on the mounted page holds Save until a stream frame moves the Registry rev; never resent", async (t) => {
  const posts: unknown[] = [];
  const { mount } = rig(t, (url, init) => {
    if (init?.method === "POST") { posts.push(JSON.parse(String(init.body))); return json({ code: "MDH_UNKNOWN", detail: "the write may have applied; timed out" }, 504); }
    return json(url.endsWith("/status") ? { ...snapshot, status: registryStatus } : poolAnswer);
  });
  const page = await mount();
  await act(async () => FakeSource.all[0].emit("open"));
  await act(async () => control(page, "Edit")[1].props.onClick());
  await act(async () => nameField(page).props.onChange({ target: { value: "pixel-10" } }));
  await act(async () => page.root.findByType("form").props.onSubmit({ preventDefault() {} }));
  await settle();
  assert.deepEqual(posts, [{ if_rev: 8, name: "pixel-10" }]);
  assert.match(text(page), /Outcome unknown: the write may have applied/);
  assert.equal(control(page, "Save")[0].props.disabled, true);

  const moved = { ...registryStatus, registry: { ...registryStatus.registry, rev: 9 } };
  await act(async () => FakeSource.all[0].emit("status", { type: "status", seq: 2, status: moved }, "b-2"));
  await settle();
  assert.match(text(page), /The Registry changed; check the board./);
  assert.equal(control(page, "Save")[0].props.disabled, false);
  assert.equal(nameField(page).props.value, "pixel-10");
  assert.equal(posts.length, 1);
});

// The page's Lease ids live in sessionStorage until resolved; the mounted page gets a fake one the test can read.
function fakeSession(t: TestContext) {
  const saved = g.sessionStorage;
  const store = new Map<string, string>();
  g.sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  t.after(() => {
    g.sessionStorage = saved;
  });
  return store;
}
const holdAnswer = (url: string) =>
  url.endsWith("/identity") ? json({ holder: "jaradd@gmail.com", own: [own] }) : json(url.endsWith("/status") ? { ...snapshot, status: holdsStatus } : holdPools);
const row = (page: ReactTestRenderer, name: string) =>
  page.root.findAll((n) => n.type === "article" && n.findAll((h) => h.type === "h3" && h.children[0] === name).length > 0)[0];

test("a Lease taken from a row on the mounted page: stored id, no wait, the success line, then the frame renders the Hold", async (t) => {
  const store = fakeSession(t);
  const posts: { url: string; body: Record<string, unknown>; stored: number }[] = [];
  const { requests, mount } = rig(t, (url, init) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push({ url, body, stored: store.get("mdh-lease-ids")?.includes(body.id) ? 1 : 0 });
      return json({ lease_id: body.id, resource: "s26", expires_at: "2026-12-10T13:00:00Z" });
    }
    return holdAnswer(url);
  });
  const page = await mount();
  await act(async () => FakeSource.all[0].emit("open"));
  assert.equal(requests.filter((url) => url.endsWith("/identity")).length, 1);
  await act(async () => control(page, "Lease")[1].props.onClick());
  const form = row(page, "S26").find((n) => n.type === "form");
  await act(async () => form.find((n) => n.type === "input" && n.props.name === "why").props.onChange({ target: { value: "qa" } }));
  await act(async () => form.props.onSubmit({ preventDefault() {} }));
  await settle();
  assert.equal(posts.length, 1);
  const id = String(posts[0].body.id);
  assert.equal(posts[0].url, "/api/modules/mobile-deploy-hub/leases");
  assert.equal(posts[0].stored, 1, "the id was in sessionStorage when the POST left");
  assert.equal("wait_ms" in posts[0].body, false);
  assert.equal(store.get("mdh-lease-ids")?.includes(id) ?? false, false, "forgotten once answered");
  assert.match(text(page), new RegExp(`Leased s26 as ${id}`));

  const taken = structuredClone(holdsStatus);
  Object.assign(taken.hosts.linux.locks[1], { lease_id: id, holder: own, why: "qa" });
  await act(async () => FakeSource.all[0].emit("status", { type: "status", seq: 2, status: taken }, "b-2"));
  await settle();
  assert.equal(control(page, "Release").length, 2, "the new own Lease offers Release on the frame");
  assert.equal(requests.filter((url) => url.endsWith("/identity")).length, 1);
});

test("an unknown take on the mounted page is held until a stream frame shows its id; never resent", async (t) => {
  fakeSession(t);
  const posts: Record<string, unknown>[] = [];
  const { requests, mount } = rig(t, (url, init) => {
    if (init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)));
      return json({ code: "MDH_UNKNOWN", detail: "the write may have applied; timed out" }, 504);
    }
    // The read-back proves nothing yet: only the frame settles it.
    if (url.includes("/leases/")) return json({ code: "HUB_LEASE_NOT_FOUND", reason: "unknown", detail: "no such lease", exit: 1 }, 404);
    return holdAnswer(url);
  });
  const page = await mount();
  await act(async () => FakeSource.all[0].emit("open"));
  await act(async () => control(page, "Lease")[1].props.onClick());
  const form = row(page, "S26").find((n) => n.type === "form");
  await act(async () => form.find((n) => n.type === "input" && n.props.name === "why").props.onChange({ target: { value: "qa" } }));
  await act(async () => form.props.onSubmit({ preventDefault() {} }));
  await settle();
  const id = String(posts[0].id);
  assert.equal(requests.filter((url) => url.endsWith(`/leases/${id}`)).length, 1);
  assert.match(text(page), /In progress: the outcome is unknown/);
  assert.equal(control(page, "Lease")[1].props.disabled, true);

  const taken = structuredClone(holdsStatus);
  taken.hosts.linux.locks[1].lease_id = id;
  await act(async () => FakeSource.all[0].emit("status", { type: "status", seq: 2, status: taken }, "b-2"));
  await settle();
  assert.match(text(page), new RegExp(`Taken: the board shows ${id}`));
  assert.equal(posts.length, 1);
});

test("a stream that stops being live turns hold actions off on the mounted page", async (t) => {
  fakeSession(t);
  const { mount } = rig(t, holdAnswer);
  const page = await mount();
  await act(async () => FakeSource.all[0].emit("open"));
  assert.ok(control(page, "Release").every((b) => b.props.disabled === false));
  await act(async () => FakeSource.all[0].emit("error"));
  await settle();
  assert.match(text(page), /Hub API unreachable or stream not live: hold actions are off/);
  assert.ok([...control(page, "Lease"), ...control(page, "Release"), ...control(page, "Extend"), ...control(page, "Force-release…")].every((b) => b.props.disabled === true));
});

test("the existing tick flips a signal without a frame or fetch", async (t) => {
  const now = Date.parse(checked);
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now });
  const status = { ...live, signals: { starving: [{ resource: "s26", starving_at: new Date(now + 500).toISOString() }] } };
  const { requests, mount } = rig(t, url => json(url.endsWith("/status") ? { ...snapshot, status } : poolAnswer));
  const page = await mount();
  assert.match(text(page), /"waiting"/);
  const before = requests.length;
  await act(async () => t.mock.timers.tick(1000));
  assert.match(text(page), /"starving"/);
  assert.equal(requests.length, before);
});

test("a failed first read shows the problem in the placeholder and the status source as down", async (t) => {
  const { mount } = rig(t, () => json({ code: "MDH_HUB_DOWN", detail: "connect ECONNREFUSED", status: 502 }, 502));
  const page = await mount();
  assert.match(text(page), /Hub unavailable: MDH_HUB_DOWN: connect ECONNREFUSED/);
  const status = page.root.findAll(
    (node) => node.type === "li" && String(node.props.title ?? "").startsWith("status is down"),
  );
  assert.equal(status.length, 1);
});

// AD-66 Display (mobile-deploy-hub DW-37): holders are shown as given, never mapped to an agent, pane, project or the
// signed-in person's email, on every surface that names one; the page reads only its module (a repo link would use only
// GET /api/modules/projects, and the page links no repo to a project: display-contract.test.ts pins the sources).
/** Every string a rendered subtree carries: its text and its string props (a dialog's title, a button's label). */
function strings(node: ReactTestInstance): string {
  const own = Object.values(node.props).filter((v): v is string => typeof v === "string");
  return [...own, ...node.children.map((c) => (typeof c === "string" ? c : strings(c)))].join("\u0000");
}
test("every surface of the mounted page shows each holder exactly as the hub gave it and reads only its own module", async (t) => {
  // Each holder is unique to one surface, carries case and surrounding spaces, and is shaped like something a page might
  // be tempted to map it to: an agent pane, a project id, a host the identity maps to the signed-in email.
  const bait = {
    boardPane: "  Hermes:BaitPM/Pane-7  ",
    boardProject: "  Bait-Project  ",
    boardWaiter: "  Mixed.Case@Example.ORG  ",
    ownMapped: "delorenj@mommymac.local",
    signalProject: "  Signal-Bait.Project  ",
    capacityPane: "  Hermes:CapBait/Pane-2  ",
    capacityProject: "  Cap-Bait.Project  ",
  };
  const status = structuredClone(holdsStatus) as typeof holdsStatus & { signals: unknown };
  status.hosts.linux.locks[1].holder = bait.boardPane;
  status.hosts.linux.locks[4].holder = bait.boardProject;
  status.hosts.linux.waiters[1].holder = bait.boardWaiter;
  const signals = structuredClone(signalled.signals);
  signals.starving[0].claimant!.holder = bait.ownMapped;
  signals.pending[0].holds![1].holder = bait.signalProject;
  status.signals = signals;
  const capacity = structuredClone(capacityAnswer);
  const target = capacity.capacity.targets[0] as { starved: { claimant: { holder: string } }[]; pending: { holds: { holder: string }[] }[] };
  target.starved[0].claimant.holder = bait.capacityPane;
  target.pending[0].holds[0].holder = bait.capacityProject;

  const { requests, mount } = rig(t, (url) =>
    url.endsWith("/identity")
      ? json({ holder: "jaradd@gmail.com", own: ["jaradd@gmail.com", own, bait.ownMapped] })
      : json(url.includes("/capacity?") ? capacity : url.includes("/utilisation?") ? utilisationAnswer : url.endsWith("/status") ? { ...snapshot, status } : holdPools),
  );
  const page = await mount();
  await act(async () => FakeSource.all[0].emit("open"));
  await act(async () => control(page, "History and capacity")[0].props.onClick());
  await settle();

  const seen = (where: string, node: ReactTestInstance, holder: string) => assert.ok(strings(node).includes(holder), `${where}: ${JSON.stringify(holder)} is shown as given`);
  seen("the S26 row", row(page, "S26"), bait.boardPane);
  seen("the emulator row", row(page, "emulator"), bait.boardProject);

  seen("the phone Pool's request", row(page, "phone"), bait.boardWaiter);
  const strip = page.root.findByType(SignalsStrip);
  seen("the signals strip", strip, bait.ownMapped);
  seen("the signals strip", strip, bait.signalProject);
  const panel = page.root.findByType(CapacityPanel);
  seen("the capacity panel", panel, bait.capacityPane);
  seen("the capacity panel", panel, bait.capacityProject);
  // The confirm a Lease held by someone else asks for names its holder as given.
  await act(async () => row(page, "S26").find((n) => n.type === "button" && n.children.join("") === "Force-release…").props.onClick());
  seen("the S26 force-release confirm", row(page, "S26").findByType(ConfirmDialog), bait.boardPane);

  const markup = text(page);
  assert.ok(!markup.includes("jaradd@gmail.com"), "an own-mapped holder is never shown as the signed-in person's email");
  for (const holder of Object.values(bait)) assert.ok(!markup.includes(JSON.stringify(holder.trim().toLowerCase()).slice(1, -1)) || holder.trim() === holder.trim().toLowerCase(), `${holder} is not case-folded`);

  // The page's own content, not the shell around it (its skip link and nav are the shell's).
  const content = page.root.find((n) => n.props.id === "hub-content" && typeof n.type === "string");
  const hrefs = content.findAll((n) => typeof n.props.href === "string").map((n) => String(n.props.href));
  assert.ok(hrefs.length > 0);
  for (const href of hrefs) assert.match(href, /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+$/, `${href}: the only link is a deploy run's`);
  for (const url of [...requests, ...FakeSource.all.map((s) => s.url)]) assert.ok(url.startsWith("/api/modules/mobile-deploy-hub/"), `${url}: no project, agent or pane lookup`);
});

const addText = (page: ReactTestRenderer) => { const walk = (n: ReactTestInstance | string): string => typeof n === "string" ? n : n.children.map(walk).join(" "); return walk(page.root.findByProps({ "aria-label": "Add device" })); };

for (const type of ["phone", "tablet"] as const) test(`Add device ${type} is pending until the hub reply, then shows Registry readback and replay`, async (t) => {
  const name = type === "phone" ? "pixel-test" : "tablet-test";
  const model = type === "phone" ? "Pixel 9" : "Pixel Tablet";
  const serial = type === "phone" ? "ABC123" : "TAB456";
  const writes: Array<{ attempt: number; kind: string }> = [];
  let outcome: "pending" | "confirmed" = "pending";
  let already = false;
  const display = type === "phone" ? "Pixel Test bench" : "Tablet Test bench";
  const resource = { id: "res-test", name, display_name: display, kind: type, host: "linux", serial, model };
  const { mount, requests } = rig(t, (url, init) => {
    if (url.endsWith("/discovery")) return json({ source: { value: "live" }, discovery: { devices: [{ id: serial, serial, model, state: "device" }] } });
    if (url.endsWith("/enrollments") && init?.method === "POST") {
      writes.push(JSON.parse(String(init.body)));
      return json({ state: "pending", command_id: "one", receipt: { stream: "BLOODBANK_COMMANDS", seq: 1 } }, 202);
    }
    if (url.endsWith("/enrollments")) return json({ name_rules: { pattern: "^[a-z0-9]+(-[a-z0-9]+)*$", max: 28, reserved: ["phone", "adb"] }, resources: outcome === "confirmed" ? [resource] : [] });
    if (url.includes("/enrollments/outcome")) return json({ outcome: writes.length ? { state: outcome, device_id: outcome === "confirmed" ? resource.id : undefined, already_enrolled: already } : null, attempt: writes.at(-1)?.attempt ?? 1 });
    if (url.endsWith("/identity/verify")) return json({ outcome: "verified", verified: true, checked_at: new Date().toISOString(), observed: { serial, model } });
    return json(url.endsWith("/status") ? snapshot : poolAnswer);
  });
  const page = await mount();
  const button = (label: string) => page.root.findAllByType("button").find(b => b.children.includes(label))!;
  await act(async () => button("Add device").props.onClick());
  assert.equal(writes.length, 0);
  await act(async () => button("Verify identity").props.onClick());
  await act(async () => page.root.findByProps({ "aria-label": "Registry name" }).props.onChange({ target: { value: name } }));
  await act(async () => page.root.findByProps({ "aria-label": "Display name" }).props.onChange({ target: { value: display } }));
  await act(async () => page.root.findByType("select").props.onChange({ target: { value: type } }));
  await act(async () => button("Register").props.onClick());
  assert.deepEqual(writes.map(w => [w.kind, w.attempt]), [[type, 1]]);
  assert.match(addText(page), /Enrollment pending hub confirmation/);
  assert.doesNotMatch(addText(page), /Confirmed: /);
  outcome = "confirmed";
  await act(async () => button("Check outcome").props.onClick());
  assert.match(addText(page), new RegExp(`Confirmed:[ ]+${display}`));
  assert.match(addText(page), new RegExp(type));
  assert.match(addText(page), /Already enrolled:\s+false/);
  already = true;
  await act(async () => button("Replay enrollment").props.onClick());
  assert.deepEqual(writes.map(w => w.attempt), [1, 2]);
  assert.match(addText(page), /Already enrolled:\s+true/);
  await act(async () => button("Close Add device").props.onClick());
  await act(async () => button("Add device").props.onClick());
  assert.match(addText(page), new RegExp(`${display}.*${name}.*—[ ]+${type}`));
  assert.equal(writes.length, 2, "refresh and reopen only read");
  assert.ok(requests.some(url => url.includes("/enrollments/outcome")));
});

test("Add device shows unauthorized, iOS and failed or unavailable verification without registration", async (t) => {
  let available = true;
  const writes: string[] = [];
  const { mount } = rig(t, (url, init) => {
    if (init?.method === "POST") {
      writes.push(url);
      return available ? json({ outcome: "identity_mismatch", verified: false, checked_at: new Date().toISOString(), observed: { serial: "OTHER", model: "Other" } }) : json({ error: "hub down" }, 502);
    }
    if (url.endsWith("/discovery")) return json({ source: { value: "live" }, discovery: { devices: [
      { id: "OTHER", state: "unauthorized", model: "Phone" }, { id: "ABC123", state: "device", serial: "ABC123", model: "Pixel 9" },
    ] } });
    if (url.endsWith("/enrollments")) return json({ resources: [] });
    return json(url.endsWith("/status") ? snapshot : poolAnswer);
  });
  const page = await mount();
  const button = (label: string) => page.root.findAllByType("button").find(b => b.children.includes(label))!;
  await act(async () => button("Add device").props.onClick());
  assert.match(addText(page), /Needs pairing \(HOLOC-83\)/);
  assert.match(addText(page), /platform_unavailable/);
  await act(async () => button("Verify identity").props.onClick());
  assert.match(addText(page), /Verification is missing, stale or failed\s+: identity_mismatch/);
  assert.equal(button("Register").props.disabled, true);
  available = false;
  await act(async () => button("Refresh discovery").props.onClick());
  await act(async () => button("Verify identity").props.onClick());
  assert.match(addText(page), /Hub discovery or verification unavailable/);
  assert.equal(writes.every(url => url.endsWith("/identity/verify")), true);
});

test("Add device keeps failed and unavailable owner replies separate from pending and success", async (t) => {
  let state: "failed" | "unavailable" = "failed";
  const { mount } = rig(t, (url) => {
    if (url.endsWith("/discovery")) return json({ source: { value: "live" }, discovery: { devices: [] } });
    if (url.endsWith("/enrollments")) return json({ name_rules: { pattern: "^[a-z0-9]+(-[a-z0-9]+)*$", max: 28, reserved: ["phone", "adb"] }, resources: [{ id: "res-test", name: "pixel-test", display_name: "Pixel Test bench", kind: "phone", host: "linux", serial: "ABC123", model: "Pixel 9" }] });
    if (url.endsWith("/identity/verify")) return json({ outcome: "verified", verified: true, checked_at: new Date().toISOString(), observed: { serial: "ABC123", model: "Pixel 9" } });
    if (url.includes("/enrollments/outcome")) return json({ outcome: { state, error: { code: state === "failed" ? "device_unreachable" : "host_unavailable", message: "hub says so", retryable: state === "failed" } }, attempt: 1 });
    return json(url.endsWith("/status") ? snapshot : poolAnswer);
  });
  const page = await mount();
  const button = (label: string) => page.root.findAllByType("button").find(b => b.children.includes(label))!;
  await act(async () => button("Add device").props.onClick());
  await act(async () => button("Verify for replay").props.onClick());
  assert.match(addText(page), /Enrollment failed:  device_unreachable/);
  assert.equal(button("Retry enrollment").props.disabled, false);
  state = "unavailable";
  await act(async () => button("Check outcome").props.onClick());
  assert.match(addText(page), /Enrollment unavailable:  host_unavailable/);
  assert.equal(button("Retry enrollment").props.disabled, true);
  assert.doesNotMatch(addText(page), /Confirmed:/);
});

test("Add device validates Hub slug rules separately from the human display name", async (t) => {
  const writes: string[] = [];
  const { mount } = rig(t, (url, init) => {
    if (url.endsWith("/identity/verify")) return json({ outcome: "verified", verified: true, checked_at: new Date().toISOString(), observed: { serial: "ABC123", model: "Pixel 9" } });
    if (init?.method === "POST") { writes.push(url); return json({ state: "pending" }, 202); }
    if (url.endsWith("/enrollments")) return json({ resources: [], name_rules: { pattern: "^[a-z0-9]+(-[a-z0-9]+)*$", max: 28, reserved: ["phone", "res-*", "emulator-<n>"] } });
    if (url.endsWith("/discovery")) return json({ source: { value: "live" }, discovery: { devices: [{ id: "ABC123", serial: "ABC123", model: "Pixel 9", state: "device" }] } });
    return json(url.endsWith("/status") ? snapshot : poolAnswer);
  });
  const page = await mount();
  const button = (label: string) => page.root.findAllByType("button").find(b => b.children.includes(label))!;
  await act(async () => button("Add device").props.onClick());
  await act(async () => button("Verify identity").props.onClick());
  await act(async () => page.root.findByProps({ "aria-label": "Display name" }).props.onChange({ target: { value: "Pixel_Test lab bench" } }));
  for (const name of ["Pixel_Test", "a".repeat(29), "phone", "res-new", "emulator-7", "bad--slug"]) {
    await act(async () => page.root.findByProps({ "aria-label": "Registry name" }).props.onChange({ target: { value: name } }));
    assert.equal(button("Register").props.disabled, true, name);
    assert.match(addText(page), /reserved names are unavailable/);
  }
  await act(async () => page.root.findByProps({ "aria-label": "Registry name" }).props.onChange({ target: { value: "pixel-test" } }));
  assert.equal(button("Register").props.disabled, false);
  assert.equal(page.root.findByProps({ "aria-label": "Display name" }).props.value, "Pixel_Test lab bench");
  assert.equal(writes.length, 0);
});
