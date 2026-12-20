import { createHash, randomUUID } from "node:crypto";

export type StrategyOverview = {
  known: string[];
  strategies: Array<{ name: string; roles: Array<{ role: string; arms: Array<{ label: string }> }> }>;
  modes?: Array<{ name: string; mode: string; implementation: string }>;
  surfaces: Array<{ id: string; label: string; strategy: string | null; switchable: boolean; counts?: Record<string, number>; desks?: Array<{ profile: string }>; error?: string | null }>;
};
export type Action = { action: "use" | "arm" | "sweep"; mode: "preview" | "apply"; strategy: string; surface?: string; desk?: string; arms?: Record<string, string>; previewId?: string };
export type RollupRow = { strategy: string; requests: number; failed: number; costUsd: number; inputTokens: number; outputTokens: number; cacheReadTokens: number };
export type Allowance = { plan: string; account?: string; window?: string; remainingPercent: number; resetAt?: string; observedAt?: string };

export function projectAllowance(rows: Allowance[], now: number) {
  const selected = new Map<string, Allowance>();
  const timestamp = (value?: string) => { const n = value ? Date.parse(value) : NaN; return Number.isFinite(n) ? n : -Infinity; };
  for (const row of rows) {
    const key = JSON.stringify([row.plan, row.account ?? null, row.window ?? null]);
    const previous = selected.get(key);
    if (!previous || timestamp(row.observedAt) > timestamp(previous.observedAt)) selected.set(key, row);
  }
  return [...selected.values()].map(row => {
    const observed = timestamp(row.observedAt);
    const reset = timestamp(row.resetAt);
    const ageSeconds = observed === -Infinity ? null : Math.max(0, (now - observed) / 1000);
    const stale = ageSeconds === null || ageSeconds > 600 || (reset !== -Infinity && reset <= now) || observed > now;
    return { ...row, remainingPercent: stale || !Number.isFinite(row.remainingPercent) ? null : row.remainingPercent, observedAgeSeconds: ageSeconds, stale };
  });
}

