import type { GatewayPayload, Rollup, Surface } from './types';
export function allowanceText(a: GatewayPayload['allowance'][number], now: number) {
  const observed = a.observedAt ? Date.parse(a.observedAt) : NaN;
  const reset = a.resetAt ? Date.parse(a.resetAt) : NaN;
  const age = Number.isFinite(observed) ? Math.max(0, Math.floor((now - observed) / 1000)) : null;
  const stale = a.stale || age === null || age > 600 || observed > now || (Number.isFinite(reset) && reset <= now);
  const value = !stale && a.remainingPercent != null && Number.isFinite(a.remainingPercent) ? `${a.remainingPercent.toFixed(1)}% remaining` : 'Headroom unknown';
  return `${value} · ${stale ? 'Stale' : 'Current'} · observed ${age === null ? 'unknown' : `${age}s ago`} · reset ${Number.isFinite(reset) ? new Date(reset).toLocaleString() : 'unknown'}`;
}
export const money = (n: number | null | undefined) => n == null || !Number.isFinite(n) ? 'Unknown' : n > 0 && n < .01 ? '<$0.01' : `$${n.toFixed(2)}`;
export const percent = (numerator: number | null | undefined, denominator: number | null | undefined) => numerator == null || denominator == null || denominator <= 0 ? 'Unknown' : `${(100 * numerator / denominator).toFixed(1)}%`;
export const surfaceText = (s: Surface) => s.error ? `Unknown · ${s.error}` : s.counts && Object.keys(s.counts).length ? Object.entries(s.counts).map(([name, n]) => `${n} ${name}`).join(' · ') : s.strategy ?? 'Unknown';
export function pivot(rows: Rollup[], range: 'day' | 'week') {
  return [...rows].sort((a,b) => (a.day ?? a.weekStart ?? '').localeCompare(b.day ?? b.weekStart ?? '') || a.strategy.localeCompare(b.strategy)).map(row => ({ ...row, period: (range === 'day' ? row.day : row.weekStart) ?? 'Unknown' }));
}
