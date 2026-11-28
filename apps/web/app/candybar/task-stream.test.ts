import assert from "node:assert/strict";
import { test } from "node:test";
import { watchTaskMoves, type TaskMove } from "./task-stream";

function fakeSource() {
  const listeners = new Map<string, (e: { data: string }) => void>();
  const s = { url: "", closed: false, addEventListener: (t: string, l: (e: { data: string }) => void) => listeners.set(t, l), close: () => { s.closed = true; } };
  return { s, emit: (t: string, data: string) => listeners.get(t)?.({ data }) };
}

test("a burst of task moves is one call; malformed frames are ignored; cleanup closes the stream", async () => {
  const { s, emit } = fakeSource();
  const calls: TaskMove[][] = [];
  const stop = watchTaskMoves((m) => calls.push(m), (url) => { s.url = url; return s; }, 20);
  assert.equal(s.url, "/api/modules/candybar/tasks/stream");
  emit("task", JSON.stringify({ taskId: "a", candybarId: "c", status: "queued" }));
  emit("task", "{not json");
  emit("task", JSON.stringify({ taskId: 3 }));
  emit("task", JSON.stringify({ taskId: "a", candybarId: "c", status: "running" }));
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].map((m) => m.status), ["queued", "running"]);
  emit("task", JSON.stringify({ taskId: "a", candybarId: "c", status: "succeeded" }));
  stop();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(calls.length, 1, "a move pending at cleanup is dropped");
  assert.equal(s.closed, true);
});
