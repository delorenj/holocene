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
