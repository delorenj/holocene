// Adapter and routes for the read-only project activity/mode projection
// (HOLOC-77 phase A). GoF Adapter over the live sources: PJangler's registry
// (canonical identity atom), the supported `pj crank list --all --json`
// inventory (crank.binding's provisional interface), the pinned committed
// .launch.yaml reader (products.ts) and the shared Bloodbank event collection
// through the EventStore's scalar-only activity read. This module sends no
// commands and runs no mutations: the only executable argv is
// ["crank", "list", "--all", "--json"] — never attach/reap/enable/fire.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";
import type { ProjectRecord } from "./hub-model.js";
import { committedDeclaration } from "./products.js";
import { parseProjectSegment } from "./project-identity.js";
import type { ActivityRow as StoreActivityRow, EventStore } from "./event-store.js";
import {
  attributeWorkFacts,
  buildProjectTimeline,
  isTimelineWindow,
  parseCrankInventory,
  projectModeFromDeclaration,
  resolveCrankPresence,
  sortActivityRows,
  unavailableMode,
  WORK_FACT_TYPES,
  WORK_WINDOW_MS,
  TIMELINE_WINDOW_MS,
  type ActivityRow,
  type CrankBinding,
  type ProjectModeView,
  type ProjectTimeline,
  type TimelineCoverage,
  type TimelineWindow,
  type WorkFact
} from "./project-activity-model.js";

const execFileAsync = promisify(execFile);

// Bounds: executable timeout/output, per-read row caps and a short cache that
// coalesces concurrent requests. Caps are reported in coverage, never silent.
const CRANK_TIMEOUT_MS = 5_000;
const CRANK_MAX_BUFFER = 1024 * 1024;
const LIST_FACT_LIMIT = 20_000;
const TIMELINE_FACT_LIMIT = 5_000;
const CACHE_TTL_MS = 5_000;
const DECLARATION_CONCURRENCY = 4;

export type SourceView = {
  state: "ok" | "down" | "stale";
  detail?: string;
  snapshotAt?: string;
  ageSeconds?: number;
  value?: string;
};

export type ProjectActivityPayload = {
  generatedAt: string;
  workWindow: { ms: number; from: string };
  projects: ActivityRow[];
  unbound: Array<{ source: "crank" | "work"; name: string; reason: string }>;
  sources: { registry: SourceView; crank: SourceView; events: SourceView };
  coverage: {
    capped: boolean;
    duplicates: number;
    rejectedInvalidTime: number;
    rejectedFutureTime: number;
    unattributed: { total: number; sample: Array<{ actor: string; reason: string; at?: string }> };
    earliestCollectedAt?: string;
    historyGapAt?: string;
  };
};

export type EventRead = {
  rows: StoreActivityRow[];
  capped: boolean;
  earliestCollectedAt?: string;
  lastEventAt?: string;
  historyGapAt?: string;
};

export type ProjectActivityDeps = {
  projects(): Promise<{ projects: ProjectRecord[]; down?: string }>;
  /** Raw stdout of the bounded supported inventory read. Throws on failure. */
  crank(): Promise<string>;
  declaration(project: ProjectRecord): Promise<{ raw?: string; commit: string }>;
  events(afterIso: string, limit: number): EventRead;
  boardUrl?(project: ProjectRecord): string | undefined;
  now(): number;
};

/** The bounded, read-only inventory executable. This is the ONLY crank argv this module may run. */
export function defaultCrankReader(bin: string = process.env.PJ_BIN ?? "pj"): () => Promise<string> {
  return async () => {
    const { stdout } = await execFileAsync(bin, ["crank", "list", "--all", "--json"], {
      timeout: CRANK_TIMEOUT_MS,
      maxBuffer: CRANK_MAX_BUFFER,
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    });
    return stdout;
  };
}

/** The shared collection through the store's scalar-only read: no bodies, transcripts or payloads. */
export function storeEvents(store: EventStore): ProjectActivityDeps["events"] {
  return (afterIso, limit) => {
    const after = store.cursorAtOrAfter(afterIso);
    const rows = store.activity(after, [...WORK_FACT_TYPES], limit);
    const earliest = store.events({ limit: 1 })[0]?.collected_at;
    let historyGapAt: string | undefined;
    const gap = store.meta("history_gap");
    if (gap) {
      try {
        const parsed: unknown = JSON.parse(gap);
        if (parsed && typeof parsed === "object" && typeof (parsed as { detected_at?: unknown }).detected_at === "string") {
          historyGapAt = (parsed as { detected_at: string }).detected_at;
        }
      } catch {
        historyGapAt = undefined;
      }
    }
    return {
      rows,
      capped: rows.length >= limit,
      earliestCollectedAt: earliest,
      lastEventAt: store.lastEventAt ?? undefined,
      historyGapAt
    };
  };
}

