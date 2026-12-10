export const checked = "2026-12-10T12:00:00Z";
export const live = {
  format: 1,
  contract: 1,
  checked_at: checked,
  hosts: {
    linux: {
      phones: [{ resource: "s26", reachability: { state: "reachable" } }],
      locks: [
        {
          resource: "s26",
          lock: "adb",
          kind: "lease",
          holder: "agent",
          why: "test",
          started_at: "2026-12-10T11:48:00Z",
          expected_end: "2026-12-10T12:05:00Z",
        },
      ],
      waiters: [
        {
          resource: "s26",
          position: 1,
          lock: "adb",
          kind: "job",
          claimant_kind: "deploy",
          holder: "runner",
          eta: { lo_ms: 1000, hi_ms: 2000, low_data: false },
        },
        {
          pool: "emulators",
          kind: "job",
          claimant_kind: "deploy",
          holder: "pool user",
          positions: { emu: 1 },
        },
      ],
      reservations: [
        {
          resource: "s26",
          lock: "adb",
          run_key: "app:1",
          repo: "app",
          run: "1",
          place: 1,
          blocking: true,
          reserved_at: checked,
          expires_at: "2026-12-10T12:05:00Z",
        },
      ],
    },
    mac: {},
  },
  registry: {
    rev: 7,
    resources: [
      {
        id: "s26",
        lock: "adb",
        seeded: true,
        visibility: "active",
        name: "S26",
        kind: "phone",
        host: "linux",
        deploy_target: true,
      },
      {
        id: "emu",
        lock: "emu",
        seeded: true,
        visibility: "active",
        name: "Emulator",
        host: "linux",
      },
    ],
  },
  stale: {},
  signals: {},
};
export const signalled = {
  ...live,
  signals: {
    starving: [
      { host: "linux", resource: "s26", claimant: { kind: "robot", holder: "starving-claimant" }, since: "2026-12-10T11:50:00Z", starving_at: checked },
      { host: "linux", resource: "s26", since: checked, starving_at: "2026-12-10T12:05:00Z" },
    ],
    pending: [
      { host: "linux", resource: "s26", at: checked, holds: [{ role: "ahead", place: 1, kind: "job", holder: "runner" }, { role: "holder", kind: "lease", holder: "alice", why: "test", until: "2026-12-10T12:05:00Z" }], holds_more: 2 },
      { resource: "s26", holds: null, blocked_by: "lease l-abc by alice" },
    ],
    away: [{ host: "linux", resource: "s26", state: "offline", since: checked, flag_at: checked, view_at: "2026-12-10T11:58:00Z" }],
    retire: [{ host: "linux", resource: "s26", absent_since: checked, suggest_at: checked, view_at: null }],
    hot: [{ resource: "s24" }],
  },
};
export const snapshot = {
  source: { name: "status", value: "live" },
  status: live,
};
export const down = {
  ...snapshot,
  source: {
    name: "status",
    value: "stale",
    down: true,
    ageSeconds: 90,
    detail: "timeout",
  },
};
export const asleep = {
  ...live,
  stale: { mac: { since: "2026-12-10T09:00:00Z", unreachable: null } },
};
export const unreachable = {
  ...live,
  stale: {
    mac: { since: null, unreachable: { since: checked, reason: "timeout" } },
  },
};
export const older = { ...live, signals: undefined };
export const poolAnswer = {
  pools: {
    pools: [
      { name: "emulators", kind: "emulator", members: ["emu"], gate: null },
    ],
  },
};
// The Registry as the hub serves it under `status.registry` (Story 16.3): a seeded deploy target and a runtime phone.
export const registryStatus = {
  ...live,
  registry: {
    rev: 8,
    resources: [
      { id: "s26", lock: "adb", name: "s26", kind: "phone", host: "linux", identity: { serial: "R5S26", model: "Galaxy S26" }, capabilities: { deploy: true }, deploy_target: true, seeded: true, seed_missing: false, visibility: "visible", retired_at: null },
      { id: "res-pixel", lock: "res-pixel", name: "pixel", kind: "phone", host: "linux", identity: { serial: "3A1", model: "Pixel 9", udid: null }, capabilities: { nfc: true, slots: 2 }, deploy_target: false, seeded: false, seed_missing: false, visibility: "visible", retired_at: null },
    ],
  },
};
// Every kind of Hold and waiter the page acts on (Story 16.4): an own Lease on s24 with a lease waiter and a Pool request behind it,
// another holder's Lease on s26, a deploy run's Job Hold and Reservation, a held emulator slot, and the Mac's iPad lane.
export const own = "delorenj@big-chungus";
export const holdsStatus = {
  ...live,
  hosts: {
    linux: {
      phones: [
        { resource: "s24", lock: "s24", lease_id: "l-000000000024", reachability: { state: "reachable" } },
        { resource: "s26", lock: "adb", lease_id: "l-000000000026", reachability: { state: "reachable" } },
      ],
      locks: [
        { resource: "s24", lock: "s24", kind: "lease", lease_id: "l-000000000024", holder: own, why: "qa", started_at: "2026-12-10T11:50:00Z", expires_at: "2026-12-10T12:50:00Z" },
        { resource: "s26", lock: "adb", kind: "lease", lease_id: "l-000000000026", holder: "agent@pane", why: "stuck", started_at: "2026-12-10T11:00:00Z", expires_at: "2026-12-10T12:00:30Z" },
        { resource: "res-auto", lock: "res-auto", kind: "lock", holder: null, repo: "delorenj/holocene", run: "48502787598", started_at: checked },
        { resource: "res-local", lock: "res-local", kind: "lock", holder: "catch-up", repo: null, run: null, started_at: checked },
        { resource: "emulator", lock: "emulator-2", kind: "lease", lease_id: "e-0000000000e2", holder: "someone@else", why: "ui", started_at: checked, expires_at: "2026-12-10T13:00:00Z" },
      ],
      waiters: [
        { resource: "s24", lock: "s24", position: 1, kind: "lease", lease_id: "l-0000000000w1", holder: "agent@pane", why: "next", since: checked },
        { lock: "s24", pool: "phone", request: "l-0000000000p1", lease_id: "l-0000000000p1", kind: "lease", holder: "pool@user", positions: { s24: 2, adb: 1 }, since: checked },
        { resource: "res-auto", lock: "res-auto", position: 1, kind: "job", repo: "delorenj/holocene", run: "48502787599", job: "deploy", since: checked },
      ],
      reservations: [
        { resource: "res-auto", lock: "res-auto", run_key: "delorenj--holocene--48502787598", repo: "delorenj/holocene", run: "48502787598", place: 1, blocking: true, reserved_at: checked, expires_at: "2026-12-10T15:00:00Z" },
      ],
      emulators: [{ resource: "emulator", lease_id: "e-0000000000e2", slot: "emulator-2", profile: "default", serial: "emulator-5556" }],
    },
    mac: { phones: [], locks: [], waiters: [], reservations: [], emulators: [] },
  },
  registry: {
    rev: 9,
    resources: [
      { id: "s24", lock: "s24", name: "S24", kind: "phone", host: "linux", seeded: true, visibility: "visible" },
      { id: "s26", lock: "adb", name: "S26", kind: "phone", host: "linux", deploy_target: true, seeded: true, visibility: "visible" },
      { id: "res-auto", lock: "res-auto", name: "holocene-auto", kind: "phone", host: "linux", visibility: "visible" },
      { id: "res-local", lock: "res-local", name: "local", kind: "phone", host: "linux", visibility: "visible" },
      { id: "emulator", lock: "emulator", name: "emulator", kind: "emulator-pool", host: "linux", seeded: true, visibility: "visible" },
      { id: "ios-lane", lock: "mac-ios", name: "ipad", kind: "ios-lane", host: "mac", seeded: true, visibility: "visible" },
    ],
  },
};
export const holdPools = {
  pools: {
    pools: [
      { name: "phone", kind: "named", members: ["s24", "s26"], gate: null },
      { name: "emulator", kind: "gate", members: [], gate: "emulator" },
    ],
  },
};

