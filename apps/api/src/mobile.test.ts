import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { createMobileHub, defaultMobileDeps, projectSnapshot, registerMobileRoutes, type MobilePayload } from "./mobile.js";

// Hermetic fixtures for the format-1 device-farm snapshot (MOBI-7). These are fixtures, not live
// device observations: every timestamp, identity and claim below is invented for these tests.

const T0 = Date.parse("2026-11-29T16:00:00.000Z");
const OBS = "2026-11-29T15:59:58.000Z";

// A mutable bag so failure-path variants can degrade any field.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function fixtureSnapshot(): any {
  return {
    format: 1,
    observed_at: OBS,
    degraded: false,
    errors: [],
    registry: {
      revision: 23,
      source: "file",
      resources: [
        {
          id: "s24",
          lock: "s24",
          name: "s24",
          kind: "phone",
          host: "linux",
          identity: { serial: null, model: "SM-S928U" },
          capabilities: { dedicated_qa: true },
          deploy_target: false,
          seeded: true,
          seed_missing: false,
          created_at: "2026-11-25T17:38:25.902Z",
          retired_at: null,
          visibility: "visible",
          availability: {
            available: true,
            held: "free",
            observation: { state: "reachable", observed_at: OBS, source: "adb", error: null, age_ms: 0, stale: false }
          }
        },
        {
          id: "s26",
          lock: "adb",
          name: "s26",
          kind: "phone",
          host: "linux",
          identity: { serial: "FIXTURE-SERIAL-R5GL43A7PCH", model: "SM-S948U" },
          capabilities: {},
          deploy_target: true,
          seeded: true,
          seed_missing: false,
          created_at: "2026-11-25T17:38:25.902Z",
          retired_at: null,
          visibility: "visible",
          availability: {
            available: true,
            held: "free",
            observation: { state: "reachable", observed_at: OBS, source: "adb", error: null, age_ms: 0, stale: false }
          }
        },
        {
          id: "ios-lane",
          lock: "mac-ios",
          name: "ios-lane",
          kind: "ios-lane",
          host: "mac",
          identity: { udid: "FIXTURE-UDID-00008112-000138390CFB401E", model: "iPad14,5" },
          capabilities: {},
          deploy_target: true,
          seeded: true,
          seed_missing: false,
          created_at: "2026-11-25T17:38:25.902Z",
          retired_at: null,
          visibility: "visible",
          availability: {
            available: false,
            held: "unknown",
            observation: { state: "unknown", observed_at: null, source: "devicectl", error: "other-host-not-observed", age_ms: null, stale: true }
          }
        },
        {
          id: "emulator",
          lock: "emulator",
          name: "emulator",
          kind: "emulator-pool",
          host: "linux",
          identity: null,
          capabilities: {},
          deploy_target: false,
          seeded: true,
          seed_missing: false,
          created_at: "2026-11-25T17:38:25.902Z",
          retired_at: null,
          visibility: "visible",
          availability: {
            available: false,
            held: "free",
            observation: { state: "unknown", observed_at: null, source: null, error: "not-observed", age_ms: null, stale: true }
          }
        }
      ],
      pools: [
        { name: "phone", kind: "named", members: ["s24", "s26"], gate: null },
        { name: "emulator", kind: "gate", members: [], gate: "emulator" }
      ]
    },
    claims: {
      leases: [
        {
          kind: "lease",
          resource: "s26",
          lock: "adb",
          device: "s26",
          holder: "green-in-between",
          why: "deploy",
          claimant_kind: "agent",
          lease_id: "fixture-lease-1",
          started_at: "2026-11-29T15:30:00.000Z",
          expires_at: "2026-11-29T17:30:00.000Z"
        }
      ],
      holds: [
        { kind: "hold", resource: "s24", lock: "s24", device: "s24", holder: "operator", why: "rehearsal", claimant_kind: "person", lease_id: null, started_at: "2026-11-29T15:00:00.000Z", expires_at: null, expected_end: null }
      ],
      waiters: [{ lease_id: "fixture-waiter-1", stale: false, eta: null, positions: { adb: 1 } }],
      reservations: [
        {
          lock: "adb",
          device: "s26",
          resource: "s26",
          run_key: "fixture--repo--1",
          repo: "delorenj/fixture",
          run: "123",
          place: 1,
          blocking: false,
          grace: { state: "over", started_at: "2026-11-29T14:58:42.639Z", ends_at: "2026-11-29T15:08:42.639Z" },
          reserved_at: "2026-11-29T14:52:11.426Z",
          expires_at: "2026-11-29T17:52:11.426Z",
          stale: false,
          deploy_target: true,
          reachability: { state: "reachable", checked_at: OBS, age_ms: 0, stale: false }
        }
      ]
    },
    emulator: {
      profiles: {
        default: { api: 36, abi: "x86_64", width: 1080, height: 2400, density: 420, ram_mb: 2048, cores: 4, data_partition: "6G", tag: "google_apis" },
        playstore: { api: 36, abi: "x86_64", width: 1080, height: 2400, density: 420, ram_mb: 2048, cores: 4, data_partition: "6G", tag: "google_apis_playstore" }
      },
      capacity: { configured: 2, maximum: 8, default: 2 },
      managed: [
        {
          lease_id: "fixture-emu-lease-1",
          slot: "emulator-1",
          profile: "default",
          serial: "FIXTURE-ADB-SERIAL-emulator-5554",
          console_port: 5554,
          adb_server_port: 5068,
          avd: "Fixture_API36",
          created_at: "2026-11-29T12:00:00.000Z",
          pids: [{ pid: 4242, start: "x", alive: true }]
        }
      ],
      running: [
        {
          avd: "Fixture_API36",
          console_port: 5554,
          adb_server: 5068,
          pid: 4242,
          managed: false,
          cwd: "/home/fixture/private/path"
        }
      ]
    },
    sources: {
      status: { state: "observed", observed_at: OBS, source: "claims.statusView", error: null, age_ms: 0, stale: false },
      inventory: { state: "observed", observed_at: OBS, source: "inventory", error: null, age_ms: 0, stale: false },
      registry: { state: "observed", observed_at: OBS, source: "file", error: null, age_ms: 0, stale: false }
    }
  };
}

