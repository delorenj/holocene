// How the Schedule view keeps its model in step with Candybar: the shared snapshot/stream sync in ../hub/live-sync.ts
// (its ordering rules are documented and tested there and in schedule-sync.test.ts), bound to Candybar's model. No
// `onReset`: a reset asks for a fresh snapshot, as it always has; archived candybars carry over a snapshot read.
import { createLiveSync, type LiveSyncDeps } from "../hub/live-sync";
import { applyEvent, fromSnapshot, type Model } from "./schedule-model";
import type { SchedulePayload } from "./types";
export type { SyncLoad } from "../hub/live-sync";
export type SyncDeps = Omit<LiveSyncDeps<SchedulePayload, Model>, "fromSnapshot" | "apply" | "onReset" | "dedupeKey">;
export function createScheduleSync(deps: SyncDeps) {
  return createLiveSync({ ...deps, fromSnapshot: (snapshot, current) => fromSnapshot(snapshot, current.archived), apply: applyEvent });
}
export type ScheduleSync = ReturnType<typeof createScheduleSync>;
