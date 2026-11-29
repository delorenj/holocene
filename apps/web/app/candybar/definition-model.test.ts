import assert from "node:assert/strict";
import { test } from "node:test";
import { changedDefinition, editDraft, emptyDraft, registration, type Draft } from "./definition-model";
import type { CandybarRow } from "./types";

const row = { id: "one", name: "proof-job", schedule: "0 9 * * *", timezone: "UTC", tags: ["qa"], enabled: false } as CandybarRow;
const runner = { runner: { kind: "exec", argv: ["/usr/bin/true"], timeout_s: 600 } };
test("registration explicitly pauses and carries five-field cron, IANA zone, tags and one runner", () => {
  const draft: Draft = { ...emptyDraft(), name: "proof-job", schedule: "0 9 * * *", timezone: "America/New_York", tags: "qa, operations", execution: JSON.stringify(runner.runner) };
  assert.deepEqual(registration(draft), { name: "proof-job", schedule: "0 9 * * *", timezone: "America/New_York", tags: ["qa", "operations"], enabled: false, ...runner });
  assert.match((registration({ ...draft, timezone: "Not/AZone" }) as { error: string }).error, /IANA/);
  assert.match((registration({ ...draft, schedule: "bad" }) as { error: string }).error, /five/);
});
test("unchanged edit sends nothing; schedule alone does not replace runner", () => {
  const original = editDraft(row, runner);
  assert.deepEqual(changedDefinition(original, { ...original }), {});
  assert.deepEqual(changedDefinition(original, { ...original, schedule: "15 9 * * *" }), { schedule: "15 9 * * *" });
});
test("switching from runner to entrypoint sends exactly one execution type", () => {
  const original = editDraft(row, runner);
  const changed = changedDefinition(original, { ...original, kind: "entrypoint", execution: "/usr/bin/true" });
  assert.deepEqual(changed, { entrypoint: "/usr/bin/true" });
  assert.deepEqual(changedDefinition(editDraft(row, { entrypoint: "/usr/bin/true" }), original), runner);
});
test("runner comparison ignores all object key order but preserves arrays and primitive values", () => {
  const original = editDraft(row, { runner: { kind: "n8n", webhook: "proof", data: { values: [{ a: 1, b: null }, ["a", "b"]], enabled: true } } });
  const reorder = { kind: "n8n", data: { enabled: true, values: [{ b: null, a: 1 }, ["a", "b"]] }, webhook: "proof" };
  assert.deepEqual(changedDefinition(original, { ...original, execution: JSON.stringify(reorder) }), {});
  const changed = { ...reorder, data: { ...reorder.data, values: [{ a: 1, b: null }, ["b", "a"]] } };
  assert.deepEqual(changedDefinition(original, { ...original, execution: JSON.stringify(changed) }), { runner: changed });
  const argvOriginal = editDraft(row, { runner: { kind: "exec", argv: ["printf", "a", "b"], env: { A: "1", B: "2" } } });
  assert.deepEqual(changedDefinition(argvOriginal, { ...argvOriginal, execution: '{"env":{"B":"2","A":"1"},"argv":["printf","a","b"],"kind":"exec"}' }), {});
  assert.ok("runner" in changedDefinition(argvOriginal, { ...argvOriginal, execution: '{"kind":"exec","argv":["printf","b","a"]}' }));
  assert.ok("runner" in changedDefinition(original, { ...original, execution: JSON.stringify({ ...reorder, data: { ...reorder.data, enabled: "true" } }) }));
});

test("absolute entrypoint preserves whitespace path bytes and refuses unsafe text", () => {
  const original = editDraft(row, { entrypoint: "/proof/a\tb\n" });
  assert.deepEqual(changedDefinition(original, original), {});
  assert.deepEqual(changedDefinition(original, { ...original, execution: "/proof/a\tb\n " }), { entrypoint: "/proof/a\tb\n " });
  for (const execution of ["/proof\0", "/proof\ud800"]) assert.ok("error" in changedDefinition(original, { ...original, execution }));
});

test("runner JSON and required fields are validated without dropping original", () => {
  const original = editDraft(row, runner);
  assert.match((changedDefinition(original, { ...original, execution: "{" }) as { error: string }).error, /JSON/);
  assert.match((changedDefinition(original, { ...original, kind: "hermes", execution: '{"kind":"hermes"}' }) as { error: string }).error, /profile/);
  assert.deepEqual(changedDefinition(original, original), {});
});
