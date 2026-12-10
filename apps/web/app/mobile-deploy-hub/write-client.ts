const prefix = "/api/modules/mobile-deploy-hub/";
export const REGISTRY_PATHS = {
  register: `${prefix}registry/resources`,
  edit: (id: string) => `${prefix}registry/resources/${encodeURIComponent(id)}`,
  retire: (id: string) => `${prefix}registry/resources/${encodeURIComponent(id)}/retire`,
};
const id = (value: string) => encodeURIComponent(value);
/** Every Hold write the module forwards (AD-64), plus the two reads a Hold action needs. */
export const HOLD_PATHS = {
  lease: `${prefix}leases`,
  extend: (leaseId: string) => `${prefix}leases/${id(leaseId)}/extend`,
  release: (leaseId: string) => `${prefix}leases/${id(leaseId)}/release`,
  forceRelease: (leaseIdOrSlot: string) => `${prefix}leases/${id(leaseIdOrSlot)}/force-release`,
  reservation: (runKey: string) => `${prefix}reservations/${id(runKey)}/force-release`,
  cancel: (requestId: string) => `${prefix}requests/${id(requestId)}/cancel`,
  leaseRead: (leaseId: string) => `${prefix}leases/${id(leaseId)}`,
};
export const IDENTITY_URL = `${prefix}identity`;
type Obj = Record<string, unknown>;
export type WriteOutcome = { kind: "ok"; status: number; body: Obj } | { kind: "refused"; problem: Obj } | { kind: "unknown"; detail: string };
export async function postWrite(path: string, body: object, fetchImpl: typeof fetch = fetch): Promise<WriteOutcome> {
  try {
    const response = await fetchImpl(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const value: unknown = await response.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) return { kind: "unknown", detail: "Invalid response" };
    const result = value as Obj;
    if (response.ok) return { kind: "ok", status: response.status, body: result };
    if (typeof result.code === "string" && result.code !== "MDH_UNKNOWN") return { kind: "refused", problem: result };
    return { kind: "unknown", detail: typeof result.detail === "string" ? result.detail : "Unknown response" };
  } catch (error) {
    return { kind: "unknown", detail: error instanceof Error ? error.message : String(error) };
  }
}
