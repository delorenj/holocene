import { formatDuration } from "../hub/ui";
import type { Strip } from "./signals-model";

const time = (label: string, value: string | null) => value !== null ? <> · {label} <time dateTime={value}>{value}</time></> : null;
const reading = (age: number | null) => age === null ? "no reading time" : `reading ${formatDuration(age)} ago`;
const parts = (...values: (string | null)[]) => values.filter(v => v !== null && v !== "").join(" · ");
const field = (label: string, value: string | null) => value ? `${label} ${value}` : null;
export function SignalsStrip({ strip }: { strip: Strip }) {
  if (strip.state === "predates") return <section className="hub-panel mdh-signals"><h2>Signals</h2><p>Hub predates signals.</p></section>;
  const { counts } = strip;
  const total = Object.values(counts).reduce((a, b) => a + b, strip.notDue);
  return <section className="hub-panel mdh-signals" aria-label="Signals">
    <h2>Signals</h2>
    {!total && !strip.other.length ? <p>No signals.</p> : <>
      <p>Starving {counts.starving} · Pending {counts.pending} · Away {counts.away} · Retire {counts.retire} · Other {counts.other}{strip.notDue > 0 && ` · ${strip.notDue} listed, not yet due`}</p>
      {strip.starving.length > 0 && <div><h3>Starving</h3><ul>{strip.starving.map((s, i) => <li key={i}><strong>{s.name}</strong> <span className={`hub-tag ${s.flagged ? "is-broken" : ""}`}>{s.flagged ? "starving" : "waiting"}</span> · {parts(field("host", s.host), field("pool", s.pool), field("lock", s.lock), field("lease", s.leaseId), field("request", s.request), field("claimant", s.claimant.kind), field("holder", s.claimant.holder), field("repo", s.claimant.repo), field("run", s.claimant.run))}{time("since", s.since)}{time("starving at", s.starvingAt)}</li>)}</ul></div>}
      {strip.pending.length > 0 && <div><h3>Pending</h3><ul>{strip.pending.map((s, i) => <li key={i}><strong>{s.name}</strong> <span className="hub-tag is-working">pending</span> · {parts(field("host", s.host), field("event", s.eventId), field("lock", s.lock), field("repo", s.repo), field("run", s.run), field("job", s.job))}{time("at", s.at)}{s.holds?.length ? <ul>{[...s.holds.filter(h => h.role === "holder"), ...s.holds.filter(h => h.role !== "holder")].map((h, j) => <li key={j}>{parts(h.role, h.place !== null ? `#${h.place}` : null, h.kind, h.holder, h.leaseId, h.why)}{time("since", h.since)}{time("until", h.until)}</li>)}</ul> : <span> · {s.blockedBy ? `blocked by ${s.blockedBy}` : "blocking Holds are not named"}</span>}{s.holdsMore !== null && s.holdsMore > 0 && <span> · +{s.holdsMore} more</span>}</li>)}</ul></div>}
      {strip.away.length > 0 && <div><h3>Away</h3><ul>{strip.away.map((s, i) => <li key={i}><strong>{s.name}</strong> <span className={`hub-tag ${s.flagged ? "is-stuck" : ""}`}>{s.flagged ? "away" : "watching"}</span> · {parts(s.host, s.state)} · {reading(s.viewAgeS)}{time("view at", s.viewAt)}{time("since", s.since)}{time("flag at", s.flagAt)}</li>)}</ul></div>}
      {strip.retire.length > 0 && <div><h3>Retire</h3><ul>{strip.retire.map((s, i) => <li key={i}><strong>{s.name}</strong> <span className={`hub-tag ${s.flagged ? "is-stuck" : ""}`}>{s.flagged ? "retire suggestion" : "watching"}</span> · {s.host} · {reading(s.viewAgeS)}{time("view at", s.viewAt)}{time("absent since", s.absentSince)}{time("suggest at", s.suggestAt)}</li>)}</ul></div>}
      {strip.other.map((group, i) => <div key={i}><h3>{group.name}</h3><ul>{group.entries.map((entry, j) => <li key={j}>{JSON.stringify(entry) ?? String(entry)}</li>)}</ul></div>)}
    </>}
  </section>;
}
