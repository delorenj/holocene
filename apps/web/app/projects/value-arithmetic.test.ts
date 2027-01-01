import assert from "node:assert/strict";
import { test } from "node:test";
import { valueDisplay } from "./value-arithmetic";

const grade = (value: number) => ({ state: "grade", value });
const absent = { state: "absent" };

test("all 25 pairs use the exact unrounded weighting and discrepancy threshold", () => {
  for (let operator = 1; operator <= 5; operator++) for (let grolf = 1; grolf <= 5; grolf++) {
    const actual = valueDisplay(grade(operator), grade(grolf));
    assert.deepEqual(actual, { operator: grade(operator), grolf: grade(grolf), state: "both", hindsight: (2 * operator + grolf) / 3, provisional: false, discrepancy: Math.abs(operator - grolf) >= 2 });
  }
});

test("all single grades and proven absence remain distinct", () => {
  for (let n = 1; n <= 5; n++) {
    assert.deepEqual(valueDisplay(grade(n), absent), { operator: grade(n), grolf: absent, state: "operator-only", hindsight: n, provisional: false, discrepancy: null });
    assert.deepEqual(valueDisplay(absent, grade(n)), { operator: absent, grolf: grade(n), state: "grolf-only", hindsight: null, provisional: true, discrepancy: null });
  }
  assert.deepEqual(valueDisplay(absent, absent), { operator: absent, grolf: absent, state: "ungraded", hindsight: null, provisional: false, discrepancy: null });
});

test("pending, unknown, and conflicts on either side suppress arithmetic, including an older grade", () => {
  for (const state of ["pending", "unknown", "conflicted"]) for (const known of [grade(1), grade(5), absent]) {
    for (const [operator, grolf] of [[{ state, previous: grade(4) }, known], [known, { state, previous: grade(4) }]]) {
      const result = valueDisplay(operator, grolf);
      assert.equal(result.state, "unknown"); assert.equal(result.hindsight, null);
      assert.equal(result.provisional, false); assert.equal(result.discrepancy, null);
    }
    const contradictory = valueDisplay({ state, value: 4 }, grade(1));
    assert.equal(contradictory.operator.state, "invalid"); assert.equal(contradictory.hindsight, null);
  }
});

test("all pairs of unresolved states remain unknown", () => {
  for (const operator of ["pending", "unknown", "conflicted"]) for (const grolf of ["pending", "unknown", "conflicted"]) {
    const result = valueDisplay({ state: operator }, { state: grolf });
    assert.equal(result.state, "unknown"); assert.equal(result.hindsight, null);
    assert.equal(result.discrepancy, null); assert.equal(result.provisional, false);
  }
});

test("invalid grades and malformed inputs never become zero, absent or a prior grade", () => {
  const invalid: unknown[] = [0, -1, 6, 1.1, NaN, Infinity, -Infinity, "3", null, undefined, true, [], {}, { state: "grade" }, { state: "grade", value: null }, { state: "grade", value: "4" }, { state: "absent", value: 3 }, { state: "other", value: 3 }, ...[0, -1, 6, 1.1, NaN, Infinity].map(value => ({ state: "grade", value }))];
  for (const input of invalid) for (const [operator, grolf] of [[input, grade(5)], [grade(5), input]]) {
    const result = valueDisplay(operator, grolf);
    assert.equal(result.state, "unknown"); assert.equal(result.hindsight, null);
    assert.equal(result.provisional, false); assert.equal(result.discrepancy, null);
  }
});

test("a current absent disposition never revives a historical grade", () => {
  const result = valueDisplay(grade(4), { state: "absent", previous: grade(2) });
  assert.equal(result.state, "operator-only"); assert.equal(result.hindsight, 4); assert.deepEqual(result.grolf, absent);
});
