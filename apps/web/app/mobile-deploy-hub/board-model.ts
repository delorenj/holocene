import type { Source } from "../hub/types";
import type { StreamStatus } from "../hub/live-stream";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
const isObj = (v: unknown): v is Obj =>
  !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const rows = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
export type Row = {
  resource: string | null;
  lock: string | null;
  name: string | null;
  kind: string | null;
  deployTarget: boolean;
  reachability: { state: string | null; stale: boolean; checkedAt: string | null } | null;
  holder: string | null;
  why: string | null;
  repo: string | null;
  run: string | null;
  job: string | null;
  claimantKind: string | null;
  startedAt: string | null;
  expiresAt: string | null;
  expectedEnd: string | null;
  position: number | null;
  since: string | null;
  pool: string | null;
  positions: Record<string, number>;
  eta: { loMs: number | null; hiMs: number | null; lowData: boolean } | null;
  blocking: boolean;
  place: number | null;
  leaseId: string | null;
  stale: boolean;
  slot: string | null;
  profile: string | null;
  serial: string | null;
};
export type HostView = {
  phones: Row[];
  locks: Row[];
  waiters: Row[];
  reservations: Row[];
  emulators: Row[];
};
export type Resource = {
  id: string;
  lock: string | null;
  name: string;
  kind: string | null;
  host: string;
  deployTarget: boolean;
  retiring: boolean;
};
export type HubStatus = {
  checkedAt: string;
  hosts: Record<string, HostView>;
  registry: { rev: number; resources: Resource[] };
  stale: Record<
    string,
    {
      since: string | null;
      unreachable: { since: string | null; reason: string | null } | null;
    }
  >;
  signals: unknown | null;
};
export type Pool = {
  name: string;
  kind: string | null;
  members: string[];
  gate: string | null;
};