function app(over: { read?: () => Promise<string>; now?: { t: number }; snapshotTtlMs?: number } = {}) {
  const clock = over.now ?? { t: T0 };
  let reads = 0;
  const hub = createMobileHub({
    read: async () => {
      reads += 1;
      return over.read ? over.read() : JSON.stringify(fixtureSnapshot());
    },
    now: () => clock.t,
    ...(over.snapshotTtlMs !== undefined ? { snapshotTtlMs: over.snapshotTtlMs } : {})
  });
  const fastify = Fastify();
  registerMobileRoutes(fastify, hub);
  return { fastify, reads: () => reads, clock };
}

const get = async (fastify: ReturnType<typeof Fastify>) => {
  const res = await fastify.inject({ method: "GET", url: "/api/modules/mobile/devices" });
  return { status: res.statusCode, body: res.json() as MobilePayload & { error?: string } };
};

test("a healthy format-1 snapshot is served with its registry, claims, emulator and sources", async () => {
  const { fastify } = app();
  const { status, body } = await get(fastify);
  assert.equal(status, 200);
  assert.equal(body.cached, false);
  assert.equal(body.source.state, "ok");
  const snap = body.snapshot!;
  assert.equal(snap.format, 1);
  assert.equal(snap.observed_at, OBS);
  assert.equal(snap.degraded, false);
  assert.equal(snap.registry.revision, 23);
  assert.deepEqual(
    snap.registry.resources.map((r) => r.id),
    ["s24", "s26", "ios-lane", "emulator"]
  );
  assert.equal(snap.registry.resources[0].model, "SM-S928U");
  assert.equal(snap.registry.resources[0].dedicatedQa, true);
  assert.equal(snap.registry.resources[0].availability.available, true);
  assert.equal(snap.claims.leases.length, 1);
  assert.equal(snap.claims.leases[0].holder, "green-in-between");
  assert.equal(snap.claims.leases[0].expires_at, "2026-11-29T17:30:00.000Z");
  assert.equal(snap.claims.reservations.length, 1);
  assert.equal(snap.emulator.capacity.configured, 2);
  assert.equal(Object.keys(snap.emulator.profiles).length, 2);
  assert.equal(snap.sources.status.state, "observed");
  await fastify.close();
});

