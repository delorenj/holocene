import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultFilters, filterSearch, matches, mergeRuns, parseFilters, pendingRuns, reasonText, runFromFrame, standing, wording, type Assessment, type Run } from "./model";
import { Evidence } from "./inspector";
import { refused } from "./judgment";
import { LogTable } from "./log-table";
import { Coverage, Summary } from "./summary-coverage";

const run = (id: string, revision: number, time: string, over = {}) => ({
  evaluation_id: id, revision, status: "completed", reason: null, retrying: false, evaluator: { id: "watcher" }, trigger: { event_type: "x" },
  source: { project_id: null, carrier: "claude" }, timing: { admitted_at: time, recorded_at: time }, attempts: [],
  results: [{ bucket_id: "one", disposition: "no_match", probability: 0.1, threshold: 0.7, reason: null }, { bucket_id: "two", disposition: "matched", probability: 0.9, threshold: 0.7, reason: null }],
  usage: { attempts: 1, input_tokens: null, output_tokens: null, latency_ms_total: 5 }, ...over,
}) as Run;
const text = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const now = () => new Date().toISOString();

test("newest revision wins even when queued frames arrive out of order", () => {
  const first = run("a", 1, "2026-01-01"), newer = run("a", 3, "2026-01-01");
  const queued = mergeRuns([], [newer, first, run("b", 1, "2026-01-02")]);
  assert.deepEqual(mergeRuns([first], queued), [queued[0], newer]);
});
test("filters round trip through the URL", () => {
  const filters = { ...defaultFilters, window: "7d", project: "one", cli: "cli", bucket: "topic", status: "gap" };
  assert.deepEqual(parseFilters(filterSearch(filters)), filters);
  assert.equal(parseFilters("window=bad").window, "24h");
});
test("a pause holds back only new revisions", () => {
  const a = run("a", 1, "2026-01-01"), b = run("b", 1, "2026-01-02");
  assert.deepEqual(pendingRuns([a], [], [a, b]), [b]);
  assert.equal(pendingRuns([a], [b], [run("a", 2, "2026-01-01"), b]).length, 2);
});
test("bucket and result must match in the same bucket", () => {
  const row = run("a", 1, now());
  assert.equal(matches(row, { ...defaultFilters, bucket: "one", disposition: "matched" }), false);
  assert.equal(matches(row, { ...defaultFilters, bucket: "one", disposition: "no_match" }), true);
});
test("only evaluation runs become rows", () => {
  const data = run("a", 1, now());
  assert.equal(runFromFrame({ envelope: { type: "bloodbank.evaluation.run.recorded", data } }), data);
  assert.equal(runFromFrame({ envelope: { type: "bloodbank.evaluation.assessment.recorded", data } }), null);
});
test("the log shows a negative result, a skipped turn and unknown usage as what they are", () => {
  const html = text(createElement(LogTable, { runs: [run("a", 1, now()), run("b", 1, now(), { status: "gap", reason: "missing_content", results: [], usage: { attempts: 0 } })], state: "ready", onSelect() {} }));
  for (const expected of ["one No match 10% (needs 70%)", "two Matched", "unknown in / unknown out tokens", "Could not evaluate The prompt or reply text is missing", "No model request"]) assert.ok(html.includes(expected), expected);
  assert.match(text(createElement(LogTable, { runs: [], state: "unavailable", onSelect() {} })), /cannot be read/);
});
test("an unseen agent is not shown as evaluated, and missing counts are not zero", () => {
  const configured = { evaluators: [{ id: "watcher", trigger_event_types: ["turn.completed"], activated_at: null, buckets: [{ id: "one", enabled: false, threshold: 0.7, description: "Looks" }], sources: [{ carrier: "copilot", support: "unsupported", note: "No reply" }] }] };
  const summary = { buckets: [], projects: [{ project_id: null, cycles: 2, evaluated: 1 }], coverage: [{ cli: "claude", observed_completed: 4, admitted: 3, excluded: 1, gap: 1, rejected: 0, evaluated: 1 }] };
  const html = text(createElement(Coverage, { summary, configured, onProject() {} }));
  assert.match(html, /copilot No No reply 0 0 0 Not in this window/);
  assert.match(html, /claude Not configured 4 1 1/);
  assert.match(html, /No project : 1 of 2 evaluated|No project: 1 of 2 evaluated/);
  assert.match(text(createElement(Coverage, { summary: null, configured, onProject() {} })), /copilot No No reply unknown unknown unknown/);
});
test("cost is never guessed", () => {
  const summary = { cycles: { total: 2, evaluated: 1, per_minute: null }, usage: { input_tokens: 100, output_tokens: 5, cost_usd: null, attempts: 1, attempts_with_tokens: 1, attempts_with_cost: 0 }, attempts: { failed: 0, unknown: 0 }, latency_ms: { p50: null, p95: null } };
  assert.match(text(createElement(Summary, { summary })), /cost Not reported the provider sends no price/);
});
test("what the model read is kept apart from the conversation around it", () => {
  const source = { event_id: "e", role: "start", time: now(), state: "truncated", conflicted: true, content: { prompt_text: "only stored" } };
  const data = { run: run("a", 1, now()), model_inputs: [{ request: { state: { conversation: { prompt: "sent prompt", reply: "sent reply" } } } }], definitions: [{ id: "one", version: "1", instructions: "Ask this", criteria: { true: "yes when", false: "no when" }, threshold: 0.7 }], sources: [source], assessments: [], revisions: [] };
  const [before, after] = text(createElement(Evidence, { data })).split("The conversation around it");
  assert.match(before, /Prompt sent prompt .*Reply sent reply/); assert.doesNotMatch(before, /only stored/);
  assert.match(before, /Ask this Counts as a match yes when Does not count no when/);
  assert.match(after, /Text cut short Copies disagree Prompt only stored/);
});
test("a reply that also covers automated messages says so", () => {
  const data = (gaps: string[]) => ({ run: run("a", 1, now(), { input: { gaps } }), definitions: [], assessments: [], sources: [], revisions: [], model_inputs: [{ request: { state: {} } }] });
  assert.match(text(createElement(Evidence, { data: data(["messages_in_between"]) })), /also received automated messages/);
  assert.doesNotMatch(text(createElement(Evidence, { data: data([]) })), /also received automated messages/);
});
test("the latest verdict that nothing replaced stands", () => {
  const verdict = (assessment_id: string, bucket_id: string | null, supersedes: string | null) => ({ assessment_id, bucket_id, supersedes, verdict: "valid", rationale: null }) as Assessment;
  const found = standing([verdict("1", "one", null), verdict("2", "one", "1"), verdict("3", null, null)]);
  assert.deepEqual([found.get("one")?.assessment_id, found.get(null)?.assessment_id], ["2", "3"]);
});
test("only a final refusal drops an unsent verdict", () => {
  assert.deepEqual([200, 400, 403, 404, 409, 502].filter(refused), [400, 404, 409]);
});
test("codes become words", () => {
  assert.equal(wording("no_match"), "No match"); assert.equal(reasonText("http_503"), "The model answered with error 503"); assert.equal(reasonText(null), "Unknown reason");
});
