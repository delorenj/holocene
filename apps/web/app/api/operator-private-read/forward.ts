const EVALUATION_PATH = /^\/api\/modules\/evaluations\/private\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PATH = /^\/api\/modules\/(?:genesis\/(?:roster|clients\/[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}\/context)|project-activity\/[a-z0-9][a-z0-9._-]{0,99}\/source\/(?:1h|24h|3d)\/[A-Za-z0-9][A-Za-z0-9:._-]{0,159})$/;
const reply = (status: number, error: string) => Response.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });
const BODY_TIMEOUT_MS = 2000;
const RESPONSE_LIMIT = 1024 * 1024;

export async function boundedRead(stream: ReadableStream<Uint8Array>, limit: number, signal: AbortSignal): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  let abort!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(new Error("read aborted"));
    if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    for (;;) {
      const part = await Promise.race([reader.read(), interrupted]);
      if (part.done) return Buffer.concat(chunks);
      size += part.value.length;
      if (size > limit) throw new Error("body too large");
      chunks.push(part.value);
    }
  } finally {
    signal.removeEventListener("abort", abort);
    void reader.cancel().catch(() => {});
  }
}

/** One controlled POST shape; the selected API read identity is in the JSON body, not the URL. */
export async function forwardPrivateRead(request: Request): Promise<Response> {
  const origin = process.env.HOLOCENE_AUTO_OPERATOR_ORIGIN;
  const audience = process.env.HOLOCENE_AUTO_GOOGLE_AUDIENCE;
  const operator = process.env.HOLOCENE_AUTO_OPERATOR_EMAIL;
  if (!origin || !audience || !operator) return reply(503, "unavailable");
  try {
    const parsed = new URL(origin);
    if (parsed.origin !== origin || !["http:", "https:"].includes(parsed.protocol)) return reply(503, "unavailable");
  } catch { return reply(503, "unavailable"); }
  const requestUrl = new URL(request.url);
  if (requestUrl.pathname !== "/api/operator-private-read" || requestUrl.search || requestUrl.href.includes("?") || request.method !== "POST" || request.headers.get("origin") !== origin ||
      request.headers.get("content-type") !== "application/json" ||
      request.headers.get("sec-fetch-site") === "cross-site") return reply(403, "forbidden");
  const bearer = request.headers.get("authorization");
  if (!bearer?.startsWith("Bearer ") || bearer.length > 8200) return reply(403, "forbidden");
  if (!request.body) return reply(400, "invalid_request");
  const inputSignal = AbortSignal.any([request.signal, AbortSignal.timeout(BODY_TIMEOUT_MS)]);
  try {
    const bytes = await boundedRead(request.body, 512, inputSignal);
    if (inputSignal.aborted) return reply(400, "invalid_request");
    const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length !== 1 ||
        typeof (data as { path?: unknown }).path !== "string" || !(PATH.test((data as { path: string }).path) || EVALUATION_PATH.test((data as { path: string }).path))) return reply(400, "invalid_request");
    const path = (data as { path: string }).path;
    const internal = (process.env.HOLOCENE_API_INTERNAL_URL ?? "http://localhost:4000").replace(/\/$/, "");
    const upstreamSignal = AbortSignal.any([request.signal, AbortSignal.timeout(10000)]);
    const upstream = await fetch(`${internal}${path}`, { method: "GET", cache: "no-store", redirect: "error", signal: upstreamSignal,
      headers: { authorization: bearer, origin } });
    if (upstream.status === 404 && EVALUATION_PATH.test(path)) return reply(404, "evaluation_not_found");
    if (!upstream.ok) return reply(upstream.status === 403 ? 403 : 503, upstream.status === 403 ? "forbidden" : "unavailable");
    if ((upstream.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() !== "application/json" || !upstream.body) return reply(503, "unavailable");
    const body = await boundedRead(upstream.body, EVALUATION_PATH.test(path) ? 8 * RESPONSE_LIMIT : RESPONSE_LIMIT, upstreamSignal);
    if (upstreamSignal.aborted) return reply(503, "unavailable");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    JSON.parse(text);
    return new Response(text, { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  } catch { return reply(503, "unavailable"); }
}