test("QA serials, UDIDs, ADB identifiers and host paths never leave the API", async () => {
  const { fastify } = app();
  const { status, body } = await get(fastify);
  assert.equal(status, 200);
  const text = JSON.stringify(body);
  for (const forbidden of ["FIXTURE-SERIAL", "FIXTURE-UDID", "FIXTURE-ADB-SERIAL", "adb_server_port", "adb_server", "udid", "serial", "cwd", "/home/fixture"]) {
    assert.ok(!text.includes(forbidden), `response must not contain ${forbidden}`);
  }
  const s26 = body.snapshot!.registry.resources.find((r) => r.id === "s26")!;
  assert.equal(s26.model, "SM-S948U");
  assert.deepEqual(Object.keys(s26), ["id", "name", "kind", "host", "model", "dedicatedQa", "deployTarget", "seeded", "seedMissing", "retiredAt", "visibility", "lock", "availability"]);
  // Identity redaction already applied by the hub (null) passes through untouched.
  assert.equal(body.snapshot!.registry.resources[0].model, "SM-S928U");
  await fastify.close();
});

test("degraded and partial snapshots keep their errors and unknown sources", async () => {
  const degraded = JSON.parse(JSON.stringify(fixtureSnapshot()));
  degraded.degraded = true;
  degraded.errors = [{ source: "adb", error: "no-server" }];
  degraded.sources.status = { state: "unknown", observed_at: null, source: "claims.statusView", error: "partial-read-failure", age_ms: null, stale: true };
  degraded.claims = { leases: [], holds: [], waiters: [], reservations: [] };
  const { fastify } = app({ read: async () => JSON.stringify(degraded) });
  const { status, body } = await get(fastify);
  assert.equal(status, 200);
  assert.equal(body.snapshot!.degraded, true);
  assert.deepEqual(body.snapshot!.errors, [{ source: "adb", error: "no-server" }]);
  assert.equal(body.snapshot!.sources.status.state, "unknown");
  assert.equal(body.snapshot!.sources.status.error, "partial-read-failure");
  assert.equal(body.snapshot!.sources.status.stale, true);
  await fastify.close();
});

test("unknown capacity and unproven ownership survive the projection", async () => {
  const partial = JSON.parse(JSON.stringify(fixtureSnapshot()));
  partial.emulator.capacity = { configured: null, maximum: 8, default: 2 };
  partial.emulator.running = [{ avd: "Fixture_API36", console_port: 5554, adb_server: 5068, pid: 4242, managed: null, cwd: "/home/fixture" }];
  const { fastify } = app({ read: async () => JSON.stringify(partial) });
  const { body } = await get(fastify);
  assert.equal(body.snapshot!.emulator.capacity.configured, null);
  assert.equal(body.snapshot!.emulator.running[0].managed, null);
  await fastify.close();
});

test("a non format-1 document is malformed, never a healthy empty farm", async () => {
  assert.equal(projectSnapshot({ format: 2 }), undefined);
  assert.equal(projectSnapshot({}), undefined);
  assert.equal(projectSnapshot(null), undefined);
  const { fastify } = app({ read: async () => JSON.stringify({ format: 2 }) });
  const { status, body } = await get(fastify);
  assert.equal(status, 503);
  assert.equal(body.error, "Device farm snapshot unavailable.");
  await fastify.close();
});

test("malformed output and an unavailable reader are visibly down, with no stderr leak", async () => {
  for (const read of [async () => "not json{", async () => { throw Object.assign(new Error("spawn mise ENOENT /secret/path"), { code: "ENOENT" }); }]) {
    const { fastify } = app({ read });
    const { status, body } = await get(fastify);
    assert.equal(status, 503);
    assert.equal(body.error, "Device farm snapshot unavailable.");
    assert.ok(!JSON.stringify(body).includes("/secret/path"));
    await fastify.close();
  }
});

