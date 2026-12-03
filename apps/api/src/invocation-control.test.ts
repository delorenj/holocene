import { strict as assert } from "node:assert";
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import type { CollectedEvent } from "./event-store.js";
import { cancelCommandId, gatewayRuns, registerInvocationControlRoutes, runReader, runsByAgent, uuid5, type RunSource } from "./invocation-control.js";

const NOW = Date.parse("2026-12-03T17:10:00Z");
const GW = "urn:33god:service:bloodbank-hermes-gateway";
const INV = "22e5dd43-2df1-4080-be32-ca5054c6c065";
const CORR = "f085ad9b-bf66-42cf-aac8-3276db6ffbf3";

let cursor = 0;
function evt(type: string, data: Record<string, unknown>, opts: { at?: string; source?: string; producer?: string } = {}): CollectedEvent {
  cursor += 1;
  const at = opts.at ?? new Date(NOW - 60_000 + cursor * 1000).toISOString();
  return {
    cursor, stream: "BLOODBANK_EVENTS", sequence: cursor, subject: type, collected_at: at,
    envelope: {
      id: `e${cursor}`, type, time: at, correlationid: CORR,
      source: opts.source ?? GW, producer: opts.producer ?? "hermes-agent:delonet-director", data
    } as unknown as CollectedEvent["envelope"]
  };
}
const gw = (action: string, data: Record<string, unknown> = {}, opts = {}) =>
  evt(`bloodbank.agent.invocation.${action}`, { invocation_id: INV, target_agent_id: "delonet-director", lane: "batch", ...data }, opts);
/** The store answers newest first. */
const newestFirst = (...events: CollectedEvent[]) => [...events].sort((a, b) => b.cursor - a.cursor);
const storeOf = (...events: CollectedEvent[]): RunSource => ({ cursor: events.length, recent: () => newestFirst(...events) });

test("cancel command id matches the gateway's uuid5 helper (RFC 4122 vectors too)", () => {
  // Python: uuid.uuid5(uuid.NAMESPACE_DNS, "python.org") == 886313e1-3b8a-5372-9b90-0c9aee199e5d
  assert.equal(uuid5("6ba7b810-9dad-11d1-80b4-00c04fd430c8", "python.org"), "886313e1-3b8a-5372-9b90-0c9aee199e5d");
  // The live BB-77 proof: two clicks with this id stopped one turn.
  assert.equal(cancelCommandId(INV), "b245d0f2-a99e-5c8e-b638-5b264f6514f5");
});

test("gateway runs: queued -> running -> stopped by the operator; hook-hub subagent facts are not runs", () => {
  const runs = gatewayRuns(newestFirst(
    gw("queued", { context: { ticket_key: "HOLOC-21" } }),
    gw("started"),
    evt("bloodbank.agent.invocation.started", { invocation_id: "11111111-1111-4111-8111-111111111111" }, { source: "urn:33god:agent:claude-code", producer: "claude-code" }),
    gw("failed", { error_code: "cancelled_by_operator", error_message: "agent turn stopped after 9.8s" })
  ), NOW);
  assert.equal(runs.size, 1);
  const run = runs.get(INV)!;
  assert.equal(run.state, "cancelled");
  assert.equal(run.agentId, "delonet-director");
  assert.equal(run.ticketKey, "HOLOC-21");
  assert.equal(run.correlationId, CORR);
  assert.deepEqual(run.stop?.state, "stopped");
  assert.equal(run.cancelCommandId, cancelCommandId(INV));
});

test("gateway runs: cancel_rejected is the Stop's answer; a plain failure is not a stop; old runs age out", () => {
  const rejected = gatewayRuns(newestFirst(
    gw("started"), gw("completed"),
    evt("bloodbank.agent.invocation.cancel_rejected", { invocation_id: INV, reason: "already_terminal", detail: "the invocation already finished (completed)" }, { producer: "bloodbank-hermes-gateway" })
  ), NOW).get(INV)!;
  assert.equal(rejected.state, "completed");
  assert.deepEqual(rejected.stop && { state: rejected.stop.state, reason: "reason" in rejected.stop ? rejected.stop.reason : null }, { state: "rejected", reason: "already_terminal" });

  const failed = gatewayRuns(newestFirst(gw("started"), gw("failed", { error_code: "timeout", error_message: "turn timed out" })), NOW).get(INV)!;
  assert.equal(failed.state, "failed");
  assert.equal(failed.stop, null);
  assert.equal(failed.error, "turn timed out");

  const old = new Date(NOW - 11 * 60_000).toISOString();
  assert.equal(gatewayRuns(newestFirst(gw("started", {}, { at: old }), gw("completed", {}, { at: old })), NOW).size, 0);
  // A live run with nothing new is kept for hours, not ten minutes.
  assert.equal(gatewayRuns(newestFirst(gw("started", {}, { at: old })), NOW).get(INV)?.state, "running");
  assert.deepEqual([...runsByAgent(gatewayRuns(newestFirst(gw("started")), NOW)).keys()], ["delonet-director"]);
});

