import { execFile } from "node:child_process";
import { homedir } from "node:os";
import type { FastifyInstance } from "fastify";
import { fetch as undiciFetch } from "undici";
import { candystoreBaseUrl } from "./candystore-url.js";
import { swr } from "./swr.js";
import { actionArgs, createPreviews, globalStrategy, projectAllowance, roleRows, rollups, validateAction, type StrategyOverview } from "./gateway-model.js";

type RunnerResult = { stdout: string; stderr: string; exitCode: number };
type Dependencies = { run: (args: string[], timeout: number) => Promise<RunnerResult>; fetch: typeof undiciFetch; now: () => number; prometheus: string; candystore: string; candybar: string };
export function defaultGatewayDeps(): Dependencies {
  const home = homedir();
  return { now: Date.now, fetch: undiciFetch, prometheus: (process.env.PROMETHEUS_URL ?? "http://127.0.0.1:9472").replace(/\/$/, ""), candystore: candystoreBaseUrl(), candybar: (process.env.CANDYBAR_API_URL ?? "https://candybar.delo.sh").replace(/\/$/, ""), run: (args, timeout) => new Promise(resolve => {
    execFile(process.env.TOKIES_BIN ?? `${home}/.cargo/bin/tokies`, args, { timeout, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, PATH: `${home}/.cargo/bin:${home}/.local/share/mise/shims:${home}/.local/bin:${process.env.PATH ?? ""}` } }, (error, stdout, stderr) => resolve({ stdout, stderr, exitCode: error ? (typeof error.code === "number" ? error.code : 1) : 0 }));
  }) };
}

