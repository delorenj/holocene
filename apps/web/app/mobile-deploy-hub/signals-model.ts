import type { HubStatus } from "./board-model";

export const reached = (at: string | null, now: number) => at !== null && Number.isFinite(Date.parse(at)) && now >= Date.parse(at);
const age = (at: string | null, now: number) => at !== null && Number.isFinite(Date.parse(at)) ? Math.max(0, (now - Date.parse(at)) / 1000) : null;
export function buildStrip(status: HubStatus, now: number) {
  const signals = status.signals;
  if (!signals) return { state: "predates" as const };
  const name = (id: string | null) => {
    const resource = status.registry.resources.find(r => r.id === id);
    return resource ? `${resource.name} (${resource.id})` : id ?? "unknown resource";
  };
  const starving = signals.starving.map(s => ({ ...s, name: name(s.resource), flagged: reached(s.starvingAt, now) }));
  const pending = signals.pending.map(s => ({ ...s, name: name(s.resource), flagged: true }));
  const away = signals.away.map(s => ({ ...s, name: name(s.resource), flagged: reached(s.flagAt, now), viewAgeS: age(s.viewAt, now) }));
  const retire = signals.retire.map(s => ({ ...s, name: name(s.resource), flagged: reached(s.suggestAt, now), viewAgeS: age(s.viewAt, now) }));
  const other = signals.other;
  return { state: "ok" as const, counts: { starving: starving.length, pending: pending.length, away: away.length, retire: retire.length, other: other.reduce((n, group) => n + group.entries.length, 0) }, starving, pending, away, retire, other };
}
export type Strip = ReturnType<typeof buildStrip>;
