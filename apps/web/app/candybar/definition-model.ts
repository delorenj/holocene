import type { CandybarRow } from "./types";

export type Execution = { runner: Record<string, unknown>; entrypoint?: never } | { entrypoint: string; runner?: never };
export type Draft = {
  name: string; schedule: string; timezone: string; tags: string;
  kind: "exec" | "systemd" | "hermes" | "n8n" | "entrypoint";
  execution: string;
};

const RUNNER_EXAMPLES: Record<Draft["kind"], string> = {
  exec: '{"kind":"exec","argv":["/absolute/path/to/job"]}',
  systemd: '{"kind":"systemd","unit":"existing.service"}',
  hermes: '{"kind":"hermes","profile":"profile-name","job_id":"external-job-id"}',
  n8n: '{"kind":"n8n","webhook":"candybar/your-workflow"}',
  entrypoint: "/absolute/path/to/existing-script"
};

export function executionExample(kind: Draft["kind"]): string { return RUNNER_EXAMPLES[kind]; }
export const emptyDraft = (): Draft => ({ name: "", schedule: "", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", tags: "", kind: "exec", execution: RUNNER_EXAMPLES.exec });
export function editDraft(row: CandybarRow, execution: Execution): Draft {
  return { name: row.name, schedule: row.schedule, timezone: row.timezone, tags: row.tags.join(", "),
    kind: execution.runner ? execution.runner.kind as Draft["kind"] : "entrypoint",
    execution: execution.runner ? JSON.stringify(execution.runner, null, 2) : execution.entrypoint };
}
export function validateDraft(d: Draft): { execution: Execution; tags: string[] } | { error: string } {
  const tags = d.tags.split(",").map((s) => s.trim()).filter(Boolean);
  if (d.kind === "entrypoint") return d.execution.startsWith("/") && !/[\0\uD800-\uDFFF]/u.test(d.execution) ? { execution: { entrypoint: d.execution }, tags } : { error: "Entrypoint must be an absolute existing file on the Candybar host." };
  let runner: unknown;
  try { runner = JSON.parse(d.execution); } catch { return { error: "Runner must be valid JSON with Candybar wire keys." }; }
  if (!runner || typeof runner !== "object" || Array.isArray(runner) || (runner as Record<string, unknown>).kind !== d.kind) return { error: `Runner JSON must have kind ${d.kind}.` };
  const r = runner as Record<string, unknown>;
  const has = (key: string) => typeof r[key] === "string" && !!(r[key] as string).trim();
  if (d.kind === "exec" && (!Array.isArray(r.argv) || !r.argv.length || !r.argv.every((x) => typeof x === "string"))) return { error: "Exec runner needs argv, an array of command and arguments." };
  if (d.kind === "systemd" && !has("unit")) return { error: "Systemd runner needs a .service unit." };
  if (d.kind === "hermes" && (!has("profile") || !has("job_id"))) return { error: "Hermes runner needs profile and job_id (an external-pinned job)." };
  if (d.kind === "n8n" && (has("webhook") === has("url"))) return { error: "n8n runner needs exactly one webhook path or URL." };
  return { execution: { runner: r }, tags };
}
export function registration(d: Draft): Record<string, unknown> | { error: string } {
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(d.name)) return { error: "Name must be a lowercase slug without a trailing hyphen." };
  if (d.schedule.trim().split(/\s+/).length !== 5) return { error: "Schedule needs five cron fields." };
  try { new Intl.DateTimeFormat("en-US", { timeZone: d.timezone }); } catch { return { error: "Use an IANA timezone such as America/New_York." }; }
  const parsed = validateDraft(d);
  if ("error" in parsed) return parsed;
  return { name: d.name, schedule: d.schedule.trim(), timezone: d.timezone, tags: parsed.tags, enabled: false, ...parsed.execution };
}
// Runner JSON objects have no key order; argv and nested data arrays do.
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => sameJson(value, b[i]));
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  return Object.keys(left).length === Object.keys(right).length && Object.keys(left).every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]));
}

export function changedDefinition(original: Draft, draft: Draft): Record<string, unknown> | { error: string } {
  const parsed = validateDraft(draft);
  if ("error" in parsed) return parsed;
  const before = validateDraft(original);
  if ("error" in before) return { error: "Original runner cannot be read; reopen the editor." };
  const patch: Record<string, unknown> = {};
  if (draft.schedule.trim().split(/\s+/).length !== 5) return { error: "Schedule needs five cron fields." };
  try { new Intl.DateTimeFormat("en-US", { timeZone: draft.timezone }); } catch { return { error: "Use an IANA timezone such as America/New_York." }; }
  if (draft.schedule.trim() !== original.schedule) patch.schedule = draft.schedule.trim();
  if (draft.timezone !== original.timezone) patch.timezone = draft.timezone;
  if (!sameJson(parsed.execution, before.execution)) Object.assign(patch, parsed.execution);
  return patch;
}
