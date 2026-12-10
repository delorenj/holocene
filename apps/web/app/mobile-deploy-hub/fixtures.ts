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
