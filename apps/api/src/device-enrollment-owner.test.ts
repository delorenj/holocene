import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import Fastify from "fastify";
import { loadEnrollmentOwner, registryLabel } from "./device-enrollment-owner.js";
import { EventStore } from "./event-store.js";
import { enrollmentCommandData, enrollmentCommandId, enrollmentKey, registerDeviceEnrollmentRoutes, validEnrollment, type EnrollmentInput } from "./device-enrollment.js";

const hub = process.env.MOBILE_DEPLOY_HUB_DIR ?? "/home/delorenj/code/mobile-deploy-hub";
const ownerModule = (file: string) => import(pathToFileURL(join(hub, file)).href);
const holder = "operator@example.com";
const input: EnrollmentInput = { name: "pixel-test", display_name: "Pixel_Test lab bench", serial: "ABC123", model: "Pixel 9", kind: "phone", attempt: 1 };
const available = existsSync(join(hub, "tools/registry/changes.mjs"));

test("enrollment names agree with the real Hub validator and reserved-name planner", { skip: available ? false : "requires read-only mobile-deploy-hub source" }, async () => {
  const owner = await loadEnrollmentOwner(hub, { HUB_LOCK_DIR: join(tmpdir(), "never-written-holoc111") });
  const { checkRegisterBody, planRegister } = await ownerModule("tools/registry/changes.mjs");
  for (const name of ["Pixel_Test", "with_underscore", "a".repeat(29), "-dash", "dash-", "two--dashes", "", "pixel-test", "0", "a".repeat(28), "phone", "emulator-1", "s3-file", "res-new", "s24", "s26", "run-new", "job:new"]) {
    const body = { name, kind: "phone", display_name: input.display_name, host: "linux", identity: { serial: input.serial, model: input.model }, holder };
    let accepted = true;
    try { planRegister({ resources: [] }, checkRegisterBody(body, { hosts: { linux: "linux" } })); } catch { accepted = false; }
    assert.equal(owner.validName(name) && !owner.reserved(name), accepted, name);
    assert.equal(validEnrollment({ ...input, name }) && !owner.reserved(name), accepted, name);
  }
});

