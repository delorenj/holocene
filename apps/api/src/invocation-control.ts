import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";
import type { CollectedEvent } from "./event-store.js";

const execFileAsync = promisify(execFile);

// The Stop button on a running agent turn (HOLOC-21, I-15 spine AD-1/AD-3/AD-4). Holocene stays a client: on an
// explicit click it publishes one bloodbank.cmd.agent.invocation.cancel through bb-emit, and the hermes-gateway
// (BB-77), which owns the turn, stops it and answers with agent.invocation.failed error_code=cancelled_by_operator
// or agent.invocation.cancel_rejected. Holocene reads that answer back from the collected events; it never waits on
// the agent and never calls the gateway directly. Viewing, polling and refresh publish nothing.

export const CANCEL_TYPE = "bloodbank.cmd.agent.invocation.cancel";
export const RUN_EVENT_TYPES = [
  "bloodbank.agent.invocation.queued",
  "bloodbank.agent.invocation.started",
  "bloodbank.agent.invocation.progressed",
  "bloodbank.agent.invocation.detached",
  "bloodbank.agent.invocation.completed",
  "bloodbank.agent.invocation.failed",
  "bloodbank.agent.invocation.cancel_rejected"
] as const;

const DEFAULT_BB_EMIT = "/home/delorenj/.local/bin/bb-emit";
const EMIT_TIMEOUT_MS = 10_000;
const GATEWAY_SOURCE = "urn:33god:service:bloodbank-hermes-gateway";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
/** A finished run stays listed this long so its outcome (stopped, or why not) can be read on the row. */
const KEEP_FINISHED_MS = 10 * 60_000;
/** A run with no event for this long is presumed lost (gateway restarted mid-turn) and drops off. */
const LOST_MS = Number(process.env.HOLOCENE_RUN_LOST_MS ?? 6 * 60 * 60_000);

export type RunState = "queued" | "running" | "completed" | "failed" | "cancelled";
export type RunStop =
  | { state: "stopped"; at: string; detail: string | null }
  | { state: "rejected"; at: string; reason: "already_terminal" | "unknown_invocation" | "unknown_target" | "other"; detail: string | null };

/** One gateway-run agent turn: the only kind of run the Stop button can act on. */
export type GatewayRun = {
  invocationId: string;
  agentId: string;
  correlationId: string | null;
  state: RunState;
  startedAt: string;
  lastAt: string;
  ticketKey: string | null;
  lane: string | null;
  error: string | null;
  /** The gateway's answer to a Stop, once it is collected. */
  stop: RunStop | null;
  /** The command id a Stop of this run carries (deterministic, so a double click is one command). */
  cancelCommandId: string;
};

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, n = 300) => (typeof v === "string" && v.trim() ? (v.length > n ? `${v.slice(0, n - 1)}…` : v) : null);

