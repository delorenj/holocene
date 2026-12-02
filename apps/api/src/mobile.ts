// Read-only projection of the MOBI-7 device-farm snapshot (HOLOC-25). The hub's own local CLI is
// the only authority; the Holocene API shells out to it exactly like the Crank inventory reader.
// No Bloodbank event is emitted or consumed for this (the snapshot's contract is deliberately
// unregistered), and reading starts no device operation, publisher or recurring background job.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";
import { swr } from "./swr.js";

const execFileAsync = promisify(execFile);

/** The hub repo the snapshot CLI lives in (MOBI-7). Read-only: Holocene never writes there. */
const HUB_DIR = process.env.MOBILE_DEPLOY_HUB_DIR ?? "/home/delorenj/code/mobile-deploy-hub";
/** Headroom above the CLI's own 6000 ms collection deadline. */
const READER_TIMEOUT_MS = 8_000;
const READER_MAX_BUFFER = 4 * 1024 * 1024;
/** Fresh for ~30 s; then served stale (up to 10 min) while one read refreshes; viewers share one in-flight read. */
const SNAPSHOT_TTL_MS = 30_000;
const TEXT_MAX = 240;
/**
 * The mise binary and the PATH entries the reader needs. The live holocene-api.service PATH
 * names the mise installs node bin dir but no mise binary, so a bare "mise" would ENOENT
 * forever; resolve it absolutely (overridable via MOBILE_SNAPSHOT_MISE_BIN) and prepend the
 * dirs `mise x node@24` needs.
 */
const MISE_BIN_DEFAULT = "/home/delorenj/.local/bin/mise";
const READER_PATH_PREFIX = ["/home/delorenj/.local/share/mise/installs/node/latest/bin", "/home/delorenj/.local/bin"];

// ---------------------------------------------------------------------------------------------------------------------
// Projected snapshot: the hub's format-1 document, allowlisted field by field. QA serials, UDIDs
// and ADB identifiers (serial, udid, adb_id, adb_server_port) and host-local paths (cwd) never
// leave this API, whether or not the reader already redacted them.

export type FarmObservation = {
  state: string;
  observed_at: string | null;
  source: string | null;
  error: string | null;
  age_ms: number | null;
  stale: boolean;
};

export type FarmAvailability = {
  available: boolean;
  held: string;
  observation: FarmObservation;
};

