import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { safeSnapshot, validHeartbeat, validInvocation } from "./hook-validation.js";
import type { BloodbankDelivery, BloodbankEvent, StreamPosition } from "@holocene/bloodbank-client";

export const HOOK_RECEIPT_TYPE = "bloodbank.agent.hook.updated";
export const HOOK_SNAPSHOT_TYPE = "bloodbank.system.hook.updated";
type Json = Record<string, unknown>;
export type HookFilter = Partial<Record<"cli" | "native" | "role" | "handler" | "status", string>> & { limit?: number; offset?: number };
export type EventFilter = { type?: string; subject?: string; source?: string; limit?: number; after?: number };
export type CollectedEvent = { cursor: number; stream: string; sequence: number; subject: string; collected_at: string; envelope: BloodbankEvent };
export type ActivityRow = {
  cursor: number; id: string; type: string; collectedAt: string; time?: string; cli?: string; actorType?: string;
  actorAgent?: string; producer?: string; correlationId?: string; cwd?: string; pane?: string; session?: string; outcome?: string;
  invocationId?: string; parentInvocationId?: string; toolId?: string;
  projectId?: string; turnId?: string; commandId?: string; causationId?: string; threadId?: string; childSessionId?: string; nativeSessionId?: string;
  taskKey?: string; taskId?: string; routine?: boolean; workPurpose?: boolean; scheduled?: boolean; noReply?: boolean; identityConflict?: boolean;
};
export type HookReceiptRef = { invocationId: string; cli: string; native: string; status: string; publishStatus?: string };
export type StoreChange = { cursor: number; kind: "event" | "receipt" | "snapshot"; invocation_id?: string };
class InvalidProjection extends Error {}
const record = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const integer = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const timestamp = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const names = (list: string) => Object.fromEntries(list.split(" ").map(name => [name, null])) as Shape;
type Shape = { [key: string]: Shape | null };
const evaluationEnvelope = names("specversion id source type subject time datacontenttype dataschema correlationid causationid producer service domain schemaref kind ordering_key");
/** Every field Bloodbank's closed evaluation contracts allow. A null field holds one short value, never a text. */
const evaluationShapes: Record<string, Shape> = {
  "bloodbank.evaluation.run.recorded": {
    ...names("schema_version evaluation_id revision status reason retrying"),
    evaluator: names("id version"), trigger: names("key event_type event_id observed_at"),
    source: names("carrier actor_type producer namespace project_id project_state thread_id turn_id event_ids"),
    input: names("sha256 characters gaps"), taxonomy: names("sha256 bucket_count enabled_count"),
    results: names("bucket_id bucket_version bucket_sha256 disposition reason probability threshold chunk_index signal_id"),
    attempts: names("attempt_id sequence chunk_index bucket_count started_at latency_ms outcome error_code request_id requested_model returned_model input_tokens output_tokens cost_usd"),
    usage: names("attempts succeeded failed unknown input_tokens output_tokens attempts_with_tokens cost_usd attempts_with_cost latency_ms_total"),
    timing: names("admitted_at first_attempt_at settled_at recorded_at"),
  },
  "bloodbank.evaluation.assessment.recorded": names("schema_version assessment_id evaluation_id evaluation_revision bucket_id bucket_sha256 verdict has_rationale rationale_sha256 supersedes assessed_at"),
};
function fits(value: unknown, shape: Shape | null): boolean {
  if (Array.isArray(value)) return value.every(item => !Array.isArray(item) && fits(item, shape));
  if (!record(value)) return typeof value !== "string" || value.length <= 512;
  return !!shape && Object.entries(value).every(([key, child]) => Object.hasOwn(shape, key) && fits(child, shape[key]!));
}
/** This store feeds the open event routes, so an evaluation fact with anything beyond the metadata contract stays out. */
function publicEvaluation(event: Json): boolean {
  const data = evaluationShapes[event.type as string];
  return !!data && fits(event, { ...evaluationEnvelope, actor: names("type agent_id"), data });
}
/** [prefix, upper) covering every string that starts with `prefix` under SQLite's binary collation. */
export function typeRange(prefix: string): [string, string] | null {
  if (!prefix) return null;
  const last = prefix.charCodeAt(prefix.length - 1);
  return [prefix, prefix.slice(0, -1) + String.fromCharCode(last + 1)];
}