// The sole decoder of a hub status document; all consumers use these normalized fields.
export function parseStatus(
  doc: unknown,
): { ok: true; status: HubStatus } | { ok: false; error: string } {
  if (
    !isObj(doc) ||
    doc.format !== 1 ||
    doc.contract !== 1 ||
    typeof doc.checked_at !== "string" ||
    !Number.isFinite(Date.parse(doc.checked_at)) ||
    !isObj(doc.hosts) ||
    !isObj(doc.registry) ||
    num(doc.registry.rev) === null ||
    !Array.isArray(doc.registry.resources)
  )
    return { ok: false, error: "Invalid hub status document" };
  const row = (r: Obj): Row => {
    const reach = isObj(r.reachability) ? r.reachability : null;
    const eta = isObj(r.eta) ? r.eta : null;
    return {
      resource: str(r.resource),
      lock: str(r.lock),
      name: str(r.name),
      kind: str(r.kind),
      deployTarget: r.deploy_target === true,
      reachability: reach
        ? {
            state: str(reach.state),
            stale: reach.stale === true,
            checkedAt: str(reach.checked_at),
          }
        : null,
      holder: str(r.holder),
      why: str(r.why),
      repo: str(r.repo),
      run: str(r.run),
      job: str(r.job),
      claimantKind: str(r.claimant_kind),
      startedAt: str(r.started_at) ?? str(r.reserved_at),
      expiresAt: str(r.expires_at),
      expectedEnd: str(r.expected_end),
      position: num(r.position),
      since: str(r.since),
      pool: str(r.pool),
      positions: Object.fromEntries(
        Object.entries(obj(r.positions)).filter(
          (entry): entry is [string, number] => num(entry[1]) !== null,
        ),
      ),
      eta: eta
        ? {
            loMs: num(eta.lo_ms),
            hiMs: num(eta.hi_ms),
            lowData: eta.low_data === true,
          }
        : null,
      blocking: r.blocking === true,
      place: num(r.place),
      leaseId: str(r.lease_id),
      stale: r.stale === true,
      slot: str(r.slot),
      profile: str(r.profile),
      serial: str(r.serial),
    };
  };
  const hosts: HubStatus["hosts"] = {};
  for (const [key, value] of Object.entries(doc.hosts)) {
    const v = obj(value);
    hosts[key] = {
      phones: rows(v.phones).map(row),
      locks: rows(v.locks).map(row),
      waiters: rows(v.waiters).map(row),
      reservations: rows(v.reservations).map(row),
      emulators: rows(v.emulators).map(row),
    };
  }
  const stale: HubStatus["stale"] = {};
  for (const [key, value] of Object.entries(obj(doc.stale))) {
    const v = obj(value),
      u = isObj(v.unreachable) ? v.unreachable : null;
    stale[key] = {
      since: str(v.since),
      unreachable: u ? { since: str(u.since), reason: str(u.reason) } : null,
    };
  }
  return {
    ok: true,
    status: {
      checkedAt: doc.checked_at,
      hosts,
      registry: {
        rev: num(doc.registry.rev)!,
        resources: rows(doc.registry.resources).map((r) => ({
          id: str(r.id) ?? "unknown",
          lock: str(r.lock),
          name: str(r.name) ?? str(r.id) ?? "unknown",
          kind: str(r.kind),
          host: str(r.host) ?? "unknown",
          deployTarget: r.deploy_target === true,
          retiring: !!r.retired_at || r.visibility === "retiring",
        })),
      },
      stale,
      signals: doc.signals ?? null,
    },
  };
}
export type BoardModel = {
  status: HubStatus | null;
  source: Source;
  checkedAt: string | null;
};
export const emptyModel = (): BoardModel => ({
  status: null,
  source: { name: "status", value: "loading" },
  checkedAt: null,
});
export function fromSnapshot(snapshot: unknown): BoardModel {
  const body = obj(snapshot);
  const parsed = parseStatus(body.status);
  if (!parsed.ok) throw new Error(parsed.error);
  const source = obj(body.source);
  return {
    status: parsed.status,
    checkedAt: parsed.status.checkedAt,
    source: {
      name: str(source.name) ?? "status",
      value: str(source.value) ?? undefined,
      ageSeconds: num(source.ageSeconds) ?? undefined,
      maxSeconds: num(source.maxSeconds) ?? undefined,
      down: source.down === true,
      detail: str(source.detail) ?? undefined,
    },
  };
}
export function applyFrame(
  model: BoardModel,
  name: string,
  data: unknown,
): "ok" | "refetch" | "ignored" {
  if (name !== "ready" && name !== "status" && name !== "reset")
    return "ignored";
  const parsed = parseStatus(obj(data).status);
  if (!parsed.ok) return "refetch";
  model.status = parsed.status;
  model.checkedAt = parsed.status.checkedAt;
  model.source = { name: model.source.name, value: "live", down: false };
  return "ok";
}
export const resetFrame = (
  model: BoardModel,
  data: unknown,
): "ok" | "refetch" => applyFrame(model, "reset", data) as "ok" | "refetch";
export const eventKey = (name: string, data: unknown) =>
  name === "event" ? str(obj(data).event_id) : null;
export const needsPoolsRead = (
  statusRev: number | null,
  requestedRev: number | null,
) => statusRev !== null && statusRev !== requestedRev;
export function parsePools(doc: unknown): Pool[] {
  return rows(obj(obj(doc).pools).pools).map((p) => ({
    name: str(p.name) ?? "unknown",
    kind: str(p.kind),
    members: Array.isArray(p.members)
      ? p.members.filter((m): m is string => typeof m === "string")
      : [],
    gate: str(p.gate),
  }));
}
const age = (date: string | null, now: number) =>
  date && Number.isFinite(Date.parse(date))
    ? Math.max(0, (now - Date.parse(date)) / 1000)
    : null;
