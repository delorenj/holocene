export type Attempt = { attempt_id: string; started_at: string; outcome: string; error_code: string | null; requested_model: string; returned_model: string | null; input_tokens: number | null; output_tokens: number | null; latency_ms: number | null };
export type Assessment = { assessment_id: string; evaluation_revision: number; bucket_id: string | null; verdict: string; rationale: string | null; supersedes: string | null };
export type Bucket = { bucket_id: string; disposition: string; probability: number | null; threshold: number; reason: string | null };
export type Run = { evaluation_id: string; revision: number; status: string; reason: string | null; retrying: boolean; evaluator: { id: string }; trigger: { event_type: string | null }; source: { project_id: string | null; carrier: string | null }; input?: { gaps: string[] }; timing: { admitted_at: string; recorded_at: string }; results: Bucket[]; attempts: Attempt[]; usage: { attempts: number; input_tokens: number | null; output_tokens: number | null; latency_ms_total: number | null } };
export type Filters = { window: string; project: string; cli: string; bucket: string; status: string; disposition: string };
export const defaultFilters: Filters = { window: "24h", project: "", cli: "", bucket: "", status: "", disposition: "" };
const hours: Record<string, number> = { "1h": 1, "24h": 24, "7d": 168, "31d": 744 };
export function parseFilters(search: string): Filters {
  const p = new URLSearchParams(search); const window = p.get("window") ?? "24h";
  return { window: window in hours ? window : "24h", project: p.get("project") ?? "", cli: p.get("cli") ?? "", bucket: p.get("bucket") ?? "", status: p.get("status") ?? "", disposition: p.get("disposition") ?? "" };
}
export function filterSearch(f: Filters): string { const p = new URLSearchParams(); for (const [key, value] of Object.entries(f)) if (value) p.set(key, value); return p.toString(); }
export function apiSearch(f: Filters, now = Date.now()): string { const p = new URLSearchParams({ from: new Date(now - (hours[f.window] ?? 24) * 3600000).toISOString(), to: new Date(now).toISOString() }); for (const key of ["project", "cli", "bucket", "status", "disposition"] as const) if (f[key]) p.set(key, f[key]); return p.toString(); }
export function mergeRuns(existing: Run[], incoming: Run[]): Run[] { const map = new Map(existing.map(r => [r.evaluation_id, r])); for (const run of incoming) { const old = map.get(run.evaluation_id); if (!old || run.revision > old.revision) map.set(run.evaluation_id, run); } return [...map.values()].sort((a, b) => b.timing.admitted_at.localeCompare(a.timing.admitted_at) || b.evaluation_id.localeCompare(a.evaluation_id)); }
export function pendingRuns(visible: Run[], pending: Run[], incoming: Run[]): Run[] { const visibleRevisions = new Map(visible.map(r => [r.evaluation_id, r.revision])); return mergeRuns(pending, incoming.filter(r => r.revision > (visibleRevisions.get(r.evaluation_id) ?? 0))); }
export function matches(run: Run, filters: Filters, now = Date.now()): boolean { return Date.parse(run.timing.admitted_at) >= now - (hours[filters.window] ?? 24) * 3600000 && (!filters.project || (run.source.project_id ?? "none") === filters.project) && (!filters.cli || run.source.carrier === filters.cli) && (!filters.status || run.status === filters.status) && (!(filters.bucket || filters.disposition) || run.results.some(b => (!filters.bucket || b.bucket_id === filters.bucket) && (!filters.disposition || b.disposition === filters.disposition))); }
const words: Record<string, string> = { waiting: "Waiting", completed: "Evaluated", partial: "Partly evaluated", failed: "Failed", excluded: "Skipped on purpose", gap: "Could not evaluate", rejected: "Unreadable event", invalidated: "No longer valid", matched: "Matched", no_match: "No match", not_evaluated: "Not evaluated", pending: "Pending", disabled: "Disabled" };
export function wording(value: string | null | undefined): string { return value ? words[value] ?? value.replace(/_/g, " ") : "unknown"; }
export function runFromFrame(value: unknown): Run | null { const row = value as { envelope?: { type?: string; data?: Run } }; const run = row?.envelope?.data; return row?.envelope?.type === "bloodbank.evaluation.run.recorded" && run && typeof run.evaluation_id === "string" && typeof run.revision === "number" && run.timing && Array.isArray(run.results) ? run : null; }
export const stamp = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(v).toLocaleString() : "unknown";
export const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "unknown";
export const pct = (v: number | null) => v == null ? "unknown" : `${num(v * 100)}%`;

const reasons: Record<string, string> = {
  missing_start: "The start of the turn has not arrived", missing_content: "The prompt or reply text is missing", turn_not_completed: "The turn was cancelled or failed",
  source_truncated: "The stored text was cut short", excerpt_too_large: "The text is too long", automation_excluded: "An automated prompt, not yours",
  unprompted_reply: "The agent carried on by itself, with no new prompt", ambiguous_source: "Two turns share one ID, and their order does not settle it", source_conflict: "Two copies of the turn disagree", project_lookup_pending: "The project is not known yet",
  config_invalid: "A bucket definition is broken", source_capacity: "The evaluator's store is full", invalid_source: "The event cannot be read",
  source_too_large: "The event is too large", timeout: "The model took too long", connection_failed: "The model could not be reached",
  classifier_failed: "The model request failed", interrupted: "The evaluator stopped before the answer arrived", project_required: "This bucket needs a known project",
};
export function reasonText(value: string | null | undefined): string {
  if (!value) return "Unknown reason";
  if (/^http_\d+$/.test(value)) return `The model answered with error ${value.slice(5)}`;
  const words = value.replace(/_/g, " ");
  return reasons[value] ?? words[0].toUpperCase() + words.slice(1);
}
export const tone = (status: string) => ({ completed: "is-cleared", waiting: "is-working", partial: "is-stuck", gap: "is-stuck", failed: "is-broken", rejected: "is-broken", invalidated: "is-broken" })[status] ?? "";
export const verdictText = (verdict: string) => ({ valid: "Right", invalid: "Wrong", uncertain: "Not sure" })[verdict] ?? verdict;
/** The verdict that stands for each bucket (null = the whole evaluation): the latest one that nothing replaced. */
export function standing(assessments: Assessment[]): Map<string | null, Assessment> {
  const replaced = new Set(assessments.map(a => a.supersedes));
  return new Map(assessments.filter(a => !replaced.has(a.assessment_id)).map(a => [a.bucket_id, a]));
}
