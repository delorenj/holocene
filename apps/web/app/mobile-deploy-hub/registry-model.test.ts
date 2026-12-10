import { test } from "node:test";
import assert from "node:assert/strict";
import {
  capabilityPatch,
  editBody,
  emptyForm,
  formForResource,
  parseCapabilities,
  parseDiscovery,
  prefillFromDevice,
  problemLines,
  registerBody,
  retireBody,
  unresolved,
} from "./registry-model";
import { parseStatus } from "./board-model";
import { registryStatus } from "./fixtures";

const plain = <T extends object>(value: T) => JSON.parse(JSON.stringify(value));

test("Capabilities read like the CLI's --cap, and a malformed line throws", () => {
  assert.deepEqual(plain(parseCapabilities("nfc=true\nslots=2\nlabel=0123\n\n big=false \nurl=a=b")), { nfc: true, slots: 2, label: "0123", big: false, url: "a=b" });
  assert.throws(() => parseCapabilities("nfc=true\nnfc"), /line 2: say it as key=value/);
  assert.throws(() => parseCapabilities("=x"), /line 1/);
  assert.throws(() => parseCapabilities("x="), /line 1/);
});

test("the edit patch removes with null and sets what changed", () => {
  assert.deepEqual(plain(capabilityPatch({ nfc: true, a: "x" }, { a: "y", b: 1 })), { nfc: null, a: "y", b: 1 });
  assert.deepEqual(plain(capabilityPatch({ nfc: true }, { nfc: true })), {});
  // A stored string that reads back as a boolean or number is unchanged when its line is untouched.
  assert.deepEqual(plain(capabilityPatch({ flag: "true", n: "2" }, parseCapabilities("flag=true\nn=2"))), {});
});

test("parseStatus keeps the Registry fields the forms prefill from", () => {
  const parsed = parseStatus(registryStatus);
  assert.ok(parsed.ok);
  const [s26, pixel] = parsed.status.registry.resources;
  assert.deepEqual([s26.registered, s26.seeded, s26.seedMissing, s26.retiredAt], [true, true, false, null]);
  assert.deepEqual(pixel.identity, { serial: "3A1", model: "Pixel 9" });
  assert.deepEqual(pixel.capabilities, { nfc: true, slots: 2 });
  assert.deepEqual(formForResource(pixel), { ...emptyForm(), name: "pixel", serial: "3A1", model: "Pixel 9", capabilities: "nfc=true\nslots=2" });
});

test("register, edit and retire bodies carry only what the hub needs", () => {
  const parsed = parseStatus(registryStatus);
  assert.ok(parsed.ok);
  const pixel = parsed.status.registry.resources[1];
  assert.deepEqual(plain(registerBody({ ...emptyForm(), kind: "ios-lane", host: "mac", name: "lane" })), { kind: "ios-lane", name: "lane", host: "mac" });
  assert.deepEqual(plain(registerBody({ ...emptyForm(), name: "p", model: "P9", capabilities: "nfc=true", why: "w" })), { kind: "phone", name: "p", host: "linux", identity: { model: "P9" }, capabilities: { nfc: true }, why: "w" });
  const form = formForResource(pixel);
  assert.deepEqual(editBody(pixel, form, 8), { if_rev: 8 });
  assert.deepEqual(plain(editBody(pixel, { ...form, name: "pixel-10", capabilities: "slots=3", serial: "" }, 8)), { if_rev: 8, name: "pixel-10", capabilities: { nfc: null, slots: 3 }, identity: { model: "Pixel 9" } });
  assert.deepEqual(retireBody({ ...emptyForm(), why: "" }, 8), { if_rev: 8 });
  assert.deepEqual(retireBody({ ...emptyForm(), why: "dead" }, 8), { if_rev: 8, why: "dead" });
});

test("discovery answers, device prefill, the unknown bound and problem lines", () => {
  const read = parseDiscovery({ source: { value: "live" }, discovery: { host: "linux", note: "no adb server", devices: [{ id: "192.168.1.9:5555", serial: "3A1", model: "Pixel 9", state: "device" }, "junk"] }, predates: [] });
  assert.deepEqual([read.host, read.note, read.predates, read.devices.length], ["linux", "no adb server", false, 2]);
  assert.equal(parseDiscovery({ discovery: null, predates: ["route"] }).predates, true);
  assert.deepEqual(prefillFromDevice({ serial: "3A1", model: "Pixel 9" }, "linux"), { kind: "phone", host: "linux", name: "pixel-9", model: "Pixel 9", serial: "3A1" });
  assert.equal(unresolved({ rev: 7, at: 0 }, 7, 54_999), "waiting");
  assert.equal(unresolved({ rev: 7, at: 0 }, 8, 1), "changed");
  assert.equal(unresolved({ rev: 7, at: 0 }, 7, 55_000), "expired");
  assert.deepEqual(problemLines({ type: "urn:x", holder: "s26", detail: "d", code: "HUB_REGISTRY_DUPLICATE", reason: "serial", exit: 2 }), ["code: HUB_REGISTRY_DUPLICATE", "reason: serial", "detail: d", "exit: 2", "type: urn:x", "holder: s26"]);
});
