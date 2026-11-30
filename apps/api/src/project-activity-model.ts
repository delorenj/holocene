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
    if ((slug !== undefined && !bySlugId) || (binding.projectRoot !== undefined && !byRootId)) {
      unbound.push({ name: binding.name, reason: id ? "supplied Crank identity does not match the canonical registry" : "no canonical PJangler project matches this binding" });
      continue;
    }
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
  threadId?: string;
  childSessionId?: string;
  /** Explicit native session scalar; never inferred from identifier syntax. */
  nativeSessionId?: string;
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
  workPurpose?: boolean;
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

/** Native ids have meaning only inside a producer's actual conversation/session. */
function sessionKey(f: WorkFact): string | undefined {
  const source = f.producer ?? f.actorAgent ?? f.cli ?? "agent";
  if (f.correlationId || f.threadId || f.nativeSessionId) return JSON.stringify([source, f.correlationId ?? f.threadId ?? f.nativeSessionId]);
  if (f.session && f.pane !== undefined) return JSON.stringify([source, f.cli, f.session, f.pane]);
  return undefined;
}

function nativeScope(f: WorkFact): string | undefined {
  const session = sessionKey(f);
  // Hermes tools omit thread_id but retain the same native session in payload.
  return session ? JSON.stringify([session, f.threadId ?? f.nativeSessionId ?? f.correlationId ?? null]) : undefined;
}

function invocationKey(f: WorkFact): string | undefined {
  if (!f.invocationId) return undefined;
  const explicitChild = f.type.endsWith("invocation.started") && f.childSessionId === f.invocationId;
  // These are explicit scalar aliases, not a UUID/format/dialect heuristic.
  const sessionAlias = [f.correlationId, f.threadId, f.nativeSessionId].includes(f.invocationId);
  return explicitChild || !sessionAlias ? `i:${f.invocationId}` : undefined;
}

/** Historical joins use exact anchors before bounded session continuity.
 * Direct canonical/path evidence is checked per fact; unknown paths taint the
 * session. Display filtering happens only after evidence has been resolved.
 */
