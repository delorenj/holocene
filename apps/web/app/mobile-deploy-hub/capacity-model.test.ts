import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bucketLabel,
  duration,
  pinnedByMember,
  createWindowReads,
  figureRows,
  flagLabel,
  headline,
  modelLine,
  parseCapacity,
  parseTarget,
  parseUtilisation,
  pinnedLine,
  rangeText,
  showsModelPoint,
  wait,
  windowUrls,
} from "./capacity-model";
import { capacityAnswer, capacityPredates, lowDataTarget, phonePoolTarget, s26Target, unstableTarget, utilisationAnswer } from "./fixtures";

test("units only: buckets, ranges, waits", () => {
  assert.equal(bucketLabel(3_600_000), "1 h");
  assert.equal(bucketLabel(86_400_000), "1 d");
  assert.equal(bucketLabel(null), "unknown size");
  assert.equal(rangeText({ lo: 0.5, hi: 1.25 }, "h"), "0.5–1.25 h");
  assert.equal(rangeText(null), "n/a");
  assert.equal(wait(400), "400 ms");
  assert.equal(wait(30_000), "30 s");
  assert.equal(wait(540_000), "9m");
  assert.equal(wait(null), "n/a");
  // Seconds survive below an hour and hours below a day, so distinct served values never collapse.
  assert.equal(duration(84_000), "1m 24s");
  assert.equal(duration(7_500_000), "2h 05m");
  assert.equal(duration(947_000_000), "10d 23h");
  assert.equal(rangeText({ lo: 0.001, hi: 0.004 }, "h/week"), "0.001–0.004 h/week");
});

test("the phone Pool over 14 days answers UJ-4 with the hub's own figures", () => {
  const t = parseTarget(phonePoolTarget);
  assert.equal(headline(t), "One more device saves 3.5–4.4 hours of waiting per week");
  assert.equal(pinnedLine(t), "Pinned demand: 80 of 230 arrivals (35%) named one device and cannot move to a new one.");
  const rows = Object.fromEntries(figureRows(t).map((r) => [r.label, r]));
  assert.equal(rows["Measured wait mean"].value, "9m");
  assert.equal(rows["Replayed wait mean with one more"].value, "1m–2m");
  assert.equal(rows["Waiting saved"].value, "3.5–4.4 h/week");
  assert.equal(rows["Modelled wait mean with one more"].value, "1m 24s");
  assert.equal(rows["Modelled wait mean at c=2"].value, "8m 30s");
  assert.equal(rows["Hold mean"].value, "23m");
  assert.equal(rows["Hold variance"].value, "27.78 min²");
  assert.equal(rows["Arrivals"].value, "115/week (0.6845/hour)");
  // Every figure carries the target's low_data and pinned_share beside it (SM-C3).
  assert.ok(figureRows(t).every((r) => r.qualifiers === "enough data · pinned 35%"));
});

test("low data shows the replayed range and no point number, even when a model object is present", () => {
  const t = parseTarget(lowDataTarget);
  assert.match(headline(t), /^Low data: replayed range only, no point estimate\. Saves 0\.1–0\.4 h\/week$/);
  assert.equal(showsModelPoint(t), false);
  const rows = figureRows(t);
  assert.ok(!rows.some((r) => r.label.startsWith("Modelled")));
  assert.ok(rows.some((r) => r.label === "Replayed wait mean with one more" && r.value === "0 ms–20 s"));
  assert.ok(rows.every((r) => r.qualifiers === "low data · pinned 66.67%"));
  assert.equal(flagLabel("brand-new-flag"), "brand-new-flag");
});

