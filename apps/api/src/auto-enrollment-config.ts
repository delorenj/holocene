import type { FastifyInstance } from "fastify";
import { isAbsolute } from "node:path";
import { EnrollmentStore } from "./auto-enrollment-store.js";
import { registerAutoEnrollmentRoutes } from "./auto-enrollment-routes.js";
import { pythonRegistry, routerIssuer } from "./auto-enrollment-adapters.js";

/** Registration is disabled unless the explicit gate and every dependency are configured. */
export async function registerConfiguredAutoEnrollment(app: FastifyInstance, env: NodeJS.ProcessEnv) {
  const c = { db: env.HOLOCENE_AUTO_ENROLLMENT_DB, module: env.HOLOCENE_AUTO_REGISTRY_MODULE,
    registry: env.HOLOCENE_DEVICE_REGISTRY, audience: env.HOLOCENE_AUTO_GOOGLE_AUDIENCE,
    operator: env.HOLOCENE_AUTO_OPERATOR_EMAIL, origin: env.HOLOCENE_AUTO_OPERATOR_ORIGIN };
  if (env.HOLOCENE_AUTO_ENROLLMENT_ENABLED !== "true" || !Object.values(c).every(v => typeof v === "string" && v.trim())) return false;
  // :memory: is a unit-test convenience, never a restart-safe serving config.
  if (![c.db, c.module, c.registry].every(v => isAbsolute(v!))) return false;
  const store = new EnrollmentStore(c.db!);
  await registerAutoEnrollmentRoutes(app, { store, issuer: routerIssuer(), registry: pythonRegistry(c.module!, c.registry!),
    auth: { audience: c.audience!, operators: [c.operator!] }, operatorOrigin: c.origin! });
  app.addHook("onClose", async () => store.close());
  return true;
}
