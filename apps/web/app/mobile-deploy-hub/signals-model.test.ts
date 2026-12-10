import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStatus } from "./board-model";
import { buildStrip, reached } from "./signals-model";
import { checked, live, older, signalled } from "./fixtures";
const parse = (doc: unknown) => { const result = parseStatus(doc); assert.ok(result.ok); return result.status; };
test("thresholds flip at the served instant; readings alone have an age", () => {
  const now = Date.parse(checked);
  assert.equal(reached(checked, now - 1), false);
  assert.equal(reached(checked, now), true);
  assert.equal(reached("not a time", now), false);
  const strip = buildStrip(parse(signalled), now);
  assert.equal(strip.state, "ok");
  if (strip.state !== "ok") return;
  assert.deepEqual(strip.starving.map(s => s.flagged), [true, false]);
  assert.equal(strip.starving[0].name, "S26 (s26)");
  assert.equal(strip.away[0].viewAgeS, 120);
  assert.equal(strip.retire[0].viewAgeS, null);
  assert.equal(strip.pending.length, 2);
  assert.equal(strip.other[0].name, "hot");
});
test("older, empty and malformed times are distinct", () => {
  assert.equal(buildStrip(parse(older), 0).state, "predates");
  const empty = buildStrip(parse(live), 0);
  assert.equal(empty.state, "ok");
  if (empty.state === "ok") assert.deepEqual(empty.counts, { starving: 0, pending: 0, away: 0, retire: 0, other: 0 });
  const malformed = buildStrip(parse({ ...live, signals: { starving: [{ starving_at: "bad" }] } }), Date.now());
  if (malformed.state === "ok") { assert.equal(malformed.starving[0].flagged, false); assert.equal(malformed.starving[0].starvingAt, "bad"); } else assert.fail();
});
