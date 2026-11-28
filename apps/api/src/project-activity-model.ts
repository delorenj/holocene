// Pure model behind the read-only project activity/mode projection (HOLOC-77 phase A).
//
// One canonical PJangler row per project, built from two independently observed
// sources: confirmed live Crank sessions (enabled AND alive bindings from the
// supported `pj crank list --all --json` inventory) and project-attributed work in
// the shared Bloodbank event collection. All IO lives in project-activity.ts;
// everything here takes plain inputs so the joins can be tested without a fleet.
//
// History belongs to the project at the time of each fact: a director with no
// bound repository can work on project A and then project B, and the earlier A
// facts stay A. The activity fold's latest-cwd session reassignment is a live
// agent-status rule and is deliberately NOT used here.

import { load } from "js-yaml";
import type { ProjectRecord } from "./hub-model.js";
import { normalizePath } from "./hub-model.js";
import { normalize as normalizeFilesystemPath } from "node:path";

// Normalize syntax only, against registry-owned roots; do not invent repo aliases
// or resolve symlinks against today's filesystem for historical facts.
const canonicalPath = (value: string) => normalizeFilesystemPath(normalizePath(value));

// ---------------------------------------------------------------------------
// Work vs evidence collection
//
// Candidate vocabulary only: origin/purpose evidence is checked separately.
// Routine Hermes checks emit ordinary turn/tool events too; event type alone
// cannot establish actual work.
export const WORK_FACT_TYPES = [
  "bloodbank.conversation.turn.started",
  "bloodbank.conversation.turn.completed",
  "bloodbank.agent.tool.requested",
  "bloodbank.agent.tool.invoked",
  "bloodbank.agent.tool.completed",
  "bloodbank.agent.invocation.started",
  "bloodbank.agent.invocation.completed",
  "bloodbank.agent.invocation.failed",
  "bloodbank.agent.session.started",
  "bloodbank.agent.session.ended",
  "bloodbank.repo.task.created",
  "bloodbank.repo.task.updated",
  "bloodbank.repo.task.completed",
  "bloodbank.repo.task.recorded"
] as const;
const WORK_TYPE_SET: ReadonlySet<string> = new Set(WORK_FACT_TYPES);

export function isWorkFactType(type: string): boolean {
  return WORK_TYPE_SET.has(type);
}

/** Evidence-collection families: metadata/presence, never work. */
const METADATA_PREFIXES = [
  "bloodbank.cron.",
  "bloodbank.crank.",
  "bloodbank.llm.",
  "bloodbank.system.",
  "bloodbank.agent.hook.",
  "bloodbank.billing.",
  "bloodbank.audio.",
  "bloodbank.watch.",
  "bloodbank.reporting."
] as const;

export function isMetadataType(type: string): boolean {
  return !isWorkFactType(type) && METADATA_PREFIXES.some((prefix) => type.startsWith(prefix));
}

// ---------------------------------------------------------------------------
// Time: calendar-valid source timestamps with an explicit zone; future and
// invalid times are rejected, never normalized into evidence.

/** Strict calendar+timezone validation (Date.parse alone normalizes 2026-02-30 and zone-less times). */
export function validFactTime(value: unknown, nowMs: number): { ms: number } | { reject: "invalid-time" | "future-time" } {
  if (typeof value !== "string") return { reject: "invalid-time" };
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!m) return { reject: "invalid-time" };
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const civil = new Date(0);
  civil.setUTCFullYear(year, month - 1, day);
  civil.setUTCHours(hour, minute, second, 0);
  if (civil.getUTCFullYear() !== year || civil.getUTCMonth() !== month - 1 || civil.getUTCDate() !== day ||
      civil.getUTCHours() !== hour || civil.getUTCMinutes() !== minute || civil.getUTCSeconds() !== second ||
      (m[8] && (Number(m[8]) > 23 || Number(m[9]) > 59))) return { reject: "invalid-time" };
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return { reject: "invalid-time" };
  if (ms > nowMs) return { reject: "future-time" };
  return { ms };
}

