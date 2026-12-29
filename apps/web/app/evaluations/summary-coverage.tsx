import { num, pct, reasonText, stamp, wording, type Run } from "./model";

type Obj = Record<string, any>;
export type Overview = {
  list: { evaluations: Run[]; next: string | null } | null;
  summary: Obj | null;
  configured: { evaluators: Obj[] } | null;
  errors: Obj[];
};

export function Summary({ summary }: { summary?: Obj | null }) {
  if (!summary) return null;
  const { cycles, usage, attempts, latency_ms: latency } = summary;
  const tokens = usage.input_tokens == null || usage.output_tokens == null ? null : usage.input_tokens + usage.output_tokens;
  const metrics: [string, string, string?][] = [
    [num(cycles.total), "turns handled", `${num(cycles.evaluated)} reached the model`],
    [num(cycles.per_minute), "per minute", cycles.per_minute_since ? `since ${stamp(cycles.per_minute_since)}` : undefined],
    [num(tokens), "tokens", `reported by ${num(usage.attempts_with_tokens)} of ${num(usage.attempts)} requests`],
    [num(tokens != null && cycles.evaluated ? Math.round(tokens / cycles.evaluated) : null), "tokens per evaluated turn"],
    [usage.cost_usd == null ? "Not reported" : `$${num(usage.cost_usd)}`, "cost", usage.cost_usd == null ? "the provider sends no price" : `reported by ${num(usage.attempts_with_cost)} requests`],
    [latency.p50 == null ? "unknown" : `${num(latency.p50)} ms`, "typical request", latency.p95 == null ? undefined : `slowest 5%: ${num(latency.p95)} ms or more${latency.samples < latency.attempts ? `, from ${num(latency.samples)} of ${num(latency.attempts)} requests` : ""}`],
    [num(attempts.failed), "failed requests", attempts.unknown ? `${num(attempts.unknown)} with unknown outcome` : undefined],
  ];
  return <section aria-label="Totals for this window">
    <dl className="ev-summary">{metrics.map(([value, label, note]) => <div key={label}><dt>{label}</dt><dd>{value}</dd>{note && <dd className="ev-small">{note}</dd>}</div>)}</dl>
    {summary.reasons?.length > 0 && <p className="ev-note">Not evaluated, or not finished: {summary.reasons.map((r: Obj) => `${reasonText(r.reason)} (${num(r.count)})`).join(", ")}.</p>}
  </section>;
}

const support: Record<string, string> = { supported: "Yes", partial: "Partly", unsupported: "No" };

/** What is watched: the configured side and what was really seen are kept apart on purpose. */
export function Coverage({ summary, configured, onProject }: { summary?: Obj | null; configured?: Overview["configured"]; onProject: (id: string) => void }) {
  const observed: Obj[] = summary?.coverage ?? [];
  const evaluators: Obj[] = configured?.evaluators ?? [];
  const sources: Obj[] = evaluators.flatMap(e => (e.sources ?? []).map((s: Obj) => ({ ...s, evaluator: e.id })));
  const names = [...new Set([...observed.map(c => c.cli), ...sources.map(s => s.carrier)])];
  const counts = (evaluator: string, id: string) => (summary?.buckets ?? []).filter((b: Obj) => b.evaluator === evaluator && b.bucket_id === id);
  const total = (rows: Obj[], key: string) => summary ? rows.reduce((sum, row) => sum + row[key], 0) : null;
  return <>
    <section className="hub-panel"><header className="hub-panel-head"><h2>What is evaluated</h2></header><div className="hub-panel-body">
      {!configured && <p className="ev-note">The configuration cannot be read right now.</p>}
      {configured && <p>The counts follow the filters above, and cover only the bucket as it is defined now.</p>}
      {evaluators.map(e => <div key={e.id}>
        <p><b>{e.id}</b> runs once for each {e.trigger_event_types.join(" or ")} event. {e.activated_at ? `Recording since ${stamp(e.activated_at)}.` : "It has not recorded anything yet."}</p>
        <div className="ev-table"><table><thead><tr><th>Bucket</th><th>On</th><th>Looks for</th><th>Needs</th><th>Matched</th><th>No match</th><th>Your verdicts</th></tr></thead>
          <tbody>{e.buckets.map((b: Obj) => {
            const all = counts(e.id, b.id), rows = all.filter((r: Obj) => r.bucket_sha256 === b.sha256), older = all.filter((r: Obj) => r.bucket_sha256 !== b.sha256);
            return <tr key={b.id}><th scope="row">{b.id}{older.length > 0 && <span className="ev-small">Earlier wording: {num(total(older, "matched"))} matched, {num(total(older, "no_match"))} did not</span>}</th><td>{b.enabled ? "On" : "Off"}</td><td>{b.description}</td><td>{pct(b.threshold)}</td>
              <td>{num(total(rows, "matched"))}</td><td>{num(total(rows, "no_match"))}</td>
              <td>{summary ? `${num(total(rows, "valid"))} right, ${num(total(rows, "invalid"))} wrong` : "unknown"}</td></tr>;
          })}</tbody></table></div>
      </div>)}
    </div></section>
    <section className="hub-panel"><header className="hub-panel-head"><h2>Agents</h2></header><div className="hub-panel-body">
      <p>“Can be read” is what the evaluator is built for. The counts are what really happened in this window. They follow only the time and agent filters.</p>
      {!summary && <p className="ev-note">The counts cannot be read right now.</p>}
      <div className="ev-table"><table><thead><tr><th>Agent</th><th>Can be read</th><th>Turns finished</th><th>Eligible</th><th>Evaluated</th><th>Last seen</th><th>Last evaluated</th></tr></thead>
        <tbody>{names.map(name => {
          const c = observed.find(x => x.cli === name);
          const known = sources.filter(s => s.carrier === name);
          const zero = summary ? 0 : null;
          return <tr key={name ?? "unknown"}><th scope="row">{name ?? "Unknown agent"}</th>
            <td>{known.length ? known.map(s => <div key={s.evaluator}>{evaluators.length > 1 && `${s.evaluator}: `}{support[s.support] ?? s.support}{s.note && <span className="ev-small">{s.note}</span>}</div>) : "Not configured"}</td>
            <td>{num(c?.observed_completed ?? zero)}</td><td>{num(c ? c.admitted - c.excluded - c.gap - c.rejected : zero)}</td><td>{num(c?.evaluated ?? zero)}</td>
            <td>{c?.last_observed_at ? stamp(c.last_observed_at) : "Not in this window"}</td><td>{c?.last_evaluated_at ? stamp(c.last_evaluated_at) : "Not in this window"}</td></tr>;
        })}</tbody></table></div>
    </div></section>
    {summary?.projects?.length > 0 && <section className="hub-panel"><header className="hub-panel-head"><h2>Projects</h2></header><div className="hub-panel-body">
      <p>Every project is included. Choose one to filter the log.</p>
      <div className="hub-chips">{summary!.projects.map((p: Obj) => <button type="button" className="hub-chip ev-chip" key={p.project_id ?? "none"} onClick={() => onProject(p.project_id ?? "none")}>
        {p.project_id ?? "No project"}: {num(p.evaluated)} of {num(p.cycles)} evaluated</button>)}</div>
    </div></section>}
  </>;
}
