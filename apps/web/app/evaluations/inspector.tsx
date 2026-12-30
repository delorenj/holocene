"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { operatorSignIn, readGenesisPrivate } from "../operator-auth/operator-auth";
import { Outcome, Usage } from "./log-table";
import { Judgment } from "./judgment";
import { num, pct, reasonText, stamp, standing, tone, verdictText, wording, type Run } from "./model";

type Obj = Record<string, any>;

const textNames: Record<string, string> = { prior_reply: "Earlier reply", prompt: "Prompt", reply: "Reply", prompt_text: "Prompt", reply_text: "Reply" };
const roles: Record<string, string> = { trigger: "The finished turn", start: "The start of that turn", prior: "The turn before", conflict: "A conflicting copy" };

function Texts({ value }: { value: Obj }) {
  const known = Object.keys(textNames).filter(key => typeof value[key] === "string");
  return <>{known.map(key => <figure className="ev-text" key={key}><figcaption>{textNames[key]}</figcaption><pre tabIndex={0}>{value[key]}</pre></figure>)}</>;
}

function Raw({ label, value }: { label: string; value: unknown }) {
  return <details className="ev-raw"><summary>{label}</summary><pre tabIndex={0}>{JSON.stringify(value, null, 2)}</pre></details>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="ev-section"><h3>{title}</h3>{children}</section>;
}

export function Evidence({ data }: { data: Obj }) {
  const run: Run = data.run;
  const asked = run.results.filter(r => r.disposition !== "disabled");
  // Every request of a cycle carries the same excerpt; only the questions differ.
  const inputs: Obj[] = data.model_inputs;
  const current = standing(data.assessments);
  return <>
    <Section title="What the model read">
      {inputs.length ? <><p>This is exactly what was sent, and all the model knew.</p>
        {run.input?.gaps.includes("messages_in_between") && <p>After this prompt the agent also received automated messages, and this one reply answers all of it.</p>}<Texts value={inputs[0].request.state?.conversation ?? {}} />
        <Raw label={`Full request${inputs.length > 1 ? `s (${inputs.length})` : ""}`} value={inputs.map(i => i.request)} /></>
        : asked.some(r => r.probability != null) ? <p>This turn was judged before requests were kept, so what was sent is unknown.</p>
        : <p>Nothing was sent to the model{run.reason ? `: ${reasonText(run.reason).toLowerCase()}` : ""}.</p>}
    </Section>
    <Section title="What it was asked, and what it answered">
      {asked.map(result => {
        const question = data.definitions.find((d: Obj) => d.id === result.bucket_id);
        const verdict = current.get(result.bucket_id);
        return <article className="ev-question" key={result.bucket_id}>
          <p className="ev-outcomes"><Outcome bucket={result} /></p>
          {result.reason && <p>{reasonText(result.reason)}</p>}
          {question ? <><p>{question.instructions}</p>
            <dl><dt>Counts as a match</dt><dd>{question.criteria?.true}</dd><dt>Does not count</dt><dd>{question.criteria?.false}</dd></dl>
            <p className="ev-small">Version {question.version}, needs {pct(question.threshold)}</p></> : <p>The question text is not available.</p>}
          {verdict && <p><b>You said{verdict.evaluation_revision < run.revision && ` about revision ${verdict.evaluation_revision}`}: {verdictText(verdict.verdict)}</b>{verdict.rationale && `. ${verdict.rationale}`}</p>}
        </article>;
      })}
      {!asked.length && <p>No bucket was asked.</p>}
    </Section>
    <Section title="The conversation around it">
      <p>The stored source events. The model did not see anything here that is not also under “What the model read”.</p>
      {data.sources.map((s: Obj, i: number) => <details className="ev-raw" key={`${s.event_id}-${i}`}>
        <summary>{roles[s.role] ?? s.role}, {stamp(s.time)}
          {s.state !== "available" && <span className="hub-tag is-stuck">{s.state === "missing" ? "Text missing" : "Text cut short"}</span>}
          {s.conflicted && <span className="hub-tag is-broken">Copies disagree</span>}</summary>
        {s.content ? <Texts value={s.content} /> : <p>No text was stored for this event.</p>}
        <p className="ev-small">Event {s.event_id}</p></details>)}
      {!data.sources.length && <p>No source events were kept for this cycle.</p>}
    </Section>
    <Section title="Requests">
      {run.attempts.length ? <div className="ev-table"><table><thead><tr><th>Started</th><th>Outcome</th><th>Model</th><th>Tokens in / out</th><th>Time</th></tr></thead>
        <tbody>{run.attempts.map(a => <tr key={a.attempt_id}><td>{stamp(a.started_at)}</td><td>{a.outcome === "succeeded" ? "Answered" : a.outcome === "failed" ? `Failed: ${reasonText(a.error_code)}` : "Unknown"}</td>
          <td>{a.returned_model ?? a.requested_model}</td><td>{num(a.input_tokens)} / {num(a.output_tokens)}</td><td>{num(a.latency_ms)} ms</td></tr>)}</tbody></table></div> : <p>{asked.some(r => r.probability != null) ? "The requests were not recorded." : "No request was made."}</p>}
      {run.usage.attempts > run.attempts.length && <p className="ev-small">Showing the latest {run.attempts.length} of {num(run.usage.attempts)} requests.</p>}
    </Section>
    <Section title="History">
      <ol className="ev-history">{data.revisions.map((r: Obj) => <li key={r.revision}>{stamp(r.recorded_at)}: {wording(r.status)}{r.reason && `, ${reasonText(r.reason).toLowerCase()}`}</li>)}</ol>
      <Raw label="Full record" value={run} />
    </Section>
  </>;
}

