import assert from "node:assert/strict";
import { test } from "node:test";
import { revealPatch, activeActions, canFix, groupByProject, padHistory, splitViews, summarizeHistory, taskChipLabel } from "./candybar-model";
import type { RunResult } from "./types";

const runs = (s: string): RunResult[] => [...s].map((c) => (c === "p" ? "success" : c === "f" ? "fail" : "running"));
const row = (over: Record<string, unknown> = {}) => ({ archived: false, enabled: true, lastRun: undefined, history: undefined, profile: undefined, ...over }) as never;

test("summarizeHistory words the counts for assistive tech", () => {
  assert.equal(summarizeHistory(runs("p".repeat(24) + "f".repeat(6))).label, "Last 30 runs: 24 passed, 6 failed");
  assert.equal(summarizeHistory(runs("ppr")).label, "Last 3 runs: 2 passed, 0 failed, 1 running");
  assert.equal(summarizeHistory(runs("p")).label, "Last 1 run: 1 passed, 0 failed");
  assert.equal(summarizeHistory([]).label, "No runs recorded yet");
  assert.equal(summarizeHistory(undefined).total, 0);
});

test("padHistory fills to 30 cells with the newest run on the right", () => {
  const cells = padHistory(runs("pf"));
  assert.equal(cells.length, 30);
  assert.deepEqual(cells.slice(-2), ["success", "fail"]);
  assert.equal(cells[27], null);
  assert.equal(padHistory(runs("p".repeat(40))).length, 30);
  assert.deepEqual(padHistory(undefined).filter(Boolean), []);
});

test("Fix is offered after a failed last run or 3 failures in the last 10, never when archived", () => {
  assert.equal(canFix(row({ lastRun: { result: "fail", startedAt: "x" } })), true);
  assert.equal(canFix(row({ lastRun: { result: "success", startedAt: "x" }, history: runs("pppppppfpf") })), false, "2 of the last 10");
  assert.equal(canFix(row({ lastRun: { result: "success", startedAt: "x" }, history: runs("fpppppppfpf") })), false, "the 11th-newest failure is outside the last 10");
  assert.equal(canFix(row({ lastRun: { result: "success", startedAt: "x" }, history: runs("pppfpfpppf") })), true, "3 of the last 10");
  assert.equal(canFix(row({ lastRun: { result: "success", startedAt: "x" }, history: runs("ffffpppppppppppppp") })), false, "old failures are outside the last 10");
  assert.equal(canFix(row({ lastRun: { result: "success", startedAt: "x" }, history: runs("ppppppfffp") })), true);
  assert.equal(canFix(row({ archived: true, lastRun: { result: "fail", startedAt: "x" } })), false);
  assert.equal(canFix(row()), false);
});

test("groupByProject orders projects A to Z, then Unclassified, then Unknown when profiles were unreadable", () => {
  const p = (name?: string) => ({ profile: name ? { project: { id: name, name, confidence: 1, method: "ledger" } } : null, n: name });
  const rows = [{ ...p("b"), id: 1 }, { ...p(), id: 2 }, { id: 6, profile: undefined }, { ...p("a"), id: 3 }, { ...p("b"), id: 4 }, { ...p(), id: 5 }] as never[];
  const groups = groupByProject(rows);
  assert.deepEqual(groups.map((g) => g.label), ["a", "b", "Unclassified", "Unknown (profiles unavailable)"]);
  assert.deepEqual(groups.map((g) => g.items.map((i: { id: number }) => i.id)), [[3], [1, 4], [2, 5], [6]]);
  assert.deepEqual(groupByProject([{ profile: undefined }] as never[]).map((g) => g.label), ["Unknown (profiles unavailable)"], "never Unclassified when the data is missing");
  assert.deepEqual(groupByProject([]), []);
});

test("splitViews keeps archived rows out of every other view", () => {
  const rows = [row({ enabled: true }), row({ enabled: false }), row({ enabled: true, lastRun: { result: "fail", startedAt: "x" } }), row({ archived: true, enabled: false }), row({ archived: true, enabled: true, lastRun: { result: "fail", startedAt: "x" } })];
  const v = splitViews(rows);
  assert.deepEqual([v.active.length, v.inactive.length, v.failing.length, v.archived.length], [2, 1, 1, 2]);
});

test("task chips and active actions", () => {
  const at = "2026-11-03T17:00:00Z";
  const now = Date.parse("2026-11-03T17:04:00Z");
  assert.equal(taskChipLabel({ action: "enrich", status: "running", createdAt: at }), "Enriching");
  assert.equal(taskChipLabel({ action: "refactor", status: "running", createdAt: at, startedAt: "2026-11-03T17:01:00Z" }, now), "Refactoring 3m", "running counts from the start");
  assert.equal(taskChipLabel({ action: "fix", status: "queued", createdAt: at }, now), "Fix queued 4m", "queued counts from creation");
  const t = (action: "fix" | "evaluate") => ({ id: action, candybarId: "c", action, status: "running" as const, createdAt: "x" });
  assert.deepEqual([...activeActions({ tasks: { active: [t("fix"), t("evaluate")], latest: {} } })].sort(), ["evaluate", "fix"]);
  assert.equal(activeActions({}).size, 0);
});