export function attributeWorkFacts(facts: WorkFact[], projects: ProjectRecord[], nowMs: number, fromMs = 0): AttributionResult {
  // Per-fact memos (HOLOC-81): a 3-day live window is ~200k facts, and these
  // keys and verdicts are asked for many times per fact. Values are unchanged.
  const scopes = new WeakMap<WorkFact, string | undefined>(), sessions = new WeakMap<WorkFact, string | undefined>();
  const scopeOf = (f: WorkFact) => { if (scopes.has(f)) return scopes.get(f); const v = nativeScope(f); scopes.set(f, v); return v; };
  const sessionOf = (f: WorkFact) => { if (sessions.has(f)) return sessions.get(f); const v = sessionKey(f); sessions.set(f, v); return v; };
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
  // Within one source instant the id tie-break can invert a producer's causal
  // order (a turn's tool/terminal facts sorting before their own turn.started).
  // Run segmentation, turn boundaries and child inheritance follow processing
  // order, so an unclosed run would leak across the next turn and let a later
  // routine turn rewrite earlier work. Restore the explicit scalar cause chain
  // inside each equal-time group; cross-time causes already sort first. Cycles
  // keep the deterministic fallback only for their unresolved component. These
  // ranks order processing, not purpose/run membership (resolved below).
  for (let start = 0; start < ordered.length;) {
    let end = start + 1;
    while (end < ordered.length && ordered[end].ms === ordered[start].ms) end++;
    const group = ordered.slice(start, end);
    if (group.length > 1) {
      const members = new Set(group.map((item) => item.fact.id));
      const indegree = new Map<string, number>();
      const outgoing = new Map<string, string[]>();
      for (const item of group) {
        const cause = item.fact.causationId;
        if (cause && cause !== item.fact.id && members.has(cause)) {
          indegree.set(item.fact.id, (indegree.get(item.fact.id) ?? 0) + 1);
          const out = outgoing.get(cause) ?? [];
          out.push(item.fact.id);
          outgoing.set(cause, out);
        }
      }
      if (outgoing.size) {
        const ready = group.filter((item) => !indegree.has(item.fact.id)).map((item) => item.fact.id).sort();
        const rank = new Map<string, number>();
        while (ready.length) {
          const id = ready.shift()!;
          rank.set(id, rank.size);
          for (const next of outgoing.get(id) ?? []) {
            const remaining = indegree.get(next)! - 1;
            if (remaining > 0) { indegree.set(next, remaining); continue; }
            indegree.delete(next);
            let slot = ready.findIndex((queued) => queued > next);
            if (slot === -1) slot = ready.length;
            ready.splice(slot, 0, next);
          }
        }
        // A cyclic component must not discard valid ranks in another session.
        // Leave only the unresolved remainder in deterministic id order.
        group.sort((a, b) => (rank.get(a.fact.id) ?? Infinity) - (rank.get(b.fact.id) ?? Infinity) || a.fact.id.localeCompare(b.fact.id));
        ordered.splice(start, group.length, ...group);
      }
    }
    start = end;
  }
  const flag = (f: WorkFact, reason: string) => {
    unattributed.total++;
    if (unattributed.sample.length < UNATTRIBUTED_SAMPLE_CAP) unattributed.sample.push({ actor: actorOf(f), reason, at: f.at });
  };

  // Native ids repeat, and a topological traversal is not episode membership:
  // a delayed/forked tool may still belong to an already completed turn. Resolve
  // same-scope cause/turn evidence before considering chronological continuity.
  const byId = new Map(ordered.map((item) => [item.fact.id, item]));
  const startsByTurn = new Map<string, typeof ordered>();
  const terminalsByTurn = new Map<string, typeof ordered>();
  const startsByScope = new Map<string, typeof ordered>();
  const turnKey = (f: WorkFact) => JSON.stringify([scopeOf(f), f.turnId]);
  for (const item of ordered) {
    const scope = scopeOf(item.fact);
    if (scope && item.fact.type.endsWith("turn.started")) {
      const scoped = startsByScope.get(scope) ?? [];
      scoped.push(item); startsByScope.set(scope, scoped);
      if (item.fact.turnId) {
        const key = turnKey(item.fact), starts = startsByTurn.get(key) ?? [];
        starts.push(item); startsByTurn.set(key, starts);
      }
    }
    if (scope && item.fact.type.endsWith("turn.completed") && item.fact.turnId) {
      const key = turnKey(item.fact), terminals = terminalsByTurn.get(key) ?? [];
      terminals.push(item); terminalsByTurn.set(key, terminals);
    }
  }
  // Retained cause forest: one parent per fact, kept only when the cause is
  // processed first (cycles and future or invalid parents drop out). Euler-tour
  // intervals answer "does a's retained chain cause b" by comparison; they prove
  // order, never purpose or ownership by itself.
  const position = new Map<string, number>();
  ordered.forEach((item, i) => position.set(item.fact.id, i));
  const parentOf = new Int32Array(ordered.length).fill(-1);
  const childrenOf: number[][] = ordered.map(() => []);
  ordered.forEach(({ fact }, i) => {
    const p = fact.causationId && fact.causationId !== fact.id ? position.get(fact.causationId) : undefined;
    if (p !== undefined && p < i) { parentOf[i] = p; childrenOf[p].push(i); }
  });
  const tin = new Int32Array(ordered.length), tout = new Int32Array(ordered.length);
  for (let root = 0, clock = 0; root < ordered.length; root++) {
    if (parentOf[root] !== -1) continue;
    const stack: Array<[number, number]> = [[root, 0]];
    tin[root] = clock++;
    while (stack.length) {
      const top = stack[stack.length - 1], kids = childrenOf[top[0]];
      if (top[1] < kids.length) { const next = kids[top[1]++]; tin[next] = clock++; stack.push([next, 0]); }
      else { tout[top[0]] = clock++; stack.pop(); }
    }
  }
  // Earliest retained same-scope ancestor inside one turn segment (the walk
  // stops at a start, and a fact caused by a terminal begins a new segment):
  // where this fact's retained episode evidence begins. A reused native turn
  // cannot place the fact in a turn that started after that point.
  const chainRoot = new Int32Array(ordered.length);
  ordered.forEach((item, i) => {
    const p = parentOf[i];
    chainRoot[i] = p !== -1 && scopeOf(ordered[p].fact) === scopeOf(item.fact) && !item.fact.type.endsWith("turn.started")
      && !ordered[p].fact.type.endsWith("turn.completed") ? chainRoot[p] : i;
  });
  type Run = { key?: string; uncertain?: "missing-cause" | "membership" };
  const runs = new Map<string, string>();
  const runEvidence = new Map<string, Run>();
  const resolvingRun = new Set<string>();
  const upperBound = (items: ReadonlyArray<{ ms: number }>, ms: number) => {
    let lo = 0, hi = items.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (items[mid].ms <= ms) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const lowerBound = (values: ArrayLike<number>, value: number) => {
    let lo = 0, hi = values.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (values[mid] < value) lo = mid + 1; else hi = mid; }
    return lo;
  };
  // Equal-instant start groups ordered by tour entry, built once per group, so
  // "which of these starts does this chain cause" is two binary searches.
  const instantGroups = new Map<typeof ordered, Map<number, { tins: Int32Array; members: Int32Array }>>();
  const instantGroup = (starts: typeof ordered, begin: number, end: number) => {
    let byArray = instantGroups.get(starts);
    if (!byArray) { byArray = new Map(); instantGroups.set(starts, byArray); }
    let group = byArray.get(begin);
    if (!group) {
      const members = Int32Array.from({ length: end - begin }, (_, k) => position.get(starts[begin + k].fact.id)!).sort((a, b) => tin[a] - tin[b]);
      group = { tins: members.map((m) => tin[m]), members };
      byArray.set(begin, group);
    }
    return group;
  };
  const latestRun = (starts: typeof ordered, ms: number, root?: number): Run => {
    let lo = upperBound(starts, ms);
    if (root !== undefined) {
      // A reused native turn id cannot place a fact in a turn its own retained
      // chain began before: only starts at or before the chain's first retained
      // fact qualify, and never a same-instant start that the chain itself causes
      // (coarse source times tie a terminal with the next turn it opens).
      const rootMs = ordered[root].ms, begin = upperBound(starts, rootMs - 1);
      lo = upperBound(starts, rootMs);
      if (lo > begin) {
        const { tins, members } = instantGroup(starts, begin, lo);
        const first = lowerBound(tins, tin[root] + 1), last = lowerBound(tins, tout[root]), uncaused = members.length - (last - first);
        if (last > first) {
          if (ms - rootMs > 2 * 60 * 60 * 1000) return {};
          if (uncaused > 1) return { uncertain: "membership" };
          if (uncaused === 1) return { key: `e:${ordered[members[first > 0 ? first - 1 : last]].fact.id}` };
          lo = begin;
        }
      }
    }
    const latest = starts[lo - 1];
    if (!latest || ms - latest.ms > 2 * 60 * 60 * 1000) return {};
    return lo > 1 && starts[lo - 2].ms === latest.ms ? { uncertain: "membership" } : { key: `e:${latest.fact.id}` };
  };
  const resolveRun = (f: WorkFact, ms: number, depth = 0): Run => {
    const cached = runEvidence.get(f.id); if (cached) return cached;
    if (f.type.endsWith("turn.started")) return { key: `e:${f.id}` };
    if (depth >= 128 || resolvingRun.has(f.id)) return { uncertain: "membership" };
    resolvingRun.add(f.id);
    let result: Run = {};
    const scope = scopeOf(f);
    const explicitTurn = scope && f.turnId ? latestRun(startsByTurn.get(turnKey(f)) ?? [], ms, chainRoot[position.get(f.id)!]) : {};
    const cause = f.causationId ? byId.get(f.causationId) : undefined;
    if (f.causationId && !cause) result = { uncertain: seen.has(f.causationId) ? "membership" : "missing-cause" };
    else if (cause && cause.ms > ms) result = { uncertain: "membership" };
    else if (cause && scope && scope === scopeOf(cause.fact)) result = resolveRun(cause.fact, cause.ms, depth + 1);
    // A reused native turn id does not override a precise cause to an older
    // episode. A contradictory explicit turn, however, cannot become its peer.
    if (result.key) {
      const root = byId.get(result.key.slice(2))?.fact;
      if (f.turnId && root?.turnId && f.turnId !== root.turnId) result = { uncertain: "membership" };
    } else if (explicitTurn.key) result = explicitTurn;
    else if (explicitTurn.uncertain) result = explicitTurn;
    resolvingRun.delete(f.id);
    runEvidence.set(f.id, result);
    return result;
  };
  for (const { fact: f, ms } of ordered) {
    const scope = scopeOf(f);
    if (!scope || f.type.includes(".session.")) continue;
    const run = resolveRun(f, ms);
    if (run.key) runs.set(f.id, run.key);
  }
  // Retain compatibility for producers with no cause scalar at all. Continuity
  // includes a terminal's source instant while its observed turn is still active;
  // a boundary at the same instant without an active turn is uncertain instead.
  // An explicit absent/invalid cause cannot borrow the active WORK episode.
  const startsAtTime = new Map<string, number>();
  const closesAt = new Map<string, number>();
  const closesAtTime = new Set<string>();
  for (const { fact: f, ms } of ordered) {
    if (f.type.endsWith("turn.started")) {
      const key = JSON.stringify([scopeOf(f), ms]); startsAtTime.set(key, (startsAtTime.get(key) ?? 0) + 1);
    }
    const run = runs.get(f.id);
    if (run && f.type.endsWith("turn.completed")) {
      closesAt.set(run, Math.min(closesAt.get(run) ?? Infinity, ms));
      closesAtTime.add(JSON.stringify([scopeOf(f), ms]));
    }
  }
  const activeRuns = new Map<string, string>();
  const continuityRuns = new Set<string>();
  for (const { fact: f, ms } of ordered) {
    const scope = scopeOf(f);
    if (!scope) continue;
    if (f.type.includes(".session.")) { activeRuns.delete(scope); continue; }
    const own = runs.get(f.id);
    if (f.type.endsWith("turn.started")) activeRuns.set(scope, `e:${f.id}`);
    else if (!f.causationId && !own && !runEvidence.get(f.id)?.uncertain && !f.turnId) {
      const active = activeRuns.get(scope), start = active ? byId.get(active.slice(2)) : undefined;
      const instant = JSON.stringify([scope, ms]);
      if ((startsAtTime.get(instant) ?? 0) > 1) runEvidence.set(f.id, { uncertain: "membership" });
      else if (active && start && ms - start.ms <= 2 * 60 * 60 * 1000 && ms <= (closesAt.get(active) ?? Infinity)) {
        runs.set(f.id, active); continuityRuns.add(f.id);
      } else if (closesAtTime.has(instant)) runEvidence.set(f.id, { uncertain: "membership" });
    }
    if (f.type.endsWith("turn.completed") && runs.get(f.id) === activeRuns.get(scope)) activeRuns.delete(scope);
  }
  const exactKeys = (f: WorkFact, includeContinuity = true): string[] => {
    const run = includeContinuity || !continuityRuns.has(f.id) ? runs.get(f.id) : undefined, scope = scopeOf(f);
    return [
      invocationKey(f), f.commandId ? `i:${f.commandId}` : undefined,
      run && scope ? JSON.stringify(["run", scope, run]) : undefined,
      run && scope && f.toolId ? JSON.stringify(["tool", scope, run, f.toolId]) : undefined
    ].filter((key): key is string => !!key);
  };

  // Purpose is separate from project ownership. Known run peers share purpose;
  // explicit invocation/parent/cause edges retain cross-session causality.
  const graph = new Map<string, Set<string>>();
  const masks = new Map<string, number>();
  const ROUTINE = 1, WORK = 2, SCHEDULED = 4, SILENT = 8;
  const edge = (a: string, b: string) => {
    const next = graph.get(a) ?? new Set<string>(); next.add(b); graph.set(a, next);
  };
  const peer = (a: string, b: string) => { edge(a, b); edge(b, a); };
  const childStarts = new Map<string, Array<{ id: string; ms: number }>>();
  for (const { fact: f, ms } of ordered) {
    const node = `e:${f.id}`;
    for (const key of exactKeys(f, false)) peer(node, key);
    if (f.parentInvocationId) edge(`i:${f.parentInvocationId}`, node);
    const cause = f.causationId ? byId.get(f.causationId) : undefined;
    // Native hook cause chains follow session order, not purpose. A known new
    // turn cuts that continuity; independently proven invocation edges remain.
    const followsPriorTurn = f.type.endsWith("turn.started") && cause && scopeOf(f) === scopeOf(cause.fact) && runs.get(f.id) !== runs.get(cause.fact.id);
    const uncertainRun = runEvidence.get(f.id)?.uncertain;
    if (cause && cause.ms <= ms && !followsPriorTurn && !uncertainRun) edge(`e:${cause.fact.id}`, node);
    masks.set(node, (f.routine ? ROUTINE : 0) | (f.workPurpose ? WORK : 0) | (f.scheduled ? SCHEDULED : 0) | (f.noReply ? SILENT : 0));
    if (f.type.endsWith("invocation.started") && f.childSessionId && f.invocationId === f.childSessionId) {
      const starts = childStarts.get(f.childSessionId) ?? []; starts.push({ id: f.id, ms }); childStarts.set(f.childSessionId, starts);
    }
  }
  // Hermes subagent_start explicitly names the child session. Its first run
  // inherits the parent's purpose even though child tools use a new correlation
  // id as invocation_id. A later turn in that reused session is not a child run.
  const childEnded = new Set<string>();
  for (const { fact: f, ms } of ordered) {
    const starts = (f.nativeSessionId ? childStarts.get(f.nativeSessionId) : undefined) ?? (f.correlationId ? childStarts.get(f.correlationId) : undefined);
    let start: { id: string; ms: number } | undefined;
    for (let i = (starts?.length ?? 0) - 1; i >= 0; i--) if (starts![i].ms <= ms) { start = starts![i]; break; }
    if (!start || childEnded.has(start.id) || ms - start.ms > 2 * 60 * 60 * 1000) continue;
    edge(`e:${start.id}`, `e:${f.id}`);
    if (f.type.endsWith("turn.completed") || f.type.endsWith("session.ended")) childEnded.add(start.id);
  }
  const propagatePurpose = (proven?: ReadonlyMap<string, number>) => {
    const queue = [...masks.entries()].filter(([, mask]) => mask !== 0);
    for (let i = 0; i < queue.length; i++) {
      const [key] = queue[i], mask = masks.get(key)!;
      for (const next of graph.get(key) ?? []) {
        if (proven?.get(next)) continue;
        const prior = masks.get(next) ?? 0, combined = prior | mask;
        if (prior !== combined) { masks.set(next, combined); queue.push([next, combined]); }
      }
    }
  };
  // Resolve exact invocation/command/turn/cause evidence before compatibility
  // continuity. Freeze that result before adding any approximate edges: traversal
  // order must not let one inferred peer overwrite an independent exact purpose.
  propagatePurpose();
  const exactMasks = new Map(masks);
  for (const { fact: f } of ordered) {
    if (!continuityRuns.has(f.id)) continue;
    const node = `e:${f.id}`, scope = scopeOf(f), run = runs.get(f.id);
    // Independent exact ids without purpose stay unknown rather than borrowing
    // another run. Explicit child starts retain their separate parent inheritance.
    const independentKey = (invocationKey(f) || f.commandId) && !f.childSessionId;
    if (exactMasks.get(node) || independentKey) {
      runs.delete(f.id);
      if (!exactMasks.get(node)) runEvidence.set(f.id, { uncertain: "membership" });
      continue;
    }
    // An unproven peer may inherit from its observed episode, never feed purpose
    // backwards into that episode or merge it with another exact work component.
    if (scope && run) edge(JSON.stringify(["run", scope, run]), node);
  }
  propagatePurpose(exactMasks);
  const negativeContext = (mask: number) => !!((mask & ROUTINE) || (!(mask & WORK) && (mask & (SCHEDULED | SILENT))));
  // Orphan negative context. Partial retention can lose a turn's start (lost
  // event, or before the window), and production tools carry no decoded turn id
  // (Hermes keeps it only in payload.extra). The orphan rescue below must still
  // honour the routine, scheduled or silent evidence that survives. One bounded
  // check, three evidence tiers, strongest first. Each only withholds promotion
  // (unknown, never routine) and adds no run, ownership or purpose edge.
  //  1. Causal proof: a retained same-scope causal descendant inside the
  //     orphan's own turn (the walk never enters a caused turn.started and never
  //     continues past a turn.completed). Source chronology, interposed neutral
  //     terminals, reused native ids and same-instant ties cannot mask it.
  //  2. When no descendant terminal proves how the orphan's turn closed, the
  //     closing terminal by chronology: the explicit native turn's terminals, or
  //     for a fact without a decoded turn the first same-scope terminal instant.
  //     A newer observed start cuts a terminal that it strictly precedes; at the
  //     same instant it cuts only a terminal that it provably caused.
  //  3. The newest observed start before the orphan (bounded start context).
  // All three use the same two-hour run bound and run in O(log n) per orphan
  // over indexes built once in O(n log n).
  const HOUR2 = 2 * 60 * 60 * 1000;
  const scopeAt = ordered.map((item) => scopeOf(item.fact));
  const kindAt = ordered.map((item) => item.fact.type.endsWith("turn.started") ? 1 : item.fact.type.endsWith("turn.completed") ? 2 : 0);
  const negativeAt = ordered.map((item) => negativeContext(exactMasks.get(`e:${item.fact.id}`) ?? 0));
  // Nearest same-scope causal ancestor that is a turn start, within one turn
  // segment: the turn a fact provably belongs to.
  const causalStart = new Int32Array(ordered.length).fill(-1);
  for (let i = 0; i < ordered.length; i++) {
    const p = parentOf[i];
    causalStart[i] = kindAt[i] === 1 ? i : p !== -1 && scopeAt[i] && scopeAt[p] === scopeAt[i] && kindAt[p] !== 2 ? causalStart[p] : -1;
  }
  // Earliest negative / terminal descendant inside the same turn, by reverse DP over the forest.
  const negativeBelow = new Float64Array(ordered.length).fill(Infinity), terminalBelow = new Float64Array(ordered.length).fill(Infinity);
  for (let i = ordered.length - 1; i >= 0; i--) {
    if (kindAt[i] === 2 || !scopeAt[i]) continue;
    for (const c of childrenOf[i]) {
      if (scopeAt[c] !== scopeAt[i] || kindAt[c] === 1) continue;
      const ms = ordered[c].ms;
      negativeBelow[i] = Math.min(negativeBelow[i], negativeAt[c] ? ms : Infinity, negativeBelow[c]);
      terminalBelow[i] = Math.min(terminalBelow[i], kindAt[c] === 2 ? ms : Infinity, terminalBelow[c]);
    }
  }
  // Negative terminals at one instant: whether one has no start evidence, and
  // the sorted observed starts of the others (the causal ancestor start, else
  // the start their run resolved to).
  type Closing = { ms: number; unproven: boolean; starts: number[] };
  const closingAt = (closing: Closing, i: number) => {
    if (!negativeAt[i]) return;
    const run = runs.get(ordered[i].fact.id);
    if (causalStart[i] !== -1) closing.starts.push(ordered[causalStart[i]].ms);
    else if (run) closing.starts.push(byId.get(run.slice(2))!.ms);
    else closing.unproven = true;
  };
  // A negative closing terminal is the orphan's context unless its turn
  // started outside [floor, orphan]: earlier is a superseded turn, later is a
  // newer turn.
  const closesOrphan = (at: Closing, floor: number, ms: number) => {
    if (at.unproven) return true;
    const k = lowerBound(at.starts, floor);
    return k < at.starts.length && at.starts[k] <= ms;
  };
  // Explicit native turn: prefix counts of negative terminals, plus the
  // negative terminals per instant for the reuse boundary.
  const turnContext = new Map<string, { items: typeof ordered; negative: number[]; boundary: Map<number, Closing> }>();
  for (const [key, items] of terminalsByTurn) {
    const negative = [0], boundary = new Map<number, Closing>();
    for (const { fact, ms } of items) {
      const i = position.get(fact.id)!;
      negative.push(negative.at(-1)! + Number(negativeAt[i]));
      if (!negativeAt[i]) continue;
      const at = boundary.get(ms) ?? { ms, unproven: false, starts: [] };
      closingAt(at, i); boundary.set(ms, at);
    }
    for (const at of boundary.values()) at.starts.sort((a, b) => a - b);
    turnContext.set(key, { items, negative, boundary });
  }
  const turnClosingVeto = (f: WorkFact, ms: number) => {
    const key = turnKey(f), context = turnContext.get(key);
    if (!context) return false;
    const starts = startsByTurn.get(key) ?? [], split = upperBound(starts, ms), next = starts[split];
    const from = Math.max(ms - HOUR2, starts[split - 1]?.ms ?? -Infinity);
    const to = Math.min(ms + HOUR2, next ? next.ms - 1 : Infinity);
    const lo = upperBound(context.items, from - 1), hi = upperBound(context.items, to);
    if (context.negative[hi] > context.negative[lo]) return true;
    // A reuse start at the same instant as a terminal cuts only a terminal it opened.
    const at = next && next.ms <= ms + HOUR2 ? context.boundary.get(next.ms) : undefined;
    return !!at && closesOrphan(at, from, ms);
  };
  // No decoded turn: per scope, every terminal instant (neutral ones too, so
  // the first instant after an orphan is its chronological closing).
  const closingByScope = new Map<string, Closing[]>();
  for (let i = 0; i < ordered.length; i++) {
    const scope = scopeAt[i];
    if (!scope || kindAt[i] !== 2) continue;
    const ms = ordered[i].ms, closing = closingByScope.get(scope) ?? [];
    let last = closing.at(-1);
    if (!last || last.ms !== ms) { last = { ms, unproven: false, starts: [] }; closing.push(last); }
    closingByScope.set(scope, closing);
    closingAt(last, i);
  }
  for (const closing of closingByScope.values()) for (const at of closing) at.starts.sort((a, b) => a - b);
  const scopeClosingVeto = (f: WorkFact, ms: number) => {
    const scope = scopeOf(f), closing = scope ? closingByScope.get(scope) : undefined;
    if (!scope || !closing) return false;
    const terminal = closing[upperBound(closing, ms - 1)];
    if (!terminal || terminal.ms - ms > HOUR2) return false;
    // A newer observed start strictly before the closing instant opened another turn.
    const starts = startsByScope.get(scope) ?? [], split = upperBound(starts, ms), next = starts[split];
    if (next && next.ms < terminal.ms) return false;
    return closesOrphan(terminal, starts[split - 1]?.ms ?? -Infinity, ms);
  };
  const orphanContextVeto = (f: WorkFact, i: number, ms: number) => {
    if (negativeBelow[i] - ms <= HOUR2) return true;
    if (terminalBelow[i] - ms <= HOUR2 || f.type.endsWith("turn.started")) return false;
    return f.turnId ? turnClosingVeto(f, ms) : scopeClosingVeto(f, ms);
  };
  const purposes = new Map<string, "routine" | "unknown" | "work">();
  const purpose = (f: WorkFact): "routine" | "unknown" | "work" => {
    const known = purposes.get(f.id); if (known) return known;
    const verdict = purposeOf(f); purposes.set(f.id, verdict); return verdict;
  };
  const purposeOf = (f: WorkFact): "routine" | "unknown" | "work" => {
    const mask = masks.get(`e:${f.id}`) ?? 0;
    if ((mask & ROUTINE) || (!(mask & WORK) && (mask & SCHEDULED) && (mask & SILENT))) return "routine";
    if (!(mask & WORK) && (mask & (SCHEDULED | SILENT))) return "unknown";
    const cause = f.causationId ? byId.get(f.causationId) : undefined;
    const externalCause = !!f.causationId && !seen.has(f.causationId);
    const uncertainty = runEvidence.get(f.id)?.uncertain;
    if (!(mask & WORK) && (uncertainty ||
        (f.causationId && (!cause || cause.ms > Date.parse(f.at!)) && !runs.has(f.id)))) {
      // Only absence from the retained input can be external: byId omits
      // rejected future/invalid facts as well. Identity proves where, not why.
      const d = direct.get(f.id);
      if (!externalCause || uncertainty === "membership" || !d?.id || d.error) return "unknown";
      if (orphanContextVeto(f, position.get(f.id)!, Date.parse(f.at!))) return "unknown";
      // An orphan cannot prove independence from a nearby same-scope episode.
      // Use its bounded context only as a veto, never as a run/ownership edge
      // or as purpose propagated back into an independently proven invocation.
      const scope = scopeOf(f), ms = Date.parse(f.at!);
      const nearby = scope && !f.type.endsWith("turn.started") ? latestRun(startsByScope.get(scope) ?? [], ms, position.get(f.id)!) : {};
      if (nearby.uncertain) return "unknown";
      if (nearby.key) {
        const context = masks.get(nearby.key) ?? 0;
        if ((context & ROUTINE) || (!(context & WORK) && (context & (SCHEDULED | SILENT)))) return "unknown";
      }
    }
    return "work";
  };

  type Anchor = { id?: string; basis?: AttributedFact["basis"]; error?: string; cwd?: string };
  const direct = new Map<string, Anchor>();
  const placements = new Map<string, { id?: string; error?: string }>(), paths = new Map<string, string>();
  for (const { fact: f } of ordered) {
    let cwd = f.cwd === undefined ? undefined : paths.get(f.cwd);
    if (f.cwd !== undefined && cwd === undefined) { cwd = canonicalPath(f.cwd); paths.set(f.cwd, cwd); }
    let id: string | undefined, basis: AttributedFact["basis"] | undefined, error: string | undefined;
    if (cwd !== undefined) {
      let placement = placements.get(cwd);
      if (!placement) {
        const containing = placed.filter((p) => cwd === p.path || cwd.startsWith(`${p.path}/`));
        const deepest = containing.length ? Math.max(...containing.map((p) => p.path.length)) : 0;
        const winners = containing.filter((p) => p.path.length === deepest);
        placement = !winners.length ? { error: "working directory is outside every registered repository" }
          : winners.length !== 1 ? { error: "ambiguous repository containment" } : { id: winners[0].id };
        placements.set(cwd, placement);
      }
      if (placement.error) error = placement.error;
      else { id = placement.id; basis = "path"; }
    }
    if (f.projectId !== undefined) {
      const matches = projects.filter((p) => p.id === f.projectId);
      if (matches.length !== 1) error = "unknown or ambiguous canonical project identity";
      else if (id && id !== f.projectId) error = "contradictory canonical identity and repository path";
      else if (!error) { id = f.projectId; basis = basis ?? "canonical"; }
    }
    if (f.identityConflict) error = "contradictory canonical project identities";
    direct.set(f.id, { id: error ? undefined : id, basis, error, cwd });
  }

  // Immutable per-fact anchors plus timestamped key histories. Prefixes retain
  // at most two owners (ambiguity) and a failed-anchor bit. Equal-time direct
  // context supports the gateway's turn-before-invocation quartet; later repo
  // changes cannot rewrite an earlier fact or its precise event cause.
  type Owners = { ids: string[]; blocked: boolean };
  const merge = (a: Owners, b: Owners): Owners => ({ ids: [...new Set([...a.ids, ...b.ids])].slice(0, 2), blocked: a.blocked || b.blocked });
  const empty = (): Owners => ({ ids: [], blocked: false });
  const histories = new Map<string, Array<Owners & { ms: number }>>();
  for (const { fact: f, ms } of ordered) {
    const d = direct.get(f.id)!;
    if ((!d.id && !d.error) || purpose(f) !== "work") continue;
    for (const key of exactKeys(f)) {
      const history = histories.get(key) ?? [];
      const state = merge(history.at(-1) ?? empty(), { ids: d.id ? [d.id] : [], blocked: !!d.error });
      history.push({ ...state, ms }); histories.set(key, history);
    }
  }
  const atTime = (key: string, ms: number): Owners => {
    const h = histories.get(key) ?? [];
    let lo = 0, hi = h.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (h[mid].ms <= ms) lo = mid + 1; else hi = mid; }
    return lo ? h[lo - 1] : empty();
  };
  const resolved = new Map<string, Anchor>();
  const derived = new Map<string, Owners>();
  const sessionOwner = new Map<string, { id: string; at: number }>();
  const resolving = new Set<string>();
  const resolve = (f: WorkFact, ms: number, depth = 0): Anchor => {
    const cached = resolved.get(f.id); if (cached) return cached;
    if (depth >= 128) return { error: "causal chain exceeds bounded evidence depth" };
    const d = direct.get(f.id)!;
    if (d.id || d.error) return d;
    if (resolving.has(f.id)) return { error: "cyclic causal anchors" };
    resolving.add(f.id);
    let result: Anchor | undefined;
    const cause = f.causationId ? byId.get(f.causationId) : undefined;
    if (cause && cause.ms <= ms && purpose(cause.fact) === "work") {
      const anchor = resolve(cause.fact, cause.ms, depth + 1);
      if (anchor.id) result = { id: anchor.id, basis: "causal" };
      else result = { error: anchor.error ?? "no verified path and no causal session join" };
    }
    if (!result) {
      const keys = [...exactKeys(f), ...(f.parentInvocationId ? [`i:${f.parentInvocationId}`] : [])];
      let owners = empty();
      for (const key of keys) owners = merge(owners, merge(atTime(key, ms), derived.get(key) ?? empty()));
      if (owners.blocked) result = { error: "causal anchor has unknown or contradictory evidence" };
      else if (owners.ids.length > 1) result = { error: "ambiguous causal anchors" };
      else if (owners.ids.length === 1) result = { id: owners.ids[0], basis: "causal" };
    }
    resolving.delete(f.id);
    return result ?? {};
  };
  for (const { fact: f, ms } of ordered) {
    const d = direct.get(f.id)!, session = sessionOf(f);
    if ((f.type.endsWith("session.started") || f.type.endsWith("session.ended")) && session) sessionOwner.delete(session);
    if (f.type.endsWith("session.ended")) continue;
    if (purpose(f) !== "work") {
      if (purpose(f) === "routine") ignoredRoutine++; else unknownPurpose++;
      if (session) sessionOwner.delete(session);
      continue;
    }
    let anchor = resolve(f, ms);
    const explicit = !!(f.invocationId || f.parentInvocationId || f.causationId || f.commandId || f.turnId || f.toolId);
    const prior = session ? sessionOwner.get(session) : undefined;
    if (!anchor.id && !anchor.error && !explicit && prior && ms - prior.at <= 2 * 60 * 60 * 1000) anchor = { id: prior.id, basis: "causal" };
    resolved.set(f.id, anchor);
    if (!anchor.id || !anchor.basis) {
      if (session) sessionOwner.delete(session);
      flag(f, anchor.error ?? "no verified path and no causal session join"); continue;
    }
    const { id, basis } = anchor;
    if (!d.id) for (const key of exactKeys(f)) derived.set(key, merge(derived.get(key) ?? empty(), { ids: [id], blocked: false }));
    if (session && d.id) sessionOwner.set(session, { id, at: ms });
    if (f.type.includes(".session.") || ms < fromMs) continue;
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
  /** Rows the work reader held for this snapshot and its answer time in ms (HOLOC-81). */
  reader?: { heldRows: number; materializedRows?: number; ms: number };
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
  /** When `workCapped`, each shown fact stands for its slice: `represents` gives that slice's exact totals. */
  work: Array<Omit<AttributedFact, "atMs"> & { represents?: { facts: number; failed: number } }>;
  workCapped: boolean;
  /** Exact per-slice totals of the window (HOLOC-81), also when `work` is a sample. */
  buckets: TimelineBucket[];
  metadata: Array<{ at: string; kind: "crank-check" | "crank-open"; detail: string }>;
  actors: Array<{ actor: string; facts: number; lastAt: string }>;
  coverage: TimelineCoverage;
};

