"use client";
import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { formatDuration } from "../hub/ui";
import type { Resource } from "./board-model";
import { readModule } from "./board-read";
import {
  emptyForm,
  formForResource,
  registerBody,
  editBody,
  retireBody,
  parseDiscovery,
  prefillFromDevice,
  problemLines,
  unresolved,
  type RegistryForm,
} from "./registry-model";
import { postWrite, REGISTRY_PATHS, type WriteOutcome } from "./write-client";

export const DISCOVERY_URL = "/api/modules/mobile-deploy-hub/discovery";
const disabledReason =
  "Hub API unreachable or stream not live: registry writes are off";

/** A write whose outcome is unknown, keyed by target ("register", "edit:<id>", "retire:<id>"). Held above the forms so
 * closing and reopening a form cannot re-enable a write that may have applied. */
export type PendingWrite = { rev: number; at: number; inFlight?: boolean };
export type PendingWrites = Record<string, PendingWrite>;
export type RegistryActions = {
  writable: boolean;
  rev: number;
  now: number;
  onSuccess: (message: string) => void;
  pending: PendingWrites;
  setPending: (key: string, value: PendingWrite | null) => void;
};
type Mode = "register" | "edit" | "retire";

export function ProblemView({
  problem,
  useRev,
}: {
  problem: Record<string, unknown>;
  useRev?: (rev: number) => void;
}) {
  const conflictRev =
    problem.code === "HUB_REGISTRY_CONFLICT" && typeof problem.rev === "number"
      ? problem.rev
      : null;
  return (
    <div className="hub-error" role="alert">
      {problemLines(problem).map((line, i) => (
        <p key={i}>{line}</p>
      ))}
      {conflictRev !== null && useRev && (
        <button
          className="hub-btn is-ghost"
          type="button"
          onClick={() => useRev(conflictRev)}
        >
          Use rev {conflictRev}
        </button>
      )}
    </div>
  );
}

function UnknownView({
  detail,
  resolution,
}: {
  detail: string | null;
  resolution: ReturnType<typeof unresolved>;
}) {
  return (
    <div className="hub-error" role="alert">
      <p>
        Outcome unknown: the write may have applied.{detail ? ` ${detail}` : ""}
      </p>
      <p>
        {resolution === "changed"
          ? "The Registry changed; check the board."
          : resolution === "expired"
            ? "No Registry change in 55 s; check the board before submitting again."
            : "Submit stays off until the Registry changes or 55 s pass."}
      </p>
    </div>
  );
}

function Fields({
  form,
  setForm,
  mode,
}: {
  form: RegistryForm;
  setForm: (f: RegistryForm) => void;
  mode: Mode;
}) {
  const input = (key: keyof RegistryForm, label: string) => (
    <label>
      {label}
      <input
        name={key}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
      />
    </label>
  );
  return (
    <div className="mdh-form-fields">
      {mode === "register" && (
        <>
          <label>
            Kind
            <select
              name="kind"
              value={form.kind}
              onChange={(e) => setForm({ ...form, kind: e.target.value })}
            >
              <option value="phone">phone</option>
              <option value="ios-lane">ios-lane</option>
            </select>
          </label>
          <label>
            Host
            <select
              name="host"
              value={form.host}
              onChange={(e) => setForm({ ...form, host: e.target.value })}
            >
              <option value="linux">linux</option>
              <option value="mac">mac</option>
            </select>
          </label>
        </>
      )}
      {mode !== "retire" && (
        <>
          {input("name", "Name")}
          {input("model", "Model")}
          {input("serial", "Serial")}
          {input("udid", "UDID")}
          {input("profile", "Profile")}
          <label>
            Capabilities (one key=value per line)
            <textarea
              name="capabilities"
              value={form.capabilities}
              onChange={(e) =>
                setForm({ ...form, capabilities: e.target.value })
              }
            />
          </label>
        </>
      )}
      {input("why", "Why (optional)")}
    </div>
  );
}

