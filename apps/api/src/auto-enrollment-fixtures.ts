/** Private test helpers. No live source/config/vault is read by the fixture. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EnrollmentStore } from "./auto-enrollment-store.js";
import { enrollmentTranscript } from "./auto-enrollment-proof.js";

export const ownerModule = fileURLToPath(new URL("../../../services/inbox-watcher/device_registry.py", import.meta.url));
export const processFixture = fileURLToPath(new URL("./auto-enrollment-process-fixture.ts", import.meta.url));

export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}
export async function until(predicate: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 8000;
  while (!await predicate()) {
    if (Date.now() > deadline) throw new Error("fixture condition timed out");
    await new Promise(r => setTimeout(r, 10));
  }
}
export function approved(store: EnrollmentStore) {
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const begin = store.begin(key.publicKey.export({ type: "spki", format: "der" }).toString("base64url"));
  const proof = (purpose: "create" | "redeem" | "status", nonce: string) => sign("sha256",
    enrollmentTranscript(purpose, begin.request_id, nonce), key.privateKey).toString("base64url");
  const confirm = store.confirm(begin.request_id, proof("create", begin.challenge)); store.approve(confirm.code);
  return { id: begin.request_id, proof: proof("redeem", confirm.challenge), statusProof: proof("status", confirm.challenge) };
}

export async function syntheticVault() {
  assert.ok(process.env.TMPDIR, "set TMPDIR explicitly; never default fixtures to /tmp");
  const home = await mkdtemp(join(tmpdir(), "holoc105-protocol-"));
  const values = new Map<string, Record<string, any>>();
  const versions = new Map<string, number>();
  const operations: { method: string; key: string }[] = [];
  let beforeWrite: ((key: string) => Promise<void>) | undefined;
  let distortRead: ((key: string, value: Record<string, any>) => Record<string, any>) | undefined;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers["x-vault-token"], "synthetic-loopback-only");
      const prefix = "/v1/delosecrets/data/";
      const path = decodeURIComponent(req.url ?? "");
      assert.ok(path.startsWith(prefix), "fixture accepts only KV-v2 data operations");
      const key = path.slice(prefix.length);
      operations.push({ method: req.method!, key });
      res.setHeader("content-type", "application/json");
      if (req.method === "GET") {
        if (!values.has(key)) { res.writeHead(404); res.end("{}"); return; }
        let data = structuredClone(values.get(key)!);
        if (distortRead) data = distortRead(key, data);
        res.end(JSON.stringify({ data: { data, metadata: { version: versions.get(key) } } })); return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      if (req.method === "POST") {
        const input = JSON.parse(Buffer.concat(chunks).toString());
        if (beforeWrite) await beforeWrite(key);
        const version = versions.get(key) ?? 0;
        if (input.options?.cas !== undefined && input.options.cas !== version) {
          res.writeHead(400); res.end('{"errors":["check-and-set parameter did not match the current version"]}'); return;
        }
        values.set(key, input.data); versions.set(key, version + 1);
        res.end(JSON.stringify({ data: { version: version + 1 } })); return;
      }
      if (req.method === "DELETE") { values.delete(key); res.writeHead(204); res.end(); return; }
      res.writeHead(405); res.end("{}");
    } catch { res.writeHead(500); res.end('{"errors":["synthetic fixture rejected request"]}'); }
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  await mkdir(join(home, ".config/zshyzsh/bin"), { recursive: true });
  await mkdir(join(home, ".config/op"), { recursive: true });
  // Execute the installed router bytes directly, not a copied replacement.
  await symlink(join(homedir(), ".config/zshyzsh/bin/op-router"), join(home, ".config/zshyzsh/bin/op-router"));
  await writeFile(join(home, "synthetic-token"), "synthetic-loopback-only", { mode: 0o600 });
  await writeFile(join(home, ".config/op/router.json"), JSON.stringify({
    mode: "primary", // adapters MUST override to sole; /bin/false is the fallback
    bao_addr: `http://127.0.0.1:${address.port}`, token_file: join(home, "synthetic-token"),
    mount: "delosecrets", vault: { name: "DeLoSecrets" },
  }));
  await writeFile(join(home, "registry.json"), '{"version":1,"devices":{}}', { mode: 0o600 });
  return {
    home, values, operations, db: join(home, "enrollment.sqlite"), registry: join(home, "registry.json"),
    options: { home },
    beforeWrite(fn: typeof beforeWrite) { beforeWrite = fn; },
    distortRead(fn: typeof distortRead) { distortRead = fn; },
    async close() {
      server.closeAllConnections();
      await new Promise<void>(r => server.close(() => r()));
      await rm(home, { recursive: true, force: true });
    },
  };
}

/** All child environments are allowlists, not {...process.env}. IPC carries
 * synthetic proof/credential material; argv, env, stdout and stderr do not.
 */
export function launch(home: string, input: Record<string, unknown>) {
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), processFixture], {
    env: { HOME: home, PATH: "/usr/bin:/bin", TMPDIR: process.env.TMPDIR! },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  const messages: any[] = [];
  // Warnings/stack text may be consumed but are never retained or returned.
  child.stderr!.resume();
  child.on("message", m => messages.push(m));
  const exited = new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
  child.send({ ...input, owner: ownerModule, home });
  return {
    child, messages, exited,
    async stage(name: string) {
      await until(() => messages.some(m => m.stage === name) || child.exitCode !== null || child.signalCode !== null);
      const message = messages.find(m => m.stage === name);
      assert.ok(message, "fixture exited before requested stage");
      return message;
    },
    go() { child.send({ go: true }); },
    async outcome() {
      const exit = await exited;
      return { exit, message: messages.find(m => m.result) };
    },
    async result() {
      // Classify AFTER exit: the previous code evaluated diagnostics before
      // awaiting the child and mislabeled later failures "unclassified".
      const exit = await exited;
      const failure = messages.find(m => m.result === "fixture_failed")?.failure;
      const phase = ["store_startup", "busy_handler", "wal", "schema"].includes(failure?.phase) ? failure.phase : "unknown";
      const reason = ["sqlite_busy", "sqlite_locked", "filesystem", "unclassified"].includes(failure?.reason) ? failure.reason : "unclassified";
      assert.equal(exit, 0, `fixture process failed (${phase}/${reason})`);
      const message = messages.find(m => m.result); assert.ok(message); return message;
    },
    async kill() { child.kill("SIGKILL"); await exited; },
  };
}
export async function ownerAuthorize(home: string, registry: string, bearer: string) {
  const script = `import importlib.util,json,sys
s=importlib.util.spec_from_file_location('device_registry',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
r=json.load(sys.stdin);print(json.dumps(m.authorize(sys.argv[2],r['bearer'])))`;
  const p = spawn("/usr/bin/python3", ["-I", "-B", "-c", script, ownerModule, registry], {
    env: { HOME: home, PATH: "/usr/bin:/bin" }, stdio: ["pipe", "pipe", "ignore"],
  });
  let output = ""; p.stdout.on("data", d => { output += d.toString(); });
  p.stdin.end(JSON.stringify({ bearer }));
  assert.equal(await new Promise(r => p.once("close", r)), 0);
  return JSON.parse(output) as string | null;
}
