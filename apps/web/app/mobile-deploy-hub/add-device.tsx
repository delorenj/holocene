"use client";
import { useState } from "react";

const base = "/api/modules/mobile-deploy-hub/";
type Device = { id: string; state: string; serial?: string | null; model?: string | null };
type Resource = { id: string; name: string; display_name: string | null; kind: "phone" | "tablet"; serial: string; model: string };
type Verification = { outcome: string; verified: boolean; checked_at: string | null; observed: { serial: string | null; model: string | null } };
type Outcome = { state: "pending" | "confirmed" | "failed" | "unavailable"; device_id?: string; already_enrolled?: boolean; error?: { code: string; message: string; retryable: boolean } };
type Selection = { serial: string; model: string; transport_id?: string; registered?: boolean };

/** Discovery is a candidate list. Each explicit registration rechecks identity at the hub. */
export function AddDevice() {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("loading");
  const [devices, setDevices] = useState<Device[]>([]);
  const [resources, setResources] = useState<Resource[]>([]);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [name, setName] = useState("");
  const [label, setLabel] = useState("");
  const [nameRules, setNameRules] = useState<{ pattern: string; max: number; reserved: string[] } | null>(null);
  const [kind, setKind] = useState<"phone" | "tablet">("phone");
  const [verification, setVerification] = useState<Verification | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [attempt, setAttempt] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reserved = nameRules?.reserved.some(entry => entry === "emulator-<n>" ? /^emulator-\d+$/.test(name) : entry.endsWith("*") ? name.startsWith(entry.slice(0, -1)) : entry === name);
  const validName = !!nameRules && name.length <= nameRules.max && new RegExp(nameRules.pattern).test(name) && (!reserved || selected?.registered === true);
  const validLabel = label.trim().length > 0 && label.length <= 80 && !/[\u0000-\u001f\u007f]/.test(label);
  const verified = !!selected && verification?.verified === true && verification.outcome === "verified" &&
    verification.observed.serial === selected.serial && verification.observed.model === selected.model &&
    !!verification.checked_at && Date.now() >= Date.parse(verification.checked_at) && Date.now() - Date.parse(verification.checked_at) < 60_000;
  const input = selected && { name, display_name: label, serial: selected.serial, model: selected.model, kind, ...(selected.transport_id ? { transport_id: selected.transport_id } : {}) };
  async function discover() {
    setStatus("loading"); setError(""); setSelected(null); setVerification(null); setOutcome(null); setNameRules(null);
    try {
      const [d, r] = await Promise.all([fetch(`${base}discovery`, { cache: "no-store" }), fetch(`${base}enrollments`, { cache: "no-store" })]);
      if (r.ok) { const body = await r.json() as { resources?: Resource[]; name_rules?: typeof nameRules }; setResources(Array.isArray(body.resources) ? body.resources : []); setNameRules(body.name_rules ?? null); }
      else { setResources([]); setError("Hub Registry or Bloodbank replies unavailable."); }
      if (!d.ok) { setStatus(d.status >= 500 ? "unavailable" : "failed"); return; }
      const body = await d.json() as { source?: { value?: string }; discovery?: { devices?: Device[] } | null };
      if (body.source?.value !== "live" || !body.discovery) { setStatus("unavailable"); return; }
      if (!Array.isArray(body.discovery.devices)) { setStatus("failed"); return; }
      setDevices(body.discovery.devices); setStatus("ready");
    } catch { setStatus("unavailable"); }
  }
  async function check(choice = selected, registryName = name, type = kind, display = label) {
    if (!choice || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(registryName) || !display) return;
    try {
      const q = `name=${encodeURIComponent(registryName)}&display_name=${encodeURIComponent(display)}&serial=${encodeURIComponent(choice.serial)}&model=${encodeURIComponent(choice.model)}&kind=${type}`;
      const r = await fetch(`${base}enrollments/outcome?${q}`, { cache: "no-store" });
      if (!r.ok) { setError("Bloodbank replies unavailable; outcome unknown."); return; }
      const body = await r.json() as { outcome: Outcome | null; attempt: number; request_pending?: boolean; reply_gap?: boolean };
      if (body.outcome) setOutcome(body.outcome);
      else if (body.request_pending) setOutcome({ state: "pending" });
      setAttempt(body.attempt || 1);
      if (body.reply_gap && !body.outcome) setError("Bloodbank reply history has a gap; an older outcome may be unavailable.");
      if (body.outcome?.state === "confirmed") {
        const registry = await fetch(`${base}enrollments`, { cache: "no-store" });
        if (registry.ok) { const value = await registry.json() as { resources?: Resource[] }; setResources(Array.isArray(value.resources) ? value.resources : []); }
      }
    } catch { setError("Bloodbank replies unavailable; outcome unknown."); }
  }
  async function verify(choice: Selection, registryName = "", type: "phone" | "tablet" = "phone", display = "") {
    setSelected(choice); setName(registryName); setLabel(display); setKind(type); setOutcome(null); setVerification(null); setError(""); setStatus("verifying");
    try {
      const r = await fetch(`${base}identity/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ platform: "android", serial: choice.serial, model: choice.model, ...(choice.transport_id ? { transport_id: choice.transport_id } : {}) }) });
      if (!r.ok) { setStatus(r.status >= 500 ? "unavailable" : "failed"); return; }
      const value = await r.json() as Verification;
      setVerification(value); setStatus("ready");
      if (registryName && value.verified && value.outcome === "verified") await check(choice, registryName, type, display);
    } catch { setStatus("unavailable"); }
  }
  async function register() {
    if (!input || !verified || !validName || !validLabel || busy) return;
    setBusy(true); setError("");
    const next = outcome?.state === "confirmed" || ((outcome?.state === "failed" || outcome?.state === "unavailable") && outcome.error?.retryable) ? attempt + 1 : attempt;
    try {
      const r = await fetch(`${base}enrollments`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...input, attempt: next }) });
      const body = await r.json() as { error?: string };
      if (!r.ok) { setError(body.error ?? "Enrollment request failed; outcome unknown."); return; }
      setAttempt(next); setOutcome({ state: "pending" }); await check();
    } catch { setError("Dispatch uncertain; check the outcome before retrying."); }
    finally { setBusy(false); }
  }
  const registered = outcome?.state === "confirmed" && resources.find(r => r.id === outcome.device_id && r.name === name && r.display_name === label && r.serial === selected?.serial && r.model === selected?.model && r.kind === kind);
  return <section aria-label="Add device">
    <button type="button" onClick={() => { if (!open) void discover(); else { setSelected(null); setVerification(null); } setOpen(!open); }}>{open ? "Close Add device" : "Add device"}</button>
    {open && <div>
      <h2>Discover devices</h2>
      {status === "loading" && <p>Loading discovery…</p>}
      {status === "verifying" && <p>Verifying with the hub…</p>}
      {status === "unavailable" && <p role="status">Hub discovery or verification unavailable.</p>}
      {status === "failed" && <p role="alert">The hub request failed.</p>}
      {status === "ready" && devices.length === 0 && <p>No unregistered devices discovered.</p>}
      {status === "ready" && devices.map(d => <div key={d.id}>
        <span>{d.model || "Unknown model"} — {d.state}</span>{" "}
        {d.state === "unauthorized" ? <span>Needs pairing (HOLOC-83)</span> : d.state !== "device" ? <span>Device unavailable</span> :
          <button type="button" disabled={!d.serial || !d.model} onClick={() => void verify({ serial: d.serial!, model: d.model!, ...(/^[A-Za-z0-9._-]+:\d{1,5}$/.test(d.id) ? { transport_id: d.id } : {}) })}>Verify identity</button>}
      </div>)}
      {resources.length > 0 && <div><h3>Registered Android devices</h3>{resources.map(r => <div key={r.id}><span>{r.display_name ?? "Display name unavailable"} ({r.name}) — {r.kind} — {r.model} ({r.serial})</span>{" "}<button type="button" disabled={!r.display_name} onClick={() => void verify({ serial: r.serial, model: r.model, registered: true }, r.name, r.kind, r.display_name ?? "")}>Verify for replay</button></div>)}</div>}
      {selected && <div>
        {verified ? <p>Hub verified serial {verification!.observed.serial}, model {verification!.observed.model} at {verification!.checked_at}. Registration checks again.</p> : <p role="alert">Verification is missing, stale or failed{verification ? `: ${verification.outcome}` : ""}.</p>}
        <label>Registry name (lowercase slug, max 28) <input aria-label="Registry name" value={name} disabled={selected.registered} maxLength={28} onChange={e => { setName(e.target.value); setOutcome(null); setAttempt(1); }} /></label>
        <label>Display name <input aria-label="Display name" value={label} disabled={selected.registered} maxLength={80} onChange={e => { setLabel(e.target.value); setOutcome(null); setAttempt(1); }} /></label>
        <label>Device type <select value={kind} disabled={selected.registered} onChange={e => { setKind(e.target.value as "phone" | "tablet"); setOutcome(null); setAttempt(1); }}><option value="phone">Phone</option><option value="tablet">Tablet</option></select></label>
        {!validName && <p role="alert">Enter a Hub Registry slug: lowercase letters and digits with single dashes, at most 28 characters; reserved names are unavailable.</p>}
        {!validLabel && <p role="alert">Enter a display name (1–80 characters, no control characters).</p>}
        {outcome?.state === "pending" && <p role="status">Enrollment pending hub confirmation.</p>}
        {outcome?.state === "failed" && <p role="alert">Enrollment failed: {outcome.error?.code} — {outcome.error?.message} (retryable: {String(outcome.error?.retryable)})</p>}
        {outcome?.state === "unavailable" && <p role="alert">Enrollment unavailable: {outcome.error?.code} — {outcome.error?.message}</p>}
        {registered && <p role="status">Confirmed: {registered.display_name ?? "Display name unavailable"} ({registered.name}) — {registered.kind} — {registered.model} ({registered.serial}). Already enrolled: {String(outcome?.already_enrolled)}.</p>}
        {outcome?.state === "confirmed" && !registered && <p role="status">Hub confirmed; awaiting matching Registry readback.</p>}
        <button type="button" disabled={!verified || !validName || !validLabel || busy || ((outcome?.state === "failed" || outcome?.state === "unavailable") && !outcome.error?.retryable)} onClick={() => void register()}>{busy ? "Sending…" : outcome?.state === "confirmed" ? "Replay enrollment" : outcome?.state === "pending" ? "Retry same request" : outcome?.state === "failed" || outcome?.state === "unavailable" ? "Retry enrollment" : "Register"}</button>
        <button type="button" onClick={() => void check()}>Check outcome</button>
      </div>}
      {error && <p role="alert">{error}</p>}
      <p>iOS enrollment is unavailable (platform_unavailable); ADB is not offered.</p>
      <button type="button" onClick={() => void discover()}>Refresh discovery</button>
    </div>}
  </section>;
}
