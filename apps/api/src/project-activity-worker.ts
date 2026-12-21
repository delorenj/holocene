// Reader thread for project work (HOLOC-81; see project-activity-work.ts). It
// opens the event store read-only, holds the 3-day window's work rows, answers
// summary requests, and reads older rows in small steps between requests.
import { parentPort, workerData } from "node:worker_threads";
import { EventStore } from "./event-store.js";
import { cachedWork, type WorkRequest } from "./project-activity-work.js";

const port = parentPort;
if (!port) throw new Error("project-activity-worker must run as a worker thread");
const data = workerData as { path: string; scratchRoot: string };
const work = cachedWork(new EventStore(String(data.path), { readOnly: true }), { scratchRoot: data.scratchRoot, sourceProof: true });

let stepping = false;
function continueBackfill() {
  if (stepping) return;
  stepping = true;
  const step = () => {
    let more = false;
    try { more = work.step(); } catch { more = false; }
    if (more) setImmediate(step); else stepping = false;
  };
  setImmediate(step);
}

port.on("message", (m: { id: number; kind: "answer" | "target"; eventId?: string; req: WorkRequest; deadline?: number } | { id: number; kind: "warm"; fromIso: string }) => {
  if (m.kind === "warm") {
    try { work.warm(m.fromIso); } catch { /* the next request reports the failure */ }
    continueBackfill();
    return;
  }
  if (m.deadline !== undefined && Date.now() > m.deadline) { port.postMessage({ id: m.id, ok: false, expired: true }); return; }
  try {
    const answer = m.kind === "target" && m.eventId ? work.target(m.req, m.eventId) : work.answer(m.req);
    port.postMessage({ id: m.id, ok: true, answer });
    if (!answer.complete) continueBackfill();
  } catch {
    port.postMessage({ id: m.id, ok: false });
  }
});
