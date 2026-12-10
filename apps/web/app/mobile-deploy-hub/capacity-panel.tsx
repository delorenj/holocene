"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { readModule } from "./board-read";
import {
  DEFAULT_WINDOW,
  EXCLUDED_KEYS,
  SAMPLE_KEYS,
  UTIL_CLASSES,
  WINDOWS,
  bucketLabel,
  createWindowReads,
  figureRows,
  flagLabel,
  headline,
  isKnownFlag,
  modelLine,
  noFlexibleDemand,
  duration,
  pct,
  pinnedByMember,
  pinnedLine,
  qualifiers,
  wait,
  type Bucket,
  type Capacity,
  type CapacityTarget,
  type Coverage,
  type Half,
  type Pending,
  type Starved,
  type UtilRow,
  type Utilisation,
} from "./capacity-model";

const at = (value: string | null, fallback = "n/a") => (value ? <time dateTime={value}>{value}</time> : fallback);
const parts = (...values: (string | null | undefined)[]) => values.filter((v): v is string => !!v).join(" · ");

function CoverageNote({ value }: { value: Coverage }) {
  if (!value.partial) return null;
  return (
    <p className="mdh-capacity-note">
      Partial: a peer's log may not cover the window.
      {value.syncedThrough.map(([host, through]) => (
        <span key={host}> {host} synced through {at(through, "never")}.</span>
      ))}
    </p>
  );
}