test("a killed reader is reported as a timeout", async () => {
  const { fastify } = app({ read: async () => { throw Object.assign(new Error("timed out"), { killed: true, signal: "SIGTERM" }); } });
  const { status, body } = await get(fastify);
  assert.equal(status, 503);
  assert.equal(body.error, "Device farm reader timed out.");
  await fastify.close();
});

test("concurrent requests share one in-flight read", async () => {
  let release: (v: string) => void;
  const pending = new Promise<string>((resolve) => (release = resolve));
  const { fastify, reads } = app({ read: () => pending });
  const one = fastify.inject({ method: "GET", url: "/api/modules/mobile/devices" });
  const two = fastify.inject({ method: "GET", url: "/api/modules/mobile/devices" });
  await new Promise((resolve) => setImmediate(resolve));
  release!(JSON.stringify(fixtureSnapshot()));
  const [a, b] = await Promise.all([one, two]);
  assert.equal(reads(), 1);
  assert.equal(a.statusCode, 200);
  assert.equal(b.statusCode, 200);
  assert.deepEqual(a.json(), b.json());
  await fastify.close();
});

test("the bounded cache serves within its TTL and re-reads past it", async () => {
  const { fastify, reads, clock } = app();
  await get(fastify);
  await get(fastify);
  assert.equal(reads(), 1);
  clock.t += 29_000;
  await get(fastify);
  assert.equal(reads(), 1);
  clock.t += 2_000;
  await get(fastify);
  assert.equal(reads(), 2);
  await fastify.close();
});

test("stale cache: last good snapshot is served past TTL when the refresh fails", async () => {
  let fail = false;
  const clock = { t: T0 };
  const hub = createMobileHub({
    read: async () => {
      if (fail) throw Object.assign(new Error("boom"), { killed: true });
      return JSON.stringify(fixtureSnapshot());
    },
    now: () => clock.t
  });
  const fastify = Fastify();
  registerMobileRoutes(fastify, hub);
  const first = await fastify.inject({ method: "GET", url: "/api/modules/mobile/devices" });
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().cached, false);
  clock.t += 45_000; // past TTL
  fail = true;
  // A poll past the TTL gets the last snapshot at once and the failing refresh runs behind it ...
  const during = await fastify.inject({ method: "GET", url: "/api/modules/mobile/devices" });
  assert.equal(during.statusCode, 200);
  await new Promise((resolve) => setImmediate(resolve));
  // ... and the next poll learns the refresh failed and labels the snapshot stale.
  const res = await fastify.inject({ method: "GET", url: "/api/modules/mobile/devices" });
  assert.equal(res.statusCode, 200);
  const body = res.json() as MobilePayload;
  assert.equal(body.cached, true);
  assert.equal(body.cacheAgeSeconds, 45);
  assert.equal(body.source.state, "stale");
  assert.equal(body.source.detail, "Device farm reader timed out.");
  assert.equal(body.source.snapshotAt, new Date(T0).toISOString());
  // The snapshot keeps its own observation time; serving it never redates it.
  assert.equal(body.snapshot!.observed_at, OBS);
  await fastify.close();
});

test("past the TTL a poll is served the last snapshot without waiting for the reader; invalidate forces a wait", async () => {
  let release!: (v: string) => void;
  let slow = false;
  const { fastify, reads, clock } = app({ read: () => (slow ? new Promise<string>((r) => (release = r)) : Promise.resolve(JSON.stringify(fixtureSnapshot()))) });
  await get(fastify);
  clock.t += 45_000; slow = true;
  const stale = await get(fastify); // would hang if it waited on the reader
  assert.equal(reads(), 2);
  assert.equal(stale.status, 200);
  assert.equal(stale.body.cached, false);
  assert.equal(stale.body.source.ageSeconds, 45);
  assert.equal(stale.body.source.snapshotAt, new Date(T0).toISOString());
  await get(fastify);
  assert.equal(reads(), 2, "one refresh at a time");
  release(JSON.stringify(fixtureSnapshot()));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await get(fastify)).body.source.snapshotAt, new Date(T0 + 45_000).toISOString());
  await fastify.close();
});

