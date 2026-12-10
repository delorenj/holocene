import type { HubStatus, Row } from "./board-model";
import { HOLD_PATHS } from "./write-client";

type Obj = Record<string, unknown>;

/** The module's call-class bounds (`TIMEOUT_MS` in apps/api/src/mobile-deploy-hub.ts), which a lost answer waits out. */
export const HOLD_BOUND_MS = { write: 25_000, emulatorTake: 900_000, slotForceRelease: 210_000 } as const;
/** AD-65: an id the board has not shown by its class bound plus 30 s reads "not taken". */
export const GRACE_MS = 30_000;

export type HoldKind = "lease" | "extend" | "release" | "force" | "reservation" | "cancel";
/** A Hold write that was sent and has no known outcome yet: in flight, or answered with an unknown outcome. */
export type PendingHold = {
  kind: HoldKind;
  /** The Lease id a take minted or an action names; the request id of a cancel. */
  leaseId: string | null;
  /** The lock a slot force-release or a Reservation cancel acts on. */
  lock?: string | null;
  runKey?: string | null;
  /** The Lease's `expires_at` when the extend was sent. */
  expiresAt?: string | null;
  host?: string | null;
  at: number;
  boundMs: number;
  inFlight?: boolean;
};
/** One Hold write, ready to send: where it goes, its body, and what the board shows once it applied. */
export type HoldWrite = { key: string; path: string; body: Obj; pending: Omit<PendingHold, "at" | "inFlight"> };

const SLOT = /^emulator-[0-9]+$/;
const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A fresh Lease id (AD-65): `l-` (a phone or lane) or `e-` (an emulator take) plus 12 lowercase hex from `crypto.getRandomValues`,
 * never one `used` already names. */
export function mintLeaseId(
  prefix: "l" | "e",
  used: (id: string) => boolean,
  random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes),
): string {
  for (let i = 0; i < 16; i++) {
    const id = `${prefix}-${hex(random(new Uint8Array(6)))}`;
    if (!used(id)) return id;
  }
  throw new Error("could not mint a fresh lease id");
}

/** An emulator take: the emulator Pool's word, or a Resource of kind `emulator-pool`. */
export const isEmulatorTarget = (target: string, kind: string | null) => target === "emulator" || kind === "emulator-pool";

/** Whole minutes above 0, as typed; anything else throws (nothing is sent). */
export function parseMinutes(text: string): number {
  const value = Number(text.trim());
  if (!text.trim() || !Number.isSafeInteger(value) || value < 1) throw new Error("Minutes must be a whole number above 0");
  return value;
}

export const leaseKey = (host: string, target: string) => `lease:${host}:${target}`;
export const holdKey = (hold: Row) =>
  hold.runKey ? `reservation:${hold.runKey}:${hold.lock ?? ""}` : `hold:${hold.leaseId ?? hold.lock ?? ""}`;
export const requestKey = (waiter: Row) => `request:${waiter.leaseId ?? ""}`;

/** A take with no wait (AD-64, AD-37): no `wait_ms`, no `require_reachable`; the module adds the holder, actor and `claimant_kind`. */
export function leaseBody(input: { id: string; target: string; minutes: number; why: string }) {
  return { id: input.id, resource: input.target, for_ms: input.minutes * 60_000, why: input.why };
}
const target = (row: Row, resourceId: string) => row.resource ?? resourceId;