/** RFC 4122 uuid5 (SHA-1, name-based). */
export function uuid5(namespace: string, name: string): string {
  const ns = Buffer.from(namespace.replace(/-/g, ""), "hex");
  const hash = createHash("sha1").update(Buffer.concat([ns, Buffer.from(name, "utf8")])).digest();
  const b = Buffer.from(hash.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x50;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const NAMESPACE_URL = "6ba7b811-9dad-11d1-80b4-00c04fd430c8";

/** Same value as bloodbank_hermes_gateway.contract.cancel_command_id (the gateway dedupes on it). */
export function cancelCommandId(invocationId: string): string {
  return uuid5(NAMESPACE_URL, `bloodbank:agent.invocation.cancel:${invocationId}`);
}

/** Only the hermes-gateway runs turns a cancel can stop; hook-hub subagent facts share the event types. */
function gatewayAgent(env: Json, data: Json): string | null {
  const producer = typeof env.producer === "string" ? env.producer : "";
  // The source is the proof. hermes-hooks publishes subagent facts with the same producer shape and a UUID
  // invocation id, so the producer alone would turn those into runs the gateway cannot stop.
  if (env.source !== GATEWAY_SOURCE) return null;
  return str(data.target_agent_id, 120) ?? (producer.startsWith("hermes-agent:") ? producer.slice("hermes-agent:".length) || null : null);
}

const REJECT_REASONS = new Set(["already_terminal", "unknown_invocation", "unknown_target"]);

/** Every gateway run seen in `events` (newest first, as the store returns them), keyed by invocation id. */
export function gatewayRuns(events: CollectedEvent[], now = Date.now()): Map<string, GatewayRun> {
  const runs = new Map<string, GatewayRun>();
  for (const event of [...events].reverse()) {
    const env = event.envelope as unknown as Json;
    const data = isRecord(env.data) ? env.data : {};
    const invocationId = str(data.invocation_id, 80);
    if (!invocationId || !UUID.test(invocationId)) continue;
    const at = typeof env.time === "string" && Number.isFinite(Date.parse(env.time)) ? env.time : event.collected_at;
    const action = String(env.type).split(".").pop();

    if (action === "cancel_rejected") {
      const run = runs.get(invocationId);
      if (!run || env.source !== GATEWAY_SOURCE) continue;
      const reason = typeof data.reason === "string" && REJECT_REASONS.has(data.reason) ? (data.reason as "already_terminal") : "other";
      run.stop = { state: "rejected", at, reason, detail: str(data.detail) };
      continue;
    }

    const agentId = gatewayAgent(env, data);
    if (!agentId) continue;
    const context = isRecord(data.context) ? data.context : {};
    const run: GatewayRun = runs.get(invocationId) ?? {
      invocationId,
      agentId,
      correlationId: str(env.correlationid, 80),
      state: "queued",
      startedAt: at,
      lastAt: at,
      ticketKey: str(context.ticket_key, 40),
      lane: str(data.lane, 40),
      error: null,
      stop: null,
      cancelCommandId: cancelCommandId(invocationId)
    };
    run.lastAt = at;
    run.ticketKey ??= str(context.ticket_key, 40);
    run.lane ??= str(data.lane, 40);
    const terminal = run.state === "completed" || run.state === "failed" || run.state === "cancelled";
    if (action === "queued" && !terminal) run.state = run.state === "running" ? "running" : "queued";
    else if ((action === "started" || action === "progressed" || action === "detached") && !terminal) {
      if (action === "started") run.startedAt = at;
      run.state = "running";
      // A turn that (re)starts after a rejected Stop (e.g. redelivered after a gateway restart) is a fresh target.
      if (action === "started" && run.stop?.state === "rejected") run.stop = null;
    } else if (action === "completed") run.state = "completed";
    else if (action === "failed") {
      if (data.error_code === "cancelled_by_operator") {
        run.state = "cancelled";
        run.stop = { state: "stopped", at, detail: str(data.error_message) };
      } else {
        run.state = "failed";
        run.error = str(data.error_message) ?? str(data.error_code, 80);
      }
    }
    runs.set(invocationId, run);
  }
  for (const [id, run] of runs) {
    const age = now - Date.parse(run.lastAt);
    const live = run.state === "queued" || run.state === "running";
    if (!Number.isFinite(age) || (live ? age > LOST_MS : age > KEEP_FINISHED_MS)) runs.delete(id);
  }
  return runs;
}

export type RunSource = {
  cursor: number;
  recent(types: string[], limit?: number): CollectedEvent[];
  /** Highest cursor among events whose type starts with the prefix: moves only when a run event arrives. */
  latestCursorWithPrefix?(prefix: string): number;
};

const RUN_PREFIX = "bloodbank.agent.invocation.";

/**
 * The shared collection's gateway runs; re-folds only when a run event arrived (or a minute passed, for ageing).
 * The store-wide cursor moves with every collected event, so it is not the memo key.
 */
export function runReader(store: RunSource | undefined, clock: () => number = Date.now): () => Map<string, GatewayRun> {
  let memo: { cursor: number; at: number; runs: Map<string, GatewayRun> } | undefined;
  return () => {
    if (!store) return new Map();
    const now = clock();
    const cursor = store.latestCursorWithPrefix ? store.latestCursorWithPrefix(RUN_PREFIX) : store.cursor;
    if (!memo || memo.cursor !== cursor || now - memo.at > 60_000) {
      memo = { cursor, at: now, runs: gatewayRuns(store.recent([...RUN_EVENT_TYPES], 3000), now) };
    }
    return memo.runs;
  };
}

/** Runs per agent, newest first: what the hub attaches to each agent row. */
export function runsByAgent(runs: Map<string, GatewayRun>): Map<string, GatewayRun[]> {
  const out = new Map<string, GatewayRun[]>();
  for (const run of runs.values()) out.set(run.agentId, [...(out.get(run.agentId) ?? []), run]);
  for (const list of out.values()) list.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return out;
}

export class CancelEmitError extends Error {}

export type EmitOptions = { executable?: string; timeoutMs?: number };
export type CancelReceipt = { command_id: string; correlation_id: string };

/** Publishes one operator cancel of `run`. Argv only, never a shell. Its only caller is the Stop route below. */
export async function emitInvocationCancel(run: Pick<GatewayRun, "invocationId" | "agentId">, options: EmitOptions = {}): Promise<CancelReceipt> {
  const commandId = cancelCommandId(run.invocationId);
  const data = { target_agent_id: run.agentId, invocation_id: run.invocationId, reason: "operator Stop in Holocene" };
  const args = [
    "--strict", "--kind", "command", "--type", CANCEL_TYPE,
    "--source", "urn:33god:service:holocene-api", "--producer", "holocene", "--service", "holocene-api",
    "--actor-type", "operator", "--actor-id", "operator:holocene",
    // The correlation is the command id too, so a retry is the same envelope identity end to end.
    "--correlation", commandId, "--command-id", commandId,
    "--print-ids", "--data", JSON.stringify(data)
  ];
  try {
    const { stdout } = await execFileAsync(options.executable ?? process.env.BB_EMIT_EXECUTABLE ?? DEFAULT_BB_EMIT, args, {
      timeout: options.timeoutMs ?? EMIT_TIMEOUT_MS,
      maxBuffer: 1024 * 1024
    });
    const line = stdout.split("\n").reverse().find((l) => l.trimStart().startsWith("{"));
    let printed: Json = {};
    try { printed = line ? (JSON.parse(line) as Json) : {}; } catch { /* keep the ids we sent */ }
    return {
      command_id: typeof printed.command_id === "string" ? printed.command_id : commandId,
      correlation_id: typeof printed.correlationid === "string" ? printed.correlationid : commandId
    };
  } catch (err) {
    const e = err as { stderr?: unknown; message?: unknown; killed?: unknown };
    const stderr = typeof e.stderr === "string" ? e.stderr : "";
    const line = (stderr.split("\n").find((l) => l.trim()) ?? (typeof e.message === "string" ? e.message : String(err))).trim();
    throw new CancelEmitError(e.killed ? "bb-emit timed out publishing the cancel" : `bb-emit failed: ${line.slice(0, 300)}`);
  }
}

export type InvocationControlOptions = { emit?: EmitOptions; now?: () => number };

export function registerInvocationControlRoutes(app: FastifyInstance, store: RunSource | undefined, options: InvocationControlOptions = {}) {
  const read = runReader(store, options.now);

  // Every gateway run in flight (and those that finished in the last ten minutes), for any surface that lists them.
  app.get("/api/modules/agents/invocations", async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const runs = [...read().values()].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    return { generatedAt: new Date(options.now?.() ?? Date.now()).toISOString(), runs };
  });

  // The Stop button. The one place Holocene publishes bloodbank.cmd.agent.invocation.cancel.
  app.post<{ Params: { invocationId: string } }>("/api/modules/agents/invocations/:invocationId/cancel", async (req, reply) => {
    const invocationId = req.params.invocationId;
    if (!UUID.test(invocationId)) return reply.status(400).send({ ok: false, error: "invocation id must be a uuid" });
    const run = read().get(invocationId);
    if (!run) return reply.status(404).send({ ok: false, outcome: "unknown_invocation", error: "no gateway run with that invocation id in the collected events" });
    if (run.state !== "queued" && run.state !== "running") {
      return reply.status(409).send({ ok: false, outcome: "already_terminal", state: run.state, error: `the run already ${run.state === "cancelled" ? "stopped" : run.state}` });
    }
    try {
      const receipt = await emitInvocationCancel(run, options.emit);
      return reply.status(202).send({ ok: true, invocation_id: invocationId, agent_id: run.agentId, ...receipt });
    } catch (err) {
      return reply.status(502).send({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
}
