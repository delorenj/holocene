// Candybar Definitions adapter. Keep the runner kinds and wire keys aligned with candybar/src/candybar/runners.py.
export type Runner =
  | { kind: "exec"; argv: string[]; workdir?: string | null; env?: Record<string, string>; timeout_s?: number | null; on_failure?: string[] | null }
  | { kind: "systemd"; unit: string; on_failure?: string[] | null }
  | { kind: "hermes"; profile: string; job_id: string; timeout_s?: number; on_failure?: string[] | null }
  | { kind: "n8n"; webhook?: string | null; url?: string | null; data?: Record<string, unknown>; timeout_s?: number; on_failure?: string[] | null };
export type Execution = { runner: Runner; entrypoint?: never } | { entrypoint: string; runner?: never };
export type Registration = { name: string; schedule: string; timezone: string; tags: string[]; enabled: false } & Execution;
export type DefinitionPatch = Partial<Pick<Registration, "schedule" | "timezone"> & Execution>;

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keys = (v: Record<string, unknown>, allowed: string[]) => Object.keys(v).every((k) => allowed.includes(k));
const word = (v: unknown): v is string => typeof v === "string" && !!v.trim() && !/[\0-\x1f\x7f]/.test(v);
// OS paths and argv may contain tabs/newlines. Only NUL and unpaired UTF-16 surrogates are unsafe for UTF-8/jsonb.
const safeText = (v: unknown): v is string => typeof v === "string" && !/[\0\uD800-\uDFFF]/u.test(v);
const argv = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= 256 && v.every(safeText) && !!v[0].trim() && (!v[0].includes("/") || v[0].startsWith("/"));
const timeout = (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 604800;

export function parseRunner(v: unknown): Runner | undefined {
  if (!record(v) || !word(v.kind)) return;
  const common = ["kind", "on_failure"];
  if (v.on_failure != null && !argv(v.on_failure)) return;
  if (v.kind === "exec" && keys(v, [...common, "argv", "workdir", "env", "timeout_s"]) && argv(v.argv) &&
      (v.workdir == null || (safeText(v.workdir) && v.workdir.startsWith("/"))) &&
      (v.timeout_s == null || timeout(v.timeout_s)) &&
      (v.env === undefined || (record(v.env) && Object.keys(v.env).length <= 256 && Object.entries(v.env).every(([k, value]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !k.startsWith("CANDYBAR_") && safeText(value))))) return v as Runner;
  if (v.kind === "systemd" && keys(v, [...common, "unit"]) && typeof v.unit === "string" && /^[A-Za-z0-9_.:@\\][A-Za-z0-9_.:@\\-]*\.service$/.test(v.unit)) return v as Runner;
  if (v.kind === "hermes" && keys(v, [...common, "profile", "job_id", "timeout_s"]) &&
      [v.profile, v.job_id].every((x) => typeof x === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.:@-]*$/.test(x)) &&
      (v.timeout_s === undefined || timeout(v.timeout_s))) return v as Runner;
  // Deliberate adapter boundary: allowlisted structure here; Candybar is authoritative for URL ports,
  // Python's ASCII-escaped data byte limit and recursively unsafe data strings. Its 422 is forwarded, never success.
  if (v.kind === "n8n" && keys(v, [...common, "webhook", "url", "data", "timeout_s"]) &&
      (v.webhook == null) !== (v.url == null) &&
      (v.webhook == null || (typeof v.webhook === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.:@/-]*$/.test(v.webhook) && !v.webhook.split("/").includes(".."))) &&
      (v.url == null || (typeof v.url === "string" && /^https?:\/\/[^\s/?#]+(\/\S*)?$/.test(v.url))) &&
      (v.timeout_s === undefined || timeout(v.timeout_s)) &&
      (v.data === undefined || (record(v.data) && JSON.stringify(v.data).length <= 65536))) return v as Runner;
}

export function parseExecution(v: Record<string, unknown>): Execution | undefined {
  if (("runner" in v) === ("entrypoint" in v)) return;
  if ("runner" in v) {
    const runner = parseRunner(v.runner);
    return runner ? { runner } : undefined;
  }
  return safeText(v.entrypoint) && v.entrypoint.startsWith("/") ? { entrypoint: v.entrypoint } : undefined;
}

export function parseDefinitionBody(raw: unknown, mode: "register" | "edit"): { value: Registration | DefinitionPatch } | { error: string } {
  if (!record(raw)) return { error: "definition must be a JSON object" };
  const allowed = mode === "register" ? ["name", "schedule", "timezone", "tags", "runner", "entrypoint", "enabled"] : ["schedule", "timezone", "runner", "entrypoint"];
  if (!keys(raw, allowed) || (!Object.keys(raw).length && mode === "edit")) return { error: `only ${allowed.join(", ")} may be supplied` };
  const out: Record<string, unknown> = {};
  if (mode === "register") {
    if (typeof raw.name !== "string" || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(raw.name)) return { error: "name must be a lowercase slug without a trailing hyphen" };
    if (raw.enabled !== false) return { error: "registration must explicitly set enabled=false" };
    if (!Array.isArray(raw.tags) || !raw.tags.every((x) => typeof x === "string" && !!x.trim() && !x.includes("\0"))) return { error: "tags must be an array of nonempty strings" };
    out.name = raw.name;
    out.tags = raw.tags;
    out.enabled = false;
  }
  if (mode === "register" || "schedule" in raw) {
    if (typeof raw.schedule !== "string" || raw.schedule.trim().split(/\s+/).length !== 5 || /[\0-\x1f\x7f]/.test(raw.schedule)) return { error: "schedule must be a five-field cron expression" };
    out.schedule = raw.schedule.trim();
  }
  if (mode === "register" || "timezone" in raw) {
    if (!word(raw.timezone)) return { error: "timezone must be an IANA timezone" };
    try { new Intl.DateTimeFormat("en-US", { timeZone: raw.timezone }).format(); }
    catch { return { error: "timezone must be an IANA timezone" }; }
    out.timezone = raw.timezone;
  }
  if (mode === "register" || "runner" in raw || "entrypoint" in raw) {
    const execution = parseExecution(raw);
    if (!execution) return { error: "supply exactly one valid Candybar runner or absolute entrypoint" };
    Object.assign(out, execution);
  }
  return { value: out as Registration | DefinitionPatch };
}

export function parseRunnerRead(raw: unknown): Execution | undefined {
  if (!record(raw) || !keys(raw, ["runner", "entrypoint"])) return;
  if ((raw.runner != null) === (raw.entrypoint != null)) return;
  return raw.runner != null ? parseExecution({ runner: raw.runner }) : parseExecution({ entrypoint: raw.entrypoint });
}