test("no flexible demand is the headline; an unstable model has no figure and a transient replay", () => {
  assert.match(headline(parseTarget(s26Target)), /^No flexible demand/);
  assert.match(headline(parseTarget({ ...phonePoolTarget, sample: { ...phonePoolTarget.sample, flexible: 0 }, flags: [] })), /^No flexible demand/);
  const t = parseTarget(unstableTarget);
  assert.equal(modelLine(t), "Model: no steady state at c=2 (offered 2.4 erlangs, needs ≥ 3)");
  assert.equal(showsModelPoint(t), false);
  assert.ok(figureRows(t).filter((r) => r.label.startsWith("Replayed")).every((r) => r.value.endsWith("(transient)")));
  assert.match(modelLine(parseTarget(s26Target)), /^Model: none served/);
  assert.match(headline(t), /^One more device saves 20–35 hours of waiting per week \(transient replay/);
  // An empty window is no flexible demand too, but it never claims every arrival was pinned.
  const empty = parseTarget({ ...s26Target, sample: { ...s26Target.sample, arrivals: 0, pinned: 0, flexible: 0 } });
  assert.equal(headline(empty), "No flexible demand: no arrivals in the window, so there is no waiting for another device to save.");
});

test("a Pool's pinned demand by member comes from each member's own target", () => {
  const all = [phonePoolTarget, s26Target, lowDataTarget].map(parseTarget);
  assert.deepEqual(pinnedByMember(all[0], all), [{ id: "s24", pinned: 12, arrivals: 18 }, { id: "s26", pinned: 80, arrivals: 80 }]);
  assert.deepEqual(pinnedByMember(all[1], all), []);
});

test("answers parse per half: an older hub's capacity is `predates`; a stale copy keeps its source", () => {
  assert.deepEqual(parseCapacity(capacityPredates), { state: "predates" });
  const cap = parseCapacity(capacityAnswer);
  assert.equal(cap.state, "ok");
  if (cap.state === "ok") assert.deepEqual(cap.value.targets.map((t) => t.id), ["phone", "emulator", "s26", "s24"]);
  const stale = parseUtilisation({ ...utilisationAnswer, source: { ...utilisationAnswer.source, value: "stale", down: true, ageSeconds: 90 } });
  assert.equal(stale.state === "ok" && stale.source?.down, true);
  if (stale.state === "ok") assert.deepEqual(stale.value.resources[1].slots.map((s) => s.label), ["emulator-1", "emulator-2"]);
  // A malformed document never throws: missing arrays read as empty.
  const odd = parseCapacity({ capacity: { targets: [{ target: "x" }, 4] } });
  assert.equal(odd.state === "ok" && odd.value.targets.length, 1);
  // A body without the document (a sign-in page, a proxy's answer) is a failed read, not an empty window.
  assert.deepEqual(parseUtilisation({}), { state: "error", error: "the module's answer has no utilisation document" });
});

test("window reads: one pair per trigger, the older pair aborted and its answers dropped, nothing after close", async () => {
  const pending: { url: string; signal: AbortSignal; resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
  const seen: string[] = [];
  const reads = createWindowReads({
    read: (url, signal) => new Promise((resolve, reject) => pending.push({ url, signal, resolve, reject })),
    onCapacity: (h) => seen.push(`c:${h.state}`),
    onUtilisation: (h) => seen.push(`u:${h.state}`),
  });
  reads.setWindow(7);
  reads.refresh();
  assert.equal(pending.length, 0, "closed: neither a window change nor refresh reads");
  reads.open(14);
  assert.deepEqual(pending.map((p) => p.url), Object.values(windowUrls(14)));
  reads.setWindow(7);
  assert.ok(pending[0].signal.aborted && pending[1].signal.aborted);
  assert.deepEqual(pending.slice(2).map((p) => p.url), Object.values(windowUrls(7)));
  pending[0].resolve(capacityAnswer);
  pending[1].resolve(utilisationAnswer);
  pending[2].resolve(capacityPredates);
  pending[3].reject(new Error("MDH_HUB_DOWN: connect ECONNREFUSED"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seen, ["c:loading", "u:loading", "c:loading", "u:loading", "c:predates", "u:error"]);
  reads.refresh();
  assert.equal(pending.length, 6);
  reads.close();
  assert.ok(pending[4].signal.aborted && pending[5].signal.aborted);
  pending[4].resolve(capacityAnswer);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(seen.at(-1), "u:loading", "an answer after close is dropped");
});
