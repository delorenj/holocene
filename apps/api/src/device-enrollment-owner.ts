import { join } from "node:path";
import { pathToFileURL } from "node:url";

export type EnrollmentNameRules = { pattern: string; max: number; reserved: string[] };
export type EnrollmentOwner = {
  rules: EnrollmentNameRules;
  validName(name: string): boolean;
  reserved(name: string): boolean;
  registry(): { rev: number; resources: Record<string, unknown>[] } | null;
};

/** The Hub owns naming and stored labels. This adapter imports only its read/pure library exports. */
export async function loadEnrollmentOwner(
  dir = process.env.MOBILE_DEPLOY_HUB_DIR ?? "/home/delorenj/code/mobile-deploy-hub",
  env: NodeJS.ProcessEnv = process.env,
): Promise<EnrollmentOwner> {
  const names = await import(pathToFileURL(join(dir, "tools/ci/lib/lock.mjs")).href);
  const store = await import(pathToFileURL(join(dir, "tools/registry/store.mjs")).href);
  return {
    rules: { pattern: names.SLUG.source, max: names.NAME_MAX, reserved: [...names.RESERVED] },
    validName: name => names.isSlug(name, names.NAME_MAX),
    reserved: name => names.reservedBy(name) !== null,
    // No seed fallback, Registry writes, lease changes or device calls.
    registry: () => store.readRegistryFile(env),
  };
}

/** Join labels only onto identities the service already exposes; raw QA/hidden records never leave this adapter. */
export function registryLabel(owner: EnrollmentOwner, rev: unknown, resource: Record<string, unknown>): string | null {
  const registry = owner.registry();
  if (!registry || registry.rev !== rev) return null;
  const identity = resource.identity as Record<string, unknown>;
  const stored = registry.resources.find(row => {
    const raw = row.identity as Record<string, unknown> | undefined;
    const caps = row.capabilities as Record<string, unknown> | undefined;
    return row.id === resource.id && row.name === resource.name && row.host === resource.host && row.kind === resource.kind &&
      !row.retired_at && !row.seed_missing && caps?.dedicated_qa !== true &&
      raw?.serial === identity.serial && raw?.model === identity.model;
  });
  const label = stored?.display_name;
  return typeof label === "string" && label.length >= 1 && label.length <= 80 && !/[\u0000-\u001f\u007f]/.test(label) ? label : null;
}