function RegistryFormView({
  mode,
  resource,
  initial,
  onClose,
  actions,
}: {
  mode: Mode;
  resource?: Resource;
  initial?: RegistryForm;
  onClose: () => void;
  actions: RegistryActions;
}) {
  const { writable, rev, now, pending, setPending, onSuccess } = actions;
  // The Resource and rev as the form opened: the edit's diff and `if_rev` are based on them, not on later frames.
  const [original] = useState(resource);
  const [form, setForm] = useState(
    () => initial ?? (original ? formForResource(original) : emptyForm()),
  );
  const [baseRev, setBaseRev] = useState(rev);
  const [outcome, setOutcome] = useState<WriteOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const key = mode === "register" ? "register" : `${mode}:${original!.id}`;
  const entry = pending[key];
  // In flight (sent, no answer yet) or unknown and unresolved: either way this target's write stays off, in any form instance.
  const inFlight = entry?.inFlight === true;
  const resolution = entry && !inFlight ? unresolved(entry, rev, now) : null;
  const blocked = !writable || busy || inFlight || resolution === "waiting";
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (blocked) return;
    let body;
    try {
      body =
        mode === "register"
          ? registerBody(form)
          : mode === "edit"
            ? editBody(original!, form, baseRev)
            : retireBody(form, baseRev);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    setError("");
    setBusy(true);
    // The page's own clock (the 1 s tick), the same one the resolution compares against.
    const at = now;
    const submitRev = rev;
    setPending(key, { rev: submitRev, at, inFlight: true });
    const result = await postWrite(
      mode === "register"
        ? REGISTRY_PATHS.register
        : mode === "edit"
          ? REGISTRY_PATHS.edit(original!.id)
          : REGISTRY_PATHS.retire(original!.id),
      body,
    );
    setBusy(false);
    setOutcome(result);
    setPending(key, result.kind === "unknown" ? { rev: submitRev, at } : null);
    if (result.kind === "ok") {
      const b = result.body;
      const r = (b.resource ?? {}) as Record<string, unknown>;
      onSuccess(
        mode === "register"
          ? `Registered ${form.name} as ${String(r.id ?? "unknown")} (rev ${String(b.rev)})`
          : mode === "edit"
            ? `Saved ${original!.id} (rev ${String(b.rev)})`
            : `Retired ${original!.id}: ${String(b.visibility)}`,
      );
      onClose();
    }
  }
  return (
    <form onSubmit={submit} className="mdh-registry-form">
      <h4>
        {mode === "register"
          ? "Register a resource"
          : mode === "edit"
            ? `Edit ${original!.id}`
            : `Retire ${original!.id}`}
      </h4>
      {mode !== "register" && (
        <p className="hub-label">Based on registry rev {baseRev}</p>
      )}
      <Fields form={form} setForm={setForm} mode={mode} />
      {error && (
        <p className="hub-error" role="alert">
          {error}
        </p>
      )}
      {outcome?.kind === "refused" && (
        <ProblemView problem={outcome.problem} useRev={setBaseRev} />
      )}
      {inFlight && !busy && <p>A write for this is in flight; waiting for its answer.</p>}
      {resolution && (
        <UnknownView
          detail={outcome?.kind === "unknown" ? outcome.detail : null}
          resolution={resolution}
        />
      )}
      {!writable && <p>{disabledReason}</p>}
      <div className="mdh-form-actions">
        <button className="hub-btn is-primary" type="submit" disabled={blocked}>
          {mode === "register" ? "Register" : mode === "edit" ? "Save" : "Retire"}
        </button>
        <button className="hub-btn is-ghost" type="button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function DiscoverySource({ source }: { source: Record<string, unknown> }) {
  const age =
    typeof source.ageSeconds === "number"
      ? `, ${formatDuration(source.ageSeconds)} old`
      : "";
  return (
    <p className="hub-label">
      Discovery read: {String(source.value ?? "unknown")}
      {age}
      {source.down === true ? " · hub unreachable, showing the last answer" : ""}
      {typeof source.detail === "string" ? ` · ${source.detail}` : ""}
    </p>
  );
}

export function RegisterPanel({ actions }: { actions: RegistryActions }) {
  const [open, setOpen] = useState(false);
  const [discovery, setDiscovery] = useState<ReturnType<
    typeof parseDiscovery
  > | null>(null);
  const [error, setError] = useState("");
  const [prefill, setPrefill] = useState<RegistryForm>(emptyForm);
  const [formKey, setFormKey] = useState(0);
  // Read when the form opens and on "Read again" only; never on a timer.
  async function read() {
    setError("");
    try {
      setDiscovery(
        parseDiscovery(
          await readModule(DISCOVERY_URL, new AbortController().signal),
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <section className="hub-panel mdh-registry" aria-label="Registry">
      <button
        className="hub-btn"
        type="button"
        disabled={!actions.writable}
        onClick={() => {
          setOpen(true);
          void read();
        }}
      >
        Register a resource
      </button>
      {!actions.writable && <p>{disabledReason}</p>}
      {open && (
        <>
          <div>
            <h3>Discovered devices</h3>
            <button
              className="hub-btn is-ghost"
              type="button"
              onClick={() => void read()}
            >
              Read again
            </button>
            {error && <p className="hub-error">{error}</p>}
            {discovery && (
              <>
                <DiscoverySource source={discovery.source} />
                {discovery.predates ? (
                  <p>The hub predates discovery; register by hand.</p>
                ) : discovery.note ? (
                  <p>{discovery.note}</p>
                ) : null}
                {!discovery.predates && !discovery.devices.length && (
                  <p>No unregistered devices on {discovery.host || "the hub"}.</p>
                )}
                <ul>
                  {discovery.devices.map((device, i) => (
                    <li key={i}>
                      {device.model || "unknown model"} · serial{" "}
                      {device.serial || device.id} · {device.state}{" "}
                      <button
                        className="hub-btn is-ghost"
                        type="button"
                        onClick={() => {
                          setPrefill({
                            ...emptyForm(),
                            ...prefillFromDevice(device, discovery.host),
                          });
                          setFormKey((k) => k + 1);
                        }}
                      >
                        Use this device
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
          <RegistryFormView
            key={formKey}
            mode="register"
            initial={prefill}
            actions={actions}
            onClose={() => {
              // A closed panel forgets the device it was given: reopening starts a fresh form, never the last registration.
              setOpen(false);
              setPrefill(emptyForm());
            }}
          />
        </>
      )}
    </section>
  );
}

export function EditForm(props: {
  resource: Resource;
  actions: RegistryActions;
  onClose: () => void;
}) {
  return <RegistryFormView mode="edit" {...props} />;
}
export function RetireForm(props: {
  resource: Resource;
  actions: RegistryActions;
  onClose: () => void;
}) {
  return <RegistryFormView mode="retire" {...props} />;
}

export function ResourceActions({
  resource,
  actions,
}: {
  resource: Resource;
  actions: RegistryActions;
}) {
  const [mode, setMode] = useState<"edit" | "retire" | null>(null);
  const [opened, setOpened] = useState(0);
  if (!resource.registered || resource.retiring) return null;
  const open = (value: "edit" | "retire") => {
    setOpened((n) => n + 1);
    setMode(value);
  };
  let form: ReactNode = null;
  if (mode === "edit")
    form = (
      <EditForm
        key={opened}
        resource={resource}
        actions={actions}
        onClose={() => setMode(null)}
      />
    );
  if (mode === "retire")
    form = (
      <RetireForm
        key={opened}
        resource={resource}
        actions={actions}
        onClose={() => setMode(null)}
      />
    );
  return (
    <div className="mdh-row-actions">
      <button
        className="hub-btn is-ghost"
        type="button"
        disabled={!actions.writable}
        onClick={() => open("edit")}
      >
        Edit
      </button>{" "}
      <button
        className="hub-btn is-ghost"
        type="button"
        disabled={!actions.writable}
        onClick={() => open("retire")}
      >
        Retire
      </button>
      {form}
    </div>
  );
}

/** The registry write state the board holds: the pending (unknown-outcome) writes and the last success message. */
export function useRegistryActions(base: {
  writable: boolean;
  rev: number;
  now: number;
}): { actions: RegistryActions; message: string } {
  const [message, setMessage] = useState("");
  const [pending, setPendingState] = useState<PendingWrites>({});
  const setPending: RegistryActions["setPending"] = (key, value) =>
    setPendingState((current) => {
      const next = { ...current };
      if (value) next[key] = value;
      else delete next[key];
      return next;
    });
  return {
    actions: { ...base, onSuccess: setMessage, pending, setPending },
    message,
  };
}
