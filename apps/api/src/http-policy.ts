import type { FastifyInstance, FastifyRequest } from "fastify";

export function isFocusPath(url: string): boolean {
  // Match the router's decoded static segments too. Do not canonicalize and then serve aliases.
  // Decode only the static-scope prefix: a malformed escape later in the path must not re-enable CORS.
  const prefix = url.split("?")[0].split("/").slice(0, 3).join("/");
  try { return /^\/api\/session-focus(?:[/?]|$)/iu.test(decodeURIComponent(prefix)); }
  catch { return /^\/api\/session-focus(?:[/?]|$)/iu.test(url); }
}
export function isFocusRequest(req: FastifyRequest): boolean {
  // The resolved route is an independent boundary: raw URL spelling must never disable auth/CORS.
  return isFocusPath(req.routeOptions.url ?? "") || isFocusPath(req.url);
}
export function noncanonicalFocusPath(req: FastifyRequest): boolean {
  return req.url.split("?")[0].includes("%");
}
export function isEnrollmentPath(url: string): boolean {
  const prefix = url.split("?")[0].split("/").slice(0, 3).join("/");
  try { return /^\/api\/auto-enrollment(?:[/?]|$)/iu.test(decodeURIComponent(prefix)); }
  catch { return /^\/api\/auto-enrollment(?:[/?]|$)/iu.test(url); }
}
export function isGenesisPrivatePath(url: string): boolean {
  // Protect the entire affected namespace, including encoded/case aliases and missing routes.
  const path = url.split("?")[0];
  // Decode valid ASCII escapes even if an unrelated escape is malformed; a malformed
  // client id must not cause an encoded static prefix to escape CORS protection.
  const decoded = path.replace(/%([0-9a-f]{2})/gi, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return [path, decoded].some(value => /^\/api\/modules\/genesis\/(?:roster(?:\/|$)|clients\/.*\/context(?:\/|$))/i.test(value));
}
export function isProjectSourcePath(url: string): boolean {
  const path = url.split("?")[0];
  const decoded = path.replace(/%([0-9a-f]{2})/gi, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return [path, decoded].some(value => /^\/api\/modules\/project-activity\/[^/]*\/source(?:\/|$)/i.test(value));
}
export function isEvaluationPrivatePath(url: string): boolean {
  const path = url.split("?")[0];
  const decoded = path.replace(/%([0-9a-f]{2})/gi, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return [path, decoded].some(value => /^\/api\/modules\/evaluations\/private(?:\/|$)/i.test(value));
}
export function isAutoReplyPath(url: string): boolean {
  const path = url.split("?")[0];
  const decoded = path.replace(/%([0-9a-f]{2})/gi, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return [path, decoded].some(value => /^\/api\/auto-reply(?:\/|$)/i.test(value));
}
function isRestricted(req: FastifyRequest): boolean {
  return isAutoReplyPath(req.routeOptions.url ?? "") || isAutoReplyPath(req.url) || isEvaluationPrivatePath(req.routeOptions.url ?? "") || isEvaluationPrivatePath(req.url) || isProjectSourcePath(req.routeOptions.url ?? "") || isProjectSourcePath(req.url) || isFocusRequest(req) || isEnrollmentPath(req.routeOptions.url ?? "") || isEnrollmentPath(req.url) ||
    isGenesisPrivatePath(req.routeOptions.url ?? "") || isGenesisPrivatePath(req.url);
}
/** Shared by the production server and injected route tests, not a test-only CORS approximation. */
export function registerHttpPolicy(app: FastifyInstance) {
  app.addHook("onRequest", async (req, reply) => {
    if (isRestricted(req)) {
      reply.header("Cache-Control", isGenesisPrivatePath(req.routeOptions.url ?? "") || isGenesisPrivatePath(req.url) ? "private, no-store" : "no-store");
      // Reject encoded aliases before the global anonymous OPTIONS short circuit, in either hook order.
      if (noncanonicalFocusPath(req) && !isAutoReplyPath(req.url)) return reply.code(404).send({ error: "not_found" });
      return;
    }
    reply.header("Access-Control-Allow-Origin", "*");
    reply.header("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    reply.header("Access-Control-Allow-Headers", "content-type");
    if (req.method === "OPTIONS") return reply.status(204).send();
  });
  app.addHook("onSend", async (req, reply, payload) => {
    if (isRestricted(req)) {
      reply.header("Cache-Control", isGenesisPrivatePath(req.routeOptions.url ?? "") || isGenesisPrivatePath(req.url) ? "private, no-store" : "no-store");
      for (const name of ["Access-Control-Allow-Origin", "Access-Control-Allow-Methods", "Access-Control-Allow-Headers"])
        reply.removeHeader(name);
    }
    return payload;
  });
}
