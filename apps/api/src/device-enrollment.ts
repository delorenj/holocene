import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";
import { readRetainedReplies, type BloodbankDelivery } from "@holocene/bloodbank-client";
import type { EventStore } from "./event-store.js";
import { loadEnrollmentOwner, registryLabel, type EnrollmentOwner } from "./device-enrollment-owner.js";
import { uuid5 } from "./invocation-control.js";

const exec = promisify(execFile);
const NS = "6ba7b811-9dad-11d1-80b4-00c04fd430c8";
const TYPE = "bloodbank.project.device.enroll";
const SUBJECT = "bloodbank.rpy.project.device.enroll";
const HUB = (process.env.MOBILE_DEPLOY_HUB_API_URL ?? "http://127.0.0.1:8794").replace(/\/+$/, "");
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const displayName = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 80 && !/[\u0000-\u001f\u007f]/.test(v);
const SERIAL = /^[A-Za-z0-9]{1,128}$/;
const MODEL = /^[A-Za-z0-9\s_-]{1,128}$/;
const HOLDER = /^[A-Za-z0-9_.@:-]{1,120}$/;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export type EnrollmentInput = { name: string; display_name: string; serial: string; model: string; kind: "phone" | "tablet"; attempt: number; transport_id?: string };
export function enrollmentCommandId(input: EnrollmentInput, holder: string): string {
  return uuid5(NS, `${TYPE}|holocene|${input.serial}|${input.model}|${input.name}|${input.kind}|${JSON.stringify(input.display_name)}|${holder}|${input.attempt}`);
}
export function enrollmentKey(input: EnrollmentInput): string {
  return uuid5(NS, `${TYPE}|android|${input.name}|${input.serial}|`);
}
function requestSlot(input: EnrollmentInput, holder: string): string {
  return `device_enroll_request:${uuid5(NS, `${TYPE}|holocene|${input.name}|${input.serial}|${input.model}|${input.kind}|${JSON.stringify(input.display_name)}|${holder}`)}`;
}
export function validEnrollment(value: unknown): value is EnrollmentInput {
  return isObject(value) && typeof value.name === "string" && NAME.test(value.name) && value.name.length <= 28 && displayName(value.display_name) && typeof value.serial === "string" && SERIAL.test(value.serial) &&
    typeof value.model === "string" && MODEL.test(value.model) && (value.kind === "phone" || value.kind === "tablet") &&
    Number.isInteger(value.attempt) && Number(value.attempt) >= 1 && Number(value.attempt) <= 100 &&
    (value.transport_id === undefined || (typeof value.transport_id === "string" && /^[A-Za-z0-9._-]+:\d{1,5}$/.test(value.transport_id))) &&
    Object.keys(value).every(k => ["name", "display_name", "serial", "model", "kind", "attempt", "transport_id"].includes(k));
}

type Outcome = { state: "pending" | "confirmed" | "failed" | "unavailable"; command_id: string; device_name: string; device_id?: string; already_enrolled?: boolean; error?: { code: string; message: string; retryable: boolean }; facts?: string[] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length >= 1 && v.length <= max;
const uuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const has = (v: Record<string, unknown>, key: string) => Object.hasOwn(v, key);
const only = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).every(k => keys.includes(k));
function dateTime(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) return false;
  const year = Number(value.slice(0, 4)), month = Number(value.slice(5, 7)), day = Number(value.slice(8, 10));
  return month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}
