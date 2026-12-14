import assert from "node:assert/strict";
import { test } from "node:test";
import { projectDetailPart } from "./genesis-passive-detail.js";

test("detail projection never returns private operator notes or unknown fields", () => {
  const guidance = projectDetailPart("guidance", { tone: "direct", detail: "concise", capability: "disabled", note: "SECRET" });
  const chat = projectDetailPart("chat", { messages: [{ id: "n", role: "note", content: "SECRET", created: "2026-01-01" }, { id: "x", role: "assistant", content: "hello", created: "2026-01-01" }] });
  assert.doesNotMatch(JSON.stringify([guidance, chat]), /SECRET/);
  assert.throws(() => projectDetailPart("chat", { messages: "wrong" }));
  assert.throws(() => projectDetailPart("proposals", {}));
});

test("chat accepts only exact string roles and keeps notes private", () => {
  const row = (role: unknown) => ({ id: "x", role, content: "fixture-private", created: "2026-01-01" });
  const projected = projectDetailPart("chat", { messages: [row("client"), row("assistant"), row("note")] });
  assert.deepEqual((projected as { messages: { role: string }[] }).messages.map(m => m.role), ["client", "assistant"]);
  for (const role of [["note"], ["client"], null, {}, 42, "system", "NOTE"]) {
    assert.throws(() => projectDetailPart("chat", { messages: [row(role)] }));
  }
  for (const [tone, detail] of [[["direct"], "concise"], ["direct", ["concise"]]]) {
    assert.throws(() => projectDetailPart("guidance", { tone, detail, capability: "disabled" }));
  }
});

test("malformed owner records fail closed for every context section", () => {
  for (const [part, body] of Object.entries({
    guidance: { tone: "bad", detail: "concise", capability: "disabled" },
    walkthrough: { steps: [{}], answers: {}, charter: {} },
    setup: { outcomes: [{}] }, friction: { items: [{}] },
    digest: { body: null, created: "bad", generated_by: null, stale: false },
    chat: { messages: [{ id: "x", role: "client", content: 42, created: "2026-01-01" }] },
  })) assert.throws(() => projectDetailPart(part, body), part);
});
