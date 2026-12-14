// Genesis's two complete reads are independent snapshots. Never infer readiness
// from their activity-derived health, or silently drop inventory-only clients.
type Json = Record<string, unknown>;
const record = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value : null;
const count = (value: unknown): number | null => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const date = (value: unknown): string | null => typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;

export type PassiveRosterEntry = {
  id: string;
  name: string;
  kind: string | null;
  employee: string | null;
  planner: string | null;
  tone: string | null;
  detail: string | null;
  capability: string | null;
  created: string | null;
  activity: null | {
    health: "attention" | "quiet" | "ok" | "unknown";
    last_active: string | null;
    messages_7d: number | null;
    replies_7d: number | null;
    friction_open: number | null;
    friction_high: number | null;
    approvals_waiting: number | null;
    escalations_open: number | null;
  };
};

export type PassiveRoster = {
  clients: PassiveRosterEntry[];
  overview: "available" | "partial" | "unavailable";
  counts: { needs: number; friction_open: number; friction_high: number; fleet_issues: number } | null;
  fleet_issues: Array<{ area: string; spread: number; count: number; latest: string | null }>;
  checked: string | null;
};

/** Throws on a malformed inventory: a truncated list must never look complete.
 * Optional overview is deliberately not trusted as a source of new clients. */
export function projectPassiveRoster(inventory: unknown, overview: unknown): PassiveRoster {
  if (!Array.isArray(inventory)) throw new Error("invalid Genesis inventory");
  const ids = new Set<string>();
  const clients: PassiveRosterEntry[] = inventory.map((item: unknown) => {
    if (!record(item) || typeof item.id !== "string" || !idPattern.test(item.id) || !text(item.name) || ids.has(item.id)) {
      throw new Error("invalid Genesis inventory");
    }
    ids.add(item.id);
    return {
      id: item.id, name: item.name as string, kind: text(item.kind), employee: text(item.employee),
      planner: text(item.planner), tone: text(item.tone), detail: text(item.detail),
      capability: text(item.capability), created: date(item.created), activity: null,
    };
  });
  if (overview === undefined || overview === null) return { clients, overview: "unavailable", checked: null, counts: null, fleet_issues: [] };
  if (!record(overview) || !Array.isArray(overview.clients)) return { clients, overview: "partial", checked: null, counts: null, fleet_issues: [] };
  const checked = date(overview.checked);
  let partial = checked === null;
  const rows = new Map<string, Json>();
  for (const row of overview.clients) {
    if (!record(row) || typeof row.id !== "string" || !idPattern.test(row.id) || rows.has(row.id)) {
      partial = true;
      continue;
    }
    rows.set(row.id, row);
    if (!ids.has(row.id)) partial = true;
  }
  for (const client of clients) {
    const row = rows.get(client.id);
    if (!row) { partial = true; continue; }
    const health = row.health === "attention" || row.health === "quiet" || row.health === "ok" ? row.health : "unknown";
    const activity = {
      health,
      last_active: date(row.last_active),
      messages_7d: count(row.messages_7d), replies_7d: count(row.replies_7d),
      friction_open: count(row.friction_open), friction_high: count(row.friction_high),
      approvals_waiting: count(row.approvals_waiting), escalations_open: count(row.escalations_open),
    } as const;
    if (health === "unknown" || (row.last_active != null && !activity.last_active) ||
      [activity.messages_7d, activity.replies_7d, activity.friction_open, activity.friction_high,
        activity.approvals_waiting, activity.escalations_open].includes(null)) partial = true;
    client.activity = activity;
  }
  let counts: PassiveRoster["counts"] = null;
  if (record(overview.counts)) {
    const n = overview.counts;
    const needs = count(n.needs), friction_open = count(n.friction_open), friction_high = count(n.friction_high), fleet_issues = count(n.fleet_issues);
    if (needs !== null && friction_open !== null && friction_high !== null && fleet_issues !== null) counts = { needs, friction_open, friction_high, fleet_issues };
  }
  if (!counts) partial = true;
  const fleet_issues: PassiveRoster["fleet_issues"] = [];
  if (!Array.isArray(overview.fleet_issues)) partial = true;
  else for (const issue of overview.fleet_issues) {
    if (!record(issue) || !text(issue.area) || count(issue.spread) === null || count(issue.count) === null || !date(issue.latest)) { partial = true; continue; }
    fleet_issues.push({ area: issue.area as string, spread: issue.spread as number, count: issue.count as number, latest: date(issue.latest) });
  }
  return { clients, overview: partial ? "partial" : "available", checked, counts, fleet_issues };
}
