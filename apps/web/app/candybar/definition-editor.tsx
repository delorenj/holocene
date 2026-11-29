"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { CandybarRow } from "./types";
import { changedDefinition, editDraft, emptyDraft, executionExample, registration, type Draft, type Execution } from "./definition-model";

const ROOT = "/api/modules/candybar";
async function request(url: string, method: "GET" | "POST" | "PATCH", body?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(url, { method, cache: "no-store", ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) throw new Error(`${res.status}: ${typeof data.error === "string" ? data.error : res.statusText}`);
  return data;
}

export function DefinitionEditor({ row, onChanged }: { row?: CandybarRow; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [original, setOriginal] = useState<Draft>();
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const generation = useRef(0);
  useEffect(() => () => { generation.current += 1; }, []);
  const start = async () => {
    setError(""); setSuccess(""); setOpen(true);
    if (!row) { setDraft(emptyDraft()); setOriginal(undefined); return; }
    setOriginal(undefined);
    setLoading(true);
    const seq = ++generation.current;
    try {
      const [current, execution] = await Promise.all([
        request(`${ROOT}/${encodeURIComponent(row.id)}/definition`, "GET"),
        request(`${ROOT}/${encodeURIComponent(row.id)}/runner`, "GET") as Promise<Execution>
      ]);
      if (seq !== generation.current) return;
      if ((!execution.runner && !execution.entrypoint) || (execution.runner && execution.entrypoint)) throw new Error("Runner read was incomplete; edit is unavailable.");
      if (current.id !== row.id || typeof current.schedule !== "string" || typeof current.timezone !== "string") throw new Error("Definition read was incomplete; edit is unavailable.");
      const value = editDraft(current as CandybarRow, execution);
      setDraft(value); setOriginal(value);
    } catch (err) {
      if (seq === generation.current) setError(`Cannot load the current definition or runner: ${String(err)}. Nothing was replaced. Close and retry.`);
    } finally { if (seq === generation.current) setLoading(false); }
  };
  const close = () => { if (busy.current) return; generation.current += 1; setOpen(false); setError(""); };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy.current || loading || (row && !original)) return;
    const payload = row ? changedDefinition(original!, draft) : registration(draft);
    if ("error" in payload && typeof payload.error === "string") { setError(payload.error); return; }
    if (row && !Object.keys(payload).length) { setError("No changes to save."); return; }
    busy.current = true; setPending(true); setError("");
    try {
      await request(row ? `${ROOT}/${encodeURIComponent(row.id)}/definition` : `${ROOT}/definitions`, row ? "PATCH" : "POST", payload);
      onChanged();
      if (row) { setSuccess("Definition saved. State was not changed."); setOriginal(draft); }
      else { setSuccess("Registered paused. Prove the job before explicitly selecting Enable in its row."); setOpen(false); }
    } catch (err) { setError(`Definition was not confirmed: ${String(err)}. Draft retained; check the registry before retrying an uncertain network failure.`); }
    finally { busy.current = false; setPending(false); }
  };
  const change = (key: keyof Draft, value: string) => { setDraft((d) => ({ ...d, [key]: value })); setError(""); setSuccess(""); };
  return <div className="cb-definition-editor">
    <button type="button" className="cb-definition-trigger" onClick={start} disabled={pending}>{row ? "Edit definition" : "Register candybar"}</button>
    {success ? <p role="status" className="cb-definition-notice">{success}</p> : null}
    {open ? <form onSubmit={submit} className="cb-definition-form" aria-label={row ? `Edit ${row.name}` : "Register candybar"}>
      <h3>{row ? `Edit ${row.name}` : "Register a candybar"}</h3>
      <p className="cb-definition-notice">A saved authoritative manifest may replace direct API or Holocene definition edits when it is saved or synced. This form does not write source files.</p>
      {!row ? <label>Name <input required value={draft.name} onChange={(e) => change("name", e.target.value)} placeholder="lowercase-slug" /></label> : null}
      <label>Five-field cron <input required value={draft.schedule} onChange={(e) => change("schedule", e.target.value)} placeholder="0 9 * * *" /></label>
      <label>IANA timezone <input required value={draft.timezone} onChange={(e) => change("timezone", e.target.value)} placeholder="America/New_York" /></label>
      {!row ? <label>Tags (comma-separated) <input value={draft.tags} onChange={(e) => change("tags", e.target.value)} /></label> : null}
      <label>Execution type <select value={draft.kind} onChange={(e) => { const kind = e.target.value as Draft["kind"]; setDraft((d) => ({ ...d, kind, execution: executionExample(kind) })); setError(""); setSuccess(""); }}>
        <option value="exec">Exec argv</option><option value="systemd">Systemd service</option><option value="hermes">Hermes external job</option><option value="n8n">n8n webhook</option><option value="entrypoint">Absolute entrypoint</option>
      </select></label>
      <label>{draft.kind === "entrypoint" ? "Entrypoint (absolute file path on Candybar host)" : "Runner (Candybar JSON schema)"}
        <textarea required spellCheck={false} rows={draft.kind === "entrypoint" ? 2 : 5} value={draft.execution} onChange={(e) => change("execution", e.target.value)} />
      </label>
      <p className="cb-definition-notice">{row ? "Saving changes schedule, timezone or execution only; it does not enable, disable or archive." : "Registration always starts paused. Prove it first, then explicitly Enable from its row; opening or cancelling never runs it."}</p>
      {loading ? <p role="status">Reading current runner…</p> : null}
      {error ? <p role="alert" className="cb-error">{error}</p> : null}
      <div className="cb-definition-buttons"><button type="button" onClick={close} disabled={pending}>Cancel</button><button type="submit" disabled={loading || pending || !!row && !original}>{pending ? "Saving…" : row ? "Save definition" : "Register paused"}</button></div>
    </form> : null}
  </div>;
}
