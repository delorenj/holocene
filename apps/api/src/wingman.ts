// Holocene Auto's Wingman tab: one tile per live crank pane (every enabled, alive crank row that
// `pj crank panes` still sees), shown as the pane project's PM, in tab order. Two actions per tile:
//
//   GET  /api/wingman/panes             the tiles, in zellij tab/pane order
//   POST /api/wingman/summary           {key} -> everything since the operator's last own prompt, in Grolf's voice
//   POST /api/wingman/crank/transcribe  {key, audio_b64} -> a single-use attempt bound to pane + process + text
//   POST /api/wingman/crank/send        {attempt} -> types that text once through `zcrank-send --operator`
//
// Every route needs the HOLOC-73 device bearer (the native Auto host attaches it; the page never sees it).
// Traefik routes only these four paths here (agent-pad-wingman.yml); nothing under the public /upload/* reaches
// this module. A send is durable before it happens: the attempt is marked in flight on disk before zcrank-send
// starts, so a restart or a retry can never type the same words twice. Summaries use only the fleet router's
// automaticai/auto/fast on the scoped holocene-converse token and refuse an Anthropic-served answer.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { load as loadYaml } from "js-yaml";
import { opRead, type Secrets } from "./avatars.js";
import { voxAuthHeaders } from "./agent-voices.js";
import { authorizedDevice, deviceCredentialsProvider } from "./focus-device-auth.js";

export type Run = (cmd: string, args: string[], opts?: { input?: string; timeoutMs?: number }) =>
  Promise<{ code: number; stdout: string; stderr: string }>;

export type PaneRow = {
  session: string; tabId: number; tabName: string; paneId: number; pid: number; agent: string;
  cwd: string; project: string | null; sessionId: string | null; status: string;
  /** pj's process start identity (HOLOC-149). An older pj omits it, and then no audio can be published. */
  processStart?: string | null;
};
export type CrankRow = {
  enabled: boolean; alive: boolean; pid: number; paneId: string; zellijSession: string;
  projectSlug: string | null; sessionId: string | null; cli: string;
};
export type Pm = { pmId: string | null; pmName: string; color: string | null; avatar: string | null };
export type WingmanPane = {
  key: string; session: string; paneId: number; pid: number; sessionId: string | null; agent: string;
  tabName: string; status: string; busy: boolean; project: string | null;
  /** Server-side only: read with the rest of this row, and removed from the page's tiles. */
  processStart?: string;
  pmId: string | null; pmName: string; color: string | null; avatar: string | null;
};
export type Attempt = {
  id: string; key: string; session: string; paneId: number; pid: number; sessionId: string | null;
  tabName: string; text: string; createdAt: number;
  state: "pending" | "inflight" | "done"; outcome?: Outcome; detail?: string; sentAt?: number;
};
export type Outcome = "sent" | "refused" | "unconfirmed" | "log_failed" | "stale" | "error";

export type WingmanDeps = {
  run: Run;
  fetchImpl: typeof fetch;
  secrets: Secrets;
  env: NodeJS.ProcessEnv;
  home: string;
  now: () => number;
  statePath: string;
  /** Test injection may shorten (never extend) the optional audio/response budgets. Monotonic elapsed clock. */
  summaryTiming?: { now: () => number; audioMs: number; responseMs: number };
};

const ATTEMPT_TTL_MS = 5 * 60_000;
const ATTEMPT_KEEP_MS = 24 * 60 * 60_000;
const LIST_CACHE_MS = 2_000;
const PM_CACHE_MS = 10 * 60_000;
const TRANSCRIPT_TAIL_BYTES = 24 * 1024 * 1024;
const DIGEST_MAX_CHARS = 40_000;
const MAX_AUDIO_BYTES = 1024 * 1024;
const MAX_TTS_BYTES = 2_500_000;
const SUMMARY_AUDIO_MS = 30_000;
// Native SessionFocusClient has a 90s TOTAL deadline. Pane commands can take 15s + PM lookup 15s,
// followed by chat's 45s: at 75s only 10s of optional audio remains, not a new 30/90/60s stage.
// The 85s target leaves 5s for returning the combined response; it is not a text-generation SLA.
const SUMMARY_RESPONSE_MS = 85_000;
// The governed Summary publisher (services/inbox-watcher/HOLOC-143-API-PRODUCER.md). It is off, and nothing is
// spawned, until an operator configures the withdrawal authority for this process.
const SUMMARY_BRIDGE = fileURLToPath(new URL("../../../services/inbox-watcher/summary_bridge.py", import.meta.url));
const SUMMARY_SETTINGS = [
  "HOLOC_WATCHER_AUTHORITY_DB", "HOLOC_WATCHER_LOCK_DIR", "HOLOC_WATCHER_SCRATCH_DIR", "HOLOC_WATCHER_CAR_ROUTE",
  "HOLOC_WATCHER_ROUTE_BUCKETS", "HOLOC_WATCHER_MC_ALIAS", "HOLOC_WATCHER_MC_ENDPOINT", "HOLOC_SUMMARY_LIFETIME_SECONDS",
];
const SUMMARY_CANCEL_MS = 5_000;
/** Waits before each try to withdraw a clip nobody holds. The clip's own deadline is the last resort. */
const SUMMARY_CANCEL_WAITS_MS = [0, 1_000, 3_000];
const SUMMARY_REFUSALS = new Set(["request", "configuration", "context", "device", "publication", "timeout"]);
const GENERATION_FIELDS = ["generation_id", "key", "sha256", "size", "route_id", "enrollment_id", "revision"];
const ROUTER_MODEL = "automaticai/auto/fast";
const ANTHROPIC = /anthropic|claude|opus|sonnet|haiku|fable/iu;
const EXIT: Record<number, Outcome> = { 0: "sent", 2: "refused", 3: "unconfirmed", 4: "log_failed" };

