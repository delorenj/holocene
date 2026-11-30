// The reader thread runs apps/api/dist/project-activity-worker.js in production, a path the tsx-based
// tests never touch (import.meta.url ends in .ts there). This compiles the reader with the package's
// own tsconfig into a scratch outDir and drives the compiled worker through the compiled client.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { verifyCausationGetCases, verifyCausationWindowSlide } from "./project-activity-causation-fixtures.js";

const api = join(dirname(fileURLToPath(import.meta.url)), "..");

test("HOLOC-81 compiled worker: dist reader answers through the thread, then shutdown removes its scratch", async () => {
  // Under node_modules so the compiled files resolve workspace packages exactly like dist/.
  const cache = join(api, "node_modules", ".cache"); mkdirSync(cache, { recursive: true });
  const build = mkdtempSync(join(cache, "holoc81-compiled-")), out = join(build, "out"), data = mkdtempSync(join(cache, "holoc81-data-"));
  try {
    writeFileSync(join(build, "tsconfig.json"), JSON.stringify({
      extends: join(api, "tsconfig.json"),
      compilerOptions: { outDir: out, rootDir: join(api, "src"), incremental: false, declaration: false, declarationMap: false },
      include: [], files: ["project-activity-worker.ts", "project-activity-work.ts", "event-store.ts", "project-activity.ts"].map((f) => join(api, "src", f)),
    }));
    execFileSync(process.execPath, [createRequire(import.meta.url).resolve("typescript/bin/tsc"), "-p", join(build, "tsconfig.json")], { stdio: "pipe" });
    assert.ok(existsSync(join(out, "project-activity-worker.js")), "the worker was compiled");
    const { EventStore } = await import(pathToFileURL(join(out, "event-store.js")).href);
    const { workerWork } = await import(pathToFileURL(join(out, "project-activity-work.js")).href);
    const now = Date.now(), store = new EventStore(join(data, "events.sqlite3"));
    for (let i = 0; i < 3; i++) {
      const e = { id: `compiled-${i}`, type: "bloodbank.agent.tool.completed", time: new Date(now - 1000 * (i + 1)).toISOString(), producer: "hermes-agent:fixture", data: { working_directory: "/repos/alpha" } };
      store.ingest({ stream: "PRIVATE_TEST", sequence: i + 1, subject: e.type, data: Buffer.from(JSON.stringify(e)) });
    }
    const base = join(data, "tmp"); mkdirSync(base);
    const reader = workerWork(store.path, { scratchBase: base });
    const req = { fromIso: new Date(now - 3 * 86400000).toISOString(), nowMs: now, projects: [{ id: "alpha", name: "alpha", repoPath: "/repos/alpha", indexed: true }] };
    try {
      let answer = await reader.request(req);
      for (let i = 0; !answer.complete && i < 50; i++) answer = await reader.request(req);
      assert.equal(answer.complete, true);
      assert.equal(answer.rows, 3);
      assert.equal(answer.summary.byProject.get("alpha")?.facts, 3);
      assert.equal(readdirSync(base).length, 1, "the compiled worker holds one scratch directory");
    } finally { await reader.close(); store.close(); }
    assert.deepEqual(readdirSync(base), []);
    // Repeat the review failures and positive controls through the compiled
    // registered GET and .js worker, not merely the source/tsx branch.
    const runtime = await import(pathToFileURL(join(out, "project-activity.js")).href);
    await verifyCausationGetCases(runtime, EventStore, false);
    await verifyCausationGetCases(runtime, EventStore, true);
    await verifyCausationWindowSlide(runtime, EventStore, false);
    await verifyCausationWindowSlide(runtime, EventStore, true);
  } finally { rmSync(build, { recursive: true, force: true }); rmSync(data, { recursive: true, force: true }); }
});
