import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, timingSafeEqual } from "node:crypto";
const exec = promisify(execFile);

/** HOLOC-73's device_credentials.load_devices format. Whole-value vault refs stay server-only. */
export function deviceCredentialsProvider(env: NodeJS.ProcessEnv = process.env,
  read = async (ref: string) => (await exec(env.OP_BIN ?? "op", ["read", "--no-newline", ref], { timeout: 15000 })).stdout.trim()) {
  return async (): Promise<string[]> => {
    try {
      const devices: unknown = JSON.parse(env.JEV_DIGEST_DEVICES || "{}");
      if (!devices || typeof devices !== "object" || Array.isArray(devices)) return [];
      const map = { ...devices } as Record<string, unknown>;
      for (const [name, value] of Object.entries(env)) {
        if (name.startsWith("JEV_DIGEST_DEVICE_") && name !== "JEV_DIGEST_DEVICE_" && value)
          map[name.slice("JEV_DIGEST_DEVICE_".length).toLowerCase().replaceAll("_", "-")] = value;
      }
      return (await Promise.all(Object.values(map).map(async value => {
        if (typeof value !== "string") return "";
        const secret = value.startsWith("op://") ? await read(value) : value;
        return secret.length >= 32 && !secret.startsWith("op://") ? secret : "";
      }))).filter(Boolean);
    } catch { return []; }
  };
}

export async function authorizedDevice(header: unknown, credentials: () => Promise<string[]>): Promise<boolean> {
  if (typeof header !== "string" || !header.startsWith("Bearer ") || header.length > 4096) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  const supplied = digest(header.slice(7));
  let matched = false;
  for (const secret of await credentials()) matched = timingSafeEqual(supplied, digest(secret)) || matched;
  return matched;
}
