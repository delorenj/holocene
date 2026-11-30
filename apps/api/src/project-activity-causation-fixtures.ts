// Private regression envelopes for HOLOC-84 review findings. These never enter
// a collector: model tests use scalars, GET tests use real EventStore decoding.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { WorkFact } from "./project-activity-model.js";

export const CAUSATION_NOW = Date.parse("2026-11-28T12:00:00Z");
const projects = [{ id: "alpha", name: "alpha", repoPath: "/repos/alpha", indexed: true }];
type Envelope = { id: string; type: string; time: string; producer?: string; correlationid?: string; causationid?: string | null; actor?: { cli: string }; data: Record<string, unknown> };
type Expected = { ids: string[]; routine: number; unknown: number; future?: number; invalid?: number; now?: number };
export type CausationCase = { name: string; initial: Envelope[]; append?: Envelope[]; beforeIds?: string[]; snapshots: Expected[] };
const at = (minute: number) => `2026-11-28T11:${String(minute).padStart(2, "0")}:00.000Z`;
const native = "repair-native";
const event = (id: string, type: string, time: string, data: Record<string, unknown>, cause?: string | null): Envelope => ({
  id, type: `bloodbank.${type}`, time, producer: "hermes-agent:alpha-pm", correlationid: "repair-correlation",
  ...(cause !== undefined ? { causationid: cause } : {}), data: { working_directory: "/repos/alpha", ...data }
});
const turn = (id: string, time: string, turnId: string, purpose?: string, cause?: string | null) => event(id, "conversation.turn.started", time, {
  thread_id: native, turn_id: turnId, payload: { session_id: native, ...(purpose ? { purpose } : {}) }
}, cause);
const tool = (id: string, time: string, cause?: string | null, extra: Record<string, unknown> = {}) => event(id, "agent.tool.requested", time, {
  invocation_id: native, tool_call_id: "reused-call", payload: { session_id: native }, ...extra
}, cause);
const end = (id: string, time: string, turnId: string, cause: string, silent = false) => event(id, "conversation.turn.completed", time, {
  thread_id: native, turn_id: turnId, payload: { session_id: native }, ...(silent ? { reply_text: "NO_REPLY" } : {})
}, cause);
const genuine = () => [turn("work-start", at(0), "work", "ticket-delegation"), tool("work-tool", at(0), "work-start"), end("work-end", at(0), "work", "work-tool")];

