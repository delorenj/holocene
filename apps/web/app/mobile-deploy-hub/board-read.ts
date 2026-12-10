import type { Source } from "../hub/types";
import { needsPoolsRead, parsePools, type Pool } from "./board-model";

export async function readModule(
  url: string,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const response = await fetchImpl(url, { cache: "no-store", signal });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      [
        body.code,
        body.detail ??
          body.reason ??
          `${response.status} ${response.statusText}`,
      ]
        .filter(Boolean)
        .join(": "),
    );
  }
  return body;
}

export function createPoolsReader(deps: {
  read: (signal: AbortSignal) => Promise<unknown>;
  after: (fn: () => void, ms: number) => unknown;
  cancelAfter: (handle: unknown) => void;
  onPools: (pools: Pool[]) => void;
  onSource: (source: Source) => void;
}) {
  let requested: number | null = null;
  let controller: AbortController | undefined;
  let timer: unknown;
  let disposed = false;
  let generation = 0;

  function stopCurrent() {
    controller?.abort();
    if (timer !== undefined) deps.cancelAfter(timer);
    timer = undefined;
  }

  function want(rev: number | null) {
    if (disposed || !needsPoolsRead(rev, requested)) return;
    requested = rev;
    stopCurrent();
    const current = ++generation;
    controller = new AbortController();
    const signal = controller.signal;
    // Retried only after a failure: a thrown read, or the module's cached answer (`source.down`) while the hub is away.
    const retryLater = () => {
      timer = deps.after(() => {
        timer = undefined;
        void run();
      }, 5000);
    };
    const run = async () => {
      try {
        const result = (await deps.read(signal)) as { source?: Source };
        if (disposed || current !== generation) return;
        deps.onPools(parsePools(result));
        deps.onSource(result.source ?? { name: "pools", value: "live" });
        if (result.source?.down) retryLater();
      } catch (error) {
        if (disposed || current !== generation) return;
        deps.onSource({
          name: "pools",
          value: "stale",
          down: true,
          detail: error instanceof Error ? error.message : String(error),
        });
        retryLater();
      }
    };
    void run();
  }
  function dispose() {
    disposed = true;
    generation++;
    stopCurrent();
  }
  return { want, dispose };
}
