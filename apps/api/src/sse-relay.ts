import { PassThrough, Readable } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { streamHeaders } from "./event-stream.js";

const STREAM_CONNECT_TIMEOUT_MS = 10_000;
export const STREAM_PING_MS = 15_000;
export const PING_FRAME = "event: ping\ndata: {}\n\n";

export type RelayFetch = typeof import("undici").fetch;
export type RelayError = { status: number; contentType?: string; body: unknown };
export type RelayOptions = {
  fetchImpl: RelayFetch;
  dispatcher?: import("undici").Dispatcher;
  upstreamKeepaliveMs: number;
  pingFromKeepalive: boolean;
  renderError: (reason: string) => RelayError;
  pingMs?: number;
  onReset?: (frame: string) => void;
};

type FrameOptions = { pingFromKeepalive?: boolean; onReset?: (frame: string) => void; silenceMs?: number; onSilence?: () => void };

export function describeError(err: unknown, timeoutMs: number): string {
  if (err instanceof Error) {
    const cause = (err as { cause?: { code?: string } }).cause;
    const code = (err as { code?: string }).code;
    if (err.name === "TimeoutError" || err.name === "AbortError" || [code, cause?.code].some((c) => c === "UND_ERR_HEADERS_TIMEOUT" || c === "UND_ERR_BODY_TIMEOUT")) return `timed out after ${timeoutMs}ms`;
    return cause?.code ? `${err.message} (${cause.code})` : err.message;
  }
  return String(err);
}

/** Forward whole frames, inserting id-less pings only between frames. The reset hook is a side effect:
 * Candybar clients refetch on reset; hub clients replace the snapshot and refetch history. */
export function withPings(source: Readable, intervalMs = STREAM_PING_MS, frameOpts: FrameOptions = {}): PassThrough {
  const out = new PassThrough();
  let partial = "";
  let quietSince = Date.now();
  let silence: ReturnType<typeof setTimeout> | undefined;
  const resetSilence = () => {
    if (silence) clearTimeout(silence);
    if (frameOpts.silenceMs !== undefined) silence = setTimeout(() => {
      out.end();
      frameOpts.onSilence?.();
      source.destroy();
    }, frameOpts.silenceMs);
  };
  resetSilence();
  source.setEncoding("utf8");
  source.on("data", (chunk: string) => {
    resetSilence();
    partial += chunk;
    let match: RegExpExecArray | null;
    while ((match = /\r?\n\r?\n/.exec(partial))) {
      const frame = partial.slice(0, match.index + match[0].length);
      partial = partial.slice(frame.length);
      out.write(frameOpts.pingFromKeepalive && /^: keepalive\r?\n\r?\n$/.test(frame) ? PING_FRAME : frame);
      quietSince = Date.now();
      const eventFields = [...frame.matchAll(/^event(?::([^\n]*))?\r?$/gm)];
      const event = eventFields.at(-1)?.[1]?.replace(/\r$/, "").replace(/^ /, "") ?? "";
      if (event === "reset") {
        try { void Promise.resolve(frameOpts.onReset?.(frame)).catch(() => {}); } catch { /* A side effect cannot break the stream. */ }
      }
    }
  });
  const timer = setInterval(() => {
    if (partial || Date.now() - quietSince < intervalMs) return;
    out.write(PING_FRAME);
    quietSince = Date.now();
  }, Math.max(10, Math.floor(intervalMs / 3)));
  const stop = () => { clearInterval(timer); if (silence) clearTimeout(silence); };
  source.on("end", () => { stop(); out.end(partial); });
  source.on("error", () => { stop(); out.end(); });
  out.on("close", () => { stop(); source.destroy(); });
  return out;
}

/** One upstream connection per viewer; neither upstream headers nor reset side effects leak into the response. */
export function createSseRelay(app: FastifyInstance, options: RelayOptions) {
  const open = new Set<AbortController>();
  app.addHook("preClose", async () => { for (const ctl of open) ctl.abort(); });
  return async (request: FastifyRequest, reply: FastifyReply, upstreamUrl: string) => {
    const header = request.headers["last-event-id"];
    const query = request.query as Record<string, unknown> | undefined;
    const lastId = typeof header === "string" && header ? header : typeof query?.after === "string" ? query.after : "";
    const ctl = new AbortController();
    open.add(ctl);
    reply.raw.once("close", () => { ctl.abort(); open.delete(ctl); });
    const fail = (reason: string) => {
      const error = options.renderError(reason);
      if (error.contentType) reply.header("Content-Type", error.contentType);
      return reply.status(error.status).send(error.body);
    };
    let connect: ReturnType<typeof setTimeout> | undefined;
    let upstream: Awaited<ReturnType<RelayFetch>>;
    try {
      const timeout = new Promise<never>((_, reject) => {
        connect = setTimeout(() => { ctl.abort(); reject(Object.assign(new Error("connection timed out"), { name: "TimeoutError" })); }, STREAM_CONNECT_TIMEOUT_MS);
      });
      upstream = await Promise.race([options.fetchImpl(upstreamUrl, {
        method: "GET", headers: { accept: "text/event-stream", ...(/^[\w-]{1,64}$/.test(lastId) ? { "last-event-id": lastId } : {}) }, signal: ctl.signal, ...(options.dispatcher ? { dispatcher: options.dispatcher } : {})
      }), timeout]);
    } catch (err) {
      open.delete(ctl);
      ctl.abort();
      return fail(describeError(err, STREAM_CONNECT_TIMEOUT_MS));
    } finally { if (connect) clearTimeout(connect); }
    if (!upstream.ok || !upstream.body) {
      const text = (await upstream.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 120);
      ctl.abort();
      open.delete(ctl);
      return fail(`HTTP ${upstream.status}${text ? `: ${text}` : ""}`);
    }
    const source = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
    const out = withPings(source, options.pingMs, { pingFromKeepalive: options.pingFromKeepalive, onReset: options.onReset, silenceMs: options.upstreamKeepaliveMs * 3, onSilence: () => ctl.abort() });
    ctl.signal.addEventListener("abort", () => { out.end(); source.destroy(); }, { once: true });
    if (ctl.signal.aborted) { out.end(); source.destroy(); }
    out.once("close", () => { ctl.abort(); open.delete(ctl); });
    streamHeaders(reply);
    reply.header("Content-Type", "text/event-stream; charset=utf-8");
    return reply.send(out);
  };
}
