"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { operatorSignIn, readGenesisPrivate } from "../operator-auth/operator-auth";
import { RunFacts } from "./log-table";
import { Judgment } from "./judgment";
import type { Run } from "./model";
type Obj = Record<string, any>;
function Evidence({ title, value, description }: { title: string; value: unknown; description?: string }) {
  return <section className="ev-evidence"><h3>{title}</h3>{description && <p>{description}</p>}{Array.isArray(value) && !value.length ? <p>None reported.</p> : value == null ? <p>Unknown or unavailable.</p> : <pre>{JSON.stringify(value, null, 2)}</pre>}</section>;
}
export function Inspector({ run, onClose, onChanged }: { run?: Run; onClose: () => void; onChanged: () => void }) {
  const [token, setToken] = useState<string>(); const [data, setData] = useState<Obj>(); const [error, setError] = useState("");
  const button = useRef<HTMLDivElement>(null); const clientId = process.env.NEXT_PUBLIC_HOLOCENE_AUTO_GOOGLE_AUDIENCE ?? "";
  useEffect(() => { if (!run || token || !clientId || !button.current) return; const controller = new AbortController(); void operatorSignIn(button.current, clientId, setToken, () => setError("Sign-in unavailable."), controller.signal).catch(() => { if (!controller.signal.aborted) setError("Sign-in unavailable."); }); return () => controller.abort(); }, [run, token, clientId]);
  const load = useCallback(async () => { if (!run || !token) return; setError(""); try { const res = await readGenesisPrivate(`/api/modules/evaluations/private/${run.evaluation_id}`, token); if (!res.ok) throw new Error(); const body = await res.json(); if (body.evaluation_id !== run.evaluation_id) throw new Error(); setData(body); } catch { setError("Private evidence unavailable. Try again."); } }, [run, token]);
  useEffect(() => { setData(undefined); void load(); }, [load]);
  return <Dialog.Root open={!!run} onOpenChange={open => { if (!open) { setData(undefined); onClose(); } }}><Dialog.Overlay className="ev-overlay"/><Dialog.Content className="ev-panel"><div className="ev-panel-heading"><div><Dialog.Title>Evaluation detail</Dialog.Title><Dialog.Description>Public results and private evidence for this cycle.</Dialog.Description></div><Dialog.Close className="hub-btn">Close</Dialog.Close></div>{run && <>
    <RunFacts run={run}/><p className="ev-muted">Evaluation {run.evaluation_id} · revision {run.revision}</p>
    {!token ? <><p>{clientId ? "Sign in to inspect private evidence and record a judgment." : "Operator sign-in is not configured."}</p><div ref={button}/></> : <button className="hub-btn" onClick={() => setToken(undefined)}>Sign out</button>}
    {error && <p role="alert">{error} {token && <button onClick={() => void load()}>Retry</button>}</p>}
    {data && <><Evidence title="Exact model input" description="These are the request bodies sent to the model; they are not the surrounding source record." value={data.model_inputs} /><Evidence title="Surrounding source events" description="Source states indicate what is available, missing, truncated or conflicted." value={data.sources}/><Evidence title="Frozen bucket questions, criteria and thresholds" value={data.definitions}/><Evidence title="Revision history" value={data.revisions}/><Evidence title="Requests and attempts" value={data.run?.attempts}/><Evidence title="Stored judgments" value={data.assessments}/><Judgment key={run.evaluation_id} run={run} token={token!} assessments={data.assessments ?? []} onSaved={() => { void load(); onChanged(); }}/></>}
  </>}</Dialog.Content></Dialog.Root>;
}
