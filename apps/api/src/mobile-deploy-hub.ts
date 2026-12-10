import { STATUS_CODES } from "node:http";
import type { FastifyInstance } from "fastify";
import { fetch } from "undici";
import { createSseRelay, describeError, type RelayFetch } from "./sse-relay.js";

export const READ_TIMEOUT_MS = { read: 4_000, history: 10_000 } as const;
export const SOURCE_MAX_SECONDS = 60;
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
const badDocument = (key: string) => problem(502, "MDH_CONTRACT", "bad-document", `invalid hub ${key} document`);
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
type Obj = Record<string, unknown>;
const str = (v: unknown) => typeof v === "string" ? v : undefined;
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : undefined;
const bool = (v: unknown) => typeof v === "boolean" ? v : undefined;
const stamp = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : undefined;
type Parser = (v: unknown) => unknown;
const nullable = (parse: Parser): Parser => (v) => parse(v) ?? null;
const prims: Parser = (v) => isRecord(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x === null || typeof x === "string" || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x)))) : undefined;
const strings: Parser = (v) => Array.isArray(v) ? v.filter((x) => typeof x === "string") : undefined;
function object(fields: Record<string, Parser>): Parser {
  return (value) => {
    if (!isRecord(value)) return undefined;
    const out: Obj = {};
    for (const [key, parse] of Object.entries(fields)) {
      if (!(key in value)) continue;
      const parsed = parse(value[key]);
      if (parsed !== undefined) out[key] = parsed;
    }
    return out;
  };
}
function rows(parse: Parser, required: (row: Obj) => boolean): Parser {
  return (value) => Array.isArray(value) ? value.flatMap((item) => {
    if (!isRecord(item) || !required(item)) return [];
    const result = parse(item);
    return result === undefined ? [] : [result];
  }) : undefined;
}
const req = (key: string) => (row: Obj) => typeof row[key] === "string";
const s = str, n = num, b = bool, t = stamp, ns = nullable(str), nn = nullable(num), nt = nullable(stamp);
const reachability = object({ state: s, checked_at: nt, age_ms_at_receipt: nn, received_at: nn, since: nt, source: ns });
const resource = object({ id: s, lock: s, name: s, kind: s, host: s, identity: nullable(prims), capabilities: prims, deploy_target: b, seeded: b, seed_missing: b, created_at: nt, retired_at: nt, visibility: s, reachability });
const pool = object({ name: s, kind: s, members: strings, gate: ns });
const discoveryDevice = object({ id: s, serial: ns, model: ns, state: s });
const eventRow: Parser = (v) => {
  const projected = object({ id: s, host: s })(v) as Obj;
  if (isRecord(v) && isRecord(v.event)) projected.event = v.event;
  return projected;
};
const range = object({ lo: n, hi: n });
const replaySide = object({ wait_mean_ms: range, wait_p95_ms: range, abandoned: range, transient: b });
const claimant = object({ kind: s, holder: ns, repo: ns, run: ns });
const starving = object({ host: s, resource: ns, pool: ns, lock: ns, lease_id: ns, request: ns, claimant, since: t, starving_at: t, ended_at: nt });
const hold = object({ role: s, place: n, kind: ns, holder: ns, lease_id: ns, why: ns, since: nt, until: nt });
const pending = object({ host: ns, event_id: ns, at: nt, lock: s, resource: ns, repo: s, run: s, job: ns, holds: nullable(rows(hold, () => true)), holds_more: n, blocked_by: ns, closed_at: nt });
const capacityTarget = object({
  target: object({ kind: s, id: s, host: ns }), members: strings, c: n,
  sample: object({ arrivals: n, holds: n, flexible: n, pinned: n, censored: n, excluded: object({ hub_job: n, internal: n, smoke: n, admin: n, match: n }) }),
  pinned_share: nn, low_data: b, method: object({ name: s, warmup_h: n, traces: n, scenarios: n, notes: s }),
  measured: object({ arrivals_per_week: n, hold_mean_ms: nn, hold_var_ms2: nn, wait_mean_ms: nn, wait_p95_ms: nn, utilisation: nn, abandoned_share: nn }),
  replay: object({ c: replaySide, c_plus_1: replaySide }), savings_hours_per_week: range, fidelity: nn, flags: strings,
  model: nullable(object({ name: s, offered_erlangs: n, stable: b, c_min: n, ca2: nn, cs2: nn, wq_ms_c: nn, wq_ms_c_plus_1: nn })),
  series: rows(object({ start: t, arrivals: n, wait_mean_ms: nn, wait_p95_ms: nn, starved: n }), () => true), bucket_ms: n,
  starved: rows(starving, () => true), pending: rows(pending, () => true)
});
const times = object({ held: n, idle_while_reserved: n, idle: n, away: n, unknown: n });
const utilResource = object({ id: s, name: s, kind: s, host: s, span_ms: n, ms: times, shares: times });
const utilSlot = object({ resource: s, slot: s, span_ms: n, ms: times, shares: times });
const projections: Record<string, Parser> = {
  health: object({ ok: b, service: s, contract: n, hub_version: s, ports: object({ hub_api: n, host_agent: n }), registry: s }),
  discovery: object({ format: n, host: s, via: s, port: nn, note: ns, devices: rows(discoveryDevice, req("id")) }),
  resources: object({ rev: n, source: s, resources: rows(resource, req("id")) }),
  pools: object({ rev: n, source: s, pools: rows(pool, req("name")) }),
  capacity: object({ format: n, contract: n, window: object({ from: t, to: t }), checked_at: t, partial: b, synced_through: prims, targets: rows(capacityTarget, (row) => isRecord(row.target) && req("kind")(row.target) && req("id")(row.target)) }),
  utilisation: object({ format: n, from: t, to: t, window_ms: n, resources: rows(utilResource, req("id")), slots: rows(utilSlot, req("slot")), partial: b, synced_through: prims, checked_at: t }),
  history: object({ format: n, events: rows(eventRow, req("id")), cursor: ns, more: b, partial: b, synced_through: prims, unreachable_ranges: rows(object({ host: s, from: t, to: t }), () => true), cross_host_order: s, checked_at: t }),
  lease: object({ lease_id: s, resource: s, lock: s, device: s, holder: s, why: s, claimant_kind: s, started_at: t, expires_at: t, env: prims, emulator: nullable(object({ slot: s, serial: s, profile: s, console_port: n, adb_server_port: n })) })
};
type Query = Record<string, unknown>;
type Read = { path: string; upstream: (params: Record<string, string>) => string; key: string; timeout: keyof typeof READ_TIMEOUT_MS; query?: (query: Query) => URLSearchParams | Problem };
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
function checkContract(body: Obj, key: string): Problem | undefined {
  if (num(body.contract) === undefined) return badDocument(key);
  if (body.contract !== 1) return problem(502, "MDH_CONTRACT", "unsupported-contract", `hub serves contract ${body.contract}; this module reads contract 1`);
}
function checkDocument(body: Obj, key: string): Problem | undefined {
  if (key === "health" || key === "status") {
    const error = checkContract(body, key);
    if (error) return error;
  }
  if (key === "status" && (body.format !== 1 || typeof body.checked_at !== "string" || !isRecord(body.hosts) || !isRecord(body.registry))) return badDocument(key);
  const container: Record<string, string> = { discovery: "devices", resources: "resources", pools: "pools", capacity: "targets", utilisation: "resources", history: "events" };
  if (container[key] && !Array.isArray(body[container[key]])) return badDocument(key);
  if (key === "lease" && typeof body.lease_id !== "string") return badDocument(key);
}
const READS: Read[] = [
  ...["health", "discovery", "resources", "pools", "status"].map((key): Read => ({ path: key, upstream: () => `/${key}`, key, timeout: "read" })),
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
  const cache = new Map<string, { value: unknown; predates: string[]; at: number }>();
  async function read(path: string, timeout: number): Promise<{ status: number; body: Obj }> {
    const response = await fetchImpl(`${baseUrl}${path}`, { signal: AbortSignal.timeout(timeout) });
    const text = await response.text();
    let body: unknown;
    try { body = JSON.parse(text); } catch { throw new Error("hub returned non-JSON"); }
    if (!isRecord(body)) throw new Error("hub returned a non-object JSON document");
    return { status: response.status, body };
  }
  async function writeGate(): Promise<Problem | undefined> {
    try {
      const result = await read("/health", READ_TIMEOUT_MS.read);
      if (result.status < 200 || result.status >= 300) return down(`hub health returned ${result.status}${result.body.code ? ` ${result.body.code}` : ""}`);
      return checkContract(result.body, "health");
    } catch (error) { return down(describeError(error, READ_TIMEOUT_MS.read)); }
  }
  for (const row of READS) {
    app.get(`/api/modules/mobile-deploy-hub/${row.path}`, async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const sendProblem = (p: Problem | Obj, status = (p as Problem).status) => reply.type("application/problem+json").status(status).send(p);
      const params = request.params as Record<string, string>;
      if (row.key === "lease" && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(params.id)) return sendProblem(usage("bad-id", "invalid lease id"));
      const input = request.query as Query;
      const query = row.query?.(input);
      if (query && !(query instanceof URLSearchParams)) return sendProblem(query);
      const path = row.upstream(params);
      const cacheInput = row.key === "capacity" ? [input.window, input.pool, input.resource] : row.key === "utilisation" ? [input.window] : row.key === "history" ? query?.toString() : undefined;
      const cacheKey = JSON.stringify([path, cacheInput]);
      const source = (value: "live" | "stale", ageSeconds: number, detail?: string) => ({ name: `mobile-deploy-hub/${row.key}`, value, ageSeconds, maxSeconds: SOURCE_MAX_SECONDS, down: value === "stale", ...(detail === undefined ? {} : { detail }) });
      const answer = (value: unknown, predates: string[], state: ReturnType<typeof source>) => ({ source: state, [row.key]: value, ...(row.key === "status" ? {} : { predates }) });
      const failure = (p: Problem | Obj, status: number, detail: string) => {
        const saved = cache.get(cacheKey);
        return saved ? answer(saved.value, saved.predates, source("stale", Math.round((Date.now() - saved.at) / 1000), detail)) : sendProblem(p, status);
      };
      try {
        const suffix = query?.toString();
        const result = await read(`${path}${suffix ? `?${suffix}` : ""}`, READ_TIMEOUT_MS[row.timeout]);
        if (result.status === 404 && result.body.code === "HUB_NO_ROUTE" && result.body.reason === "no-route") { cache.delete(cacheKey); return answer(null, ["route"], source("live", 0, `hub predates ${path}`)); }
        if (result.status >= 400 && result.status < 500) { cache.delete(cacheKey); return sendProblem(result.body, result.status); }
        if (result.status < 200 || result.status >= 300) return failure(result.body, result.status, `hub returned ${result.status}${result.body.code ? ` ${result.body.code}` : ""}`);
        const error = checkDocument(result.body, row.key);
        if (error?.reason === "unsupported-contract") { cache.delete(cacheKey); return sendProblem(error); }
        if (error) return failure(error, error.status, error.detail);
        const predates = row.key === "resources" && (result.body.resources as unknown[]).some((item) => isRecord(item) && isRecord(item.reachability) && !("since" in item.reachability)) ? ["reachability.since"] : [];
        const value = row.key === "status" ? result.body : projections[row.key](result.body);
        cache.delete(cacheKey);
        cache.set(cacheKey, { value, predates, at: Date.now() });
        if (cache.size > 100) cache.delete(cache.keys().next().value!);
        return answer(value, predates, source("live", 0));
      } catch (error) {
        const p = down(describeError(error, READ_TIMEOUT_MS[row.timeout]));
        return failure(p, p.status, p.detail);
      }
    });
  }
  const relay = createSseRelay(app, {
    fetchImpl: fetchImpl as unknown as RelayFetch, upstreamKeepaliveMs: 15_000, pingFromKeepalive: true, pingMs: opts.pingMs,
    renderError: (reason) => ({ status: 502, contentType: "application/problem+json", body: down(reason) })
  });
  app.get("/api/modules/mobile-deploy-hub/stream", (request, reply) => relay(request, reply, `${baseUrl}/stream`));
  return { writeGate };
}
