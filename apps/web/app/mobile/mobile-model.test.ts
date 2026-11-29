import assert from "node:assert/strict";
import { test } from "node:test";
import {
  STATE_LABEL,
  capacityLabel,
  deployTargetLabel,
  deviceView,
  formOf,
  iosLaneNote,
  ownershipLabel,
  sourceViews,
  stateSignal,
  type FarmClaimsLike,
  type FarmResource,
  type MobilePayload
} from "./mobile-model";

// Hermetic fixtures for the Mobile tab's view logic (HOLOC-25). These are fixtures, not live
// device observations: every identity, timestamp and claim below is invented for these tests.

const OBS = "2026-11-29T15:59:58.000Z";
const T0 = Date.parse("2026-11-29T16:00:00.000Z");

function resource(over: Record<string, unknown> = {}): FarmResource {
  return {
    id: "s24",
    name: "s24",
    kind: "phone",
    host: "linux",
    model: "SM-S928U",
    dedicatedQa: false,
    deployTarget: true,
    seeded: true,
    seedMissing: false,
    retiredAt: null,
    visibility: "visible",
    lock: "s24",
    availability: {
      available: true,
      held: "free",
      observation: { state: "reachable", observed_at: OBS, source: "adb", error: null, age_ms: 0, stale: false }
    },
    ...over
  } as FarmResource;
}

const NO_CLAIMS: FarmClaimsLike = { leases: [], holds: [], waiters: [], reservations: [] };

test("only a current reachable, free, unqueued, unreserved resource is Available", () => {
  const view = deviceView(resource(), NO_CLAIMS);
  assert.equal(view.state, "available");
  assert.equal(STATE_LABEL[view.state], "Available");
  assert.equal(stateSignal(view.state), "cleared");
});

test("a registry declaration alone is never Available", () => {
  for (const availability of [
    { available: false, held: "free", observation: { state: "unknown", observed_at: null, source: null, error: "not-observed", age_ms: null, stale: true } },
    { available: false, held: "unknown", observation: { state: "reachable", observed_at: OBS, source: "adb", error: null, age_ms: 0, stale: false } }
  ]) {
    const view = deviceView(resource({ availability }), NO_CLAIMS);
    assert.equal(view.state, "unknown");
  }
});

test("stale, missing or failed observations never imply availability", () => {
  const stale = deviceView(
    resource({ availability: { available: true, held: "free", observation: { state: "reachable", observed_at: OBS, source: "adb", error: null, age_ms: 90000, stale: true } } }),
    NO_CLAIMS
  );
  assert.equal(stale.state, "unknown");
  assert.equal(stale.note, "last observation is stale");
  const failed = deviceView(
    resource({ availability: { available: false, held: "unknown", observation: { state: "unknown", observed_at: null, source: "adb", error: "no-server", age_ms: null, stale: true } } }),
    NO_CLAIMS
  );
  assert.equal(failed.state, "unknown");
  assert.equal(failed.note, "unobserved: no-server");
  const reachableNoStamp = deviceView(
    resource({ availability: { available: true, held: "free", observation: { state: "reachable", observed_at: null, source: "adb", error: null, age_ms: null, stale: false } } }),
    NO_CLAIMS
  );
  assert.equal(reachableNoStamp.state, "unknown");
});

test("offline and unauthorized observations map to their own text states", () => {
  for (const [state, expected] of [
    ["offline", "offline"],
    ["unreachable", "offline"],
    ["needs-authorization", "needs-authorization"],
    ["unauthorized", "needs-authorization"]
  ] as const) {
    const view = deviceView(
      resource({ availability: { available: false, held: "unknown", observation: { state, observed_at: OBS, source: "adb", error: null, age_ms: 0, stale: false } } }),
      NO_CLAIMS
    );
    assert.equal(view.state, expected, state);
    assert.equal(STATE_LABEL[view.state], expected === "offline" ? "Offline" : "Needs authorization");
  }
});

test("a held device is In use, with the lease's holder and expiry when supplied", () => {
  const claims: FarmClaimsLike = {
    ...NO_CLAIMS,
    leases: [
      {
        kind: "lease",
        resource: "s24",
        lock: "s24",
        device: "s24",
        holder: "green-in-between",
        why: "deploy",
        claimant_kind: "agent",
        lease_id: "fixture-lease-1",
        started_at: "2026-11-29T15:30:00.000Z",
        expires_at: "2026-11-29T17:30:00.000Z",
        expected_end: null
      }
    ]
  };
  const view = deviceView(resource({ availability: { available: false, held: "lease", observation: { state: "reachable", observed_at: OBS, source: "adb", error: null, age_ms: 0, stale: false } } }), claims);
  assert.equal(view.state, "in-use");
  assert.equal(view.holder, "green-in-between");
  assert.equal(view.why, "deploy");
  assert.equal(view.leaseExpiresAt, "2026-11-29T17:30:00.000Z");
});

test("missing holder and expiry render explicitly absent, never invented", () => {
  const claims: FarmClaimsLike = {
    ...NO_CLAIMS,
    leases: [
      {
        kind: "lease",
        resource: "s24",
        lock: "s24",
        device: "s24",
        holder: null,
        why: null,
        claimant_kind: null,
        lease_id: "fixture-lease-2",
        started_at: null,
        expires_at: null,
        expected_end: null
      }
    ]
  };
  const view = deviceView(resource({ availability: { available: false, held: "lease", observation: { state: "reachable", observed_at: OBS, source: "adb", error: null, age_ms: 0, stale: false } } }), claims);
  assert.equal(view.state, "in-use");
  assert.equal(view.holder, undefined);
  assert.equal(view.leaseExpiresAt, undefined);
});