export function extendWrite(hold: Row, resourceId: string, minutes: number, overrideWhy?: string): HoldWrite {
  return {
    key: holdKey(hold),
    path: HOLD_PATHS.extend(hold.leaseId!),
    body: { resource: target(hold, resourceId), for_ms: minutes * 60_000, ...(overrideWhy === undefined ? {} : { override: { why: overrideWhy } }) },
    pending: { kind: "extend", leaseId: hold.leaseId, expiresAt: hold.expiresAt, boundMs: HOLD_BOUND_MS.write },
  };
}
export function releaseWrite(hold: Row, resourceId: string): HoldWrite {
  return {
    key: holdKey(hold),
    path: HOLD_PATHS.release(hold.leaseId!),
    body: { resource: target(hold, resourceId) },
    pending: { kind: "release", leaseId: hold.leaseId, boundMs: HOLD_BOUND_MS.write },
  };
}
/** A Lease's force-release by its id; a Hold on an emulator slot by its slot (its path names it, the body only `why`). */
export function forceWrite(hold: Row, resourceId: string, why: string): HoldWrite {
  const slot = !!hold.lock && SLOT.test(hold.lock);
  return {
    key: holdKey(hold),
    path: HOLD_PATHS.forceRelease(slot ? hold.lock! : hold.leaseId!),
    body: slot ? { why } : { resource: target(hold, resourceId), why },
    pending: { kind: "force", leaseId: hold.leaseId, lock: hold.lock, boundMs: slot ? HOLD_BOUND_MS.slotForceRelease : HOLD_BOUND_MS.write },
  };
}
/** A Reservation's cancel: its run key in the path, its lock by `name` (the hub forwards `mac-ios` to the Mac). */
export function reservationWrite(hold: Row, why: string): HoldWrite {
  return {
    key: holdKey(hold),
    path: HOLD_PATHS.reservation(hold.runKey!),
    body: { name: hold.lock, why },
    pending: { kind: "reservation", leaseId: null, runKey: hold.runKey, lock: hold.lock, boundMs: HOLD_BOUND_MS.write },
  };
}
/** A queued request's cancel. A Pool request names its Pool, and as `resource` the Pool word (`phone`, `emulator`) or else the lock it stands in. */
export function cancelWrite(waiter: Row, resourceId: string, why = ""): HoldWrite {
  const pool = waiter.pool;
  const resource = pool ? (pool === "phone" || pool === "emulator" ? pool : waiter.lock ?? pool) : target(waiter, resourceId);
  return {
    key: requestKey(waiter),
    path: HOLD_PATHS.cancel(waiter.leaseId!),
    body: { resource, ...(pool ? { pool } : {}), ...(why.trim() ? { why } : {}) },
    pending: { kind: "cancel", leaseId: waiter.leaseId, boundMs: HOLD_BOUND_MS.write },
  };
}

/** `https://github.com/<repo>/actions/runs/<run>` for a deploy run; null for a local run or the catch-up (no run) or a repo that is not `owner/name`. */
export function runLink(repo: string | null, run: string | null): string | null {
  return repo && run && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) && /^[0-9]+$/.test(run)
    ? `https://github.com/${repo}/actions/runs/${run}`
    : null;
}

export type HoldAction =
  | { kind: "own" }
  | { kind: "other" }
  | { kind: "reservation" }
  | { kind: "job"; link: string | null }
  | { kind: "loading" }
  | { kind: "none" };
/** What a Hold row offers (FR-11, AD-66): an own Lease release and extend, any other Lease force-release, a Reservation cancel,
 * a Job Hold nothing (a link to its run). `own` null means the identity read has not answered yet. */
export function holdActions(hold: Row, own: string[] | null): HoldAction {
  if (hold.runKey) return hold.lock ? { kind: "reservation" } : { kind: "none" };
  if (hold.kind === "lock") return { kind: "job", link: runLink(hold.repo, hold.run) };
  if (hold.kind !== "lease" || !hold.leaseId) return { kind: "none" };
  if (own === null) return { kind: "loading" };
  return hold.holder !== null && own.includes(hold.holder) ? { kind: "own" } : { kind: "other" };
}
/** What a queued row offers: a Lease request can be cancelled; a deploy job's ticket ends only with its run (FR-11). */
export function waiterActions(waiter: Row): { kind: "cancel" } | { kind: "job"; link: string | null } | { kind: "none" } {
  if (waiter.kind === "job" || waiter.kind === "hub-job") return { kind: "job", link: runLink(waiter.repo, waiter.run) };
  return waiter.leaseId ? { kind: "cancel" } : { kind: "none" };
}

const everyHost = (status: HubStatus) => Object.values(status.hosts);
const leaseRows = (status: HubStatus) => everyHost(status).flatMap((v) => [...v.locks, ...v.phones, ...v.emulators]);

/** How the board answers a write whose outcome is unknown (AD-65): applied (or, for an extend, the Lease gone), else expired once
 * its class bound plus 30 s has passed with no sign on the board, else still waiting. */