// Story 16.5: the module's `capacity` and `utilisation` answers (the hub's projected document under `capacity`/`utilisation`).
const capWindow = { from: "2026-11-26T12:00:00.000Z", to: "2026-12-10T12:00:00.000Z" };
const methodNotes = "Membership is read from current Registry attributes; a no-wait try on a busy lock writes no event, so arrivals are undercounted while the device is busy.";
const capTarget = (over: Record<string, unknown>) => ({
  target: { kind: "resource", id: "x", host: "linux" }, members: ["x"], c: 1,
  sample: { arrivals: 0, holds: 0, flexible: 0, pinned: 0, censored: 0, excluded: { hub_job: 0, internal: 0, smoke: 0, admin: 0, match: 0 } },
  pinned_share: null, low_data: true, method: { name: "btr", warmup_h: 24, traces: 15, scenarios: 2, notes: methodNotes },
  measured: { arrivals_per_week: 0, hold_mean_ms: null, hold_var_ms2: null, wait_mean_ms: null, wait_p95_ms: null, utilisation: 0, abandoned_share: null },
  replay: {
    c: { wait_mean_ms: { lo: 0, hi: 0 }, wait_p95_ms: { lo: 0, hi: 0 }, abandoned: { lo: 0, hi: 0 }, transient: false },
    c_plus_1: { wait_mean_ms: { lo: 0, hi: 0 }, wait_p95_ms: { lo: 0, hi: 0 }, abandoned: { lo: 0, hi: 0 }, transient: false },
  },
  savings_hours_per_week: { lo: 0, hi: 0 }, fidelity: null, flags: [], model: null,
  series: [], bucket_ms: 86_400_000, starved: [], pending: [],
  ...over,
});
/** UJ-4: the phone Pool over 14 days, enough data, a stable model. */
export const phonePoolTarget = capTarget({
  target: { kind: "pool", id: "phone", host: "linux" }, members: ["s24", "s26"], c: 2,
  sample: { arrivals: 230, holds: 212, flexible: 150, pinned: 80, censored: 2, excluded: { hub_job: 4, internal: 0, smoke: 3, admin: 1, match: 0 } },
  pinned_share: 0.35, low_data: false,
  measured: { arrivals_per_week: 115, hold_mean_ms: 1_380_000, hold_var_ms2: 1e11, wait_mean_ms: 540_000, wait_p95_ms: 1_800_000, utilisation: 0.62, abandoned_share: 0.02 },
  replay: {
    c: { wait_mean_ms: { lo: 480_000, hi: 600_000 }, wait_p95_ms: { lo: 1_500_000, hi: 2_100_000 }, abandoned: { lo: 0.01, hi: 0.03 }, transient: false },
    c_plus_1: { wait_mean_ms: { lo: 60_000, hi: 120_000 }, wait_p95_ms: { lo: 300_000, hi: 480_000 }, abandoned: { lo: 0, hi: 0.005 }, transient: false },
  },
  savings_hours_per_week: { lo: 3.5, hi: 4.4 }, fidelity: 1.04, flags: [],
  model: { name: "erlang-c-allen-cunneen", offered_erlangs: 1.31, stable: true, c_min: 2, ca2: 1.1, cs2: 0.9, wq_ms_c: 510_000, wq_ms_c_plus_1: 84_000 },
  series: [
    { start: "2026-12-08T00:00:00.000Z", arrivals: 16, wait_mean_ms: 420_000, wait_p95_ms: 1_200_000, starved: 0 },
    { start: "2026-12-09T00:00:00.000Z", arrivals: 19, wait_mean_ms: 660_000, wait_p95_ms: 2_400_000, starved: 1 },
    { start: "2026-12-10T00:00:00.000Z", arrivals: 3, wait_mean_ms: null, wait_p95_ms: null, starved: 0 },
  ],
  starved: [{ host: "linux", resource: null, pool: "phone", lock: null, lease_id: "l-0123456789ab", request: "l-0123456789ab", claimant: { kind: "agent", holder: "agent@big-chungus", repo: null, run: null }, since: "2026-12-09T10:00:00.000Z", starving_at: "2026-12-09T10:20:00.000Z", ended_at: "2026-12-09T10:41:00.000Z" }],
  pending: [{ host: "linux", event_id: "ev-1", at: "2026-12-09T11:00:00.000Z", lock: "adb", resource: "s26", repo: "delorenj/tower", run: "48500000001", job: "deliver", holds: [{ role: "holder", place: 0, kind: "lease", holder: "agent@big-chungus", lease_id: "l-aaaaaaaaaaaa", why: "qa", since: null, until: null }], holds_more: 0, blocked_by: null, closed_at: null }],
});
/** A single Resource: all pinned, so no flexible demand and no saving. */
export const s26Target = capTarget({
  target: { kind: "resource", id: "s26", host: "linux" }, members: ["s26"], c: 1,
  sample: { arrivals: 80, holds: 78, flexible: 0, pinned: 80, censored: 0, excluded: { hub_job: 0, internal: 0, smoke: 0, admin: 0, match: 0 } },
  pinned_share: 1, low_data: false, flags: ["no-flexible-demand"],
  measured: { arrivals_per_week: 40, hold_mean_ms: 900_000, hold_var_ms2: 1e10, wait_mean_ms: 720_000, wait_p95_ms: 2_000_000, utilisation: 0.48, abandoned_share: 0.05 },
});
/** Low data: measured waits and a replayed range, no modelled point, an unknown flag shown as text. */
export const lowDataTarget = capTarget({
  target: { kind: "resource", id: "s24", host: "linux" }, members: ["s24"], c: 1,
  sample: { arrivals: 18, holds: 18, flexible: 6, pinned: 12, censored: 0, excluded: { hub_job: 0, internal: 0, smoke: 0, admin: 0, match: 0 } },
  pinned_share: 0.6667, low_data: true, flags: ["low-data", "brand-new-flag"],
  replay: {
    c: { wait_mean_ms: { lo: 30_000, hi: 90_000 }, wait_p95_ms: { lo: 60_000, hi: 300_000 }, abandoned: { lo: 0, hi: 0 }, transient: false },
    c_plus_1: { wait_mean_ms: { lo: 0, hi: 20_000 }, wait_p95_ms: { lo: 0, hi: 60_000 }, abandoned: { lo: 0, hi: 0 }, transient: false },
  },
  savings_hours_per_week: { lo: 0.1, hi: 0.4 },
  model: { name: "erlang-c-allen-cunneen", offered_erlangs: 0.4, stable: true, c_min: 1, ca2: 1, cs2: 1, wq_ms_c: 999_000, wq_ms_c_plus_1: 111_000 },
});
/** Offered load at or over c: no steady state, the replay is transient. */
export const unstableTarget = capTarget({
  target: { kind: "pool", id: "emulator", host: "linux" }, members: ["emulator"], c: 2,
  sample: { arrivals: 400, holds: 380, flexible: 400, pinned: 0, censored: 12, excluded: { hub_job: 0, internal: 30, smoke: 0, admin: 0, match: 0 } },
  pinned_share: 0, low_data: false, flags: ["transient"],
  replay: {
    c: { wait_mean_ms: { lo: 3_600_000, hi: 7_200_000 }, wait_p95_ms: { lo: 7_200_000, hi: 14_400_000 }, abandoned: { lo: 0.2, hi: 0.3 }, transient: true },
    c_plus_1: { wait_mean_ms: { lo: 600_000, hi: 900_000 }, wait_p95_ms: { lo: 1_200_000, hi: 1_800_000 }, abandoned: { lo: 0.05, hi: 0.1 }, transient: true },
  },
  savings_hours_per_week: { lo: 20, hi: 35 },
  model: { name: "erlang-c-allen-cunneen", offered_erlangs: 2.4, stable: false, c_min: 3, ca2: null, cs2: null, wq_ms_c: null, wq_ms_c_plus_1: null },
});
export const capacityAnswer = {
  source: { name: "mobile-deploy-hub/capacity", value: "live", ageSeconds: 0, maxSeconds: 60, down: false },
  predates: [],
  capacity: { format: 1, contract: 1, window: capWindow, checked_at: "2026-12-10T12:00:03.000Z", partial: false, synced_through: { linux: "2026-12-10T12:00:03.000Z", mac: "2026-12-10T11:59:00.000Z" }, targets: [phonePoolTarget, unstableTarget, s26Target, lowDataTarget] },
};
export const capacityPredates = {
  source: { name: "mobile-deploy-hub/capacity", value: "live", ageSeconds: 0, maxSeconds: 60, down: false, detail: "hub predates /capacity" },
  predates: ["route"],
  capacity: null,
};
const util = (held: number, reserved: number, idle: number, away: number, unknown: number, span = 1_209_600_000) => ({
  span_ms: span,
  ms: { held: held * span, idle_while_reserved: reserved * span, idle: idle * span, away: away * span, unknown: unknown * span },
  shares: { held, idle_while_reserved: reserved, idle, away, unknown },
});
export const utilisationAnswer = {
  source: { name: "mobile-deploy-hub/utilisation", value: "live", ageSeconds: 0, maxSeconds: 60, down: false },
  predates: [],
  utilisation: {
    format: 1, from: capWindow.from, to: capWindow.to, window_ms: 1_209_600_000, partial: false, synced_through: { linux: capWindow.to }, checked_at: capWindow.to,
    resources: [
      { id: "s26", name: "S26", kind: "phone", host: "linux", ...util(0.5, 0.25, 0.125, 0.0625, 0.0625) },
      { id: "emulator", name: "emulator", kind: "emulator-pool", host: "linux", ...util(0.25, 0, 0.75, 0, 0, 2_419_200_000) },
    ],
    slots: [
      { resource: "emulator", slot: "emulator-1", ...util(0.5, 0, 0.5, 0, 0) },
      { resource: "emulator", slot: "emulator-2", ...util(0, 0, 1, 0, 0) },
    ],
  },
};