const ERROR_CODES = ["invalid_request", "expired", "idempotency_conflict", "kind_conflict", "identity_mismatch", "device_unreachable", "registry_collision", "registry_refused", "registry_unavailable", "platform_unavailable", "host_unavailable", "internal"];
/** device.enroll.json's closed reply_data and state rules, plus this producer's frozen request correlation. */
function validReply(env: unknown, expected: { name: string; key: string } | null): env is Record<string, unknown> & { data: Record<string, unknown> } {
  if (!expected || !isObject(env) || !isObject(env.data)) return false;
  const data = env.data;
  if (env.type !== TYPE || env.kind !== "reply" || env.specversion !== "1.0" || env.subject !== SUBJECT ||
      env.source !== "urn:33god:service:mobile-deploy-hub" || env.producer !== "mobile-deploy-hub" || env.service !== "mobile-deploy-hub" ||
      env.domain !== "project" || env.datacontenttype !== "application/json" || env.schemaref !== `${TYPE}.v1` ||
      env.dataschema !== `apicurio://holyfields/${TYPE}/versions/1` || !dateTime(env.time) ||
      !isObject(env.actor) || !text(env.actor.type, 200) || !text(env.actor.agent_id, 200) ||
      ["cli", "provider", "model"].some(k => has(env.actor as Record<string, unknown>, k) && (env.actor as Record<string, unknown>)[k] !== null && typeof (env.actor as Record<string, unknown>)[k] !== "string")) return false;
  if (!only(data, ["command_id", "idempotency_key", "device_name", "state", "device_id", "host", "already_enrolled", "event_ids", "error", "timestamp"]) ||
      !uuid(data.command_id) || !uuid(data.idempotency_key) || data.idempotency_key !== expected.key || data.device_name !== expected.name ||
      env.ordering_key !== `device:${expected.name}` || env.causationid !== data.command_id || env.correlationid !== data.command_id ||
      !["pending", "confirmed", "failed", "unavailable"].includes(String(data.state)) || !dateTime(data.timestamp) ||
      env.id !== uuid5(NS, `${TYPE}|reply|${data.command_id}|${data.state}`)) return false;
  if (has(data, "host") && (!text(data.host, 120) || !/^[A-Za-z0-9_.-]+$/.test(data.host))) return false;
  if (has(data, "event_ids") && (data.state === "pending" || !Array.isArray(data.event_ids) || data.event_ids.length < 1 || !data.event_ids.every(uuid))) return false;
  if (data.state === "confirmed") {
    if (!text(data.device_id, 120) || typeof data.already_enrolled !== "boolean" || has(data, "error")) return false;
  } else if (has(data, "device_id") || has(data, "already_enrolled")) return false;
  if (data.state === "failed" || data.state === "unavailable") {
    const error = data.error;
    if (!isObject(error) || !only(error, ["code", "message", "retryable", "stored_kind", "requested_kind"]) ||
        !ERROR_CODES.includes(String(error.code)) || !text(error.message, 500) || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(error.message) || typeof error.retryable !== "boolean") return false;
    if (data.state === "unavailable" && !["platform_unavailable", "host_unavailable"].includes(String(error.code))) return false;
    if (error.code === "kind_conflict") {
      if (data.state !== "failed" || !["phone", "tablet"].includes(String(error.stored_kind)) || !["phone", "tablet"].includes(String(error.requested_kind))) return false;
    } else if (has(error, "stored_kind") || has(error, "requested_kind")) return false;
  } else if (has(data, "error")) return false;
  return true;
}
function expectedReply(store: Pick<EventStore, "meta">, id: unknown): { name: string; key: string } | null {
  if (!uuid(id)) return null;
  try {
    const expected: unknown = JSON.parse(store.meta(`device_enroll_command:${id}`) ?? "null");
    return isObject(expected) && typeof expected.name === "string" && uuid(expected.key) ? { name: expected.name, key: expected.key } : null;
  } catch { return null; }
}
function admissibleReply(message: BloodbankDelivery, store: Pick<EventStore, "meta">): boolean {
  if (message.stream !== "BLOODBANK_COMMANDS" || message.subject !== SUBJECT) return false;
  try {
    const env: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(message.data));
    const command = isObject(env) && isObject(env.data) ? env.data.command_id : null;
    return validReply(env, expectedReply(store, command));
  } catch { return false; }
}
/** Match the hub-attributed reply to the exact request, never merely by device name or a dispatch receipt. */
export function enrollmentOutcome(store: Pick<EventStore, "recent">, input: EnrollmentInput, holder: string): Outcome | null {
  const id = enrollmentCommandId(input, holder);
  const key = enrollmentKey(input);
  const replies = store.recent([TYPE], 5000).filter(row => {
    return row.stream === "BLOODBANK_COMMANDS" && row.subject === SUBJECT &&
      validReply(row.envelope, { name: input.name, key }) && row.envelope.data.command_id === id;
  });
  // Pending is interim; a terminal reply wins even if a delayed pending observation arrives later.
  const row = replies.find(r => isObject(r.envelope.data) && r.envelope.data.state !== "pending") ?? replies[0];
  if (!row || !isObject(row.envelope.data)) return null;
  const data = row.envelope.data;
  if (!["pending", "confirmed", "failed", "unavailable"].includes(String(data.state))) return null;
  if (data.state === "confirmed" && (typeof data.device_id !== "string" || typeof data.already_enrolled !== "boolean")) return null;
  if ((data.state === "failed" || data.state === "unavailable") && (!isObject(data.error) || typeof data.error.code !== "string" || typeof data.error.retryable !== "boolean")) return null;
  const eventIds = Array.isArray(data.event_ids) ? data.event_ids.filter((v): v is string => typeof v === "string") : [];
  const facts = store.recent(["bloodbank.project.device.enrolled", "bloodbank.project.device.collision", "bloodbank.project.device.verified", "bloodbank.project.device.mismatch"], 5000)
    .filter(r => r.stream === "BLOODBANK_EVENTS" && r.envelope.source === "urn:33god:service:mobile-deploy-hub" && r.envelope.causationid === id && eventIds.includes(r.envelope.id))
    .map(r => r.envelope.type);
  return { state: data.state as Outcome["state"], command_id: id, device_name: input.name,
    ...(typeof data.device_id === "string" ? { device_id: data.device_id } : {}),
    ...(typeof data.already_enrolled === "boolean" ? { already_enrolled: data.already_enrolled } : {}),
    ...(isObject(data.error) ? { error: { code: String(data.error.code), message: String(data.error.message ?? ""), retryable: data.error.retryable as boolean } } : {}), facts };
}

