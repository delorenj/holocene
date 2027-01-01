import type { KindView, TranscriptRow } from "./types";

// The domain facet: registered pjangler domains as Wax stamped them on each recording
// (`domain-ids`). The choices come from the loaded rows, so a new domain needs no change here.

type DomainRow = Pick<TranscriptRow, "domain_ids" | "domains">;
export type DomainChoice = { id: string; name: string; count: number };

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

/** A `?domain=` value, or "" when it is absent or not an id. */
export const domainParam = (raw: string | null): string => (raw && ID.test(raw) ? raw : "");

export const domainNames = (r: DomainRow): string[] => r.domain_ids.map((id, i) => r.domains[i] ?? id);

export const inDomain = <T extends DomainRow>(rows: T[], id: string): T[] => (id ? rows.filter((r) => r.domain_ids.includes(id)) : rows);

/** Every domain on the rows, by name. The selected one stays listed at 0, so a shared link still says what it filters by. */
export function domainChoices(rows: DomainRow[], selected = ""): DomainChoice[] {
  const map = new Map<string, DomainChoice>();
  for (const r of rows) {
    const names = domainNames(r);
    r.domain_ids.forEach((id, i) => {
      const c = map.get(id) ?? { id, name: names[i], count: 0 };
      c.count += 1;
      map.set(id, c);
    });
  }
  if (selected && !map.has(selected)) map.set(selected, { id: selected, name: selected, count: 0 });
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function kindCounts(rows: Array<Pick<TranscriptRow, "classification">>): Partial<Record<KindView, number>> {
  const out: Partial<Record<KindView, number>> = {};
  for (const r of rows) {
    const k = r.classification ?? "unsorted";
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}
