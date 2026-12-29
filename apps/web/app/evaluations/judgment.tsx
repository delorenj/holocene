"use client";
import { useState } from "react";
import { submitEvaluationAssessment } from "../operator-auth/operator-auth";
import type { Run } from "./model";
type Assessment = { assessment_id: string; bucket_id: string | null; supersedes?: string | null };
type Draft = { assessment_id: string; revision: number; bucket_id: string | null; verdict: string; rationale: string | null; supersedes: string | null };
const key = (id: string) => `evaluation-assessment:${id}`;
function readDraft(id: string): Draft | undefined {
  try { const value = sessionStorage.getItem(key(id)); return value ? JSON.parse(value) as Draft : undefined; } catch { return undefined; }
}
function saveDraft(id: string, value?: Draft) {
  try { if (value) sessionStorage.setItem(key(id), JSON.stringify(value)); else sessionStorage.removeItem(key(id)); } catch { /* state still survives while mounted */ }
}
export function Judgment({ run, token, assessments, onSaved }: { run: Run; token: string; assessments: Assessment[]; onSaved: () => void }) {
  const [bucket, setBucket] = useState(""); const [note, setNote] = useState("");
  const [message, setMessage] = useState(""); const [pending, setPending] = useState<Draft | undefined>(() => readDraft(run.evaluation_id)); const [busy, setBusy] = useState(false);
  const send = async (verdict: string) => {
    const superseded = new Set(assessments.map(a => a.supersedes).filter(Boolean));
    const prior = [...assessments].reverse().find(a => (a.bucket_id ?? "") === bucket && !superseded.has(a.assessment_id));
    const body: Draft = pending ?? { assessment_id: crypto.randomUUID(), revision: run.revision, bucket_id: bucket || null, verdict, rationale: note || null, supersedes: prior?.assessment_id ?? null };
    setPending(body); saveDraft(run.evaluation_id, body); setBusy(true);
    try {
      const res = await submitEvaluationAssessment(`/api/modules/evaluations/private/${run.evaluation_id}/assessments`, body, token);
      if (!res.ok) throw new Error();
      const result = await res.json(); setPending(undefined); saveDraft(run.evaluation_id); setNote("");
      setMessage(result.published === false ? "Saved and still being sent." : "Judgment saved."); onSaved();
    } catch { setMessage("Could not confirm save. Retry uses the same judgment ID and contents."); } finally { setBusy(false); }
  };
  return <section><h3>Your judgment</h3><p>This is a separate assessment; it never changes the classifier result.</p>
    <label>Scope<select disabled={!!pending} value={bucket} onChange={e => setBucket(e.target.value)}><option value="">Whole cycle</option>{run.results.map(b => <option key={b.bucket_id} value={b.bucket_id}>{b.bucket_id}</option>)}</select></label>
    <label>Optional note<textarea disabled={!!pending} maxLength={4000} value={note} onChange={e => setNote(e.target.value)} /></label>
    {pending && <p>Pending: {pending.verdict} for {pending.bucket_id ?? "whole cycle"}, revision {pending.revision}. {pending.rationale ? "A note is included." : "No note."}</p>}
    <div className="ev-actions">{pending ? <button className="hub-btn" disabled={busy} onClick={() => void send(pending.verdict)}>Retry judgment</button> : [["valid", "Right"], ["invalid", "Wrong"], ["uncertain", "Not sure"]].map(([value, label]) => <button className="hub-btn" key={value} disabled={busy} onClick={() => void send(value)}>{label}</button>)}</div>{message && <p role="status">{message}</p>}
  </section>;
}