test("gateway runs: the gateway source is the proof; a hermes-hooks fact with a hermes-agent producer and a uuid is not a run", () => {
  const hook = { source: "urn:33god:agent:hermes", producer: "hermes-agent:green-in-between-pm" };
  const runs = gatewayRuns(newestFirst(
    evt("bloodbank.agent.invocation.started", { invocation_id: "25abcda6-bb17-4720-9450-7e3aadba2d8f" }, hook),
    evt("bloodbank.agent.invocation.completed", { invocation_id: "25abcda6-bb17-4720-9450-7e3aadba2d8f" }, hook),
    gw("started")
  ), NOW);
  assert.deepEqual([...runs.keys()], [INV]);
});

test("runReader: re-folds on a run event or after a minute, not when unrelated events move the store cursor; the clock is injected", () => {
  let storeCursor = 1;
  let runCursor = 1;
  let reads = 0;
  const events = [gw("started")];
  const source: RunSource = { get cursor() { return storeCursor; }, latestCursorWithPrefix: () => runCursor, recent: () => (reads++, newestFirst(...events)) };
  let clock = NOW;
  const read = runReader(source, () => clock);
  assert.equal(read().get(INV)?.state, "running");
  storeCursor += 50;
  read(); read();
  assert.equal(reads, 1, "unrelated events must not re-fold");
  runCursor += 1;
  read();
  assert.equal(reads, 2);
  clock = NOW + 61_000;
  read();
  assert.equal(reads, 3, "a minute later it re-folds for ageing");
  // Ageing follows the injected clock, not the wall clock: 7h on, the silent run is presumed lost.
  clock = NOW + 7 * 60 * 60_000;
  assert.equal(read().size, 0);
});

/** A fake bb-emit that records its argv and prints the --print-ids line. */
async function fakeBbEmit(mode: "ok" | "fail" = "ok") {
  const dir = await mkdtemp(join(tmpdir(), "holocene-cancel-"));
  const log = join(dir, "calls.jsonl");
  const executable = join(dir, "fake-bb-emit");
  const body = mode === "fail"
    ? `console.error('bb-emit: NATS unreachable'); process.exit(1);`
    : `const a = process.argv.slice(2); const at = (f) => a[a.indexOf(f) + 1];
console.log(JSON.stringify({ id: 'evt-1', type: at('--type'), command_id: at('--command-id'), correlationid: at('--correlation') }));`;
  await writeFile(executable, `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n${body}\n`);
  await chmod(executable, 0o700);
  const calls = async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]);
  return { dir, executable, calls };
}
const argOf = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1];

test("POST cancel publishes one operator cancel with a deterministic id and returns 202; a retry is the same command", async (t) => {
  const bb = await fakeBbEmit();
  t.after(() => rm(bb.dir, { recursive: true, force: true }));
  const app = Fastify();
  registerInvocationControlRoutes(app, storeOf(gw("queued"), gw("started")), { emit: { executable: bb.executable }, now: () => NOW });
  t.after(() => app.close());
  const first = await app.inject({ method: "POST", url: `/api/modules/agents/invocations/${INV}/cancel` });
  assert.equal(first.statusCode, 202, first.body);
  const second = await app.inject({ method: "POST", url: `/api/modules/agents/invocations/${INV}/cancel` });
  assert.equal(second.statusCode, 202);
  assert.equal(first.json().command_id, "b245d0f2-a99e-5c8e-b638-5b264f6514f5");
  assert.equal(second.json().command_id, first.json().command_id);
  const [argv, again] = await bb.calls();
  assert.deepEqual(argv, again);
  assert.ok(argv.includes("--strict"));
  assert.equal(argOf(argv, "--kind"), "command");
  assert.equal(argOf(argv, "--type"), "bloodbank.cmd.agent.invocation.cancel");
  assert.equal(argOf(argv, "--actor-type"), "operator");
  assert.equal(argOf(argv, "--actor-id"), "operator:holocene");
  assert.equal(argOf(argv, "--producer"), "holocene");
  assert.equal(argOf(argv, "--command-id"), cancelCommandId(INV));
  assert.deepEqual(JSON.parse(argOf(argv, "--data")), { target_agent_id: "delonet-director", invocation_id: INV, reason: "operator Stop in Holocene" });
});

