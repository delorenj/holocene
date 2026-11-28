import type { ActivityRow } from "./event-store.js";
export type Burst = "coincident" | "near" | "dense";
/** Bounded synthetic source facts, passed through the real projection (not a GET override). */
export function burstRows(burst: Burst, clock: number): ActivityRow[] {
  return Array.from({ length: burst === "dense" ? 500 : 4 }, (_, i) => ({
    id: `${burst}-${i}`, cursor: 1000 + i, collectedAt: new Date(clock).toISOString(),
    type: "bloodbank.agent.tool.completed", outcome: i === 0 ? "failed" : "completed",
    time: new Date(clock - 1800000 + (burst === "coincident" ? 0 : i * 1000)).toISOString(),
    cwd: "/fixture/alpha", actorAgent: "director"
  }));
}
