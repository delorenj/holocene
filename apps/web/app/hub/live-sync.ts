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
      // Candybars the stream archived stay out even if the API's list had not caught up yet.
      const model = deps.fromSnapshot(await deps.fetchSnapshot(ctl.signal), deps.getModel());
      if (!alive) return;
      // Events that arrived while the snapshot was read are applied on top; each is absolute state.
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
      retry = deps.after(() => void read(), deps.retryMs);
    } finally {
      loading = false;
      if (alive && again) void read();
    }
  }

  return {
    read,
    /** A row action moved fires (a rest-of-day skip): buffer like a `reset` until the new snapshot lands. */
    refetch() {
      loaded = false;
      void read();
    },
    /** One stream event: applied now when the model is current, buffered while a snapshot is on its way. */
    event(name: string, data: unknown, id?: string) {
      if (!alive) return;
      if (!loaded) {
        if (name === "reset") {
          pending.length = 0;
          if (deps.onReset) pending.push([name, data, id]);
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

