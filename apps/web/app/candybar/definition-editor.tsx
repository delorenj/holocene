"use client";

import { useSyncExternalStore, type FormEvent } from "react";
import type { CandybarRow } from "./types";
import { type Draft } from "./definition-model";
import { definitionSession } from "./definition-session";

export function DefinitionEditor({ row, onChanged }: { row?: CandybarRow; onChanged: () => void }) {
  const session = definitionSession(row?.id);
  const { open, loading, pending, draft, original, error, success } = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getServerSnapshot);
  const start = () => session.start(row);
  const close = session.close;
  const change = session.change;
  const submit = (e: FormEvent) => { e.preventDefault(); return session.submit(row, onChanged); };
  return <div className="cb-definition-editor">
    <button type="button" className="cb-definition-trigger" onClick={start} disabled={pending}>{row ? "Edit definition" : "Register candybar"}</button>
    {success ? <p role="status" className="cb-definition-notice">{success}</p> : null}
    {open ? <form onSubmit={submit} className="cb-definition-form" aria-label={row ? `Edit ${row.name}` : "Register candybar"}>
      <h3>{row ? `Edit ${row.name}` : "Register a candybar"}</h3>
      <p className="cb-definition-notice">A saved authoritative manifest may replace direct API or Holocene definition edits when it is saved or synced. This form does not write source files.</p>
      {!row ? <label>Name <input disabled={pending || loading} required value={draft.name} onChange={(e) => change("name", e.target.value)} placeholder="lowercase-slug" /></label> : null}
      <label>Five-field cron <input disabled={pending || loading} required value={draft.schedule} onChange={(e) => change("schedule", e.target.value)} placeholder="0 9 * * *" /></label>
      <label>IANA timezone <input disabled={pending || loading} required value={draft.timezone} onChange={(e) => change("timezone", e.target.value)} placeholder="America/New_York" /></label>
      {!row ? <label>Tags (comma-separated) <input disabled={pending || loading} value={draft.tags} onChange={(e) => change("tags", e.target.value)} /></label> : null}
      <label>Execution type <select disabled={pending || loading} value={draft.kind} onChange={(e) => change("kind", e.target.value as Draft["kind"])}>
        <option value="exec">Exec argv</option><option value="systemd">Systemd service</option><option value="hermes">Hermes external job</option><option value="n8n">n8n webhook</option><option value="entrypoint">Absolute entrypoint</option>
      </select></label>
      <label>{draft.kind === "entrypoint" ? "Entrypoint (absolute file path on Candybar host)" : "Runner (Candybar JSON schema)"}
        <textarea disabled={pending || loading} required spellCheck={false} rows={draft.kind === "entrypoint" ? 2 : 5} value={draft.execution} onChange={(e) => change("execution", e.target.value)} />
      </label>
      <p className="cb-definition-notice">{row ? "Saving changes schedule, timezone or execution only; it does not enable, disable or archive." : "Registration always starts paused. Prove it first, then explicitly Enable from its row; opening or cancelling never runs it."}</p>
      {loading ? <p role="status">Reading current runner…</p> : null}
      {error ? <p role="alert" className="cb-error">{error}</p> : null}
      <div className="cb-definition-buttons"><button type="button" onClick={close} disabled={pending}>Cancel</button><button type="submit" disabled={loading || pending || !!row && !original}>{pending ? "Saving…" : row ? "Save definition" : "Register paused"}</button></div>
    </form> : null}
  </div>;
}
