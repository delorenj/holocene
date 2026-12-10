import {
  ResourceActions,
  RegisterPanel,
  useRegistryActions,
  type RegistryActions,
} from "./registry-forms";
import type { ReactNode } from "react";
import { formatDuration } from "../hub/ui";
import type { Board as BoardData, HubStatus, Row, boardFreshness } from "./board-model";
import {
  HOLDS_OFF,
  DepartedNotes,
  HoldControls,
  LeaseControl,
  WaiterControls,
  useHoldActions,
  type HoldState,
} from "./hold-actions";
import { holdKey, isEmulatorTarget, requestKey } from "./hold-model";
import { SignalsStrip } from "./signals-view";
import type { Strip } from "./signals-model";
const date = (value: string | null) =>
  value ? <time dateTime={value}>{value}</time> : null;
function relative(value: string, now: number, future = false) {
  const seconds = (Date.parse(value) - now) / 1000;
  if (!Number.isFinite(seconds)) return date(value);
  const duration = formatDuration(Math.abs(seconds));
  return (
    <time dateTime={value}>
      {future ? (seconds > 0 ? `in ${duration}` : `${duration} ago`) : duration}
    </time>
  );
}
// Who holds or waits: the holder as given, plus the run that owns a job (one repo can have several runs at once).
function claimant(r: Row) {
  const parts = [
    r.holder,
    r.repo ? (r.run ? `${r.repo} run ${r.run}` : r.repo) : null,
    r.job ? `job ${r.job}` : null,
  ].filter((part): part is string => !!part);
  return parts.length ? parts.join(" · ") : "unknown claimant";
}
const ended = (value: string | null, now: number) =>
  value !== null && Number.isFinite(Date.parse(value)) && Date.parse(value) <= now;
