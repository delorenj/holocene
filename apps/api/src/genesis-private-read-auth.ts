import type { FastifyReply, FastifyRequest } from "fastify";
import { googleOperator, type GoogleAuthConfig } from "./auto-enrollment-auth.js";

export type PrivateReadAuth = { auth: GoogleAuthConfig; origin: string };

/** Match the raw request target, not a decoded router parameter or URL object. */
export function isCanonicalGenesisPrivateRead(method: string, target: string): boolean {
  return method === "GET" && (target === "/api/modules/genesis/roster" ||
    /^\/api\/modules\/genesis\/clients\/[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}\/context$/.test(target));
}

/** A route-level guard: identity is independently verified before the handler does I/O. */
export function genesisPrivateReadGuard(config: PrivateReadAuth | undefined) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header("Cache-Control", "private, no-store");
    if (!isCanonicalGenesisPrivateRead(req.method, req.raw.url ?? ""))
      return reply.code(404).send({ error: "not_found" });
    const authorization = req.headers.authorization;
    if (!config?.origin || req.headers.origin !== config.origin ||
        typeof authorization !== "string" || !authorization.startsWith("Bearer ") ||
        !(await googleOperator(authorization.slice(7), config.auth)))
      return reply.code(403).send({ error: "forbidden" });
  };
}
