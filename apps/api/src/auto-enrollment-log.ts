import { isEnrollmentPath, isEvaluationPrivatePath } from "./http-policy.js";

/** Suppress query strings globally and redact encoded or enrollment request paths. */
export function enrollmentSafeRequestLog(req: { url?: string; method?: string; hostname?: string; ip?: string; socket?: { remotePort?: number } }) {
  if (isEnrollmentPath(req.url ?? "") || isEvaluationPrivatePath(req.url ?? "") || (req.url ?? "").includes("%")) return { method: req.method, url: "[redacted]" };
  return { method: req.method, url: (req.url ?? "").split("?")[0], hostname: req.hostname, remoteAddress: req.ip, remotePort: req.socket?.remotePort };
}
