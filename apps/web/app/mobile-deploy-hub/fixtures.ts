export const checked = "2026-12-10T12:00:00Z";
export const live = { format: 1, contract: 1, checked_at: checked, hosts: { linux: { phones: [{ resource: "s26", reachability: { state: "reachable" } }], locks: [{ resource: "s26", kind: "lease", holder: "agent", why: "test", started_at: checked, expected_end: checked }], waiters: [{ resource: "s26", position: 1, holder: "runner", eta: { lo_ms: 1000, hi_ms: 2000 } }, { pool: "emulators", holder: "pool user", positions: { emu: 1 } }], reservations: [{ resource: "s26", repo: "app" }] }, mac: {} }, registry: { rev: 7, resources: [{ id: "s26", name: "S26", kind: "phone", host: "linux", deploy_target: true }, { id: "emu", name: "Emulator", host: "linux" }] }, stale: {}, signals: {} };
export const snapshot = { source: { name: "status", value: "live" }, status: live };
export const down = { ...snapshot, source: { name: "status", value: "stale", down: true, detail: "timeout" } };
export const asleep = { ...live, stale: { mac: { since: "2026-12-10T09:00:00Z", unreachable: null } } };
export const unreachable = { ...live, stale: { mac: { since: null, unreachable: { since: checked, reason: "timeout" } } } };
export const older = { ...live, signals: undefined };
export const poolAnswer = { pools: { pools: [{ name: "emulators", kind: "emulator", members: ["emu"], gate: null }] } };