type SourceName = "tokies" | "prometheus" | "candystore" | "candybar";
function source<T>(name: SourceName, build: () => Promise<T>, freshMs: number, now: () => number) {
  let error: string | undefined;
  const cache = swr(async () => { try { const value = await build(); error = undefined; return { value, at: now() }; } catch (e) { error = e instanceof Error ? e.message : String(e); throw e; } }, { freshMs, maxStaleMs: 600_000, now });
  return { invalidate: cache.invalidate, async get() { try { const item = await cache.get(); const ageSeconds = Math.max(0, (now() - item.at) / 1000); return { value: item.value, status: { name, state: (error || ageSeconds * 1000 >= freshMs ? "stale" : "ok") as "ok" | "stale", ageSeconds, ...(error ? { detail: error } : {}) } }; } catch (e) { return { value: undefined, status: { name, state: "down" as const, detail: e instanceof Error ? e.message : String(e) } }; } } };
}
export function createGateway(deps: Dependencies = defaultGatewayDeps()) {
  async function json(url: string): Promise<any> { const r = await deps.fetch(url, { signal: AbortSignal.timeout(12_000), headers: { accept: "application/json" } }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }
  const overview = source("tokies", async () => { const r = await deps.run(["strategy", "overview"], 30_000); if (r.exitCode) throw new Error(`tokies exited ${r.exitCode}`); const v = JSON.parse(r.stdout) as StrategyOverview; if (!Array.isArray(v.known) || !Array.isArray(v.strategies) || !Array.isArray(v.surfaces)) throw new Error("Invalid overview"); return v; }, 15_000, deps.now);
  const prometheus = source("prometheus", async () => {
    const query = async (expr: string, at?: number) => { const p = new URLSearchParams({ query: expr }); if (at !== undefined) p.set("time", String(at)); const data = await json(`${deps.prometheus}/api/v1/query?${p}`); if (data.status !== "success" || !Array.isArray(data.data?.result)) throw new Error("Invalid Prometheus response"); return data.data.result as Array<{ metric: Record<string, string>; value: [number, string] }>; };
    const now = deps.now() / 1000; const midnight = Math.floor(now / 86400) * 86400;
    const bucket = async (end: number, interval: string) => {
      const [requests, cost, tokens] = await Promise.all([
        query(`sum by (strategy,outcome) (increase(automaticai_llm_spend_requests_total[${interval}]))`, end),
        query(`sum by (strategy) (increase(automaticai_llm_spend_cost_usd_total[${interval}]))`, end),
        query(`sum by (strategy,token_kind) (increase(automaticai_llm_spend_tokens_total[${interval}]))`, end)
      ]);
      return rollups([{ kind: "requests", series: requests }, { kind: "cost", series: cost }, { kind: "tokens", series: tokens }]);
    };
    const dailyP = Promise.all(Array.from({ length: 7 }, (_, i) => { const start = midnight - (6 - i) * 86400; const end = i === 6 ? now : start + 86400; return bucket(end, i === 6 ? `${Math.max(1, Math.floor(now - start))}s` : "1d").then(rows => rows.map(({ at: _at, ...row }) => ({ ...row, day: new Date(start * 1000).toISOString().slice(0, 10) }))); }));
    const weeklyP = Promise.all(Array.from({ length: 4 }, (_, i) => { const end = now - (3 - i) * 604800; return bucket(end, "7d").then(rows => rows.map(({ at: _at, ...row }) => ({ ...row, weekStart: new Date((end - 604800) * 1000).toISOString() }))); }));
    const allowanceP = Promise.all(["remaining_percent", "reset_timestamp_seconds", "observation_timestamp_seconds"].map(s => query(`automaticai_llm_allowance_${s}`)));
    const [daily, weekly, [remaining, reset, observed]] = await Promise.all([dailyP, weeklyP, allowanceP]);
    const key = (m: Record<string,string>) => JSON.stringify([m.provider, m.account, m.window, m.limit_id]);
    const resets = new Map(reset.map(s => [key(s.metric), Number(s.value[1])])); const observations = new Map(observed.map(s => [key(s.metric), Number(s.value[1])]));
    const date = (n?: number) => n && Number.isFinite(n) ? new Date(n * 1000).toISOString() : undefined;
    const allowance = remaining.map(s => ({ plan: s.metric.provider ?? s.metric.limit_id ?? "unknown", account: s.metric.account, window: s.metric.window, remainingPercent: Number(s.value[1]), resetAt: date(resets.get(key(s.metric))), observedAt: date(observations.get(key(s.metric))) }));
    return { daily: daily.flat(), weekly: weekly.flat(), allowance };
  }, 30_000, deps.now);
  const candystore = source("candystore", async () => { const [day, week, top] = await Promise.all([json(`${deps.candystore}/spend/strategy?since=1d`), json(`${deps.candystore}/spend/strategy?since=7d`), json(`${deps.candystore}/spend/top?since=7d&by=root&limit=10`)]); if (![day, week, top].every(v => Array.isArray(v.rows))) throw new Error("Invalid Candystore response"); return { byRole: { day: roleRows(day.rows), week: roleRows(week.rows) }, topRoots: top.rows.map((r: any) => ({ key: r.key ?? null, kind: r.kind ?? null, title: r.title ?? null, requests: r.requests, errors: r.errors, costUsd: r.cost_usd, valuePoints: r.value_points ?? null, usdPerPoint: r.usd_per_point ?? null })) }; }, 30_000, deps.now);
  const candybar = source("candybar", async () => { const list = await json(`${deps.candybar}/candybars`); const rows = Array.isArray(list) ? list : list.candybars; if (!Array.isArray(rows)) throw new Error("Invalid Candybar list"); const job = rows.find((r: any) => r.name === "gateway-strategy-sweep"); if (!job) throw new Error("Sweep job not found"); const history = await json(`${deps.candybar}/candybars/${encodeURIComponent(job.id)}/invocations?limit=10`); if (!Array.isArray(history.invocations)) throw new Error("Invalid Candybar history"); return { job: "gateway-strategy-sweep", runs: history.invocations.slice(0, 10).map((r: any) => ({ at: r.startedAt, state: r.result ?? "running", ...(typeof r.runtimeMs === "number" ? { durationSeconds: r.runtimeMs / 1000 } : {}) })) }; }, 30_000, deps.now);
  const previews = createPreviews(deps.now); let busy = false;
  return {
    async payload() { const [o, p, c, b] = await Promise.all([overview.get(), prometheus.get(), candystore.get(), candybar.get()]); return { generatedAt: new Date(deps.now()).toISOString(), sources: [o.status, p.status, c.status, b.status], ...(o.value ? { overview: o.value } : {}), global: globalStrategy(o.value), allowance: projectAllowance(p.value?.allowance ?? [], deps.now()), rollups: { daily: p.value?.daily ?? [], weekly: p.value?.weekly ?? [], byRole: c.value?.byRole ?? { day: [], week: [] } }, topRoots: c.value?.topRoots ?? [], sweep: b.value ?? null }; },
    async action(body: unknown, identity?: string) {
      const problem = (status: number, code: string, detail: string) => ({ status, body: { type: "about:blank", title: code, status, detail, code } });
      const candidate = body as { mode?: unknown } | null;
      if (candidate?.mode === "apply" && !identity?.trim()) return problem(403, "GW_NO_IDENTITY", "Authenticated identity required");
      if (busy) return problem(409, "GW_BUSY", "Another action is running");
      busy = true;
      try {
        const o = await overview.get(); if (!o.value || o.status.state !== "ok") return problem(400, "GW_USAGE", "Current strategy overview unavailable");
        let action; try { action = validateAction(body, o.value); } catch (e) { return problem(400, "GW_USAGE", e instanceof Error ? e.message : "Invalid action"); }
        if (action.mode === "apply" && !previews.consume(action)) return problem(409, "GW_PREVIEW_REQUIRED", "Matching unexpired preview required");
        const args = actionArgs(action); const result = await deps.run(args, action.mode === "apply" ? 300_000 : 120_000);
        let parsed: unknown; let validJson = true; try { parsed = JSON.parse(result.stdout); } catch { validJson = false; parsed = { stdout: result.stdout.slice(-4000), stderr: result.stderr.slice(-4000) }; }
        if (action.mode === "apply") overview.invalidate();
        const parsedOk = validJson && !!parsed && typeof parsed === "object" && !("ok" in parsed && (parsed as { ok?: unknown }).ok === false) && !("surfaces" in parsed && Array.isArray((parsed as { surfaces?: unknown }).surfaces) && ((parsed as { surfaces: Array<{ ok?: boolean }> }).surfaces).some(s => s.ok === false));
        const ok = result.exitCode === 0 && parsedOk;
        const issued = action.mode === "preview" && ok ? previews.issue(action) : {};
        return { status: 200, body: { ok, mode: action.mode, action: action.action, command: ["tokies", ...args].map(s => /^[a-zA-Z0-9_./=-]+$/.test(s) ? s : JSON.stringify(s)).join(" "), exitCode: result.exitCode, result: parsed, ...issued } };
      } finally { busy = false; }
    }
  };
}
export function registerGatewayRoutes(app: FastifyInstance, gateway = createGateway()) {
  app.get("/api/modules/gateway", async (_request, reply) => reply.header("Cache-Control", "no-store").send(await gateway.payload()));
  app.post("/api/modules/gateway/actions", async (request, reply) => { const header = request.headers["x-forwarded-user"]; const result = await gateway.action(request.body, typeof header === "string" ? header : undefined); reply.header("Cache-Control", "no-store"); if (result.status !== 200) reply.type("application/problem+json"); return reply.code(result.status).send(result.body); });
}
