import { boundedRead } from "../operator-private-read/forward";

const pathPattern = /^\/api\/modules\/evaluations\/private\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/assessments$/;
const reply = (status: number, error: string) => Response.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });
export async function forwardAssessment(request: Request): Promise<Response> {
  const origin = process.env.HOLOCENE_AUTO_OPERATOR_ORIGIN;
  if (!origin || !process.env.HOLOCENE_AUTO_GOOGLE_AUDIENCE || !process.env.HOLOCENE_AUTO_OPERATOR_EMAIL) return reply(503, "unavailable");
  try { const url = new URL(origin); if (url.origin !== origin || !["http:", "https:"].includes(url.protocol)) return reply(503, "unavailable"); } catch { return reply(503, "unavailable"); }
  const url = new URL(request.url);
  const bearer = request.headers.get("authorization");
  if (url.pathname !== "/api/operator-assessment" || url.search || url.href.includes("?") || request.method !== "POST" || request.headers.get("origin") !== origin || request.headers.get("sec-fetch-site") === "cross-site" || request.headers.get("content-type") !== "application/json" || !bearer?.startsWith("Bearer ") || bearer.length > 8200) return reply(403, "forbidden");
  if (!request.body) return reply(400, "invalid_request");
  try {
    const inputSignal = AbortSignal.any([request.signal, AbortSignal.timeout(2000)]);
    const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await boundedRead(request.body, 20000, inputSignal))) as { path?: unknown; assessment?: unknown };
    if (inputSignal.aborted || !input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).sort().join(",") !== "assessment,path" || typeof input.path !== "string" || !pathPattern.test(input.path) || !input.assessment || typeof input.assessment !== "object" || Array.isArray(input.assessment)) return reply(400, "invalid_request");
    const internal = (process.env.HOLOCENE_API_INTERNAL_URL ?? "http://localhost:4000").replace(/\/$/, "");
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10000)]);
    const upstream = await fetch(`${internal}${input.path}`, { method: "POST", headers: { authorization: bearer, origin, "content-type": "application/json" }, body: JSON.stringify(input.assessment), cache: "no-store", redirect: "error", signal });
    // The page must tell a final refusal (400, 404, 409) from a failure that is safe to retry.
    const refusals: Record<number, string> = { 400: "invalid_assessment", 403: "forbidden", 404: "evaluation_not_found", 409: "assessment_conflict" };
    if (!upstream.ok) return refusals[upstream.status] ? reply(upstream.status, refusals[upstream.status]) : reply(503, "unavailable");
    if ((upstream.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() !== "application/json" || !upstream.body) return reply(503, "unavailable");
    const body = await boundedRead(upstream.body, 65536, signal);
    if (signal.aborted) return reply(503, "unavailable");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body); JSON.parse(text);
    return new Response(text, { headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  } catch { return reply(503, "unavailable"); }
}
