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
test("runner JSON and required fields are validated without dropping original", () => {
  const original = editDraft(row, runner);
  assert.match((changedDefinition(original, { ...original, execution: "{" }) as { error: string }).error, /JSON/);
  assert.match((changedDefinition(original, { ...original, kind: "hermes", execution: '{"kind":"hermes"}' }) as { error: string }).error, /profile/);
  assert.deepEqual(changedDefinition(original, original), {});
});