export const TIMELINE_WORK_CAP = 500;
const TIMELINE_METADATA_CAP = 200;
const WORK_LINK_CAP = 100;

/** Per-slice totals of a window (non-empty slices only). */
export type TimelineBucket = { at: string; facts: number; failed: number };
export type TimelineActor = { actor: string; facts: number; lastAtMs: number };
export type TimelineSelection = { facts: AttributedFact[]; total: number; buckets: TimelineBucket[]; actors: TimelineActor[] };

/** The facts a window shows. Up to the cap, every fact. Past it, one fact per
 * slice of the axis (an explicit failure first, else the newest), so a busy 3d
 * window keeps its shape across the whole axis instead of collapsing into the
 * newest few minutes (HOLOC-81). Slices are fixed multiples of the slice span
 * since the epoch, so a refresh keeps each fact in the same slice and keeps
 * showing the same one; a window touches at most TIMELINE_WORK_CAP of them.
 * `total`, `buckets` and `actors` are exact over every in-window fact whether
 * or not the facts were sampled. */
export function selectTimelineFacts(facts: AttributedFact[], window: TimelineWindow, nowMs: number): TimelineSelection {
  const fromMs = nowMs - TIMELINE_WINDOW_MS[window];
  const span = TIMELINE_WINDOW_MS[window] / (TIMELINE_WORK_CAP - 1);
  const inWindow = facts.filter((f) => f.atMs >= fromMs && f.atMs <= nowMs)
    .sort((a, b) => a.atMs - b.atMs);
  const slices = new Map<number, { kept: AttributedFact; facts: number; failed: number }>();
  const actors = new Map<string, TimelineActor>();
  for (const f of inWindow) {
    const actor = actors.get(f.actor) ?? { actor: f.actor, facts: 0, lastAtMs: 0 };
    actor.facts++; actor.lastAtMs = Math.max(actor.lastAtMs, f.atMs); actors.set(f.actor, actor);
    const index = Math.floor(f.atMs / span);
    const slice = slices.get(index);
    if (!slice) { slices.set(index, { kept: f, facts: 1, failed: f.outcome === "failed" ? 1 : 0 }); continue; }
    slice.facts++;
    if (f.outcome === "failed") slice.failed++;
    if (f.outcome === "failed" || slice.kept.outcome !== "failed") slice.kept = f;
  }
  const ordered = [...slices.entries()].sort(([a], [b]) => a - b);
  const buckets = ordered.map(([index, slice]) => ({ at: new Date(Math.max(fromMs, Math.ceil(index * span))).toISOString(), facts: slice.facts, failed: slice.failed }));
  const actorList = [...actors.values()].sort((a, b) => b.lastAtMs - a.lastAtMs || a.actor.localeCompare(b.actor));
  if (inWindow.length <= TIMELINE_WORK_CAP) return { facts: inWindow, total: inWindow.length, buckets, actors: actorList };
  return { facts: ordered.map(([, slice]) => slice.kept), total: inWindow.length, buckets, actors: actorList };
}

