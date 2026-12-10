"use client";
import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import type { HubStatus, Row } from "./board-model";
import { readModule } from "./board-read";
import {
  HOLD_BOUND_MS,
  cancelWrite,
  extendWrite,
  forceWrite,
  holdActions,
  holdKey,
  leaseBody,
  leaseKey,
  leaseStore,
  mintLeaseId,
  parseMinutes,
  releaseWrite,
  requestKey,
  reservationWrite,
  resolutionText,
  resolveHold,
  successLine,
  waiterActions,
  type HoldWrite,
  type PendingHold,
} from "./hold-model";
import { ProblemView } from "./registry-forms";
import { HOLD_PATHS, IDENTITY_URL, postWrite } from "./write-client";

export const HOLDS_OFF = "Hub API unreachable or stream not live: hold actions are off";

export type HoldNote =
  | { kind: "ok"; text: string }
  | { kind: "refused"; problem: Record<string, unknown> }
  | { kind: "unknown"; detail: string }
  | { kind: "resolved"; text: string };
export type HoldState = {
  writable: boolean;
  /** The holders the signed-in person's Leases are held as (the module's `ownHolders`); null until the identity read answers. */
  own: string[] | null;
  /** The hub's own host key: a take there can also be read back through `leases/<id>`, which never forwards. */
  ownHost: string | null;
  pending: Record<string, PendingHold>;
  notes: Record<string, HoldNote>;
  /** The row each action was taken from, so its outcome still shows once the frame has removed the Hold or request. */
  places: Record<string, string>;
  take: (input: { target: string; host: string; minutes: number; why: string; emulator: boolean }) => Promise<HoldNote | null>;
  act: (write: HoldWrite, place: string) => Promise<HoldNote | null>;
};

// Every id this page load sent: a fresh id is minted for every submit and none is ever sent twice (AD-65).
const sent = new Set<string>();

/** The board's Hold-write state: the identity read, every write with no known outcome yet (kept above the rows, so reopening a
 * form cannot re-enable it), each target's last outcome, and the board-side resolution of lost answers. */