export type EnrollmentDeps = {
  store: EventStore;
  owner?: () => Promise<EnrollmentOwner>;
  hubRead?: (path: string, init?: RequestInit) => Promise<Response>;
  emit?: (input: EnrollmentInput, holder: string, id: string) => Promise<{ stream: string; seq: number }>;
  scan?: (after: number, receive: (message: BloodbankDelivery) => void) => Promise<{ first: number; last: number }>;
};
export function enrollmentCommandData(input: EnrollmentInput, holder: string) {
  return { platform: "android", kind: input.kind, device_name: input.name, display_name: input.display_name, model: input.model, serial: input.serial, requested_by: holder };
}
export async function emitEnrollment(input: EnrollmentInput, holder: string, id: string): Promise<{ stream: string; seq: number }> {
  const data = enrollmentCommandData(input, holder);
  const args = ["--type", TYPE, "--kind", "command", "--strict", "--ack", "--print-ids", "--source", "urn:33god:service:holocene-api",
    "--producer", "holocene", "--service", "holocene-api", "--actor-type", "operator", "--actor-id", "operator:holocene",
    "--command-id", id, "--correlation", id, "--data", JSON.stringify(data)];
  const { stdout } = await exec(process.env.BB_EMIT_EXECUTABLE ?? "/home/delorenj/.local/bin/bb-emit", args, { timeout: 15_000, maxBuffer: 256 * 1024 });
  const line = stdout.split("\n").reverse().find(s => s.trimStart().startsWith("{"));
  const receipt: unknown = line ? JSON.parse(line) : null;
  if (!isObject(receipt) || receipt.command_id !== id || receipt.stream !== "BLOODBANK_COMMANDS" || !Number.isInteger(receipt.seq) || Number(receipt.seq) < 1) throw new Error("Bloodbank did not confirm command dispatch");
  return { stream: receipt.stream, seq: receipt.seq as number };
}