export function Inspector({ run, onClose, onChanged }: { run?: Run; onClose: () => void; onChanged: () => void }) {
  const [token, setToken] = useState<string>();
  const [data, setData] = useState<Obj>();
  const [error, setError] = useState("");
  const [button, setButton] = useState<HTMLDivElement | null>(null);
  const clientId = process.env.NEXT_PUBLIC_HOLOCENE_AUTO_GOOGLE_AUDIENCE ?? "";
  const id = run?.evaluation_id;
  const wanted = useRef<string>();
  const opener = useRef<HTMLElement | null>(null);
  wanted.current = id;

  useEffect(() => {
    if (token || !clientId || !button) return;
    const controller = new AbortController();
    const failed = () => { if (!controller.signal.aborted) setError("Google sign-in did not load. Close this panel and open it again."); };
    void operatorSignIn(button, clientId, setToken, failed, controller.signal).catch(failed);
    return () => controller.abort();
  }, [token, clientId, button]);

  const load = useCallback(async () => {
    if (!id || !token) return;
    setError("");
    try {
      const res = await readGenesisPrivate(`/api/modules/evaluations/private/${id}`, token);
      const body = await res.json().catch(() => undefined);
      if (wanted.current !== id) return;
      if (res.status === 401 || res.status === 403) { setToken(undefined); setData(undefined); setError("Your sign-in has expired. Sign in again."); }
      else if (res.status === 404) setError("The evaluator has no private record of this turn.");
      else if (!res.ok || body?.evaluation_id !== id) throw new Error();
      else setData(body);
    } catch { if (wanted.current === id) setError("The private record cannot be read right now."); }
  }, [id, token]);
  useEffect(() => { setData(undefined); setError(""); void load(); }, [load]);

  const shown: Run | undefined = data?.run ?? run;
  return <Dialog.Root open={!!run} onOpenChange={open => { if (!open) { setData(undefined); onClose(); } }}>
    <Dialog.Overlay className="ev-overlay" />
    <Dialog.Content className="ev-panel" onOpenAutoFocus={() => { opener.current = document.activeElement as HTMLElement | null; }} onCloseAutoFocus={() => opener.current?.focus()}>{shown && <>
      <header className="ev-panel-heading"><div>
        <Dialog.Title>{shown.source.project_id ?? "No project"}, {shown.source.carrier ?? "unknown agent"}</Dialog.Title>
        <Dialog.Description>{stamp(shown.timing.admitted_at)}</Dialog.Description></div>
        <Dialog.Close className="hub-btn">Close</Dialog.Close></header>
      <p className="ev-status"><span className={`hub-tag ${tone(shown.status)}`}>{wording(shown.status)}</span>{shown.reason && <span>{reasonText(shown.reason)}</span>}{shown.retrying && <span>Retrying</span>}</p>
      <p className="ev-outcomes">{shown.results.filter(b => b.disposition !== "disabled").map(b => <Outcome key={b.bucket_id} bucket={b} />)}</p>
      <p className="ev-small"><Usage run={shown} /></p>
      {error && <p role="alert">{error} {token && <button type="button" className="hub-btn is-ghost" onClick={() => void load()}>Try again</button>}</p>}
      {!token && (clientId ? <><p>Sign in to read the conversation and record your verdict.</p><div ref={setButton} /></> : <p>Sign-in is not set up on this site, so the conversation cannot be shown.</p>)}
      {token && !data && !error && <p>Loading the conversation…</p>}
      {data && token && <><Judgment key={id} run={data.run} token={token} assessments={data.assessments} onSaved={() => { void load(); onChanged(); }} /><Evidence data={data} /></>}
      <p className="ev-small">Evaluation {shown.evaluation_id}, revision {shown.revision}</p>
    </>}</Dialog.Content>
  </Dialog.Root>;
}
