import { request } from "node:http";
import { join } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { googleOperator } from "./auto-enrollment-auth.js";
import { configuredPrivateReadAuth, type PrivateReadAuth } from "./genesis-private-read-auth.js";
import { candystoreBaseUrl } from "./candystore-url.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const filters = new Set(["from", "to", "evaluator", "project", "cli", "bucket", "status", "disposition", "limit", "before"]);
const privateKeys = /^(?:prompt|prompt_text|reply|reply_text|model_inputs?|request|content|rationale|instructions|error_message|raw|definitions)$/i;
const limit = 8 * 1024 * 1024;
type Result = { status: number; data: unknown };
function publicData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(publicData);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => !privateKeys.test(key)).map(([key, val]) => [key, publicData(val)]));
  return value;
}
function socketRequest(socketPath: string, path: string, method = "GET", body?: unknown): Promise<Result> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ socketPath, path, method, headers: payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {} }, res => {
      const chunks: Buffer[] = []; let size = 0;
      res.on("data", (chunk: Buffer) => { size += chunk.length; if (size > limit) req.destroy(new Error("oversized")); else chunks.push(chunk); });
      res.on("error", reject);
      res.on("end", () => { try { resolve({ status: res.statusCode ?? 502, data: JSON.parse(Buffer.concat(chunks).toString()) }); } catch { reject(new Error("invalid_response")); } });
    });
    const timer = setTimeout(() => req.destroy(new Error("timeout")), 5000);
    req.on("close", () => clearTimeout(timer));
    req.on("error", reject); req.end(payload);
  });
}
async function candy(path: string): Promise<unknown> {
  const res = await fetch(candystoreBaseUrl() + path, { signal: AbortSignal.timeout(5000) });
  if (!res.ok || !res.body) throw new Error("unavailable");
  const reader = res.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try { for (;;) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > limit) throw new Error("oversized"); chunks.push(value); } }
  finally { await reader.cancel().catch(() => undefined); }
  return publicData(JSON.parse(Buffer.concat(chunks).toString()));
}
function validBody(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const b = value as Record<string, unknown>;
  return Object.keys(b).length === 6 && ["assessment_id", "revision", "bucket_id", "verdict", "rationale", "supersedes"].every(k => k in b) &&
    typeof b.assessment_id === "string" && uuid.test(b.assessment_id) && Number.isSafeInteger(b.revision) && (b.revision as number) > 0 &&
    (b.bucket_id === null || (typeof b.bucket_id === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(b.bucket_id))) &&
    ["valid", "invalid", "uncertain"].includes(String(b.verdict)) && (b.rationale === null || (typeof b.rationale === "string" && b.rationale.length <= 4000)) &&
    (b.supersedes === null || (typeof b.supersedes === "string" && uuid.test(b.supersedes)));
}
/** The inspector's own reason for refusing a judgment, if it is one of the known codes. */
function refusal(data: unknown): string {
  const code = (data as { error?: unknown } | null)?.error;
  return typeof code === "string" && ["unknown_revision", "unknown_bucket", "unknown_superseded_assessment"].includes(code) ? code : "invalid_assessment";
}
export function registerEvaluationRoutes(app: FastifyInstance, opts: { socketPath?: string; auth?: PrivateReadAuth } = {}) {
  const socket = opts.socketPath ?? process.env.EVALUATION_INSPECTOR_SOCKET ?? join(process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 0}`, "33god-evaluations/inspector.sock");
  const auth = opts.auth ?? configuredPrivateReadAuth(process.env);
  app.get<{ Querystring: Record<string, unknown> }>("/api/modules/evaluations/overview", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(req.query)) {
      if (!filters.has(key) || typeof value !== "string" || value.length > 512) return reply.code(400).send({ error: "invalid_filter" });
      query.set(key, value);
    }
    const summaryQuery = new URLSearchParams(query); summaryQuery.delete("limit"); summaryQuery.delete("before");
    const errors: { part: string; code: string }[] = [];
    const part = async (name: string, load: () => Promise<unknown>) => { try { return await load(); } catch { errors.push({ part: name, code: "unavailable" }); return null; } };
    const [list, summary, configured] = await Promise.all([
      part("list", () => candy(`/evaluations?${query}`)), part("summary", () => candy(`/evaluations/summary?${summaryQuery}`)),
      part("configured", async () => { const result = await socketRequest(socket, "/evaluators"); if (result.status !== 200) throw new Error(); return publicData(result.data); }),
    ]);
    return { generated_at: new Date().toISOString(), list, summary, configured, errors };
  });
  const guard = async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header("Cache-Control", "private, no-store");
    const target = req.raw.url ?? "";
    if (!/^\/api\/modules\/evaluations\/private\/[0-9a-f-]+(?:\/assessments)?$/i.test(target) || target.includes("%")) return reply.code(404).send({ error: "not_found" });
    const authorization = req.headers.authorization;
    if (!auth || req.headers.origin !== auth.origin || !authorization?.startsWith("Bearer ") || !(await googleOperator(authorization.slice(7), auth.auth))) return reply.code(403).send({ error: "forbidden" });
  };
  app.route<{ Params: { id: string }; Body: unknown }>({ method: ["GET", "POST"], url: "/api/modules/evaluations/private/:id", onRequest: guard, handler: async (req, reply) => {
    if (req.method !== "GET" || !uuid.test(req.params.id)) return reply.code(404).send({ error: "not_found" });
    try { const result = await socketRequest(socket, `/evaluations/${req.params.id}`); if (result.status === 200) return result.data; if (result.status === 404) return reply.code(404).send({ error: "evaluation_not_found" }); }
    catch { /* safe error below */ }
    return reply.code(502).send({ error: "inspector_unavailable" });
  } });
  app.post<{ Params: { id: string }; Body: unknown }>("/api/modules/evaluations/private/:id/assessments", { onRequest: guard, bodyLimit: 20_000 }, async (req, reply) => {
    if (!uuid.test(req.params.id) || !validBody(req.body)) return reply.code(400).send({ error: "invalid_assessment" });
    try { const result = await socketRequest(socket, `/evaluations/${req.params.id}/assessments`, "POST", req.body); if (result.status === 200 || result.status === 201) return reply.code(result.status).send(result.data); if (result.status === 409) return reply.code(409).send({ error: "assessment_conflict" }); if (result.status === 404) return reply.code(404).send({ error: "evaluation_not_found" }); if (result.status === 400) return reply.code(400).send({ error: refusal(result.data) }); }
    catch { /* safe error below */ }
    return reply.code(502).send({ error: "inspector_unavailable" });
  });
}
