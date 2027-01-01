"use client";

import { useEffect, useState } from "react";
import { Brand, ThemeToggle, usePoll, useTheme } from "../hub/hub-app";
import { HubShell } from "../hub/hub-shell";
import { Glyph, SourceStrip, formatDuration, sinceSeconds } from "../hub/ui";
import {
  STATE_LABEL,
  capacityLabel,
  deployTargetLabel,
  deviceView,
  formOf,
  iosLaneNote,
  leaseOf,
  ownershipLabel,
  sourceViews,
  stateSignal,
  type DeviceView,
  type FarmResource,
  type FarmSnapshot,
  type MobilePayload
} from "./mobile-model";
import { AddDevice } from "../mobile-deploy-hub/add-device";

// The Mobile tab (HOLOC-25): the registered device farm as the hub observes it, with Add device
// (HOLOC-111) above it. Viewing or refreshing starts no device operation; only Register sends a
// command. Every state derives from hub observations and claims; anything stale, missing or
// other-host degrades to Unknown rather than disappearing.

const POLL_MS = 15_000;

const ms = (iso?: string | null) => (iso ? Date.parse(iso) : NaN);
const valid = (iso?: string | null): iso is string => Number.isFinite(ms(iso));
const STAMP = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
const stamp = (iso: string) => STAMP.format(ms(iso));

/** Drawn device silhouettes (SVG shapes, never emoji), in the Ledger line style. */
function Silhouette({ form }: { form: "phone" | "tablet" | "emulator" }) {
  const common = { width: 44, height: 60, viewBox: "0 0 44 60", fill: "none", stroke: "currentColor", strokeWidth: 2, "aria-hidden": true as const };
  if (form === "tablet")
    return (
      <svg {...common} viewBox="0 0 44 60">
        <rect x="5" y="6" width="34" height="48" rx="3" />
        <line x1="19" y1="49" x2="25" y2="49" />
      </svg>
    );
  if (form === "emulator")
    return (
      <svg {...common} viewBox="0 0 44 60">
        <rect x="4" y="8" width="36" height="26" rx="2" />
        <line x1="22" y1="34" x2="22" y2="44" />
        <line x1="12" y1="48" x2="32" y2="48" />
        <circle cx="22" cy="21" r="6" />
      </svg>
    );
  return (
    <svg {...common} viewBox="0 0 44 60">
      <rect x="11" y="4" width="22" height="52" rx="4" />
      <line x1="18" y1="9" x2="26" y2="9" />
      <line x1="20" y1="51" x2="24" y2="51" />
    </svg>
  );
}

function StateChip({ view }: { view: DeviceView }) {
  return (
    <span className={`mf-state is-${view.state}`}>
      <Glyph signal={stateSignal(view.state)} size={10} />
      {STATE_LABEL[view.state]}
    </span>
  );
}

function Observation({ r, now }: { r: FarmResource; now: number }) {
  const obs = r.availability.observation;
  if (!obs.observed_at) return <span className="mf-obs is-none">never observed{obs.source ? ` via ${obs.source}` : ""}</span>;
  const age = sinceSeconds(obs.observed_at, now);
  return (
    <span className={`mf-obs${obs.stale ? " is-stale" : ""}`}>
      {obs.stale ? "stale · " : ""}observed {age !== undefined ? `${formatDuration(age)} ago` : stamp(obs.observed_at)}
      {obs.source ? ` via ${obs.source}` : ""}
    </span>
  );
}

