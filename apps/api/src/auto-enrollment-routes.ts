import type { FastifyInstance, FastifyRequest } from "fastify";
import { googleOperator, type GoogleAuthConfig } from "./auto-enrollment-auth.js";
import { EnrollmentError, type EnrollmentIssuer, type EnrollmentRegistry, type EnrollmentStore } from "./auto-enrollment-store.js";

type Options = { store: EnrollmentStore; issuer: EnrollmentIssuer; registry: EnrollmentRegistry; auth: GoogleAuthConfig; operatorOrigin: string };
const obj = (body: unknown): Record<string, unknown> => body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};

/** Mount only when all production dependencies are explicitly configured. */
export async function registerAutoEnrollmentRoutes(app: FastifyInstance, options: Options) {
  await app.register(async scope => {
    scope.setErrorHandler((_error, _req, reply) => reply.code(400).send({ error: "invalid_request" }));
    // Count before body parsing so malformed JSON and oversized attempts cannot evade limits.
    scope.addHook("onRequest", async (req, reply) => {
      const path = req.url.split("?")[0];
      if (path.endsWith("/approve") || path.endsWith("/recover")) {
        if (!req.headers.authorization?.startsWith("Bearer ")) {
          try { options.store.limit("approve_anonymous"); } catch { return reply.code(429).send({ error: "rate_limited" }); }
          return reply.code(403).send({ error: "forbidden" });
        }
        // There is no attacker-reservable pool of asynchronous verifier slots.
        // The only I/O is one coalesced, bounded JWKS lookup; RSA verification is
        // local. Invalid tokens never debit the persistent operator budget.
        const authorized = await googleOperator(req.headers.authorization.slice(7), options.auth);
        try { options.store.limit(authorized ? (path.endsWith("/recover") ? "recover" : "approve") : "approve_anonymous"); }
        catch { return reply.code(429).send({ error: "rate_limited" }); }
        if (!authorized) return reply.code(403).send({ error: "forbidden" });
        return;
      }
      const action = path.endsWith("/redeem") ? "redeem" : path.endsWith("/status") ? "status" : "create";
      try { options.store.limit(action); } catch (e) {
        if (e instanceof EnrollmentError) return reply.code(e.status).send({ error: e.code });
        return reply.code(503).send({ error: "unavailable" });
      }
    });
    const handle = (action: "create" | "approve" | "recover" | "redeem" | "status", fn: (req: FastifyRequest) => unknown | Promise<unknown>) => async (req: FastifyRequest, reply: import("fastify").FastifyReply) => {
      reply.header("Cache-Control", "no-store");
      try {
        if (req.url.includes("?")) throw new EnrollmentError(400, "invalid_request");
        if (action !== "approve" && action !== "recover" && req.headers.origin !== undefined) throw new EnrollmentError(403, "origin_forbidden");
        return await fn(req);
      } catch (e) {
        if (e instanceof EnrollmentError) {
          if (e.code === "effects_busy") reply.header("Retry-After", "2");
          return reply.code(e.status).send({ error: e.code });
        }
        return reply.code(503).send({ error: "unavailable" });
      }
    };
    scope.post("/api/auto-enrollment/begin", { bodyLimit: 4096 }, handle("create", req => options.store.begin(obj(req.body).public_key)));
    scope.post("/api/auto-enrollment/confirm", { bodyLimit: 4096 }, handle("create", req => { const b = obj(req.body); return options.store.confirm(b.request_id, b.proof); }));
    scope.post("/api/auto-enrollment/status", { bodyLimit: 4096 }, handle("status", req => { const b = obj(req.body); return options.store.status(b.request_id, b.proof); }));
    scope.post("/api/auto-enrollment/redeem", { bodyLimit: 4096 }, handle("redeem", req => { const b = obj(req.body); return options.store.redeem(b.request_id, b.proof, options.issuer, options.registry); }));
    const requireOrigin = (req: FastifyRequest) => {
      if (!options.operatorOrigin || req.headers.origin !== options.operatorOrigin || (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase() !== "application/json") throw new EnrollmentError(403, "forbidden");
    };
    scope.post("/api/auto-enrollment/approve", { bodyLimit: 4096 }, handle("approve", async req => {
      requireOrigin(req);
      return options.store.approve(obj(req.body).code);
    }));
    scope.post("/api/auto-enrollment/recover", { bodyLimit: 4096 }, handle("recover", async req => {
      requireOrigin(req);
      return options.store.recover(obj(req.body).request_id, options.registry);
    }));
  });
}