// ---------------------------------------------------------------------------
// Lifecycle mode: the committed .launch.yaml declaration at a pinned commit.
// develop and its legacy steady alias render Develop; launch/polish/live keep
// the declared mode. A confirmed-absent file at a valid commit is the
// Develop/default. Unreadable or invalid declarations are Unavailable with a
// reason. Modes are exact strings — never String() coerced from YAML arrays,
// mappings, null, booleans or numbers.

export type LifecycleMode = "develop" | "launch" | "polish" | "live";
export type ProjectModeView =
  | { state: "ok"; mode: LifecycleMode; provenance: "declared" | "default"; legacyAlias?: "steady"; commit: string }
  | { state: "unavailable"; reason: string; commit?: string };

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function projectModeFromDeclaration(decl: { raw?: string; commit: string }): ProjectModeView {
  if (decl.raw === undefined) {
    // Confirmed absence at a valid pinned commit: the documented default, provenance distinct from a declared mode.
    return { state: "ok", mode: "develop", provenance: "default", commit: decl.commit };
  }
  let doc: unknown;
  try {
    doc = load(decl.raw);
  } catch {
    return { state: "unavailable", reason: "Committed .launch.yaml is invalid YAML.", commit: decl.commit };
  }
  const mode = record(doc) && typeof doc.mode === "string" ? doc.mode : undefined;
  if (!mode || !(["develop", "launch", "live", "polish", "steady"] as const).includes(mode as never)) {
    return { state: "unavailable", reason: "Committed .launch.yaml has a missing or unknown mode.", commit: decl.commit };
  }
  if (mode === "steady") return { state: "ok", mode: "develop", provenance: "declared", legacyAlias: "steady", commit: decl.commit };
  return { state: "ok", mode: mode as LifecycleMode, provenance: "declared", commit: decl.commit };
}

/** The adapter maps a thrown declaration read to this row. */
export function unavailableMode(): ProjectModeView {
  return { state: "unavailable", reason: "Committed .launch.yaml could not be read." };
}

// ---------------------------------------------------------------------------
// Crank inventory: parsed rows of the supported read-only
// `pj crank list --all --json` contract. Only enabled AND alive bindings are
// open-now evidence; a binding-created event or an enabled policy alone is not.
// Malformed rows reject the whole inventory rather than silently filtering
// into a healthy empty list.

export type CrankBinding = {
  name: string;
  enabled: boolean;
  alive: boolean;
  projectSlug?: string;
  projectRoot?: string;
  /** Newest scheduled check the inventory reports; presence metadata, never work. */
  lastCheckAt?: string;
};

const MAX_LAST_RUNS = 20;

export function parseCrankInventory(stdout: string): CrankBinding[] {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    throw new Error("crank inventory is not JSON");
  }
  if (!Array.isArray(json)) throw new Error("crank inventory is not a list");
  return json.map((row, index): CrankBinding => {
    if (!record(row)) throw new Error(`crank inventory row ${index} is not an object`);
    if (typeof row.name !== "string" || !row.name.trim()) throw new Error(`crank inventory row ${index} has no binding name`);
    if (typeof row.enabled !== "boolean" || typeof row.alive !== "boolean") {
      throw new Error(`crank inventory row ${index} does not declare enabled/alive booleans`);
    }
    const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
    const runs = Array.isArray(row.lastRuns) ? row.lastRuns.slice(0, MAX_LAST_RUNS) : [];
    const checks = runs
      .map((run) => (record(run) ? validFactTime(run.startedAt, Number.MAX_SAFE_INTEGER) : undefined))
      .filter((t): t is { ms: number } => !!t && "ms" in t)
      .map((t) => t.ms);
    return {
      name: row.name.trim(),
      enabled: row.enabled,
      alive: row.alive,
      projectSlug: text(row.projectSlug),
      projectRoot: text(row.projectRoot),
      ...(checks.length ? { lastCheckAt: new Date(Math.max(...checks)).toISOString() } : {})
    };
  });
}

export type CrankPresence = { open: boolean; bindings: number; lastCheckAt?: string; observedAt?: string };

