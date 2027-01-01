// The key holocene-web signs its internal requests with and this API verifies them by (HOLOC-125).
// Both services read the same DeLoSecrets item; docs/internal-signing-key.md has the rollout.
export const SIGNING_KEY = "HOLOCENE_INTERNAL_SIGNING_KEY";
export const MIN_KEY_LENGTH = 32;

/** What to fix, never what the value is. */
export function signingKeyProblem(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const key = env[SIGNING_KEY];
  if (!key) return `${SIGNING_KEY} is not set; see docs/internal-signing-key.md`;
  if (key.startsWith("op://")) return `${SIGNING_KEY} is an unresolved op:// reference; see docs/internal-signing-key.md`;
  if (key.length < MIN_KEY_LENGTH) return `${SIGNING_KEY} is shorter than ${MIN_KEY_LENGTH} characters; see docs/internal-signing-key.md`;
}

/** Keys a signature may verify against. To replace the key, add the outgoing one here during the switch. */
export function signingKeys(env: NodeJS.ProcessEnv = process.env): string[] {
  return signingKeyProblem(env) ? [] : [env[SIGNING_KEY]!];
}
