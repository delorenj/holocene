import assert from "node:assert/strict";
import { test } from "node:test";
import { subscribeLiveStream } from "./live-stream";

class Source extends EventTarget {
  closed = false;
  constructor(readonly url: string) { super(); }
  close() { this.closed = true; }
  emit(name: string, data: string, id = "") { this.dispatchEvent(new MessageEvent(name, { data, lastEventId: id })); }
}

test("shared stream resumes, skips unreadable frames, guards old sources and detects silence", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sources: Source[] = [], received: string[] = [], status: string[] = [];
  const close = subscribeLiveStream({ url: "/stream?x=1", events: ["status"], createSource: url => { const s = new Source(url); sources.push(s); return s as unknown as EventSource; }, onEvent: (_n, _d, id) => received.push(id), onStatus: (s, d) => status.push(`${s} ${d ?? ""}`) });
  sources[0].emit("status", "bad");
  sources[0].emit("status", "{}", "b-9");
  sources[0].dispatchEvent(new Event("error"));
  t.mock.timers.tick(1000);
  assert.equal(new URL(sources[1].url, "http://example").searchParams.get("after"), "b-9");
  sources[0].emit("status", "{}", "stale");
  assert.deepEqual(received, ["b-9"]);
  sources[1].dispatchEvent(new Event("error"));
  t.mock.timers.tick(1999); assert.equal(sources.length, 2);
  t.mock.timers.tick(1); assert.equal(sources.length, 3);
  sources[2].dispatchEvent(new Event("open"));
  t.mock.timers.tick(45000); assert.match(status.at(-1)!, /went silent/);
  close();
});