/** Resolve open bindings to canonical ids. Contradictory or unknown identity is flagged, never spread. */
export function resolveCrankPresence(
  bindings: CrankBinding[],
  projects: ProjectRecord[]
): { byProject: Map<string, CrankPresence>; unbound: Array<{ name: string; reason: string }> } {
  const byProject = new Map<string, CrankPresence>();
  const unbound: Array<{ name: string; reason: string }> = [];
  for (const binding of bindings) {
    if (!binding.enabled || !binding.alive) continue; // disabled/dead bindings are not open
    const slug = binding.projectSlug;
    const slugMatches = projects.filter((p) => p.id === slug);
    const root = binding.projectRoot ? canonicalPath(binding.projectRoot) : undefined;
    const rootMatches = root ? projects.filter((p) => canonicalPath(p.repoPath) === root) : [];
    if (slugMatches.length > 1 || rootMatches.length > 1) {
      unbound.push({ name: binding.name, reason: "ambiguous canonical project identity" }); continue;
    }
    const bySlugId = slugMatches[0]?.id;
    const byRootId = rootMatches[0]?.id;
    const id = bySlugId ?? byRootId;
    if (bySlugId && byRootId && bySlugId !== byRootId) {
      unbound.push({ name: binding.name, reason: `contradictory identity: slug ${bySlugId} vs path ${byRootId}` });
      continue;
    }
    if (!id) {
      unbound.push({ name: binding.name, reason: "no canonical PJangler project matches this binding" });
      continue;
    }
    const prior = byProject.get(id);
    const checks = [prior?.lastCheckAt, binding.lastCheckAt].filter((t): t is string => !!t).map(Date.parse);
    byProject.set(id, {
      open: true,
      bindings: (prior?.bindings ?? 0) + 1,
      ...(checks.length ? { lastCheckAt: new Date(Math.max(...checks)).toISOString() } : {})
    });
  }
  return { byProject, unbound };
}

// ---------------------------------------------------------------------------
// Per-fact attribution of shared-collection work facts.

export type WorkFact = {
  id: string;
  type: string;
  /** Envelope (source) time. Collection time is not a substitute. */
  at?: string;
  cli?: string;
  actorType?: string;
  actorAgent?: string;
  producer?: string;
  correlationId?: string;
  cwd?: string;
  pane?: string;
  session?: string;
  outcome?: string;
  invocationId?: string;
  parentInvocationId?: string;
  toolId?: string;
  turnId?: string;
  commandId?: string;
  causationId?: string;
  projectId?: string;
  identityConflict?: boolean;
  taskKey?: string;
  taskId?: string;
  routine?: boolean;
  scheduled?: boolean;
  noReply?: boolean;
};

export type AttributedFact = {
  id: string;
  at: string;
  atMs: number;
  type: string;
  kind: "turn" | "tool" | "invocation" | "session" | "change";
  outcome: "completed" | "failed" | "started" | "other";
  actor: string;
  basis: "path" | "causal" | "canonical";
  /** Internal path evidence only; the serializer never returns absolute paths. */
  cwd?: string;
  taskKey?: string;
  taskId?: string;
};

export type AttributionResult = {
  byProject: Map<string, { facts: AttributedFact[]; lastWorkAtMs: number; bases: Set<AttributedFact["basis"]> }>;
  ignoredRoutine: number;
  unknownPurpose: number;
  duplicates: number;
  rejectedInvalidTime: number;
  rejectedFutureTime: number;
  /** Bounded sample of facts that could not be attributed; `total` is the full count. */
  unattributed: { total: number; sample: Array<{ actor: string; reason: string; at?: string }> };
};

const UNATTRIBUTED_SAMPLE_CAP = 50;

export function actorOf(f: WorkFact): string {
  const candidate = f.producer?.startsWith("hermes-agent:") ? f.producer.slice("hermes-agent:".length)
    : f.actorAgent?.replace(/^bloodbank\.agent\./, "") ?? f.producer ?? f.cli;
  return candidate && /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/.test(candidate) ? candidate : "unknown";
}

function kindOf(type: string): AttributedFact["kind"] {
  if (type.startsWith("bloodbank.repo.")) return "change";
  if (type.includes(".turn.")) return "turn";
  if (type.includes(".tool.")) return "tool";
  if (type.includes(".invocation.")) return "invocation";
  return "session";
}

