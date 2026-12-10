// The Schedule view's live feed: Candybar's /schedule/stream, piped through the Holocene API. The client itself is
// the shared one in ../hub/live-stream.ts (recovery, `after` resume, the 45 s silence watchdog); this file only names
// Candybar's URL and frames. Candybar replays missed events from its 1024-event buffer or answers `reset`.
import { subscribeLiveStream, type Source, type StreamStatus } from "../hub/live-stream";
export type { StreamStatus } from "../hub/live-stream";

export const STREAM_EVENTS = ["ready", "invocation.started", "invocation.completed", "skip.applied", "definition.changed", "current.advanced", "reset"] as const;

export type ScheduleStreamOptions = {
  from: string;
  to: string;
  onEvent: (name: string, data: unknown, id: string) => void;
  onStatus: (status: StreamStatus, detail?: string) => void;
  createSource?: (url: string) => Source;
};
export function subscribeSchedule(options: ScheduleStreamOptions): () => void {
  const query = new URLSearchParams({ from: options.from, to: options.to });
  return subscribeLiveStream({ ...options, url: `/api/modules/candybar/schedule/stream?${query}`, events: STREAM_EVENTS });
}
