import { num, pct, reasonText, stamp, tone, wording, type Bucket, type Run } from "./model";

export function Outcome({ bucket }: { bucket: Bucket }) {
  const scored = bucket.probability != null;
  return <span className={`ev-outcome is-${bucket.disposition}`}>
    <b>{bucket.bucket_id}</b> {wording(bucket.disposition)}
    {scored && <span> {pct(bucket.probability)} (needs {pct(bucket.threshold)})</span>}
  </span>;
}

export function Usage({ run }: { run: Run }) {
  const { attempts, input_tokens, output_tokens, latency_ms_total } = run.usage;
  if (!attempts) return <>{run.results.some(b => b.probability != null) ? "Requests were not recorded" : "No model request"}</>;
  return <>{num(attempts)} {attempts === 1 ? "request" : "requests"}, {num(input_tokens)} in / {num(output_tokens)} out tokens, {num(latency_ms_total)} ms</>;
}

export function LogTable({ runs, state, onSelect }: { runs: Run[]; state: "loading" | "unavailable" | "ready"; onSelect: (run: Run) => void }) {
  if (!runs.length) {
    if (state === "loading") return <p className="ev-note">Loading evaluations…</p>;
    if (state === "unavailable") return <p className="ev-note">The log cannot be read right now. New evaluations still appear here as they happen.</p>;
    return <p className="ev-note">No evaluation in this window matches these filters.</p>;
  }
  return <ol className="ev-log">{runs.map(run => {
    const buckets = run.results.filter(b => b.disposition !== "disabled");
    return <li key={run.evaluation_id}>
      <button type="button" className="ev-row" onClick={() => onSelect(run)}>
        <time dateTime={run.timing.admitted_at}>{stamp(run.timing.admitted_at)}</time>
        <span className="ev-where"><b>{run.source.project_id ?? "No project"}</b><span>{run.source.carrier ?? "Unknown agent"}</span></span>
        <span className="ev-status"><span className={`hub-tag ${tone(run.status)}`}>{wording(run.status)}</span>
          {run.reason && <span>{reasonText(run.reason)}</span>}{run.retrying && <span>Retrying</span>}</span>
        <span className="ev-outcomes">{buckets.map(b => <Outcome key={b.bucket_id} bucket={b} />)}</span>
        <span className="ev-usage"><Usage run={run} /></span>
      </button>
    </li>;
  })}</ol>;
}