export function BoardPlaceholder({
  load,
}: {
  load: { status: "loading" | "ok" | "error"; error?: string };
}) {
  return (
    <div className="hub-placeholder">
      {load.status === "error"
        ? `Hub unavailable: ${load.error}`
        : "Loading deploy hub…"}
    </div>
  );
}
function Queue({
  rows,
  now,
  controls,
}: {
  rows: Row[];
  now: number;
  controls?: (row: Row) => ReactNode;
}) {
  return rows.length ? (
    <ul>
      {rows.map((r, i) => (
        <li key={i}>
          Position {r.position ?? "unknown"} ·{" "}
          {claimant(r)}
          {r.claimantKind ? ` (${r.claimantKind})` : ""}
          {r.why ? ` · ${r.why}` : ""}
          {r.since ? <> · since {relative(r.since, now)}</> : null}
          {r.eta
            ? ` · ETA ${r.eta.loMs === null ? "?" : formatDuration(r.eta.loMs / 1000)}–${r.eta.hiMs === null ? "?" : formatDuration(r.eta.hiMs / 1000)}${r.eta.lowData ? " (low data)" : ""}`
            : ""}
          {Object.entries(r.positions).map(
            ([lock, pos]) => ` · ${lock}: ${pos}`,
          )}
          {r.stale && " · stale ticket"}
          {controls?.(r)}
        </li>
      ))}
    </ul>
  ) : (
    <p>Queue empty</p>
  );
}
export function ResourceRow({
  row,
  now,
  actions,
  holdState,
}: {
  now: number;
  actions?: RegistryActions;
  /** Given, the row offers Lease and each Hold's and waiter's actions (Story 16.4). */
  holdState?: HoldState;
  row: BoardData[number]["resources"][number];
}) {
  const { resource, reachability, holds, queue, emulators, waiters } = row;
  const place = `resource:${resource.id}`;
  return (
    <article className="mdh-row">
      <h3>
        {resource.name}{" "}
        <span className="hub-tag">{resource.kind ?? "resource"}</span>{" "}
        {resource.deployTarget && (
          <span className="hub-tag is-cleared">deploy target</span>
        )}{" "}
        {resource.retiring && (
          <span className="hub-tag is-stuck">retiring</span>
        )}
      </h3>
      {resource.seeded && (
        <p>
          <span className="hub-tag">seeded</span> From devices.json: a hub
          release changes its name, identity and retirement.
        </p>
      )}
      {actions && <ResourceActions resource={resource} actions={actions} />}
      {holdState && resource.registered && !resource.retiring && (
        <LeaseControl
          state={holdState}
          target={resource.id}
          host={resource.host}
          emulator={isEmulatorTarget(resource.id, resource.kind)}
        />
      )}
      <p>
        Reachability: {reachability?.state ?? "unknown"}
        {reachability?.stale ? " (stale reading)" : ""}
        {reachability?.checkedAt && (
          <> · checked {relative(reachability.checkedAt, now)} ago</>
        )}
      </p>
      <h4>Holds</h4>
      {holds.length ? (
        <ul>
          {holds.map((h, i) => (
            <li key={i}>
              {h.kind ?? "reservation"}
              {/* A pooled Resource (the emulator slots) has one lock per member: name it so each Hold reads against its slot. */}
              {h.lock && h.lock !== resource.lock && ` on ${h.lock}`} ·{" "}
              {claimant(h)}
              {h.place !== null && ` · place ${h.place}`}
              {h.why ? ` · ${h.why}` : ""}
              {h.startedAt && <> · since {relative(h.startedAt, now)}</>}
              {h.expectedEnd && (
                <> · expected end {relative(h.expectedEnd, now, true)}</>
              )}
              {h.expiresAt && (
                <> · expires {relative(h.expiresAt, now, true)}</>
              )}
              {h.blocking && " · blocking"}
              {h.stale ? " · stale" : ended(h.expiresAt, now) && " · expired"}
              {holdState && (
                <HoldControls
                  state={holdState}
                  hold={h}
                  resourceId={resource.id}
                  place={place}
                  waiters={waiters}
                />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>No holds</p>
      )}
      {emulators.map((e, i) => (
        <p key={i}>
          Emulator {e.slot ?? ""} {e.profile ?? ""} {e.serial ?? ""}
        </p>
      ))}
      <h4>Queue</h4>
      <Queue
        rows={queue}
        now={now}
        controls={
          holdState &&
          ((w) => (
            <WaiterControls state={holdState} waiter={w} resourceId={resource.id} place={place} host={resource.host} />
          ))
        }
      />
      {holdState && <DepartedNotes state={holdState} place={place} shown={[...holds.map(holdKey), ...queue.map(requestKey)]} />}
    </article>
  );
}
export function PoolRow({
  row,
  now,
  host,
  holdState,
  leasable,
}: {
  row: BoardData[number]["pools"][number];
  now: number;
  host?: string;
  holdState?: HoldState;
  /** A Pool that is not also a registered Resource (the emulator gate is leased from its Resource row). */
  leasable?: boolean;
}) {
  return (
    <article className="mdh-row">
      <h3>
        {row.pool.name} <span className="hub-tag">pool</span>
      </h3>
      <p>
        {row.pool.kind} · members: {row.pool.members.join(", ") || "none"}
        {row.pool.gate ? ` · gate: ${row.pool.gate}` : ""}
      </p>
      {holdState && leasable && host && (
        <LeaseControl
          state={holdState}
          target={row.pool.name}
          host={host}
          emulator={isEmulatorTarget(row.pool.name, row.pool.kind)}
        />
      )}
      <Queue
        rows={row.queue}
        now={now}
        controls={
          holdState &&
          ((w) => (
            <WaiterControls state={holdState} waiter={w} resourceId={row.pool.name} place={`pool:${row.pool.name}`} host={host ?? ""} />
          ))
        }
      />
      {holdState && <DepartedNotes state={holdState} place={`pool:${row.pool.name}`} shown={row.queue.map(requestKey)} />}
    </article>
  );
}
export function HostSection({
  host,
  now,
  actions,
  holdState,
  resourceIds,
}: {
  host: BoardData[number];
  now: number;
  actions?: RegistryActions;
  holdState?: HoldState;
  /** Every registered Resource id: a Pool named like one is leased from that Resource's row. */
  resourceIds?: string[];
}) {
  const v = host.view;
  return (
    <section className="hub-panel mdh-host">
      <header>
        <h2>{host.key}</h2>
        <p>
          {v.kind === "own"
            ? "Hub host"
            : v.kind === "fresh"
              ? "Current"
              : v.kind === "no-view"
                ? "No view yet"
                : v.kind === "old"
                  ? `Last change ${v.approximate ? "about " : ""}${v.sinceAgeS === null ? "unknown" : formatDuration(v.sinceAgeS)} ago`
                  : `Unreachable${v.reason ? `: ${v.reason}` : ""}${v.markAgeS === null ? "" : ` since ${formatDuration(v.markAgeS)} ago`} · ${v.viewAgeS === null ? "no view yet" : `last change ${formatDuration(v.viewAgeS)} ago`}`}
        </p>
      </header>
      {host.resources.map((r, i) => (
        <ResourceRow
          key={r.resource.id}
          row={r}
          now={now}
          actions={actions}
          holdState={holdState}
        />
      ))}
      {host.pools.map((p, i) => (
        <PoolRow
          key={i}
          row={p}
          now={now}
          host={host.key}
          holdState={holdState}
          // A Pool only a waiter named (no `pools` entry, e.g. `match:kind=phone`) is not a Lease target the page can send.
          leasable={p.pool.kind !== null && !resourceIds?.includes(p.pool.name)}
        />
      ))}
    </section>
  );
}
export function Freshness({
  freshness,
}: {
  freshness: ReturnType<typeof boardFreshness>;
}) {
  return (
    <div className="hub-lede" role="status">
      {freshness.state === "down"
        ? "Hub API unreachable"
        : freshness.state === "live"
          ? "Live"
          : freshness.state === "connecting"
            ? "Connecting"
            : "Reconnecting"}
      {freshness.lastGoodAt && (
        <>
          {" "}
          · {freshness.state === "down" ? "Last good data" : "Board as of"}{" "}
          {date(freshness.lastGoodAt)}
          {freshness.lastGoodAgeSeconds !== null &&
            ` (${formatDuration(freshness.lastGoodAgeSeconds)} ago)`}
        </>
      )}
      {freshness.detail && ` · ${freshness.detail}`}
    </div>
  );
}
export function Board({
  board,
  freshness,
  now,
  strip,
  rev,
  status,
}: {
  board: BoardData;
  freshness: ReturnType<typeof boardFreshness>;
  now: number;
  strip?: Strip;
  /** The Registry revision; given, the board offers register, edit and retire (writes only while `freshness.writable`). */
  rev?: number;
  /** The parsed status the board was built from; given, the board offers the Hold actions and resolves lost answers from it. */
  status?: HubStatus;
}) {
  const registry = useRegistryActions({
    writable: freshness.writable,
    rev: rev ?? 0,
    now,
  });
  const actions = rev === undefined ? undefined : registry.actions;
  const holds = useHoldActions({
    enabled: status !== undefined,
    writable: freshness.writable,
    now,
    status: status ?? null,
  });
  const holdState = status === undefined ? undefined : holds;
  const resourceIds = status?.registry.resources.map((r) => r.id);
  return (
    <>
      <Freshness freshness={freshness} />
      {strip && <SignalsStrip strip={strip} />}
      {actions && registry.message && (
        <p className="hub-lede" role="status">
          {registry.message}
        </p>
      )}
      {actions && <RegisterPanel actions={actions} />}
      {holdState && !holdState.writable && <p className="hub-lede">{HOLDS_OFF}</p>}
      {board.map((host) => (
        <HostSection
          key={host.key}
          host={host}
          now={now}
          actions={actions}
          holdState={holdState}
          resourceIds={resourceIds}
        />
      ))}
    </>
  );
}