export const causationCases: CausationCase[] = [
  ...(["monitoring", "silent", "scheduled-silent"] as const).flatMap((variant) => [-1, 0, 1].flatMap((offset) => ["aaa-tool", "zzz-tool"].map((id): CausationCase => ({
    name: `R2-Q1 partial terminal ${variant}, offset=${offset}, id=${id}`,
    initial: [event("actual-work", "repo.task.updated", at(0), { context: { repo: "alpha" } })], beforeIds: ["actual-work"],
    append: [tool(id, at(10 + offset), "external-invocation", { turn_id: "same-turn" }), event("terminal", "conversation.turn.completed", at(10), {
      thread_id: native, turn_id: "same-turn", payload: { session_id: native }, reply_text: "NO_REPLY",
      ...(variant === "monitoring" ? { purpose: "monitoring" } : {}), ...(variant === "scheduled-silent" ? { platform: "cron" } : {})
    }, "absent-start")],
    snapshots: [{ ids: ["actual-work"], routine: variant === "silent" ? 0 : 1, unknown: variant === "silent" ? 2 : 1 }]
  })))),
  ...(["monitoring", "cron-only"] as const).map((variant): CausationCase => ({
    name: `R2-Q1 partial terminal ${variant} without silence`,
    initial: [tool("orphan", at(10), "external-invocation", { turn_id: "same-turn" }), event("terminal", "conversation.turn.completed", at(10), {
      thread_id: native, turn_id: "same-turn", payload: { session_id: native }, ...(variant === "monitoring" ? { purpose: "monitoring" } : { platform: "cron" })
    }, "absent-start")], snapshots: [{ ids: [], routine: variant === "monitoring" ? 1 : 0, unknown: variant === "monitoring" ? 1 : 2 }]
  })),
  ...(["producer", "correlation", "native", "turn", "no-tool-turn"] as const).map((split): CausationCase => {
    const terminal = end("terminal", at(10), "same-turn", "absent-start", true);
    if (split === "producer") terminal.producer = "hermes-agent:other";
    if (split === "correlation") terminal.correlationid = "other-conversation";
    if (split === "native") terminal.data = { ...terminal.data, thread_id: "other-native", payload: { session_id: "other-native" } };
    if (split === "turn") terminal.data.turn_id = "other-turn";
    return { name: `positive partial-terminal scope isolation: ${split}`,
      initial: [tool("first", at(10), "external-invocation", split === "no-tool-turn" ? {} : { turn_id: "same-turn" }), terminal],
      snapshots: [{ ids: ["first"], routine: 0, unknown: 1 }] };
  }),
  ...([-1, 1] as const).flatMap((direction) => [0, 1].map((beyond): CausationCase => ({
    name: `partial-terminal two-hour bound direction=${direction}, beyond=${beyond}`,
    initial: [tool("first", at(10), "external-invocation", { turn_id: "same-turn" }), end("terminal", new Date(Date.parse(at(10)) + direction * (7_200_000 + beyond)).toISOString(), "same-turn", "absent-start", true)],
    snapshots: [{ ids: beyond ? ["first"] : [], routine: 0, unknown: beyond ? 1 : 2, now: CAUSATION_NOW + 7_200_000 }]
  }))),
  ...(["own", "invocation"] as const).map((proof): CausationCase => ({
    name: `positive independently proven ${proof} work beside partial monitoring terminal`,
    initial: [event("terminal", "conversation.turn.completed", at(10), { thread_id: native, turn_id: "same-turn", payload: { session_id: native }, purpose: "monitoring", reply_text: "NO_REPLY" }, "absent-start"),
      ...(proof === "invocation" ? [event("invocation", "agent.invocation.started", at(9), { invocation_id: "independent-work", purpose: "ticket-delegation" })] : []),
      tool("explicit-work", at(10), "external-invocation", { turn_id: "same-turn", ...(proof === "own" ? { purpose: "ticket-delegation", platform: "cron", reply_text: "NO_REPLY" } : { invocation_id: "independent-work" }) })],
    snapshots: [{ ids: proof === "own" ? ["explicit-work"] : ["invocation", "explicit-work"], routine: 1, unknown: 0 }]
  })),
  {
    name: "positive independent work remains unchanged when partial-terminal evidence arrives",
    initial: [tool("proven-work", at(10), "external-work-invocation", { turn_id: "same-turn", purpose: "ticket-delegation" })], beforeIds: ["proven-work"],
    append: [event("terminal", "conversation.turn.completed", at(11), { thread_id: native, turn_id: "same-turn", payload: { session_id: native }, purpose: "monitoring", reply_text: "NO_REPLY" }, "absent-start"), tool("orphan", at(11), "external-invocation", { turn_id: "same-turn" })],
    snapshots: [{ ids: ["proven-work"], routine: 1, unknown: 1 }]
  },
  ...(["past", "future"] as const).map((side): CausationCase => ({
    name: `positive reused native turn isolated from ${side} partial terminal by observed new start`,
    initial: side === "past" ? [end("terminal", at(9), "same-turn", "absent-start", true), turn("new-start", at(10), "same-turn"), tool("first", at(11), "external-invocation", { turn_id: "same-turn" })]
      : [tool("first", at(9), "external-invocation", { turn_id: "same-turn" }), turn("new-start", at(10), "same-turn", "monitoring"), end("terminal", at(11), "same-turn", "absent-start", true)],
    snapshots: [{ ids: side === "past" ? ["new-start", "first"] : ["first"], routine: side === "past" ? 0 : 2, unknown: side === "past" ? 1 : 0 }]
  })),
  {
    name: "partial repeated terminals retain negative evidence before a neutral terminal",
    initial: [end("negative-terminal", at(9), "reused", "absent-start", true), end("neutral-terminal", at(10), "reused", "absent-start"), tool("orphan", at(11), "external-invocation", { turn_id: "reused" })],
    snapshots: [{ ids: [], routine: 0, unknown: 3 }]
  },
  ...(["future", "invalid"] as const).map((rejection): CausationCase => ({
    name: `positive partial terminal with ${rejection} source time supplies no valid context`,
    initial: [tool("first", at(10), "external-invocation", { turn_id: "same-turn" }), end("terminal", rejection === "future" ? "2026-11-28T13:00:00Z" : "2026-02-30T11:00:00Z", "same-turn", "absent-start", true)],
    snapshots: [{ ids: ["first"], routine: 0, unknown: 0, future: Number(rejection === "future"), invalid: Number(rejection === "invalid") }]
  })),
  ...(["monitoring", undefined] as const).flatMap((purpose) => [0, 1].map((delay): CausationCase => ({
    name: `Q1 orphan in ${purpose ?? "silent-only"} episode, delay=${delay}`, initial: genuine(), beforeIds: ["work-start", "work-tool", "work-end"],
    append: [turn("check-start", at(5), "check", purpose, "absent-start"), tool("check-tool", at(5 + delay), "absent-tool"), end("check-end", at(5), "check", "absent-end", true)],
    snapshots: [{ ids: ["work-start", "work-tool", "work-end"], routine: purpose ? 2 : 0, unknown: purpose ? 1 : 3 }]
  }))),
  ...(["external", "null", "absent"] as const).map((cause): CausationCase => ({
    name: `Q2 duplicate simultaneous reused-turn starts, ${cause} cause`,
    initial: [turn("monitor-a", at(20), "reused", "monitoring"), turn("monitor-b", at(20), "reused", "monitoring"), tool("ambiguous-tool", at(21), cause === "external" ? "external-invocation" : cause === "null" ? null : undefined, { turn_id: "reused" })],
    snapshots: [{ ids: [], routine: 2, unknown: 1 }]
  })),
  {
    name: "Q2 simultaneous scope ambiguity without explicit turn on orphan",
    initial: [turn("monitor-a", at(20), "one", "monitoring"), turn("monitor-b", at(20), "two", "monitoring"), tool("ambiguous-tool", at(21), "external-invocation")],
    snapshots: [{ ids: [], routine: 2, unknown: 1 }]
  },
  ...(["future", "invalid"] as const).map((rejection): CausationCase => ({
    name: `Q3 retained ${rejection} cause is not external`,
    initial: [tool("child", at(50), "retained-parent"), turn("retained-parent", rejection === "future" ? "2026-11-28T13:00:00Z" : "2026-02-30T11:00:00Z", "parent", "monitoring")],
    snapshots: [{ ids: [], routine: 0, unknown: 1, future: Number(rejection === "future"), invalid: Number(rejection === "invalid") }]
  })),
  {
    name: "Q3 future parent clock transition preserves child exclusion",
    initial: [tool("child", at(50), "retained-parent"), turn("retained-parent", "2026-11-28T12:01:00Z", "parent", "monitoring")],
    snapshots: [{ ids: [], routine: 0, unknown: 1, future: 1 }, { ids: [], routine: 1, unknown: 1, now: CAUSATION_NOW + 120_000 }]
  },
  {
    name: "positive external webhook created and updated with replay",
    initial: ["created", "updated"].map((change, i) => ({
      id: change, type: `bloodbank.repo.task.${change}`, time: i ? at(54) : "2026-11-26T12:00:00.000Z", producer: "n8n-plane-webhook", causationid: `external-${change}`,
      data: { context: { repo: "alpha", ticket_key: "HOLOC-84" } }
    })), snapshots: [{ ids: ["created", "updated"], routine: 0, unknown: 0 }]
  },
  {
    name: "positive first Claude tool with external invocation and replay",
    initial: [{ id: "first", type: "bloodbank.agent.tool.requested", time: at(55), actor: { cli: "claude" }, correlationid: "claude-native", causationid: "external-invocation", data: { working_directory: "/repos/alpha", session_id: "claude-native", tool_use_id: "toolu_first", tool_name: "Bash" } }],
    snapshots: [{ ids: ["first"], routine: 0, unknown: 0 }]
  },
  {
    name: "positive first Hermes tool with external invocation and replay",
    initial: [tool("first", at(55), "external-invocation")], snapshots: [{ ids: ["first"], routine: 0, unknown: 0 }]
  },
  {
    name: "positive exact scheduled silent work beside monitoring",
    initial: [turn("monitor", at(20), "check", "monitoring"), tool("explicit-work", at(21), "external-invocation", { purpose: "ticket-delegation", platform: "cron", reply_text: "NO_REPLY" })],
    snapshots: [{ ids: ["explicit-work"], routine: 1, unknown: 0 }]
  }
];

