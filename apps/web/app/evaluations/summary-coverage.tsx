import { num, stamp } from "./model";
type Obj = Record<string, any>;
export type Overview = { list: { evaluations: import("./model").Run[]; next: string | null } | null; summary: Obj | null; configured: { evaluators: Obj[] } | null; errors: Obj[] };
export function Summary({ summary }: { summary?: Obj | null }) {
  const cycles = summary?.cycles, usage = summary?.usage;
  const tokens = usage?.input_tokens != null && usage?.output_tokens != null && cycles?.evaluated ? num((usage.input_tokens + usage.output_tokens) / cycles.evaluated) : "unknown";
  const metrics = [[num(cycles?.total), "cycles"], [num(cycles?.evaluated), "evaluated"], [num(cycles?.per_minute), "cycles / minute"], [num(summary?.attempts?.total), "requests"], [tokens, "tokens / evaluated cycle"], [usage?.cost_usd == null ? "not reported" : `$${num(usage.cost_usd)}`, "reported cost"], [`${num(summary?.latency_ms?.p50)} / ${num(summary?.latency_ms?.p95)} ms`, "latency p50 / p95"]];
  return <section aria-label="Window summary"><div className="ev-summary">{metrics.map(([value, label]) => <div key={label}><strong>{value}</strong><span>{label}</span></div>)}</div><p className="ev-muted">Token totals reported by {num(usage?.attempts_with_tokens)} of {num(usage?.attempts)} requests; cost reported by {num(usage?.attempts_with_cost)}. Rate since {stamp(cycles?.per_minute_since)}.</p></section>;
}
export function Coverage({ summary, configured }: { summary?: Obj | null; configured?: Overview["configured"] }) {
  const coverage: Obj[] = summary?.coverage ?? [];
  const sources: Obj[] = configured?.evaluators?.flatMap(e => (e.sources ?? []).map((s: Obj) => ({ ...s, evaluator: e.id }))) ?? [];
  const names = [...new Set([...coverage.map(c => c.cli), ...sources.map(s => s.carrier)])];
  return <section><h2>Agent coverage</h2><p>Configured support and observed activity are different; silence does not mean an agent is covered. Counts cover the selected window.</p>
    {!summary && <p>Observed coverage unavailable.</p>}{!configured && <p>Configured coverage unavailable.</p>}
    <div className="ev-table"><table><thead><tr><th>Agent</th><th>Configured</th><th>Observed started / completed</th><th>Eligible</th><th>Evaluated</th><th>Last observed</th><th>Last evaluated</th></tr></thead><tbody>{names.map(name => {
      const c = coverage.find(x => x.cli === name);
      const support = sources.filter(x => x.carrier === name).map(x => `${x.evaluator}: ${x.support}`).join(", ");
      const eligible = c && [c.admitted, c.excluded, c.gap, c.rejected].every(x => typeof x === "number") ? c.admitted - c.excluded - c.gap - c.rejected : null;
      return <tr key={name ?? "unknown"}><th scope="row">{name ?? "unknown"}</th><td>{support || "unknown"}</td><td>{num(c?.observed_started)} / {num(c?.observed_completed)}</td><td>{num(eligible)}</td><td>{num(c?.evaluated)}</td><td>{stamp(c?.last_observed_at)}</td><td>{stamp(c?.last_evaluated_at)}</td></tr>;
    })}</tbody></table></div></section>;
}
