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
  assert.deepEqual(strip.counts, { starving: 1, pending: 2, away: 1, retire: 1, other: 1 });
  assert.equal(strip.notDue, 1);
  assert.equal(strip.starving[0].name, "S26 (s26)");
  assert.equal(strip.away[0].viewAgeS, 120);
  assert.equal(strip.retire[0].viewAgeS, null);
  assert.equal(strip.pending.length, 2);
  assert.equal(strip.other[0].name, "hot");
});
test("away and retire cross their thresholds exactly", () => {
  const status = parse({ ...live, signals: { away: [{ flag_at: checked }], retire: [{ suggest_at: checked }] } });
  for (const [now, due] of [[Date.parse(checked) - 1, false], [Date.parse(checked), true]] as const) {
    const strip = buildStrip(status, now);
    assert.equal(strip.state, "ok");
    if (strip.state !== "ok") return;
    assert.equal(strip.away[0].flagged, due);
    assert.equal(strip.retire[0].flagged, due);
    assert.equal(strip.counts.away, Number(due));
    assert.equal(strip.counts.retire, Number(due));
    assert.equal(strip.notDue, due ? 0 : 2);
  }
});
test("invalid signal and blocker rows are filtered rather than fabricated", () => {
  const invalid = [null, "bad", 1, false, []];
  const signals = parse({ ...live, signals: { starving: [...invalid, { resource: "s26" }], pending: [...invalid, { holds: [...invalid, { holder: "alice" }] }, { holds: invalid, blocked_by: "x" }], away: invalid, retire: invalid } }).signals;
  assert.ok(signals);
  assert.equal(signals.starving.length, 1);
  assert.equal(signals.pending.length, 2);
  assert.equal(signals.pending[0].holds?.length, 1);
  assert.equal(signals.pending[0].holds?.[0].holder, "alice");
  assert.deepEqual(signals.pending[1].holds, []);
  assert.equal(signals.away.length, 0);
  assert.equal(signals.retire.length, 0);
});
test("older, empty and malformed times are distinct", () => {
  assert.equal(buildStrip(parse(older), 0).state, "predates");
  const empty = buildStrip(parse(live), 0);
  assert.equal(empty.state, "ok");
  if (empty.state === "ok") { assert.deepEqual(empty.counts, { starving: 0, pending: 0, away: 0, retire: 0, other: 0 }); assert.equal(empty.notDue, 0); }
  const malformed = buildStrip(parse({ ...live, signals: { starving: [{ starving_at: "bad" }] } }), Date.now());
  if (malformed.state === "ok") { assert.equal(malformed.starving[0].flagged, false); assert.equal(malformed.starving[0].starvingAt, "bad"); } else assert.fail();
});
