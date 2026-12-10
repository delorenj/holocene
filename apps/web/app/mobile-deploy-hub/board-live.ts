import { createLiveSync, type LiveSyncDeps } from "../hub/live-sync";
import {
  subscribeLiveStream,
  type LiveStreamOptions,
} from "../hub/live-stream";
import {
  applyFrame,
  eventKey,
  fromSnapshot,
  resetFrame,
  type BoardModel,
} from "./board-model";
export const BOARD_STREAM_URL = "/api/modules/mobile-deploy-hub/stream";
export const BOARD_EVENTS = ["ready", "status", "reset", "event"] as const;
export function createBoardSync(
  deps: Omit<
    LiveSyncDeps<unknown, BoardModel>,
    "fromSnapshot" | "apply" | "onReset" | "dedupeKey"
  > & { onHistoryReset?: () => void },
) {
  return createLiveSync({
    ...deps,
    fromSnapshot,
    apply: applyFrame,
    onReset: (model, data) => {
      const result = resetFrame(model, data);
      if (result === "ok") deps.onHistoryReset?.();
      return result;
    },
    dedupeKey: eventKey,
  });
}
export function subscribeBoard(
  opts: Omit<LiveStreamOptions, "url" | "events">,
) {
  return subscribeLiveStream({
    ...opts,
    url: BOARD_STREAM_URL,
    events: BOARD_EVENTS,
  });
}
