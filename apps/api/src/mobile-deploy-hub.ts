import { STATUS_CODES } from "node:http";
import type { FastifyInstance } from "fastify";
import { Agent, fetch } from "undici";
import { createSseRelay, describeError } from "./sse-relay.js";

export const TIMEOUT_MS = { read: 4_000, history: 10_000, write: 25_000, slotForceRelease: 210_000, emulatorTake: 900_000, streamConnect: 10_000, streamBody: 45_000 } as const;
export const SOURCE_MAX_SECONDS = 60;
export const DEFAULT_OWN_HOLDERS: Record<string, string[]> = {
  "jaradd@gmail.com": ["delorenj@big-chungus", "delorenj@mommymac.local"]
};
export function ownHoldersFor(user: unknown, map: Record<string, string[]>): string[] {
  if (typeof user !== "string" || !user.trim()) return [];
  return [...new Set([user, ...(Object.hasOwn(map, user) ? map[user] : [])])];
}
function validateOwnHolders(value: unknown): asserts value is Record<string, string[]> {
  if (!isRecord(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      !Object.values(value).every((holders) => Array.isArray(holders) && Array.from(holders).every((holder) => typeof holder === "string" && holder.length > 0))) {
    throw new TypeError("ownHolders must be a plain object of arrays of non-empty strings");
  }
}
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
type Read = { path: string; upstream: (params: Record<string, string>) => string; key: string; timeout: "read" | "history"; query?: (query: Query) => URLSearchParams | Problem };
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
type WriteKind = "lease" | "extend" | "release" | "force" | "reservation" | "cancel" | "register" | "edit" | "retire";
type WriteRow = { path: string; kind: WriteKind; upstream: (params: Record<string, string>) => string };
const WRITES: WriteRow[] = [
  { path: "leases", kind: "lease", upstream: () => "/leases" },
  ...(["extend", "release", "force-release"] as const).map((action): WriteRow => ({ path: `leases/:id/${action}`, kind: action === "force-release" ? "force" : action, upstream: (p) => `/leases/${encodeURIComponent(p.id)}/${action}` })),
  { path: "reservations/:runKey/force-release", kind: "reservation", upstream: (p) => `/reservations/${encodeURIComponent(p.runKey)}/force-release` },
  { path: "requests/:id/cancel", kind: "cancel", upstream: (p) => `/requests/${encodeURIComponent(p.id)}/cancel` },
  { path: "registry/resources", kind: "register", upstream: () => "/registry/resources" },
  { path: "registry/resources/:id", kind: "edit", upstream: (p) => `/registry/resources/${encodeURIComponent(p.id)}` },
  { path: "registry/resources/:id/retire", kind: "retire", upstream: (p) => `/registry/resources/${encodeURIComponent(p.id)}/retire` }
];
type BuiltWrite = { body: Obj; timeout: "write" | "slotForceRelease" | "emulatorTake" };
function buildWrite(kind: WriteKind, input: unknown, params: Record<string, string>, holder: string): BuiltWrite | Problem {
  if (!isRecord(input)) return usage("bad-body", "body must be an object");
  if ((params.id !== undefined && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(params.id)) || (params.runKey !== undefined && !/^[A-Za-z0-9._-]{1,128}$/.test(params.runKey))) return usage("bad-id", "invalid id");
  const slot = kind === "force" && /^emulator-[0-9]+$/.test(params.id);
  const body: Obj = { actor: { holder, via: "control-surface" } };
  const required: string[] = ({ lease: ["id", "why"], extend: ["resource", "for_ms"], release: ["resource"], force: slot ? ["why"] : ["resource", "why"], reservation: ["name", "why"], cancel: ["resource"], register: ["kind", "name", "host"], edit: ["if_rev"], retire: ["if_rev"] })[kind];
  const fields: string[] = ({ lease: ["id", "resource", "match", "for_ms", "why"], extend: ["resource", "for_ms", "override"], release: ["resource"], force: slot ? ["why"] : ["resource", "why"], reservation: ["name", "why"], cancel: ["resource", "pool", "why"], register: ["kind", "name", "host", "identity", "capabilities", "if_rev", "why"], edit: ["if_rev", "name", "capabilities", "identity", "why"], retire: ["if_rev", "why"] })[kind];
  if (kind === "lease" && ((input.resource === undefined) === (input.match === undefined))) return usage("bad-target", "exactly one of resource and match is required");
  for (const field of fields) {
    const value = input[field];
    if (value === undefined && !required.includes(field)) continue;
    let valid = true;
    if (field === "id") valid = typeof value === "string" && /^[le]-[0-9a-f]{12}$/.test(value);
    else if (["resource", "match", "pool", "name", "kind", "host"].includes(field)) valid = typeof value === "string" && value.trim().length > 0;
    else if (field === "why") valid = typeof value === "string";
    else if (field === "for_ms" || field === "if_rev") valid = Number.isSafeInteger(value) && (value as number) >= (field === "for_ms" ? 1 : 0);
    else if (field === "override") valid = isRecord(value) && (value.why === undefined || typeof value.why === "string");
    else if (field === "identity") valid = isRecord(value) && Object.values(value).every((v) => typeof v === "string");
    else if (field === "capabilities") valid = isRecord(value) && Object.values(value).every((v) => typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (kind === "edit" && v === null));
    if (!valid) return usage(`bad-${field.replaceAll("_", "-")}`, `invalid ${field}`);
    body[field] = field === "override" ? { ...((value as Obj).why === undefined ? {} : { why: (value as Obj).why }) } : value;
  }
  if (kind === "lease") {
    const emulator = input.resource === "emulator" || (typeof input.match === "string" && /\b(profile=|kind=emulator-pool\b)/.test(input.match));
    if (emulator && !(input.id as string).startsWith("e-")) return usage("bad-id", "an emulator take needs an e- id");
    body.for_ms ??= 3_600_000;
    body.holder = holder;
    body.claimant_kind = "person";
  }
  return { body, timeout: slot ? "slotForceRelease" : kind === "lease" && (input.id as string).startsWith("e-") ? "emulatorTake" : "write" };
}
type Options = { fetchImpl?: typeof import("undici").fetch; baseUrl?: string; pingMs?: number; ownHolders?: Record<string, string[]>; timeoutMs?: { [K in keyof typeof TIMEOUT_MS]?: number } };
export function registerMobileDeployHubRoutes(app: FastifyInstance, opts: Options = {}) {
  const baseUrl = (opts.baseUrl ?? process.env.MOBILE_DEPLOY_HUB_API_URL ?? "http://127.0.0.1:8794").replace(/\/+$/, "");
  const fetchImpl = opts.fetchImpl ?? fetch;
  const configuredOwnHolders = opts.ownHolders === undefined ? DEFAULT_OWN_HOLDERS : opts.ownHolders;
  validateOwnHolders(configuredOwnHolders);
  const ownHolders = Object.fromEntries(Object.entries(configuredOwnHolders).map(([user, holders]) => [user, [...holders]]));
  const timeouts = { ...TIMEOUT_MS, ...opts.timeoutMs };
  const agent = (headersTimeout: number, bodyTimeout = headersTimeout) => new Agent({ headersTimeout, bodyTimeout, connectTimeout: Math.min(headersTimeout, 10_000) });
  const agents = { read: agent(timeouts.read), history: agent(timeouts.history), write: agent(timeouts.write), slotForceRelease: agent(timeouts.slotForceRelease), emulatorTake: agent(timeouts.emulatorTake), stream: agent(timeouts.streamConnect, timeouts.streamBody) };
  app.addHook("onClose", async () => { await Promise.all(Object.values(agents).map((a) => a.close())); });
  const cache = new Map<string, { value: unknown; predates: string[]; at: number }>();
  async function read(path: string, timeout: "read" | "history"): Promise<{ status: number; body: Obj }> {
    const response = await fetchImpl(`${baseUrl}${path}`, { dispatcher: agents[timeout] });
    const text = await response.text();
    let body: unknown;
    try { body = JSON.parse(text); } catch { throw new Error("hub returned non-JSON"); }
    if (!isRecord(body)) throw new Error("hub returned a non-object JSON document");
    return { status: response.status, body };
  }
  async function writeGate(): Promise<Problem | undefined> {
    try {
      const result = await read("/health", "read");
      if (result.status < 200 || result.status >= 300) return down(`hub health returned ${result.status}${result.body.code ? ` ${result.body.code}` : ""}`);
      return checkContract(result.body, "health");
    } catch (error) { return down(describeError(error, timeouts.read)); }
  }
  for (const row of WRITES) {
    app.post(`/api/modules/mobile-deploy-hub/${row.path}`, {
      onRequest: async (request, reply) => {
        reply.header("Cache-Control", "no-store");
        const holder = request.headers["x-forwarded-user"];
        if (typeof holder !== "string" || !holder.trim()) {
          const p = problem(403, "MDH_NO_IDENTITY", "no-identity", "signed-in identity is required");
          return reply.type("application/problem+json").status(p.status).send(p);
        }
      },
      errorHandler: (error, _request, reply) => {
        if (error.statusCode === 400 || error.statusCode === 415) {
          const p = usage("bad-body", "body must be a JSON object");
          return reply.type("application/problem+json").status(p.status).send(p);
        }
        return reply.send(error);
      }
    }, async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const sendProblem = (p: Problem) => reply.type("application/problem+json").status(p.status).send(p);
      const holder = request.headers["x-forwarded-user"];
      if (typeof holder !== "string" || !holder.trim()) return sendProblem(problem(403, "MDH_NO_IDENTITY", "no-identity", "signed-in identity is required"));
      const params = request.params as Record<string, string>;
      const built = buildWrite(row.kind, request.body === undefined ? {} : request.body, params, holder);
      if ("status" in built) return sendProblem(built);
      const gate = await writeGate();
      if (gate) return sendProblem(gate);
      const timeout = timeouts[built.timeout];
      try {
        const response = await fetchImpl(`${baseUrl}${row.upstream(params)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(built.body), redirect: "manual", dispatcher: agents[built.timeout] });
        const body: unknown = await response.json();
        if (!isRecord(body)) throw new Error("hub returned a non-object JSON document");
        return reply.type(response.status >= 200 && response.status < 300 ? "application/json" : "application/problem+json").status(response.status).send(body);
      } catch (error) {
        const cause = isRecord(error) && isRecord(error.cause) ? error.cause.code : undefined;
        if (typeof cause === "string" && ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"].includes(cause)) return sendProblem(down(describeError(error, timeout)));
        return sendProblem(problem(504, "MDH_UNKNOWN", "unknown", `the write may have applied; ${describeError(error, timeout)}`));
      }
    });
  }
  app.post("/api/modules/mobile-deploy-hub/identity/verify", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (typeof request.headers["x-forwarded-user"] !== "string" || !request.headers["x-forwarded-user"].trim()) {
      const p = problem(403, "MDH_NO_IDENTITY", "no-identity", "signed-in identity is required");
      return reply.type("application/problem+json").status(p.status).send(p);
    }
    const body = request.body;
    if (!isRecord(body) || Object.keys(body).some(key => !["platform", "serial", "model", "transport_id"].includes(key)) ||
        !["android", "ios"].includes(String(body.platform)) ||
        (body.platform === "android" && (typeof body.serial !== "string" || !/^[A-Za-z0-9]{1,128}$/.test(body.serial) ||
          typeof body.model !== "string" || !/^[A-Za-z0-9\s_-]{1,128}$/.test(body.model))) ||
        (body.transport_id !== undefined && (typeof body.transport_id !== "string" || !/^[A-Za-z0-9._-]+:\d{1,5}$/.test(body.transport_id)))) {
      const p = usage("bad-identity", "invalid identity verification request");
      return reply.type("application/problem+json").status(p.status).send(p);
    }
    try {
      const response = await fetchImpl(`${baseUrl}/identity/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), redirect: "manual", dispatcher: agents.write });
      const result: unknown = await response.json();
      if (!isRecord(result) || typeof result.outcome !== "string" || typeof result.verified !== "boolean" || !isRecord(result.observed)) throw new Error("invalid identity verification document");
      return reply.status(response.status).send({ outcome: result.outcome, verified: result.verified, checked_at: stamp(result.checked_at) ?? null, observed: { serial: str(result.observed.serial) ?? null, model: str(result.observed.model) ?? null } });
    } catch (error) {
      const p = down(describeError(error, timeouts.write));
      return reply.type("application/problem+json").status(p.status).send(p);
    }
  });
  app.get("/api/modules/mobile-deploy-hub/identity", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const user = request.headers["x-forwarded-user"];
    const own = ownHoldersFor(user, ownHolders);
    return { holder: own.length ? user : null, own };
  });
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
        const result = await read(`${path}${suffix ? `?${suffix}` : ""}`, row.timeout);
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
        const p = down(describeError(error, timeouts[row.timeout]));
        return failure(p, p.status, p.detail);
      }
    });
  }
  const relay = createSseRelay(app, {
    fetchImpl, dispatcher: agents.stream, upstreamKeepaliveMs: 15_000, pingFromKeepalive: true, pingMs: opts.pingMs,
    renderError: (reason) => ({ status: 502, contentType: "application/problem+json", body: down(reason) })
  });
  app.get("/api/modules/mobile-deploy-hub/stream", (request, reply) => relay(request, reply, `${baseUrl}/stream`));
  return { writeGate, agents };
}