export type FarmResource = {
  id: string;
  name: string;
  kind: string;
  host: string;
  /** identity.model only — serial/udid are device identifiers and are never served. */
  model: string | null;
  dedicatedQa: boolean;
  deployTarget: boolean;
  seeded: boolean;
  seedMissing: boolean;
  retiredAt: string | null;
  visibility: string;
  /** The hub lock name this resource claims against (e.g. "adb"); not a device identifier. */
  lock: string | null;
  availability: FarmAvailability;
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

export type FarmWaiter = {
  lease_id: string | null;
  stale: boolean;
  eta: string | null;
  positions: Record<string, number>;
};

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

export type FarmEmulatorManaged = {
  lease_id: string | null;
  slot: string | null;
  profile: string | null;
  avd: string | null;
  created_at: string | null;
  console_port: number | null;
  pids: Array<{ pid: number | null; alive: boolean | null }>;
};

export type FarmEmulatorRunning = {
  avd: string | null;
  pid: number | null;
  /** true: hub-owned; false: foreign process (only when ownership reads succeeded); null: unproven. */
  managed: boolean | null;
  console_port: number | null;
};

export type FarmSnapshot = {
  format: 1;
  observed_at: string | null;
  degraded: boolean;
  errors: Array<{ source: string; error: string }>;
  registry: {
    revision: number | null;
    source: string;
    resources: FarmResource[];
    pools: FarmPool[];
  };
  claims: {
    leases: FarmLock[];
    holds: FarmLock[];
    waiters: FarmWaiter[];
    reservations: FarmReservation[];
  };
  emulator: {
    /** Declared profile definitions — not running instances. */
    profiles: Record<string, Record<string, string | number>>;
    capacity: { configured: number | null; maximum: number | null; default: number | null };
    /** Hub-managed lease records — not process inventory. */
    managed: FarmEmulatorManaged[];
    /** Observed emulator processes. `managed: null` means ownership unproven. */
    running: FarmEmulatorRunning[];
  };
  sources: { status: FarmObservation; inventory: FarmObservation; registry: FarmObservation };
};

export type MobileSource = {
  state: "ok" | "stale" | "down";
  detail?: string;
  snapshotAt?: string;
  ageSeconds?: number;
};

export type MobilePayload = {
  servedAt: string;
  /** True when this is the last good read served past its TTL because the latest read failed. */
  cached: boolean;
  cacheAgeSeconds?: number;
  source: MobileSource;
  snapshot: FarmSnapshot | null;
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const clip = (v: unknown, max = TEXT_MAX): string | undefined => {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const stamp = (v: unknown): string | null => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : null);
const strOrNull = (v: unknown): string | null => clip(v) ?? null;

function projectObservation(raw: unknown): FarmObservation {
  const r = isRecord(raw) ? raw : {};
  return {
    // Any unrecognized/missing state degrades to unknown; it can never imply availability.
    state: clip(r.state) ?? "unknown",
    observed_at: stamp(r.observed_at),
    source: strOrNull(r.source),
    error: strOrNull(r.error),
    age_ms: num(r.age_ms) ?? null,
    // Absent freshness is not freshness: default to stale, matching the hub's verdict copy.
    stale: typeof r.stale === "boolean" ? r.stale : true
  };
}

function projectResource(raw: unknown): FarmResource | undefined {
  if (!isRecord(raw)) return undefined;
  const id = clip(raw.id);
  const kind = clip(raw.kind);
  const host = clip(raw.host);
  if (!id || !kind || !host) return undefined;
  const identity = isRecord(raw.identity) ? raw.identity : {};
  const capabilities = isRecord(raw.capabilities) ? raw.capabilities : {};
  const availability = isRecord(raw.availability) ? raw.availability : {};
  return {
    id,
    name: clip(raw.name) ?? id,
    kind,
    host,
    model: strOrNull(identity.model),
    dedicatedQa: capabilities.dedicated_qa === true,
    deployTarget: raw.deploy_target === true,
    seeded: raw.seeded === true,
    seedMissing: raw.seed_missing === true,
    retiredAt: stamp(raw.retired_at),
    visibility: clip(raw.visibility) ?? "visible",
    lock: strOrNull(raw.lock),
    availability: {
      // A declaration is never availability; defaults fail closed.
      available: availability.available === true,
      held: clip(availability.held) ?? "unknown",
      observation: projectObservation(availability.observation)
    }
  };
}

function projectPool(raw: unknown): FarmPool | undefined {
  if (!isRecord(raw)) return undefined;
  const name = clip(raw.name);
  const kind = clip(raw.kind);
  if (!name || !kind) return undefined;
  return {
    name,
    kind,
    members: Array.isArray(raw.members) ? raw.members.filter((m): m is string => typeof m === "string") : [],
    gate: strOrNull(raw.gate)
  };
}

function projectLock(raw: unknown): FarmLock | undefined {
  if (!isRecord(raw)) return undefined;
  return {
    kind: strOrNull(raw.kind),
    resource: strOrNull(raw.resource),
    lock: strOrNull(raw.lock),
    device: strOrNull(raw.device),
    holder: strOrNull(raw.holder),
    why: strOrNull(raw.why),
    claimant_kind: strOrNull(raw.claimant_kind),
    lease_id: strOrNull(raw.lease_id),
    started_at: stamp(raw.started_at),
    expires_at: stamp(raw.expires_at),
    expected_end: stamp(raw.expected_end)
  };
}

function projectWaiter(raw: unknown): FarmWaiter | undefined {
  if (!isRecord(raw)) return undefined;
  const positions: Record<string, number> = {};
  if (isRecord(raw.positions)) {
    for (const [k, v] of Object.entries(raw.positions)) {
      const p = num(v);
      if (p !== undefined) positions[clip(k) ?? k] = p;
    }
  }
  return {
    lease_id: strOrNull(raw.lease_id),
    stale: raw.stale === true,
    eta: stamp(raw.eta),
    positions
  };
}

function projectReservation(raw: unknown): FarmReservation | undefined {
  if (!isRecord(raw)) return undefined;
  const grace = isRecord(raw.grace) ? raw.grace : null;
  const reach = isRecord(raw.reachability) ? raw.reachability : null;
  return {
    lock: strOrNull(raw.lock),
    device: strOrNull(raw.device),
    resource: strOrNull(raw.resource),
    repo: strOrNull(raw.repo),
    run: strOrNull(raw.run),
    place: num(raw.place) ?? null,
    blocking: raw.blocking === true,
    grace: grace ? { state: strOrNull(grace.state), started_at: stamp(grace.started_at), ends_at: stamp(grace.ends_at) } : null,
    reserved_at: stamp(raw.reserved_at),
    expires_at: stamp(raw.expires_at),
    stale: raw.stale === true,
    deploy_target: raw.deploy_target === true,
    reachability: reach
      ? { state: strOrNull(reach.state), checked_at: stamp(reach.checked_at), age_ms: num(reach.age_ms) ?? null, stale: reach.stale === true }
      : null
  };
}

function projectProfile(raw: unknown): Record<string, string | number> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string") {
      const s = clip(v, 80);
      if (s !== undefined) out[k] = s;
    } else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

function projectManaged(raw: unknown): FarmEmulatorManaged | undefined {
  if (!isRecord(raw)) return undefined;
  const pids: FarmEmulatorManaged["pids"] = [];
  if (Array.isArray(raw.pids)) {
    for (const p of raw.pids) {
      if (!isRecord(p)) continue;
      pids.push({ pid: num(p.pid) ?? null, alive: typeof p.alive === "boolean" ? p.alive : null });
    }
  }
  return {
    lease_id: strOrNull(raw.lease_id),
    slot: strOrNull(raw.slot),
    profile: strOrNull(raw.profile),
    avd: strOrNull(raw.avd),
    created_at: stamp(raw.created_at),
    console_port: num(raw.console_port) ?? null,
    pids
  };
}

function projectRunning(raw: unknown): FarmEmulatorRunning | undefined {
  if (!isRecord(raw)) return undefined;
  return {
    avd: strOrNull(raw.avd),
    pid: num(raw.pid) ?? null,
    // null survives: unproven ownership is not proof of a foreign process.
    managed: typeof raw.managed === "boolean" ? raw.managed : null,
    console_port: num(raw.console_port) ?? null
  };
}

/** The whole document, or undefined when it is not a format-1 snapshot at all. */
export function projectSnapshot(raw: unknown): FarmSnapshot | undefined {
  if (!isRecord(raw) || raw.format !== 1) return undefined;
  const registry = isRecord(raw.registry) ? raw.registry : {};
  const claims = isRecord(raw.claims) ? raw.claims : {};
  const emulator = isRecord(raw.emulator) ? raw.emulator : {};
  const capacity = isRecord(emulator.capacity) ? emulator.capacity : {};
  const profiles: Record<string, Record<string, string | number>> = {};
  if (isRecord(emulator.profiles)) {
    for (const [name, profile] of Object.entries(emulator.profiles)) {
      const projected = projectProfile(profile);
      if (projected && clip(name)) profiles[clip(name)!] = projected;
    }
  }
  const sources = isRecord(raw.sources) ? raw.sources : {};
  const list = <T>(v: unknown, project: (x: unknown) => T | undefined): T[] =>
    Array.isArray(v) ? v.map(project).filter((x): x is T => x !== undefined) : [];
  return {
    format: 1,
    observed_at: stamp(raw.observed_at),
    degraded: raw.degraded === true,
    errors: list(raw.errors, (e) => {
      if (!isRecord(e)) return undefined;
      const source = clip(e.source);
      const error = clip(e.error);
      return source && error ? { source, error } : undefined;
    }),
    registry: {
      revision: num(registry.revision) ?? null,
      source: clip(registry.source) ?? "unavailable",
      resources: list(registry.resources, projectResource),
      pools: list(registry.pools, projectPool)
    },
    claims: {
      leases: list(claims.leases, projectLock),
      holds: list(claims.holds, projectLock),
      waiters: list(claims.waiters, projectWaiter),
      reservations: list(claims.reservations, projectReservation)
    },
    emulator: {
      profiles,
      capacity: {
        // null survives: an unreadable override is unknown capacity, never a healthy default.
        configured: num(capacity.configured) ?? null,
        maximum: num(capacity.maximum) ?? null,
        default: num(capacity.default) ?? null
      },
      managed: list(emulator.managed, projectManaged),
      running: list(emulator.running, projectRunning)
    },
    sources: {
      status: projectObservation(sources.status),
      inventory: projectObservation(sources.inventory),
      registry: projectObservation(sources.registry)
    }
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading, with one in-flight read and a bounded cache.

export type MobileDeps = {
  /** Raw stdout of the hub snapshot CLI. */
  read(): Promise<string>;
  now(): number;
  snapshotTtlMs?: number;
};

/** Env the CLI must not inherit, matching the hub's caller-ignore list: stale caller ADB/Android
 * overrides, hub lease/device exports and Node preloads. HUB_LOCK_DIR and HUB_QA_DEVICES are
 * kept per the contract. */
function scrubEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (/^(ANDROID_|ADB_|HUB_LEASE|HUB_DEVICE$|HUB_DEVICES$|HUB_ADB$|HUB_ADB_SERVER_PORT$|HUB_EMULATOR_POOL$)/.test(k)) continue;
    if (k === "NODE_OPTIONS" || k === "NODE_PATH") continue;
    out[k] = v;
  }
  return out;
}

type Run = (file: string, args: string[], opts: { cwd: string; timeout: number; maxBuffer: number; env: NodeJS.ProcessEnv }) => Promise<{ stdout: string }>;

export function defaultMobileDeps(opts: { run?: Run; hubDir?: string; miseBin?: string; now?: () => number } = {}): MobileDeps {
  const hubDir = opts.hubDir ?? HUB_DIR;
  const miseBin = opts.miseBin ?? process.env.MOBILE_SNAPSHOT_MISE_BIN ?? MISE_BIN_DEFAULT;
  const run: Run =
    opts.run ??
    ((file, args, ro) =>
      execFileAsync(file, args, { cwd: ro.cwd, timeout: ro.timeout, maxBuffer: ro.maxBuffer, encoding: "utf8", env: ro.env }).then((r) => ({ stdout: r.stdout })));
  return {
    read: async () => {
      const env = scrubEnv({ ...process.env });
      // The service PATH lacks the mise binary's dir; give `mise x node@24` both the installs
      // node bin dir and the mise bin dir explicitly, ahead of whatever PATH was inherited.
      env.PATH = [...READER_PATH_PREFIX, ...(env.PATH ? [env.PATH] : [])].join(":");
      const { stdout } = await run(miseBin, ["x", "node@24", "--", "node", "tools/device/hub-farm-snapshot.mjs", "--json"], {
        cwd: hubDir,
        timeout: READER_TIMEOUT_MS,
        maxBuffer: READER_MAX_BUFFER,
        env
      });
      return stdout;
    },
    now: opts.now ?? Date.now
  };
}

/** A bounded, bounded-vocabulary failure detail: never stderr, a path or exception text. */
function failedDetail(error: unknown): string {
  if (error && typeof error === "object" && (error as { killed?: unknown }).killed === true) return "Device farm reader timed out.";
  return "Device farm snapshot unavailable.";
}

export function createMobileHub(deps: MobileDeps) {
  type Stored = { at: number; snapshot: FarmSnapshot };
  // Kept apart from the swr value: invalidate() forgets that, but a failed rebuild still falls back
  // to the last good snapshot (labelled stale), exactly as before.
  let lastGood: Stored | undefined;
  // Set by a failed rebuild (also a background one), cleared by the next good one.
  let failure: { error: unknown } | undefined;
  const ttl = deps.snapshotTtlMs ?? SNAPSHOT_TTL_MS;

  async function collect(): Promise<Stored> {
    try {
      const raw = await deps.read();
      // The same output bound applies to injected/equally authoritative readers.
      if (Buffer.byteLength(raw) > READER_MAX_BUFFER) throw new Error("output_limit");
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error("malformed_output");
      }
      const snapshot = projectSnapshot(parsed);
      if (!snapshot) throw new Error("malformed_output");
      const stored = { at: deps.now(), snapshot };
      if (!lastGood || stored.at >= lastGood.at) lastGood = stored;
      failure = undefined;
      return stored;
    } catch (error) {
      failure = { error };
      throw error;
    }
  }

  // Past `ttl` the last snapshot is served at once while one reader run refreshes it behind the
  // request (src/swr.ts); only a cold or 10-minute-old cache makes a poll wait for the reader
  // (it spawns mise + node, a second or more). The farm only changes through the hub CLI, which
  // this module never calls, so nothing here invalidates; invalidate() is there for a caller that
  // does act on the farm.
  const cache = swr(collect, { freshMs: ttl, maxStaleMs: Math.max(ttl, 600_000), now: () => deps.now() });

  function serve(stored: Stored, now: number, cached: boolean, detail?: string): MobilePayload {
    const ageSeconds = Math.max(0, Math.floor((now - stored.at) / 1000));
    return {
      servedAt: new Date(now).toISOString(),
      cached,
      ...(cached ? { cacheAgeSeconds: ageSeconds } : {}),
      source: {
        state: cached ? "stale" : "ok",
        ...(detail ? { detail } : {}),
        snapshotAt: new Date(stored.at).toISOString(),
        ageSeconds
      },
      snapshot: stored.snapshot
    };
  }

  async function read(): Promise<MobilePayload> {
    try {
      const stored = await cache.get();
      const now = deps.now();
      // A snapshot older than the TTL whose refresh failed keeps its observation age and is
      // labelled cached/stale. One merely awaiting its background refresh is served as ok: its
      // snapshotAt/ageSeconds say how old it is.
      if (failure && now - stored.at >= ttl) return serve(stored, now, true, failedDetail(failure.error));
      return serve(stored, now, false);
    } catch (error) {
      // Never a healthy empty farm, and a reader that never worked is visibly down.
      if (lastGood) return serve(lastGood, deps.now(), true, failedDetail(error));
      return {
        servedAt: new Date(deps.now()).toISOString(),
        cached: false,
        source: { state: "down", detail: failedDetail(error) },
        snapshot: null
      };
    }
  }

  return { read, invalidate: () => cache.invalidate(), warm: () => cache.warm() };
}

export function registerMobileRoutes(app: FastifyInstance, hub: ReturnType<typeof createMobileHub>) {
  app.get("/api/modules/mobile/devices", async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    const payload = await hub.read();
    if (!payload.snapshot) return reply.status(503).send({ error: payload.source.detail ?? "Device farm snapshot unavailable." });
    return payload;
  });
}
