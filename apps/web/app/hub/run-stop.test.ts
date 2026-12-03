import { strict as assert } from "node:assert";
import { test } from "node:test";
import { stopView, UNCONFIRMED_MS } from "./run-stop";
import type { Run } from "./types";

const NOW = Date.parse("2026-12-03T17:10:00Z");
const run = (over: Partial<Run> = {}): Run => ({
  invocationId: "22e5dd43-2df1-4080-be32-ca5054c6c065", agentId: "tolt-pm", correlationId: null, state: "running",
  startedAt: "2026-12-03T17:09:00Z", lastAt: "2026-12-03T17:09:30Z", ticketKey: "TOLT-1", lane: "batch", error: null,
  stop: null, cancelCommandId: "b245d0f2-a99e-5c8e-b638-5b264f6514f5", ...over
});

test("a running turn offers Stop; a finished one never does", () => {
  assert.deepEqual(stopView(run(), undefined, NOW), { label: "Running", signal: "working", canStop: true });
  assert.equal(stopView(run({ state: "queued" }), undefined, NOW).canStop, true);
  for (const state of ["completed", "failed", "cancelled"] as const) assert.equal(stopView(run({ state }), undefined, NOW).canStop, false);
});

test("after a click: stopping, then the gateway's answer, else unconfirmed after a minute", () => {
  const click = { at: NOW - 5_000 };
  assert.deepEqual(stopView(run(), click, NOW), { label: "Stopping…", signal: "working", canStop: false });
  assert.equal(stopView(run(), { at: NOW - UNCONFIRMED_MS - 1 }, NOW).label, "Unconfirmed: no answer from the gateway yet");
  assert.equal(stopView(run({ state: "cancelled", stop: { state: "stopped", at: "", detail: null } }), click, NOW).label, "Stopped by you");
  assert.equal(
    stopView(run({ state: "completed", stop: { state: "rejected", at: "", reason: "already_terminal", detail: null } }), click, NOW).label,
    "Not stopped: it had already finished"
  );
  assert.equal(stopView(run({ state: "completed" }), click, NOW).label, "Finished before the stop landed");
  const failed = stopView(run(), { at: NOW, error: "bb-emit failed" }, NOW);
  assert.equal(failed.canStop, true);
  assert.match(failed.label, /Stop not sent: bb-emit failed/u);
});

test("a rejected Stop on a run still live can be retried; on a finished run it cannot", () => {
  const rejected = { state: "rejected" as const, at: "2026-12-03T17:09:50Z", reason: "unknown_invocation" as const, detail: null };
  const live = stopView(run({ stop: rejected }), { at: NOW - 15_000 }, NOW);
  assert.deepEqual(live, { label: "Not stopped: the gateway does not know this turn", signal: "stuck", canStop: true });
  assert.equal(stopView(run({ stop: rejected }), { at: NOW - 1_000 }, NOW).label, "Stopping…");
  assert.equal(stopView(run({ state: "completed", stop: { ...rejected, reason: "already_terminal" } }), undefined, NOW).canStop, false);
});
