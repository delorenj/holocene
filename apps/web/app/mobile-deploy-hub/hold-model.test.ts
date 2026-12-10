import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStatus, type HubStatus, type Row } from "./board-model";
import { holdsStatus, own } from "./fixtures";
import {
  GRACE_MS,
  HOLD_BOUND_MS,
  cancelWrite,
  extendWrite,
  forceWrite,
  holdActions,
  isEmulatorTarget,
  leaseBody,
  leaseStore,
  mintLeaseId,
  parseMinutes,
  releaseWrite,
  reservationWrite,
  resolutionText,
  resolveHold,
  runLink,
  successLine,
  waiterActions,
  type PendingHold,
} from "./hold-model";

const P = "/api/modules/mobile-deploy-hub/";
function status(doc: unknown = holdsStatus): HubStatus {
  const parsed = parseStatus(doc);
  assert.ok(parsed.ok);
  return parsed.status;
}
const linux = () => status().hosts.linux;
const lock = (name: string) => linux().locks.find((r) => r.lock === name)!;
const waiter = (id: string) => linux().waiters.find((r) => r.leaseId === id)!;

test("a lease id is l- or e- plus 12 lowercase hex from getRandomValues, and never one already used", () => {
  const fill = (byte: number) => (bytes: Uint8Array) => bytes.fill(byte);
  assert.equal(mintLeaseId("l", () => false, fill(0xab)), "l-abababababab");
  assert.equal(mintLeaseId("e", () => false, fill(0x01)), "e-010101010101");
  let calls = 0;
  const id = mintLeaseId("l", (candidate) => candidate === "l-000000000000", (bytes) => bytes.fill(calls++ === 0 ? 0 : 0xff));
  assert.equal(id, "l-ffffffffffff");
  assert.throws(() => mintLeaseId("l", () => true, fill(0)), /could not mint/);
  // The real source: crypto.getRandomValues.
  const seen = new Set<string>();
  for (let i = 0; i < 50; i++) seen.add(mintLeaseId("l", (c) => seen.has(c)));
  assert.equal(seen.size, 50);
  assert.ok([...seen].every((x) => /^l-[0-9a-f]{12}$/.test(x)));
});

test("a take has no wait: id, target, for_ms and why only; minutes are whole and above 0; the emulator is an e- take", () => {
  const body = leaseBody({ id: "l-0123456789ab", target: "s24", minutes: parseMinutes("60"), why: "qa" });
  assert.deepEqual(body, { id: "l-0123456789ab", resource: "s24", for_ms: 3_600_000, why: "qa" });
  assert.equal("wait_ms" in body, false);
  for (const bad of ["", "0", "-1", "1.5", "x"]) assert.throws(() => parseMinutes(bad), /whole number/);
  assert.equal(isEmulatorTarget("emulator", null), true);
  assert.equal(isEmulatorTarget("anything", "emulator-pool"), true);
  assert.equal(isEmulatorTarget("phone", "named"), false);
});

test("each Hold write names its path, its fixed fields and its class bound (AD-64)", () => {
  const s24 = lock("s24");
  assert.deepEqual(releaseWrite(s24, "s24"), { key: "hold:l-000000000024", path: `${P}leases/l-000000000024/release`, body: { resource: "s24" }, pending: { kind: "release", leaseId: "l-000000000024", boundMs: 25_000 } });
  assert.deepEqual(extendWrite(s24, "s24", 30).body, { resource: "s24", for_ms: 1_800_000 });
  assert.deepEqual(extendWrite(s24, "s24", 30, "demo").body, { resource: "s24", for_ms: 1_800_000, override: { why: "demo" } });
  assert.equal(extendWrite(s24, "s24", 30).pending.expiresAt, "2026-12-10T12:50:00Z");
  const other = forceWrite(lock("adb"), "s26", "stuck");
  assert.equal(other.path, `${P}leases/l-000000000026/force-release`);
  assert.deepEqual(other.body, { resource: "s26", why: "stuck" });
  assert.equal(other.pending.boundMs, HOLD_BOUND_MS.write);
  // A Hold on an emulator slot goes by its slot, with only why, on the slot force-release's own bound.
  const slot = forceWrite(lock("emulator-2"), "emulator", "stuck");
  assert.equal(slot.path, `${P}leases/emulator-2/force-release`);
  assert.deepEqual(slot.body, { why: "stuck" });
  assert.equal(slot.pending.boundMs, 210_000);
  const reservation = linux().reservations[0];
  const r = reservationWrite(reservation, "dead run");
  assert.equal(r.path, `${P}reservations/delorenj--holocene--48502787598/force-release`);
  assert.deepEqual(r.body, { name: "res-auto", why: "dead run" });
  assert.deepEqual(cancelWrite(waiter("l-0000000000w1"), "s24").body, { resource: "s24" });
  assert.equal(cancelWrite(waiter("l-0000000000w1"), "s24").path, `${P}requests/l-0000000000w1/cancel`);
  assert.deepEqual(cancelWrite(waiter("l-0000000000p1"), "phone", "not needed").body, { resource: "phone", pool: "phone", why: "not needed" });
  const match = { ...waiter("l-0000000000p1"), pool: "match:kind=phone" } as Row;
  assert.deepEqual(cancelWrite(match, "match:kind=phone").body, { resource: "s24", pool: "match:kind=phone" });
});

