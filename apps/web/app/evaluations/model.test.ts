import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultFilters, filterSearch, mergeRuns, parseFilters, wording, type Run } from "./model";
const run = (id: string, revision: number, time: string) => ({ evaluation_id: id, revision, timing: { admitted_at: time } }) as Run;
test("newest revision wins even when queued frames arrive out of order", () => { const first = run("a", 1, "2026-01-01"); const newer = run("a", 3, "2026-01-01"); const queued = mergeRuns([], [newer, first, run("b", 1, "2026-01-02")]); assert.deepEqual(mergeRuns([first], queued), [queued[0], newer]); });
test("filters round trip through URL", () => { const f = { ...defaultFilters, window: "7d", project: "one", cli: "cli", bucket: "topic", status: "gap" }; assert.deepEqual(parseFilters(filterSearch(f)), f); assert.equal(parseFilters("window=bad").window, "24h"); });
test("status words preserve negative outcomes", () => { assert.equal(wording("no_match"), "No match"); assert.equal(wording("excluded"), "Excluded by policy"); assert.equal(wording("gap"), "Evidence gap"); assert.equal(wording("failed"), "Evaluation failed"); });