function outcomeOf(f: WorkFact): AttributedFact["outcome"] {
  if (f.type.endsWith(".failed") || f.outcome === "failed" || f.outcome === "error") return "failed";
  if (f.type.endsWith(".completed")) return "completed";
  if (f.type.endsWith(".started") || f.type.endsWith(".requested") || f.type.endsWith(".invoked")) return "started";
  return "other";
}

/** Session key for the causal join only; not the live-status fold's reassignment. */
function sessionKey(f: WorkFact): string | undefined {
  if (f.correlationId) return `${f.producer ?? f.cli ?? "agent"}:${f.correlationId}`;
  if (f.session && f.pane !== undefined) return `${f.cli ?? "agent"}:zellij:${f.session}:${f.pane}`;
  return undefined;
}

function exactKeys(f: WorkFact): string[] {
  return [
    // Hermes tool envelopes use the session id as invocation_id: it is not an
    // exact invocation anchor in that dialect.
    f.invocationId && (f.invocationId !== f.correlationId || f.type.includes(".invocation.")) ? `i:${f.invocationId}` : undefined,
    f.turnId ? `t:${f.turnId}` : undefined,
    f.commandId ? `i:${f.commandId}` : undefined,
    f.toolId ? `tool:${f.toolId}` : undefined,
    `e:${f.id}`
  ].filter((k): k is string => !!k);
}

/** Historical joins use exact anchors before bounded session continuity.
 * Direct canonical/path evidence is checked per fact; unknown paths taint the
 * session. Display filtering happens only after evidence has been resolved.
 */
