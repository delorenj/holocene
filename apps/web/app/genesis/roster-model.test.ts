import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptsContext, freshness } from "./roster-model";
test("late cross-client and unmounted responses are ignored", () => {
  assert.equal(acceptsContext("b", "a", true), false);
  assert.equal(acceptsContext("a", "a", false), false);
  assert.equal(acceptsContext("a", "a", true), true);
});
test("freshness never mistakes missing or failed reads for current", () => {
  const now = Date.parse("2026-01-01T00:01:01Z");
  assert.equal(freshness(undefined, now, false), "unknown");
  assert.equal(freshness("2026-01-01T00:00:00Z", now, false), "stale");
  assert.equal(freshness("2026-01-01T00:01:00Z", now, true), "stale");
  assert.equal(freshness("2026-01-01T00:01:00Z", now, false), "fresh");
  assert.equal(freshness("2026-01-01T00:02:00Z", now, false), "unknown");
  assert.equal(freshness("invalid", now, false), "unknown");
});
