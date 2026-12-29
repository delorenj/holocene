import { num, pct, stamp, wording, type Run } from "./model";

export function RunFacts({ run }: { run: Run }) {
  return <>
    <p>{stamp(run.timing.admitted_at)} · {run.source.project_id ?? "project unknown"} · {run.source.carrier ?? "agent unknown"}</p>
    <p className="ev-trigger">{run.evaluator.id} · {run.trigger.event_type ?? "trigger unknown"}</p>
    <p><strong>{wording(run.status)}</strong>{run.reason && <> · {wording(run.reason)}</>}{run.retrying && " · retrying"}</p>
    <ul>{run.results.map(b => <li key={b.bucket_id}>{b.bucket_id}: {wording(b.disposition)} · {pct(b.probability)} against {pct(b.threshold)}{b.reason && ` · ${wording(b.reason)}`}</li>)}</ul>
    <p className="ev-muted">{num(run.usage.attempts)} requests · input {num(run.usage.input_tokens)} / output {num(run.usage.output_tokens)} tokens · {num(run.usage.latency_ms_total)} ms request time</p>
  </>;
}
export function LogTable({ runs, loading, onSelect }: { runs: Run[]; loading: boolean; onSelect: (run: Run) => void }) {
  if (!runs.length) return <p>{loading ? "Loading evaluations…" : "No cycles match this window and filters."}</p>;
  return <ol className="ev-log">{runs.map(run => <li key={run.evaluation_id}>
    <button className="ev-row" onClick={() => onSelect(run)} aria-label={`Inspect ${wording(run.status)} evaluation at ${stamp(run.timing.admitted_at)}`}><RunFacts run={run} /><span className="ev-inspect">Inspect details →</span></button>
  </li>)}</ol>;
}
