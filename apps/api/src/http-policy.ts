import type { FastifyInstance } from "fastify";
export function isFocusPath(url: string): boolean {
  return /^\/api\/session-focus(?:[/?]|$)/u.test(url);
}
/** Shared by the production server and injected route tests, not a test-only CORS approximation. */
export function registerHttpPolicy(app: FastifyInstance) {
  app.addHook("onRequest", async (req, reply) => {
    if (isFocusPath(req.url)) return;
    reply.header("Access-Control-Allow-Origin", "*");
    reply.header("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    reply.header("Access-Control-Allow-Headers", "content-type");
    if (req.method === "OPTIONS") return reply.status(204).send();
  });
  app.addHook("onSend", async (req, reply, payload) => {
    if (isFocusPath(req.url)) {
      reply.header("Cache-Control", "no-store");
      for (const name of ["Access-Control-Allow-Origin", "Access-Control-Allow-Methods", "Access-Control-Allow-Headers"])
        reply.removeHeader(name);
    }
    return payload;
  });
}
