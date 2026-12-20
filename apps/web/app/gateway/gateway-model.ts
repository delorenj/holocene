import type { GatewayPayload, Rollup, Surface } from './types';
export function allowanceText(a: GatewayPayload['allowance'][number], now: number) {
  const observed = a.observedAt ? Date.parse(a.observedAt) : NaN;
  const reset = a.resetAt ? Date.parse(a.resetAt) : NaN;
  const age = Number.isFinite(observed) ? Math.max(0, Math.floor((now - observed) / 1000)) : null;
  const stale = a.stale || age === null || age > 600 || observed > now || (Number.isFinite(reset) && reset <= now);
  const value = !stale && a.remainingPercent != null && Number.isFinite(a.remainingPercent) ? `${a.remainingPercent.toFixed(1)}% remaining` : 'Headroom unknown';
  return `${value} · ${stale ? 'Stale' : 'Current'} · observed ${age === null ? 'unknown' : `${age}s ago`} · reset ${Number.isFinite(reset) ? new Date(reset).toLocaleString() : 'unknown'}`;
}
type AllowanceRow = GatewayPayload['allowance'][number];
export type HeadroomTier = 'green' | 'yellow' | 'red' | 'unknown';
export type HeadroomShade = 'high' | 'medium' | 'low' | null;
export type HeadroomCard = { key: string; label: string; window: string | null; percent: number | null; tier: HeadroomTier; shade: HeadroomShade; row: AllowanceRow };
const HORIZON: Record<string, number> = { monthly: 4, weekly: 3, daily: 2, five_hour: 1, hourly: 0 };
const horizon = (w?: string) => w && w in HORIZON ? HORIZON[w] : -1;
const TIER_ORDER: Record<HeadroomTier, number> = { green: 0, yellow: 1, red: 2, unknown: 3 };
const BANDS: Record<Exclude<HeadroomTier, 'unknown'>, [number, number]> = { red: [0, 10], yellow: [10, 30], green: [30, 100] };
/** Tier thresholds match `tokies cooldowns`: <10% red, <30% yellow, else green. Each band splits into thirds. */
export function headroomTier(percent: number | null): { tier: HeadroomTier; shade: HeadroomShade } {
  if (percent == null || !Number.isFinite(percent)) return { tier: 'unknown', shade: null };
  const p = Math.min(100, Math.max(0, percent));
  const tier: Exclude<HeadroomTier, 'unknown'> = p < 10 ? 'red' : p < 30 ? 'yellow' : 'green';
  const [lo, hi] = BANDS[tier];
  const third = (p - lo) / (hi - lo);
  return { tier, shade: third >= 2 / 3 ? 'high' : third >= 1 / 3 ? 'medium' : 'low' };
}
/** One card per account: its longest-horizon current window (monthly > weekly > daily > five_hour > hourly).
 *  A stale window never outranks a current one; an account with no current window shows its longest one as unknown.
 *  Cards run green to yellow to red, most headroom first within a tier, unknown last. */
export function headroomCards(rows: AllowanceRow[]): HeadroomCard[] {
  const best = new Map<string, AllowanceRow>();
  const current = (r: AllowanceRow) => !r.stale && r.remainingPercent != null && Number.isFinite(r.remainingPercent);
  for (const row of rows) {
    const key = row.account ?? row.plan;
    const prev = best.get(key);
    if (!prev || Number(current(row)) - Number(current(prev)) > 0 || (current(row) === current(prev) && (horizon(row.window) > horizon(prev.window) || (horizon(row.window) === horizon(prev.window) && (row.remainingPercent ?? Infinity) < (prev.remainingPercent ?? Infinity))))) best.set(key, row);
  }
  return [...best.entries()].map(([key, row]) => {
    const percent = current(row) ? row.remainingPercent : null;
    return { key, label: key, window: row.window ?? null, percent, ...headroomTier(percent), row };
  }).sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || (b.percent ?? -1) - (a.percent ?? -1) || a.label.localeCompare(b.label));
}
export const windowLabel = (w: string | null) => w == null ? 'window unknown' : w === 'five_hour' ? '5-hour' : w.charAt(0).toUpperCase() + w.slice(1);
export const money = (n: number | null | undefined) => n == null || !Number.isFinite(n) ? 'Unknown' : n > 0 && n < .01 ? '<$0.01' : `$${n.toFixed(2)}`;
export const percent = (numerator: number | null | undefined, denominator: number | null | undefined) => numerator == null || denominator == null || denominator <= 0 ? 'Unknown' : `${(100 * numerator / denominator).toFixed(1)}%`;
export const surfaceText = (s: Surface) => { if (s.error) return `Unknown · ${s.error}`; const counts = s.modeCounts ?? s.counts; return counts && Object.keys(counts).length ? Object.entries(counts).map(([name, n]) => `${n} ${name}`).join(' · ') : s.mode ?? s.strategy ?? 'Unknown'; };
export function pivot(rows: Rollup[], range: 'day' | 'week') {
  return [...rows].sort((a,b) => (a.day ?? a.weekStart ?? '').localeCompare(b.day ?? b.weekStart ?? '') || a.strategy.localeCompare(b.strategy)).map(row => ({ ...row, period: (range === 'day' ? row.day : row.weekStart) ?? 'Unknown' }));
}
