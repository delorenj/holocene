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