export function resolveHold(pending: PendingHold, status: HubStatus | null, now: number): "applied" | "gone" | "expired" | "waiting" {
  if (status) {
    const id = pending.leaseId;
    const shows = (rows: Row[]) => rows.some((row) => (id ? row.leaseId === id : !!pending.lock && row.lock === pending.lock));
    if (pending.kind === "lease" && shows(leaseRows(status))) return "applied";
    if (pending.kind === "extend") {
      const row = everyHost(status).flatMap((v) => v.locks).find((r) => r.leaseId === id);
      if (!row) return "gone";
      const before = pending.expiresAt ? Date.parse(pending.expiresAt) : NaN;
      if (row.expiresAt && Date.parse(row.expiresAt) > (Number.isFinite(before) ? before : -Infinity)) return "applied";
    }
    if ((pending.kind === "release" || pending.kind === "force") && !shows(leaseRows(status))) return "applied";
    if (pending.kind === "reservation" && !everyHost(status).some((v) => v.reservations.some((r) => r.runKey === pending.runKey && r.lock === pending.lock)))
      return "applied";
    if (pending.kind === "cancel" && !everyHost(status).some((v) => v.waiters.some((w) => w.leaseId === id))) return "applied";
  }
  return now - pending.at >= pending.boundMs + GRACE_MS ? "expired" : "waiting";
}

export function resolutionText(pending: PendingHold, result: "applied" | "gone" | "expired"): string {
  const seconds = Math.round((pending.boundMs + GRACE_MS) / 1000);
  if (result === "expired")
    return pending.kind === "lease"
      ? `Not taken: the board has not shown ${pending.leaseId} in ${seconds} s.`
      : `No change seen on the board in ${seconds} s; check the board before trying again.`;
  if (result === "gone") return "The Lease is gone from the board.";
  return {
    lease: `Taken: the board shows ${pending.leaseId}.`,
    extend: "Extended: the board shows the later expiry.",
    release: `Released: the board no longer shows ${pending.leaseId}.`,
    force: "Force-released: the Hold is gone from the board.",
    reservation: "Cancelled: the Reservation is gone from the board.",
    cancel: "Cancelled: the request is gone from the queue.",
  }[pending.kind];
}

const s = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "unknown");
/** The line a successful answer shows, from the hub's answer shapes (contract: Lease, Release, ForceRelease, ReservationForceRelease, Cancel). */
export function successLine(kind: HoldKind, body: Obj, target = ""): string {
  switch (kind) {
    case "lease": {
      // A Pool take answers the member it took: name it, and the Pool it came from.
      const got = typeof body.resource === "string" ? body.resource : target || "unknown";
      return `Leased ${got}${target && target !== got ? ` from ${target}` : ""} as ${s(body.lease_id)} until ${s(body.expires_at)}`;
    }
    case "extend":
      return `Extended ${s(body.lease_id)} until ${s(body.expires_at)}`;
    case "release":
      return `Released ${s(body.lease_id)}: ${s(body.outcome)}`;
    case "force":
      return `Force-released ${s(body.lease_id)} (held by ${s(body.holder)})`;
    case "reservation":
      return `Cancelled reservation ${s(body.run_key)}`;
    case "cancel":
      return `Cancelled request ${s(body.request_id)}`;
  }
}

/** A take's id kept in `sessionStorage` from before the POST until its outcome is resolved (AD-65), so a reload still resolves it. */
export type StoredLease = { target: string; host: string; at: number; boundMs: number };
const STORE_KEY = "mdh-lease-ids";
function storage(): Storage | null {
  try {
    return (globalThis as { sessionStorage?: Storage }).sessionStorage ?? null;
  } catch {
    return null;
  }
}
function readAll(): Record<string, StoredLease> {
  try {
    const raw: unknown = JSON.parse(storage()?.getItem(STORE_KEY) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(
      Object.entries(raw as Obj).filter((entry): entry is [string, StoredLease] => {
        const v = entry[1] as Obj;
        return /^[le]-[0-9a-f]{12}$/.test(entry[0]) && !!v && typeof v === "object" && typeof v.target === "string" && typeof v.host === "string" &&
          typeof v.at === "number" && Number.isFinite(v.at) && typeof v.boundMs === "number" && Number.isFinite(v.boundMs);
      }),
    );
  } catch {
    return {};
  }
}
function writeAll(all: Record<string, StoredLease>) {
  try {
    const store = storage();
    if (!store) return;
    if (Object.keys(all).length) store.setItem(STORE_KEY, JSON.stringify(all));
    else store.removeItem(STORE_KEY);
  } catch {
    /* storage blocked: the page still resolves the take in memory */
  }
}
export const leaseStore = {
  load: readAll,
  has: (id: string) => Object.hasOwn(readAll(), id),
  remember(id: string, entry: StoredLease) {
    writeAll({ ...readAll(), [id]: entry });
  },
  forget(id: string) {
    const all = readAll();
    if (!Object.hasOwn(all, id)) return;
    delete all[id];
    writeAll(all);
  },
};