/** One project's work, reduced to what the list and the timelines read. */
export type ProjectWork = {
  facts: number;
  lastWorkAtMs: number;
  bases: AttributedFact["basis"][];
  windows: Record<TimelineWindow, TimelineSelection>;
  /** Board task ids in first-seen order (at most WORK_LINK_CAP), each with its latest task key. */
  links: Array<{ taskId: string; taskKey?: string }>;
};
export type WorkSummary = Omit<AttributionResult, "byProject"> & { byProject: Map<string, ProjectWork> };

/** Attribution reduced per project, so a full 3-day result crosses a thread
 * boundary as a few thousand facts instead of every attributed one. */
export function summarizeWork(result: AttributionResult, nowMs: number): WorkSummary {
  const byProject = new Map<string, ProjectWork>();
  for (const [id, work] of result.byProject) {
    const links = new Map<string, string | undefined>();
    for (const f of work.facts) {
      if (!f.taskId || !/^[a-f0-9-]{36}$/.test(f.taskId)) continue;
      if (links.has(f.taskId) || links.size < WORK_LINK_CAP) links.set(f.taskId, f.taskKey);
    }
    byProject.set(id, {
      facts: work.facts.length, lastWorkAtMs: work.lastWorkAtMs, bases: [...work.bases],
      windows: Object.fromEntries(TIMELINE_WINDOWS.map((w) => [w, selectTimelineFacts(work.facts, w, nowMs)])) as ProjectWork["windows"],
      links: [...links].map(([taskId, taskKey]) => ({ taskId, ...(taskKey ? { taskKey } : {}) }))
    });
  }
  const { byProject: _all, ...counts } = result;
  return { ...counts, byProject };
}