test("holds and reservations are In use but never presented as granted leases", () => {
  const withHold: FarmClaimsLike = {
    ...NO_CLAIMS,
    holds: [
      { kind: "hold", resource: "s24", lock: "s24", device: "s24", holder: "operator", why: "rehearsal", claimant_kind: "person", lease_id: null, started_at: null, expires_at: null, expected_end: null }
    ]
  };
  const held = { available: false, held: "hold", observation: { state: "reachable", observed_at: OBS, source: "adb", error: null, age_ms: 0, stale: false } };
  const holdView = deviceView(resource({ availability: held }), withHold);
  assert.equal(holdView.state, "in-use");
  assert.match(holdView.note ?? "", /not a lease/);
  assert.equal(holdView.holder, undefined);
  assert.equal(holdView.leaseExpiresAt, undefined);

  const reserved = deviceView(resource({ availability: { ...held, held: "reserved" } }), NO_CLAIMS);
  assert.equal(reserved.state, "in-use");
  assert.match(reserved.note ?? "", /reserved — not a granted lease/);
  assert.equal(reserved.leaseExpiresAt, undefined);
});

test("reachable and free but queued or reserved degrades to Unknown, not Available", () => {
  const view = deviceView(resource({ availability: { available: false, held: "free", observation: { state: "reachable", observed_at: OBS, source: "adb", error: null, age_ms: 0, stale: false } } }), NO_CLAIMS);
  assert.equal(view.state, "unknown");
  assert.match(view.note ?? "", /not provably available/);
});

test("kind: phone is not proof of a handset; the registry identity distinguishes a tablet", () => {
  assert.equal(formOf(resource()), "phone");
  assert.equal(formOf(resource({ model: "SM-T970", name: "tab-a8", id: "tab-a8" })), "tablet");
  assert.equal(formOf(resource({ kind: "ios-lane", model: "iPad14,5" })), "tablet");
});

test("the iOS lane is a declaration, never advertised as connected or deployable", () => {
  const lane = resource({
    id: "ios-lane",
    kind: "ios-lane",
    host: "mac",
    model: "iPad14,5",
    availability: { available: false, held: "unknown", observation: { state: "unknown", observed_at: null, source: "devicectl", error: "other-host-not-observed", age_ms: null, stale: true } }
  });
  assert.equal(deviceView(lane, NO_CLAIMS).state, "unknown");
  assert.equal(iosLaneNote(lane), "Declared — not observable from this host");
  // The registry declares deploy_target: true on the lane, but a declaration-only lane is never
  // presented as deployable; real deploy targets keep the flag.
  assert.equal(lane.deployTarget, true);
  assert.equal(deployTargetLabel(lane), undefined);
  assert.equal(deployTargetLabel(resource()), "deploy target");
  assert.equal(deployTargetLabel(resource({ deployTarget: false })), undefined);
  const unsupported = resource({
    kind: "ios-lane",
    availability: { available: false, held: "unknown", observation: { state: "unknown", observed_at: null, source: "devicectl", error: "unsupported-identity", age_ms: null, stale: true } }
  });
  assert.equal(iosLaneNote(unsupported), "Declared — unsupported identity");
  assert.equal(iosLaneNote(resource()), undefined);
});

test("unknown capacity stays unknown; managed: null is unproven, never foreign", () => {
  assert.match(capacityLabel({ configured: null, maximum: 8, default: 2 }), /unknown/i);
  assert.equal(capacityLabel({ configured: 2, maximum: 8, default: 2 }), "2 configured · 8 maximum · default 2");
  assert.equal(ownershipLabel(true), "Hub-managed");
  assert.equal(ownershipLabel(false), "Foreign process");
  assert.equal(ownershipLabel(null), "Ownership unproven");
});

test("the source strip marks the API read and each snapshot source, down sources named", () => {
  const payload: MobilePayload = {
    servedAt: "2026-11-29T16:00:00.000Z",
    cached: true,
    cacheAgeSeconds: 45,
    source: { state: "stale", detail: "Device farm reader timed out.", snapshotAt: "2026-11-29T15:59:15.000Z", ageSeconds: 45 },
    snapshot: {
      format: 1,
      observed_at: OBS,
      degraded: true,
      errors: [{ source: "adb", error: "no-server" }],
      registry: { revision: 1, source: "file", resources: [], pools: [] },
      claims: NO_CLAIMS,
      emulator: { profiles: {}, capacity: { configured: null, maximum: null, default: null }, managed: [], running: [] },
      sources: {
        status: { state: "unknown", observed_at: null, source: "claims.statusView", error: "partial-read-failure", age_ms: null, stale: true },
        inventory: { state: "observed", observed_at: OBS, source: "inventory", error: null, age_ms: 0, stale: false },
        registry: { state: "observed", observed_at: OBS, source: "file", error: null, age_ms: 0, stale: false }
      }
    }
  };
  const views = sourceViews(payload, T0);
  const farm = views.find((v) => v.name === "farm snapshot")!;
  assert.equal(farm.value, "cached");
  assert.equal(farm.ageSeconds, 45);
  assert.equal(farm.detail, "Device farm reader timed out.");
  const status = views.find((v) => v.name === "status")!;
  assert.equal(status.down, true);
  assert.equal(status.detail, "partial-read-failure");
  const registry = views.find((v) => v.name === "registry")!;
  assert.equal(registry.down, undefined);
  assert.equal(registry.value, "observed");
});
