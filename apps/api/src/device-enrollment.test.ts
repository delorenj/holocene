import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { EventStore } from "./event-store.js";
import { enrollmentCommandId, enrollmentKey, enrollmentOutcome, registerDeviceEnrollmentRoutes, validEnrollment, type EnrollmentInput } from "./device-enrollment.js";
import type { EnrollmentOwner } from "./device-enrollment-owner.js";
import { uuid5 } from "./invocation-control.js";
import type { BloodbankDelivery } from "@holocene/bloodbank-client";

const prefix = "/api/modules/mobile-deploy-hub/enrollments";
const holder = "operator@example.com";
const headers = { "x-forwarded-user": holder };
const phone: EnrollmentInput = { name: "pixel-test", display_name: "Pixel Test bench", serial: "ABC123", model: "Pixel 9", kind: "phone", attempt: 1 };
const tablet: EnrollmentInput = { name: "tablet-test", display_name: "Tablet Test bench", serial: "TAB456", model: "Pixel Tablet", kind: "tablet", attempt: 1 };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const checked = (input: EnrollmentInput) => json({ outcome: "verified", verified: true, checked_at: new Date().toISOString(), observed: { serial: input.serial, model: input.model } });
function reply(input: EnrollmentInput, state: "pending" | "confirmed" | "failed" | "unavailable", sequence: number, extra: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}): BloodbankDelivery {
  const id = enrollmentCommandId(input, holder);
  const data = { command_id: id, idempotency_key: enrollmentKey(input), device_name: input.name, state, timestamp: new Date().toISOString(), ...extra };
  const env = { specversion: "1.0", subject: "bloodbank.rpy.project.device.enroll", time: new Date().toISOString(),
    datacontenttype: "application/json", dataschema: "apicurio://holyfields/bloodbank.project.device.enroll/versions/1", schemaref: "bloodbank.project.device.enroll.v1", domain: "project", service: "mobile-deploy-hub", ordering_key: `device:${input.name}`, actor: { type: "service", agent_id: "mobile-deploy-hub" }, id: uuid5("6ba7b811-9dad-11d1-80b4-00c04fd430c8", `bloodbank.project.device.enroll|reply|${id}|${state}`),
    type: "bloodbank.project.device.enroll", kind: "reply", source: "urn:33god:service:mobile-deploy-hub", producer: "mobile-deploy-hub", causationid: id, correlationid: id, data, ...overrides };
  return { stream: "BLOODBANK_COMMANDS", sequence, subject: "bloodbank.rpy.project.device.enroll", data: new TextEncoder().encode(JSON.stringify(env)) };
}
const fakeOwner: EnrollmentOwner = {
  rules: { pattern: "^[a-z0-9]+(-[a-z0-9]+)*$", max: 28, reserved: ["phone", "adb"] },
  validName: name => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && name.length <= 28,
  reserved: name => ["phone", "adb"].includes(name),
  registry: () => ({ rev: 1, resources: [{ id: "res-test", name: phone.name, display_name: phone.display_name, kind: "phone", host: "linux", identity: { serial: phone.serial, model: phone.model } }] }),
};
function rig(input = phone) {
  const app = Fastify();
  const store = new EventStore(":memory:");
  let hubUp = true;
  let verified = true;
  let resources: unknown[] = [];
  const sent: Array<{ input: EnrollmentInput; holder: string; id: string }> = [];
  const received: BloodbankDelivery[] = [];
  registerDeviceEnrollmentRoutes(app, { store, owner: async () => fakeOwner,
    hubRead: async (path) => !hubUp ? Promise.reject(new Error("down")) : path === "/identity/verify" ? (verified ? checked(input) : json({ outcome: "identity_mismatch", verified: false, checked_at: new Date().toISOString(), observed: { serial: "OTHER", model: input.model } })) : json({ rev: 1, resources }),
    emit: async (request, actor, id) => { sent.push({ input: request, holder: actor, id }); return { stream: "BLOODBANK_COMMANDS", seq: 42 }; },
    scan: async (after, take) => { for (const msg of received.filter(m => m.sequence > after)) take(msg); return { first: 1, last: received.at(-1)?.sequence ?? 0 }; },
  });
  const post = (payload: EnrollmentInput | Record<string, unknown> = input, identity: Record<string, string> = headers) => app.inject({ method: "POST", url: prefix, headers: identity, payload });
  const outcome = (request = input) => app.inject({ url: `${prefix}/outcome?${new URLSearchParams({ name: request.name, serial: request.serial, model: request.model, display_name: request.display_name, kind: request.kind })}`, headers });
  const list = () => app.inject({ url: prefix, headers });
  const close = async () => { await app.close(); store.close(); };
  return { app, store, sent, received, post, outcome, list, close, setHub: (value: boolean) => { hubUp = value; }, setVerified: (value: boolean) => { verified = value; }, setResources: (value: unknown[]) => { resources = value; } };
}