/** Fold independent causal components without retaining their raw detail. The
 * counts, actors and axis slices are exact; only marker detail is sampled. */
export function workSummaryAccumulator(nowMs: number) {
  const counts: Omit<WorkSummary, "byProject"> = { duplicates: 0, rejectedInvalidTime: 0, rejectedFutureTime: 0, ignoredRoutine: 0, unknownPurpose: 0, unattributed: { total: 0, sample: [] } };
  type Slice = { kept: AttributedFact; facts: number; failed: number };
  const projects = new Map<string, { facts: number; last: number; bases: Set<AttributedFact["basis"]>; links: Map<string, { first: number; last: number; key?: string }>; windows: Record<TimelineWindow, { total: number; detail: AttributedFact[]; slices: Map<number, Slice>; actors: Map<string, TimelineActor> }> }>();
  return {
    add(result: AttributionResult) {
      for (const key of ["duplicates", "rejectedInvalidTime", "rejectedFutureTime", "ignoredRoutine", "unknownPurpose"] as const) counts[key] += result[key];
      counts.unattributed.total += result.unattributed.total;
      counts.unattributed.sample.push(...result.unattributed.sample.slice(0, UNATTRIBUTED_SAMPLE_CAP - counts.unattributed.sample.length));
      for (const [id, work] of result.byProject) {
        let p = projects.get(id);
        if (!p) {
          p = { facts: 0, last: 0, bases: new Set(), links: new Map(), windows: Object.fromEntries(TIMELINE_WINDOWS.map(w => [w, { total: 0, detail: [], slices: new Map(), actors: new Map() }])) as unknown as Record<TimelineWindow, { total: number; detail: AttributedFact[]; slices: Map<number, Slice>; actors: Map<string, TimelineActor> }> };
          projects.set(id, p);
        }
        p.facts += work.facts.length; p.last = Math.max(p.last, work.lastWorkAtMs);
        for (const basis of work.bases) p.bases.add(basis);
        for (const f of work.facts) {
          if (f.taskId && /^[a-f0-9-]{36}$/.test(f.taskId)) {
            const link = p.links.get(f.taskId);
            if (link) { link.first = Math.min(link.first, f.atMs); if (f.atMs >= link.last) { link.last = f.atMs; link.key = f.taskKey; } }
            else if (p.links.size < WORK_LINK_CAP || f.atMs < Math.max(...[...p.links.values()].map(l => l.first))) {
              p.links.set(f.taskId, { first: f.atMs, last: f.atMs, key: f.taskKey });
              if (p.links.size > WORK_LINK_CAP) p.links.delete([...p.links].sort((a, b) => b[1].first - a[1].first || b[0].localeCompare(a[0]))[0][0]);
            }
          }
          for (const w of TIMELINE_WINDOWS) {
            if (f.atMs < nowMs - TIMELINE_WINDOW_MS[w] || f.atMs > nowMs) continue;
            const s = p.windows[w]; s.total++;
            if (s.total <= TIMELINE_WORK_CAP) s.detail.push(f); else s.detail = [];
            const a = s.actors.get(f.actor) ?? { actor: f.actor, facts: 0, lastAtMs: 0 };
            a.facts++; a.lastAtMs = Math.max(a.lastAtMs, f.atMs); s.actors.set(f.actor, a);
            const index = Math.floor(f.atMs / (TIMELINE_WINDOW_MS[w] / (TIMELINE_WORK_CAP - 1)));
            const slice = s.slices.get(index);
            if (!slice) s.slices.set(index, { kept: f, facts: 1, failed: Number(f.outcome === "failed") });
            else {
              slice.facts++; slice.failed += Number(f.outcome === "failed");
              // Stable across component/batch traversal; explicit failures win.
              if ((f.outcome === "failed" && slice.kept.outcome !== "failed") ||
                  ((f.outcome === "failed") === (slice.kept.outcome === "failed") && (f.atMs > slice.kept.atMs || (f.atMs === slice.kept.atMs && f.id > slice.kept.id)))) slice.kept = f;
            }
          }
        }
      }
    },
    finish(): WorkSummary {
      const byProject = new Map<string, ProjectWork>();
      for (const [id, p] of projects) byProject.set(id, {
        facts: p.facts, lastWorkAtMs: p.last, bases: [...p.bases].sort(),
        links: [...p.links].sort((a, b) => a[1].first - b[1].first || a[0].localeCompare(b[0])).map(([taskId, l]) => ({ taskId, ...(l.key ? { taskKey: l.key } : {}) })),
        windows: Object.fromEntries(TIMELINE_WINDOWS.map(w => {
          const s = p.windows[w], ordered = [...s.slices].sort(([a], [b]) => a - b);
          const span = TIMELINE_WINDOW_MS[w] / (TIMELINE_WORK_CAP - 1);
          return [w, { total: s.total, facts: s.total <= TIMELINE_WORK_CAP ? s.detail.sort((a, b) => a.atMs - b.atMs) : ordered.map(([, b]) => b.kept),
            buckets: ordered.map(([index, b]) => ({ at: new Date(Math.max(nowMs - TIMELINE_WINDOW_MS[w], Math.ceil(index * span))).toISOString(), facts: b.facts, failed: b.failed })),
            actors: [...s.actors.values()].sort((a, b) => b.lastAtMs - a.lastAtMs || a.actor.localeCompare(b.actor)) }];
        })) as ProjectWork["windows"]
      });
      return { ...counts, byProject };
    }
  };
}

