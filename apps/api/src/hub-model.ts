// Pure model behind the hub's Agents and Projects views. All IO lives in hub.ts;
// everything here takes plain inputs so the joins can be tested without a fleet.
//
// The join that matters most is agent -> pjangler project. No registry row stores
// a pjangler project_id, so an agent resolves to a project the way Flume's roster
// and pjangler's identity check do: project_path == repo_path first, then
// repo == project_id (case-insensitive), then the Plane board id. Anything else is
// reported as "no project record" rather than guessed.

import type { AgentActivity, OpenSubagent } from "./agent-activity.js";
import { WORKING_WINDOW_MS, type DeckardState } from "./deckard-state.js";

// The signal vocabulary is Deckard's (docs/visual-language.md): you = amber (hitl), broken = red (error),
// working = green pulse (active), cleared = solid green check (done), quiet = dark (idle). `stuck` is the
// ASM sweeper's wedged verdict, which nothing produces reliably today, and `unknown` is "never observed".
export type Signal = "you" | "broken" | "stuck" | "working" | "quiet" | "cleared" | "unknown";

export type RegistryRow = {
  agentId: string;
  displayName: string;
  role: string;
  repo: string;
  projectPath: string;
  boardId?: string;
  boardIdentifier?: string;
  reportsTo?: string;
  gatewayUnit?: string;
  provisionedAt?: string;
  /** Registry-declared memo capability, using memo_common.registry_route's rule. */
  memoRoutable?: boolean;
  /** Declared by the project manifest but missing from the Hermes registry. */
  declared?: boolean;
};

// Same declarative capability as services/inbox-watcher/memo_common.py:registry_route.
// Never infer routability from a running gateway, profile directory, or work evidence.
export function registryMemoRoutable(agentId: string, cfg: Record<string, unknown>): boolean {
  const bb = cfg.bloodbank;
  if (!bb || typeof bb !== "object" || Array.isArray(bb)) return false;
  const route = bb as Record<string, unknown>;
  return typeof cfg.profile_name === "string" && !!cfg.profile_name.trim() &&
    (route.enabled === undefined || route.enabled === true) &&
    route.gateway_scope === "fleet" && route.target_agent_id === agentId;
}

export type ProjectRecord = {
  id: string;
  name: string;
  repoPath: string;
  /** Agents the project manifest declares, whether or not the Hermes registry has a row for them. */
  agents?: Array<{ id: string; role?: string; roleDir?: string }>;
  board?: string;
  boardId?: string;
  workspace?: string;
  indexed: boolean;
  /** Registered domains that list this project, resolved against the registry's `domains` map. */
  domains?: ProjectDomain[];
};

/** A registered pjangler domain (a subject with a specialist, not a project). */
export type ProjectDomain = { id: string; name: string; specialist?: string; repoPath?: string };

const isRow = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/**
 * The registry derives `project.domains` as ids; the top-level `domains` map holds what each one is.
 * An id the map does not know keeps its id as the name, so a chip is never silently dropped.
 */
export function projectDomains(ids: unknown, registryDomains: unknown): ProjectDomain[] {
  if (!Array.isArray(ids)) return [];
  const known = isRow(registryDomains) ? registryDomains : {};
  return [...new Set(ids.map(str).filter((id): id is string => !!id))].map((id) => {
    const row = Object.hasOwn(known, id) && isRow(known[id]) ? known[id] : {};
    const specialist = isRow(row.domain) ? str(row.domain.specialist) : undefined;
    const repoPath = str(row.repo_path);
    return { id, name: str(row.name) ?? id, ...(specialist ? { specialist } : {}), ...(repoPath ? { repoPath } : {}) };
  });
}

export type AsmRow = {
  scope: string;
  state: string;
  blockKind?: string;
  /** `blocked_until` / `gated_until`: an awaiting_human row is only true while one of these is in the future. */
  blockedUntilMs?: number;
  gatedUntilMs?: number;
  sinceMs?: number;
  lastMs?: number;
  subs?: number;
  tools?: number;
  turn?: number;
};

export type InvocationEvent = {
  id: string;
  type: "started" | "completed" | "failed";
  at: string;
  agentId?: string;
  invocationId: string;
  parentInvocationId?: string | null;
  ticketKey?: string;
  fromDirector?: boolean;
};

export type WorkerScope = {
  unit: string;
  description: string;
  activeSince?: string;
  active: boolean;
};

