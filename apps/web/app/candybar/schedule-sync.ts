import { createLiveSync, type LiveSyncDeps } from "../hub/live-sync";
import { applyEvent, fromSnapshot, type Model } from "./schedule-model";
import type { SchedulePayload } from "./types";
export type { SyncLoad } from "../hub/live-sync";
export type SyncDeps = Omit<LiveSyncDeps<SchedulePayload, Model>, "fromSnapshot" | "apply" | "onReset" | "dedupeKey">;
export function createScheduleSync(deps: SyncDeps) {
  return createLiveSync({ ...deps, fromSnapshot: (snapshot, current) => fromSnapshot(snapshot, current.archived), apply: applyEvent });
}
export type ScheduleSync = ReturnType<typeof createScheduleSync>;