export function defaultWingmanDeps(env: NodeJS.ProcessEnv = process.env): WingmanDeps {
  const home = env.HOME || os.homedir();
  const run: Run = (cmd, args, opts = {}) => new Promise(resolve => {
    const child = execFile(cmd, args, { timeout: opts.timeoutMs ?? 20_000, maxBuffer: 16 * 1024 * 1024, env: { ...env, NO_COLOR: "1" } },
      (error, stdout, stderr) => {
        const code = error ? (typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === "number" ? (error as unknown as { code: number }).code : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      });
    // A child that exits before reading all of a large input must not raise an unhandled EPIPE here.
    child.stdin?.on("error", () => undefined);
    if (opts.input !== undefined) child.stdin?.end(opts.input); else child.stdin?.end();
  });
  return {
    run, fetchImpl: fetch, secrets: opRead, env, home, now: Date.now,
    statePath: env.WINGMAN_STATE_PATH || path.join(env.XDG_STATE_HOME || path.join(home, ".local/state"), "holocene/wingman-attempts.json"),
  };
}

/** Speakable tab name: the crank status emoji (🟢/🔴) is for the terminal, not for a voice. */
export function cleanTab(name: string): string {
  return name.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "").replace(/\s+/gu, " ").trim() || name.trim();
}

export function paneKey(p: { session: string; paneId: number; pid: number }): string {
  return `${p.session}:${p.paneId}:${p.pid}`;
}