type Series = { metric: Record<string, string>; value?: [number, string]; values?: Array<[number, string]> };
export function rollups(series: Array<{ kind: "requests" | "cost" | "tokens"; series: Series[] }>): Array<RollupRow & { at: number }> {
  const rows = new Map<string, RollupRow & { at: number }>();
  for (const group of series) for (const item of group.series) for (const [at, raw] of item.values ?? (item.value ? [item.value] : [])) {
    const value = Number(raw); if (!Number.isFinite(value)) continue;
    const strategy = item.metric.strategy === "none" ? "explicit" : item.metric.strategy || "explicit";
    const key = JSON.stringify([at, strategy]);
    const row = rows.get(key) ?? { at, strategy, requests: 0, failed: 0, costUsd: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
    if (group.kind === "requests") { row.requests += value; if (!["completed", "ok"].includes(item.metric.outcome)) row.failed += value; }
    if (group.kind === "cost") row.costUsd += value;
    if (group.kind === "tokens") {
      if (item.metric.token_kind === "input") row.inputTokens += value;
      if (item.metric.token_kind === "output") row.outputTokens += value;
      if (item.metric.token_kind === "cache_read") row.cacheReadTokens += value;
    }
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => a.at - b.at || a.strategy.localeCompare(b.strategy));
}

export function roleRows(rows: Array<Record<string, unknown>>) {
  return rows.map(r => ({ strategy: r.strategy === "none" ? "explicit" : r.strategy, hash: r.strategy_hash ?? null, role: r.role ?? null, route: r.route, requests: r.requests, ok: r.ok, errors: r.errors, costUsd: r.cost_usd, inputTokens: r.input_tokens, outputTokens: r.output_tokens, cacheReadTokens: r.cache_read_tokens, p50LatencyMs: r.p50_latency_ms ?? null, roots: r.roots, valuePoints: r.value_points ?? null, usdPerPoint: r.usd_per_point ?? null }));
}

export function globalStrategy(overview?: StrategyOverview) {
  const modeOf = new Map((overview?.modes ?? []).map(m => [m.name, m.mode]));
  const toMode = (name: string | null) => name == null ? null : name === "mixed" ? "mixed" : modeOf.get(name) ?? name;
  const surfaces = (overview?.surfaces ?? []).map(s => {
    const active = Object.entries(s.counts ?? {}).filter(([, n]) => n > 0).map(([name]) => name);
    const strategy = s.error ? null : active.length > 1 ? "mixed" : active.length === 1 ? active[0] : s.strategy;
    const modeCounts = s.counts ? Object.entries(s.counts).reduce<Record<string, number>>((acc, [name, n]) => { const m = toMode(name) ?? name; acc[m] = (acc[m] ?? 0) + n; return acc; }, {}) : undefined;
    return { id: s.id, label: s.label, strategy, mode: toMode(strategy), ...(s.counts ? { counts: s.counts, modeCounts } : {}), ...(s.error ? { error: s.error } : {}) };
  });
  const collapse = (values: Array<string | null>) => !values.length || values.some(v => v == null) ? null : new Set(values).size > 1 || values.includes("mixed") ? "mixed" : values[0];
  const strategy = collapse(surfaces.map(s => s.strategy));
  const mode = collapse(surfaces.map(s => s.mode));
  const implementation = mode && mode !== "mixed" ? (overview?.modes ?? []).find(m => m.mode === mode)?.implementation ?? null : null;
  return { strategy, mode, implementation, surfaces };
}

const surfaces = ["all", "claude-code", "hermes-fleet", "opencode", "codex"];
const roles = ["orchestrator", "subagent", "fast"];
export function validateAction(raw: unknown, overview: StrategyOverview): Action {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid body");
  const r = raw as Record<string, unknown>;
  if (!Object.keys(r).every(k => ["action", "mode", "strategy", "surface", "desk", "arms", "previewId"].includes(k))) throw new Error("Unknown field");
  if (!(["use", "arm", "sweep"] as unknown[]).includes(r.action) || !(["preview", "apply"] as unknown[]).includes(r.mode) || typeof r.strategy !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(r.strategy) || !overview.known.includes(r.strategy)) throw new Error("Invalid action or strategy");
  const action = r.action as Action["action"]; const mode = r.mode as Action["mode"];
  if (r.previewId !== undefined && typeof r.previewId !== "string") throw new Error("Invalid preview");
  if (action === "use") {
    const surface = r.surface ?? "all";
    if (typeof surface !== "string" || !surfaces.includes(surface)) throw new Error("Invalid surface");
    if (surface !== "all" && !overview.surfaces.some(s => s.id === surface && s.switchable && !s.error)) throw new Error("Surface unavailable");
    if (r.arms !== undefined) throw new Error("Unexpected arms");
    if (r.desk !== undefined && (surface !== "hermes-fleet" || typeof r.desk !== "string" || !overview.surfaces.find(s => s.id === "hermes-fleet")?.desks?.some(d => d.profile === r.desk))) throw new Error("Invalid desk");
    return { action, mode, strategy: r.strategy, surface, ...(typeof r.desk === "string" ? { desk: r.desk } : {}), ...(typeof r.previewId === "string" ? { previewId: r.previewId } : {}) };
  }
  if (r.surface !== undefined || r.desk !== undefined || r.strategy === "auto") throw new Error("Invalid action fields");
  const strategy = overview.strategies.find(s => s.name === r.strategy);
  if (!strategy) throw new Error("Unknown strategy");
  if (action === "sweep") { if (r.arms !== undefined) throw new Error("Unexpected arms"); return { action, mode, strategy: r.strategy, ...(typeof r.previewId === "string" ? { previewId: r.previewId } : {}) }; }
  if (!r.arms || typeof r.arms !== "object" || Array.isArray(r.arms) || !Object.keys(r.arms).length) throw new Error("Arms required");
  const arms: Record<string, string> = {};
  for (const [role, label] of Object.entries(r.arms)) {
    if (!roles.includes(role) || typeof label !== "string" || !strategy.roles.find(x => x.role === role)?.arms.some(a => a.label === label)) throw new Error("Invalid arm");
    arms[role] = label;
  }
  return { action, mode, strategy: r.strategy, arms, ...(typeof r.previewId === "string" ? { previewId: r.previewId } : {}) };
}
export function actionArgs(action: Action): string[] {
  const args = action.action === "sweep" ? ["strategy", "sweep", "--strategy", action.strategy] : ["strategy", action.action, action.strategy];
  if (action.action === "use") { args.push("--surface", action.surface ?? "all"); if (action.desk) args.push("--desk", action.desk); }
  if (action.action === "arm") for (const role of roles) if (action.arms?.[role]) args.push(`${role}=${action.arms[role]}`);
  if (action.mode === "apply") args.push(action.action === "sweep" ? "--apply" : "--yes");
  return args;
}
export function createPreviews(now: () => number = Date.now) {
  const entries = new Map<string, { hash: string; expires: number }>();
  const hash = (action: Action) => createHash("sha256").update(JSON.stringify(actionArgs({ ...action, mode: "preview" }))).digest("hex");
  return {
    issue(action: Action) { for (const [id, entry] of entries) if (entry.expires <= now()) entries.delete(id); const id = randomUUID(); const expires = now() + 600_000; entries.set(id, { hash: hash(action), expires }); return { previewId: id, expiresAt: new Date(expires).toISOString() }; },
    consume(action: Action) { if (!action.previewId) return false; const entry = entries.get(action.previewId); entries.delete(action.previewId); return !!entry && entry.expires > now() && entry.hash === hash(action); }
  };
}
