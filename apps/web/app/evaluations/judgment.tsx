"use client";
import { useState } from "react";
import { submitEvaluationAssessment } from "../operator-auth/operator-auth";
import { standing, verdictText, type Assessment, type Run } from "./model";

type Draft = { assessment_id: string; revision: number; bucket_id: string | null; verdict: string; rationale: string | null; supersedes: string | null };
const verdicts = ["valid", "invalid", "uncertain"];
const key = (id: string) => `evaluation-assessment:${id}`;
function readDraft(id: string): Draft | undefined {
  try { const value = sessionStorage.getItem(key(id)); return value ? JSON.parse(value) as Draft : undefined; } catch { return undefined; }
}
function saveDraft(id: string, value?: Draft) {
  try { if (value) sessionStorage.setItem(key(id), JSON.stringify(value)); else sessionStorage.removeItem(key(id)); } catch { /* the mounted state still has it */ }
}

/** The answers that mean this draft can never be stored, so holding on to it would block every later verdict. */
export const refused = (status: number) => status === 400 || status === 404 || status === 409;

export function Judgment({ run, token, assessments, onSaved }: { run: Run; token: string; assessments: Assessment[]; onSaved: () => void }) {
  const asked = run.results.filter(b => b.disposition !== "disabled");
  const [bucket, setBucket] = useState(asked.length === 1 ? asked[0].bucket_id : "");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<Draft | undefined>(() => readDraft(run.evaluation_id));
  const [busy, setBusy] = useState(false);
  const earlier = standing(assessments).get(bucket || null);

  const send = async (draft: Draft) => {
    // Kept until the answer arrives: a retry must carry the same ID, or one verdict could be stored twice.
    setPending(draft); saveDraft(run.evaluation_id, draft); setBusy(true); setMessage("");
    const done = () => { setPending(undefined); saveDraft(run.evaluation_id); };
    try {
      const res = await submitEvaluationAssessment(`/api/modules/evaluations/private/${run.evaluation_id}/assessments`, draft, token);
      if (refused(res.status)) { done(); setMessage("That verdict was not accepted. The evaluation may have changed; check it and choose again."); onSaved(); return; }
      if (res.status === 401 || res.status === 403) { setMessage("Your sign-in has expired. Close this panel, sign in again, then retry."); return; }
      if (!res.ok) throw new Error();
      done(); setNote(""); setMessage(`Saved: ${verdictText(draft.verdict)}.`); onSaved();
    } catch { setMessage("It is not certain that this was saved. Retrying is safe: it is stored only once."); }
    finally { setBusy(false); }
  };
  const choose = (verdict: string) => void send({ assessment_id: crypto.randomUUID(), revision: run.revision, bucket_id: bucket || null, verdict, rationale: note.trim() || null, supersedes: earlier?.assessment_id ?? null });

  return <section className="ev-section ev-judgment"><h3>Was this right?</h3>
    {pending ? <><p>Not confirmed yet: {verdictText(pending.verdict)}, for {pending.bucket_id ?? "the whole evaluation"}.</p>
      <button type="button" className="hub-btn" disabled={busy} onClick={() => void send(pending)}>{busy ? "Saving…" : "Retry"}</button></> : <>
      <label>About<select value={bucket} onChange={e => setBucket(e.target.value)}><option value="">The whole evaluation</option>{asked.map(b => <option key={b.bucket_id} value={b.bucket_id}>{b.bucket_id}</option>)}</select></label>
      <label>Note (optional)<textarea maxLength={4000} value={note} onChange={e => setNote(e.target.value)} /></label>
      <div className="ev-actions">{verdicts.map(value => <button type="button" className="hub-btn" key={value} aria-pressed={earlier?.verdict === value} onClick={() => choose(value)}>{verdictText(value)}</button>)}</div>
      {earlier && <p className="ev-small">You already said {verdictText(earlier.verdict).toLowerCase()}. A new verdict replaces it.</p>}</>}
    <p role="status">{message}</p>
  </section>;
}
