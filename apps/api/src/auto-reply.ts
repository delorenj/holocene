import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { authorizedDevice, deviceCredentialsProvider } from "./focus-device-auth.js";
import { isAutoReplyPath } from "./http-policy.js";

const bridge = fileURLToPath(new URL("../../../services/inbox-watcher/auto_reply_bridge.py", import.meta.url));
type Result = { status_code: number; body: Record<string, unknown> };
type Submit = (body: unknown) => Promise<Result>;

function submit(body: unknown): Promise<Result> {
  return new Promise(resolve => {
    const fallback = { status_code: 503, body: { error: "unavailable" } };
    const child = spawn("/usr/bin/python3", ["-B", bridge], { stdio: ["pipe", "pipe", "ignore"] });
    let output = "", settled = false;
    const finish = (value: Result) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
    const timer = setTimeout(() => { child.kill(); finish(fallback); }, 5000);
    child.on("error", () => finish(fallback));
    child.stdin.on("error", () => finish(fallback));
    child.stdout.on("data", chunk => { output += chunk.toString(); if (output.length > 4096) { child.kill(); finish(fallback); } });
    child.on("close", code => {
      try {
        const answer = JSON.parse(output) as Result;
        if (code === 0 && [202, 400, 404, 409, 410, 422, 503].includes(answer.status_code) && answer.body && typeof answer.body === "object") return finish(answer);
      } catch { /* fixed failure only */ }
      finish(fallback);
    });
    child.stdin.end(JSON.stringify(body));
  });
}

export function registerAutoReplyRoutes(app: FastifyInstance, work: Submit = submit, devices = deviceCredentialsProvider()) {
  app.addHook("onRequest", async (req, reply) => {
    if (!isAutoReplyPath(req.url) && !isAutoReplyPath(req.routeOptions.url ?? "")) return;
    reply.header("Cache-Control", "no-store");
    if (!await authorizedDevice(req.headers.authorization, devices)) return reply.code(401).send({ error: "unauthorized" });
    if (req.url.split("?")[0].includes("%")) return reply.code(404).send({ error: "not_found" });
  });
  app.post("/api/auto-reply/memos", { bodyLimit: 16384, errorHandler: (_error, _req, reply) => reply.code(400).send({ error: "invalid" }) }, async (req, reply) => {
    try {
      const result = await work(req.body);
      return reply.code(result.status_code).send(result.body);
    } catch {
      return reply.code(503).send({ error: "unavailable" });
    }
  });
}
