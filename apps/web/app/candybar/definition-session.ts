import type { CandybarRow } from "./types";
import { changedDefinition, editDraft, emptyDraft, executionExample, registration, type Draft, type Execution } from "./definition-model";

const ROOT = "/api/modules/candybar";
async function request(url: string, method: "GET" | "POST" | "PATCH", body?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(url, { method, cache: "no-store", ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) throw new Error(`${res.status}: ${typeof data.error === "string" ? data.error : res.statusText}`);
  return data;
}

type State = { open: boolean; loading: boolean; pending: boolean; draft: Draft; original?: Draft; error: string; success: string };

/** A browser-memory session survives row collapse, filtering and view switches. No draft is stored on disk. */
export class DefinitionSession {
  private state: State = { open: false, loading: false, pending: false, draft: emptyDraft(), error: "", success: "" };
  private initial = this.state;
  private listeners = new Set<() => void>();
  private generation = 0;
  getSnapshot = () => this.state;
  getServerSnapshot = () => this.initial;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }
  start = async (row?: CandybarRow) => {
    // Only Cancel discards a retained draft. A second trigger must not reset a failed or pending form.
    if (this.state.open || this.state.pending) return;
    this.update({ open: true, error: "", success: "", original: undefined });
    if (!row) { this.update({ draft: emptyDraft() }); return; }
    this.update({ loading: true });
    const seq = ++this.generation;
    try {
      const [current, execution] = await Promise.all([
        request(`${ROOT}/${encodeURIComponent(row.id)}/definition`, "GET"),
        request(`${ROOT}/${encodeURIComponent(row.id)}/runner`, "GET") as Promise<Execution>
      ]);
      if (seq !== this.generation) return;
      if ((!execution.runner && !execution.entrypoint) || (execution.runner && execution.entrypoint)) throw new Error("Runner read was incomplete; edit is unavailable.");
      if (current.id !== row.id || typeof current.schedule !== "string" || typeof current.timezone !== "string") throw new Error("Definition read was incomplete; edit is unavailable.");
      const draft = editDraft(current as CandybarRow, execution);
      this.update({ draft, original: draft });
    } catch (err) {
      if (seq === this.generation) this.update({ error: `Cannot load the current definition or runner: ${String(err)}. Nothing was replaced. Close and retry.` });
    } finally { if (seq === this.generation) this.update({ loading: false }); }
  };
  close = () => {
    if (this.state.pending) return;
    this.generation += 1;
    this.update({ open: false, loading: false, error: "", original: undefined, draft: emptyDraft() });
  };
  change = (key: keyof Draft, value: string) => {
    if (this.state.pending || this.state.loading) return;
    const draft = { ...this.state.draft, [key]: value };
    if (key === "kind") draft.execution = executionExample(value as Draft["kind"]);
    this.update({ draft, error: "", success: "" });
  };
  submit = async (row: CandybarRow | undefined, onChanged: () => void) => {
    const { pending, loading, original, draft, open } = this.state;
    if (!open || pending || loading || (row && !original)) return;
    const payload = row ? changedDefinition(original!, draft) : registration(draft);
    if ("error" in payload && typeof payload.error === "string") { this.update({ error: payload.error }); return; }
    if (row && !Object.keys(payload).length) { this.update({ error: "No changes to save." }); return; }
    // The mutex and submitted snapshot belong to the session, not the component that happens to render it.
    this.update({ pending: true, error: "", success: "" });
    try {
      await request(row ? `${ROOT}/${encodeURIComponent(row.id)}/definition` : `${ROOT}/definitions`, row ? "PATCH" : "POST", payload);
      if (row) this.update({ success: "Definition saved. State was not changed.", original: draft });
      else this.update({ success: "Registered paused. Prove the job before explicitly selecting Enable in its row.", open: false });
    } catch (err) {
      this.update({ error: `Definition was not confirmed: ${String(err)}. Draft retained; check the registry before retrying an uncertain network failure.` });
      return;
    } finally { this.update({ pending: false }); }
    onChanged();
  };
}

// Browser module lifetime, keyed by definition identity rather than row position. No async operation is abandoned on unmount.
const sessions = new Map<string, DefinitionSession>();
export function definitionSession(id?: string): DefinitionSession {
  const key = id ?? "registration";
  let session = sessions.get(key);
  if (!session) { session = new DefinitionSession(); sessions.set(key, session); }
  return session;
}
