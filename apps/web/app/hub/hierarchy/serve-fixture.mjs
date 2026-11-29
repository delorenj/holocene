// Private standalone Phase C harness; not a Next route and never starts API collectors.
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../../..");
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsx/package.json"))("esbuild");
const candidate = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const paths = readdirSync(here).filter((p) => /\.(ts|tsx|css|mjs|md)$/.test(p)).sort();
const hashes = Object.fromEntries(paths.map((p) => [p, createHash("sha256").update(readFileSync(resolve(here, p))).digest("hex")]));
const bundle = await build({ entryPoints: [resolve(here, "fixture.tsx")], bundle: true, write: false, outdir: here, jsx: "automatic", platform: "browser", format: "esm", define: { "process.env.NODE_ENV": '"production"' } });
const js = bundle.outputFiles.find((f) => f.path.endsWith(".js")).contents;
const css = bundle.outputFiles.find((f) => f.path.endsWith(".css")).contents;
const html = `<!doctype html><html lang="en" data-candidate="${candidate}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HOLOC-77 standalone hierarchy</title><link rel="stylesheet" href="/fixture.css"><style>
body{margin:0;background:#f1f0eb;color:#121210;font:14px/1.45 system-ui,sans-serif}main{padding:16px;min-height:100vh;box-sizing:border-box}h1{font:600 26px/1.2 Georgia,serif;margin:0}header p{overflow-wrap:anywhere}button,select{font:inherit;min-height:44px;padding:8px;border:1px solid #23231f;background:#fbfaf7;color:#121210}button,select{cursor:pointer}.fixture-controls{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}.fixture-controls label{display:flex;align-items:center;gap:8px}code{font-size:12px}.fixture[data-theme=night]{--ground:#1c1a17;--surface:#26231f;--ink:#ede7dd;--ink-3:#a59c8f;--pop:#ff6a4d;--line-strong:#b8afa1;background:var(--ground);color:var(--ink)}
</style></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`;
const assets = new Map([["/", ["text/html", html]], ["/fixture.js", ["text/javascript", js]], ["/fixture.css", ["text/css", css]], ["/candidate.json", ["application/json", JSON.stringify({ candidate, hashes, kind: "Phase C deterministic fixtures; not app integration" })]]]);
const server = createServer((req, res) => {
  const asset = assets.get(req.url ?? "");
  if (req.method !== "GET" || !asset) { res.writeHead(404); res.end("No operational API in this harness."); return; }
  res.writeHead(200, { "Content-Type": asset[0], "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'; img-src 'none'; frame-src 'none'; base-uri 'none'" });
  res.end(asset[1]);
});
const portArg = process.argv.indexOf("--port");
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 0;
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
server.listen(port, "127.0.0.1", () => console.log(JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, candidate, hashes })));
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => server.close(() => process.exit(0)));
