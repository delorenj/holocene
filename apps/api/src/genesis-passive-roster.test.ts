import assert from "node:assert/strict";
import { test } from "node:test";
import { projectPassiveRoster } from "./genesis-passive-roster.js";

const inventory = [
  { id: "a", name: "Alpha", kind: "test", employee: null, note: "private", token: "secret" },
  { id: "b", name: "Beta", kind: "client", employee: "desk" },
];
const activity = (id: string) => ({ id, health: "quiet", last_active: null, messages_7d: 0, replies_7d: 0,
  friction_open: 0, friction_high: 0, approvals_waiting: 0, escalations_open: 0, digest: { body: "private" } });
const fleet = { fleet_issues: [], counts: { needs: 0, friction_open: 0, friction_high: 0, fleet_issues: 0 } };

test("complete inventory includes test and no-desk clients; overview joins only by id and projects an allowlist", () => {
  const result = projectPassiveRoster(inventory, { ...fleet, checked: "2026-01-01T00:00:00Z", clients: [activity("b"), activity("a")] });
  assert.equal(result.overview, "available");
  assert.deepEqual(result.clients.map((item) => item.id), ["a", "b"]);
  assert.equal(result.clients[0].kind, "test");
  assert.equal(result.clients[0].employee, null);
  assert.equal(result.clients[0].activity?.health, "quiet");
  { const c = projectPassiveRoster(inventory, { ...fleet, fleet_issues: [{ area: "mail", count: 4, spread: 2, latest: "2026-01-01T00:00:00Z", private: "secret" }], counts: { needs: 2, friction_open: 4, friction_high: 1, fleet_issues: 1 }, checked: "2026-01-01T00:00:00Z", clients: [activity("a"), activity("b")] });
    assert.equal(c.counts?.needs, 2); assert.equal(c.fleet_issues[0].spread, 2); assert.doesNotMatch(JSON.stringify(c.fleet_issues), /secret/); }
  assert.doesNotMatch(JSON.stringify(result), /private|secret|digest|token|note/);
});

test("mismatched snapshots keep all inventory and flag partial rather than invent clients", () => {
  const result = projectPassiveRoster(inventory, { checked: "2026-01-01T00:00:00Z", clients: [activity("b"), activity("c")] });
  assert.equal(result.overview, "partial");
  assert.deepEqual(result.clients.map((item) => item.id), ["a", "b"]);
  assert.equal(result.clients[0].activity, null);
  assert.equal(result.clients[1].activity?.health, "quiet");
});

test("malformed inventory fails closed, unavailable and malformed overview are distinct", () => {
  for (const data of [{}, [null], [{ id: "../x", name: "x" }], [inventory[0], inventory[0]]]) {
    assert.throws(() => projectPassiveRoster(data, null));
  }
  assert.equal(projectPassiveRoster([], null).overview, "unavailable");
  assert.equal(projectPassiveRoster([], {}).overview, "partial");
  assert.equal(projectPassiveRoster(inventory, { checked: "bad", clients: [activity("a"), activity("b")] }).overview, "partial");
  assert.equal(projectPassiveRoster(inventory, { checked: "2026-01-01T00:00:00Z", clients: [{ ...activity("a"), messages_7d: -1 }, activity("b")] }).overview, "partial");
});