export function attributeWorkFacts(facts: WorkFact[], projects: ProjectRecord[], nowMs: number, fromMs = 0): AttributionResult {
  const placed = projects.map((p) => ({ id: p.id, path: canonicalPath(p.repoPath) })).filter((p) => p.path.startsWith("/"));
  const byProject: AttributionResult["byProject"] = new Map();
  const unattributed: AttributionResult["unattributed"] = { total: 0, sample: [] };
  let duplicates = 0, rejectedInvalidTime = 0, rejectedFutureTime = 0, ignoredRoutine = 0, unknownPurpose = 0;
  const seen = new Set<string>();
  const ordered: Array<{ fact: WorkFact; ms: number }> = [];
  for (const fact of facts) {
    if (seen.has(fact.id)) { duplicates++; continue; }
    seen.add(fact.id);
    const time = validFactTime(fact.at, nowMs);
    if ("reject" in time) { if (time.reject === "future-time") rejectedFutureTime++; else rejectedInvalidTime++; continue; }
    if (isWorkFactType(fact.type)) ordered.push({ fact, ms: time.ms });
  }
  ordered.sort((a, b) => a.ms - b.ms || a.fact.id.localeCompare(b.fact.id));
  const flag = (f: WorkFact, reason: string) => {
    unattributed.total++;
    if (unattributed.sample.length < UNATTRIBUTED_SAMPLE_CAP) unattributed.sample.push({ actor: actorOf(f), reason, at: f.at });
  };

  // Scope no-send/scheduled evidence to a turn, not the actor's entire history.
  // Raw prompts/replies are never needed: the reader supplies only booleans.
  const runByFact = new Map<string, string>();
  const activeRuns = new Map<string, string>();
  const routineRuns = new Set<string>(), unknownRuns = new Set<string>();
  for (const { fact: f } of ordered) {
    const session = sessionKey(f);
    if (f.type.endsWith("turn.started") && session) activeRuns.set(session, f.turnId ?? f.id);
    const run = f.turnId ?? (session ? activeRuns.get(session) : undefined) ?? f.id;
    runByFact.set(f.id, run);
    if (f.routine || (f.scheduled && f.noReply)) routineRuns.add(run);
    else if (f.scheduled || f.noReply) unknownRuns.add(run);
    if ((f.type.endsWith("turn.completed") || f.type.endsWith("session.ended")) && session) activeRuns.delete(session);
  }

  const direct = new Map<string, { id?: string; basis?: AttributedFact["basis"]; error?: string; cwd?: string }>();
  const graph = new Map<string, Set<string>>();
  const taintedKeys = new Map<string, number>();
  const owners = new Map<string, Set<string>>();
  const queue: Array<[string, string]> = [];
  const addOwner = (key: string, id: string) => {
    const ids = owners.get(key) ?? new Set<string>();
    if (ids.has(id)) return;
    ids.add(id); owners.set(key, ids); queue.push([key, id]);
  };
  for (const { fact: f, ms } of ordered) {
    const cwd = f.cwd === undefined ? undefined : canonicalPath(f.cwd);
    let id: string | undefined, basis: AttributedFact["basis"] | undefined, error: string | undefined;
    if (cwd !== undefined) {
      const containing = placed.filter((p) => cwd === p.path || cwd.startsWith(`${p.path}/`));
      const deepest = containing.length ? Math.max(...containing.map((p) => p.path.length)) : 0;
      const winners = containing.filter((p) => p.path.length === deepest);
      if (!winners.length) error = "working directory is outside every registered repository";
      else if (winners.length !== 1) error = "ambiguous repository containment";
      else { id = winners[0].id; basis = "path"; }
    }
    if (f.projectId !== undefined) {
      const matches = projects.filter((p) => p.id === f.projectId);
      if (matches.length !== 1) error = "unknown or ambiguous canonical project identity";
      else if (id && id !== f.projectId) error = "contradictory canonical identity and repository path";
      else if (!error) { id = f.projectId; basis = basis ?? "canonical"; }
    }
    if (f.identityConflict) error = "contradictory canonical project identities";
    direct.set(f.id, { id: error ? undefined : id, basis, error, cwd });
    if (error || routineRuns.has(runByFact.get(f.id)!) || unknownRuns.has(runByFact.get(f.id)!)) {
      for (const key of exactKeys(f)) taintedKeys.set(key, Math.min(taintedKeys.get(key) ?? ms, ms));
      continue;
    }
    const keys = exactKeys(f);
    if (!id) {
      // Parent/cause links flow into a pathless child's own identities so its
      // later completions/descendants can use the same verified anchor.
      const causes = [f.causationId ? `e:${f.causationId}` : undefined, f.parentInvocationId ? `i:${f.parentInvocationId}` : undefined];
      for (const cause of causes) if (cause) {
        const edges = graph.get(cause) ?? new Set<string>();
        for (const key of keys) edges.add(key);
        graph.set(cause, edges);
      }
    }
    for (const key of keys) {
      const edges = graph.get(key) ?? new Set<string>();
      for (const other of keys) if (other !== key) edges.add(other);
      graph.set(key, edges);
      if (id) addOwner(key, id);
    }
  }
  // Linear graph propagation, capped at two distinct owners per key: anything
  // beyond one is ambiguous, never an arbitrary winner.
  for (let i = 0; i < queue.length; i++) {
    const [key, id] = queue[i];
    for (const next of graph.get(key) ?? []) if ((owners.get(next)?.size ?? 0) < 2) addOwner(next, id);
  }
  const taintQueue = [...taintedKeys.entries()];
  for (let i = 0; i < taintQueue.length; i++) {
    const [key, at] = taintQueue[i];
    for (const next of graph.get(key) ?? []) if ((taintedKeys.get(next) ?? Infinity) > at) {
      taintedKeys.set(next, at); taintQueue.push([next, at]);
    }
  }
  const sessionOwner = new Map<string, { id: string; at: number }>();
  for (const { fact: f, ms } of ordered) {
    const d = direct.get(f.id)!;
    const session = sessionKey(f);
    const run = runByFact.get(f.id)!;
    if ((f.type.endsWith("session.started") || f.type.endsWith("session.ended")) && session) sessionOwner.delete(session);
    if (f.type.endsWith("session.ended")) continue;
    if (d.error) { if (session) sessionOwner.delete(session); flag(f, d.error); continue; }
    if (routineRuns.has(run)) { ignoredRoutine++; if (session) sessionOwner.delete(session); continue; }
    if (unknownRuns.has(run)) { unknownPurpose++; if (session) sessionOwner.delete(session); continue; }
    let id = d.id, basis = d.basis;
    if (!id) {
      if (exactKeys(f).some((k) => (taintedKeys.get(k) ?? Infinity) <= ms)) {
        if (session) sessionOwner.delete(session);
        flag(f, "causal anchor has unknown or contradictory evidence"); continue;
      }
      const ids = new Set(exactKeys(f).flatMap((k) => [...(owners.get(k) ?? [])]));
      if (ids.size > 1) { if (session) sessionOwner.delete(session); flag(f, "ambiguous causal anchors"); continue; }
      if (ids.size === 1) { id = [...ids][0]; basis = "causal"; }
      else if (f.parentInvocationId) {
        const parent = owners.get(`i:${f.parentInvocationId}`);
        if (parent?.size === 1 && (taintedKeys.get(`i:${f.parentInvocationId}`) ?? Infinity) > ms) { id = [...parent][0]; basis = "causal"; }
      }
      // An explicit unresolved cause must never silently fall back to a newer
      // session cwd. Pathless session-only facts have bounded continuity.
      const explicit = !!(f.invocationId || f.parentInvocationId || f.causationId || f.commandId || f.turnId || f.toolId);
      const prior = session ? sessionOwner.get(session) : undefined;
      if (!id && !explicit && prior && ms - prior.at <= 2 * 60 * 60 * 1000) { id = prior.id; basis = "causal"; }
    }
    if (!id || !basis) { flag(f, "no verified path and no causal session join"); continue; }
    if (session && d.id) sessionOwner.set(session, { id, at: ms });
    if (f.type.endsWith("session.ended") && session) sessionOwner.delete(session);
    if (f.type.includes(".session.")) continue; // presence/lifecycle evidence is not actual project work
    if (ms < fromMs) continue;
    const entry = byProject.get(id) ?? { facts: [], lastWorkAtMs: 0, bases: new Set<AttributedFact["basis"]>() };
    entry.facts.push({ id: f.id, at: new Date(ms).toISOString(), atMs: ms, type: f.type, kind: kindOf(f.type), outcome: outcomeOf(f), actor: actorOf(f), basis,
      ...(d.cwd ? { cwd: d.cwd } : {}), ...(f.taskKey ? { taskKey: f.taskKey } : {}), ...(f.taskId ? { taskId: f.taskId } : {}) });
    entry.lastWorkAtMs = Math.max(entry.lastWorkAtMs, ms); entry.bases.add(basis); byProject.set(id, entry);
  }
  return { byProject, duplicates, rejectedInvalidTime, rejectedFutureTime, ignoredRoutine, unknownPurpose, unattributed };
}