test("POST cancel refuses a bad id (400), an unknown run (404) and a finished one (409) without publishing; bb-emit failure is 502", async (t) => {
  const bb = await fakeBbEmit();
  const broken = await fakeBbEmit("fail");
  t.after(() => rm(bb.dir, { recursive: true, force: true }));
  t.after(() => rm(broken.dir, { recursive: true, force: true }));
  const app = Fastify();
  registerInvocationControlRoutes(app, storeOf(gw("started"), gw("completed")), { emit: { executable: bb.executable }, now: () => NOW });
  t.after(() => app.close());
  assert.equal((await app.inject({ method: "POST", url: "/api/modules/agents/invocations/nope/cancel" })).statusCode, 400);
  const unknown = await app.inject({ method: "POST", url: "/api/modules/agents/invocations/33333333-3333-4333-8333-333333333333/cancel" });
  assert.equal(unknown.statusCode, 404);
  assert.equal(unknown.json().outcome, "unknown_invocation");
  const done = await app.inject({ method: "POST", url: `/api/modules/agents/invocations/${INV}/cancel` });
  assert.equal(done.statusCode, 409);
  assert.equal(done.json().outcome, "already_terminal");
  assert.equal((await bb.calls()).length, 0);

  const app2 = Fastify();
  registerInvocationControlRoutes(app2, storeOf(gw("started")), { emit: { executable: broken.executable }, now: () => NOW });
  t.after(() => app2.close());
  const failed = await app2.inject({ method: "POST", url: `/api/modules/agents/invocations/${INV}/cancel` });
  assert.equal(failed.statusCode, 502);
  assert.match(failed.json().error, /NATS unreachable/u);
});

test("GET runs lists gateway runs and publishes nothing (load and poll never write)", async (t) => {
  const bb = await fakeBbEmit();
  t.after(() => rm(bb.dir, { recursive: true, force: true }));
  const app = Fastify();
  registerInvocationControlRoutes(app, storeOf(gw("started")), { emit: { executable: bb.executable }, now: () => NOW });
  t.after(() => app.close());
  for (let i = 0; i < 3; i++) {
    const res = await app.inject({ method: "GET", url: "/api/modules/agents/invocations" });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().runs[0].invocationId, INV);
  }
  assert.equal((await bb.calls()).length, 0);
});

test("emitInvocationCancel has exactly one call site: the Stop route", async () => {
  const dir = new URL(".", import.meta.url).pathname;
  const sources = (await readdir(dir)).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  const calls: string[] = [];
  for (const f of sources) {
    const text = await readFile(join(dir, f), "utf8");
    for (const m of text.matchAll(/\bemitInvocationCancel\(/gu)) {
      const line = text.slice(0, m.index).split("\n").length;
      if (!/export async function emitInvocationCancel\($/u.test(text.slice(text.lastIndexOf("\n", m.index) + 1, m.index! + m[0].length))) calls.push(`${f}:${line}`);
    }
  }
  assert.equal(calls.length, 1, calls.join(", "));
  assert.match(calls[0], /^invocation-control\.ts:/u);
  // And CANCEL_TYPE is published from nowhere else.
  for (const f of sources.filter((x) => x !== "invocation-control.ts")) {
    assert.ok(!(await readFile(join(dir, f), "utf8")).includes("cmd.agent.invocation.cancel"), `${f} names the cancel command`);
  }
});

test("a turn that starts again after a rejected Stop is stoppable again", () => {
  const runs = gatewayRuns(newestFirst(
    gw("started"),
    evt("bloodbank.agent.invocation.cancel_rejected", { invocation_id: INV, reason: "unknown_invocation" }, { producer: "bloodbank-hermes-gateway" }),
    gw("started")
  ), NOW);
  assert.equal(runs.get(INV)?.state, "running");
  assert.equal(runs.get(INV)?.stop, null);
});
