// HOLOC-77 local QA adapter. Never imported by operational startup. Synthetic memory only.
import Fastify from "fastify";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { merge } from "@holocene/org-model";
import { createProjectActivity, registerProjectActivityRoutes } from "./project-activity.js";
import { burstRows, type Burst } from "./project-activity-candidate-fixtures.js";
import type { ActivityRow } from "./event-store.js";
const loadedSha = execFileSync("git", ["--no-replace-objects", "rev-parse", "HEAD"], { encoding: "utf8", timeout: 1000, maxBuffer: 65536 }).trim();
const loadedDirty = !!execFileSync("git", ["--no-replace-objects", "status", "--porcelain", "--untracked-files=normal"], { encoding: "utf8", timeout: 1000, maxBuffer: 65536 }).trim();
let nextBuildId: string | undefined;
try { nextBuildId = readFileSync(resolve(import.meta.dirname, "../../web/.next/BUILD_ID"), "utf8").trim(); } catch { /* Build may not exist until the documented build step. */ }
const port = Number(process.env.HOLOC77_FIXTURE_PORT ?? 20477);
if (process.env.HOLOC77_FIXTURE_ACK !== "local-synthetic-only" || !Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Explicit local-synthetic-only acknowledgement required");
const projects = ["alpha", "beta", "crank-only", "quiet", "invalid-mode", "default-mode", "steady-mode"].map((id) => ({ id, name: `Fixture ${id}`, repoPath: `/fixture/${id}`, indexed: true }));
let clock = Date.now();
const baseline = clock;
let down = new Set<string>();
let revision = 0;
let observedCoverage = false;
let rows: ActivityRow[] = [];
function seed() {
  rows = [
    ...[23, 18, 2, .5].map((h, i) => ({ id: `alpha-${i}`, cursor: i + 1, collectedAt: new Date(baseline).toISOString(), type: i === 2 ? "bloodbank.agent.tool.completed" : "bloodbank.conversation.turn.completed", outcome: i === 2 ? "failed" : "completed", time: new Date(baseline - h * 3600000).toISOString(), cwd: "/fixture/alpha", actorAgent: "director" })),
    { id: "beta-1", cursor: 5, collectedAt: new Date(baseline).toISOString(), type: "bloodbank.conversation.turn.completed", time: new Date(baseline - 6 * 3600000).toISOString(), cwd: "/fixture/beta", actorAgent: "director" },
    ...["invalid-mode", "default-mode", "steady-mode"].map((id, i) => ({ id: `${id}-1`, cursor: 6 + i, collectedAt: new Date(baseline).toISOString(), type: "bloodbank.conversation.turn.completed", time: new Date(baseline - 10 * 3600000).toISOString(), cwd: `/fixture/${id}`, actorAgent: "director" }))
  ];
}
seed();
const activity = createProjectActivity({
  projects: async () => down.has("registry") ? { projects: [], down: "fixture outage" } : { projects },
  crank: async () => { if (down.has("crank")) throw Error("fixture outage"); return JSON.stringify([{ name: "fixture-crank", enabled: true, alive: true, projectSlug: "crank-only", projectRoot: "/fixture/crank-only", lastRuns: [{ startedAt: new Date(clock - 60000).toISOString() }] }]); },
  declaration: async (p) => { if (down.has("mode")) throw Error("fixture outage"); return { commit: "a".repeat(40), raw: p.id === "default-mode" ? undefined : `mode: ${p.id === "invalid-mode" ? "[live]" : p.id === "steady-mode" ? "steady" : p.id === "alpha" ? "launch" : p.id === "beta" ? "polish" : "develop"}` }; },
  events: () => { if (down.has("events")) throw Error("fixture outage"); return { rows, capped: false, earliestCollectedAt: new Date(baseline - 24 * 3600000).toISOString(), lastEventAt: new Date(clock).toISOString(), collection: { state: "live", catching_up: false, pending: 0 } }; },
  now: () => clock,
  boardUrl: () => "https://example.invalid/fixture-board/"
});
const app = Fastify({ bodyLimit: 4096 });
app.addHook("onRequest", async (req, reply) => {
  reply.header("x-holoc77-fixture", "synthetic-not-live");
  if (down.has("activity") && req.url.startsWith("/api/modules/project-activity")) return reply.code(503).send({ error: "Synthetic activity transport unavailable" });
  if (req.method !== "GET" && req.url !== "/api/modules/fixture/control") return reply.code(405).send({ error: "All operational writes disabled in fixture" });
});
app.addHook("preSerialization", async (req, _reply, payload) => {
  if (req.url.startsWith("/api/modules/project-activity") && payload && typeof payload === "object") {
    const result = { ...payload, fixture: "Synthetic HOLOC-77 fixtures — NOT live project activity" };
    if (observedCoverage && "axis" in result && "coverage" in result) {
      const axis = result.axis as { from: string; to: string };
      return { ...result, coverage: { ...(result.coverage as object), state: "incomplete", detail: "Synthetic explicit observation of the first quarter; remaining interval unobserved. Not live continuity evidence.", intervals: [{ from: axis.from, to: new Date(Date.parse(axis.from) + (Date.parse(axis.to) - Date.parse(axis.from)) / 4).toISOString(), state: "observed" }, { from: new Date(Date.parse(axis.from) + (Date.parse(axis.to) - Date.parse(axis.from)) / 4).toISOString(), to: axis.to, state: "unobserved" }] } };
    }
    return result;
  }
  return payload;
});
registerProjectActivityRoutes(app, activity);
const agents = [{ id: "director", name: "Fixture director", role: "director", declaredRole: "director", state: "idle", signal: "quiet", active: false, gateway: "unknown", reportsTo: "ceo", reportsBasis: "recorded", evidence: [], project: { ...projects[0], basis: "project_path" } }];
app.get("/api/modules/hub/agents", () => ({ generatedAt: new Date(clock).toISOString(), sources: [], agents, contractors: [], events: [], stats: { agents: 1, active: 0, noProject: 0, contractors: 0, waiting: 0 } }));
app.get("/api/modules/hub/projects", () => ({ generatedAt: new Date(clock).toISOString(), sources: [], rootPath: "/fixture", edges: [], projects: projects.map((p) => ({ ...p, tickets: [], registered: true, kind: "island", basis: "registry" })), agents, stats: { registered: projects.length, withPm: 0, unindexed: 0 } }));
app.get("/api/modules/org/tree", async (_req, reply) => down.has("org") ? reply.code(503).send({ error: "Fixture organization outage" }) : merge({ config: { ceo: { display_name: "Jarad" }, departments: [{ id: "fixture", name: "Fixture department", manager: "director" }] }, agents: [{ agentId: "director", displayName: "Fixture director", repo: "fixture", projectPath: "/fixture/alpha" }], generatedAt: new Date(clock).toISOString(), source: "Synthetic fixture — not live" }));
app.get<{ Params: { id: string } }>("/api/modules/projects/:id/home", async (req, reply) => {
  if (down.has("catalog")) return reply.code(503).send({ error: "Fixture catalog outage" });
  const project = projects.find((p) => p.id === req.params.id);
  if (!project) return reply.code(404).send({ error: "Unknown fixture id" });
  return { project, walkthroughs: [{ id: "fixture-walk", title: "Synthetic walkthrough", originalUrl: "https://example.invalid/fixture-walk/index.html", files: 1, collection: project.id }], otherArtifacts: 0, revisions: [{ revisionId: "b".repeat(64), projectId: project.id, artifactId: "fixture-walk", title: "Synthetic walkthrough", entry: "index.html", sourceUrl: "https://example.invalid/fixture-walk/index.html", snapshotUrl: "https://example.invalid/preserved/index.html", entrySha256: "c".repeat(64), createdAt: new Date(baseline).toISOString(), createdBy: "fixture", saved: 1, drafts: 0, latest: { state: "current" } }], unattributed: { share: 0, video: 0 }, sources: { fixture: { ok: true, stale: false, fetchedAt: new Date(clock).toISOString() } }, complete: true };
});
app.get("/api/modules/fixture/provenance", () => ({ fixture: "Synthetic bounded adapter, NOT live data", sha: loadedSha, dirty: loadedDirty, nextBuildId, cwd: process.cwd(), clock: new Date(clock).toISOString(), revision, down: [...down], pid: process.pid }));
app.post<{ Body: { down?: string[]; advanceMs?: number; reorder?: boolean; reset?: boolean; observedCoverage?: boolean; burst?: Burst; reverseFacts?: boolean } }>("/api/modules/fixture/control", (req, reply) => {
  const body = req.body;
  if (!body || typeof body !== "object" || (body.down !== undefined && (!Array.isArray(body.down) || body.down.some((s) => typeof s !== "string")))) return reply.code(400).send({ error: "Invalid fixture control" });
  observedCoverage = body.observedCoverage === true;
  down = new Set((body.down ?? []).filter((s) => ["registry", "crank", "events", "mode", "org", "catalog", "activity"].includes(s)));
  clock += Math.min(600000, Math.max(6000, Number(body.advanceMs) || 6000));
  if (body.reset) seed();
  if (body.burst !== undefined) {
    if (!["coincident", "near", "dense"].includes(body.burst)) return reply.code(400).send({ error: "Invalid synthetic burst" });
    rows = burstRows(body.burst, clock);
  }
  if (body.reverseFacts) rows.reverse();
  if (body.reorder) rows.push({ id: `beta-update-${++revision}`, cursor: 100 + revision, collectedAt: new Date(clock).toISOString(), time: new Date(clock - 1000).toISOString(), type: "bloodbank.conversation.turn.completed", cwd: "/fixture/beta", actorAgent: "director" });
  rows = rows.slice(-512);
  return { fixture: true, down: [...down], clock: new Date(clock).toISOString(), revision };
});
app.get("/", (_req, reply) => reply.type("text/html").send(`<h1>HOLOC-77 synthetic local controls</h1><p>Not live. No collectors, operational writes, Send, publication or registry edits.</p><p>POST JSON to /api/modules/fixture/control: {"down":["registry","crank","events","mode","org","catalog"],"reorder":true}. Omit down or [] to recover. Clock advances >=6000ms per request (cache expiry).</p><a href="/api/modules/fixture/provenance">Candidate provenance</a>`));
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => { void app.close().then(() => process.exit(0)); });
await app.listen({ host: "127.0.0.1", port });
console.log(`Synthetic only: http://127.0.0.1:${port} (pid ${process.pid})`);