// ---------------------------------------------------------------------------
// List rows: the union of canonical projects with confirmed open Cranks or
// actual work in the window. One row per canonical id, sorted by actual-work
// timestamp descending, unknown last, canonical id as the stable tie-break.

export const WORK_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

export type ActivityRow = {
  id: string;
  name: string;
  href: string;
  board?: string;
  boardUrl?: string;
  mode: ProjectModeView;
  lastWorkAt: string | null;
  work?: { facts: number; basis: AttributedFact["basis"] | "mixed" };
  crank: CrankPresence & { open: boolean };
};

export function sortActivityRows(rows: ActivityRow[]): ActivityRow[] {
  return [...rows].sort((a, b) => {
    if (a.lastWorkAt && b.lastWorkAt) {
      const diff = Date.parse(b.lastWorkAt) - Date.parse(a.lastWorkAt);
      if (diff) return diff;
    } else if (a.lastWorkAt) return -1;
    else if (b.lastWorkAt) return 1;
    return a.id.localeCompare(b.id);
  });
}

// ---------------------------------------------------------------------------
// Project timeline: a fixed real-time axis over 1h/24h/3d, attributable facts,
// coverage honesty and a separate metadata lane. Quiet is the absence of facts
// under observed coverage; explicit failures are facts with outcome "failed";
// unobserved periods are coverage, never empty-quiet.

export type TimelineWindow = "1h" | "24h" | "3d";
export const TIMELINE_WINDOW_MS: Record<TimelineWindow, number> = {
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "3d": 3 * 24 * 60 * 60 * 1000
};
export const TIMELINE_WINDOWS: readonly TimelineWindow[] = ["1h", "24h", "3d"];

export function isTimelineWindow(value: string): value is TimelineWindow {
  return value === "1h" || value === "24h" || value === "3d";
}

