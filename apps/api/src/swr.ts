// Stale-while-revalidate for the snapshots the dashboard polls.
//
// Every page polls its module every few seconds, and a snapshot that has to be
// rebuilt on the request path makes the operator wait for it: 2026-12-02, the
// fleet snapshot took 1.3-2.7 s on every /hq poll and the hub snapshot 0.2 s on
// every poll of the home page (its 4 s TTL was shorter than the 5 s poll). Here a
// value younger than `freshMs` is served as is; an older one, up to `maxStaleMs`,
// is served at once while one background rebuild runs; only a cold or expired
// cache makes the caller wait, and concurrent callers share that one build.
// A failed background rebuild keeps the last value (the next request tries
// again); a failed foreground build rejects, as an uncached read would.

export type Swr<T> = {
  /** The value, following the rules above. */
  get(): Promise<T>;
  /** Forgets the value and any build in flight (after a write the snapshot reflects), so the next get() starts a new build and waits. */
  invalidate(): void;
  /** Starts a build now unless one is running or the value is fresh (startup warm-up). */
  warm(): void;
};

export function swr<T>(build: () => Promise<T>, opts: { freshMs: number; maxStaleMs: number; now?: () => number }): Swr<T> {
  const now = opts.now ?? Date.now;
  let value: { at: number; v: T } | undefined;
  let inflight: Promise<T> | undefined;
  // Bumped by invalidate(): a build that began before it must not store its (older) answer.
  let generation = 0;

  const rebuild = (): Promise<T> => {
    if (inflight) return inflight;
    const gen = generation;
    const startedAt = now();
    const p: Promise<T> = build()
      .then((v) => {
        if (gen === generation) value = { at: startedAt, v };
        return v;
      })
      .finally(() => {
        if (inflight === p) inflight = undefined;
      });
    inflight = p;
    return p;
  };

  return {
    async get() {
      const age = value ? now() - value.at : Infinity;
      if (value && age < opts.freshMs) return value.v;
      if (value && age < opts.maxStaleMs) {
        rebuild().catch(() => undefined);
        return value.v;
      }
      return rebuild();
    },
    invalidate() {
      generation++;
      value = undefined;
      // A build already running began before the write: the next get() must start its own, not join it.
      // The old build still answers the callers already waiting on it, but stores nothing.
      inflight = undefined;
    },
    warm() {
      if (value && now() - value.at < opts.freshMs) return;
      rebuild().catch(() => undefined);
    }
  };
}

/** One Swr per key object (an event store), so a second store never sees the first one's snapshot. */
export function swrPer<K extends object, T>(build: (key: K) => Promise<T>, opts: { freshMs: number; maxStaleMs: number; now?: () => number }) {
  const caches = new WeakMap<K, Swr<T>>();
  return (key: K): Swr<T> => {
    let c = caches.get(key);
    if (!c) {
      c = swr(() => build(key), opts);
      caches.set(key, c);
    }
    return c;
  };
}
