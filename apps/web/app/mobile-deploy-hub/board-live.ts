import type { Source } from "../hub/types";
import { createLiveSync, type LiveSyncDeps, type SyncLoad } from "../hub/live-sync";
import {
  subscribeLiveStream,
  type LiveStreamOptions,
  type StreamStatus,
} from "../hub/live-stream";
import {
  applyFrame,
  emptyModel,
  eventKey,
  fromSnapshot,
  resetFrame,
  type BoardModel,
  type Pool,
} from "./board-model";
import { createPoolsReader, readModule } from "./board-read";

export const BOARD_STATUS_URL = "/api/modules/mobile-deploy-hub/status";
export const BOARD_POOLS_URL = "/api/modules/mobile-deploy-hub/pools";
export const BOARD_STREAM_URL = "/api/modules/mobile-deploy-hub/stream";
export const BOARD_EVENTS = ["ready", "status", "reset", "event"] as const;
export const BOARD_RETRY_MS = 5000;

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

export type BoardDeps = {
  fetchImpl?: typeof fetch;
  createSource?: LiveStreamOptions["createSource"];
  after: (fn: () => void, ms: number) => unknown;
  cancelAfter: (handle: unknown) => void;
  /** Ask the view to render the current model (the page batches this to one animation frame). */
  render: () => void;
  onLoad: (load: SyncLoad) => void;
  onStream: (status: StreamStatus, detail?: string) => void;
  onPools: (pools: Pool[]) => void;
  onPoolSource: (source: Source) => void;
};

/**
 * The whole live board, DOM-free: one status snapshot, the stream's frames on top of it, and a `pools` read whenever
 * the model's `registry.rev` moves. The page owns only rendering; this is what its tests drive.
 */
export function startBoard(deps: BoardDeps) {
  const fetchImpl = deps.fetchImpl ?? ((input, init) => fetch(input, init));
  let model = emptyModel();
  const pools = createPoolsReader({
    read: (signal) => readModule(BOARD_POOLS_URL, signal, fetchImpl),
    after: deps.after,
    cancelAfter: deps.cancelAfter,
    onPools: deps.onPools,
    onSource: deps.onPoolSource,
  });
  // Every model change passes here: a new registry revision re-reads `pools` before the view renders.
  const changed = () => {
    pools.want(model.status?.registry.rev ?? null);
    deps.render();
  };
  const sync = createBoardSync({
    fetchSnapshot: (signal) => readModule(BOARD_STATUS_URL, signal, fetchImpl),
    getModel: () => model,
    setModel: (next) => {
      model = next;
    },
    onLoad: deps.onLoad,
    bump: changed,
    retryMs: BOARD_RETRY_MS,
    after: deps.after,
    cancelAfter: deps.cancelAfter,
  });
  const closeStream = subscribeBoard({
    createSource: deps.createSource,
    onEvent: (name, data, id) => sync.event(name, data, id),
    onStatus: deps.onStream,
  });
  void sync.read();
  return {
    model: () => model,
    close() {
      closeStream();
      sync.dispose();
      pools.dispose();
    },
  };
}