test("registration requires a signed-in actor, closed fields, fresh hub identity and explicit click", async () => {
  const r = rig();
  try {
    assert.equal((await r.list()).statusCode, 200);
    assert.equal(r.sent.length, 0);
    assert.equal((await r.post(phone, {})).statusCode, 403);
    assert.equal((await r.post({ ...phone, pairing_code: "123456" })).statusCode, 400);
    assert.equal((await r.post({ ...phone, name: "" })).statusCode, 400);
    assert.equal((await r.post({ ...phone, kind: "watch" })).statusCode, 400);
    assert.equal((await r.post({ ...phone, platform: "ios" })).statusCode, 400);
    assert.equal(validEnrollment(phone), true);
    r.setVerified(false);
    assert.equal((await r.post()).statusCode, 409);
    r.setVerified(true); r.setHub(false);
    assert.equal((await r.post()).statusCode, 503);
    assert.equal(r.sent.length, 0);
  } finally { await r.close(); }
});

test("phone and tablet publish stable ids, receipt remains pending until a matching hub reply", async () => {
  for (const input of [phone, tablet]) {
    const r = rig(input);
    try {
      const first = await r.post();
      const second = await r.post();
      assert.equal(first.statusCode, 202);
      assert.equal(second.statusCode, 202);
      assert.equal(r.sent.length, 2);
      assert.equal(r.sent[0].id, r.sent[1].id);
      assert.equal(first.json().state, "pending");
      assert.equal((await r.outcome()).json().outcome, null);
      assert.equal((await r.outcome()).json().request_pending, true);
      r.received.push(reply(input, "pending", 1));
      assert.equal((await r.outcome()).json().outcome.state, "pending");
      assert.equal((await r.post({ ...input, attempt: 2 })).statusCode, 409);
      r.received.push(reply(input, "confirmed", 2, { device_id: "res-test", already_enrolled: false }));
      assert.equal((await r.outcome()).json().outcome.state, "confirmed");
      assert.equal((await r.outcome()).json().outcome.already_enrolled, false);
      assert.equal((await r.post({ ...input, attempt: 2 })).statusCode, 202);
      assert.equal((await r.outcome()).json().attempt, 2);
      assert.equal((await r.outcome()).json().request_pending, true, "new replay cannot inherit the older confirmation");
      r.received.push(reply({ ...input, attempt: 2 }, "confirmed", 3, { device_id: "res-test", already_enrolled: true }));
      assert.equal((await r.outcome()).json().outcome.already_enrolled, true);
      assert.equal(r.store.recent(["bloodbank.project.device.enroll"]).length, 3);
    } finally { await r.close(); }
  }
});

test("wrong source, causation or idempotency key cannot confirm; retry and already-enrolled remain distinct", async () => {
  const r = rig();
  try {
    await r.post();
    r.received.push(reply(phone, "confirmed", 1, { device_id: "res-test", already_enrolled: false }, { producer: "forger" }));
    assert.equal((await r.outcome()).json().outcome, null);
    assert.equal(r.store.count, 0, "untrusted reply must not occupy the real reply's deterministic id");
    r.received.push(reply(phone, "confirmed", 2, { device_id: "res-test", already_enrolled: false }, { causationid: "wrong" }));
    assert.equal((await r.outcome()).json().outcome, null);
    assert.equal(r.store.count, 0);
    r.received.push(reply(phone, "pending", 3));
    assert.equal((await r.outcome()).json().outcome.state, "pending");
    r.received.push(reply(phone, "confirmed", 4, { device_id: "res-test", already_enrolled: false }));
    await r.outcome();
    const retry = { ...phone, attempt: 2 };
    await r.post(retry);
    r.received.push(reply(retry, "confirmed", 5, { device_id: "res-test", already_enrolled: true }));
    const latest = (await r.outcome()).json();
    assert.equal(latest.attempt, 2);
    assert.equal(latest.outcome.already_enrolled, true);
    r.setResources([{ id: "res-test", name: phone.name, kind: "phone", host: "linux", visibility: "visible", identity: { serial: phone.serial, model: phone.model } }]);
    const resources = (await r.list()).json().resources;
    assert.deepEqual(resources.map((v: { name: string; kind: string }) => [v.name, v.kind]), [[phone.name, "phone"]]);
  } finally { await r.close(); }
});