export function useHoldActions(base: { enabled: boolean; writable: boolean; now: number; status: HubStatus | null }): HoldState {
  const { enabled, writable, now, status } = base;
  const [own, setOwn] = useState<string[] | null>(null);
  const [notes, setNotes] = useState<Record<string, HoldNote>>({});
  const [places, setPlaces] = useState<Record<string, string>>({});
  // A take whose outcome a reload left unresolved is pending again: the board and the bound decide it.
  const [pending, setPendingState] = useState<Record<string, PendingHold>>(() =>
    Object.fromEntries(
      Object.entries(leaseStore.load()).map(([id, entry]) => [
        leaseKey(entry.host, entry.target),
        { kind: "lease", leaseId: id, host: entry.host, at: entry.at, boundMs: entry.boundMs } satisfies PendingHold,
      ]),
    ),
  );
  const ownHost = status ? (Object.keys(status.hosts)[0] ?? null) : null;
  const alive = useRef(true);
  // Stamped with the board's clock, the same clock the bound is checked against.
  const clock = useRef(now);
  clock.current = now;
  // Targets whose write is being sent right now: a second click before the next render must not send a second write.
  const sending = useRef(new Set<string>());
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // Read once when the board mounts; never on a frame or a timer.
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    readModule(IDENTITY_URL, controller.signal)
      .then((body) => {
        const list = (body as { own?: unknown }).own;
        setOwn(Array.isArray(list) ? list.filter((h): h is string => typeof h === "string") : []);
      })
      .catch(() => {
        if (!controller.signal.aborted) setOwn([]);
      });
    return () => controller.abort();
  }, [enabled]);
  const setPending = (key: string, value: PendingHold | null) =>
    setPendingState((current) => {
      const next = { ...current };
      if (value) next[key] = value;
      else delete next[key];
      return next;
    });
  const setNote = (key: string, note: HoldNote) => setNotes((current) => ({ ...current, [key]: note }));
  // A lost answer resolves from the board (every frame, every tick) or from its bound passing; never by sending it again.
  useEffect(() => {
    for (const [key, entry] of Object.entries(pending)) {
      if (entry.inFlight) continue;
      const result = resolveHold(entry, status, now);
      // Expiry needs a live board: a bound that passed while the stream was down saw nothing, so it proves nothing.
      if (result === "waiting" || (result === "expired" && !writable)) continue;
      if (entry.kind === "lease" && entry.leaseId) leaseStore.forget(entry.leaseId);
      setNote(key, { kind: "resolved", text: resolutionText(entry, result) });
      setPendingState((current) => {
        if (current[key] !== entry) return current;
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  }, [pending, status, now, writable]);
  function settle(key: string, entry: PendingHold, outcome: Awaited<ReturnType<typeof postWrite>>, target: string): HoldNote {
    const note: HoldNote =
      outcome.kind === "ok"
        ? { kind: "ok", text: successLine(entry.kind, outcome.body, target) }
        : outcome.kind === "refused"
          ? { kind: "refused", problem: outcome.problem }
          : { kind: "unknown", detail: outcome.detail };
    setNote(key, note);
    setPending(key, outcome.kind === "unknown" ? { ...entry, inFlight: false } : null);
    return note;
  }
  async function take(input: { target: string; host: string; minutes: number; why: string; emulator: boolean }) {
    const key = leaseKey(input.host, input.target);
    if (!writable || pending[key] || sending.current.has(key)) return null;
    sending.current.add(key);
    // Minted before anything is sent, and kept in sessionStorage until the outcome is resolved.
    const id = mintLeaseId(input.emulator ? "e" : "l", (candidate) => sent.has(candidate) || leaseStore.has(candidate));
    sent.add(id);
    const boundMs = input.emulator ? HOLD_BOUND_MS.emulatorTake : HOLD_BOUND_MS.write;
    const entry: PendingHold = { kind: "lease", leaseId: id, host: input.host, at: clock.current, boundMs };
    leaseStore.remember(id, { target: input.target, host: input.host, at: entry.at, boundMs });
    setPending(key, { ...entry, inFlight: true });
    const outcome = await postWrite(HOLD_PATHS.lease, leaseBody({ id, target: input.target, minutes: input.minutes, why: input.why }));
    sending.current.delete(key);
    if (outcome.kind !== "unknown") leaseStore.forget(id);
    const note = settle(key, entry, outcome, input.target);
    // A take on the hub's own host can also be read back once; only a 200 naming the id settles it (a 404 proves nothing yet).
    if (outcome.kind === "unknown" && input.host === ownHost) {
      readModule(HOLD_PATHS.leaseRead(id), new AbortController().signal)
        .then((body) => {
          const lease = (body as { lease?: { lease_id?: unknown } }).lease;
          if (!alive.current || lease?.lease_id !== id) return;
          leaseStore.forget(id);
          setNote(key, { kind: "resolved", text: resolutionText(entry, "applied") });
          setPendingState((current) => {
            if (current[key]?.leaseId !== id) return current;
            const next = { ...current };
            delete next[key];
            return next;
          });
        })
        .catch(() => {});
    }
    return note;
  }
  async function act(write: HoldWrite, place: string) {
    if (!writable || pending[write.key] || sending.current.has(write.key)) return null;
    sending.current.add(write.key);
    setPlaces((current) => ({ ...current, [write.key]: place }));
    const entry: PendingHold = { ...write.pending, at: clock.current };
    setPending(write.key, { ...entry, inFlight: true });
    const outcome = await postWrite(write.path, write.body);
    sending.current.delete(write.key);
    return settle(write.key, entry, outcome, "");
  }
  return { writable, own, ownHost, pending, notes, places, take, act };
}

/** A write's state beside its control: in flight, unknown (and how the board will settle it), or the last outcome. */
export function HoldStatus({ state, id }: { state: HoldState; id: string }) {
  const entry = state.pending[id];
  const note = state.notes[id];
  if (entry?.inFlight) return <p className="mdh-hold-note">In progress: waiting for the hub's answer.</p>;
  if (entry)
    return (
      <div className="hub-error mdh-hold-note" role="alert">
        <p>
          In progress: the outcome is unknown, so the write may have applied.{note?.kind === "unknown" && note.detail ? ` ${note.detail}` : ""}
        </p>
        <p>
          {entry.kind === "lease"
            ? `Lease stays off until the board shows ${entry.leaseId} or ${Math.round((entry.boundMs + 30_000) / 1000)} s pass; it is never sent again.`
            : "The action stays off until the board shows the change or its bound passes; it is never sent again."}
        </p>
      </div>
    );
  if (!note) return null;
  if (note.kind === "refused") return <ProblemView problem={note.problem} />;
  return (
    <p className="mdh-hold-note" role="status">
      {note.kind === "unknown" ? `Outcome unknown: ${note.detail}` : note.text}
    </p>
  );
}

/** Asks for the required `why` before a force-release, a Reservation cancel or an override (UX-DR6); the hub still refuses an empty one. */
export function ConfirmDialog({
  title,
  confirmLabel,
  disabled,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  confirmLabel: string;
  disabled: boolean;
  onConfirm: (why: string) => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const [why, setWhy] = useState("");
  return (
    <form
      className="mdh-registry-form"
      role="dialog"
      aria-label={title}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (!disabled && why.trim()) onConfirm(why);
      }}
    >
      <h4>{title}</h4>
      {children}
      <div className="mdh-form-fields">
        <label>
          Why (required)
          <input name="why" value={why} onChange={(e) => setWhy(e.target.value)} />
        </label>
      </div>
      <div className="mdh-form-actions">
        <button className="hub-btn is-primary" type="submit" disabled={disabled || !why.trim()}>
          {confirmLabel}
        </button>
        <button className="hub-btn is-ghost" type="button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Lease a Resource or a Pool for yourself: no wait, `for_ms` 60 min by default, bound to its expiry (FR-26). */
export function LeaseControl({
  state,
  target,
  host,
  emulator,
}: {
  state: HoldState;
  target: string;
  host: string;
  emulator: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [minutes, setMinutes] = useState("60");
  const [why, setWhy] = useState("");
  const [error, setError] = useState("");
  const key = leaseKey(host, target);
  const blocked = !state.writable || !!state.pending[key];
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (blocked || !why.trim()) return;
    let value: number;
    try {
      value = parseMinutes(minutes);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    setError("");
    const note = await state.take({ target, host, minutes: value, why, emulator });
    if (note?.kind === "ok") setOpen(false);
  }
  return (
    <div className="mdh-hold-actions">
      <button className="hub-btn is-ghost" type="button" disabled={blocked} onClick={() => setOpen(true)}>
        Lease
      </button>
      {open && (
        <form className="mdh-registry-form" onSubmit={submit} aria-label={`Lease ${target}`}>
          <h4>
            Lease {target}
            {emulator ? " (an emulator boots; this can take minutes)" : ""}
          </h4>
          <div className="mdh-form-fields">
            <label>
              Minutes
              <input name="minutes" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
            </label>
            <label>
              Why (required)
              <input name="why" value={why} onChange={(e) => setWhy(e.target.value)} />
            </label>
          </div>
          {error && (
            <p className="hub-error" role="alert">
              {error}
            </p>
          )}
          <div className="mdh-form-actions">
            <button className="hub-btn is-primary" type="submit" disabled={blocked || !why.trim()}>
              Lease {target}
            </button>
            <button className="hub-btn is-ghost" type="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <HoldStatus state={state} id={key} />
    </div>
  );
}

function RunLink({ link, run }: { link: string | null; run: string | null }) {
  return link ? (
    <a className="mdh-run-link" href={link} target="_blank" rel="noreferrer">
      run {run}
    </a>
  ) : null;
}

/** The actions a Hold row offers (FR-11, UX-DR6, UX-DR11). */
export function HoldControls({
  state,
  hold,
  resourceId,
  place,
  waiters,
}: {
  state: HoldState;
  hold: Row;
  resourceId: string;
  /** The row this Hold sits in (see `DepartedNotes`). */
  place: string;
  waiters: number;
}) {
  const [mode, setMode] = useState<"extend" | "override" | "force" | "reservation" | null>(null);
  const [minutes, setMinutes] = useState("30");
  const [error, setError] = useState("");
  const action = holdActions(hold, state.own);
  if (action.kind === "job") return <RunLink link={action.link} run={hold.run} />;
  if (action.kind === "none" || action.kind === "loading") return null;
  const key = holdKey(hold);
  const blocked = !state.writable || !!state.pending[key];
  const run = async (write: HoldWrite) => {
    const note = await state.act(write, place);
    if (note?.kind === "ok") setMode(null);
  };
  const extendMinutes = () => {
    try {
      const value = parseMinutes(minutes);
      setError("");
      return value;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  };
  return (
    <div className="mdh-hold-actions">
      {action.kind === "own" && (
        <>
          <button className="hub-btn is-ghost" type="button" disabled={blocked} onClick={() => void run(releaseWrite(hold, resourceId))}>
            Release
          </button>
          <button className="hub-btn is-ghost" type="button" disabled={blocked} onClick={() => setMode("extend")}>
            Extend
          </button>
        </>
      )}
      {action.kind === "other" && (
        <button className="hub-btn is-ghost" type="button" disabled={blocked} onClick={() => setMode("force")}>
          Force-release…
        </button>
      )}
      {action.kind === "reservation" && (
        <button className="hub-btn is-ghost" type="button" disabled={blocked} onClick={() => setMode("reservation")}>
          Cancel reservation…
        </button>
      )}
      {(mode === "extend" || mode === "override") && action.kind === "own" && (
        <form
          className="mdh-registry-form"
          aria-label={`Extend ${hold.leaseId}`}
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            const value = extendMinutes();
            if (value !== null && !blocked) void run(extendWrite(hold, resourceId, value));
          }}
        >
          <h4>Extend {hold.leaseId}</h4>
          <div className="mdh-form-fields">
            <label>
              Minutes
              <input name="minutes" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
            </label>
          </div>
          {error && (
            <p className="hub-error" role="alert">
              {error}
            </p>
          )}
          <div className="mdh-form-actions">
            <button className="hub-btn is-primary" type="submit" disabled={blocked}>
              Extend
            </button>
            {waiters > 0 && (
              <button className="hub-btn is-ghost" type="button" disabled={blocked} onClick={() => setMode("override")}>
                Extend over waiters…
              </button>
            )}
            <button className="hub-btn is-ghost" type="button" onClick={() => setMode(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {mode === "override" && action.kind === "own" && waiters > 0 && (
        <ConfirmDialog
          title={`Extend ${hold.leaseId} over ${waiters} waiting`}
          confirmLabel="Extend over waiters"
          disabled={blocked}
          onClose={() => setMode("extend")}
          onConfirm={(why) => {
            const value = extendMinutes();
            if (value !== null) void run(extendWrite(hold, resourceId, value, why));
          }}
        >
          <p>{waiters === 1 ? "Someone waits" : `${waiters} wait`} for this Resource; the override skips that check only.</p>
        </ConfirmDialog>
      )}
      {mode === "force" && action.kind === "other" && (
        <ConfirmDialog
          title={`Force-release ${hold.leaseId} held by ${hold.holder ?? "unknown holder"}`}
          confirmLabel="Force-release"
          disabled={blocked}
          onClose={() => setMode(null)}
          onConfirm={(why) => void run(forceWrite(hold, resourceId, why))}
        />
      )}
      {mode === "reservation" && action.kind === "reservation" && (
        <ConfirmDialog
          title={`Cancel the Reservation ${hold.runKey} on ${hold.lock}`}
          confirmLabel="Cancel reservation"
          disabled={blocked}
          onClose={() => setMode(null)}
          onConfirm={(why) => void run(reservationWrite(hold, why))}
        />
      )}
      <HoldStatus state={state} id={key} />
    </div>
  );
}

/** A queued row: a Lease request can be cancelled; a deploy job's ticket links to its run. */
export function WaiterControls({
  state,
  waiter,
  resourceId,
  place,
  host,
}: {
  state: HoldState;
  waiter: Row;
  resourceId: string;
  place: string;
  /** The host the request waits on: the hub cancels only its own host's requests (`HUB_WRONG_HOST`), so a Mac request offers none. */
  host: string;
}) {
  const action = waiterActions(waiter);
  if (action.kind === "job") return <RunLink link={action.link} run={waiter.run} />;
  if (action.kind === "none" || host !== state.ownHost) return null;
  const key = requestKey(waiter);
  const blocked = !state.writable || !!state.pending[key];
  return (
    <span className="mdh-hold-actions">
      <button className="hub-btn is-ghost" type="button" disabled={blocked} onClick={() => void state.act(cancelWrite(waiter, resourceId), place)}>
        Cancel
      </button>
      <HoldStatus state={state} id={key} />
    </span>
  );
}

/**
 * Outcomes of actions taken from this row whose Hold or request the board no longer shows: a release, force-release or
 * cancel removes the very line its answer was shown on, so the answer moves down to the row.
 */
export function DepartedNotes({ state, place, shown }: { state: HoldState; place: string; shown: string[] }) {
  const keys = Object.entries(state.places)
    .filter(([key, at]) => at === place && !shown.includes(key) && (state.notes[key] || state.pending[key]))
    .map(([key]) => key);
  if (keys.length === 0) return null;
  return (
    <div className="mdh-hold-actions">
      {keys.map((key) => (
        <HoldStatus key={key} state={state} id={key} />
      ))}
    </div>
  );
}