test("a row offers by its Hold: own Lease, another's Lease, a Reservation, a Job Hold's run link, nothing before identity", () => {
  assert.deepEqual(holdActions(lock("s24"), [own]), { kind: "own" });
  assert.deepEqual(holdActions(lock("s24"), []), { kind: "other" });
  assert.deepEqual(holdActions(lock("adb"), [own]), { kind: "other" });
  assert.deepEqual(holdActions(lock("s24"), null), { kind: "loading" });
  assert.deepEqual(holdActions(linux().reservations[0], [own]), { kind: "reservation" });
  assert.deepEqual(holdActions(lock("res-auto"), [own]), { kind: "job", link: "https://github.com/delorenj/holocene/actions/runs/48502787598" });
  assert.deepEqual(holdActions(lock("res-local"), [own]), { kind: "job", link: null });
  assert.deepEqual(waiterActions(waiter("l-0000000000w1")), { kind: "cancel" });
  assert.deepEqual(waiterActions(linux().waiters[2]), { kind: "job", link: "https://github.com/delorenj/holocene/actions/runs/48502787599" });
  assert.equal(runLink("app", "1"), null);
  assert.equal(runLink("delorenj/holocene", null), null);
  assert.equal(runLink("delorenj/holocene", "1;x"), null);
});

test("the board counts who waits for a Resource: its own queue and Pool requests standing in its locks", async () => {
  const { buildBoard } = await import("./board-model");
  const rows = buildBoard(status(), [], Date.parse("2026-12-10T12:00:00Z"))[0].resources;
  assert.equal(rows.find((r) => r.resource.id === "s24")!.waiters, 2);
  assert.equal(rows.find((r) => r.resource.id === "s26")!.waiters, 1);
  assert.equal(rows.find((r) => r.resource.id === "res-auto")!.waiters, 1);
  assert.equal(rows.find((r) => r.resource.id === "emulator")!.waiters, 0);
  assert.equal(linux().reservations[0].runKey, "delorenj--holocene--48502787598");
  assert.equal(waiter("l-0000000000p1").request, "l-0000000000p1");
});

