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

// Production Hermes key layout (values synthetic): a tool keeps its turn id only
// in payload.extra (EventStore deliberately does not decode it), tool
// invocation_id and turn thread_id alias payload.session_id, and cron runs mark
// payload.extra.platform on turn.started/turn.completed. Monitoring purpose is
// placed in payload.extra too; the decoder reads it there.
type Marker = { platform?: "cron"; purpose?: string; silent?: boolean };
type ProdScope = { session?: string; correlation?: string; producer?: string; cwd?: string };
const prodTool = (id: string, time: string, cause: string, o: ProdScope & { kind?: "requested" | "completed"; turn?: string; call?: string } = {}): Envelope => ({
  id, type: `bloodbank.agent.tool.${o.kind ?? "requested"}`, time, producer: o.producer ?? "hermes-agent:alpha-pm", correlationid: o.correlation ?? "prod-correlation",
  causationid: cause, actor: { cli: "hermes" },
  data: { invocation_id: o.session ?? "prod-session", tool_call_id: o.call ?? `call-${id}`, tool_name: "terminal", working_directory: o.cwd ?? "/repos/alpha",
    payload: { session_id: o.session ?? "prod-session", cwd: o.cwd ?? "/repos/alpha", extra: o.turn ? { turn_id: o.turn } : {} } }
});
const prodTurn = (kind: "started" | "completed", id: string, time: string, cause: string, turnId: string, m: Marker = {}, o: ProdScope = {}): Envelope => ({
  id, type: `bloodbank.conversation.turn.${kind}`, time, producer: o.producer ?? "hermes-agent:alpha-pm", correlationid: o.correlation ?? "prod-correlation",
  causationid: cause, actor: { cli: "hermes" },
  data: { thread_id: o.session ?? "prod-session", turn_id: turnId, working_directory: o.cwd ?? "/repos/alpha",
    ...(kind === "completed" ? { reply_text: m.silent ? "NO_REPLY" : "Checked; nothing to do." } : {}),
    payload: { session_id: o.session ?? "prod-session", cwd: o.cwd ?? "/repos/alpha",
      extra: { turn_id: turnId, ...(m.platform ? { platform: m.platform } : {}), ...(m.purpose ? { purpose: m.purpose } : {}) } } }
});
const prodMarkers: Array<[string, Marker, { routine: number; unknown: number }]> = [
  // Counts cover the lost-start chain: requested, completed (missing-cause descendant) and the terminal.
  ["cron", { platform: "cron" }, { routine: 0, unknown: 3 }],
  ["cron+NO_REPLY", { platform: "cron", silent: true }, { routine: 1, unknown: 2 }],
  ["monitoring+NO_REPLY", { purpose: "monitoring", silent: true }, { routine: 1, unknown: 2 }],
  ["NO_REPLY", { silent: true }, { routine: 0, unknown: 3 }]
];
const actualWork = (): Envelope => ({ id: "actual-work", type: "bloodbank.repo.task.updated", time: at(0), producer: "n8n-plane-webhook", data: { context: { repo: "alpha" } } });
const atS = (minute: number, second: number, ms = 0) => new Date(Date.parse(at(minute)) + second * 1000 + ms).toISOString();
/** The same envelope without any cwd evidence (identity-less neutral context). */
const noCwd = (e: Envelope): Envelope => {
  const { working_directory: _cwd, payload, ...data } = e.data, { cwd: _payloadCwd, ...rest } = payload as Record<string, unknown>;
  return { ...e, data: { ...data, payload: rest } };
};
/** requested -> completed -> terminal, with the episode's turn.started lost. */
const lostStartChain = (marker: Marker, toolTurn: string | undefined, terminalAt = at(10), o: ProdScope = {}) => [
  prodTool("orphan-req", at(10), "lost-start", { ...o, turn: toolTurn, call: "call-1" }),
  prodTool("orphan-done", at(10), "orphan-req", { ...o, kind: "completed", turn: toolTurn, call: "call-1" }),
  prodTurn("completed", "terminal", terminalAt, "orphan-done", "turn-7", marker, o)
];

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
  // R3 recorded this as a positive, but it is the DQ3-1 production shape: a tool
  // with no decoded turn id and an explicitly silent terminal in the same native
  // session, with no newer observed start between them. That terminal closes the
  // only turn the orphan can belong to, so promotion is withheld (unknown).
  // Justified positives for the same shape follow under "R4 positive".
  {
    name: "R4 DQ3-1 no-tool-turn orphan beside same-scope silent terminal (R3 positive reversed)",
    initial: [tool("first", at(10), "external-invocation"), end("terminal", at(10), "same-turn", "absent-start", true)],
    snapshots: [{ ids: [], routine: 0, unknown: 2 }]
  },
  ...prodMarkers.flatMap(([label, marker, counts]) => [["extra", "turn-7"], ["omitted", undefined]].flatMap(([shape, toolTurn]) => [0, 4].map((delay): CausationCase => ({
    name: `R4 DQ3-1 production lost-start ${label} episode, tool turn ${shape}, terminal +${delay}m`,
    initial: [actualWork()], beforeIds: ["actual-work"], append: lostStartChain(marker, toolTurn, at(10 + delay)),
    snapshots: [{ ids: ["actual-work"], ...counts }]
  })))),
  {
    name: "R4 DQ3-1 terminal sharing an instant with the next observed start stays uncertain context",
    initial: [...lostStartChain({ silent: true }, undefined, at(12)), prodTurn("started", "next-start", at(12), "terminal", "turn-8", { platform: "cron" })],
    snapshots: [{ ids: [], routine: 0, unknown: 4 }]
  },
  {
    name: "R4 positive production lost-start episode with a neutral terminal keeps its requested tool",
    initial: [actualWork()], beforeIds: ["actual-work"], append: lostStartChain({}, "turn-7"),
    snapshots: [{ ids: ["actual-work", "orphan-req"], routine: 0, unknown: 2 }]
  },
  {
    name: "R4 positive newer observed cron start cuts a later routine terminal from the orphan",
    initial: [actualWork()], beforeIds: ["actual-work"],
    append: [prodTool("orphan-req", at(10), "lost-start", { turn: "turn-u", call: "call-u" }), prodTool("orphan-done", at(10), "orphan-req", { kind: "completed", turn: "turn-u", call: "call-u" }),
      prodTurn("started", "cron-start", at(20), "scheduler-tick", "turn-c", { platform: "cron" }), prodTool("cron-tool", at(20), "cron-start", { turn: "turn-c", call: "call-c" }),
      prodTurn("completed", "cron-end", at(21), "cron-tool", "turn-c", { platform: "cron", silent: true })],
    snapshots: [{ ids: ["actual-work", "orphan-req"], routine: 3, unknown: 1 }]
  },
  {
    name: "R4 positive silent terminal of an older observed turn does not veto an orphan after a newer work start",
    initial: [prodTurn("started", "monitor-start", at(5), "tick", "turn-m"), prodTurn("started", "work-start", at(6), "telegram-msg", "turn-w", { purpose: "ticket-delegation" }),
      prodTool("orphan-req", at(7), "external-invocation"), prodTurn("completed", "monitor-end", at(7), "external-end", "turn-m", { silent: true })],
    snapshots: [{ ids: ["work-start", "orphan-req"], routine: 0, unknown: 2 }]
  },
  {
    name: "R4 silent terminal resolved to the orphan's newest observed start still vetoes",
    initial: [prodTurn("started", "check-start", at(5), "tick", "turn-m"), prodTool("orphan-req", at(7), "external-invocation"),
      prodTurn("completed", "check-end", at(8), "external-end", "turn-m", { silent: true })],
    snapshots: [{ ids: [], routine: 0, unknown: 3 }]
  },
  {
    name: "R4 positive earlier closed routine terminal does not taint a later orphan",
    initial: [actualWork()], beforeIds: ["actual-work"],
    append: [prodTurn("completed", "cron-end", at(5), "lost-cron-start", "turn-c", { platform: "cron", silent: true }), ...lostStartChain({}, "turn-u").slice(0, 2)],
    snapshots: [{ ids: ["actual-work", "orphan-req"], routine: 1, unknown: 1 }]
  },
  ...[0, 1].map((beyond): CausationCase => ({
    name: `R4 no-tool-turn closing terminal two-hour bound, beyond=${beyond}ms`,
    initial: [prodTool("orphan-req", "2026-11-28T09:00:00.000Z", "lost-start"),
      prodTurn("completed", "terminal", new Date(Date.parse("2026-11-28T11:00:00.000Z") + beyond).toISOString(), "absent-start", "turn-7", { platform: "cron", silent: true })],
    snapshots: [{ ids: beyond ? ["orphan-req"] : [], routine: 1, unknown: beyond ? 0 : 1 }]
  })),
  ...(["producer", "correlation", "session"] as const).map((split): CausationCase => ({
    name: `R4 positive no-tool-turn orphan isolated from a routine terminal in another ${split}`,
    initial: [prodTool("orphan-req", at(10), "external-invocation"),
      prodTurn("completed", "terminal", at(10), "absent-start", "turn-7", { platform: "cron", silent: true },
        split === "producer" ? { producer: "hermes-agent:other" } : split === "correlation" ? { correlation: "other-correlation" } : { session: "other-session" })],
    snapshots: [{ ids: ["orphan-req"], routine: 1, unknown: 0 }]
  })),
  {
    name: "R4 positive B3 first Claude tool beside a Hermes cron terminal in the same cwd",
    initial: [prodTurn("completed", "terminal", at(10), "lost", "turn-7", { platform: "cron" }),
      { id: "claude-first", type: "bloodbank.agent.tool.requested", time: at(10), actor: { cli: "claude" }, correlationid: "claude-native", causationid: "external-invocation",
        data: { working_directory: "/repos/alpha", session_id: "claude-native", tool_use_id: "toolu_1", tool_name: "Bash" } }],
    snapshots: [{ ids: ["claude-first"], routine: 0, unknown: 1 }]
  },
  {
    name: "R4 positive B1 first Hermes tool of a telegram turn 30 min after a closed cron check (same session)",
    initial: [actualWork()], beforeIds: ["actual-work"],
    append: [prodTurn("started", "cron-start", at(20), "tick", "turn-c", { platform: "cron" }), prodTool("cron-tool", at(20), "cron-start", { turn: "turn-c", call: "call-c" }),
      prodTurn("completed", "cron-end", at(21), "cron-tool", "turn-c", { platform: "cron" }),
      prodTurn("started", "user-start", at(50), "telegram-msg-1", "turn-u"), prodTool("user-tool", at(51), "external-invocation", { turn: "turn-u", call: "call-u" })],
    snapshots: [{ ids: ["actual-work", "user-start", "user-tool"], routine: 0, unknown: 3 }]
  },
  ...(["producer", "correlation", "session"] as const).map((split): CausationCase => ({
    name: `R4 positive C1 routine start in another ${split} does not veto a first production tool`,
    initial: [prodTurn("started", "other-start", at(9), "tick", "turn-o", { platform: "cron" },
      split === "producer" ? { producer: "hermes-agent:other" } : split === "correlation" ? { correlation: "other-correlation" } : { session: "other-session" }),
    prodTool("first", at(10), "external-invocation", { turn: "turn-u" })],
    snapshots: [{ ids: ["first"], routine: 0, unknown: 1 }]
  })),
  {
    name: "R4 positive first Hermes tool in production shape with an absent invocation cause",
    initial: [prodTool("first", at(55), "external-invocation", { turn: "turn-u" })], snapshots: [{ ids: ["first"], routine: 0, unknown: 0 }]
  },
  // R5 S4-1: an unrelated neutral terminal sits between a production orphan and
  // the negative terminal its own retained chain caused. The causal descendant
  // is proof; chronology cannot mask it, whether the neutral context was
  // already stored or arrives later.
  ...([["silent", { silent: true }], ["cron+NO_REPLY", { platform: "cron", silent: true }], ["cron", { platform: "cron" }], ["monitoring", { purpose: "monitoring" }]] as Array<[string, Marker]>)
    .flatMap(([label, marker]) => [false, true].map((appendNeutral): CausationCase => {
      const chain = [prodTool("orphan-req", at(10), "lost-start", { turn: "turn-7", call: "call-1" }), prodTool("orphan-done", atS(10, 5), "orphan-req", { kind: "completed", turn: "turn-7", call: "call-1" }),
        prodTurn("completed", "own-terminal", at(12), "orphan-done", "turn-7", marker)];
      const neutral = noCwd(prodTurn("completed", "unrelated-neutral", at(11), "lost-other-start", "other-turn"));
      return { name: `R5 S4-1 ${label} downstream terminal behind an interposed neutral terminal, neutral ${appendNeutral ? "appended later" : "stored first"}`,
        initial: [actualWork(), ...(appendNeutral ? chain : [neutral])], beforeIds: ["actual-work"], append: appendNeutral ? [neutral] : chain,
        snapshots: [{ ids: ["actual-work"], routine: marker.purpose || marker.silent && marker.platform ? 1 : 0, unknown: marker.purpose || marker.silent && marker.platform ? 3 : 4 }] };
    })),
  {
    name: "R5 S4-1 several neutral terminals and a forked, delayed chain cannot mask its negative terminal",
    initial: [actualWork()], beforeIds: ["actual-work"],
    append: [prodTool("orphan-req", at(10), "lost-start", { call: "call-1" }), prodTool("orphan-done", atS(10, 5), "orphan-req", { kind: "completed", call: "call-1" }),
      noCwd(prodTurn("completed", "neutral-a", atS(10, 30), "lost-a", "turn-a")), prodTurn("completed", "neutral-b", at(11), "lost-b", "turn-b"),
      prodTool("fork-req", at(20), "orphan-done", { call: "call-2" }), prodTool("fork-done", atS(20, 5), "fork-req", { kind: "completed", call: "call-2" }),
      prodTool("side-req", at(21), "orphan-done", { call: "call-3" }),
      prodTurn("completed", "late-silent", at(40), "fork-done", "turn-7", { platform: "cron", silent: true })],
    snapshots: [{ ids: ["actual-work", "neutral-b"], routine: 1, unknown: 6 }]
  },
  ...[0, 1].map((beyond): CausationCase => ({
    name: `R5 causal negative descendant two-hour bound, beyond=${beyond}ms`,
    initial: [prodTool("orphan-req", "2026-11-28T09:00:00.000Z", "lost-start", { call: "call-1" }),
      prodTool("orphan-done", "2026-11-28T09:00:05.000Z", "orphan-req", { kind: "completed", call: "call-1" }),
      noCwd(prodTurn("completed", "unrelated-neutral", "2026-11-28T09:30:00.000Z", "lost-other", "other-turn")),
      prodTurn("completed", "own-terminal", new Date(Date.parse("2026-11-28T11:00:00.000Z") + beyond).toISOString(), "orphan-done", "turn-7", { silent: true })],
    snapshots: [{ ids: beyond ? ["orphan-req"] : [], routine: 0, unknown: beyond ? 3 : 4 }]
  })),
  {
    name: "R5 positive causal neutral closing is not rewritten by an unrelated negative terminal in the same session",
    initial: [actualWork()], beforeIds: ["actual-work"],
    append: [prodTool("orphan-req", at(10), "lost-start", { call: "call-1" }), prodTool("orphan-done", atS(10, 5), "orphan-req", { kind: "completed", call: "call-1" }),
      prodTurn("completed", "unrelated-silent", at(11), "lost-other", "other-turn", { platform: "cron", silent: true }),
      prodTurn("completed", "own-neutral", at(12), "orphan-done", "turn-7")],
    snapshots: [{ ids: ["actual-work", "orphan-req"], routine: 1, unknown: 2 }]
  },
  {
    name: "R5 positive negative descendant in another native session is not proof for the orphan",
    initial: [actualWork()], beforeIds: ["actual-work"],
    append: [prodTool("orphan-req", at(10), "lost-start", { call: "call-1" }), prodTool("orphan-done", atS(10, 5), "orphan-req", { kind: "completed", call: "call-1" }),
      prodTurn("started", "child-start", at(11), "orphan-done", "child-turn", { platform: "cron" }, { session: "child-session", correlation: "child-correlation" }),
      prodTurn("completed", "child-end", at(12), "child-start", "child-turn", { platform: "cron", silent: true }, { session: "child-session", correlation: "child-correlation" })],
    snapshots: [{ ids: ["actual-work", "orphan-req"], routine: 2, unknown: 1 }]
  },
  // R5 Q4-1: the next cron turn reuses the native turn id at the old terminal's
  // coarse source instant and names that terminal as its cause. It cannot be
  // the earlier episode's run, so its later arrival resurrects nothing.
  ...([["cron", { platform: "cron" }], ["cron+NO_REPLY", { platform: "cron", silent: true }], ["NO_REPLY", { silent: true }]] as Array<[string, Marker]>)
    .flatMap(([label, marker]) => (["reused", "different"] as const).flatMap((id) => [0, 1].flatMap((offset) => [false, true].map((explicit): CausationCase => ({
      name: `R5 Q4-1 ${label} lost-start episode, next start ${id} turn at terminal +${offset}ms caused by it, tool turn ${explicit ? "decoded" : "production"}`,
      initial: [actualWork(), (() => { const e = prodTool("orphan-req", at(10), "lost-start", { turn: "turn-7", call: "call-1" }); if (explicit) e.data.turn_id = "turn-7"; return e; })(),
        prodTool("orphan-done", atS(10, 1), "orphan-req", { kind: "completed", turn: "turn-7", call: "call-1" }),
        prodTurn("completed", "cron-end", at(12), "orphan-done", "turn-7", marker)],
      beforeIds: ["actual-work"],
      append: [prodTurn("started", "next-start", atS(12, 0, offset), "cron-end", id === "reused" ? "turn-7" : "turn-8", marker)],
      // A NO_REPLY-only episode's next start carries no negative marker of its own: it is genuine work.
      snapshots: [{ ids: marker.platform ? ["actual-work"] : ["actual-work", "next-start"], routine: marker.silent && marker.platform ? 1 : 0, unknown: marker.silent ? 3 : 4 }]
    }))))),
  {
    name: "R5 Q4-1 genuine later turn reusing the native id neither resurrects the orphan nor inherits the old silent terminal",
    initial: [actualWork(), prodTool("orphan-req", at(10), "lost-start", { turn: "turn-7", call: "call-1" }),
      prodTool("orphan-done", atS(10, 1), "orphan-req", { kind: "completed", turn: "turn-7", call: "call-1" }),
      prodTurn("completed", "cron-end", at(12), "orphan-done", "turn-7", { platform: "cron", silent: true })],
    beforeIds: ["actual-work"],
    append: [prodTurn("started", "next-start", at(12), "cron-end", "turn-7"), prodTool("next-tool", at(13), "next-start", { turn: "turn-7", call: "call-2" }),
      prodTurn("completed", "next-end", at(14), "next-tool", "turn-7")],
    snapshots: [{ ids: ["actual-work", "next-start", "next-tool", "next-end"], routine: 1, unknown: 2 }]
  },
  ...([-1, 0] as const).map((offset): CausationCase => ({
    name: `R5 positive newer start that provably opened the closing terminal cuts it, start at terminal ${offset}ms`,
    initial: [actualWork()], beforeIds: ["actual-work"],
    append: [prodTool("first", at(10), "external-invocation", { turn: "turn-u" }),
      prodTurn("started", "cron-start", atS(12, 0, offset), "scheduler-tick", "turn-7", { platform: "cron" }),
      prodTurn("completed", "cron-end", at(12), "cron-start", "turn-7", { platform: "cron", silent: true })],
    snapshots: [{ ids: ["actual-work", "first"], routine: 2, unknown: 0 }]
  })),
  {
    name: "R5 same-instant start caused by the closing terminal does not cut it (no-turn orphan, no causal link)",
    initial: [actualWork()], beforeIds: ["actual-work"],
    append: [prodTool("first", at(10), "external-invocation", { turn: "turn-u" }),
      prodTurn("completed", "cron-end", at(12), "lost-start", "turn-7", { platform: "cron", silent: true }),
      prodTurn("started", "next-start", at(12), "cron-end", "turn-7", { platform: "cron" })],
    snapshots: [{ ids: ["actual-work"], routine: 1, unknown: 2 }]
  },
  ...(["producer", "correlation", "native", "turn"] as const).map((split): CausationCase => {
    const terminal = end("terminal", at(10), "same-turn", "absent-start", true);
    if (split === "producer") terminal.producer = "hermes-agent:other";
    if (split === "correlation") terminal.correlationid = "other-conversation";
    if (split === "native") terminal.data = { ...terminal.data, thread_id: "other-native", payload: { session_id: "other-native" } };
    if (split === "turn") terminal.data.turn_id = "other-turn";
    return { name: `positive partial-terminal scope isolation: ${split}`,
      initial: [tool("first", at(10), "external-invocation", { turn_id: "same-turn" }), terminal],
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
    const extra = payload?.extra as Record<string, unknown> | undefined;
    const text = (v: unknown) => typeof v === "string" ? v : undefined;
    // Same precedence as the store decoder; the tool turn id in payload.extra is
    // deliberately NOT read, exactly like production.
    const purpose = d.purpose ?? context?.reason ?? payload?.purpose ?? extra?.purpose;
    return { id: e.id, type: e.type, at: e.time, producer: e.producer, correlationId: e.correlationid, cli: e.actor?.cli,
      causationId: e.causationid ?? undefined, cwd: text(d.working_directory), projectId: text(context?.repo),
      invocationId: text(d.invocation_id), nativeSessionId: text(d.session_id ?? payload?.session_id ?? extra?.session_id),
      threadId: text(d.thread_id), turnId: text(d.turn_id), toolId: text(d.tool_use_id ?? d.tool_call_id),
      routine: purpose === "monitoring", workPurpose: purpose === "ticket-delegation",
      scheduled: (d.platform ?? payload?.platform ?? extra?.platform) === "cron", noReply: d.reply_text === "NO_REPLY" };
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

/**
 * DQ3-1 trigger 2 as a permanent regression: one store and one warm HOLOC-81
 * reader slide the clock across the three-day window start while a
 * production-shaped cron-only Hermes session (own session, chained causes,
 * payload.extra platform and tool turn id) crosses it. Its start is retained in
 * the store but leaves the window first. Nothing in that session is work at any
 * step. A scheduled ticket-delegation session inside the window keeps its
 * inherited work throughout, and a cache-expiring incremental append of a first
 * production tool counts from the step it arrives. Steps are clock-only expiry
 * except the append. `reverse` reverses ingestion inside each collection batch
 * (collection time stays monotonic with the cursor, as the store requires).
 */
export async function verifyCausationWindowSlide(runtime: typeof import("./project-activity.js"), Store: typeof import("./event-store.js").EventStore, threaded: boolean) {
  const T0 = Date.parse("2026-11-25T12:00:00Z"), WINDOW = 259_200_000, iso = (ms: number) => new Date(ms).toISOString();
  const cron = { session: "cron-session", correlation: "cron-correlation" }, sched = { session: "sched-session", correlation: "sched-correlation" };
  type Batch = { collected: number; events: Envelope[] };
  const batches: Batch[] = [{ collected: T0 + 1000, events: [prodTurn("started", "cron-start", iso(T0), "scheduler-tick", "cron-turn", { platform: "cron" }, cron)] }];
  let prev = "cron-start";
  for (let i = 1; i <= 4; i++) {
    const ms = T0 + i * 40_000, events = [prodTool(`cron-tool-${i}`, iso(ms), prev, { ...cron, turn: "cron-turn", call: `call-${i}` }),
      prodTool(`cron-done-${i}`, iso(ms + 5000), `cron-tool-${i}`, { ...cron, kind: "completed", turn: "cron-turn", call: `call-${i}` })];
    prev = `cron-done-${i}`;
    if (i === 4) events.push(prodTurn("completed", "cron-end", iso(T0 + 200_000), prev, "cron-turn", { platform: "cron" }, cron));
    batches.push({ collected: (i === 4 ? T0 + 200_000 : ms + 5000) + 1000, events });
  }
  // Legitimate scheduled work: an explicit ticket-delegation cron start, its tool and terminal.
  const S1 = T0 + 3_600_000, delegated = prodTurn("started", "sched-start", iso(S1), "scheduler-tick", "sched-turn", { platform: "cron", purpose: "ticket-delegation" }, sched);
  batches.push({ collected: S1 + 60_000, events: [delegated, prodTool("sched-tool", iso(S1 + 10_000), "sched-start", { ...sched, turn: "sched-turn" }),
    prodTurn("completed", "sched-end", iso(S1 + 20_000), "sched-tool", "sched-turn", { platform: "cron" }, sched)] });
  const scheduledWork = ["sched-start", "sched-tool", "sched-end"];
  for (const reverse of [false, true]) {
    const dir = await mkdtemp(join(tmpdir(), "holoc84-slide-"));
    const store = new Store(threaded ? join(dir, "events.sqlite3") : ":memory:");
    const work = runtime.storeWork(store, { thread: threaded, scratchBase: dir });
    const clock = { t: T0 + WINDOW - 60_000 };
    const app = Fastify();
    runtime.registerProjectActivityRoutes(app, runtime.createProjectActivity({
      projects: async () => ({ projects }), crank: async () => "[]", declaration: async () => ({ commit: "a".repeat(40) }),
      events: runtime.storeEvents(store), work, close: async () => { await work.close?.(); }, now: () => clock.t
    }));
    let sequence = 0;
    const ingest = ({ collected, events }: Batch) => (reverse ? [...events].reverse() : events).forEach((e) => {
      store.ingest({ stream: "PRIVATE_CAUSATION_SLIDE", sequence: ++sequence, subject: e.type, data: Buffer.from(JSON.stringify(e)) });
      store.db.prepare("UPDATE events SET collected_at=? WHERE event_id=?").run(iso(collected), e.id);
    });
    const get = async (url = "/api/modules/project-activity") => {
      const response = await app.inject({ method: "GET", url });
      assert.equal(response.statusCode, 200, response.body);
      return response.json();
    };
    try {
      batches.forEach(ingest);
      const times = new Map(batches.flatMap((b) => b.events).map((e) => [e.id, Date.parse(e.time)]));
      const collected = batches.flatMap((b) => b.events.map(() => b.collected));
      let expected = [...scheduledWork];
      for (let offset = -60; offset <= 300; offset += 20) {
        clock.t = T0 + WINDOW + offset * 1000; // window start = T0 + offset; clock-only expiry
        if (offset === 100) {
          const first = prodTool("first-tool", iso(clock.t - 30_000), "external-invocation", { session: "user-session", correlation: "user-correlation", turn: "user-turn" });
          ingest({ collected: clock.t - 29_000, events: [first] }); times.set(first.id, Date.parse(first.time)); expected = [...expected, first.id]; collected.push(clock.t - 29_000);
        }
        const label = `slide offset=${offset}s, reverse=${reverse}, thread=${threaded}`;
        const list = await get(), alpha = list.projects.find((p: { id: string }) => p.id === "alpha");
        const latest = new Date(Math.max(...expected.map((id) => times.get(id)!))).toISOString();
        assert.equal(list.coverage.capped, false, label);
        assert.equal(alpha?.lastWorkAt, latest, label);
        assert.equal(alpha?.work.facts, expected.length, `${label}: a cron-only session never becomes work`);
        // Rows (the cron start first) leave the warm index as collection crosses the window start.
        assert.equal(list.coverage.reader.heldRows, collected.filter((ms) => ms >= clock.t - WINDOW).length, label);
        for (const [window, span] of [["1h", 3_600_000], ["24h", 86_400_000], ["3d", WINDOW]] as const) {
          const t = await get(`/api/modules/project-activity/alpha/timeline?window=${window}`);
          const ids = expected.filter((id) => times.get(id)! >= clock.t - span).sort();
          assert.deepEqual(t.work.map((f: { id: string }) => f.id).sort(), ids, `${label}, ${window}`);
          assert.equal(t.buckets.reduce((n: number, b: { facts: number }) => n + b.facts, 0), ids.length, `${label}, ${window}`);
          assert.equal(t.lastWorkAt, latest, `${label}, ${window}`);
        }
      }
    } finally { await app.close(); store.close(); await rm(dir, { recursive: true, force: true }); }
  }
}
