import type { Resource } from "./board-model";

export type Capabilities = Record<string, string | number | boolean>;
export type RegistryForm = {
  kind: string;
  name: string;
  host: string;
  serial: string;
  model: string;
  udid: string;
  profile: string;
  capabilities: string;
  why: string;
};
export const emptyForm = (): RegistryForm => ({
  kind: "phone",
  name: "",
  host: "linux",
  serial: "",
  model: "",
  udid: "",
  profile: "",
  capabilities: "",
  why: "",
});

/** One `key=value` per line, read like the CLI's `--cap`: `true`/`false` are booleans, a number only when it reads back as the
 * same text (`0123` stays a string), anything else a string. Blank lines are skipped; a malformed line throws (nothing is sent). */
export function parseCapabilities(text: string): Capabilities {
  const result: Capabilities = Object.create(null);
  text.split("\n").forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const at = line.indexOf("=");
    if (at < 1 || at === line.length - 1)
      throw new Error(`Capabilities line ${index + 1}: say it as key=value`);
    const key = line.slice(0, at);
    const value = line.slice(at + 1);
    const number = Number(value);
    result[key] =
      value === "true"
        ? true
        : value === "false"
          ? false
          : Number.isFinite(number) && String(number) === value
            ? number
            : value;
  });
  return result;
}
export const formatCapabilities = (caps: Capabilities) =>
  Object.entries(caps)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");

/** The hub's merge patch from what the form opened with to what was typed: removed keys `null`, changed or new keys set. */
export function capabilityPatch(original: Capabilities, edited: Capabilities) {
  const patch: Record<string, string | number | boolean | null> =
    Object.create(null);
  for (const key of Object.keys(original))
    if (!Object.hasOwn(edited, key)) patch[key] = null;
  // Compared as typed text: a stored string "true" or "2" reads back as a boolean or number, and an untouched line must not
  // change its type (the CLI's --cap cannot tell them apart either).
  for (const [key, value] of Object.entries(edited))
    if (!Object.hasOwn(original, key) || String(original[key]) !== String(value))
      patch[key] = value;
  return patch;
}

const identityKeys = ["serial", "model", "udid", "profile"] as const;
const identityOf = (form: RegistryForm) =>
  Object.fromEntries(
    identityKeys.filter((k) => form[k] !== "").map((k) => [k, form[k]]),
  );
const nonEmpty = (value: object) => Object.keys(value).length > 0;

export function formForResource(resource: Resource): RegistryForm {
  return {
    ...emptyForm(),
    kind: resource.kind ?? "phone",
    host: resource.host,
    name: resource.name,
    ...Object.fromEntries(
      identityKeys.map((k) => [k, resource.identity?.[k] ?? ""]),
    ),
    capabilities: formatCapabilities(resource.capabilities),
  };
}

export function registerBody(form: RegistryForm) {
  const identity = identityOf(form);
  const capabilities = parseCapabilities(form.capabilities);
  return {
    kind: form.kind,
    name: form.name,
    host: form.host,
    ...(nonEmpty(identity) ? { identity } : {}),
    ...(nonEmpty(capabilities) ? { capabilities } : {}),
    ...(form.why ? { why: form.why } : {}),
  };
}

/** Only what changed since the form opened. An identity change is sent as typed: the hub decides (and always refuses it). */
export function editBody(resource: Resource, form: RegistryForm, baseRev: number) {
  const capabilities = capabilityPatch(
    resource.capabilities,
    parseCapabilities(form.capabilities),
  );
  const identityChanged = identityKeys.some(
    (key) => (resource.identity?.[key] ?? "") !== form[key],
  );
  return {
    if_rev: baseRev,
    ...(resource.name !== form.name ? { name: form.name } : {}),
    ...(nonEmpty(capabilities) ? { capabilities } : {}),
    ...(identityChanged ? { identity: identityOf(form) } : {}),
    ...(form.why ? { why: form.why } : {}),
  };
}
export const retireBody = (form: RegistryForm, baseRev: number) => ({
  if_rev: baseRev,
  ...(form.why ? { why: form.why } : {}),
});

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
const text = (v: unknown) => (typeof v === "string" ? v : "");
export type DiscoveredDevice = { id: string; serial: string; model: string; state: string };

/** The module's `/discovery` answer: `{source, discovery, predates}`; an older hub answers `discovery: null, predates: ["route"]`. */
export function parseDiscovery(answer: unknown) {
  const a = obj(answer);
  const discovery = obj(a.discovery);
  return {
    source: obj(a.source),
    predates: Array.isArray(a.predates) && a.predates.includes("route"),
    host: text(discovery.host),
    note: text(discovery.note),
    devices: (Array.isArray(discovery.devices) ? discovery.devices : [])
      .map(obj)
      .map(
        (d): DiscoveredDevice => ({
          id: text(d.id),
          serial: text(d.serial),
          model: text(d.model),
          state: text(d.state),
        }),
      ),
  };
}

/** A discovered phone as a register form: kind phone, the discovery's host, its model and serial, a slug name from the model. */
export function prefillFromDevice(
  device: { model: string; serial: string },
  host: string,
) {
  return {
    kind: "phone",
    host,
    name: device.model
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, ""),
    model: device.model,
    serial: device.serial,
  };
}

/** The `write` class bound (25 s) plus AD-65's 30 s. */
export const UNKNOWN_BOUND_MS = 55_000;
/** An unknown write resolves from the board: any Registry change, or the bound passing with none. */
export const unresolved = (
  pending: { rev: number; at: number },
  currentRev: number,
  now: number,
) =>
  currentRev !== pending.rev
    ? ("changed" as const)
    : now - pending.at >= UNKNOWN_BOUND_MS
      ? ("expired" as const)
      : ("waiting" as const);

const FIRST = ["code", "reason", "detail", "exit"];
/** Every field of a problem as given: code, reason, detail and exit first, then each extension (`rev`, `holder`, …). */
export const problemLines = (problem: Obj) =>
  [
    ...FIRST.filter((key) => key in problem),
    ...Object.keys(problem).filter((key) => !FIRST.includes(key)),
  ].map(
    (key) =>
      `${key}: ${typeof problem[key] === "string" ? problem[key] : JSON.stringify(problem[key])}`,
  );