export function buildProjectTimeline(input: {
  project: ProjectRecord;
  boardUrl?: string;
  /** Every attributed fact of the project, or its summary (`work`) when attribution ran elsewhere. */
  facts?: AttributedFact[];
  work?: Pick<ProjectWork, "lastWorkAtMs" | "windows">;
  crank: CrankPresence | undefined;
  coverage: TimelineCoverage;
  window: TimelineWindow;
  nowMs: number;
}): ProjectTimeline {
  const { window, nowMs } = input;
  const fromMs = nowMs - TIMELINE_WINDOW_MS[window];
  const selection = input.work?.windows[window] ?? selectTimelineFacts(input.facts ?? [], window, nowMs);
  const workCapped = selection.total > selection.facts.length;
  const work = selection.facts.map((f, i) => ({
    id: f.id,
    at: f.at,
    type: f.type,
    kind: f.kind,
    outcome: f.outcome,
    actor: f.actor,
    basis: f.basis,
    ...(f.taskKey ? { taskKey: f.taskKey } : {}),
    ...(f.taskId ? { taskId: f.taskId } : {}),
    ...(workCapped ? { represents: { facts: selection.buckets[i].facts, failed: selection.buckets[i].failed } } : {})
  }));
  const metadata: ProjectTimeline["metadata"] = [];
  if (input.crank?.open && input.crank.observedAt) {
    metadata.push({ at: input.crank.observedAt, kind: "crank-open", detail: `${input.crank.bindings} open Crank binding(s) at inventory observation` });
    if (input.crank.lastCheckAt) {
      metadata.push({ at: input.crank.lastCheckAt, kind: "crank-check", detail: "last scheduled Crank check" });
    }
  }
  metadata.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const lastWorkAtMs = input.work ? input.work.lastWorkAtMs : (input.facts ?? []).reduce((max, f) => Math.max(max, f.atMs), 0);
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
    buckets: selection.buckets,
    metadata: metadata.filter((m) => { const t = validFactTime(m.at, nowMs); return "ms" in t && t.ms >= fromMs; }).slice(0, TIMELINE_METADATA_CAP),
    actors: selection.actors.map((a) => ({ actor: a.actor, facts: a.facts, lastAt: new Date(a.lastAtMs).toISOString() })),
    coverage: input.coverage
  };
}
