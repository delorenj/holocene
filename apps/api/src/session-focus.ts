// Holocene's server-side adapter for the Wingman session-focus scope (WING-8; the consumer
// contract is Wingman's docs/session-focus.md). Wingman owns durable guidance and monitoring;
// this module only proxies the focus CRUD so the pad's browser bundle never sees the sidecar
// credentials: they are read here at runtime from the existing DeLoSecrets item (the same item
// Wingman's edge.py uses), held in memory only, and never logged, returned, or written anywhere.
//
//   GET    /api/session-focus/projects
//   POST   /api/session-focus/sessions
//   GET    /api/session-focus/sessions
//   GET    /api/session-focus/sessions/:id
//   PATCH  /api/session-focus/sessions/:id      (If-Match forwarded)
//   PUT    /api/session-focus/sessions/:id      (If-Match forwarded)
//   DELETE /api/session-focus/sessions/:id      (If-Match forwarded)
//
// Truthful proxying: upstream validation/precondition errors pass through; upstream authentication
// and infrastructure failures become generic 503. The native device authenticates separately.
// Nothing is cached (Cache-Control: no-store on every answer).
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { authorizedDevice, deviceCredentialsProvider } from "./focus-device-auth.js";
import { isFocusRequest, noncanonicalFocusPath } from "./http-policy.js";

const execFileAsync = promisify(execFile);

/** The existing Wingman sidecar item; fields client_id and credential. Never a new secret. */
export const WINGMAN_FOCUS_ITEM = "op://DeLoSecrets/hvdwh33bt2zwmf3u3qcbvz46se";
const OP_TIMEOUT_MS = 15_000;
const UPSTREAM_TIMEOUT_MS = 10_000;

export const UNAVAILABLE = { error: "focus_unavailable" } as const;

export type FocusCredentials = { clientId: string; clientSecret: string };
export type FocusCredentialsProvider = (() => Promise<FocusCredentials | undefined>) & { invalidate?: () => void };

export type FocusDeps = {
  /** Base of the loopback Wingman focus scope, e.g. http://127.0.0.1:8791/v1/session-focus. */
  baseUrl: string;
  credentials: FocusCredentialsProvider;
  fetchImpl: typeof fetch;
};

/**
 * Production provider: `op read` of the two existing fields, with the same shape as Wingman's
 * own credentials(). The resolved pair is cached in process memory only; a failure is not
 * cached, so a later request retries after `op` recovers. Values never leave this closure.
 */
export function opCredentialsProvider(item: string = WINGMAN_FOCUS_ITEM): FocusCredentialsProvider {
  let cached: FocusCredentials | undefined;
  let inflight: Promise<FocusCredentials | undefined> | undefined;
  const read = async (field: string): Promise<string | undefined> => {
    try {
      const { stdout } = await execFileAsync(process.env.OP_BIN ?? "op", ["read", "--no-newline", `${item}/${field}`], { timeout: OP_TIMEOUT_MS });
      return stdout.trim() || undefined;
    } catch {
      return undefined;
    }
  };
  const provider: FocusCredentialsProvider = () => {
    if (cached) return Promise.resolve(cached);
    inflight ??= Promise.all([read("client_id"), read("credential")])
      .then(([clientId, clientSecret]) => {
        inflight = undefined;
        if (!clientId || !clientSecret) return undefined;
        return (cached = { clientId, clientSecret });
      })
      .catch(() => {
        inflight = undefined;
        return undefined;
      });
    return inflight;
  };
  provider.invalidate = () => { cached = undefined; };
  return provider;
}

export function defaultFocusDeps(env: NodeJS.ProcessEnv = process.env): FocusDeps {
  return {
    baseUrl: (env.WINGMAN_FOCUS_URL ?? "http://127.0.0.1:8791/v1/session-focus").replace(/\/+$/u, ""),
    credentials: opCredentialsProvider(),
    fetchImpl: fetch
  };
}

type UpstreamAnswer = { status: number; body: unknown; etag: string | null };

/**
 * One upstream call with the scope's service headers built from scratch. The incoming request's
 * headers are never forwarded: a browser Origin must not reach the loopback scope (it refuses
 * browser callers with 403), and no client-supplied credential header is ever honoured here.
 */