test("defaultMobileDeps shells out to the hub CLI with explicit bounds and a scrubbed env", async () => {
  const seen: Array<{ file: string; args: string[]; opts: { cwd: string; timeout: number; maxBuffer: number; env: NodeJS.ProcessEnv } }> = [];
  const saved = { ...process.env };
  delete process.env.MOBILE_SNAPSHOT_MISE_BIN;
  process.env.ANDROID_SERIAL = "fixture-adb-id";
  process.env.ADB_SERVER_SOCKET = "tcp:1";
  process.env.HUB_LEASE_ID = "fixture-lease";
  process.env.HUB_DEVICE = "s24";
  process.env.HUB_ADB = "/fixture/adb";
  process.env.HUB_ADB_SERVER_PORT = "5037";
  process.env.HUB_EMULATOR_POOL = "fixture-pool";
  process.env.NODE_OPTIONS = "--require /tmp/preload";
  process.env.NODE_PATH = "/fixture/node-path";
  process.env.HUB_LOCK_DIR = "/fixture/locks";
  process.env.HUB_QA_DEVICES = "s24";
  try {
    const deps = defaultMobileDeps({
      hubDir: "/fixture/mobile-deploy-hub",
      run: async (file, args, opts) => {
        seen.push({ file, args, opts });
        return { stdout: "{}" };
      }
    });
    await deps.read();
  } finally {
    process.env = saved;
  }
  assert.equal(seen.length, 1);
  // The live service PATH has no mise binary; the default dep resolves it absolutely.
  assert.equal(seen[0].file, "/home/delorenj/.local/bin/mise");
  assert.deepEqual(seen[0].args, ["x", "node@24", "--", "node", "tools/device/hub-farm-snapshot.mjs", "--json"]);
  assert.equal(seen[0].opts.cwd, "/fixture/mobile-deploy-hub");
  // Headroom above the CLI's own 6000 ms collection deadline, and a bounded output buffer.
  assert.equal(seen[0].opts.timeout, 8_000);
  assert.equal(seen[0].opts.maxBuffer, 4 * 1024 * 1024);
  // The reader PATH explicitly carries the mise installs node bin dir and the mise bin dir.
  const pathDirs = (seen[0].opts.env.PATH ?? "").split(":");
  assert.equal(pathDirs[0], "/home/delorenj/.local/share/mise/installs/node/latest/bin");
  assert.equal(pathDirs[1], "/home/delorenj/.local/bin");
  for (const key of [
    "ANDROID_SERIAL",
    "ADB_SERVER_SOCKET",
    "HUB_LEASE_ID",
    "HUB_DEVICE",
    "HUB_ADB",
    "HUB_ADB_SERVER_PORT",
    "HUB_EMULATOR_POOL",
    "NODE_OPTIONS",
    "NODE_PATH"
  ]) {
    assert.ok(!(key in seen[0].opts.env), `${key} must not reach the reader`);
  }
  // Kept per the contract: the hub reads its lock dir and QA device list from the caller env.
  assert.equal(seen[0].opts.env.HUB_LOCK_DIR, "/fixture/locks");
  assert.equal(seen[0].opts.env.HUB_QA_DEVICES, "s24");
});

test("defaultMobileDeps honors the MOBILE_SNAPSHOT_MISE_BIN override and the miseBin option", async () => {
  const seen: string[] = [];
  const saved = process.env.MOBILE_SNAPSHOT_MISE_BIN;
  process.env.MOBILE_SNAPSHOT_MISE_BIN = "/fixture/env-mise";
  try {
    const run = async (file: string) => {
      seen.push(file);
      return { stdout: "{}" };
    };
    await defaultMobileDeps({ hubDir: "/fixture/hub", run }).read();
    await defaultMobileDeps({ hubDir: "/fixture/hub", miseBin: "/fixture/opt-mise", run }).read();
  } finally {
    if (saved === undefined) delete process.env.MOBILE_SNAPSHOT_MISE_BIN;
    else process.env.MOBILE_SNAPSHOT_MISE_BIN = saved;
  }
  assert.deepEqual(seen, ["/fixture/env-mise", "/fixture/opt-mise"]);
});
