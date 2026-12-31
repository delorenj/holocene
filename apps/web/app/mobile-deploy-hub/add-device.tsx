"use client";
import { useState } from "react";

const base = "/api/modules/mobile-deploy-hub";
type Device = { id: string; state: string; serial?: string | null; model?: string | null };
type Discovery = { source?: { value?: string }; discovery?: { devices?: Device[] } | null };
type Verification = { outcome: string; verified: boolean; checked_at: string | null; observed: { serial: string | null; model: string | null } };

/** Discovery is not identity proof; only the hub's explicit verification can provide it. */
export function AddDevice() {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("loading");
  const [devices, setDevices] = useState<Device[]>([]);
  const [verification, setVerification] = useState<Verification | null>(null);
  async function discover() {
    setStatus("loading"); setVerification(null);
    try {
      const response = await fetch(`${base}/discovery`, { cache: "no-store" });
      if (!response.ok) { setStatus(response.status >= 500 ? "unavailable" : "failed"); return; }
      const data = await response.json() as Discovery;
      if (data.source?.value !== "live" || !data.discovery) { setStatus("unavailable"); return; }
      if (!Array.isArray(data.discovery.devices)) { setStatus("failed"); return; }
      setDevices(data.discovery.devices); setStatus("ready");
    } catch { setStatus("unavailable"); }
  }
  async function verify(device: Device) {
    setVerification(null); setStatus("verifying");
    try {
      const transport = /^[A-Za-z0-9._-]+:\d{1,5}$/.test(device.id) ? { transport_id: device.id } : {};
      const response = await fetch(`${base}/identity/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ platform: "android", serial: device.serial, model: device.model, ...transport }) });
      if (!response.ok) { setStatus("failed"); return; }
      const value = await response.json() as Verification;
      setVerification(value); setStatus("ready");
    } catch { setStatus("unavailable"); }
  }
  return <section aria-label="Add device">
    <button type="button" onClick={() => { if (!open) void discover(); setOpen(!open); }}>{open ? "Close Add device" : "Add device"}</button>
    {open && <div>
      <h2>Discover devices</h2>
      {status === "loading" && <p>Loading discovery…</p>}
      {status === "verifying" && <p>Verifying with the hub…</p>}
      {status === "unavailable" && <p role="status">Hub discovery or verification unavailable.</p>}
      {status === "failed" && <p role="alert">The hub request failed.</p>}
      {status === "ready" && devices.length === 0 && <p>No unregistered devices discovered.</p>}
      {status === "ready" && devices.map(device => <div key={device.id}>
        <span>{device.model || "Unknown model"} — {device.state}</span>{" "}
        {device.state === "unauthorized" ? <span>Needs pairing (HOLOC-83)</span> : device.state !== "device" ? <span>Device unavailable</span> :
          <button type="button" disabled={!device.serial || !device.model} onClick={() => void verify(device)}>Verify identity</button>}
      </div>)}
      {verification && (verification.verified && verification.outcome === "verified" && verification.observed.serial && verification.observed.model && verification.checked_at
        ? <p>Hub verified serial {verification.observed.serial}, model {verification.observed.model} at {verification.checked_at}.</p>
        : <p role="alert">Verification did not succeed: {verification.outcome}.</p>)}
      <p>iOS enrollment is unavailable (platform_unavailable); ADB is not offered.</p>
      <p>Registration is not yet available.</p>
      <button type="button" onClick={() => void discover()}>Refresh discovery</button>
    </div>}
  </section>;
}