export function registerDeviceEnrollmentRoutes(app: FastifyInstance, deps: EnrollmentDeps) {
  const owner = deps.owner ?? loadEnrollmentOwner;
  const hubRead = deps.hubRead ?? ((path: string, init?: RequestInit) => fetch(`${HUB}${path}`, { ...init, signal: AbortSignal.timeout(8_000) }));
  const scan = deps.scan ?? ((after, receive) => readRetainedReplies(after, receive, { servers: process.env.BLOODBANK_NATS_URL ?? process.env.NATS_URL ?? "nats://localhost:4222" }));
  let reading: Promise<void> | null = null;
  const sync = () => reading ??= (async () => {
    let after = Number(deps.store.meta("device_enroll_reply_seq") ?? 0);
    const start = after;
    const result = await scan(after, message => {
      if (admissibleReply(message, deps.store)) deps.store.ingest(message);
      after = message.sequence;
      deps.store.setMeta("device_enroll_reply_seq", String(after));
    });
    if (start !== 0 && (start < result.first - 1 || start > result.last)) deps.store.setMeta("device_enroll_reply_gap", `${start}:${result.first}`);
    deps.store.setMeta("device_enroll_reply_seq", String(result.last));
  })().finally(() => { reading = null; });
  const identity = (request: { headers: Record<string, unknown> }) => {
    const holder = request.headers["x-forwarded-user"];
    return typeof holder === "string" && HOLDER.test(holder) ? holder : null;
  };
  const prefix = "/api/modules/mobile-deploy-hub/enrollments";
  app.get(prefix, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const holder = identity(request);
    if (!holder) return reply.code(403).send({ error: "signed-in identity required" });
    try { await sync(); } catch { return reply.code(503).send({ error: "Bloodbank replies unavailable; enrollment outcome is unknown" }); }
    let response: Response;
    try { response = await hubRead("/resources"); } catch { return reply.code(503).send({ error: "Hub Registry unavailable" }); }
    if (!response.ok) return reply.code(503).send({ error: "Hub Registry unavailable" });
    const body: unknown = await response.json().catch(() => null);
    if (!isObject(body) || !Array.isArray(body.resources)) return reply.code(502).send({ error: "Invalid Hub Registry response" });
    let contract: EnrollmentOwner;
    try { contract = await owner(); } catch { return reply.code(503).send({ error: "Hub Registry naming and labels unavailable" }); }
    const resources = body.resources.filter(isObject).filter(r => (r.kind === "phone" || r.kind === "tablet") && r.visibility === "visible" && isObject(r.identity) && SERIAL.test(String(r.identity.serial ?? "")) && MODEL.test(String(r.identity.model ?? "")))
      .map(r => ({ id: r.id, name: r.name, display_name: registryLabel(contract, body.rev, r), kind: r.kind, host: r.host, serial: (r.identity as Record<string, unknown>).serial, model: (r.identity as Record<string, unknown>).model }));
    return { resources, name_rules: contract.rules, reply_gap: deps.store.meta("device_enroll_reply_gap") !== null };
  });
  const active = new Map<string, Promise<{ status: number; body: unknown }>>();
  app.post(prefix, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const holder = identity(request);
    if (!holder) return reply.code(403).send({ error: "signed-in identity required" });
    if (!validEnrollment(request.body)) return reply.code(400).send({ error: "Registry name must be a lowercase slug of at most 28 characters; display name, serial, model, phone/tablet and attempt are required" });
    const input = request.body;
    const id = enrollmentCommandId(input, holder);
    const work = active.get(id) ?? (async () => {
      const contract = await owner();
      if (!contract.validName(input.name)) return { status: 400, body: { error: "Invalid Hub Registry slug" } };
      const listed = await hubRead("/resources");
      const registry: unknown = listed.ok ? await listed.json() : null;
      if (!isObject(registry) || !Array.isArray(registry.resources)) return { status: 503, body: { error: "Hub Registry unavailable" } };
      const existing = registry.resources.filter(isObject).find(r => r.name === input.name && r.kind === input.kind &&
        r.visibility === "visible" && isObject(r.identity) && r.identity.serial === input.serial && r.identity.model === input.model);
      if (contract.reserved(input.name) && !existing) return { status: 400, body: { error: "Hub Registry name is reserved" } };
      if (existing && registryLabel(contract, registry.rev, existing) !== input.display_name)
        return { status: 409, body: { error: "Existing display name differs or is unavailable; refresh the Registry" } };
      if (registry.resources.some(r => isObject(r) && r.name === input.name) && !existing)
        return { status: 409, body: { error: "Registry name belongs to another device" } };
      const verify = await hubRead("/identity/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ platform: "android", serial: input.serial, model: input.model, ...(input.transport_id ? { transport_id: input.transport_id } : {}) }) });
      if (!verify.ok) return { status: 503, body: { error: "Hub verification unavailable" } };
      const checked: unknown = await verify.json().catch(() => null);
      if (!isObject(checked) || checked.verified !== true || checked.outcome !== "verified" || !isObject(checked.observed) || checked.observed.serial !== input.serial || checked.observed.model !== input.model || typeof checked.checked_at !== "string" || !Number.isFinite(Date.parse(checked.checked_at)) || Date.now() - Date.parse(checked.checked_at) < 0 || Date.now() - Date.parse(checked.checked_at) > 60_000)
        return { status: 409, body: { error: "Hub identity verification failed or changed", outcome: isObject(checked) ? checked.outcome : "invalid_response" } };
      // This is request identity, not a device registry. It survives refresh/restart so an unconfirmed
      // send is retried with the same command id; the Hub remains the only owner of device state.
      const slot = requestSlot(input, holder);
      const previous = Number(deps.store.meta(slot) ?? 0);
      if (input.attempt < previous || input.attempt > previous + 1) return { status: 409, body: { error: "request attempt is stale or out of sequence" } };
      if (input.attempt > previous && previous > 0) {
        const prior = enrollmentOutcome(deps.store, { ...input, attempt: previous }, holder);
        if (!prior || prior.state === "pending" || ((prior.state === "failed" || prior.state === "unavailable") && !prior.error?.retryable))
          return { status: 409, body: { error: "previous request has no retryable terminal reply" } };
      }
      deps.store.setMeta(slot, String(input.attempt));
      deps.store.setMeta(`device_enroll_command:${id}`, JSON.stringify({ name: input.name, key: enrollmentKey(input) }));
      const receipt = await (deps.emit ?? emitEnrollment)(input, holder, id);
      return { status: 202, body: { state: "pending", command_id: id, receipt: { stream: receipt.stream, seq: receipt.seq } } };
    })().catch(() => ({ status: 503, body: { error: "Enrollment dispatch or verification unavailable; outcome unknown", command_id: id } })).finally(() => active.delete(id));
    active.set(id, work);
    const result = await work;
    return reply.code(result.status).send(result.body);
  });
  app.get(`${prefix}/outcome`, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const holder = identity(request);
    if (!holder) return reply.code(403).send({ error: "signed-in identity required" });
    const query = request.query;
    const input = isObject(query) ? { ...query, attempt: query.attempt === undefined ? 1 : Number(query.attempt) } : query;
    if (!validEnrollment(input)) return reply.code(400).send({ error: "invalid enrollment identity" });
    try { await sync(); } catch { return reply.code(503).send({ error: "Bloodbank replies unavailable; outcome unknown" }); }
    const replyRows = deps.store.recent([TYPE], 5000);
    const factRows = deps.store.recent(["bloodbank.project.device.enrolled", "bloodbank.project.device.collision", "bloodbank.project.device.verified", "bloodbank.project.device.mismatch"], 5000);
    const rows = { recent: (types: string[]) => types.length === 1 ? replyRows : factRows };
    const pendingAttempt = Number(deps.store.meta(requestSlot(input, holder)) ?? 0);
    let attempt = isObject(query) && query.attempt === undefined && pendingAttempt > 0 ? pendingAttempt : input.attempt;
    let outcome = enrollmentOutcome(rows, { ...input, attempt }, holder);
    if (isObject(query) && query.attempt === undefined && pendingAttempt === 0) {
      for (let n = 2; n <= 100; n++) {
        const found = enrollmentOutcome(rows, { ...input, attempt: n }, holder);
        if (found) { attempt = n; outcome = found; }
      }
    }
    return { outcome, attempt, request_pending: pendingAttempt > 0 && !outcome, command_id: enrollmentCommandId({ ...input, attempt }, holder), reply_gap: deps.store.meta("device_enroll_reply_gap") !== null };
  });
}
