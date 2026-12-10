// How a page keeps its model in step with a relayed stream: one snapshot, then the stream's frames applied on top.
// Plain and DOM-free (the fetch, the timers and the view's state are injected), so the ordering rules are tested
// directly. The rules:
//
//   * `loaded` is false from the moment a snapshot is wanted until the LAST queued snapshot read has completed. Frames
//     heard meanwhile are buffered and applied on top of the snapshot that answers, never to a model that is about to
//     be replaced (Candybar's N3: a read already in flight when another was asked for used to flip `loaded` early).
//   * Everything heard before a read starts is older than the snapshot it returns, so each read starts with an empty
//     buffer; this also bounds the buffer while the upstream keeps refusing the snapshot.
//   * `reset` clears what was buffered. With no caller `onReset` it asks for a fresh snapshot (Candybar); a reset
//     heard during a read queues one more read, because the read in flight may predate the cursor loss and the
//     changes between its snapshot and the stream's new start are in neither. With `onReset` (the hub, whose `reset` frame
//     carries the whole status) the frame is the newest absolute state: it stays buffered and goes through `onReset`
//     once the snapshot lands, or straight away on a current model.
//   * `apply` owns absolute state: a `status`-style frame replaces what it describes, it never merges.
//   * `dedupeKey` names a frame's stable identity (the hub's `event_id`); a key seen before is dropped. The last 1024
//     keys are kept.

export type SyncLoad = { status: "ok" } | { status: "error"; error: string };
export type LiveSyncDeps<S, M> = {
  fetchSnapshot: (signal: AbortSignal) => Promise<S>;
  getModel: () => M;
  setModel: (model: M) => void;
  fromSnapshot: (snapshot: S, current: M) => M;
  apply: (model: M, name: string, data: unknown) => "ok" | "refetch" | "ignored";
  onReset?: (model: M, data: unknown) => "ok" | "refetch";
  dedupeKey?: (name: string, data: unknown, id?: string) => string | null | undefined;
  onLoad: (load: SyncLoad) => void;
  bump: () => void;
  retryMs: number;
  after: (fn: () => void, ms: number) => unknown;
  cancelAfter: (handle: unknown) => void;
};
export function createLiveSync<S, M>(deps: LiveSyncDeps<S, M>) {
  let alive = true;
  let loaded = false;
  let loading = false;
  let again = false;
  let retry: unknown;
  let ctl: AbortController | undefined;
  const seen = new Set<string>();
  const apply = (model: M, name: string, data: unknown, id?: string) => {
    const key = deps.dedupeKey?.(name, data, id);
    if (key !== undefined && key !== null) {
      if (seen.has(key)) return "ignored";
      seen.add(key);
      if (seen.size > 1024) seen.delete(seen.values().next().value!);
    }
    return name === "reset" ? (deps.onReset ? deps.onReset(model, data) : "refetch") : deps.apply(model, name, data);
  };
  const pending: Array<[string, unknown, string | undefined]> = [];

  async function read(): Promise<void> {
    if (loading) {
      again = true;
      return;
    }
    loading = true;
    again = false;
    if (retry !== undefined) deps.cancelAfter(retry);
    retry = undefined;
    pending.length = 0;
    ctl = new AbortController();
    try {
      // `fromSnapshot` sees the current model, so state the stream already moved (Candybar's archived set) carries over.
      const model = deps.fromSnapshot(await deps.fetchSnapshot(ctl.signal), deps.getModel());
      if (!alive) return;
      // Frames that arrived while the snapshot was read are applied on top; each is absolute state.
      let refetch = false;
      for (const [name, data, id] of pending.splice(0)) refetch = apply(model, name, data, id) === "refetch" || refetch;
      deps.setModel(model);
      if (refetch) again = true;
      // Another read is queued behind this one: keep buffering until it lands, or its events would go to this model.
      loaded = !again;
      deps.onLoad({ status: "ok" });
      deps.bump();
    } catch (err) {
      if (!alive || ctl?.signal.aborted) return;
      deps.onLoad({ status: "error", error: err instanceof Error ? err.message : String(err) });
      // The retry reads after this failure, so it is already the newer read a reset or refetch asked for: queueing
      // one now as well would skip the backoff.
      again = false;
      retry = deps.after(() => void read(), deps.retryMs);
    } finally {
      loading = false;
      if (alive && again) void read();
    }
  }

  return {
    read,
    /** The page knows the model moved (e.g. Candybar's rest-of-day skip): buffer like a `reset` until the new snapshot lands. */
    refetch() {
      loaded = false;
      void read();
    },
    /** One stream frame: applied now when the model is current, buffered while a snapshot is on its way. */
    event(name: string, data: unknown, id?: string) {
      if (!alive) return;
      if (!loaded) {
        if (name === "reset") {
          pending.length = 0;
          if (deps.onReset) pending.push([name, data, id]);
          // The read in flight may have been answered before the upstream lost its cursor, so changes between that
          // snapshot and the stream's new start would be in neither: read once more after it (DW-33). A reset heard
          // with no read in flight (waiting on a retry, or before the first read) needs nothing: the next read is newer.
          else if (loading) again = true;
        } else pending.push([name, data, id]);
        return;
      }
      if (apply(deps.getModel(), name, data, id) === "refetch") {
        loaded = false;
        void read();
      } else deps.bump();
    },
    get loaded() {
      return loaded;
    },
    dispose() {
      alive = false;
      ctl?.abort();
      if (retry !== undefined) deps.cancelAfter(retry);
    }
  };
}

