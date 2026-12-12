import { createPublicKey, verify, type JsonWebKey } from "node:crypto";

const GOOGLE_JWKS = "https://www.googleapis.com/oauth2/v3/certs";
export type GoogleAuthConfig = { audience: string; operators: readonly string[]; keys?: () => Promise<unknown>; now?: () => number };

/** Fetch only the pinned Google key endpoint. Refuse redirects, large responses and long stalls. */
let keysCache: { until: number; value: unknown } | undefined;
let keysPending: Promise<unknown> | undefined;
export async function googleKeys(): Promise<unknown> {
  if (keysCache && keysCache.until > Date.now()) return keysCache.value;
  if (keysPending) return keysPending;
  keysPending = fetchGoogleKeys();
  try {
    const value = await keysPending; keysCache = { value, until: Date.now() + 300000 }; return value;
  } finally { keysPending = undefined; }
}
async function fetchGoogleKeys(): Promise<unknown> {
  const response = await fetch(GOOGLE_JWKS, { redirect: "error", signal: AbortSignal.timeout(3000) });
  if (!response.ok || !response.body) throw new Error("keys unavailable");
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const part = await reader.read(); if (part.done) break;
      size += part.value.length; if (size > 65536) throw new Error("keys unavailable");
      chunks.push(part.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function decode(segment: string): Record<string, unknown> {
  if (!segment || !/^[A-Za-z0-9_-]+$/.test(segment)) throw new Error("invalid token");
  const b = Buffer.from(segment, "base64url"); if (b.toString("base64url") !== segment) throw new Error("invalid token");
  const value: unknown = JSON.parse(b.toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid token");
  return value as Record<string, unknown>;
}

/** No forwarded identity is consumed. A network/key/config error is a denial. */
export async function googleOperator(token: unknown, config: GoogleAuthConfig): Promise<boolean> {
  try {
    if (typeof token !== "string" || token.length > 8192 || !config.audience || !config.operators.length) return false;
    const parts = token.split("."); if (parts.length !== 3) return false;
    const h = decode(parts[0]), c = decode(parts[1]);
    if (h.alg !== "RS256" || typeof h.kid !== "string" || h.kid.length > 256 || h.crit !== undefined) return false;
    const now = Math.floor((config.now?.() ?? Date.now()) / 1000);
    if (!["accounts.google.com", "https://accounts.google.com"].includes(String(c.iss)) || c.aud !== config.audience ||
        typeof c.exp !== "number" || !Number.isSafeInteger(c.exp) || c.exp <= now ||
        typeof c.iat !== "number" || !Number.isSafeInteger(c.iat) || c.iat > now + 60 ||
        (c.nbf !== undefined && (typeof c.nbf !== "number" || c.nbf > now)) || c.email_verified !== true ||
        typeof c.email !== "string" || !config.operators.some(x => x.toLowerCase() === (c.email as string).toLowerCase())) return false;
    const payload = await (config.keys ?? googleKeys)();
    if (!payload || typeof payload !== "object" || !Array.isArray((payload as { keys?: unknown }).keys)) return false;
    const matches = (payload as { keys: Record<string, unknown>[] }).keys.filter(k => k && k.kid === h.kid && k.kty === "RSA" && k.alg === "RS256" && k.use === "sig");
    if (matches.length !== 1) return false;
    const key = createPublicKey({ key: matches[0] as JsonWebKey, format: "jwk" });
    if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) return false;
    const sig = Buffer.from(parts[2], "base64url"); if (sig.toString("base64url") !== parts[2]) return false;
    return verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, sig);
  } catch { return false; }
}
