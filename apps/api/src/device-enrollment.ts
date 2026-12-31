import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";
import { readRetainedReplies, type BloodbankDelivery } from "@holocene/bloodbank-client";
import type { EventStore } from "./event-store.js";
import { uuid5 } from "./invocation-control.js";

const exec = promisify(execFile);
const NS = "6ba7b811-9dad-11d1-80b4-00c04fd430c8";
const TYPE = "bloodbank.project.device.enroll";
const SUBJECT = "bloodbank.rpy.project.device.enroll";
const HUB = (process.env.MOBILE_DEPLOY_HUB_API_URL ?? "http://127.0.0.1:8794").replace(/\/+$/, "");
const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const SERIAL = /^[A-Za-z0-9]{1,128}$/;
const MODEL = /^[A-Za-z0-9\s_-]{1,128}$/;
const HOLDER = /^[A-Za-z0-9_.@:-]{1,120}$/;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export type EnrollmentInput = { name: string; serial: string; model: string; kind: "phone" | "tablet"; attempt: number; transport_id?: string };
export function enrollmentCommandId(input: EnrollmentInput, holder: string): string {
  return uuid5(NS, `${TYPE}|holocene|${input.serial}|${input.model}|${input.name}|${input.kind}|${holder}|${input.attempt}`);
}
export function enrollmentKey(input: EnrollmentInput): string {
  return uuid5(NS, `${TYPE}|android|${input.name}|${input.serial}|`);
}
function requestSlot(input: EnrollmentInput, holder: string): string {
  return `device_enroll_request:${uuid5(NS, `${TYPE}|holocene|${input.name}|${input.serial}|${input.model}|${input.kind}|${holder}`)}`;
}
export function validEnrollment(value: unknown): value is EnrollmentInput {
  return isObject(value) && NAME.test(String(value.name ?? "")) && SERIAL.test(String(value.serial ?? "")) &&
    MODEL.test(String(value.model ?? "")) && (value.kind === "phone" || value.kind === "tablet") &&
    Number.isInteger(value.attempt) && Number(value.attempt) >= 1 && Number(value.attempt) <= 100 &&
    (value.transport_id === undefined || (typeof value.transport_id === "string" && /^[A-Za-z0-9._-]+:\d{1,5}$/.test(value.transport_id))) &&
    Object.keys(value).every(k => ["name", "serial", "model", "kind", "attempt", "transport_id"].includes(k));
}

type Outcome = { state: "pending" | "confirmed" | "failed" | "unavailable"; command_id: string; device_name: string; device_id?: string; already_enrolled?: boolean; error?: { code: string; message: string; retryable: boolean }; facts?: string[] };
function admissibleReply(message: BloodbankDelivery): boolean {
  if (message.subject !== SUBJECT) return false;
  try {
    const env: unknown = JSON.parse(new TextDecoder().decode(message.data));
    if (!isObject(env) || !isObject(env.data)) return false;
    const data = env.data;
    return env.type === TYPE && env.kind === "reply" && env.source === "urn:33god:service:mobile-deploy-hub" &&
      env.producer === "mobile-deploy-hub" && typeof data.command_id === "string" &&
      env.causationid === data.command_id && env.correlationid === data.command_id &&
      typeof data.state === "string" && ["pending", "confirmed", "failed", "unavailable"].includes(data.state) &&
      env.id === uuid5(NS, `${TYPE}|reply|${data.command_id}|${data.state}`);
  } catch { return false; }
}
/** Match the hub-attributed reply to the exact request, never merely by device name or a dispatch receipt. */
export function enrollmentOutcome(store: Pick<EventStore, "recent">, input: EnrollmentInput, holder: string): Outcome | null {
  const id = enrollmentCommandId(input, holder);
  const key = enrollmentKey(input);
  const replies = store.recent([TYPE], 5000).filter(row => {
    const env = row.envelope;
    const data = isObject(env.data) ? env.data : {};
    return row.stream === "BLOODBANK_COMMANDS" && row.subject === SUBJECT && env.kind === "reply" &&
      env.source === "urn:33god:service:mobile-deploy-hub" && env.producer === "mobile-deploy-hub" &&
      env.causationid === id && env.correlationid === id &&
      data.command_id === id && data.idempotency_key === key && data.device_name === input.name &&
      typeof data.state === "string" && env.id === uuid5(NS, `${TYPE}|reply|${id}|${data.state}`);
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
  hubRead?: (path: string, init?: RequestInit) => Promise<Response>;
  emit?: (input: EnrollmentInput, holder: string, id: string) => Promise<{ stream: string; seq: number }>;
  scan?: (after: number, receive: (message: BloodbankDelivery) => void) => Promise<{ first: number; last: number }>;
};
export async function emitEnrollment(input: EnrollmentInput, holder: string, id: string): Promise<{ stream: string; seq: number }> {
  // The public Hub Registry read exposes `name`, but not its separate display_name field. Keeping the two
  // equal makes the operator's chosen label recoverable from the owner after refresh, with no local registry.
  const data = { platform: "android", kind: input.kind, device_name: input.name, display_name: input.name, model: input.model, serial: input.serial, requested_by: holder };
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
  const hubRead = deps.hubRead ?? ((path: string, init?: RequestInit) => fetch(`${HUB}${path}`, { ...init, signal: AbortSignal.timeout(8_000) }));
  const scan = deps.scan ?? ((after, receive) => readRetainedReplies(after, receive, { servers: process.env.BLOODBANK_NATS_URL ?? process.env.NATS_URL ?? "nats://localhost:4222" }));
  let reading: Promise<void> | null = null;
  const sync = () => reading ??= (async () => {
    let after = Number(deps.store.meta("device_enroll_reply_seq") ?? 0);
    const start = after;
    const result = await scan(after, message => {
      if (admissibleReply(message)) deps.store.ingest(message);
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
    const resources = body.resources.filter(isObject).filter(r => (r.kind === "phone" || r.kind === "tablet") && r.visibility === "visible" && isObject(r.identity) && SERIAL.test(String(r.identity.serial ?? "")) && MODEL.test(String(r.identity.model ?? "")))
      .map(r => ({ id: r.id, name: r.name, kind: r.kind, host: r.host, serial: (r.identity as Record<string, unknown>).serial, model: (r.identity as Record<string, unknown>).model }));
    return { resources, reply_gap: deps.store.meta("device_enroll_reply_gap") !== null };
  });
  const active = new Map<string, Promise<{ status: number; body: unknown }>>();
  app.post(prefix, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const holder = identity(request);
    if (!holder) return reply.code(403).send({ error: "signed-in identity required" });
    if (!validEnrollment(request.body)) return reply.code(400).send({ error: "name, serial, model, phone/tablet and attempt are required; display name uses letters, digits, _ or -" });
    const input = request.body;
    const id = enrollmentCommandId(input, holder);
    const work = active.get(id) ?? (async () => {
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