export type TimelineCoverage = {
  state: "observed" | "incomplete" | "unavailable";
  intervals?: Array<{ from: string; to: string; state: "unobserved" | "observed" }>;
  retention?: Array<{ types: string[]; from: string }>;
  ignoredRoutine?: number;
  unknownPurpose?: number;
  unattributedCount?: number;
  detail?: string;
  capped: boolean;
  duplicates: number;
  rejectedInvalidTime: number;
  rejectedFutureTime: number;
  queriedFrom: string;
  earliestCollectedAt?: string;
  historyGapAt?: string;
};

export type ProjectTimeline = {
  project: { id: string; name: string; href: string; board?: string; boardUrl?: string };
  window: TimelineWindow;
  axis: { from: string; to: string };
  lastWorkAt: string | null;
  work: Array<Omit<AttributedFact, "atMs">>;
  workCapped: boolean;
  metadata: Array<{ at: string; kind: "crank-check" | "crank-open"; detail: string }>;
  actors: Array<{ actor: string; facts: number; lastAt: string }>;
  coverage: TimelineCoverage;
};

const TIMELINE_WORK_CAP = 500;
const TIMELINE_METADATA_CAP = 200;

export function buildProjectTimeline(input: {
  project: ProjectRecord;
  boardUrl?: string;
  facts: AttributedFact[];
  crank: CrankPresence | undefined;
  coverage: TimelineCoverage;
  window: TimelineWindow;
  nowMs: number;
}): ProjectTimeline {
  const { window, nowMs } = input;
  const fromMs = nowMs - TIMELINE_WINDOW_MS[window];
  const inWindow = input.facts.filter((f) => f.atMs >= fromMs && f.atMs <= nowMs).sort((a, b) => a.atMs - b.atMs);
  const workCapped = inWindow.length > TIMELINE_WORK_CAP;
  const work = (workCapped ? inWindow.slice(inWindow.length - TIMELINE_WORK_CAP) : inWindow).map((f) => ({
    id: f.id,
    at: f.at,
    type: f.type,
    kind: f.kind,
    outcome: f.outcome,
    actor: f.actor,
    basis: f.basis,
    ...(f.taskKey ? { taskKey: f.taskKey } : {}),
    ...(f.taskId ? { taskId: f.taskId } : {})
  }));
  const metadata: ProjectTimeline["metadata"] = [];
  if (input.crank?.open && input.crank.observedAt) {
    metadata.push({ at: input.crank.observedAt, kind: "crank-open", detail: `${input.crank.bindings} open Crank binding(s) at inventory observation` });
    if (input.crank.lastCheckAt) {
      metadata.push({ at: input.crank.lastCheckAt, kind: "crank-check", detail: "last scheduled Crank check" });
    }
  }
  metadata.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const actors = new Map<string, { facts: number; lastAtMs: number }>();
  for (const f of work) {
    const entry = actors.get(f.actor) ?? { facts: 0, lastAtMs: 0 };
    entry.facts += 1;
    entry.lastAtMs = Math.max(entry.lastAtMs, Date.parse(f.at));
    actors.set(f.actor, entry);
  }
  const lastWorkAtMs = input.facts.length ? Math.max(...input.facts.map((f) => f.atMs)) : 0;
  return {
    project: {
      id: input.project.id,
      name: input.project.name,
      href: `/projects/${encodeURIComponent(input.project.id)}`,
      ...(input.project.board ? { board: input.project.board } : {}),
      ...(input.boardUrl ? { boardUrl: input.boardUrl } : {})
    },
    window,
    axis: { from: new Date(fromMs).toISOString(), to: new Date(nowMs).toISOString() },
    lastWorkAt: lastWorkAtMs ? new Date(lastWorkAtMs).toISOString() : null,
    work,
    workCapped,
    metadata: metadata.filter((m) => { const t = validFactTime(m.at, nowMs); return "ms" in t && t.ms >= fromMs; }).slice(0, TIMELINE_METADATA_CAP),
    actors: [...actors.entries()]
      .map(([actor, a]) => ({ actor, facts: a.facts, lastAt: new Date(a.lastAtMs).toISOString() }))
      .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt) || a.actor.localeCompare(b.actor)),
    coverage: input.coverage
  };
}
