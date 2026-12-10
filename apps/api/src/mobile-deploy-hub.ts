import { STATUS_CODES } from "node:http";
import type { FastifyInstance } from "fastify";
import { fetch } from "undici";
import { createSseRelay, describeError, type RelayFetch } from "./sse-relay.js";

export const READ_TIMEOUT_MS = { read: 4_000, history: 10_000 } as const;
export const DEFAULT_OWN_HOLDERS: Record<string, string[]> = {
  "jaradd@gmail.com": ["delorenj@big-chungus", "delorenj@mommymac.local"]
};

export function windowRange(windowDays: number, nowMs: number): { from: string; to: string } {
  const to = Math.floor(nowMs / 60_000) * 60_000;
  return { from: new Date(to - windowDays * 86_400_000).toISOString(), to: new Date(to).toISOString() };
}

type Problem = { type: string; title: string; status: number; detail: string; code: string; exit: number; reason: string };
function problem(status: number, code: string, reason: string, detail: string): Problem {
  return { type: `urn:holocene:mobile-deploy-hub:problem:${code}`, title: STATUS_CODES[status] ?? "Error", status, detail, code, exit: status === 400 ? 2 : 1, reason };
}
const usage = (reason: string, detail: string) => problem(400, "MDH_USAGE", reason, detail);
const down = (detail: string) => problem(502, "MDH_HUB_DOWN", "hub-down", detail);
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
type Query = Record<string, unknown>;
type Read = {
  path: string; upstream: (params: Record<string, string>) => string; key: string; timeout: keyof typeof READ_TIMEOUT_MS;
  query?: (query: Query) => URLSearchParams | Problem;
  check?: (body: Record<string, unknown>) => Problem | undefined;
};
function rangeQuery(query: Query, capacity: boolean): URLSearchParams | Problem {
  if (typeof query.window !== "string" || !["1", "7", "14", "30"].includes(query.window)) return usage("bad-window", "window must be one of 1, 7, 14 or 30 days");
  const params = new URLSearchParams(windowRange(Number(query.window), Date.now()));
  if (capacity) {
    if (query.pool !== undefined && query.resource !== undefined) return usage("bad-query", "pool and resource are mutually exclusive");
    for (const key of ["pool", "resource"]) {
      const value = query[key];
      if (value !== undefined) {
        if (typeof value !== "string" || value.length < 1 || value.length > 64) return usage("bad-query", `invalid ${key}`);
        params.set(key, value);
      }
    }
  }
  return params;
}
function historyQuery(query: Query): URLSearchParams | Problem {
  const params = new URLSearchParams();
  for (const key of ["resource", "pool", "claimant", "repo", "from", "to", "cursor", "limit"]) {
    const value = query[key];
    if (value !== undefined) {
      if (typeof value !== "string" || !value.length) return usage("bad-query", `invalid ${key}`);
      params.set(key, value);
    }
  }
  return params;
}
function checkStatus(body: Record<string, unknown>): Problem | undefined {
  if (body.contract !== 1) return problem(502, "MDH_CONTRACT", "unsupported-contract", "unsupported hub status contract");
  if (body.format !== 1 || typeof body.checked_at !== "string" || !isRecord(body.hosts) || !isRecord(body.registry)) return problem(502, "MDH_CONTRACT", "bad-document", "invalid hub status document");
}
const READS: Read[] = [
  ...["health", "discovery", "resources", "pools"].map((key): Read => ({ path: key, upstream: () => `/${key}`, key, timeout: "read" })),
  { path: "status", upstream: () => "/status", key: "status", timeout: "read", check: checkStatus },
  { path: "capacity", upstream: () => "/capacity", key: "capacity", timeout: "history", query: (q) => rangeQuery(q, true) },
  { path: "utilisation", upstream: () => "/utilisation", key: "utilisation", timeout: "history", query: (q) => rangeQuery(q, false) },
  { path: "history", upstream: () => "/history", key: "history", timeout: "history", query: historyQuery },
  { path: "leases/:id", upstream: (params) => `/leases/${encodeURIComponent(params.id)}`, key: "lease", timeout: "read" }
];

type Options = { fetchImpl?: typeof import("undici").fetch; baseUrl?: string; pingMs?: number; ownHolders?: Record<string, string[]> };
export function registerMobileDeployHubRoutes(app: FastifyInstance, opts: Options = {}) {
  const baseUrl = (opts.baseUrl ?? process.env.MOBILE_DEPLOY_HUB_API_URL ?? "http://127.0.0.1:8794").replace(/\/+$/, "");
  const fetchImpl = opts.fetchImpl ?? fetch;
  const ownHolders = opts.ownHolders ?? DEFAULT_OWN_HOLDERS;
  void ownHolders;
  for (const row of READS) {
    app.get(`/api/modules/mobile-deploy-hub/${row.path}`, async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const sendProblem = (p: Problem) => reply.type("application/problem+json").status(p.status).send(p);
      const params = request.params as Record<string, string>;
      if (row.key === "lease" && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(params.id)) return sendProblem(usage("bad-id", "invalid lease id"));
      const query = row.query?.(request.query as Query);
      if (query && !(query instanceof URLSearchParams)) return sendProblem(query);
      const suffix = query?.toString();
      try {
        const response = await fetchImpl(`${baseUrl}${row.upstream(params)}${suffix ? `?${suffix}` : ""}`, { signal: AbortSignal.timeout(READ_TIMEOUT_MS[row.timeout]) });
        const text = await response.text();
        let body: unknown;
        try { body = JSON.parse(text); } catch { throw new Error("hub returned non-JSON"); }
        if (!isRecord(body)) throw new Error("hub returned a non-object JSON document");
        if (!response.ok) return reply.type("application/problem+json").status(response.status).send(body);
        const error = row.check?.(body);
        if (error) return sendProblem(error);
        return { source: { name: `mobile-deploy-hub/${row.key}`, value: "live", ageSeconds: 0, down: false }, [row.key]: body };
      } catch (error) { return sendProblem(down(describeError(error, READ_TIMEOUT_MS[row.timeout]))); }
    });
  }
  const relay = createSseRelay(app, {
    fetchImpl: fetchImpl as unknown as RelayFetch, upstreamKeepaliveMs: 15_000, pingFromKeepalive: true, pingMs: opts.pingMs,
    renderError: (reason) => ({ status: 502, contentType: "application/problem+json", body: down(reason) })
  });
  app.get("/api/modules/mobile-deploy-hub/stream", (request, reply) => relay(request, reply, `${baseUrl}/stream`));
}
