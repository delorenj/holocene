import type { Signal, Source } from "../hub/types";

// The Mobile tab's view logic, mirroring the /api/modules/mobile/devices payload (HOLOC-25).
// Every state derives from hub observations and claims — never from registry presence alone —
// and anything stale, missing, failed or other-host degrades to Unknown.

export type FarmObservation = {
  state: string;
  observed_at: string | null;
  source: string | null;
  error: string | null;
  age_ms: number | null;
  stale: boolean;
};

export type FarmResource = {
  id: string;
  name: string;
  kind: string;
  host: string;
  /** identity.model only; serials and UDIDs never leave the API. */
  model: string | null;
  dedicatedQa: boolean;
  deployTarget: boolean;
  seeded: boolean;
  seedMissing: boolean;
  retiredAt: string | null;
  visibility: string;
  lock: string | null;
  availability: { available: boolean; held: string; observation: FarmObservation };
};

export type FarmPool = { name: string; kind: string; members: string[]; gate: string | null };

export type FarmLock = {
  kind: string | null;
  resource: string | null;
  lock: string | null;
  device: string | null;
  holder: string | null;
  why: string | null;
  claimant_kind: string | null;
  lease_id: string | null;
  started_at: string | null;
  expires_at: string | null;
  expected_end: string | null;
};

export type FarmWaiter = { lease_id: string | null; stale: boolean; eta: string | null; positions: Record<string, number> };

export type FarmReservation = {
  lock: string | null;
  device: string | null;
  resource: string | null;
  repo: string | null;
  run: string | null;
  place: number | null;
  blocking: boolean;
  grace: { state: string | null; started_at: string | null; ends_at: string | null } | null;
  reserved_at: string | null;
  expires_at: string | null;
  stale: boolean;
  deploy_target: boolean;
  reachability: { state: string | null; checked_at: string | null; age_ms: number | null; stale: boolean } | null;
};

export type FarmSnapshot = {
  format: 1;
  observed_at: string | null;
  degraded: boolean;
  errors: Array<{ source: string; error: string }>;
  registry: { revision: number | null; source: string; resources: FarmResource[]; pools: FarmPool[] };
  claims: { leases: FarmLock[]; holds: FarmLock[]; waiters: FarmWaiter[]; reservations: FarmReservation[] };
  emulator: {
    profiles: Record<string, Record<string, string | number>>;
    capacity: { configured: number | null; maximum: number | null; default: number | null };
    managed: Array<{
      lease_id: string | null;
      slot: string | null;
      profile: string | null;
      avd: string | null;
      created_at: string | null;
      console_port: number | null;
      pids: Array<{ pid: number | null; alive: boolean | null }>;
    }>;
    running: Array<{ avd: string | null; pid: number | null; managed: boolean | null; console_port: number | null }>;
  };
  sources: { status: FarmObservation; inventory: FarmObservation; registry: FarmObservation };
};

export type MobilePayload = {
  servedAt: string;
  cached: boolean;
  cacheAgeSeconds?: number;
  source: { state: "ok" | "stale" | "down"; detail?: string; snapshotAt?: string; ageSeconds?: number };
  snapshot: FarmSnapshot | null;
};

export type FarmClaimsLike = FarmSnapshot["claims"];

// ---------- device state ----------

export type DeviceState = "available" | "in-use" | "offline" | "needs-authorization" | "unknown";

export const STATE_LABEL: Record<DeviceState, string> = {
  available: "Available",
  "in-use": "In use",
  offline: "Offline",
  "needs-authorization": "Needs authorization",
  unknown: "Unknown"
};

export type DeviceView = {
  state: DeviceState;
  /** Only a granted lease supplies these; a hold, reservation or waiter never does. */
  holder?: string;
  why?: string;
  leaseExpiresAt?: string;
  note?: string;
};

const matches = (r: FarmResource, row: { resource: string | null; device: string | null; lock: string | null }) =>
  row.resource === r.id || row.device === r.id || (r.lock !== null && row.lock === r.lock);

export function leaseOf(r: FarmResource, claims: FarmSnapshot["claims"]): FarmLock | undefined {
  return claims.leases.find((l) => matches(r, l));
}

export function holdOf(r: FarmResource, claims: FarmSnapshot["claims"]): FarmLock | undefined {
  return claims.holds.find((h) => matches(r, h));
}

export function reservationOf(r: FarmResource, claims: FarmSnapshot["claims"]): FarmReservation | undefined {
  return claims.reservations.find((res) => !res.stale && matches(r, res));
}

/** Why an observation cannot be read as current. */
export function unknownNote(r: FarmResource): string | undefined {
  const obs = r.availability.observation;
  if (obs.error === "other-host-not-observed") return "Declared — not observable from this host";
  if (obs.error === "unsupported-identity") return "Declared — unsupported identity";
  if (obs.stale && obs.observed_at) return "last observation is stale";
  if (obs.error) return `unobserved: ${obs.error}`;
  return undefined;
}

/**
 * The one text state of a registered resource. A current reachable, free, unqueued, unreserved
 * resource — and only that — is Available; stale, missing or failed observations never imply it.
 */
