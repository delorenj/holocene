export function freshness(fetched: string | undefined, now: number, failed: boolean): "unknown" | "fresh" | "stale" {
  if (!fetched || !Number.isFinite(Date.parse(fetched)) || Date.parse(fetched) > now) return "unknown";
  return failed || now - Date.parse(fetched) > 60_000 ? "stale" : "fresh";
}
export function acceptsContext(selected: string | undefined, received: string, active: boolean): boolean {
  return active && !!selected && received === selected;
}