export function hostView(key: string, status: HubStatus, now: number) {
  if (key === Object.keys(status.hosts)[0]) return { kind: "own" as const };
  const stale = status.stale[key];
  if (stale?.unreachable)
    return {
      kind: "unreachable" as const,
      reason: stale.unreachable.reason,
      markAgeS: age(stale.unreachable.since, now),
      viewAgeS: age(stale.since, now),
    };
  if (stale)
    return stale.since
      ? {
          kind: "old" as const,
          sinceAgeS: age(stale.since, now),
          approximate: false,
        }
      : { kind: "no-view" as const };
  if (!status.hosts[key]) return { kind: "no-view" as const };
  const sinceAgeS = age(status.checkedAt, now);
  return sinceAgeS !== null && sinceAgeS > 60
    ? { kind: "old" as const, sinceAgeS, approximate: true }
    : { kind: "fresh" as const };
}
export function boardFreshness({
  model,
  stream,
  now,
}: {
  model: BoardModel;
  stream: StreamStatus;
  now: number;
}) {
  const state = model.source.down ? "down" : stream;
  return {
    state,
    lastGoodAt: model.checkedAt,
    lastGoodAgeSeconds: age(model.checkedAt, now),
    writable: state === "live",
    detail: model.source.detail,
  };
}
function hostKeys(status: HubStatus): string[] {
  return [
    ...new Set([
      ...Object.keys(status.hosts),
      ...Object.keys(status.stale),
      ...status.registry.resources.map((r) => r.host),
    ]),
  ];
}
function matchesResource(row: Row, resource: Resource): boolean {
  return (
    row.resource === resource.id ||
    (!row.resource && !!row.lock && row.lock === resource.lock)
  );
}
function unregisteredRows(
  all: Row[],
  registered: Resource[],
  host: string,
): Resource[] {
  const ids = new Set(
    all
      .filter(
        (row) =>
          !row.pool &&
          !registered.some((resource) => matchesResource(row, resource)),
      )
      .map((row) => row.resource ?? row.lock)
      .filter((id): id is string => !!id),
  );
  return [...ids].map((id) => ({
    id,
    lock: id,
    name: id,
    kind: null,
    host,
    deployTarget: false,
    retiring: false,
  }));
}
function resourceRows(view: HostView, registered: Resource[], host: string) {
  const all = [
    ...view.phones,
    ...view.locks,
    ...view.waiters,
    ...view.reservations,
    ...view.emulators,
  ];
  return [...registered, ...unregisteredRows(all, registered, host)].map(
    (resource) => {
      const matches = (row: Row) => matchesResource(row, resource);
      return {
        resource,
        reachability:
          all.find((row) => matches(row) && row.reachability)?.reachability ??
          null,
        holds: [
          ...view.locks.filter(matches),
          ...view.reservations.filter(matches),
        ],
        queue: view.waiters.filter((row) => !row.pool && matches(row)),
        emulators: view.emulators.filter(matches),
      };
    },
  );
}
function poolPlacement(
  pool: Pool,
  key: string,
  keys: string[],
  status: HubStatus,
): boolean {
  const matchingHosts = keys.filter(
    (host) =>
      pool.members.some((member) =>
        status.registry.resources.some(
          (resource) =>
            resource.host === host &&
            (resource.id === member || resource.lock === member),
        ),
      ) ||
      status.registry.resources.some(
        (resource) =>
          resource.host === host &&
          pool.gate !== null &&
          resource.lock === pool.gate,
      ) ||
      status.hosts[host]?.waiters.some((waiter) => waiter.pool === pool.name),
  );
  return matchingHosts.length ? matchingHosts.includes(key) : key === keys[0];
}
// A pool request whose pool the last `pools` read did not name (a failed or older read) still shows, under its own name.
function unknownPools(view: HostView, pools: Pool[]): Pool[] {
  const names = new Set(
    view.waiters
      .map((waiter) => waiter.pool)
      .filter(
        (name): name is string =>
          !!name && !pools.some((pool) => pool.name === name),
      ),
  );
  return [...names].map((name) => ({ name, kind: null, members: [], gate: null }));
}
export function buildBoard(status: HubStatus, pools: Pool[], now: number) {
  const keys = hostKeys(status);
  return keys.map((key) => {
    const view = status.hosts[key] ?? {
      phones: [],
      locks: [],
      waiters: [],
      reservations: [],
      emulators: [],
    };
    const registered = status.registry.resources.filter(
      (resource) => resource.host === key,
    );
    return {
      key,
      view: hostView(key, status, now),
      resources: resourceRows(view, registered, key),
      pools: [...pools, ...unknownPools(view, pools)]
        .filter((pool) => poolPlacement(pool, key, keys, status))
        .map((pool) => ({
          pool,
          queue: view.waiters.filter((waiter) => waiter.pool === pool.name),
        })),
    };
  });
}
export type Board = ReturnType<typeof buildBoard>;
