"use client";

import { useState } from "react";
import { Glyph, InspSection, formatDuration, sinceSeconds } from "./ui";
import type { Agent, Run, Signal } from "./types";

// The Stop button on a running gateway turn (HOLOC-21). One click publishes one
// bloodbank.cmd.agent.invocation.cancel through holocene-api; the gateway that owns the
// turn answers with an event, and the row shows that answer on the next poll. Viewing and
// polling never publish.

/** After this long with no answer the row says so instead of "stopping…" forever. */
export const UNCONFIRMED_MS = 60_000;

// Clicks are remembered across panel switches (the inspector remounts on focus change).
const clicks = new Map<string, { at: number; error?: string }>();

export type StopView = { label: string; signal: Signal; canStop: boolean };

const REJECT_TEXT: Record<string, string> = {
  already_terminal: "it had already finished",
  unknown_invocation: "the gateway does not know this turn",
  unknown_target: "the agent did not match",
  other: "the gateway refused"
};

/** What a run row says, from the run's collected events plus a click this page made. */
export function stopView(run: Run, click: { at: number; error?: string } | undefined, now: number): StopView {
  if (run.stop?.state === "stopped") return { label: "Stopped by you", signal: "cleared", canStop: false };
  const live = run.state === "queued" || run.state === "running";
  // A rejection is final only for a finished run. On a run still live the gateway journals nothing for
  // unknown_invocation/unknown_target, so a retry (a click after the rejection) is a real second attempt.
  const rejected = run.stop?.state === "rejected" ? run.stop : null;
  if (rejected && !(live && click && !click.error && click.at > Date.parse(rejected.at))) {
    return { label: `Not stopped: ${REJECT_TEXT[rejected.reason] ?? REJECT_TEXT.other}`, signal: "stuck", canStop: live };
  }
  if (!live) {
    const word = run.state === "completed" ? "Finished" : run.state === "cancelled" ? "Stopped" : `Failed${run.error ? `: ${run.error}` : ""}`;
    return { label: click && !click.error ? `${word} before the stop landed` : word, signal: run.state === "failed" ? "broken" : "cleared", canStop: false };
  }
  if (click?.error) return { label: `Stop not sent: ${click.error}`, signal: "broken", canStop: true };
  if (click) {
    return now - click.at < UNCONFIRMED_MS
      ? { label: "Stopping…", signal: "working", canStop: false }
      : { label: "Unconfirmed: no answer from the gateway yet", signal: "stuck", canStop: true };
  }
  return { label: run.state === "queued" ? "Queued" : "Running", signal: "working", canStop: true };
}

export async function requestStop(run: Run): Promise<string | undefined> {
  try {
    const res = await fetch(`/api/modules/agents/invocations/${encodeURIComponent(run.invocationId)}/cancel`, { method: "POST" });
    if (res.status === 202) return undefined;
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return body.error ?? `${res.status} ${res.statusText}`;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

function RunRow({ run, now, who, onChanged }: { run: Run; now: number; who?: string; onChanged?: () => void }) {
  const [, rerender] = useState(0);
  const view = stopView(run, clicks.get(run.invocationId), now);
  const what = run.ticketKey ?? `turn ${run.invocationId.slice(0, 8)}`;
  const age = formatDuration(sinceSeconds(run.startedAt, now) ?? 0);
  const stop = async () => {
    if (!window.confirm(`Stop ${who ? `${who}'s ` : "this "}turn on ${what}?\n\nStops this agent turn. The ticket is not moved.`)) return;
    clicks.set(run.invocationId, { at: Date.now() });
    rerender((n) => n + 1);
    const error = await requestStop(run);
    if (error) clicks.set(run.invocationId, { at: Date.now(), error });
    rerender((n) => n + 1);
    onChanged?.();
  };
  return (
    <div className="hub-row is-plain hub-run">
      <Glyph signal={view.signal} size={8} title={run.state} />
      <span className="row-name">{who ? `${who} · ` : ""}{what}</span>
      <span className="row-meta">{view.label} · {age}{run.lane ? ` · ${run.lane}` : ""}</span>
      {view.canStop ? (
        <button type="button" className="hub-btn is-stop" onClick={stop} aria-label={`Stop ${what}`}>Stop</button>
      ) : null}
    </div>
  );
}

/** An agent's gateway turns, with a Stop on each one still running. */
export function RunsSection({ runs, now, onChanged }: { runs: Run[]; now: number; onChanged?: () => void }) {
  if (!runs.length) return null;
  const live = runs.filter((r) => r.state === "queued" || r.state === "running").length;
  return (
    <InspSection label="Gateway turns" aside={<span className="insp-count">{live ? `${live} running` : runs.length}</span>}>
      {runs.map((r) => <RunRow key={r.invocationId} run={r} now={now} onChanged={onChanged} />)}
      <span className="hub-note">Stop ends the agent's current turn. The ticket is not moved.</span>
    </InspSection>
  );
}

/** Every running gateway turn across the fleet, for the operator panel. */
export function FleetRunsSection({ agents, now, onChanged }: { agents: Agent[]; now: number; onChanged?: () => void }) {
  const rows = agents
    .flatMap((a) => (a.runs ?? []).filter((r) => r.state === "queued" || r.state === "running" || clicks.has(r.invocationId)).map((r) => ({ a, r })))
    .sort((x, y) => Date.parse(y.r.startedAt) - Date.parse(x.r.startedAt));
  if (!rows.length) return null;
  return (
    <InspSection label="Running turns" aside={<span className="insp-count">{rows.length}</span>}>
      {rows.map(({ a, r }) => <RunRow key={r.invocationId} run={r} now={now} who={a.name} onChanged={onChanged} />)}
    </InspSection>
  );
}
