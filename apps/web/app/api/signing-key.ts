// The key this server signs its requests to the Holocene API with (HOLOC-125). Server only.
// Both services read the same DeLoSecrets item; docs/internal-signing-key.md has the rollout.
export const SIGNING_KEY = "HOLOCENE_INTERNAL_SIGNING_KEY";
const OLD_KEY = "TELEGRAM_HQ_BOT_TOKEN";
export const MIN_KEY_LENGTH = 32;

/** The signing key, or undefined after logging what to fix (never the value). */
export function signingKey(env: NodeJS.ProcessEnv = process.env, log: (message: string) => void = console.error): string | undefined {
  const key = env[SIGNING_KEY];
  const problem = !key ? "is not set" : key.startsWith("op://") ? "is an unresolved op:// reference" : key.length < MIN_KEY_LENGTH ? `is shorter than ${MIN_KEY_LENGTH} characters` : undefined;
  if (!problem) return key;
  log(`${SIGNING_KEY} ${problem}; see docs/internal-signing-key.md`);
  return env[OLD_KEY] || undefined;
}