/** Rebuildable read model. Events, projection and transport checkpoint commit together. */
export class EventStore {
  readonly db: DatabaseSync;
  readonly path: string;
  /** `readOnly` opens an existing store for a reader thread (HOLOC-81): no schema, no writes. */
  constructor(path: string, opts: { readOnly?: boolean } = {}) {
    this.path = path;
    if (opts.readOnly) {
      this.db = new DatabaseSync(path, { readOnly: true });
      this.db.exec("PRAGMA busy_timeout=5000");
      return;
    }
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS events (
        cursor INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
        stream TEXT NOT NULL, sequence INTEGER NOT NULL, subject TEXT NOT NULL,
        type TEXT NOT NULL, source TEXT, collected_at TEXT NOT NULL, envelope TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS events_type_cursor ON events(type,cursor);
      CREATE INDEX IF NOT EXISTS events_subject_cursor ON events(subject,cursor);
      CREATE TABLE IF NOT EXISTS checkpoints (stream TEXT PRIMARY KEY, created TEXT NOT NULL, sequence INTEGER NOT NULL, pending INTEGER);
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS rejected_events (
        stream TEXT NOT NULL, sequence INTEGER NOT NULL, reason TEXT NOT NULL, collected_at TEXT NOT NULL,
        PRIMARY KEY(stream,sequence));
      CREATE TABLE IF NOT EXISTS hook_invocations (
        invocation_id TEXT PRIMARY KEY, hub_id TEXT NOT NULL, revision INTEGER NOT NULL,
        cli TEXT NOT NULL, native TEXT NOT NULL, role TEXT, status TEXT NOT NULL,
        received_at TEXT NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS hook_received ON hook_invocations(received_at DESC,invocation_id);
      CREATE INDEX IF NOT EXISTS hook_native ON hook_invocations(cli,native,received_at DESC);
      CREATE TABLE IF NOT EXISTS hook_snapshot (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), hub_id TEXT NOT NULL, revision INTEGER NOT NULL,
        generated_at TEXT NOT NULL, expires_at TEXT NOT NULL, data TEXT NOT NULL);
    `);
    if (!this.db.prepare("PRAGMA table_info(checkpoints)").all().some(column => column.name === "pending")) {
      this.db.exec("ALTER TABLE checkpoints ADD COLUMN pending INTEGER");
    }
  }
  private readonly closeListeners = new Set<() => void>();
  onClose(listener: () => void) { this.closeListeners.add(listener); return () => this.closeListeners.delete(listener); }
  close() { for (const listener of this.closeListeners) listener(); this.closeListeners.clear(); this.db.close(); }
  meta(key: string): string | null {
    return (this.db.prepare("SELECT value FROM metadata WHERE key=?").get(key)?.value as string | undefined) ?? null;
  }
  setMeta(key: string, value: string) {
    this.db.prepare("INSERT INTO metadata VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
  }
  checkpoint(stream: StreamPosition): number {
    const prior = this.db.prepare("SELECT created,sequence FROM checkpoints WHERE stream=?").get(stream.name);
    const sameGeneration = prior?.created === stream.created;
    const after = sameGeneration ? Number(prior.sequence) : 0;
    if ((prior && !sameGeneration) || (stream.first > after + 1) || (after > stream.last)) {
      this.setMeta("history_gap", JSON.stringify({ stream: stream.name, after, first_available: stream.first, detected_at: new Date().toISOString() }));
    }
    const next = after <= stream.last ? after : 0;
    this.db.prepare("INSERT INTO checkpoints(stream,created,sequence,pending) VALUES (?,?,?,NULL) ON CONFLICT(stream) DO UPDATE SET created=excluded.created,sequence=excluded.sequence,pending=NULL").run(stream.name, stream.created, next);
    this.setMeta("stream_tail", String(stream.last));
    return next;
  }
  get cursor(): number { return Number(this.db.prepare("SELECT COALESCE(MAX(cursor),0) AS n FROM events").get()!.n); }
  get oldestCursor(): number { return Number(this.db.prepare("SELECT COALESCE(MIN(cursor),0) AS n FROM events").get()!.n); }
  get count(): number { return Number(this.db.prepare("SELECT COUNT(*) AS n FROM events").get()!.n); }
  /**
   * Retained rows of `types` with `from <= cursor <= to`, in one statement (one snapshot). A reader that
   * holds exactly that cursor range compares it with its own row count to notice a deletion. Appends
   * land above the range and AUTOINCREMENT holes hold no row, so neither changes the answer.
   */
  countTypesBetween(types: string[], from: number, to: number): number {
    if (!types.length || to < from) return 0;
    return Number(this.db.prepare(`SELECT COUNT(*) AS n FROM events WHERE type IN (${types.map(() => "?").join(",")}) AND cursor>=? AND cursor<=?`).get(...types, from, to)!.n);
  }
  get checkpointSequence(): number { return Number(this.db.prepare("SELECT COALESCE(MAX(sequence),0) AS n FROM checkpoints").get()!.n); }
  get pendingCount(): number | null {
    const pending = this.db.prepare("SELECT SUM(pending) AS n FROM checkpoints").get()!.n;
    return pending === null ? null : Number(pending);
  }
  get catchingUp(): boolean {
    const pending = this.pendingCount;
    return pending === null ? this.checkpointSequence < Number(this.meta("stream_tail") ?? 0) : pending > 0;
  }
  get lastEventAt(): string | null { return this.db.prepare("SELECT collected_at FROM events ORDER BY cursor DESC LIMIT 1").get()?.collected_at as string | undefined ?? null; }
  get rejectedCount(): number { return Number(this.db.prepare("SELECT COUNT(*) AS n FROM rejected_events").get()!.n); }

  ingest(delivery: BloodbankDelivery): StoreChange | null {
    const at = new Date().toISOString();
    let event: BloodbankEvent | null = null;
    let rejection: string | null = null;
    try {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(delivery.data));
      if (!record(parsed) || typeof parsed.id !== "string" || !parsed.id || typeof parsed.type !== "string") throw new Error("invalid_envelope");
      if (parsed.type.startsWith("bloodbank.evaluation.") && !publicEvaluation(parsed)) throw new Error("invalid_envelope");
      event = parsed as BloodbankEvent;
    } catch { rejection = "invalid_envelope"; }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      let change: StoreChange | null = null;
      if (event) {
        const inserted = this.db.prepare("INSERT INTO events(event_id,stream,sequence,subject,type,source,collected_at,envelope) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(event_id) DO NOTHING")
          .run(event.id, delivery.stream, delivery.sequence, delivery.subject, event.type,
            typeof event.source === "string" ? event.source : null, at, JSON.stringify(event));
        if (inserted.changes) {
          change = { cursor: Number(inserted.lastInsertRowid), kind: "event" };
          if (event.type === HOOK_RECEIPT_TYPE || event.type === HOOK_SNAPSHOT_TYPE) {
            try { change = this.project(event, change); } catch (error) { if (!(error instanceof InvalidProjection)) throw error; rejection = "invalid_hook_projection"; }
          }
        }
      }
      if (rejection) {
        this.db.prepare("INSERT OR IGNORE INTO rejected_events VALUES (?,?,?,?)").run(delivery.stream, delivery.sequence, rejection, at);
      }
      this.db.prepare("UPDATE checkpoints SET pending=CASE WHEN ?>=sequence THEN ? ELSE pending END,sequence=MAX(sequence,?) WHERE stream=?")
        .run(delivery.sequence, integer(delivery.pending) ? delivery.pending : null, delivery.sequence, delivery.stream);
      this.db.exec("COMMIT");
      return change;
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  private project(event: BloodbankEvent, change: StoreChange): StoreChange {
    const data = event.data;
    if (!record(data) || data.schema_version !== 1 || typeof data.hub_id !== "string" || !integer(data.revision)) throw new InvalidProjection("invalid_hook_fact");
    if (event.type === HOOK_RECEIPT_TYPE) {
      const row = data.invocation as Json & { invocation_id: string; cli: string; native: string; status: string; received_at: string; updated_at: string };
      if (!record(row) || !validInvocation(row)) throw new InvalidProjection("invalid_receipt");
      const current = this.db.prepare("SELECT hub_id,revision,updated_at FROM hook_invocations WHERE invocation_id=?").get(row.invocation_id);
      if (current && (current.hub_id === data.hub_id ? Number(current.revision) >= data.revision : Date.parse(String(current.updated_at)) >= Date.parse(row.updated_at))) return change;
      const projection = { ...row, revision: data.revision };
      this.db.prepare(`INSERT INTO hook_invocations VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(invocation_id) DO UPDATE SET hub_id=excluded.hub_id,revision=excluded.revision,cli=excluded.cli,native=excluded.native,
        role=excluded.role,status=excluded.status,received_at=excluded.received_at,updated_at=excluded.updated_at,data=excluded.data`)
        .run(row.invocation_id, data.hub_id, data.revision, row.cli, row.native, typeof row.role === "string" ? row.role : null,
          row.status, row.received_at, row.updated_at, JSON.stringify(projection));
      return { ...change, kind: "receipt", invocation_id: row.invocation_id };
    }
    if ((data.snapshot !== undefined) === (data.heartbeat !== undefined)) throw new InvalidProjection("invalid_snapshot_union");
    let snapshot = data.snapshot;
    if (data.heartbeat !== undefined) {
      if (!record(data.heartbeat) || !validHeartbeat(data.heartbeat)) throw new InvalidProjection("invalid_heartbeat");
      const prior = this.db.prepare("SELECT hub_id,data FROM hook_snapshot WHERE singleton=1").get();
      if (!prior || prior.hub_id !== data.hub_id) return change;
      // A heartbeat can refresh observed facts but can never introduce configuration.
      const base = safeSnapshot(JSON.parse(String(prior.data)));
      if (!base) throw new InvalidProjection("invalid_prior_snapshot");
      const heartbeat = data.heartbeat;
      const allowed = ["schema_version", "generated_at", "hub", "totals", "native_activity", "handler_activity", "observed_since"];
      snapshot = { ...base, ...Object.fromEntries(allowed.filter(key => key in heartbeat).map(key => [key, heartbeat[key]])) };
      if (Array.isArray(heartbeat.native_activity)) {
        const activity = new Map(heartbeat.native_activity.filter(record).map(row => [`${row.cli}:${row.native}`, row]));
        (snapshot as Json).bindings = (base.bindings as Json[]).map(binding => {
          const observed = activity.get(`${binding.cli}:${binding.native}`);
          if (!observed) return binding;
          const observedState = Date.now() - Date.parse(String(observed.last_received_at)) > 3600000 ? "idle" : "active";
          return { ...binding, activity: observed, observed_state: observedState,
            state: ["missing", "failed", "unsupported"].includes(String(binding.state)) ? binding.state : observedState };
        });
      }
    }
    const checked = safeSnapshot(snapshot);
    if (!checked || !timestamp(data.expires_at)) throw new InvalidProjection("invalid_snapshot");
    snapshot = checked as Json & { generated_at: string };
    const current = this.db.prepare("SELECT hub_id,revision,generated_at FROM hook_snapshot WHERE singleton=1").get();
    if (current && (current.hub_id === data.hub_id ? Number(current.revision) >= data.revision : Date.parse(String(current.generated_at)) >= Date.parse(String(checked.generated_at)))) return change;
    this.db.prepare(`INSERT INTO hook_snapshot VALUES (1,?,?,?,?,?) ON CONFLICT(singleton) DO UPDATE SET
      hub_id=excluded.hub_id,revision=excluded.revision,generated_at=excluded.generated_at,expires_at=excluded.expires_at,data=excluded.data`)
      .run(data.hub_id, data.revision, String(checked.generated_at), data.expires_at, JSON.stringify(checked));
    return { ...change, kind: "snapshot" };
  }

  hookSnapshot(): { snapshot: Json; expiresAt: string | null } {
    const row = this.db.prepare("SELECT data,expires_at FROM hook_snapshot WHERE singleton=1").get();
    if (row) return { snapshot: JSON.parse(String(row.data)), expiresAt: String(row.expires_at) };
    return { expiresAt: null, snapshot: {
      schema_version: 1, generated_at: new Date().toISOString(), observed_since: null,
      hub: { state: "waiting", started_at: "", pid: 0, publish_enabled: false, async_running: 0 },
      bindings: [], handlers: [], totals: {}, handler_activity: [],
    } };
  }
  hookDetail(id: string): Json | null {
    const row = this.db.prepare("SELECT data FROM hook_invocations WHERE invocation_id=?").get(id);
    return row ? JSON.parse(String(row.data)) : null;
  }
  hookHistory(filter: HookFilter = {}) {
    const terms: string[] = []; const args: SQLInputValue[] = [];
    for (const key of ["cli", "native", "role"] as const) if (filter[key]) { terms.push(`i.${key}=?`); args.push(filter[key]!); }
    const execution: string[] = [];
    if (filter.handler) { execution.push("json_extract(e.value,'$.handler_id')=?"); args.push(filter.handler); }
    if (filter.status && filter.status !== "deduplicated") {
      // A handler + outcome must match the same execution, not two different handlers.
      if (filter.handler) { execution.push("json_extract(e.value,'$.status')=?"); args.push(filter.status); }
      else {
        terms.push("(i.status=? OR EXISTS (SELECT 1 FROM json_each(i.data,'$.executions') e WHERE json_extract(e.value,'$.status')=?))");
        args.push(filter.status, filter.status);
      }
    }
    if (filter.status === "deduplicated") terms.push("COALESCE(json_extract(i.data,'$.deduplicated'),0)>0");
    if (execution.length) terms.push(`EXISTS (SELECT 1 FROM json_each(i.data,'$.executions') e WHERE ${execution.join(" AND ")})`);
    const where = terms.length ? `WHERE ${terms.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(filter.limit ?? 50, 200)); const offset = Math.max(0, filter.offset ?? 0);
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM hook_invocations i ${where}`).get(...args)!.n);
    const items = this.db.prepare(`SELECT json_remove(i.data,'$.timeline') AS data FROM hook_invocations i ${where} ORDER BY received_at DESC,invocation_id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset)
      .map(row => { const value = JSON.parse(String(row.data)); delete value.timeline; return value; });
    return { items, total, limit, offset, next_offset: offset + items.length < total ? offset + items.length : null };
  }
  /** Newest events of the given types, newest first. Read-only; used by the hub views. */
  /**
   * Lowest cursor whose `collected_at` is at or after `iso`. Cursors rise with collection time,
   * so a binary search over the primary key finds the bound without scanning the table.
   */
  cursorAtOrAfter(iso: string): number {
    const head = this.cursor;
    if (head === 0) return 0;
    const pick = this.db.prepare("SELECT collected_at FROM events WHERE cursor>=? ORDER BY cursor LIMIT 1");
    let lo = this.oldestCursor;
    let hi = head + 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const row = pick.get(mid);
      if (row && String(row.collected_at) >= iso) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  /**
   * Cursor of the first retained row at or after `iso`. `cursorAtOrAfter` can land on a hole (a
   * pruned or redelivered cursor with no row); a reader that expires "below the window start" must
   * start at a cursor that holds a row, or rows pruned just above the hole look like in-window deletions.
   * Returns the `cursorAtOrAfter` value when no row exists at or above it.
   */
  windowStartCursor(iso: string): number {
    const at = this.cursorAtOrAfter(iso);
    return Number(this.db.prepare("SELECT COALESCE(MIN(cursor),?) AS n FROM events WHERE cursor>=?").get(at, at)!.n);
  }

  /** The newest agent activity facts after `after`, oldest first, reduced to the scalar fields the hub joins on. */
  /** Project history opts into additional scalars; legacy agent/pad callers keep exactly their existing row shape. */
  /** `before` bounds the cursor range from above (exclusive), for chunked reads that must not skip rows. */
  activity(after: number, types: string[], limit = 30000, projectEvidence = false, before?: number): ActivityRow[] {
    if (!types.length) return [];
    const placeholders = types.map(() => "?").join(",");
    return this.db.prepare(`SELECT cursor,event_id,type,collected_at,
        json_extract(envelope,'$.time') AS at, json_extract(envelope,'$.actor.cli') AS cli,
        json_extract(envelope,'$.actor.type') AS actor_type, json_extract(envelope,'$.actor.agent_id') AS actor_agent,
        json_extract(envelope,'$.producer') AS producer, json_extract(envelope,'$.correlationid') AS correlation,
        json_extract(envelope,'$.data.working_directory') AS cwd, json_extract(envelope,'$.data.zellij_pane_id') AS pane,
        json_extract(envelope,'$.data.zellij_session_name') AS zsession, json_extract(envelope,'$.data.outcome') AS outcome,
        json_extract(envelope,'$.data.invocation_id') AS invocation, json_extract(envelope,'$.data.parent_invocation_id') AS parent_invocation,
        coalesce(json_extract(envelope,'$.data.tool_use_id'), json_extract(envelope,'$.data.tool_call_id')) AS tool_id
        ${projectEvidence ? `,
        coalesce(json_extract(envelope,'$.data.context.repo'),json_extract(envelope,'$.data.repo')) AS project_id,
        (json_extract(envelope,'$.data.context.repo') IS NOT NULL AND json_extract(envelope,'$.data.repo') IS NOT NULL AND json_extract(envelope,'$.data.context.repo') != json_extract(envelope,'$.data.repo')) AS identity_conflict,
        json_extract(envelope,'$.data.turn_id') AS turn_id,
        json_extract(envelope,'$.data.thread_id') AS thread_id,
        coalesce(json_extract(envelope,'$.data.payload.child_session_id'),json_extract(envelope,'$.data.payload.extra.child_session_id')) AS child_session_id,
        coalesce(json_extract(envelope,'$.data.session_id'),json_extract(envelope,'$.data.payload.session_id'),json_extract(envelope,'$.data.payload.extra.session_id')) AS native_session_id,
        json_extract(envelope,'$.data.command_id') AS command_id,
        json_extract(envelope,'$.causationid') AS cause_id,
        coalesce(json_extract(envelope,'$.data.context.ticket_key'),json_extract(envelope,'$.data.ticket_key')) AS task_key,
        coalesce(json_extract(envelope,'$.data.context.ticket_id'),json_extract(envelope,'$.data.context.task_id'),json_extract(envelope,'$.data.task_id'),json_extract(envelope,'$.data.ticket_id')) AS task_id,
        coalesce(json_extract(envelope,'$.data.purpose'),json_extract(envelope,'$.data.context.reason'),json_extract(envelope,'$.data.payload.purpose'),json_extract(envelope,'$.data.payload.extra.purpose')) IN ('health-check','health-probe','crank-check','no-send','idle-check','registry-refresh','monitoring') AS routine,
        coalesce(json_extract(envelope,'$.data.purpose'),json_extract(envelope,'$.data.context.reason'),json_extract(envelope,'$.data.payload.purpose'),json_extract(envelope,'$.data.payload.extra.purpose')) IN ('ticket-delegation') AS work_purpose,
        coalesce(json_extract(envelope,'$.data.platform'),json_extract(envelope,'$.data.payload.platform'),json_extract(envelope,'$.data.payload.extra.platform')) = 'cron' AS scheduled,
        coalesce(json_extract(envelope,'$.data.reply_text'), '') = 'NO_REPLY' AS no_reply` : ""}
      FROM events WHERE cursor>? AND cursor<? AND type IN (${placeholders}) ORDER BY cursor DESC LIMIT ?`)
      .all(after, before ?? Number.MAX_SAFE_INTEGER, ...types, Math.max(1, Math.min(limit, 60000)))
      .reverse()
      .map(row => ({
        cursor: Number(row.cursor), id: String(row.event_id), type: String(row.type), collectedAt: String(row.collected_at),
        time: typeof row.at === "string" ? row.at : undefined,
        cli: typeof row.cli === "string" ? row.cli : undefined,
        actorType: typeof row.actor_type === "string" ? row.actor_type : undefined,
        actorAgent: typeof row.actor_agent === "string" ? row.actor_agent : undefined,
        producer: typeof row.producer === "string" ? row.producer : undefined,
        correlationId: typeof row.correlation === "string" ? row.correlation : undefined,
        cwd: typeof row.cwd === "string" ? row.cwd : undefined,
        pane: row.pane === null || row.pane === undefined ? undefined : String(row.pane),
        session: typeof row.zsession === "string" ? row.zsession : undefined,
        outcome: typeof row.outcome === "string" ? row.outcome : undefined,
        invocationId: typeof row.invocation === "string" ? row.invocation : undefined,
        parentInvocationId: typeof row.parent_invocation === "string" ? row.parent_invocation : undefined,
        toolId: typeof row.tool_id === "string" ? row.tool_id : undefined,
        ...(projectEvidence ? {
          identityConflict: row.identity_conflict === 1,
          projectId: typeof row.project_id === "string" ? row.project_id : undefined,
          threadId: typeof row.thread_id === "string" ? row.thread_id : undefined,
          childSessionId: typeof row.child_session_id === "string" ? row.child_session_id : undefined,
          nativeSessionId: typeof row.native_session_id === "string" ? row.native_session_id : undefined,
          turnId: typeof row.turn_id === "string" ? row.turn_id : undefined,
          commandId: typeof row.command_id === "string" ? row.command_id : undefined,
          causationId: typeof row.cause_id === "string" ? row.cause_id : undefined,
          taskKey: typeof row.task_key === "string" && /^[A-Z][A-Z0-9]*-[0-9]+$/.test(row.task_key) ? row.task_key : undefined,
          taskId: typeof row.task_id === "string" && /^(?:[A-Z][A-Z0-9]*-[0-9]+|[a-f0-9-]{36})$/.test(row.task_id) ? row.task_id : undefined,
          routine: row.routine === 1, workPurpose: row.work_purpose === 1, scheduled: row.scheduled === 1, noReply: row.no_reply === 1
        } : {}),
      }));
  }

  /**
   * Hook-hub receipts that published one of `eventIds`, found by a bounded range scan on the
   * receipt time instead of a scan of every receipt.
   */
  receiptsForEvents(eventIds: Set<string>, sinceIso: string): Map<string, HookReceiptRef> {
    const out = new Map<string, HookReceiptRef>();
    if (!eventIds.size) return out;
    const rows = this.db.prepare("SELECT invocation_id,cli,native,status,data FROM hook_invocations WHERE received_at>=? AND role='invocation_start' ORDER BY received_at DESC LIMIT 5000").all(sinceIso);
    for (const row of rows) {
      let executions: unknown;
      try { executions = (JSON.parse(String(row.data)) as Json).executions; } catch { continue; }
      if (!Array.isArray(executions)) continue;
      for (const execution of executions) {
        if (!record(execution)) continue;
        const eventId = execution.event_id;
        if (typeof eventId !== "string" || !eventIds.has(eventId) || out.has(eventId)) continue;
        out.set(eventId, {
          invocationId: String(row.invocation_id), cli: String(row.cli), native: String(row.native), status: String(row.status),
          publishStatus: typeof execution.publish_status === "string" ? execution.publish_status : undefined,
        });
      }
    }
    return out;
  }

  /**
   * Events of `types` whose correlationid is one of `ids`, oldest first. Walks the (type,cursor) index
   * from `after`, so callers bound the scan with the cursor of the oldest journey they care about.
   */
  correlated(types: string[], ids: string[], after = 0, limit = 5000): CollectedEvent[] {
    if (!types.length || !ids.length) return [];
    const typeMarks = types.map(() => "?").join(","), idMarks = ids.map(() => "?").join(",");
    return this.db.prepare(`SELECT * FROM events WHERE type IN (${typeMarks}) AND cursor>=? AND json_extract(envelope,'$.correlationid') IN (${idMarks}) ORDER BY cursor LIMIT ?`)
      .all(...types, Math.max(0, after), ...ids, Math.max(1, Math.min(limit, 20000)))
      .map(row => ({ cursor: Number(row.cursor), stream: String(row.stream), sequence: Number(row.sequence), subject: String(row.subject), collected_at: String(row.collected_at), envelope: JSON.parse(String(row.envelope)) }));
  }
  /**
   * Newest events whose type starts with `prefix`, newest first. A half-open range on the type
   * (prefix <= type < prefix-with-its-last-character-bumped) walks the (type,cursor) index, so a new
   * type under the prefix appears with no code change and without scanning the whole collection.
   * `before`/`after` bound the cursor (exclusive) for paging and change detection.
   */
  byTypePrefix(prefix: string, opts: { limit?: number; before?: number; after?: number } = {}): CollectedEvent[] {
    const range = typeRange(prefix);
    if (!range) return [];
    const limit = Math.max(1, Math.min(opts.limit ?? 100, 5000));
    return this.db.prepare(`SELECT * FROM events INDEXED BY events_type_cursor
        WHERE type>=? AND type<? AND cursor>? AND cursor<? ORDER BY cursor DESC LIMIT ?`)
      .all(range[0], range[1], Math.max(0, opts.after ?? 0), opts.before ?? Number.MAX_SAFE_INTEGER, limit)
      .map(row => ({ cursor: Number(row.cursor), stream: String(row.stream), sequence: Number(row.sequence), subject: String(row.subject), collected_at: String(row.collected_at), envelope: JSON.parse(String(row.envelope)) }));
  }
  /** Highest cursor among events whose type starts with `prefix` (0 when none): cheap change detection. */
  latestCursorWithPrefix(prefix: string): number {
    const range = typeRange(prefix);
    if (!range) return 0;
    return Number(this.db.prepare("SELECT COALESCE(MAX(cursor),0) AS n FROM events INDEXED BY events_type_cursor WHERE type>=? AND type<?").get(range[0], range[1])!.n);
  }
  recent(types: string[], limit = 500): CollectedEvent[] {
    if (!types.length) return [];
    const placeholders = types.map(() => "?").join(",");
    return this.db.prepare(`SELECT * FROM events WHERE type IN (${placeholders}) ORDER BY cursor DESC LIMIT ?`)
      .all(...types, Math.max(1, Math.min(limit, 5000)))
      .map(row => ({ cursor: Number(row.cursor), stream: String(row.stream), sequence: Number(row.sequence), subject: String(row.subject), collected_at: String(row.collected_at), envelope: JSON.parse(String(row.envelope)) }));
  }
  events(filter: EventFilter = {}): CollectedEvent[] {
    const terms = ["cursor>?"]; const args: SQLInputValue[] = [filter.after ?? 0];
    for (const key of ["type", "subject", "source"] as const) if (filter[key]) {
      if (key === "type" && filter.type!.endsWith(".")) { const range = typeRange(filter.type!)!; terms.push("type>=? AND type<?"); args.push(...range); }
      else { terms.push(`${key}=?`); args.push(filter[key]!); }
    }
    const result: CollectedEvent[] = []; let bytes = 0;
    const rows = this.db.prepare(`SELECT * FROM events WHERE ${terms.join(" AND ")} ORDER BY cursor LIMIT ?`).iterate(...args, Math.min(filter.limit ?? 100, 500));
    for (const row of rows) {
      const raw = String(row.envelope); bytes += Buffer.byteLength(raw);
      if (result.length && bytes > 4 * 1024 * 1024) break;
      result.push({ cursor: Number(row.cursor), stream: String(row.stream), sequence: Number(row.sequence), subject: String(row.subject), collected_at: String(row.collected_at), envelope: JSON.parse(raw) });
    }
    return result;
  }
}