export type TicketEvent = {
  at: string;
  repo?: string;
  ticketId: string;
  ticketKey?: string;
  title?: string;
  phase?: string;
  band?: string;
  labels: string[];
};

export type Ticket = {
  key: string;
  title: string;
  band?: string;
  state?: string;
  labels: string[];
  updatedAt: string;
  repo?: string;
};

export type ProjectLink = ProjectRecord & { basis: "project_path" | "repo" | "board" };

export type HubAgent = {
  id: string;
  name: string;
  role: "director" | "pm";
  declaredRole: string;
  state: string;
  signal: Signal;
  blockKind?: string;
  heldSeconds?: number;
  lastActiveAt?: string;
  /** Observed activity only; unlike lastActiveAt, provisioning never supplies this value. */
  lastWorkAt: string | null;
  /** Fresh canonical state for the narrow Pad view; absence is never an idle claim. */
  workState?: "working" | "tool" | "waiting" | "idle" | "failed" | "unknown";
  active: boolean;
  gateway: "active" | "inactive" | "unknown";
  project?: ProjectLink;
  reportsTo: string;
  reportsBasis: "recorded" | "inferred";
  ticket?: Ticket;
  subs?: number;
  tools?: number;
  turn?: number;
  /** The sessions behind `state`, worst first. Empty when there is no live evidence. */
  evidence: HubEvidence[];
};

export type HubContractor = {
  id: string;
  parent: string;
  via: "subagent" | "scope";
  state: "open" | "running";
  ticket?: string;
  startedAt?: string;
  ref: string;
  description?: string;
  /** The `agent.invocation.started` fact the hook hub published for this subagent, and its receipt. */
  eventId?: string;
  invocationId?: string;
  cli?: string;
  cwd?: string;
  receipt?: { invocationId: string; native: string; status: string; publishStatus?: string };
};

/** One running session that explains why an agent reads the way it does. */
export type HubEvidence = {
  cli?: string;
  cwd?: string;
  basis: "profile" | "project" | "related";
  state: DeckardState;
  heldSeconds?: number;
  lastAt?: string;
  lastType?: string;
  subagents: number;
};

export type HubEvent = {
  id: string;
  at: string;
  from: string;
  to: string;
  kind: "delegated" | "responded" | "failed";
  text: string;
};

const ASM_SIGNAL: Record<string, Signal> = {
  awaiting_human: "you",
  failed: "broken",
  stale: "stuck",
  gone: "unknown",
  delegating: "working",
  tool_running: "working",
  working: "working",
  starting: "working",
  done: "cleared",
  idle: "quiet",
  unknown: "unknown"
};
const ACTIVE_STATES = new Set(["awaiting_human", "failed", "delegating", "tool_running", "working", "starting"]);

export function signalOf(state: string): Signal {
  return ASM_SIGNAL[state] ?? "unknown";
}

const trimSlash = (path: string) => path.replace(/\/+$/, "");
export function normalizePath(path: string | undefined, home = "/home/delorenj"): string {
  if (!path) return "";
  const expanded = path.startsWith("~/") ? `${home}${path.slice(1)}` : path;
  return trimSlash(expanded);
}

export function isAncestor(parent: string, child: string): boolean {
  if (!parent || !child || parent === child) return false;
  return child.startsWith(`${parent}/`);
}

/** Agent -> project, in the order Flume and pjangler use. */
export function linkProject(agent: RegistryRow, projects: ProjectRecord[]): ProjectLink | undefined {
  const path = normalizePath(agent.projectPath);
  if (path.startsWith("/")) {
    const byPath = projects.find((p) => normalizePath(p.repoPath) === path);
    if (byPath) return { ...byPath, basis: "project_path" };
  }
  const repo = agent.repo.trim().toLowerCase();
  if (repo) {
    const byRepo = projects.find((p) => p.id.toLowerCase() === repo);
    if (byRepo) return { ...byRepo, basis: "repo" };
  }
  if (agent.boardId) {
    const byBoard = projects.find((p) => p.boardId && p.boardId === agent.boardId);
    if (byBoard) return { ...byBoard, basis: "board" };
  }
  return undefined;
}

/** A project is a parent when another project's repo sits inside it (the Director Rule). */
export function childProjects(parent: ProjectRecord, projects: ProjectRecord[]): ProjectRecord[] {
  const root = normalizePath(parent.repoPath);
  return projects.filter((p) => isAncestor(root, normalizePath(p.repoPath)));
}