/** Live crank panes, in tab order: a pane row with an enabled crank row for the same session, pane and process. */
export function joinCrankPanes(panes: PaneRow[], cranks: CrankRow[]): Array<PaneRow & { slug: string | null }> {
  const out: Array<PaneRow & { slug: string | null }> = [];
  for (const pane of panes) {
    const crank = cranks.find(c => c.enabled && c.alive && c.pid === pane.pid && String(c.paneId) === String(pane.paneId)
      && (!c.zellijSession || c.zellijSession === pane.session));
    if (crank) out.push({ ...pane, slug: crank.projectSlug ?? null });
  }
  return out;
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

/** The registry's display_name for an agent id (~/.hermes/agents-registry.yaml), without a YAML dependency. */
export function registryName(yaml: string, id: string): string | undefined {
  const start = yaml.search(new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}:\\s*$`, "mu"));
  if (start < 0) return undefined;
  const block = yaml.slice(start).split("\n").slice(1);
  for (const line of block) {
    if (line && !/^\s/u.test(line)) break;
    const m = /^\s+display_name:\s*["']?(.+?)["']?\s*$/u.exec(line);
    if (m) return m[1];
  }
  return undefined;
}

/** Match the rendered-profile voice precedence used by the watcher: tts.voice, then tts.vox.voice. */
export function profileVoice(yaml: string): string | undefined {
  try {
    const tts = (loadYaml(yaml) as { tts?: { voice?: unknown; vox?: { voice?: unknown } } } | null)?.tts;
    for (const voice of [tts?.voice, tts?.vox?.voice]) {
      if (typeof voice === "string" && /^[A-Za-z0-9_.-]{1,128}$/u.test(voice)) return voice;
    }
    return undefined;
  } catch { return undefined; }
}

// ---- transcripts: what happened since the operator's last own prompt ----

type Entry = { kind: "human" | "crank" | "notice" | "agent" | "tool"; text: string; at?: string };

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map(c => (c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string") ? (c as { text: string }).text : "").filter(Boolean).join("\n");
}

function hasToolResult(content: unknown): boolean {
  return Array.isArray(content) && content.some(c => c && typeof c === "object" && (c as { type?: string }).type === "tool_result");
}

/** A prompt the operator typed (or dictated through Wingman), never Crank's, the harness's or a peer's. */
export function humanPrompt(text: string): boolean {
  const t = text.trim();
  if (!t || t.startsWith("<") || t.includes("[crank")) return false;
  if (/^(Automatic message from|This session is being continued|Base directory for this skill|Another Claude session sent)/u.test(t)) return false;
  return true;
}

function oneLine(text: string, max: number): string {
  const t = text.replace(/\s+/gu, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** One transcript line (Claude Code or Codex JSONL) as zero or more digest entries. */
export function entriesOf(line: string): Entry[] {
  const o = parseJson(line) as Record<string, any> | undefined;
  if (!o || typeof o !== "object") return [];
  const at = typeof o.timestamp === "string" ? o.timestamp : undefined;
  if (o.type === "user" && o.message) {
    const content = o.message.content;
    if (hasToolResult(content) || o.isCompactSummary) return [];
    const text = textOf(content);
    if (!text.trim()) return [];
    if (text.includes("[crank")) return [{ kind: "crank", text: oneLine(text.slice(text.indexOf("[crank")), 300), at }];
    const originKind = o.origin && typeof o.origin === "object" ? o.origin.kind : undefined;
    if (!o.isMeta && (originKind === undefined || originKind === "human") && humanPrompt(text)) return [{ kind: "human", text: oneLine(text, 1500), at }];
    if (o.isMeta) return [];
    const summary = /<summary>([\s\S]*?)<\/summary>/u.exec(text)?.[1];
    return [{ kind: "notice", text: oneLine(summary ?? text.replace(/<[^>]+>/gu, " "), 200), at }];
  }
  if (o.type === "assistant" && o.message && Array.isArray(o.message.content)) {
    const out: Entry[] = [];
    for (const c of o.message.content) {
      if (c?.type === "text" && typeof c.text === "string" && c.text.trim()) out.push({ kind: "agent", text: oneLine(c.text, 1200), at });
      if (c?.type === "tool_use") {
        const input = c.input && typeof c.input === "object" ? c.input : {};
        const what = input.description || input.command || input.file_path || input.pattern || input.query || input.prompt || "";
        out.push({ kind: "tool", text: oneLine(`${c.name}: ${String(what)}`, 180), at });
      }
    }
    return out;
  }
  // Codex rollout lines.
  if (o.type === "response_item" && o.payload && typeof o.payload === "object") {
    const p = o.payload;
    if (p.type === "message") {
      const text = textOf(p.content);
      if (!text.trim()) return [];
      if (p.role === "assistant") return [{ kind: "agent", text: oneLine(text, 1200), at }];
      if (p.role === "user") {
        if (text.includes("[crank")) return [{ kind: "crank", text: oneLine(text.slice(text.indexOf("[crank")), 300), at }];
        return humanPrompt(text) ? [{ kind: "human", text: oneLine(text, 1500), at }] : [];
      }
    }
    if (p.type === "function_call") return [{ kind: "tool", text: oneLine(`${p.name}: ${String(p.arguments ?? "")}`, 180), at }];
  }
  return [];
}

export type Digest = { prompt: string | null; since: string | null; body: string; events: number; truncated: boolean };

/** Everything after the last human prompt, as a capped digest (the newest activity wins when capped). */
export function digestSinceHuman(lines: string[], maxChars = DIGEST_MAX_CHARS): Digest {
  const entries = lines.flatMap(entriesOf);
  let last = -1;
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i].kind === "human") { last = i; break; }
  const after = entries.slice(last + 1);
  const label = { crank: "Crank nudge", notice: "Notice", agent: "Agent", tool: "Tool", human: "Jarad" } as const;
  let body = after.map(e => `${label[e.kind]}: ${e.text}`).join("\n");
  let truncated = last < 0;
  if (body.length > maxChars) { body = body.slice(body.length - maxChars); truncated = true; }
  return { prompt: last >= 0 ? entries[last].text : null, since: last >= 0 ? entries[last].at ?? null : null, body, events: after.length, truncated };
}

/** The newest lines, and a revision naming exactly the bytes they came from. */
async function readTail(file: string, bytes: number): Promise<{ lines: string[]; revision: string }> {
  const handle = await fs.open(file, "r");
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const lines = buffer.toString("utf8").split("\n");
    if (start > 0) lines.shift(); // a partial first line
    return { lines: lines.filter(Boolean), revision: `${size}:${createHash("sha256").update(buffer).digest("hex")}` };
  } finally { await handle.close(); }
}

async function findTranscript(home: string, agent: string, sessionId: string): Promise<string | undefined> {
  if (!/^[0-9a-f-]{8,64}$/iu.test(sessionId)) return undefined;
  if (agent === "claude") {
    const root = path.join(home, ".claude/projects");
    for (const dir of await fs.readdir(root).catch(() => [] as string[])) {
      const file = path.join(root, dir, `${sessionId}.jsonl`);
      if (await fs.stat(file).then(s => s.isFile(), () => false)) return file;
    }
    return undefined;
  }
  if (agent === "codex") {
    const root = path.join(home, ".codex/sessions");
    const walk = async (dir: string, depth: number): Promise<string | undefined> => {
      const names = (await fs.readdir(dir).catch(() => [] as string[])).sort().reverse();
      for (const name of names) {
        const full = path.join(dir, name);
        if (depth < 3) { const hit = await walk(full, depth + 1); if (hit) return hit; }
        else if (name.includes(sessionId) && name.endsWith(".jsonl")) return full;
      }
      return undefined;
    };
    return walk(root, 0);
  }
  return undefined;
}

// ---- the service ----

class HttpFail extends Error {
  constructor(readonly status: number, readonly body: Record<string, unknown>, readonly upstreamStatus?: number) { super(String(body.reason ?? body.outcome ?? status)); }
}

type PaneIdentity = { pane_session: string; pane_id: string; pid: string; process_start: string; agent_session: string };
/** Told how to withdraw a published clip, in case the response carrying it never reaches the car. */
type OnPublished = (withdraw: () => Promise<unknown>) => void;
type Admission = { bearer: string; pane: PaneIdentity; context: unknown };
/** One Summary press, numbered when its request arrived. `newest` turns false when the pane is pressed again. */
type Press = { pane: string; newest: () => boolean };

/** Exactly which agent a pane holds, from pj's own facts. Undefined when pj cannot say. */
function identityOf(pane: Pick<PaneRow, "session" | "paneId" | "pid" | "processStart" | "sessionId">): PaneIdentity | undefined {
  if (!pane.processStart || !pane.sessionId) return undefined;
  return { pane_session: pane.session, pane_id: String(pane.paneId), pid: String(pane.pid), process_start: pane.processStart, agent_session: pane.sessionId };
}

export function createWingman(deps: WingmanDeps) {
  const env = deps.env;
  const governed = SUMMARY_SETTINGS.some(name => env[name]);
  const summaryClock = deps.summaryTiming?.now ?? (() => performance.now());
  const audioCapMs = Math.max(0, Math.min(SUMMARY_AUDIO_MS, deps.summaryTiming?.audioMs ?? SUMMARY_AUDIO_MS));
  const responseCapMs = Math.max(0, Math.min(SUMMARY_RESPONSE_MS, deps.summaryTiming?.responseMs ?? SUMMARY_RESPONSE_MS));
  const pmCache = new Map<string, { at: number; pm: Pm }>();
  let listCache: { at: number; panes: WingmanPane[] } | undefined;
  let storeChain: Promise<unknown> = Promise.resolve();
  const presses = new Map<string, number>();
  const captures = new Map<string, Promise<unknown>>();

  const readText = (file: string) => fs.readFile(file, "utf8").catch(() => "");
  const rosterPath = env.WINGMAN_ROSTER_PATH || path.join(deps.home, ".local/share/holocene-auto/pad-roster/roster.json");
  const registryPath = env.HERMES_REGISTRY_PATH || path.join(deps.home, ".hermes/agents-registry.yaml");
  const zcrankSend = env.ZCRANK_SEND_BIN || path.join(deps.home, ".local/bin/zcrank-send");
  const pj = env.PJ_BIN || "pj";

  async function pmFor(slug: string | null, fallback: string): Promise<Pm> {
    const cacheKey = slug ?? `tab:${fallback}`;
    const hit = pmCache.get(cacheKey);
    if (hit && deps.now() - hit.at < PM_CACHE_MS) return hit.pm;
    let pmId: string | null = null;
    if (slug && /^[A-Za-z0-9._-]{1,80}$/u.test(slug)) {
      const info = parseJson((await deps.run(pj, ["info", slug, "--json"], { timeoutMs: 15_000 })).stdout) as any;
      const agents = info?.manifest?.agents && typeof info.manifest.agents === "object" ? info.manifest.agents : {};
      pmId = Object.keys(agents).find(id => agents[id]?.role === "pm") ?? null;
    }
    const roster = parseJson(await readText(rosterPath)) as any;
    const entry = pmId && Array.isArray(roster?.agents) ? roster.agents.find((a: any) => a?.id === pmId) : undefined;
    const name = entry?.name || (pmId ? registryName(await readText(registryPath), pmId) : undefined) || pmId || fallback;
    const pm: Pm = { pmId, pmName: String(name), color: typeof entry?.color === "string" ? entry.color : null, avatar: typeof entry?.avatar === "string" ? entry.avatar : null };
    pmCache.set(cacheKey, { at: deps.now(), pm });
    return pm;
  }

  async function listPanes(fresh = false): Promise<WingmanPane[]> {
    if (!fresh && listCache && deps.now() - listCache.at < LIST_CACHE_MS) return listCache.panes;
    const [panesOut, cranksOut] = await Promise.all([
      deps.run(pj, ["crank", "panes", "--json"], { timeoutMs: 15_000 }),
      deps.run(pj, ["crank", "list", "--all", "--json"], { timeoutMs: 15_000 }),
    ]);
    const envelope = parseJson(panesOut.stdout) as { panes?: PaneRow[]; zellijReadable?: boolean } | undefined;
    const cranks = parseJson(cranksOut.stdout);
    if (!envelope || !Array.isArray(envelope.panes) || !Array.isArray(cranks)) throw new HttpFail(503, { ok: false, reason: "pane_list_unavailable" });
    const joined = joinCrankPanes(envelope.panes, cranks as CrankRow[]);
    const panes = await Promise.all(joined.map(async row => {
      const tabName = cleanTab(row.tabName);
      const pm = await pmFor(row.slug, tabName);
      return {
        key: paneKey(row), session: row.session, paneId: row.paneId, pid: row.pid, sessionId: row.sessionId ?? null,
        agent: row.agent, tabName, status: row.status, busy: row.status === "busy", project: row.slug,
        ...(typeof row.processStart === "string" && row.processStart ? { processStart: row.processStart } : {}), ...pm,
      } satisfies WingmanPane;
    }));
    listCache = { at: deps.now(), panes };
    return panes;
  }

  async function paneFor(key: unknown, fresh = false): Promise<WingmanPane> {
    if (typeof key !== "string" || key.length > 200) throw new HttpFail(400, { ok: false, reason: "bad_key" });
    const pane = (await listPanes(fresh)).find(p => p.key === key);
    if (!pane) throw new HttpFail(404, { ok: false, reason: "pane_gone" });
    return pane;
  }

  // -- attempts: a small JSON file, every change serialized and written atomically --
  async function loadStore(): Promise<Record<string, Attempt>> {
    const raw = parseJson(await readText(deps.statePath));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, Attempt> : {};
  }
  async function saveStore(store: Record<string, Attempt>) {
    const now = deps.now();
    for (const [id, a] of Object.entries(store)) if (now - a.createdAt > ATTEMPT_KEEP_MS) delete store[id];
    await fs.mkdir(path.dirname(deps.statePath), { recursive: true });
    const tmp = `${deps.statePath}.${process.pid}.tmp`;
    const handle = await fs.open(tmp, "w", 0o600);
    try { await handle.writeFile(JSON.stringify(store)); await handle.sync(); } finally { await handle.close(); }
    await fs.rename(tmp, deps.statePath);
  }
  function withStore<T>(fn: (store: Record<string, Attempt>) => Promise<T> | T): Promise<T> {
    const next = storeChain.then(async () => { const store = await loadStore(); const out = await fn(store); await saveStore(store); return out; });
    storeChain = next.catch(() => undefined);
    return next;
  }

  async function chat(system: string, user: string, started: number): Promise<string> {
    const base = (env.WINGMAN_LLM_URL || "https://api-direct.automaticai.io/v1").replace(/\/+$/u, "");
    const key = env.WINGMAN_LLM_KEY || await deps.secrets(env.WINGMAN_LLM_KEY_REF || "op://DeLoSecrets/yeurk5dpqkaarspvsn3cjtmkki/holocene-converse");
    if (!key) throw new HttpFail(503, { ok: false, reason: "llm_key_unavailable" });
    let res: Response;
    try {
      res = await deps.fetchImpl(`${base}/chat/completions`, {
        // Whatever the pane, context and key lookups used comes out of this stage, not out of the native deadline.
        method: "POST", signal: AbortSignal.timeout(Math.max(1, Math.floor(Math.min(45_000, responseCapMs - (summaryClock() - started))))),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: ROUTER_MODEL, max_tokens: 500, temperature: 0.7, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
      });
    } catch { throw new HttpFail(502, { ok: false, reason: "llm_transport" }); }
    if (!res.ok) throw new HttpFail(502, { ok: false, reason: "llm_upstream_http" }, res.status);
    let body: any;
    try { body = await res.json(); }
    catch { throw new HttpFail(502, { ok: false, reason: "llm_invalid_json" }, res.status); }
    const route = res.headers.get("x-automaticai-route") ?? "";
    if (ANTHROPIC.test(String(body?.model ?? "")) || ANTHROPIC.test(route)) throw new HttpFail(502, { ok: false, reason: "llm_route_refused" }, res.status);
    const text = body?.choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) throw new HttpFail(502, { ok: false, reason: "llm_empty" }, res.status);
    return text.trim();
  }

  async function grolfVoice(): Promise<string | undefined> {
    const agent = env.WINGMAN_SUMMARY_VOICE_AGENT || "33god-pm";
    return env.WINGMAN_SUMMARY_VOICE || profileVoice(await readText(path.join(deps.home, ".hermes/profiles", agent, "config.yaml")));
  }

  /** One bridge call. The bearer, text and audio travel on stdin only. An unreadable answer is a refusal, marked
   *  `unknown` because the operation may still have taken effect. */
  async function bridge(request: Record<string, unknown>, timeoutMs: number): Promise<Record<string, any>> {
    const out = await deps.run("/usr/bin/python3", ["-B", SUMMARY_BRIDGE], { input: JSON.stringify(request), timeoutMs: Math.max(1, Math.floor(timeoutMs)) });
    const answer = parseJson(out.stdout) as Record<string, any> | null | undefined;
    if (answer && typeof answer === "object" && (answer.ok === true || (answer.ok === false && SUMMARY_REFUSALS.has(answer.reason)))) return answer;
    return { ok: false, reason: "publication", unknown: true };
  }

  /** Record this press as a snapshot: this agent, and exactly the transcript bytes read for it. The agent may write
   *  more afterwards; the Summary still says what was true then. Captures for one pane run one at a time, and a press
   *  that a newer one has replaced is never recorded, so a slow early press cannot retire a later one. */
  async function admit(press: Press, pane: WingmanPane, sourceRevision: string, authorization: unknown, started: number): Promise<Admission | string> {
    const identity = identityOf(pane);
    if (!identity) return "context";
    if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return "device";
    const bearer = authorization.slice(7);
    const turn = (captures.get(press.pane) ?? Promise.resolve()).then(async () => {
      if (!press.newest()) return "context";
      // It may have to wait for the previous press's upload, so it gets the time this response has left.
      const answer = await bridge({ op: "capture", pane: identity, source_revision: sourceRevision, bearer }, responseCapMs - (summaryClock() - started));
      return answer.ok ? { bearer, pane: identity, context: answer.context } : answer.unknown ? "context" : answer.reason as string;
    }).catch(() => "context");
    captures.set(press.pane, turn);
    void turn.then(() => { if (captures.get(press.pane) === turn) captures.delete(press.pane); });
    return turn;
  }

  /** Withdraw an exact attempt nobody will play, trying again when the authority could not confirm it. */
  async function withdraw(attempt: string): Promise<void> {
    for (const wait of SUMMARY_CANCEL_WAITS_MS) {
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      if ((await bridge({ op: "cancel", attempt }, SUMMARY_CANCEL_MS).catch(() => undefined))?.ok) return;
    }
  }

  /** Whether the pane still holds the agent that was summarised, so a replaced one is never given its clip. */
  async function sameAgent(identity: PaneIdentity): Promise<boolean> {
    const envelope = parseJson((await deps.run(pj, ["crank", "panes", "--json"], { timeoutMs: 15_000 })).stdout) as { panes?: PaneRow[] } | undefined;
    const row = Array.isArray(envelope?.panes) ? envelope.panes.find(p => p.session === identity.pane_session && String(p.paneId) === identity.pane_id) : undefined;
    const now = row && identityOf(row);
    return !!now && (Object.keys(identity) as Array<keyof PaneIdentity>).every(name => now[name] === identity[name]);
  }

  function validGeneration(value: any, bytes: Buffer): boolean {
    return !!value && typeof value === "object" && Object.keys(value).length === GENERATION_FIELDS.length &&
      ["generation_id", "key", "route_id", "enrollment_id"].every(name => typeof value[name] === "string" && value[name]) &&
      value.sha256 === createHash("sha256").update(bytes).digest("hex") && value.size === bytes.length &&
      Number.isSafeInteger(value.revision) && value.revision >= 0;
  }

  async function speak(text: string, started: number, press?: Press, admitted?: Promise<Admission | string>, onPublished?: OnPublished) {
    let voice: string | undefined;
    const unavailable = (audio_status: string) => ({ audio_b64: null, audio_status, voice: voice ?? null, engine: null, voice_source: null });
    const audioStarted = summaryClock();
    const budgetMs = Math.max(0, Math.min(audioCapMs, responseCapMs - (audioStarted - started)));
    if (!budgetMs) return unavailable("audio_timeout");
    const controller = new AbortController();
    const check = () => {
      if (summaryClock() >= audioStarted + budgetMs) controller.abort();
      controller.signal.throwIfAborted();
    };
    const vox = (env.VOX_URL ?? "https://vox.delo.sh").replace(/\/+$/u, "");
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<ReturnType<typeof unavailable>>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(unavailable("audio_timeout")); }, budgetMs);
    });
    // Race the WHOLE stage, not just fetch: profile/auth reads and response bodies can also hang.
    // Check after every await even when an injected/non-cooperating transport ignores abort, so late
    // auth/render completions cannot start another operation or change the response already returned.
    const render = async () => {
      try {
        const admission = await admitted; check();
        // Nothing could play the clip, so return the text now instead of waiting for a render.
        if (typeof admission === "string") return unavailable(`admission_${admission}`);
        voice = await grolfVoice(); check();
        if (!voice) return unavailable("voice_unavailable");
        const headers = await voxAuthHeaders(env, deps.secrets); check();
        const meta = await deps.fetchImpl(`${vox}/synthesize-url`, {
          method: "POST", signal: controller.signal,
          headers: { "Content-Type": "application/json", ...headers },
          // The whole displayed text, never a silent prefix or a stock-voice substitute.
          body: JSON.stringify({ text, voice, engines: ["voxcpm", "vibevoice"] }),
        });
        check();
        if (!meta.ok) return unavailable("synthesis_failed");
        const result = await meta.json() as { audio_url?: unknown; engine?: unknown; voice_source?: unknown; format?: unknown; bytes?: unknown };
        check();
        if (!["voxcpm", "vibevoice"].includes(String(result.engine)) || result.voice_source !== "registered" ||
            meta.headers.has("x-vox-voice-fallback")) return unavailable("voice_route_refused");
        if (typeof result.audio_url !== "string" || result.format !== "ogg_opus" ||
            !Number.isSafeInteger(result.bytes) || (result.bytes as number) < 4 || (result.bytes as number) > MAX_TTS_BYTES)
          return unavailable("invalid_synthesis_result");
        const audio = await deps.fetchImpl(result.audio_url, { signal: controller.signal });
        check();
        if (!audio.ok) return unavailable("audio_download_failed");
        const bytes = Buffer.from(await audio.arrayBuffer());
        check();
        if (bytes.length !== result.bytes || bytes.length > MAX_TTS_BYTES || bytes.subarray(0, 4).toString("ascii") !== "OggS")
          return unavailable("invalid_audio");
        const rendered = { audio_b64: bytes.toString("base64"), voice, engine: result.engine, voice_source: result.voice_source };
        // Vox's render is not registered with the withdrawal authority by itself. Never fabricate a grant.
        if (!admission || !press) return { ...rendered, audio_status: "rendered_admission_unavailable" };
        // Last thing before the upload, so an agent replaced during the render is seen.
        if (!press.newest() || !await sameAgent(admission.pane) || !press.newest()) return unavailable("admission_context");
        check();
        const attempt = randomUUID().replaceAll("-", "");
        const answer = await bridge({ op: "publish", attempt, ...admission, text, audio_b64: rendered.audio_b64 }, audioStarted + budgetMs - summaryClock());
        const late = controller.signal.aborted || summaryClock() >= audioStarted + budgetMs;
        // A press that arrived during the upload may not manage to record itself, so this one steps aside for it.
        const replaced = !press.newest();
        if (answer.ok && !late && !replaced && validGeneration(answer.generation, bytes)) {
          onPublished?.(() => withdraw(attempt));
          return { ...rendered, audio_status: "published", generation: answer.generation };
        }
        // Published, or possibly published, but this response will not carry it: withdraw that exact attempt.
        if (answer.ok || answer.unknown) await withdraw(attempt);
        return unavailable(late ? "audio_timeout" : replaced ? "admission_context" : `admission_${answer.ok ? "publication" : answer.reason}`);
      } catch { return unavailable(controller.signal.aborted ? "audio_timeout" : "synthesis_failed"); }
    };
    try { return await Promise.race([deadline, render()]); }
    finally { clearTimeout(timer!); controller.abort(); }
  }

  /** Number this press before any lookup, because lookups can finish in a different order than the presses came in. */
  function pressed(key: string): Press {
    const pane = key.replace(/:\d+$/u, ""); // without the pid: a pane has one current Summary whichever agent it holds
    const mine = (presses.get(pane) ?? 0) + 1;
    presses.set(pane, mine);
    return { pane, newest: () => presses.get(pane) === mine };
  }

  async function summary(key: unknown, authorization?: unknown, onPublished?: OnPublished) {
    const started = summaryClock();
    const press = governed && typeof key === "string" && key.length <= 200 ? pressed(key) : undefined;
    const pane = await paneFor(key, governed);
    if (!pane.sessionId) return { ok: false, reason: "no_session" };
    const file = await findTranscript(deps.home, pane.agent, pane.sessionId);
    if (!file) return { ok: false, reason: pane.agent === "claude" || pane.agent === "codex" ? "transcript_missing" : "unsupported_agent" };
    const source = await readTail(file, TRANSCRIPT_TAIL_BYTES);
    // The snapshot is what was just read, so recording it runs beside the text; any wait left counts as audio time.
    const admitted = press && admit(press, pane, source.revision, authorization, started);
    const digest = digestSinceHuman(source.lines);
    let text: string;
    if (!digest.events) text = `Nothing new in ${pane.tabName} since your last prompt.`;
    else {
      const system = [
        "You are Grolf, the 33GOD program manager: direct, brief, decision-forward, no throat-clearing.",
        "Jarad is driving and will hear this read aloud. Brief him on one agent session:",
        "what it did since his last own prompt, where it stands now, and anything that needs him.",
        "Talk to him directly as \"you\", never \"Jarad\" in the third person.",
        "Crank nudges are automated prompts, not Jarad. Plain spoken English, under 80 words,",
        "no markdown, no lists, no file paths, ids or hashes unless essential.",
      ].join(" ");
      const user = [
        `Pane: ${pane.tabName}. Project: ${pane.project ?? "unknown"}. Project PM: ${pane.pmName}. Status now: ${pane.status}.`,
        digest.prompt ? `Jarad's last own prompt${digest.since ? ` (${digest.since})` : ""}: "${digest.prompt}"` : "Jarad's last own prompt is older than the window read.",
        digest.truncated ? "(Only the most recent activity is included.)" : "",
        "Activity since then:", digest.body,
      ].filter(Boolean).join("\n");
      text = await chat(system, user, started);
    }
    const audio = await speak(text, started, press, admitted, onPublished);
    return { ok: true, text, spoken_text: text, ...audio, ext: "ogg", since: digest.since, truncated: digest.truncated, pmName: pane.pmName, tabName: pane.tabName };
  }

  async function transcribe(key: unknown, audioB64: unknown) {
    if (typeof audioB64 !== "string" || !audioB64 || audioB64.length > Math.ceil(MAX_AUDIO_BYTES * 4 / 3) + 8)
      throw new HttpFail(400, { ok: false, reason: "bad_audio" });
    const audio = Buffer.from(audioB64, "base64");
    if (!audio.length) throw new HttpFail(400, { ok: false, reason: "bad_audio" });
    const pane = await paneFor(key, true);
    const whisper = (env.MEMO_WHISPER_URL || "http://127.0.0.1:8766").replace(/\/+$/u, "");
    const form = new FormData();
    form.append("file", new Blob([audio], { type: "application/octet-stream" }), "wingman.ogg");
    let heard = "";
    try {
      const res = await deps.fetchImpl(`${whisper}/v1/audio/transcriptions`, { method: "POST", body: form, signal: AbortSignal.timeout(60_000) });
      const body = await res.json().catch(() => undefined) as { text?: unknown } | undefined;
      if (res.ok && typeof body?.text === "string") heard = body.text;
      else return { ok: false, reason: "transcription_failed" };
    } catch { return { ok: false, reason: "transcription_failed" }; }
    const text = heard.replace(/\s+/gu, " ").trim();
    if (!text || /^(thank you|thanks for watching|you)\.?$/iu.test(text)) return { ok: false, reason: "nothing_heard" };
    if (text.startsWith("/") || text.startsWith("!")) return { ok: false, reason: "command_text", text };
    const attempt: Attempt = {
      id: randomUUID(), key: pane.key, session: pane.session, paneId: pane.paneId, pid: pane.pid, sessionId: pane.sessionId,
      tabName: pane.tabName, text, createdAt: deps.now(), state: "pending",
    };
    await withStore(store => { store[attempt.id] = attempt; });
    return { ok: true, attempt: attempt.id, text, pmName: pane.pmName, tabName: pane.tabName, expiresInMs: ATTEMPT_TTL_MS };
  }

  async function send(id: unknown) {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/u.test(id)) throw new HttpFail(400, { ok: false, outcome: "error", detail: "bad attempt" });
    // Claim the attempt (pending -> inflight) on disk before anything is typed.
    const claim = await withStore(store => {
      const a = store[id];
      if (!a) return { status: 410, body: { ok: false, outcome: "stale", detail: "unknown attempt" } };
      if (a.state === "done") return { status: 200, body: { ok: a.outcome === "sent", outcome: a.outcome, detail: a.detail ?? "", repeat: true } };
      if (a.state === "inflight") return { status: 409, body: { ok: false, outcome: "in_flight", detail: "already sending" } };
      if (deps.now() - a.createdAt > ATTEMPT_TTL_MS) {
        Object.assign(a, { state: "done", outcome: "stale", detail: "expired" });
        return { status: 410, body: { ok: false, outcome: "stale", detail: "expired" } };
      }
      a.state = "inflight"; a.sentAt = deps.now();
      return { status: 0, attempt: { ...a } };
    });
    if (claim.status) throw new HttpFail(claim.status, claim.body as Record<string, unknown>);
    const a = (claim as { attempt: Attempt }).attempt;
    const finish = async (outcome: Outcome, detail: string) => {
      await withStore(store => { if (store[id]) Object.assign(store[id], { state: "done", outcome, detail }); });
      return { ok: outcome === "sent", outcome, detail };
    };
    let pane: WingmanPane | undefined;
    try { pane = (await listPanes(true)).find(p => p.key === a.key); } catch { return finish("error", "pane list unavailable; nothing typed"); }
    if (!pane || pane.sessionId !== a.sessionId) return finish("stale", "that pane changed; nothing typed");
    const out = await deps.run(zcrankSend, [
      "--operator", "--session", a.session, "-p", `terminal_${a.paneId}`, "--tab", a.tabName, "--message-file", "-",
    ], { input: a.text, timeoutMs: 30_000 });
    const detail = oneLine((out.stderr || out.stdout).split("\n").filter(Boolean).pop() ?? "", 200);
    return finish(EXIT[out.code] ?? "error", detail);
  }

  return { listPanes, summary, transcribe, send };
}