for (const kind of ["phone", "tablet"] as const) test(`producer data crosses the real consumer and Registry writer: ${kind}, label and replay survive reader restart`, { skip: available ? false : "requires read-only mobile-deploy-hub source" }, async () => {
  const request: EnrollmentInput = { ...input, name: `pixel-${kind}`, kind };
  const root = mkdtempSync(join(tmpdir(), "holoc111-owner-"));
  const env = { PATH: process.env.PATH, HUB_LOCK_DIR: join(root, "locks"), HUB_EVENT_DIR: join(root, "events") };
  const owner = await loadEnrollmentOwner(hub, env);
  const [{ checkRegisterBody, planRegister }, { updateRegistry }, { viewRecord }, { enrollDevice }, { handle, bloodbankVerifier, replyId, factId }, { Journal }] = await Promise.all([
    ownerModule("tools/registry/changes.mjs"), ownerModule("tools/registry/store.mjs"), ownerModule("tools/registry/view.mjs"),
    ownerModule("tools/device/enroll.mjs"), ownerModule("tools/device/enroll-consumer.mjs"), ownerModule("tools/device/enroll-journal.mjs"),
  ]);
  const journal = new Journal({ file: join(root, "journal.json") });
  const store = new EventStore(join(root, "events.sqlite3"));
  const published: Record<string, any>[] = [];
  let sequence = 0;
  const app = Fastify();
  const registryList = () => (owner.registry()?.resources ?? []).map((r: Record<string, unknown>) => viewRecord(r, { audience: "service" })).filter(Boolean);
  const write = async (body: unknown) => {
    const checked = checkRegisterBody(body, { hosts: { linux: "linux" } });
    let record: unknown;
    const answer = await updateRegistry({ env, actor: checked.actor, reason: "fixture", hostId: "test-host", log: () => {},
      change: (current: Record<string, unknown>) => { const plan = planRegister(current, checked); record = plan.record; return { resources: plan.resources, pools: current.pools }; },
    });
    return { body: { rev: answer.rev, resource: viewRecord(record, { audience: "service" }) } };
  };
  registerDeviceEnrollmentRoutes(app, { store, owner: async () => owner,
    hubRead: async (path) => new Response(JSON.stringify(path === "/resources" ? { rev: owner.registry()?.rev ?? 0, resources: registryList() } :
      { outcome: "verified", verified: true, checked_at: new Date().toISOString(), observed: { serial: input.serial, model: input.model } })),
    scan: async (after, take) => {
      for (const row of published.filter(r => r.kind === "reply" && r.sequence > after)) take({ stream: "BLOODBANK_COMMANDS", sequence: row.sequence, subject: row.subject, data: new TextEncoder().encode(JSON.stringify(row)) });
      return { first: 1, last: sequence };
    },
    emit: async (request, actor, id) => {
      const command = { specversion: "1.0", id, type: "bloodbank.project.device.enroll", subject: "bloodbank.cmd.project.device.enroll", source: "urn:33god:service:holocene-api", time: new Date().toISOString(),
        datacontenttype: "application/json", dataschema: "apicurio://holyfields/bloodbank.project.device.enroll/versions/1", schemaref: "bloodbank.project.device.enroll.v1", domain: "project", producer: "holocene", service: "holocene-api", kind: "command",
        command_id: id, idempotency_key: enrollmentKey(request), correlationid: id, causationid: null, delivery: "single_consumer", ordering_key: `device:${request.name}`, actor: { type: "operator", agent_id: "operator:holocene" }, data: enrollmentCommandData(request, actor) };
      const result = await handle(command, {
        journal, hostKey: "linux", now: Date.now, verifyEnvelope: bloodbankVerifier(), registryList, registryWrite: write,
        enroll: (asked: unknown, seams: unknown) => enrollDevice(asked, { env }, { ...(seams as object), registryList, registryWrite: write,
          verify: async () => ({ verified: true, details: { serial: input.serial, model: input.model }, errors: [] }),
        }),
        publish: (message: any) => {
          const reply = message.kind === "reply";
          const eventId = message.id ?? (reply ? replyId(id, message.data.state) : factId(id, message.type));
          published.push({ specversion: "1.0", id: eventId, type: message.type, kind: message.kind ?? "event", source: "urn:33god:service:mobile-deploy-hub", producer: "mobile-deploy-hub", service: "mobile-deploy-hub", domain: "project", subject: reply ? "bloodbank.rpy.project.device.enroll" : message.type.replace("bloodbank.", "bloodbank.evt."), time: new Date().toISOString(),
            datacontenttype: "application/json", dataschema: `apicurio://holyfields/${message.type}/versions/1`, schemaref: `${message.type}.v1`, actor: { type: "service", agent_id: "mobile-deploy-hub" }, ordering_key: `device:${request.name}`, causationid: message.causation, correlationid: message.correlation, data: message.data, sequence: ++sequence });
          return { id: eventId };
        },
      });
      assert.equal(result.why, "confirmed");
      return { stream: "BLOODBANK_COMMANDS", seq: sequence };
    },
  });
  try {
    const headers = { "x-forwarded-user": holder };
    for (const bad of ["Pixel_Test", "a".repeat(29), "phone", "s24", "res-new"]) {
      assert.equal((await app.inject({ method: "POST", url: "/api/modules/mobile-deploy-hub/enrollments", headers, payload: { ...input, name: bad } })).statusCode, 400, bad);
    }
      for (const attempt of [1, 2]) {
        const payload = { ...request, attempt };
        assert.equal((await app.inject({ method: "POST", url: "/api/modules/mobile-deploy-hub/enrollments", headers, payload })).statusCode, 202);
        const q = new URLSearchParams({ name: payload.name, display_name: payload.display_name, serial: payload.serial, model: payload.model, kind: payload.kind });
        const result = await app.inject({ url: `/api/modules/mobile-deploy-hub/enrollments/outcome?${q}`, headers });
        assert.equal(result.json().outcome.state, "confirmed");
        assert.equal(result.json().outcome.already_enrolled, attempt === 2);
      }
      const freshOwner = await loadEnrollmentOwner(hub, env);
      const stored = freshOwner.registry()!.resources;
      assert.equal(stored.length, 1);
      assert.equal(stored[0].display_name, input.display_name);
      assert.equal(stored[0].kind, kind);
      const served = (await app.inject({ url: "/api/modules/mobile-deploy-hub/enrollments", headers })).json().resources;
      assert.equal(served[0].display_name, input.display_name);
      assert.equal(registryLabel(freshOwner, 999, viewRecord(stored[0])), null, "revision mismatch must never claim a current label");
      assert.equal(registryLabel(freshOwner, freshOwner.registry()!.rev, { ...viewRecord(stored[0]), identity: { serial: null, model: input.model } }), null, "redacted identity must not be joined");
  } finally { await app.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});
