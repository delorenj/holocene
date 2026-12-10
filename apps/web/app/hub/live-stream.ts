// The shared live feed for any page that rides a stream the Holocene API relays (Candybar's Schedule tab, the
// mobile-deploy-hub board). The page owns recovery for every failure (a proxy's 502 stops a browser's own retries,
// because EventSource gives up for good on a non-200), with backoff from 1 s doubling to 30 s, reset by the next
// readable frame. Each reconnect carries the last seen id as `after`, so the upstream replays exactly the missed
// frames or answers `reset` when it cannot. The relay pings between frames; a line silent for SILENCE_MS is dead (a
// proxy can drop it without an error) and is replaced. Never a poll: one EventSource at a time, nothing periodic.

export type StreamStatus = "connecting" | "live" | "reconnecting";
export type Source = Pick<EventSource, "addEventListener" | "removeEventListener" | "close">;
export const SILENCE_MS = 45_000;
export type LiveStreamOptions = {
  url: string;
  events: readonly string[];
  onEvent: (name: string, data: unknown, id: string) => void;
  onStatus: (status: StreamStatus, detail?: string) => void;
  createSource?: (url: string) => Source;
};
export function subscribeLiveStream(options: LiveStreamOptions): () => void {
  const createSource = options.createSource ?? ((url) => new EventSource(url));
  let active = true;
  let lastId = "";
  let retryDelay = 1000;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let release: (() => void) | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  const heard = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => reconnect("Live updates went silent"), SILENCE_MS);
  };

  const disconnect = () => {
    clearTimeout(watchdog);
    watchdog = undefined;
    release?.();
    release = undefined;
  };

  function reconnect(why = "Live updates were interrupted") {
    if (!active) return;
    disconnect();
    options.onStatus("reconnecting", `${why}; retrying in ${Math.round(retryDelay / 1000)}s.`);
    retryTimer = setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30_000);
  }

  function connect() {
    retryTimer = undefined;
    if (!active) return;
    const separator = options.url.includes("?") ? "&" : "?";
    const url = lastId ? `${options.url}${separator}${new URLSearchParams({ after: lastId })}` : options.url;
    let source: Source;
    try {
      source = createSource(url);
    } catch {
      reconnect();
      return;
    }
    let current = true;
    const listeners: Array<[string, EventListener]> = [];
    release = () => {
      current = false;
      for (const [name, listener] of listeners) source.removeEventListener(name, listener);
      source.close();
    };
    const listen = (name: string, listener: (event: MessageEvent<string>) => void) => {
      const guarded: EventListener = (event) => {
        if (active && current) listener(event as MessageEvent<string>);
      };
      listeners.push([name, guarded]);
      source.addEventListener(name, guarded);
    };

    // Open means the proxy reached the upstream; a resumed stream may carry nothing but pings until the next change.
    listen("open", () => {
      heard();
      options.onStatus("live");
    });
    listen("ping", heard);
    for (const name of options.events) {
      listen(name, (event) => {
        heard();
        if (event.lastEventId) lastId = event.lastEventId;
        let data: unknown;
        try {
          data = JSON.parse(event.data);
        } catch {
          return; // one unreadable frame is skipped; the next absolute-state event repairs the row
        }
        retryDelay = 1000;
        options.onEvent(name, data, event.lastEventId);
      });
    }
    listen("error", () => reconnect());
  }

  options.onStatus("connecting");
  connect();
  return () => {
    active = false;
    clearTimeout(retryTimer);
    retryTimer = undefined;
    disconnect();
  };
}