/** Independent scalar input for the pure-model tests; GETs decode envelopes in EventStore. */
export function causationModelFacts(c: CausationCase): WorkFact[] {
  return [...c.initial, ...(c.append ?? [])].map((e) => {
    const d = e.data, payload = d.payload as Record<string, unknown> | undefined, context = d.context as Record<string, unknown> | undefined;
    const text = (v: unknown) => typeof v === "string" ? v : undefined;
    const purpose = d.purpose ?? payload?.purpose;
    return { id: e.id, type: e.type, at: e.time, producer: e.producer, correlationId: e.correlationid, cli: e.actor?.cli,
      causationId: e.causationid ?? undefined, cwd: text(d.working_directory), projectId: text(context?.repo),
      invocationId: text(d.invocation_id), nativeSessionId: text(d.session_id ?? payload?.session_id),
      threadId: text(d.thread_id), turnId: text(d.turn_id), toolId: text(d.tool_use_id ?? d.tool_call_id),
      routine: purpose === "monitoring", workPurpose: purpose === "ticket-delegation", scheduled: d.platform === "cron", noReply: d.reply_text === "NO_REPLY" };
  });
}

/** Exercise the real registered GET and HOLOC-81 reader with injected read-only sources only. */
export async function verifyCausationGetCases(runtime: typeof import("./project-activity.js"), Store: typeof import("./event-store.js").EventStore, threaded: boolean) {
  let sequence = 0;
  for (const reverse of [false, true]) for (const c of causationCases) {
    const dir = await mkdtemp(join(tmpdir(), "holoc84-causation-"));
    const store = new Store(threaded ? join(dir, "events.sqlite3") : ":memory:");
    const work = runtime.storeWork(store, { thread: threaded, scratchBase: dir });
    const clock = { t: CAUSATION_NOW };
    const app = Fastify();
    runtime.registerProjectActivityRoutes(app, runtime.createProjectActivity({
      projects: async () => ({ projects }), crank: async () => "[]", declaration: async () => ({ commit: "a".repeat(40) }),
      events: runtime.storeEvents(store), work, close: async () => { await work.close?.(); }, now: () => clock.t
    }));
    const get = async (url = "/api/modules/project-activity") => {
      const response = await app.inject({ method: "GET", url });
      assert.equal(response.statusCode, 200, `${c.name}: ${response.body}`);
      return response.json();
    };
    const ingest = (events: Envelope[]) => (reverse ? [...events].reverse() : events).forEach((e) => {
      store.ingest({ stream: "PRIVATE_CAUSATION_TEST", sequence: ++sequence, subject: e.type, data: Buffer.from(JSON.stringify(e)) });
      store.db.prepare("UPDATE events SET collected_at=? WHERE event_id=?").run("2026-11-28T11:59:00Z", e.id);
    });
    try {
      ingest(c.initial);
      if (c.append) {
        const before = await get("/api/modules/project-activity/alpha/timeline?window=3d");
        assert.deepEqual(before.work.map((f: { id: string }) => f.id).sort(), [...c.beforeIds!].sort(), c.name);
        ingest(c.append);
        assert.deepEqual(await get("/api/modules/project-activity/alpha/timeline?window=3d"), before, "unexpired snapshot is unchanged");
      }
      const envelopes = [...c.initial, ...(c.append ?? [])];
      for (const expected of c.snapshots) {
        clock.t = expected.now ?? CAUSATION_NOW + 6000;
        const list = await get(), label = `${c.name}, reverse=${reverse}, thread=${threaded}`;
        const alpha = list.projects.find((p: { id: string }) => p.id === "alpha");
        const latest = expected.ids.length ? new Date(Math.max(...envelopes.filter((e) => expected.ids.includes(e.id)).map((e) => Date.parse(e.time)))).toISOString() : null;
        assert.equal(alpha?.lastWorkAt ?? null, latest, label);
        assert.equal(alpha?.work.facts ?? 0, expected.ids.length, label);
        assert.equal(list.coverage.ignoredRoutine, expected.routine, label);
        assert.equal(list.coverage.unknownPurpose, expected.unknown, label);
        assert.equal(list.coverage.rejectedFutureTime, expected.future ?? 0, label);
        assert.equal(list.coverage.rejectedInvalidTime, expected.invalid ?? 0, label);
        assert.equal(list.coverage.capped, false, label);
        assert.equal(list.coverage.reader.heldRows, envelopes.length, "the HOLOC-81 index retained even rejected-time parents");
        for (const [window, span] of [["1h", 3_600_000], ["24h", 86_400_000], ["3d", 259_200_000]] as const) {
          const t = await get(`/api/modules/project-activity/alpha/timeline?window=${window}`);
          const ids = expected.ids.filter((id) => Date.parse(envelopes.find((e) => e.id === id)!.time) >= clock.t - span).sort();
          assert.deepEqual(t.work.map((f: { id: string }) => f.id).sort(), ids, `${label}, ${window}`);
          assert.equal(t.buckets.reduce((n: number, b: { facts: number }) => n + b.facts, 0), ids.length, label);
          assert.equal(t.lastWorkAt, latest, label);
        }
      }
      const beforeReplay = await get();
      ingest(envelopes); clock.t += 6000;
      const replay = await get();
      assert.deepEqual(replay.projects, beforeReplay.projects, "replay cannot change recency or count");
      assert.equal(store.count, envelopes.length, "replay stays single at ingress");
      const expected = c.snapshots.at(-1)!;
      for (const [window, span] of [["1h", 3_600_000], ["24h", 86_400_000], ["3d", 259_200_000]] as const) {
        const t = await get(`/api/modules/project-activity/alpha/timeline?window=${window}`);
        const ids = expected.ids.filter((id) => Date.parse(envelopes.find((e) => e.id === id)!.time) >= clock.t - span).sort();
        assert.deepEqual(t.work.map((f: { id: string }) => f.id).sort(), ids, `${c.name}: replay ${window}`);
        assert.equal(t.buckets.reduce((n: number, b: { facts: number }) => n + b.facts, 0), ids.length);
        assert.equal(t.lastWorkAt, replay.projects.find((p: { id: string }) => p.id === "alpha")?.lastWorkAt ?? null);
      }
    } finally { await app.close(); store.close(); await rm(dir, { recursive: true, force: true }); }
  }
}