test("revealPatch changes only what hides a row opened from the Schedule tab", () => {
  const run = (result: "success" | "fail") => ({ result, startedAt: "2026-11-28T00:00:00Z" }) as never;
  const on = { archived: false, enabled: true, lastRun: run("success") };
  const none = { byNoise: false, bySearch: false };
  assert.deepEqual(revealPatch(on, "all", none), {}, "already listed: nothing changes");
  assert.deepEqual(revealPatch(on, "active", none), {});
  assert.deepEqual(revealPatch(on, "inactive", none), { view: "all" });
  assert.deepEqual(revealPatch(on, "failing", none), { view: "all" }, "a passing candybar is not in Failing");
  assert.deepEqual(revealPatch({ ...on, lastRun: run("fail") }, "failing", none), {});
  assert.deepEqual(revealPatch({ ...on, archived: true, enabled: false }, "all", none), { view: "archived" });
  assert.deepEqual(revealPatch(on, "all", { byNoise: true, bySearch: true }), { noise: false, q: "" });
});

test("a stuck last run counts as failing everywhere the operator looks, and says why", async () => {
  const { lastRunFailing, stuckNote, canFix, rowName, splitViews } = await import("./candybar-model");
  const started = "2026-11-28T15:00:00Z";
  const stuck = { result: "running" as const, startedAt: started, stuck: { basis: "timeout" as const, limitMs: 3_660_000 } };
  const open = { result: "running" as const, startedAt: started };
  assert.equal(lastRunFailing(stuck), true);
  assert.equal(lastRunFailing(open), false);
  assert.equal(lastRunFailing({ result: "fail", startedAt: started }), true);
  assert.equal(lastRunFailing(null), false);
  assert.equal(lastRunFailing(undefined), false);
  assert.equal(stuckNote(stuck, 3 * 3600), "Running 3 h, past its 61 min timeout: the executor should have ended it. Its executor most likely died and left the run open.");
  assert.equal(stuckNote({ ...open, stuck: { basis: "history", limitMs: 24 * 3_600_000, runner: "none" } }, 30 * 3600),
    "Running 30 h, longer than 24 h; no timeout stops it and it has no finished run to compare with. It is most likely hung, or its executor died and left the run open.");
  assert.equal(stuckNote({ ...open, stuck: { basis: "history", limitMs: 6 * 3_600_000, runner: "unread", longestMs: 600_000 } }, 7 * 3600),
    "Running 7 h, longer than 6 h; its timeout could not be read and its longest recent run took 10 min. It is most likely hung, or its executor died and left the run open.");
  assert.equal(stuckNote(open, 10), "");
  assert.equal(canFix({ archived: false, lastRun: stuck, history: [] }), true);
  assert.equal(canFix({ archived: false, lastRun: open, history: [] }), false);
  const row = { name: "agent-digest", enabled: true, archived: false, nextFire: null, lastRun: stuck };
  assert.match(rowName(row, Date.parse("2026-11-28T18:00:00Z"), true), /^agent-digest, stuck,/);
  const views = splitViews([row, { ...row, name: "fine", lastRun: open }, { ...row, name: "off", enabled: false }]);
  assert.deepEqual(views.failing.map((c) => c.name), ["agent-digest"]);
});

test("durationWords rounds before choosing its unit", async () => {
  const { durationWords } = await import("./candybar-model");
  assert.deepEqual([89, 89.6, 90, 5369, 5370, 5399, 5400, 3600 * 47.9, 3600 * 47.96, 3600 * 48, 3600 * 60].map(durationWords),
    ["89 s", "2 min", "2 min", "89 min", "1.5 h", "1.5 h", "1.5 h", "47.9 h", "2 days", "2 days", "3 days"]);
});

test("the lead sentence names stuck runs apart from failed ones, in agreement", async () => {
  const { listStatement } = await import("./candybar-model");
  const d = (failing: number, stuck?: number) => ({
    source: { name: "candybar" } as never, candybars: [],
    counts: { total: 10, active: 8, inactive: 2, failing, ...(stuck !== undefined ? { stuck } : {}), archived: 0 }
  });
  assert.equal(listStatement(d(0, 0)), "10 candybars: 8 active, 2 inactive. None of the active ones failed on its last run.");
  assert.equal(listStatement(d(2)), "10 candybars: 8 active, 2 inactive. 2 of the active ones failed on their last run.", "an older API without stuck");
  assert.equal(listStatement(d(1, 1)), "10 candybars: 8 active, 2 inactive. 1 of the active ones needs attention: 1 is stuck mid-run.");
  assert.equal(listStatement(d(3, 2)), "10 candybars: 8 active, 2 inactive. 3 of the active ones need attention: 1 failed on the last run, 2 are stuck mid-run.");
});