test("a lost answer resolves from the board, or reads not taken after its bound plus 30 s", () => {
  const at = Date.parse("2026-12-10T12:00:00Z");
  const take: PendingHold = { kind: "lease", leaseId: "l-0123456789ab", at, boundMs: 25_000 };
  const shown = structuredClone(holdsStatus);
  shown.hosts.mac.locks = [{ resource: "ios-lane", lock: "mac-ios", kind: "lease", lease_id: "l-0123456789ab", holder: own } as never];
  assert.equal(resolveHold(take, status(), at + 1000), "waiting");
  assert.equal(resolveHold(take, status(shown), at + 1000), "applied");
  assert.equal(resolveHold(take, status(), at + 25_000 + GRACE_MS - 1), "waiting");
  assert.equal(resolveHold(take, status(), at + 25_000 + GRACE_MS), "expired");
  assert.equal(resolutionText(take, "expired"), "Not taken: the board has not shown l-0123456789ab in 55 s.");
  assert.equal(resolveHold({ ...take, boundMs: HOLD_BOUND_MS.emulatorTake }, status(), at + 60_000), "waiting");

  const release: PendingHold = { kind: "release", leaseId: "l-000000000024", at, boundMs: 25_000 };
  assert.equal(resolveHold(release, status(), at), "waiting");
  const released = structuredClone(holdsStatus);
  released.hosts.linux.locks = released.hosts.linux.locks.filter((r) => r.lease_id !== "l-000000000024");
  assert.equal(resolveHold(release, status(released), at), "waiting", "the phone row still names the Lease");
  released.hosts.linux.phones = released.hosts.linux.phones.filter((r) => r.lease_id !== "l-000000000024");
  assert.equal(resolveHold(release, status(released), at), "applied");

  const extend: PendingHold = { kind: "extend", leaseId: "l-000000000024", expiresAt: "2026-12-10T12:50:00Z", at, boundMs: 25_000 };
  assert.equal(resolveHold(extend, status(), at), "waiting");
  const later = structuredClone(holdsStatus);
  later.hosts.linux.locks[0].expires_at = "2026-12-10T13:20:00Z";
  assert.equal(resolveHold(extend, status(later), at), "applied");
  assert.equal(resolveHold(extend, status(released), at), "gone");

  const slot: PendingHold = { kind: "force", leaseId: "e-0000000000e2", lock: "emulator-2", at, boundMs: 210_000 };
  assert.equal(resolveHold(slot, status(), at + 200_000), "waiting");
  assert.equal(resolveHold(slot, status(), at + 240_000), "expired");
  const torn = structuredClone(holdsStatus);
  torn.hosts.linux.locks = torn.hosts.linux.locks.filter((r) => r.lock !== "emulator-2");
  torn.hosts.linux.emulators = [];
  assert.equal(resolveHold(slot, status(torn), at), "applied");

  const reservation: PendingHold = { kind: "reservation", leaseId: null, runKey: "delorenj--holocene--48502787598", lock: "res-auto", at, boundMs: 25_000 };
  assert.equal(resolveHold(reservation, status(), at), "waiting");
  assert.equal(resolveHold(reservation, status({ ...holdsStatus, hosts: { ...holdsStatus.hosts, linux: { ...holdsStatus.hosts.linux, reservations: [] } } }), at), "applied");
  const cancel: PendingHold = { kind: "cancel", leaseId: "l-0000000000w1", at, boundMs: 25_000 };
  assert.equal(resolveHold(cancel, status(), at), "waiting");
  assert.equal(resolveHold(cancel, status({ ...holdsStatus, hosts: { ...holdsStatus.hosts, linux: { ...holdsStatus.hosts.linux, waiters: [] } } }), at), "applied");
});

test("success lines read the hub's answer shapes", () => {
  assert.equal(successLine("lease", { lease_id: "l-0123456789ab", expires_at: "2026-12-10T13:00:00Z" }, "s24"), "Leased s24 as l-0123456789ab until 2026-12-10T13:00:00Z");
  assert.equal(successLine("lease", { lease_id: "l-0123456789ab", resource: "s26", expires_at: "2026-12-10T13:00:00Z" }, "phone"), "Leased s26 from phone as l-0123456789ab until 2026-12-10T13:00:00Z");
  assert.equal(successLine("extend", { lease_id: "l-1", expires_at: "T" }), "Extended l-1 until T");
  assert.equal(successLine("release", { lease_id: "l-1", outcome: "released" }), "Released l-1: released");
  assert.equal(successLine("force", { lease_id: "l-1", holder: "agent" }), "Force-released l-1 (held by agent)");
  assert.equal(successLine("reservation", { run_key: "a--b--1" }), "Cancelled reservation a--b--1");
  assert.equal(successLine("cancel", { request_id: "l-2" }), "Cancelled request l-2");
});

test("the take store keeps ids in sessionStorage until forgotten, drops malformed entries, and survives blocked storage", (t) => {
  const g = globalThis as Record<string, unknown>;
  const saved = g.sessionStorage;
  t.after(() => {
    g.sessionStorage = saved;
  });
  const map = new Map<string, string>();
  g.sessionStorage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => map.set(k, v), removeItem: (k: string) => map.delete(k) };
  leaseStore.remember("l-0123456789ab", { target: "s24", host: "linux", at: 1, boundMs: 25_000 });
  assert.equal(leaseStore.has("l-0123456789ab"), true);
  assert.deepEqual(JSON.parse(map.get("mdh-lease-ids")!), { "l-0123456789ab": { target: "s24", host: "linux", at: 1, boundMs: 25_000 } });
  map.set("mdh-lease-ids", JSON.stringify({ ...JSON.parse(map.get("mdh-lease-ids")!), "x-1": { target: "s" }, "l-aaaaaaaaaaaa": { target: 3 } }));
  assert.deepEqual(Object.keys(leaseStore.load()), ["l-0123456789ab"]);
  leaseStore.forget("l-0123456789ab");
  leaseStore.forget("l-aaaaaaaaaaaa");
  map.delete("mdh-lease-ids");
  assert.deepEqual(leaseStore.load(), {});
  g.sessionStorage = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
  assert.deepEqual(leaseStore.load(), {});
  assert.doesNotThrow(() => leaseStore.remember("l-0123456789ab", { target: "s24", host: "linux", at: 1, boundMs: 1 }));
  assert.doesNotThrow(() => leaseStore.forget("l-0123456789ab"));
});