async function callUpstream(
  deps: FocusDeps,
  method: string,
  path: string,
  opts: { ifMatch?: string; body?: unknown } = {}
): Promise<UpstreamAnswer | undefined> {
  // Only the loopback focus process may receive the server-held sidecar pair.
  let base: URL;
  try { base = new URL(deps.baseUrl); } catch { return undefined; }
  if (base.protocol !== "http:" || base.hostname !== "127.0.0.1" || base.pathname !== "/v1/session-focus" || base.username || base.password || base.search || base.hash) return undefined;
  const creds = await deps.credentials();
  if (!creds) return undefined;
  const headers: Record<string, string> = {
    "CF-Access-Client-Id": creds.clientId,
    "CF-Access-Client-Secret": creds.clientSecret,
    Accept: "application/json"
  };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.ifMatch) headers["If-Match"] = opts.ifMatch;
  let res: Response;
  try {
    res = await deps.fetchImpl(`${deps.baseUrl}${path}`, {
      method,
      redirect: "error",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });
  } catch {
    return undefined;
  }
  if (res.status === 401) deps.credentials.invalidate?.();
  if (res.status === 401 || res.status === 403 || res.status >= 500 || (res.status >= 300 && res.status < 400)) return undefined;
  const text = await res.text().catch(() => "");
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    return undefined; // a non-JSON answer is not a focus answer: unavailable, not guessed
  }
  return { status: res.status, body, etag: res.headers.get("etag") };
}

/** Pass the upstream answer through, or fail closed. Monitoring data is never cached. */
function sendUpstream(reply: FastifyReply, answer: UpstreamAnswer | undefined) {
  reply.header("Cache-Control", "no-store");
  if (!answer || answer.status >= 500) return reply.code(503).send(UNAVAILABLE);
  if (answer.etag) reply.header("ETag", answer.etag);
  return reply.code(answer.status).send(answer.body);
}

function ifMatchOf(req: FastifyRequest): string | undefined {
  const value = req.headers["if-match"];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function registerSessionFocusRoutes(app: FastifyInstance, deps: FocusDeps = defaultFocusDeps(), devices = deviceCredentialsProvider()) {
  app.addHook("onRequest", async (req, reply) => {
    if (!isFocusRequest(req)) return;
    reply.header("Cache-Control", "no-store");
    if (noncanonicalFocusPath(req)) return reply.code(404).send({ error: "not_found" });
    if (!await authorizedDevice(req.headers.authorization, devices)) return reply.code(401).send({ error: "unauthorized" });
    const resource = req.url.split("?")[0];
    if (!/^\/api\/session-focus\/(?:projects|sessions(?:\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?)$/iu.test(resource))
      return reply.code(404).send({ error: "not_found" });
  });
  app.get("/api/session-focus/projects", { exposeHeadRoute: false }, async (_req, reply) =>
    sendUpstream(reply, await callUpstream(deps, "GET", "/projects")));

  app.post("/api/session-focus/sessions", async (req, reply) =>
    sendUpstream(reply, await callUpstream(deps, "POST", "/sessions", { body: req.body ?? {} })));

  app.get("/api/session-focus/sessions", { exposeHeadRoute: false }, async (_req, reply) =>
    sendUpstream(reply, await callUpstream(deps, "GET", "/sessions")));

  const sessionPath = (id: string) => `/sessions/${encodeURIComponent(id)}`;

  app.get<{ Params: { id: string } }>("/api/session-focus/sessions/:id", { exposeHeadRoute: false }, async (req, reply) =>
    sendUpstream(reply, await callUpstream(deps, "GET", sessionPath(req.params.id))));

  app.patch<{ Params: { id: string } }>("/api/session-focus/sessions/:id", async (req, reply) =>
    sendUpstream(reply, await callUpstream(deps, "PATCH", sessionPath(req.params.id), { ifMatch: ifMatchOf(req), body: req.body ?? {} })));

  app.put<{ Params: { id: string } }>("/api/session-focus/sessions/:id", async (req, reply) =>
    sendUpstream(reply, await callUpstream(deps, "PUT", sessionPath(req.params.id), { ifMatch: ifMatchOf(req), body: req.body ?? {} })));

  app.delete<{ Params: { id: string } }>("/api/session-focus/sessions/:id", async (req, reply) =>
    sendUpstream(reply, await callUpstream(deps, "DELETE", sessionPath(req.params.id), { ifMatch: ifMatchOf(req) })));
}