test("failed, retryable and unavailable replies stay separate from confirmation", async () => {
  const r = rig();
  try {
    await r.post();
    r.received.push(reply(phone, "failed", 1, { error: { code: "device_unreachable", message: "device offline", retryable: true } }));
    assert.deepEqual((await r.outcome()).json().outcome.error, { code: "device_unreachable", message: "device offline", retryable: true });
    const retry = { ...phone, attempt: 2 };
    await r.post(retry);
    r.received.push(reply(retry, "unavailable", 2, { error: { code: "host_unavailable", message: "host offline", retryable: false } }));
    assert.equal((await r.outcome()).json().outcome.state, "unavailable");
    assert.equal(enrollmentOutcome(r.store, phone, holder)?.state, "failed");
  } finally { await r.close(); }
});

test("stale verification blocks dispatch and simultaneous clicks share one command publication", async () => {
  const app = Fastify();
  const store = new EventStore(":memory:");
  let stale = true;
  let emits = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  registerDeviceEnrollmentRoutes(app, { store, owner: async () => fakeOwner, scan: async () => ({ first: 1, last: 0 }),
    hubRead: async path => path === "/resources" ? json({ resources: [] }) : json({ outcome: "verified", verified: true, checked_at: stale ? "2020-01-01T00:00:00Z" : new Date().toISOString(), observed: { serial: phone.serial, model: phone.model } }),
    emit: async () => { emits++; await gate; return { stream: "BLOODBANK_COMMANDS", seq: 42 }; },
  });
  try {
    const send = () => app.inject({ method: "POST", url: prefix, headers, payload: phone });
    assert.equal((await send()).statusCode, 409);
    assert.equal(emits, 0);
    stale = false;
    const first = send(); const second = send();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(emits, 1);
    release();
    assert.equal((await first).statusCode, 202);
    assert.equal((await second).statusCode, 202);
    assert.equal(emits, 1);
  } finally { await app.close(); store.close(); }
});