function WaitChart({ series, bucketMs, note }: { series: Bucket[]; bucketMs: number | null; note: string }) {
  const W = 24;
  const H = 100;
  const max = Math.max(1, ...series.flatMap((b) => [b.waitMeanMs ?? 0, b.waitP95Ms ?? 0]));
  const y = (ms: number) => H - (ms / max) * (H - 10);
  return (
    <figure className="mdh-capacity-chart">
      <figcaption>
        {`Wait history, buckets of ${bucketLabel(bucketMs)} (bar: measured mean wait; tick: p95; dot: a starved entry)`}
        {series.length > 0 && <> · {at(series[0].start)} to {at(series[series.length - 1].start)} · top of scale {wait(max)}</>}
        {` · ${note}`}
      </figcaption>
      {series.length ? (
        <svg
          role="img"
          aria-label={`Measured wait per bucket of ${bucketLabel(bucketMs)}, ${series.length} buckets, highest p95 ${wait(max)}`}
          viewBox={`0 0 ${series.length * W} ${H + 2}`}
          preserveAspectRatio="none"
        >
          {series.map((b, i) => (
            <g key={i}>
              <title>{`${b.start ?? "unknown start"}: ${b.arrivals ?? "n/a"} arrivals, mean ${wait(b.waitMeanMs)}, p95 ${wait(b.waitP95Ms)}, ${b.starved ?? 0} starved`}</title>
              {b.waitMeanMs !== null && <rect className="mdh-capacity-bar" x={i * W + 3} y={y(b.waitMeanMs)} width={W - 6} height={H - y(b.waitMeanMs)} />}
              {b.waitP95Ms !== null && <line className="mdh-capacity-p95" x1={i * W + 1} x2={i * W + W - 1} y1={y(b.waitP95Ms)} y2={y(b.waitP95Ms)} />}
              {(b.starved ?? 0) > 0 && <circle className="mdh-capacity-starved" cx={i * W + W / 2} cy={5} r={3} />}
            </g>
          ))}
          <line className="mdh-capacity-axis" x1={0} x2={series.length * W} y1={H} y2={H} />
        </svg>
      ) : (
        <p>No buckets in the window.</p>
      )}
      {series.length > 0 && (
        <details>
          <summary>Bucket values</summary>
          <table className="mdh-capacity-util">
            <thead>
              <tr>
                <th scope="col">Bucket start</th>
                <th scope="col">Arrivals</th>
                <th scope="col">Mean wait</th>
                <th scope="col">p95 wait</th>
                <th scope="col">Starved</th>
              </tr>
            </thead>
            <tbody>
              {series.map((b, i) => (
                <tr key={i}>
                  <th scope="row">{at(b.start)}</th>
                  <td>{b.arrivals ?? "n/a"}</td>
                  <td>{wait(b.waitMeanMs)}</td>
                  <td>{wait(b.waitP95Ms)}</td>
                  <td>{b.starved ?? "n/a"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </figure>
  );
}

function StarvedList({ rows }: { rows: Starved[] }) {
  return (
    <>
      <h4>Starved</h4>
      {rows.length ? (
        <ul>
          {rows.map((s, i) => (
            <li key={i}>
              {parts(s.claimant.holder ?? "unknown claimant", s.claimant.kind, s.claimant.repo && (s.claimant.run ? `${s.claimant.repo} run ${s.claimant.run}` : s.claimant.repo), s.resource && `resource ${s.resource}`, s.pool && `pool ${s.pool}`, s.lock && `lock ${s.lock}`, s.leaseId && `lease ${s.leaseId}`, s.request && s.request !== s.leaseId ? `request ${s.request}` : null, s.host)}
              {" · since "}{at(s.since)}{" · starving at "}{at(s.starvingAt)}{" · "}
              {s.endedAt ? <>ended {at(s.endedAt)}</> : "still waiting"}
            </li>
          ))}
        </ul>
      ) : (
        <p>None in the window.</p>
      )}
    </>
  );
}

function PendingList({ rows }: { rows: Pending[] }) {
  return (
    <>
      <h4>Pending</h4>
      {rows.length ? (
        <ul>
          {rows.map((p, i) => (
            <li key={i}>
              {parts(p.repo, p.run && `run ${p.run}`, p.job && `job ${p.job}`, p.lock && `lock ${p.lock}`, p.host)}
              {" · at "}{at(p.at)}{" · "}
              {p.closedAt ? <>closed {at(p.closedAt)}</> : "open"}
              {" · "}
              {p.holds?.length
                ? `blocked by ${p.holds.map((h) => parts(h.role, h.kind, h.holder, h.leaseId, h.why)).join("; ")}${p.holdsMore > 0 ? ` (+${p.holdsMore} more)` : ""}`
                : p.blockedBy
                  ? `blocked by ${p.blockedBy}`
                  : "blocking Holds not named"}
            </li>
          ))}
        </ul>
      ) : (
        <p>None in the window.</p>
      )}
    </>
  );
}

export function CapacityTargetView({ target: t, all = [] }: { target: CapacityTarget; all?: CapacityTarget[] }) {
  const flexibleNone = noFlexibleDemand(t);
  const q = qualifiers(t);
  const byMember = pinnedByMember(t, all);
  return (
    <section className="mdh-capacity-target" aria-label={`${t.kind} ${t.id}`}>
      <h3>
        {t.id} <span className="hub-tag">{t.kind}</span>
      </h3>
      <p>{parts(t.host ? `host ${t.host}` : "no host", `members ${t.members.join(", ") || "none"}`, `c=${t.c ?? "n/a"}`)}</p>
      <p className={`mdh-capacity-headline${flexibleNone ? " is-none" : ""}`}>
        {headline(t)} <span className="mdh-capacity-qual">({q})</span>
      </p>
      <p>
        {pinnedLine(t)}
        {byMember.length > 0 && ` By member, from each one's own estimate below: ${byMember.map((b) => `${b.id} ${b.pinned ?? "n/a"} of ${b.arrivals ?? "n/a"} arrivals pinned`).join(" · ")}.`}
      </p>
      <p className="mdh-capacity-flags">
        Flags:{" "}
        {t.flags.length
          ? t.flags.map((f) => (
              <span key={f} className={`hub-tag${isKnownFlag(f) ? (f === "partial" || f === "transient" ? "" : " is-stuck") : " is-broken"}`} title={f}>
                {flagLabel(f)}
              </span>
            ))
          : "none"}
      </p>
      <table className="mdh-capacity-figures">
        <thead>
          <tr>
            <th scope="col">Figure</th>
            <th scope="col">Value</th>
            <th scope="col">Data</th>
          </tr>
        </thead>
        <tbody>
          {figureRows(t).map((r) => (
            <tr key={r.label}>
              <th scope="row">{r.label}</th>
              <td>{r.value}</td>
              <td>{r.qualifiers}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        {modelLine(t)} <span className="mdh-capacity-qual">({q})</span>
      </p>
      <p>
        Sample: {SAMPLE_KEYS.map((k) => `${k} ${t.sample[k] ?? "n/a"}`).join(" · ")} · excluded{" "}
        {EXCLUDED_KEYS.map((k) => `${k.replace("_", " ")} ${t.excluded[k] ?? "n/a"}`).join(" · ")}
      </p>
      <p>
        Method: {parts(t.method.name ?? "unnamed", `warm-up ${t.method.warmupH ?? "n/a"} h`, `${t.method.traces ?? "n/a"} traces`, `${t.method.scenarios ?? "n/a"} scenarios`)}
      </p>
      {t.method.notes && <p className="mdh-capacity-notes">{t.method.notes}</p>}
      <WaitChart series={t.series} bucketMs={t.bucketMs} note={q} />
      <StarvedList rows={t.starved} />
      <PendingList rows={t.pending} />
    </section>
  );
}

const share = (row: UtilRow, key: (typeof UTIL_CLASSES)[number][0]) =>
  `${pct(row.shares[key])} (${duration(row.ms[key])})`;
export function UtilisationView({ value }: { value: Utilisation }) {
  return (
    <>
      <p>
        Window {at(value.from)} to {at(value.to)} · the hub answered at {at(value.checkedAt, "an unknown time")}
      </p>
      <CoverageNote value={value} />
      {value.resources.length ? (
        <table className="mdh-capacity-util">
          <thead>
            <tr>
              <th scope="col">Resource</th>
              {UTIL_CLASSES.map(([key, label]) => (
                <th key={key} scope="col">{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {value.resources.flatMap((r) => [r, ...r.slots].map((row, i) => (
              <tr key={`${r.id}:${i}`}>
                <th scope="row">{i === 0 ? parts(row.label, row.kind, row.host) : `${r.label} ${row.label}`}</th>
                {UTIL_CLASSES.map(([key]) => (
                  <td key={key}>{share(row, key)}</td>
                ))}
              </tr>
            )))}
          </tbody>
        </table>
      ) : (
        <p>No Resources in the window.</p>
      )}
    </>
  );
}

/** A stale copy's age ("1m 30s"); the module serves whole seconds. */
const ageText = (seconds: number) => (seconds < 60 ? `${Math.max(0, Math.round(seconds))}s` : duration(seconds * 1000));
function StaleNote({ half }: { half: Extract<Half<unknown>, { state: "ok" }> }) {
  if (!half.source?.down) return null;
  return (
    <p className="mdh-capacity-note" role="status">
      {`Stale copy from ${half.source.ageSeconds === undefined ? "an unknown time" : ageText(half.source.ageSeconds)} ago${half.source.detail ? `: ${half.source.detail}` : ""}`}
    </p>
  );
}

function HalfView<T>({ half, name, route, render }: { half: Half<T>; name: string; route: string; render: (value: T) => ReactNode }) {
  switch (half.state) {
    case "idle":
      return null;
    case "loading":
      return <p>Reading {name}…</p>;
    case "error":
      return <p className="hub-error" role="alert">{`${name}: ${half.error}`}</p>;
    case "predates":
      return <p>{`The hub predates the ${name} (no ${route} route).`}</p>;
    default:
      return (
        <>
          <StaleNote half={half} />
          {render(half.value)}
        </>
      );
  }
}

function CapacityView({ value }: { value: Capacity }) {
  return (
    <>
      <p>
        Window {at(value.from)} to {at(value.to)} · the hub answered at {at(value.checkedAt, "an unknown time")}
      </p>
      <CoverageNote value={value} />
      {value.targets.length ? value.targets.map((t) => <CapacityTargetView key={`${t.kind}:${t.id}`} target={t} all={value.targets} />) : <p>No Pool or Resource to estimate.</p>}
    </>
  );
}

/**
 * Story 16.5 (FR-27, UJ-4): utilisation, wait history and the Capacity Estimate over 1, 7, 14 or 30 days. It reads only from
 * the three handlers below (open, window change, Refresh), never from an effect or a frame (AD-61), and holds no board state.
 */
export function CapacityPanel({ fetchImpl }: { fetchImpl?: typeof fetch }) {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState<number>(DEFAULT_WINDOW);
  const [capacity, setCapacity] = useState<Half<Capacity>>({ state: "idle" });
  const [utilisation, setUtilisation] = useState<Half<Utilisation>>({ state: "idle" });
  const reads = useRef<ReturnType<typeof createWindowReads> | null>(null);
  reads.current ??= createWindowReads({
    read: (url, signal) => readModule(url, signal, fetchImpl),
    onCapacity: setCapacity,
    onUtilisation: setUtilisation,
  });
  useEffect(() => () => reads.current?.close(), []);
  const toggle = () => {
    if (open) reads.current!.close();
    else reads.current!.open(days);
    setOpen(!open);
  };
  const choose = (value: number) => {
    setDays(value);
    reads.current!.setWindow(value);
  };
  return (
    <section className="hub-panel mdh-capacity" aria-label="History and capacity">
      <div className="mdh-capacity-head">
        <button className="hub-btn" type="button" aria-expanded={open} onClick={toggle}>
          History and capacity
        </button>
        {open && (
          <>
            <label>
              Window{" "}
              <select value={days} onChange={(e) => choose(Number(e.target.value))}>
                {WINDOWS.map((d) => (
                  <option key={d} value={d}>
                    {d} {d === 1 ? "day" : "days"}
                  </option>
                ))}
              </select>
            </label>
            <button className="hub-btn is-ghost" type="button" onClick={() => reads.current!.refresh()}>
              Refresh
            </button>
          </>
        )}
      </div>
      {open && (
        <div className="mdh-capacity-body">
          <h2>Capacity estimate</h2>
          <HalfView half={capacity} name="capacity estimate" route="/capacity" render={(value) => <CapacityView value={value} />} />
          <h2>Utilisation</h2>
          <HalfView half={utilisation} name="utilisation history" route="/utilisation" render={(value) => <UtilisationView value={value} />} />
        </div>
      )}
    </section>
  );
}
