import {
  ResourceActions,
  RegisterPanel,
  useRegistryActions,
  type RegistryActions,
} from "./registry-forms";
import { formatDuration } from "../hub/ui";
import type { Board as BoardData, Row, boardFreshness } from "./board-model";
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
function Queue({ rows, now }: { rows: Row[]; now: number }) {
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
}: {
  now: number;
  actions?: RegistryActions;
  row: BoardData[number]["resources"][number];
}) {
  const { resource, reachability, holds, queue, emulators } = row;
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
      <Queue rows={queue} now={now} />
    </article>
  );
}
export function PoolRow({
  row,
  now,
}: {
  row: BoardData[number]["pools"][number];
  now: number;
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
      <Queue rows={row.queue} now={now} />
    </article>
  );
}
export function HostSection({
  host,
  now,
  actions,
}: {
  host: BoardData[number];
  now: number;
  actions?: RegistryActions;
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
        <ResourceRow key={r.resource.id} row={r} now={now} actions={actions} />
      ))}
      {host.pools.map((p, i) => (
        <PoolRow key={i} row={p} now={now} />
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
}: {
  board: BoardData;
  freshness: ReturnType<typeof boardFreshness>;
  now: number;
  strip?: Strip;
  /** The Registry revision; given, the board offers register, edit and retire (writes only while `freshness.writable`). */
  rev?: number;
}) {
  const registry = useRegistryActions({
    writable: freshness.writable,
    rev: rev ?? 0,
    now,
  });
  const actions = rev === undefined ? undefined : registry.actions;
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
      {board.map((host) => (
        <HostSection key={host.key} host={host} now={now} actions={actions} />
      ))}
    </>
  );
}
