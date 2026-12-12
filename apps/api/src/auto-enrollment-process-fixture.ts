/** Test-only process: crash at actual durable/external boundaries. */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { EnrollmentStore, EnrollmentStartupError } from "./auto-enrollment-store.js";
import { pythonRegistry, routerIssuer } from "./auto-enrollment-adapters.js";
import Fastify from "fastify";
import { registerAutoEnrollmentRoutes } from "./auto-enrollment-routes.js";
import { registerHttpPolicy } from "./http-policy.js";

process.once("message", async (input: any) => {
  if (input.startTogether) {
    process.send!({ stage: "startup_ready" });
    await new Promise<void>(resolve => process.once("message", () => resolve()));
  }
  let store: EnrollmentStore;
  try { store = new EnrollmentStore(input.db, () => input.now ?? Date.now()); }
  catch (e: any) {
    const failure = e instanceof EnrollmentStartupError ? { phase: e.phase, reason: e.reason } :
      { phase: "store_startup", reason: ["ENOENT", "EACCES", "EROFS"].includes(e?.code) ? "filesystem" : "unclassified" };
    process.send!({ result: "fixture_failed", failure });
    process.exitCode = 1; setImmediate(() => process.disconnect!()); return;
  }
  if (input.startupOnly) {
    store.close(); process.send!({ result: "ok" }); setImmediate(() => process.disconnect!()); return;
  }
  if (input.routeBegins) {
    const app = Fastify(); registerHttpPolicy(app);
    try {
      await registerAutoEnrollmentRoutes(app, { store, issuer: { issue: async () => { throw Error("unused"); } },
        registry: { enroll: async () => {} }, operatorOrigin: "https://fixture.example",
        auth: { audience: "fixture", operators: ["operator@example.test"] } });
      const responses = [];
      for (let i = 0; i < Math.min(input.requests ?? 1, 20); i++) {
        const response = await app.inject({ method: "POST", url: "/api/auto-enrollment/begin", payload: { public_key: input.publicKey } });
        responses.push({ status: response.statusCode, id: response.statusCode === 200 ? response.json().request_id : undefined });
      }
      process.send!({ result: "ok", responses });
    } catch { process.send!({ result: "fixture_failed", failure: { phase: "route_fixture", reason: "unclassified" } }); process.exitCode = 1; }
    finally { await app.close(); store.close(); setImmediate(() => process.disconnect!()); }
    return;
  }
  if (input.limits) {
    let allowed = 0;
    try {
      for (let i = 0; i < 20; i++) {
        try { store.limit("approve"); allowed++; }
        catch (e: any) { if (e.code !== "rate_limited") throw e; }
      }
      process.send!({ result: "ok", allowed });
    } finally { store.close(); setImmediate(() => process.disconnect!()); }
    return;
  }
  const issuer = routerIssuer({ home: input.home });
  const registry = pythonRegistry(input.owner, input.registry, { home: input.home });
  const pause = async (stage: string): Promise<never> => {
    process.send!({ stage });
    return new Promise(() => {});
  };
  const actualIssue = issuer.issue;
  issuer.issue = async (id, fence) => {
    if (input.pause === "intent") return pause("intent");
    const result = await actualIssue(id, fence);
    if (input.pause === "issued") return pause("issued");
    return result;
  };
  const actualEnroll = registry.enroll;
  const actualRevoke = registry.revokeMatching!;
  registry.revokeMatching = async (...args) => {
    const result = await actualRevoke(...args);
    if (input.pause === "revoked") await pause("revoked");
    return result;
  };
  registry.enroll = async (id, reference, digest, fence) => {
    if (input.pause === "late-publication") {
      // This detached child survives the API's SIGKILL, retains fd3 and calls
      // the unmodified final owner after the parent has requested recovery.
      const script = `import importlib.util,json,sys,os,time
s=importlib.util.spec_from_file_location('device_registry',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
r=json.load(sys.stdin)
print('ready',flush=True)
for i in range(1000):
    if os.path.exists(sys.argv[3]): break
    time.sleep(.01)
else: sys.exit(1)
m.put_device(sys.argv[2],r['id'],r['ref'],expected_digest=r['digest'])
`;
      const p = spawn("/usr/bin/python3", ["-I", "-B", "-c", script, input.owner, input.registry, join(input.home, "release-child")], {
        detached: true, env: { HOME: input.home, PATH: "/usr/bin:/bin" },
        stdio: ["pipe", "pipe", "ignore", fence.fd],
      });
      p.stdin!.end(JSON.stringify({ id, ref: reference, digest }));
      p.stdout!.once("data", () => process.send!({ stage: "late-publication", pid: p.pid }));
      await new Promise<void>((resolve, reject) => p.once("close", code => code === 0 ? resolve() : reject(Error("fixture child failed"))));
      return;
    }
    await actualEnroll(id, reference, digest, fence);
    if (input.pause === "published") await pause("published");
  };
  try {
    const result = input.recover ? await store.recover(input.id, registry) : await store.redeem(input.id, input.proof, issuer, registry);
    process.send!({ result: "ok", value: result });
  } catch (e: any) { process.send!({ result: e.code ?? "fixture_failed" }); }
  finally { store.close(); setImmediate(() => process.disconnect!()); }
});