export function defaultProjectActivityDeps(sources: {
  projects: ProjectActivityDeps["projects"];
  store: EventStore;
}): ProjectActivityDeps {
  const planeUrl = (process.env.PLANE_URL ?? "https://plane.delo.sh").replace(/\/$/, "");
  return {
    projects: sources.projects,
    crank: defaultCrankReader(),
    declaration: committedDeclaration,
    events: storeEvents(sources.store),
    boardUrl: (project) =>
      project.boardId && project.workspace ? `${planeUrl}/${project.workspace}/projects/${project.boardId}/issues/` : undefined,
    now: Date.now
  };
}

function toWorkFact(row: StoreActivityRow): WorkFact {
  return {
    id: row.id,
    type: row.type,
    at: row.time,
    cli: row.cli,
    actorType: row.actorType,
    actorAgent: row.actorAgent,
    producer: row.producer,
    correlationId: row.correlationId,
    cwd: row.cwd,
    pane: row.pane,
    session: row.session,
    outcome: row.outcome,
    invocationId: row.invocationId,
    parentInvocationId: row.parentInvocationId,
    toolId: row.toolId
  };
}

const scrub = (error: unknown): string => {
  const e = error as { killed?: boolean; code?: unknown; stderr?: unknown; message?: string };
  if (e && typeof e === "object" && e.killed) return "timed out";
  const stderr = typeof e?.stderr === "string" ? e.stderr.trim().split("\n")[0] : "";
  const raw =
    typeof error === "string" ? error : stderr || (typeof e?.code === "string" ? e.code : e?.message) || "failed";
  // Never serialize credential references, addresses, paths or argv from a failing source.
  return String(raw)
    .replace(/op:\/\/\S+/gi, "<ref>")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, "<email>")
    .replace(/\/[^\s"']+/g, "<path>")
    .slice(0, 160);
};

export function createProjectActivity(deps: ProjectActivityDeps) {
  let lastGoodProjects: { at: number; projects: ProjectRecord[] } | undefined;
  let lastGoodCrank: { at: number; bindings: CrankBinding[] } | undefined;
  let cached: { at: number; payload: ProjectActivityPayload } | undefined;
  let inflight: Promise<ProjectActivityPayload> | undefined;

  async function readRegistry(now: number): Promise<{ projects: ProjectRecord[]; source: SourceView }> {
    const stale = (detail: string): { projects: ProjectRecord[]; source: SourceView } => ({
      projects: lastGoodProjects?.projects ?? [],
      source: {
        state: lastGoodProjects ? "stale" : "down",
        detail,
        ...(lastGoodProjects
          ? { snapshotAt: new Date(lastGoodProjects.at).toISOString(), ageSeconds: Math.max(0, Math.floor((now - lastGoodProjects.at) / 1000)) }
          : {})
      }
    });
    try {
      const read = await deps.projects();
      if (read.down) return stale(scrub(read.down));
      lastGoodProjects = { at: now, projects: read.projects };
      return { projects: read.projects, source: { state: "ok", value: `${read.projects.length} projects` } };
    } catch (error) {
      return stale(scrub(error));
    }
  }

  async function readCrank(now: number): Promise<{ bindings: CrankBinding[]; source: SourceView }> {
    const stale = (detail: string): { bindings: CrankBinding[]; source: SourceView } => ({
      bindings: lastGoodCrank?.bindings ?? [],
      source: {
        state: lastGoodCrank ? "stale" : "down",
        detail,
        ...(lastGoodCrank
          ? { snapshotAt: new Date(lastGoodCrank.at).toISOString(), ageSeconds: Math.max(0, Math.floor((now - lastGoodCrank.at) / 1000)) }
          : {})
      }
    });
    let raw: string;
    try {
      raw = await deps.crank();
    } catch (error) {
      return stale(`pj crank list failed: ${scrub(error)}`);
    }
    try {
      const bindings = parseCrankInventory(raw);
      lastGoodCrank = { at: now, bindings };
      return { bindings, source: { state: "ok", value: `${bindings.length} bindings` } };
    } catch (error) {
      return stale(`crank inventory is invalid: ${scrub(error)}`);
    }
  }

  async function readModes(projects: ProjectRecord[]): Promise<Map<string, ProjectModeView>> {
    const modes = new Map<string, ProjectModeView>();
    for (let i = 0; i < projects.length; i += DECLARATION_CONCURRENCY) {
      await Promise.all(
        projects.slice(i, i + DECLARATION_CONCURRENCY).map(async (project) => {
          try {
            modes.set(project.id, projectModeFromDeclaration(await deps.declaration(project)));
          } catch {
            modes.set(project.id, unavailableMode());
          }
        })
      );
    }
    return modes;
  }

  function eventSource(read: EventRead, eventsDown: string | undefined, now: number): SourceView {
    if (eventsDown) return { state: "down", detail: eventsDown };
    return {
      state: read.historyGapAt || read.capped ? "stale" : "ok",
      ...(read.lastEventAt
        ? { ageSeconds: Math.max(0, Math.round((now - Date.parse(read.lastEventAt)) / 1000)) }
        : { detail: "no events collected yet" }),
      ...(read.capped ? { detail: "event read hit its row cap; oldest facts in the window may be missing" } : {})
    };
  }

  function coverageOf(read: EventRead, attribution: ReturnType<typeof attributeWorkFacts>): ProjectActivityPayload["coverage"] {
    return {
      capped: read.capped,
      duplicates: attribution.duplicates,
      rejectedInvalidTime: attribution.rejectedInvalidTime,
      rejectedFutureTime: attribution.rejectedFutureTime,
      unattributed: attribution.unattributed,
      ...(read.earliestCollectedAt ? { earliestCollectedAt: read.earliestCollectedAt } : {}),
      ...(read.historyGapAt ? { historyGapAt: read.historyGapAt } : {})
    };
  }

  async function collect(): Promise<ProjectActivityPayload> {
    const now = deps.now();
    const fromIso = new Date(now - WORK_WINDOW_MS).toISOString();
    const [registry, crank] = await Promise.all([readRegistry(now), readCrank(now)]);
    let eventsDown: string | undefined;
    let read: EventRead = { rows: [], capped: false };
    try {
      read = deps.events(fromIso, LIST_FACT_LIMIT);
    } catch (error) {
      eventsDown = scrub(error);
    }
    const attribution = attributeWorkFacts(read.rows.map(toWorkFact), registry.projects, now, now - WORK_WINDOW_MS);
    const presence = resolveCrankPresence(crank.bindings, registry.projects);

    // The union: confirmed open Cranks plus project-attributed work in the window.
    // A project needs no PM to appear. One row per canonical id, even if the
    // registry hands us the same id twice.
    const unionIds = new Set<string>([...attribution.byProject.keys(), ...presence.byProject.keys()]);
    const seen = new Set<string>();
    const union = registry.projects.filter((p) => {
      if (!unionIds.has(p.id) || seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });
    const modes = await readModes(union);

    const rows: ActivityRow[] = union.map((project) => {
      const work = attribution.byProject.get(project.id);
      const crankPresence = presence.byProject.get(project.id);
      const boardUrl = deps.boardUrl?.(project);
      return {
        id: project.id,
        name: project.name,
        href: `/projects/${encodeURIComponent(project.id)}`,
        ...(project.board ? { board: project.board } : {}),
        ...(boardUrl ? { boardUrl } : {}),
        mode: modes.get(project.id) ?? unavailableMode(),
        lastWorkAt: work && work.lastWorkAtMs ? new Date(work.lastWorkAtMs).toISOString() : null,
        ...(work
          ? {
              work: {
                facts: work.facts.length,
                basis: work.bases.size > 1 ? ("mixed" as const) : ([...work.bases][0] ?? "path")
              }
            }
          : {}),
        crank: crankPresence ?? { open: false, bindings: 0 }
      };
    });

    return {
      generatedAt: new Date(now).toISOString(),
      workWindow: { ms: WORK_WINDOW_MS, from: fromIso },
      projects: sortActivityRows(rows),
      unbound: [
        ...presence.unbound.map((u) => ({ source: "crank" as const, name: u.name, reason: u.reason })),
        ...attribution.unattributed.sample.slice(0, 10).map((u) => ({ source: "work" as const, name: u.actor, reason: u.reason }))
      ],
      sources: { registry: registry.source, crank: crank.source, events: eventSource(read, eventsDown, now) },
      coverage: coverageOf(read, attribution)
    };
  }

  async function timeline(segment: string, window: TimelineWindow): Promise<ProjectTimeline | { status: number; error: string }> {
    const parsed = parseProjectSegment(segment);
    if ("error" in parsed) return { status: 400, error: parsed.error };
    const now = deps.now();
    const fromIso = new Date(now - TIMELINE_WINDOW_MS[window]).toISOString();
    const registry = await readRegistry(now);
    const matches = registry.projects.filter((p) => p.id === parsed.id);
    if (!matches.length) return { status: 404, error: `No PJangler project has the id ${parsed.id}` };
    if (matches.length > 1) return { status: 409, error: `${matches.length} registry entries claim the id ${parsed.id}; the identity is conflicting` };
    const project = matches[0];

    let eventsDown: string | undefined;
    let read: EventRead = { rows: [], capped: false };
    try {
      read = deps.events(fromIso, TIMELINE_FACT_LIMIT);
    } catch (error) {
      eventsDown = scrub(error);
    }
    const attribution = attributeWorkFacts(read.rows.map(toWorkFact), registry.projects, now, now - TIMELINE_WINDOW_MS[window]);
    const crank = await readCrank(now);
    const presence = resolveCrankPresence(crank.bindings, registry.projects);

    const coverage: TimelineCoverage = {
      state: eventsDown ? "unavailable" : read.capped || read.historyGapAt || (read.earliestCollectedAt && Date.parse(read.earliestCollectedAt) > Date.parse(fromIso)) ? "incomplete" : "observed",
      ...(eventsDown
        ? { detail: `event collection unavailable: ${eventsDown}` }
        : read.capped
          ? { detail: "event read hit its row cap; oldest facts in the window may be missing" }
          : read.historyGapAt
            ? { detail: "the event stream has a recorded collection gap" }
            : read.earliestCollectedAt && Date.parse(read.earliestCollectedAt) > Date.parse(fromIso)
              ? { detail: "retention begins after the window start; earlier work is unobserved, not quiet" }
              : {}),
      capped: read.capped,
      duplicates: attribution.duplicates,
      rejectedInvalidTime: attribution.rejectedInvalidTime,
      rejectedFutureTime: attribution.rejectedFutureTime,
      queriedFrom: fromIso,
      ...(read.earliestCollectedAt ? { earliestCollectedAt: read.earliestCollectedAt } : {}),
      ...(read.historyGapAt ? { historyGapAt: read.historyGapAt } : {})
    };

    return buildProjectTimeline({
      project,
      boardUrl: deps.boardUrl?.(project),
      facts: attribution.byProject.get(project.id)?.facts ?? [],
      crank: presence.byProject.get(project.id),
      coverage,
      window,
      nowMs: now
    });
  }

  return {
    async read(): Promise<ProjectActivityPayload> {
      if (cached && deps.now() - cached.at < CACHE_TTL_MS) return cached.payload;
      if (inflight) return inflight;
      inflight = collect()
        .then((payload) => {
          cached = { at: deps.now(), payload };
          return payload;
        })
        .finally(() => {
          inflight = undefined;
        });
      return inflight;
    },
    timeline
  };
}

export function registerProjectActivityRoutes(app: FastifyInstance, activity: ReturnType<typeof createProjectActivity>) {
  // Read-only projection; same edge-owned authentication boundary as the other module GETs.
  app.get("/api/modules/project-activity", async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    return activity.read();
  });
  app.get<{ Params: { segment: string }; Querystring: { window?: string } }>(
    "/api/modules/project-activity/:segment/timeline",
    async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const window = req.query.window ?? "24h";
      if (!isTimelineWindow(window)) {
        return reply.status(400).send({ error: `Invalid window '${window}'. Use 1h, 24h or 3d.` });
      }
      const result = await activity.timeline(req.params.segment, window);
      if ("status" in result) return reply.status(result.status).send({ error: result.error });
      return result;
    }
  );
}