function heldFrom(sinceMs: number | undefined, nowMs: number): number | undefined {
  if (!sinceMs || !Number.isFinite(sinceMs)) return undefined;
  return Math.max(0, Math.round((nowMs - sinceMs) / 1000));
}

const titleCase = (role: string) => role.split(/[-_\s]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");

/**
 * Agents a project manifest declares that the Hermes registry has no row for. The profile can exist
 * on disk while provisioning never wrote its registry row (pilot-pm), and its work still has an owner.
 */
export function declaredAgents(registry: RegistryRow[], projects: ProjectRecord[]): RegistryRow[] {
  const known = new Set(registry.map((r) => r.agentId));
  const out: RegistryRow[] = [];
  for (const p of projects) {
    for (const a of p.agents ?? []) {
      if (known.has(a.id)) continue;
      known.add(a.id);
      const role = a.role ?? "pm";
      out.push({
        agentId: a.id,
        displayName: `${p.name} ${role === "pm" ? "PM" : titleCase(role)}`,
        role,
        repo: p.id,
        projectPath: p.repoPath,
        boardId: p.boardId,
        boardIdentifier: p.board,
        declared: true
      });
    }
  }
  return out;
}

const TICKET_KEY = /\b([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/;
const PROFILE_FLAG = /--profile[ =]([A-Za-z0-9_.-]+)/;

/** hermes-worker-proc scopes: the PM is only recoverable from --profile in the unit description. */
export function workerContractors(scopes: WorkerScope[], agentIds: Set<string>): HubContractor[] {
  const out: HubContractor[] = [];
  for (const scope of scopes) {
    if (!scope.active) continue;
    const parent = scope.description.match(PROFILE_FLAG)?.[1];
    if (!parent || !agentIds.has(parent)) continue;
    const fromFile = scope.description.match(/query-file\s+\S*?([a-z]+)[-_]?(\d{1,6})[^\s"]*/i);
    const key = scope.description.match(TICKET_KEY)?.[1] ?? (fromFile ? `${fromFile[1].toUpperCase()}-${fromFile[2]}` : undefined);
    out.push({
      id: `scope:${scope.unit}`,
      parent,
      via: "scope",
      state: "running",
      ticket: key,
      startedAt: scope.activeSince,
      ref: scope.unit,
      description: scope.description
    });
  }
  return out;
}

/** Latest known state of every ticket, keyed by ticket key (or id when Plane gave no key). */
export function projectTickets(events: TicketEvent[]): Map<string, Ticket> {
  const sorted = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const byId = new Map<string, Ticket>();
  for (const e of sorted) {
    const id = e.ticketKey ?? e.ticketId;
    const prior = byId.get(id);
    byId.set(id, {
      key: e.ticketKey ?? prior?.key ?? e.ticketId.slice(0, 8),
      title: e.title ?? prior?.title ?? id,
      band: e.band ?? prior?.band,
      state: e.phase ?? prior?.state,
      labels: e.labels.length ? e.labels : prior?.labels ?? [],
      updatedAt: e.at,
      repo: e.repo ?? prior?.repo
    });
  }
  return byId;
}

export type AgentInputs = {
  nowMs: number;
  registry: RegistryRow[];
  projects: ProjectRecord[];
  asm: Map<string, AsmRow>;
  gateways: Map<string, "active" | "inactive">;
  invocations: InvocationEvent[];
  scopes: WorkerScope[];
  tickets: Map<string, Ticket>;
  /** Agents a project manifest declares that have a Hermes profile but no registry row (see declaredAgents). */
  declared?: RegistryRow[];
  /** What each agent is doing, read from the event collection (agent-activity.ts). */
  activity?: Map<string, AgentActivity>;
  /** Hook-hub receipts for subagent starts, keyed by Bloodbank event id. */
  receipts?: Map<string, { invocationId: string; native: string; status: string; publishStatus?: string }>;
};

export type AgentsModel = {
  agents: HubAgent[];
  contractors: HubContractor[];
  events: HubEvent[];
  stats: { agents: number; active: number; noProject: number; contractors: number; waiting: number };
};

export type PadActivitySource = { name: string; ageSeconds?: number; maxSeconds?: number; down?: boolean };
const PAD_SOURCES = new Set(["events", "asm", "agents registry", "pjangler"]);

/** Public allowlist of the canonical hub snapshot, not a second activity fold. */
export function buildPadActivity(at: number, model: AgentsModel, routableIds: Set<string>, sources: PadActivitySource[]) {
  return {
    generatedAt: new Date(at).toISOString(),
    sources: sources.filter((s) => PAD_SOURCES.has(s.name)).map((s) => ({
      name: s.name,
      ...(s.ageSeconds !== undefined ? { ageSeconds: s.ageSeconds } : {}),
      ...(s.maxSeconds !== undefined ? { maxSeconds: s.maxSeconds } : {}),
      ...(s.down !== undefined ? { down: s.down } : {})
    })),
    agents: model.agents.filter((a) => routableIds.has(a.id)).map((a) => ({
      id: a.id, signal: a.signal, lastWorkAt: a.lastWorkAt,
      state: a.workState ?? "unknown"
    }))
  };
}

function subagentContractor(c: OpenSubagent, receipts: AgentInputs["receipts"]): HubContractor {
  return {
    id: `sub:${c.invocationId}`,
    parent: c.parent,
    via: "subagent",
    state: "open",
    startedAt: new Date(c.startedMs).toISOString(),
    ref: `invocation ${c.invocationId.slice(0, 12)}`,
    eventId: c.eventId,
    invocationId: c.invocationId,
    cli: c.cli,
    cwd: c.cwd,
    receipt: receipts?.get(c.eventId)
  };
}

/**
 * What the ASM row can still be believed about. `awaiting_human` is true only while its bell or gate
 * window is open, and `gone` is the sweeper's direct observation that the gateway process vanished.
 * Every other value (working, tool_running, stale, idle) is a counter the sweeper keeps rewriting, not
 * evidence with an age: a PM nobody had spoken to in days read as working because one `quiesce` was missed.
 */
function asmFacts(asm: AsmRow | undefined, nowMs: number): { hitl?: { blockKind?: string }; gone?: boolean } {
  if (!asm) return {};
  if (asm.state === "gone") return { gone: true };
  const open = Math.max(asm.blockedUntilMs ?? 0, asm.gatedUntilMs ?? 0) > nowMs;
  return asm.state === "awaiting_human" && open ? { hitl: { blockKind: asm.blockKind } } : {};
}

export function buildAgents(input: AgentInputs): AgentsModel {
  const { nowMs, projects } = input;
  const registry = [...input.registry, ...(input.declared ?? [])];
  const links = new Map(registry.map((r) => [r.agentId, linkProject(r, projects)]));
  const directorIds = new Set(
    registry
      .filter((r) => {
        if (r.role === "director") return true;
        const link = links.get(r.agentId);
        return !!link && childProjects(link, projects).length > 0;
      })
      .map((r) => r.agentId)
  );

  const ids = new Set(registry.map((r) => r.agentId));
  const contractors = [
    ...[...(input.activity?.entries() ?? [])].flatMap(([, a]) => a.subagents.map((c) => subagentContractor(c, input.receipts))),
    ...workerContractors(input.scopes, ids)
  ].filter((c, i, all) => ids.has(c.parent) && all.findIndex((x) => x.id === c.id) === i);
  const contractorsByParent = new Map<string, HubContractor[]>();
  for (const c of contractors) contractorsByParent.set(c.parent, [...(contractorsByParent.get(c.parent) ?? []), c]);

  // The most recent ticket a gateway invocation handed each agent.
  const lastTicket = new Map<string, { key: string; at: string }>();
  const lastSeen = new Map<string, string>();
  for (const e of input.invocations) {
    if (!e.agentId) continue;
    if (!lastSeen.get(e.agentId) || Date.parse(e.at) > Date.parse(lastSeen.get(e.agentId)!)) lastSeen.set(e.agentId, e.at);
    if (e.type === "started" && !e.parentInvocationId && e.ticketKey) {
      const prior = lastTicket.get(e.agentId);
      if (!prior || Date.parse(e.at) > Date.parse(prior.at)) lastTicket.set(e.agentId, { key: e.ticketKey, at: e.at });
    }
  }

  const agents: HubAgent[] = registry.map((r) => {
    const asm = input.asm.get(`hermes:a:${r.agentId}`);
    const gateway = input.gateways.get(r.gatewayUnit ?? `hermes-${r.agentId}-gateway.service`) ?? "unknown";
    const kids = contractorsByParent.get(r.agentId) ?? [];
    const act = input.activity?.get(r.agentId);
    const toolOpen = act?.sessions.some((s) => s.basis === "profile" && s.toolOpen) ?? false;
    const facts = asmFacts(asm, nowMs);

    // Deckard's reconciliation: an open human block outranks everything, then failure, then work, then a
    // finished turn. Worker scopes are work in flight even when no event says so.
    const seen: DeckardState = act?.reading.state ?? "idle";
    const declared: DeckardState = facts.hitl ? "hitl" : kids.length && (seen === "idle" || seen === "done") ? "active" : seen;
    let state: string;
    switch (declared) {
      case "hitl": state = "awaiting_human"; break;
      case "error": state = "failed"; break;
      case "active": state = kids.length ? "delegating" : "working"; break;
      case "done": state = "done"; break;
      default:
        // Idle is a claim about an agent we have heard from. An agent with no events in the window and no
        // ASM row is unknown, and one whose gateway process is gone is gone.
        state = facts.gone || (!asm && gateway === "inactive") ? "gone" : act || (asm && asm.state !== "unknown") ? "idle" : "unknown";
    }

    const link = links.get(r.agentId);
    const directorAbove = [...directorIds]
      .filter((d) => d !== r.agentId)
      .map((d) => ({ id: d, link: links.get(d) }))
      .filter((d) => d.link && link && isAncestor(normalizePath(d.link.repoPath), normalizePath(link.repoPath)))
      .sort((a, b) => normalizePath(b.link!.repoPath).length - normalizePath(a.link!.repoPath).length)[0];
    const reportsTo = r.reportsTo && (ids.has(r.reportsTo) || r.reportsTo === "ceo") ? r.reportsTo : directorAbove?.id ?? "ceo";
    const ticketKey = lastTicket.get(r.agentId)?.key ?? kids.find((k) => k.ticket)?.ticket;

    // Recency is the newest thing the agent did: an event, a gateway invocation, or its last ASM state change.
    // The sweeper rewrites last_ms on every pass, so that field says when it was looked at, never what it did.
    // `since` is when ASM last changed this agent's state, which is the last time it moved at all.
    const lastActiveMs = Math.max(act?.reading.lastMs ?? 0, asm?.sinceMs ?? 0, Date.parse(lastSeen.get(r.agentId) ?? "") || 0);
    const heldFrom0 = act?.reading.sinceMs && declared !== "idle" ? act.reading.sinceMs : undefined;
    const evidence: HubEvidence[] = (act?.sessions ?? []).filter((e) => e.state !== "idle").map((e) => ({
      cli: e.cli, cwd: e.cwd, basis: e.basis, state: e.state,
      heldSeconds: heldFrom(e.sinceMs, nowMs),
      lastAt: e.lastMs ? new Date(e.lastMs).toISOString() : undefined,
      lastType: e.lastType, subagents: e.subagents
    }));
    return {
      id: r.agentId,
      name: r.displayName || r.agentId,
      role: directorIds.has(r.agentId) ? "director" : "pm",
      declaredRole: r.role || "pm",
      state,
      signal: signalOf(state),
      blockKind: facts.hitl?.blockKind || undefined,
      heldSeconds: heldFrom(heldFrom0 ?? (declared === "idle" ? asm?.sinceMs : undefined), nowMs),
      lastActiveAt: lastActiveMs ? new Date(lastActiveMs).toISOString() : r.provisionedAt,
      lastWorkAt: lastActiveMs ? new Date(lastActiveMs).toISOString() : null,
      workState: declared === "hitl" ? "waiting" : declared === "active" ?
        act?.reading.state === "active" && toolOpen ? "tool" : "working" :
        !act || act.reading.lastMs > nowMs ? "unknown" :
        declared === "error" ? "failed" : declared === "done" || (nowMs - act.reading.lastMs <= WORKING_WINDOW_MS &&
          /agent\.session\.(started|ended)$/.test(act.reading.lastType ?? "")) ? "idle" : "unknown",
      active: declared !== "idle" && declared !== "done",
      gateway,
      project: link,
      reportsTo,
      reportsBasis: r.reportsTo && reportsTo === r.reportsTo ? "recorded" : "inferred",
      ticket: ticketKey ? input.tickets.get(ticketKey) ?? { key: ticketKey, title: ticketKey, labels: [], updatedAt: "" } : undefined,
      subs: kids.length || undefined,
      tools: undefined,
      turn: undefined,
      evidence
    };
  });

  // Delegation dots: a parented start goes down to a contractor, a gateway start goes down from
  // the agent's boss, and completions and failures go back up the same lines.
  const contractorByInvocation = new Map(contractors.filter((c) => c.via === "subagent").map((c) => [c.id.slice(4), c]));
  const byId = new Map(agents.map((a) => [a.id, a]));
  const recent = input.invocations.filter((e) => nowMs - Date.parse(e.at) < 10 * 60_000);
  const events: HubEvent[] = [];
  for (const e of recent) {
    if (!e.agentId || !byId.has(e.agentId)) continue;
    const agent = byId.get(e.agentId)!;
    if (e.type === "started" && e.parentInvocationId) {
      const child = contractorByInvocation.get(e.invocationId);
      if (child) events.push({ id: e.id, at: e.at, from: agent.id, to: child.id, kind: "delegated", text: `${agent.name} opened a subagent${e.ticketKey ? ` for ${e.ticketKey}` : ""}` });
      continue;
    }
    if (e.type === "started") {
      events.push({ id: e.id, at: e.at, from: agent.reportsTo, to: agent.id, kind: "delegated", text: `${agent.name} picked up ${e.ticketKey ?? "work"}` });
    } else {
      events.push({
        id: e.id, at: e.at, from: agent.id, to: agent.reportsTo,
        kind: e.type === "failed" ? "failed" : "responded",
        text: `${agent.name} ${e.type === "failed" ? "failed" : "finished"} ${e.ticketKey ?? "a run"}`
      });
    }
  }
  events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  return {
    agents,
    contractors,
    events: events.slice(-40),
    stats: {
      agents: agents.length,
      active: agents.filter((a) => a.active).length,
      noProject: agents.filter((a) => !a.project).length,
      contractors: contractors.length,
      waiting: agents.filter((a) => a.signal === "you").length
    }
  };
}

// ---------------------------------------------------------------------------
// Projects

export type Component = { id: string; name: string; repoPath: string; role?: string; description?: string };

export type EdgeSpec = { from: string; to: string; label: string; detail: string; kind: string; dashed?: boolean };

export type HubProject = {
  id: string;
  name: string;
  kind: "parent" | "component" | "outside" | "island" | "external";
  projectId?: string;
  board?: string;
  workspace?: string;
  repoPath?: string;
  indexed: boolean;
  registered: boolean;
  what?: string;
  pm?: { id: string; name: string; state: string; signal: Signal; heldSeconds?: number; basis: string };
  domains?: ProjectDomain[];
  tickets: Ticket[];
};

/** Interfaces between platform components, read from code: subjects, ports, files, packages. */
export const COMPONENT_EDGES: EdgeSpec[] = [
  { from: "candystore", to: "bloodbank", label: "evt.> via Dapr", detail: "bloodbank.evt.> · Dapr subscription, durable candystore-events", kind: "NATS" },
  { from: "holocene", to: "bloodbank", label: "evt.> JetStream", detail: "bloodbank.evt.> · ephemeral JetStream consumer, plus Redis stat keys", kind: "NATS" },
  { from: "hermes-fleet", to: "bloodbank", label: "invocation.start", detail: "bloodbank.cmd.agent.invocation.start · durable bloodbank-hermes-gateway", kind: "NATS" },
  { from: "krebs", to: "bloodbank", label: "lifecycle.task.invoke", detail: "bloodbank.cmd.lifecycle.task.invoke · installed, disabled", kind: "NATS", dashed: true },
  { from: "n8n", to: "bloodbank", label: "repo.task.* · cmd", detail: "publishes repo.task.* · sends cmd.agent.invocation.start", kind: "NATS" },
  { from: "holocene", to: "candystore", label: "HTTP :8683", detail: "HTTP 127.0.0.1:8683 /events", kind: "HTTP" },
  { from: "holocene", to: "hermes-fleet", label: "registry file", detail: "agents-registry.yaml · gateway units", kind: "file" },
  { from: "holocene", to: "pjangler", label: ":8764 registry", detail: "GET :8764/v1/registry · agent to project join", kind: "HTTP" },
  { from: "pjangler", to: "hermes-fleet", label: "pj identity", detail: "pj identity --apply · writes plane.* into the registry", kind: "file" },
  { from: "flume", to: "pjangler", label: ":8764 registry", detail: "GET :8764/v1/registry · roster", kind: "HTTP" },
  { from: "flume", to: "hermes-fleet", label: "provisioner", detail: "hire · provisioner writes registry rows", kind: "file" },
  { from: "krebs", to: "pjangler", label: ".project.json", detail: ".project.json · ticket_provider and execution", kind: "file" },
  { from: "momo", to: "krebs", label: "lifecycle spec", detail: "lifecycle.v1.yaml · documented only", kind: "spec", dashed: true },
  { from: "pjangler", to: "skillex", label: "npm", detail: "npm @delorenj/skillex", kind: "npm" },
  { from: "flume", to: "skillex", label: "npm", detail: "npm @delorenj/skillex", kind: "npm" },
  { from: "n8n", to: "pjangler", label: ":8764 registry", detail: "GET :8764/v1/registry · board to repo", kind: "HTTP" },
  { from: "plane", to: "n8n", label: "webhook", detail: "webhook n8n.delo.sh/webhook/plane", kind: "HTTP" }
];

const EXTERNALS: HubProject[] = [
  { id: "n8n", name: "n8n", kind: "external", indexed: false, registered: false, tickets: [], what: "Runs the Plane ticket workflows and routes each board to its project through the pjangler registry." },
  { id: "plane", name: "Plane", kind: "external", indexed: false, registered: false, tickets: [], what: "Where tickets live. Each project binds one board through ticket_provider in .project.json." }
];

export type ProjectInputs = {
  rootPath: string;
  components: Component[];
  projects: ProjectRecord[];
  agents: HubAgent[];
  tickets: Map<string, Ticket>;
};

export function buildProjects(input: ProjectInputs): { projects: HubProject[]; edges: EdgeSpec[] } {
  const root = normalizePath(input.rootPath);
  const pmByProject = new Map<string, HubAgent>();
  for (const a of input.agents) {
    if (!a.project) continue;
    const prior = pmByProject.get(a.project.id);
    if (!prior || (a.role === "director" && prior.role !== "director")) pmByProject.set(a.project.id, a);
  }
  const ticketsFor = (project: ProjectRecord | undefined): Ticket[] => {
    if (!project) return [];
    const out = [...input.tickets.values()].filter(
      (t) => (t.repo && t.repo.toLowerCase() === project.id) || (project.board && t.key.startsWith(`${project.board}-`))
    );
    return out
      .filter((t) => t.band === "started" || t.band === "unstarted")
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, 6);
  };
  const pmOf = (project: ProjectRecord | undefined): HubProject["pm"] => {
    const pm = project ? pmByProject.get(project.id) : undefined;
    return pm
      ? { id: pm.id, name: pm.name, state: pm.state, signal: pm.signal, heldSeconds: pm.heldSeconds, basis: pm.project!.basis }
      : undefined;
  };
  const toNode = (project: ProjectRecord | undefined, base: Partial<HubProject> & Pick<HubProject, "id" | "name" | "kind">): HubProject => ({
    ...base,
    projectId: project?.id,
    board: project?.board,
    workspace: project?.workspace,
    repoPath: project?.repoPath ?? base.repoPath,
    indexed: !!project?.indexed,
    registered: !!project,
    pm: pmOf(project),
    ...(project?.domains?.length ? { domains: project.domains } : {}),
    tickets: ticketsFor(project)
  });

  const used = new Set<string>();
  const nodes: HubProject[] = [];
  const parent = input.projects.find((p) => normalizePath(p.repoPath) === root);
  if (parent) {
    used.add(parent.id);
    nodes.push(toNode(parent, { id: parent.id, name: parent.name, kind: "parent" }));
  }
  for (const c of input.components) {
    const path = normalizePath(c.repoPath);
    const project = input.projects.find((p) => normalizePath(p.repoPath) === path);
    if (project) used.add(project.id);
    nodes.push(
      toNode(project, {
        id: c.id,
        name: c.name,
        kind: isAncestor(root, path) ? "component" : "outside",
        repoPath: path,
        what: c.description
      })
    );
  }
  for (const p of input.projects) {
    if (used.has(p.id)) continue;
    const nested = isAncestor(root, normalizePath(p.repoPath));
    nodes.push(toNode(p, { id: p.id, name: p.name, kind: nested ? "component" : "island" }));
  }
  nodes.push(...EXTERNALS.map((e) => ({ ...e })));
  const known = new Set(nodes.map((n) => n.id));
  return { projects: nodes, edges: COMPONENT_EDGES.filter((e) => known.has(e.from) && known.has(e.to)) };
}