test("an unanswered request keeps its command identity through an API restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "holoc111-"));
  const path = join(dir, "events.sqlite3");
  const ids: string[] = [];
  try {
    for (let run = 0; run < 2; run++) {
      const app = Fastify();
      const store = new EventStore(path);
      registerDeviceEnrollmentRoutes(app, { store, owner: async () => fakeOwner, scan: async () => ({ first: 1, last: 0 }),
        hubRead: async path => path === "/resources" ? json({ resources: [] }) : checked(phone),
        emit: async (_input, _holder, id) => { ids.push(id); return { stream: "BLOODBANK_COMMANDS", seq: 42 }; },
      });
      try {
        if (run === 1) {
          const prior = await app.inject({ url: `${prefix}/outcome?${new URLSearchParams({ name: phone.name, serial: phone.serial, model: phone.model, display_name: phone.display_name, kind: phone.kind })}`, headers });
          assert.equal(prior.json().request_pending, true);
          assert.equal(prior.json().attempt, 1);
        }
        assert.equal((await app.inject({ method: "POST", url: prefix, headers, payload: phone })).statusCode, 202);
      } finally { await app.close(); store.close(); }
    }
    assert.deepEqual(ids, [enrollmentCommandId(phone, holder), enrollmentCommandId(phone, holder)]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const terminal = { device_id: "res-test", already_enrolled: false };
const failure = { error: { code: "device_unreachable", message: "device offline", retryable: true } };
const mutations: Array<{ name: string; state?: "pending" | "confirmed" | "failed" | "unavailable"; extra?: Record<string, unknown>; mutate: (env: Record<string, any>) => void }> = [
  { name: "wrong idempotency key", mutate: e => { e.data.idempotency_key = "00000000-0000-4000-8000-000000000001"; } },
  { name: "wrong name with matching bucket", mutate: e => { e.data.device_name = "other-phone"; e.ordering_key = "device:other-phone"; } },
  { name: "unknown closed field", mutate: e => { e.data.pairing_code = "123456"; } },
  { name: "missing confirmed id", mutate: e => { delete e.data.device_id; } },
  { name: "empty confirmed id", mutate: e => { e.data.device_id = ""; } },
  { name: "non-boolean already_enrolled", mutate: e => { e.data.already_enrolled = "false"; } },
  { name: "confirmed carries error", mutate: e => { e.data.error = failure.error; } },
  { name: "malformed timestamp", mutate: e => { e.data.timestamp = "2026-02-30T00:00:00Z"; } },
  { name: "invalid event id", mutate: e => { e.data.event_ids = ["bad"]; } },
  { name: "empty event ids", mutate: e => { e.data.event_ids = []; } },
  { name: "missing envelope service", mutate: e => { delete e.service; } },
  { name: "wrong envelope source", mutate: e => { e.source = "urn:33god:service:other"; } },
  { name: "wrong schema", mutate: e => { e.schemaref = "unknown.v1"; } },
  { name: "missing actor", mutate: e => { delete e.actor; } },
  { name: "missing time", mutate: e => { delete e.time; } },
  { name: "wrong envelope correlation", mutate: e => { e.correlationid = "00000000-0000-4000-8000-000000000001"; } },
  { name: "pending with terminal fields", state: "pending", extra: {}, mutate: e => { e.data.device_id = "res-test"; } },
  { name: "pending with event ids", state: "pending", extra: {}, mutate: e => { e.data.event_ids = ["00000000-0000-4000-8000-000000000001"]; } },
  { name: "failed missing error", state: "failed", extra: failure, mutate: e => { delete e.data.error; } },
  { name: "failed error missing message", state: "failed", extra: failure, mutate: e => { delete e.data.error.message; } },
  { name: "failed invalid retryable", state: "failed", extra: failure, mutate: e => { e.data.error.retryable = 1; } },
  { name: "unknown error code", state: "failed", extra: failure, mutate: e => { e.data.error.code = "invented"; } },
  { name: "error has unknown fields", state: "failed", extra: failure, mutate: e => { e.data.error.extra = "unexpected"; } },
  { name: "error has control characters", state: "failed", extra: failure, mutate: e => { e.data.error.message = "bad\u0000value"; } },
  { name: "kind conflict missing kinds", state: "failed", extra: failure, mutate: e => { e.data.error.code = "kind_conflict"; } },
  { name: "kinds on other error", state: "failed", extra: failure, mutate: e => { e.data.error.stored_kind = "phone"; } },
  { name: "unavailable wrong error", state: "unavailable", extra: { error: { code: "host_unavailable", message: "host unavailable", retryable: false } }, mutate: e => { e.data.error.code = "device_unreachable"; } },
];
for (const probe of mutations) test(`reply ingress rejects ${probe.name} before dedupe, then accepts valid same ID; valid-first control`, async () => {
  for (const validFirst of [false, true]) {
    const r = rig();
    try {
      await r.post();
      const state = probe.state ?? "confirmed";
      const valid = reply(phone, state, validFirst ? 1 : 2, probe.extra ?? terminal);
      const bad = reply(phone, state, validFirst ? 2 : 1, probe.extra ?? terminal);
      const envelope = JSON.parse(new TextDecoder().decode(bad.data));
      probe.mutate(envelope);
      bad.data = new TextEncoder().encode(JSON.stringify(envelope));
      r.received.push(validFirst ? valid : bad);
      const first = (await r.outcome()).json();
      assert.equal(first.outcome?.state ?? null, validFirst ? state : null);
      assert.equal(r.store.count, validFirst ? 1 : 0);
      r.received.push(validFirst ? bad : valid);
      const second = (await r.outcome()).json();
      assert.equal(second.outcome?.state, state);
      assert.equal(r.store.count, 1);
      const stored = r.store.recent(["bloodbank.project.device.enroll"])[0];
      assert.deepEqual(stored.envelope, JSON.parse(new TextDecoder().decode(valid.data)));
    } finally { await r.close(); }
  }
});

test("reply to a command Holocene never submitted cannot occupy a unique ID", async () => {
  const r = rig();
  try {
    r.received.push(reply(phone, "confirmed", 1, terminal));
    assert.equal((await r.list()).statusCode, 200);
    assert.equal(r.store.count, 0);
  } finally { await r.close(); }
});