export function registerWingmanRoutes(app: FastifyInstance, wingman = createWingman(defaultWingmanDeps()), devices = deviceCredentialsProvider()) {
  app.addHook("onRequest", async (req, reply) => {
    if (!req.url.startsWith("/api/wingman/")) return;
    reply.header("Cache-Control", "no-store");
    if (!await authorizedDevice(req.headers.authorization, devices)) return reply.code(401).send({ error: "unauthorized" });
  });
  const summaryReasons = new Set(["bad_key", "pane_gone", "pane_list_unavailable", "no_session", "transcript_missing", "unsupported_agent", "llm_key_unavailable", "llm_transport", "llm_upstream_http", "llm_invalid_json", "llm_route_refused", "llm_empty"]);
  const handle = async (reply: any, work: () => Promise<unknown>, summaryRequestId?: string) => {
    const logSummaryFailure = (reason: unknown, status: number, upstreamStatus?: number) => {
      if (summaryRequestId === undefined) return;
      app.log.warn({ requestId: summaryRequestId, reason: typeof reason === "string" && summaryReasons.has(reason) ? reason : "other", status, ...(upstreamStatus === undefined ? {} : { upstreamStatus }) }, "wingman summary failed");
    };
    try {
      const result = await work();
      if (result && typeof result === "object" && "ok" in result && result.ok === false && "reason" in result) logSummaryFailure(result.reason, 200);
      return reply.send(result);
    } catch (error) {
      if (error instanceof HttpFail) {
        logSummaryFailure(error.body.reason, error.status, error.upstreamStatus);
        return reply.code(error.status).send(error.body);
      }
      if (summaryRequestId !== undefined) logSummaryFailure("other", 500);
      else app.log.error({ err: error }, "wingman request failed");
      return reply.code(500).send({ ok: false, reason: "internal_error" });
    }
  };
  app.get("/api/wingman/panes", { exposeHeadRoute: false }, async (_req, reply) =>
    handle(reply, async () => ({ ok: true, panes: (await wingman.listPanes()).map(({ processStart: _processStart, ...tile }) => tile) })));
  app.post<{ Body: { key?: unknown } }>("/api/wingman/summary", async (req, reply) =>
    handle(reply, () => wingman.summary(req.body?.key, req.headers.authorization, withdraw => {
      // The car hung up before or while this response was written: nobody holds the clip, so retire it.
      if (reply.raw.destroyed) return void withdraw();
      let sent = false;
      reply.raw.once("finish", () => { sent = true; });
      reply.raw.once("close", () => { if (!sent) void withdraw(); });
    }), req.id));
  app.post<{ Body: { key?: unknown; audio_b64?: unknown } }>("/api/wingman/crank/transcribe", { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) =>
    handle(reply, () => wingman.transcribe(req.body?.key, req.body?.audio_b64)));
  app.post<{ Body: { attempt?: unknown } }>("/api/wingman/crank/send", async (req, reply) =>
    handle(reply, () => wingman.send(req.body?.attempt)));
}