function DeviceCard({ r, snap, now }: { r: FarmResource; snap: FarmSnapshot; now: number }) {
  const view = deviceView(r, snap.claims);
  const lane = iosLaneNote(r);
  const deployFlag = deployTargetLabel(r);
  const form = r.kind === "emulator-pool" ? "emulator" : formOf(r);
  const age = valid(view.leaseExpiresAt) ? Math.round((ms(view.leaseExpiresAt) - now) / 1000) : undefined;
  return (
    <article className={`mf-card is-${view.state}${r.retiredAt ? " is-retired" : ""}`} data-device-id={r.id}>
      <div className={`mf-figure sig-text-${stateSignal(view.state)}`}>
        <Silhouette form={form} />
      </div>
      <div className="mf-card-body">
        <div className="mf-card-head">
          <h3 className="mf-name">{r.name}</h3>
          <StateChip view={view} />
        </div>
        <p className="mf-id">
          {[r.kind === "ios-lane" ? "iOS lane" : form === "tablet" ? "tablet" : form, r.model, `host ${r.host}`].filter(Boolean).join(" · ")}
        </p>
        {lane ? <p className="mf-note is-lane">{lane}</p> : null}
        {view.note ? <p className="mf-note">{view.note}</p> : null}
        {view.state === "in-use" ? (
          <p className="mf-holder">
            {view.holder ?? "holder unknown"}
            {view.why ? ` · ${view.why}` : ""}
            {view.leaseExpiresAt ? ` · lease ${age !== undefined && age > 0 ? `expires in ${formatDuration(age)}` : "expired"}` : view.holder ? " · lease expiry unknown" : ""}
          </p>
        ) : null}
        <Observation r={r} now={now} />
        <div className="mf-flags">
          {r.dedicatedQa ? <span className="mf-flag">dedicated QA</span> : null}
          {deployFlag ? <span className="mf-flag">{deployFlag}</span> : null}
          {r.retiredAt ? <span className="mf-flag is-retired">retired</span> : null}
          {r.seedMissing ? <span className="mf-flag">seed missing</span> : null}
          {r.host !== "linux" && !lane ? <span className="mf-flag">other host — declaration only</span> : null}
        </div>
      </div>
    </article>
  );
}

