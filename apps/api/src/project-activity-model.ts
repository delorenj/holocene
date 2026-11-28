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

// ---------------------------------------------------------------------------
// Work vs evidence collection
//
// Actual work candidate types (the same scalar activity vocabulary the hub
// already reads): invocations, turns, tools and session boundaries. Everything
// else — cron ticks, candybar/crank executions, hook receipts and registry
// refreshes, LLM metering, binding lifecycle, system and audio metadata — is
// evidence collection. A crank check run (a `crank-*` candybar execution that
// decides not to send, or an idle probe) never produces these types, so it can
// never reset a project's work recency; crank presence and last check are
// labelled separately from the inventory instead.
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
  "bloodbank.agent.session.ended"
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
  const mode = record(doc) && typeof doc.mode === "string" ? doc.mode.trim().toLowerCase() : undefined;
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

export type CrankPresence = { open: boolean; bindings: number; lastCheckAt?: string };

/** Resolve open bindings to canonical ids. Contradictory or unknown identity is flagged, never spread. */
export function resolveCrankPresence(
  bindings: CrankBinding[],
  projects: ProjectRecord[]
): { byProject: Map<string, CrankPresence>; unbound: Array<{ name: string; reason: string }> } {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const byPath = new Map(projects.map((p) => [normalizePath(p.repoPath), p]));
  const byProject = new Map<string, CrankPresence>();
  const unbound: Array<{ name: string; reason: string }> = [];
  for (const binding of bindings) {
    if (!binding.enabled || !binding.alive) continue; // disabled/dead bindings are not open
    const slug = binding.projectSlug?.toLowerCase();
    const bySlugId = slug && byId.has(slug) ? slug : undefined;
    const root = binding.projectRoot ? normalizePath(binding.projectRoot) : undefined;
    const byRootId = root ? byPath.get(root)?.id : undefined;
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
};

export type AttributedFact = {
  id: string;
  at: string;
  atMs: number;
  type: string;
  kind: "turn" | "tool" | "invocation" | "session";
  outcome: "completed" | "failed" | "started" | "other";
  actor: string;
  basis: "path" | "causal";
  cwd?: string;
};

export type AttributionResult = {
  byProject: Map<string, { facts: AttributedFact[]; lastWorkAtMs: number; bases: Set<"path" | "causal"> }>;
  duplicates: number;
  rejectedInvalidTime: number;
  rejectedFutureTime: number;
  /** Bounded sample of facts that could not be attributed; `total` is the full count. */
  unattributed: { total: number; sample: Array<{ actor: string; reason: string; at?: string }> };
};

const UNATTRIBUTED_SAMPLE_CAP = 50;

export function actorOf(f: WorkFact): string {
  if (f.producer?.startsWith("hermes-agent:")) return f.producer.slice("hermes-agent:".length) || "unknown";
  if (f.actorAgent) return f.actorAgent.replace(/^bloodbank\.agent\./, "") || f.actorAgent;
  if (f.producer) return f.producer;
  return f.cli ?? "unknown";
}

function kindOf(type: string): AttributedFact["kind"] {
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
  if (f.producer?.startsWith("hermes-agent:")) return `${f.producer}:${f.correlationId ?? "main"}`;
  if (f.session && f.pane !== undefined) return `${f.cli ?? "agent"}:zellij:${f.session}:${f.pane}`;
  if (f.correlationId) return `${f.cli ?? "agent"}:${f.correlationId}`;
  return undefined;
}

/**
 * Attribute every fact independently, in time order:
 * 1. A verified working directory at that fact: deepest registered repository
 *    containment wins (nested repos); an exact tie of two canonical ids on one
 *    path is ambiguous. The actor's binding never overrides a verified repo.
 * 2. A fact without a path joins its own session's most recent verified
 *    attribution (causal join carrying that evidence). When a session crosses
 *    repos, facts before the crossing keep the earlier project.
 * 3. Anything else is unattributed and flagged — never fanned out across every
 *    project the actor is bound to.
 * Replayed events dedupe by identity; invalid or future times are rejected.
 * Facts older than `fromMs` still feed the causal join but never count as work
 * in the window or order a project.
 */
export function attributeWorkFacts(facts: WorkFact[], projects: ProjectRecord[], nowMs: number, fromMs = 0): AttributionResult {
  const placed = projects
    .map((p) => ({ id: p.id, path: normalizePath(p.repoPath) }))
    .filter((p) => p.path.startsWith("/"));
  const seen = new Set<string>();
  const byProject = new Map<string, { facts: AttributedFact[]; lastWorkAtMs: number; bases: Set<"path" | "causal"> }>();
  const sessionOwner = new Map<string, string>();
  const unattributed: AttributionResult["unattributed"] = { total: 0, sample: [] };
  let duplicates = 0;
  let rejectedInvalidTime = 0;
  let rejectedFutureTime = 0;

  const flag = (f: WorkFact, reason: string) => {
    unattributed.total += 1;
    if (unattributed.sample.length < UNATTRIBUTED_SAMPLE_CAP) {
      unattributed.sample.push({ actor: actorOf(f), reason, at: f.at });
    }
  };

  const ordered = facts
    .map((fact, index) => ({ fact, index, time: validFactTime(fact.at, nowMs) }))
    .sort((a, b) => {
      const ams = "ms" in a.time ? a.time.ms : -1;
      const bms = "ms" in b.time ? b.time.ms : -1;
      return ams - bms || a.index - b.index;
    });

  for (const { fact, time } of ordered) {
    if (seen.has(fact.id)) {
      duplicates += 1;
      continue;
    }
    seen.add(fact.id);
    if ("reject" in time) {
      if (time.reject === "future-time") rejectedFutureTime += 1;
      else rejectedInvalidTime += 1;
      continue;
    }
    if (!isWorkFactType(fact.type)) continue; // evidence collection, queried out upstream

    let projectId: string | undefined;
    let basis: "path" | "causal" | undefined;
    const cwd = fact.cwd ? normalizePath(fact.cwd) : undefined;
    if (cwd?.startsWith("/")) {
      const containing = placed.filter((p) => cwd === p.path || cwd.startsWith(`${p.path}/`));
      if (!containing.length) {
        flag(fact, "working directory is outside every registered repository");
        continue;
      }
      const deepest = Math.max(...containing.map((p) => p.path.length));
      const winners = containing.filter((p) => p.path.length === deepest);
      if (winners.length > 1) {
        flag(fact, `ambiguous repository containment: ${winners.map((w) => w.id).sort().join(", ")}`);
        continue;
      }
      projectId = winners[0].id;
      basis = "path";
    } else {
      const key = sessionKey(fact);
      const joined = key ? sessionOwner.get(key) : undefined;
      if (!joined) {
        flag(fact, "no verified path and no causal session join");
        continue;
      }
      projectId = joined;
      basis = "causal";
    }

    const key = sessionKey(fact);
    if (key && basis === "path") sessionOwner.set(key, projectId);
    if (time.ms < fromMs) continue; // pre-window evidence feeds the join but never the window's work
    const attributed: AttributedFact = {
      id: fact.id,
      at: new Date(time.ms).toISOString(),
      atMs: time.ms,
      type: fact.type,
      kind: kindOf(fact.type),
      outcome: outcomeOf(fact),
      actor: actorOf(fact),
      basis,
      ...(cwd ? { cwd } : {})
    };
    const entry = byProject.get(projectId) ?? { facts: [], lastWorkAtMs: 0, bases: new Set<"path" | "causal">() };
    entry.facts.push(attributed);
    entry.lastWorkAtMs = Math.max(entry.lastWorkAtMs, time.ms);
    entry.bases.add(basis);
    byProject.set(projectId, entry);
  }
  return { byProject, duplicates, rejectedInvalidTime, rejectedFutureTime, unattributed };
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
  work?: { facts: number; basis: "path" | "causal" | "mixed" };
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
    ...(f.cwd ? { cwd: f.cwd } : {})
  }));
  const metadata: ProjectTimeline["metadata"] = [];
  if (input.crank?.open) {
    metadata.push({ at: new Date(nowMs).toISOString(), kind: "crank-open", detail: `${input.crank.bindings} open Crank binding(s)` });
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
    metadata: metadata.slice(0, TIMELINE_METADATA_CAP),
    actors: [...actors.entries()]
      .map(([actor, a]) => ({ actor, facts: a.facts, lastAt: new Date(a.lastAtMs).toISOString() }))
      .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt) || a.actor.localeCompare(b.actor)),
    coverage: input.coverage
  };
}
