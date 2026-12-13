const PATH = /^\/api\/modules\/genesis\/(?:roster|clients\/[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}\/context)$/;
const reply = (status: number, error: string) => Response.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });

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
  const reader = request.body?.getReader();
  if (!reader) return reply(400, "invalid_request");
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > 512) { await reader.cancel(); return reply(400, "invalid_request"); } chunks.push(part.value); }
    const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length !== 1 ||
        typeof (data as { path?: unknown }).path !== "string" || !PATH.test((data as { path: string }).path)) return reply(400, "invalid_request");
    const path = (data as { path: string }).path;
    const internal = (process.env.HOLOCENE_API_INTERNAL_URL ?? "http://localhost:4000").replace(/\/$/, "");
    const upstream = await fetch(`${internal}${path}`, { method: "GET", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { authorization: bearer, origin } });
    if (!upstream.ok) return reply(upstream.status === 403 ? 403 : 503, upstream.status === 403 ? "forbidden" : "unavailable");
    if (!(upstream.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return reply(503, "unavailable");
    return new Response(upstream.body, { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  } catch { return reply(503, "unavailable"); }
}