export function deviceView(r: FarmResource, claims: FarmSnapshot["claims"]): DeviceView {
  const obs = r.availability.observation;
  const held = r.availability.held;
  // Stale anything is Unknown: a stale observation is not a current one.
  if (obs.stale) return { state: "unknown", note: unknownNote(r) };
  if (obs.state === "offline" || obs.state === "unreachable") return { state: "offline" };
  if (obs.state === "needs-authorization" || obs.state === "unauthorized") return { state: "needs-authorization" };
  if (obs.state !== "reachable" || !obs.observed_at) return { state: "unknown", note: unknownNote(r) };
  // Reachable now. Held state decides between in use and provably free.
  if (held === "unknown") return { state: "unknown", note: unknownNote(r) };
  if (held !== "free") {
    const lease = leaseOf(r, claims);
    if (lease) return { state: "in-use", holder: lease.holder ?? undefined, why: lease.why ?? undefined, leaseExpiresAt: lease.expires_at ?? undefined };
    // Holds, reservations and waiters are never presented as a granted lease.
    const hold = holdOf(r, claims);
    if (hold) return { state: "in-use", note: hold.holder ? `job hold by ${hold.holder} — not a lease` : "job hold — not a lease" };
    if (held === "reserved" || reservationOf(r, claims)) return { state: "in-use", note: "reserved — not a granted lease" };
    return { state: "in-use", note: `held (${held})` };
  }
  if (r.availability.available) return { state: "available" };
  // Reachable and free, but queued or reserved: free capacity is not provable.
  return { state: "unknown", note: "queued or reserved — not provably available" };
}

export function stateSignal(state: DeviceState): Signal {
  switch (state) {
    case "available": return "cleared";
    case "in-use": return "working";
    case "offline": return "broken";
    case "needs-authorization": return "you";
    default: return "unknown";
  }
}

// ---------- form and lanes ----------

/** kind: phone is not proof of a handset: use the registry identity when it names a tablet. */
export function formOf(r: FarmResource): "phone" | "tablet" {
  if (r.kind === "ios-lane") return "tablet";
  const text = `${r.model ?? ""} ${r.name} ${r.id}`;
  return /\btab(let)?\b|sm-t\d|ipad/i.test(text) ? "tablet" : "phone";
}

/** The iOS lane is only ever the hub's declaration plus host-local observation — never connected. */
export function iosLaneNote(r: FarmResource): string | undefined {
  if (r.kind !== "ios-lane") return undefined;
  const err = r.availability.observation.error;
  if (err === "unsupported-identity") return "Declared — unsupported identity";
  return "Declared — not observable from this host";
}

/**
 * The deploy-target flag's label, or undefined when the resource must not be presented as
 * deployable. The iOS lane's registry declaration is deploy_target: true but the lane is a
 * declaration, never an observable target — it never gets deployable wording.
 */
export function deployTargetLabel(r: FarmResource): string | undefined {
  if (r.kind === "ios-lane") return undefined;
  return r.deployTarget ? "deploy target" : undefined;
}

// ---------- emulator section ----------

/** Unknown capacity stays unknown; free capacity is never inferred from incomplete inventory. */
export function capacityLabel(capacity: FarmSnapshot["emulator"]["capacity"]): string {
  if (capacity.configured === null) return "Configured capacity unknown — the hub could not read it";
  const parts = [`${capacity.configured} configured`];
  if (capacity.maximum !== null) parts.push(`${capacity.maximum} maximum`);
  if (capacity.default !== null) parts.push(`default ${capacity.default}`);
  return parts.join(" · ");
}

/** managed: null means ownership unproven — never foreign. */
export function ownershipLabel(managed: boolean | null): string {
  if (managed === true) return "Hub-managed";
  if (managed === false) return "Foreign process";
  return "Ownership unproven";
}

// ---------- source strip ----------

const ageOf = (iso: string | null, now: number): number | undefined => {
  if (!iso) return undefined;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 1000)) : undefined;
};

/** The hub source strip: the API read itself plus each of the snapshot's own sources. */
export function sourceViews(payload: MobilePayload, now: number): Source[] {
  const servedAge = ageOf(payload.servedAt, now) ?? 0;
  const out: Source[] = [
    {
      name: "farm snapshot",
      value: payload.source.state === "down" ? undefined : payload.cached ? "cached" : "live",
      ...(payload.source.ageSeconds !== undefined ? { ageSeconds: payload.source.ageSeconds + servedAge, maxSeconds: 30 } : {}),
      ...(payload.source.state === "down" ? { down: true } : {}),
      ...(payload.source.detail ? { detail: payload.source.detail } : {})
    }
  ];
  if (payload.snapshot) {
    for (const [name, obs] of Object.entries(payload.snapshot.sources)) {
      const age = ageOf(obs.observed_at, now);
      out.push({
        name,
        value: obs.state,
        ...(age !== undefined ? { ageSeconds: age } : {}),
        ...(obs.state !== "observed" || obs.stale ? { down: true, detail: obs.error ?? "unobserved" } : {})
      });
    }
  }
  return out;
}
