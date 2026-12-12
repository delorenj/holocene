import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createHash, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
const exec = promisify(execFile);

type DeviceProvider = (() => Promise<string[]>) & { authorize?: (bearer: string) => Promise<boolean> };

/** Registry mode uses the same Python source as digest; the bearer is sent only on stdin. */
function registryProvider(env: NodeJS.ProcessEnv): DeviceProvider {
  const provider: DeviceProvider = async () => [];
  provider.authorize = bearer => new Promise(resolve => {
    const script = fileURLToPath(new URL("../../../services/inbox-watcher/device_registry.py", import.meta.url));
    const child = spawn("/usr/bin/python3", ["-B", script], { env, stdio: ["pipe", "pipe", "ignore"] });
    let output = "", settled = false;
    const finish = (value: boolean) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
    const timer = setTimeout(() => { child.kill(); finish(false); }, 30000);
    child.on("error", () => finish(false));
    child.stdin.on("error", () => finish(false));
    child.stdout.on("data", chunk => { output += chunk.toString(); if (output.length > 1024) { child.kill(); finish(false); } });
    child.on("close", code => { try { finish(code === 0 && JSON.parse(output).authorized === true); } catch { finish(false); } });
    child.stdin.end(JSON.stringify({ bearer }));
  });
  return provider;
}

/** HOLOC-73's device_credentials.load_devices format. Whole-value vault refs stay server-only. */
export function deviceCredentialsProvider(env: NodeJS.ProcessEnv = process.env,
  read = async (ref: string) => (await exec(env.OP_BIN ?? "op", ["read", "--no-newline", ref], { timeout: 15000 })).stdout.trim()): DeviceProvider {
  if (Object.hasOwn(env, "HOLOCENE_DEVICE_REGISTRY")) return registryProvider(env);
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

export async function authorizedDevice(header: unknown, credentials: DeviceProvider): Promise<boolean> {
  if (typeof header !== "string" || !header.startsWith("Bearer ") || header.length > 4096) return false;
  if (credentials.authorize) {
    try { return await credentials.authorize(header.slice(7)); } catch { return false; }
  }
  const digest = (s: string) => createHash("sha256").update(s).digest();
  const supplied = digest(header.slice(7));
  let matched = false;
  for (const secret of await credentials()) matched = timingSafeEqual(supplied, digest(secret)) || matched;
  return matched;
}