function EmulatorSection({ snap, now }: { snap: FarmSnapshot; now: number }) {
  const emu = snap.emulator;
  const profiles = Object.entries(emu.profiles);
  return (
    <section className="mf-section" aria-label="Emulator pool">
      <h2 className="mf-heading">Emulator pool</h2>
      <p className="mf-capacity">{capacityLabel(emu.capacity)}</p>
      <div className="mf-emu-grid">
        <div className="mf-emu-block">
          <h3 className="mf-subhead">Declared profiles</h3>
          {profiles.length ? (
            <ul className="mf-emu-list">
              {profiles.map(([name, p]) => (
                <li key={name} className="mf-emu-row">
                  <span className="mf-figure is-small"><Silhouette form="emulator" /></span>
                  <span>
                    <span className="mf-emu-name">{name}</span>
                    <span className="mf-emu-detail">
                      {[
                        p.api !== undefined ? `API ${p.api}` : undefined,
                        p.abi,
                        p.width !== undefined && p.height !== undefined ? `${p.width}×${p.height}` : undefined,
                        p.tag
                      ].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mf-empty">No profiles declared.</p>
          )}
          <p className="mf-note">Profile declarations are not running instances.</p>
        </div>
        <div className="mf-emu-block">
          <h3 className="mf-subhead">Running processes</h3>
          {emu.running.length ? (
            <ul className="mf-emu-list">
              {emu.running.map((r, i) => (
                <li key={`${r.pid ?? i}`} className="mf-emu-row">
                  <span className="mf-figure is-small"><Silhouette form="emulator" /></span>
                  <span>
                    <span className="mf-emu-name">{r.avd ?? "unknown AVD"}</span>
                    <span className="mf-emu-detail">
                      {ownershipLabel(r.managed)}
                      {r.pid !== null ? ` · pid ${r.pid}` : " · pid unknown"}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mf-empty">No emulator processes observed.</p>
          )}
        </div>
        <div className="mf-emu-block">
          <h3 className="mf-subhead">Hub-managed leases</h3>
          {emu.managed.length ? (
            <ul className="mf-emu-list">
              {emu.managed.map((m, i) => (
                <li key={m.lease_id ?? `${m.slot ?? i}`} className="mf-emu-row">
                  <span className="mf-figure is-small"><Silhouette form="emulator" /></span>
                  <span>
                    <span className="mf-emu-name">{m.avd ?? m.slot ?? "unknown slot"}</span>
                    <span className="mf-emu-detail">
                      {[m.profile ? `profile ${m.profile}` : undefined, m.created_at ? `created ${stamp(m.created_at)}` : undefined]
                        .filter(Boolean)
                        .join(" · ") || "details unknown"}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mf-empty">No hub-managed emulator leases.</p>
          )}
          <p className="mf-note">Managed lease records are not process inventory.</p>
        </div>
      </div>
      {snap.registry.resources.some((r) => r.kind === "emulator-pool") ? (
        <div className="mf-cards">
          {snap.registry.resources.filter((r) => r.kind === "emulator-pool").map((r) => (
            <DeviceCard key={r.id} r={r} snap={snap} now={now} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

export function MobileApp() {
  const [theme, toggleTheme] = useTheme();
  const [now, setNow] = useState(() => Date.now());
  const list = usePoll<MobilePayload>("/api/modules/mobile/devices", POLL_MS);
  const data = list.data;

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const snap = data?.snapshot ?? null;
  const devices = snap?.registry.resources.filter((r) => r.kind !== "emulator-pool") ?? [];
  const sources = data ? sourceViews(data, now) : [];

  let body: React.ReactNode;
  if (!data || (!snap && !list.error)) {
    body = (
      <div className="hub-placeholder">
        <span className="hub-label">{list.error ? "No data" : "Loading"}</span>
        <p>{list.error ? `GET /api/modules/mobile/devices failed: ${list.error}` : "Reading the device farm…"}</p>
      </div>
    );
  } else if (!snap) {
    body = (
      <div className="hub-placeholder">
        <span className="hub-label">Unavailable</span>
        <p>The device farm snapshot could not be read and no earlier read is cached: {data.source.detail ?? "unknown error"}. This is unobserved, not an empty farm.</p>
      </div>
    );
  } else {
    body = (
      <>
        <div className="hub-lede">
          <p className="hub-statement" aria-live="polite">
            {`${devices.length} registered device${devices.length === 1 ? "" : "s"}`}
            {snap.degraded ? " — the snapshot is degraded; unknown states are unobserved, not healthy." : ""}
          </p>
          {data.cached ? (
            <p className="hub-error" role="status">
              <span className="hub-label">Cached</span>
              {`Showing the last good snapshot${data.cacheAgeSeconds !== undefined ? ` (${formatDuration(data.cacheAgeSeconds)} old)` : ""}; its observations keep their own age. ${data.source.detail ?? ""}`}
            </p>
          ) : null}
          {snap.errors.map((e, i) => (
            <p key={`${e.source}-${i}`} className="hub-error" role="status">
              <span className="hub-label">{e.source}</span>
              {e.error}
            </p>
          ))}
        </div>
        <section className="mf-section" aria-label="Devices">
          <h2 className="mf-heading">Devices</h2>
          {devices.length ? (
            <div className="mf-cards">
              {devices.map((r) => (
                <DeviceCard key={r.id} r={r} snap={snap} now={now} />
              ))}
            </div>
          ) : (
            <p className="mf-empty">The hub registry declares no phones or tablets. A declaration would still not imply a connected device.</p>
          )}
        </section>
        <EmulatorSection snap={snap} now={now} />
      </>
    );
  }

  return (
    <div className="hub-root" data-theme={theme}>
      <HubShell current="mobile">
        <Brand />
        <div className="hub-header-end">
          <SourceStrip sources={sources} />
          <ThemeToggle theme={theme} onToggle={toggleTheme} />
        </div>
      </HubShell>
      <div className="hub-body" id="hub-content" role="main" tabIndex={-1}>
        <AddDevice />
        {body}
        <footer className="hub-foot">
          <span>
            The device farm as the hub observes it: viewing or refreshing starts no device operation, lease or publisher. Only Register in Add device sends a command, and the hub confirms it. States come from hub observations and claims, never from registry presence alone; stale or unobserved sources degrade to Unknown. Pairing a phone that is not authorized yet is HOLOC-83.
          </span>
        </footer>
      </div>
    </div>
  );
}
