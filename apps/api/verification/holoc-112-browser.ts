import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { request as httpRequest } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import ts from "typescript";
import Fastify from "fastify";
import { registerHttpPolicy } from "../src/http-policy.js";
import { genesisPrivateReadGuard } from "../src/genesis-private-read-auth.js";

if (!process.env.PLAYWRIGHT_MODULE || !process.env.CHROMIUM_PATH || !process.env.TMPDIR) throw new Error("Set PLAYWRIGHT_MODULE, CHROMIUM_PATH and isolated TMPDIR");
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE);
const port = await new Promise<number>(resolve => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const n = (s.address() as { port: number }).port; s.close(() => resolve(n)); }); });
const origin = `http://127.0.0.1:${port}`;
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = { ...rsa.publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256", use: "sig" };
const now = Math.floor(Date.now() / 1000);
const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const tokenFor = (claims: Record<string, unknown> = {}) => {
  const data = `${encode({ alg: "RS256", kid: "fixture" })}.${encode({ iss: "https://accounts.google.com", aud: "fixture-audience", exp: now + 300, iat: now, email_verified: true, email: "operator@example.test", ...claims })}`;
  return `${data}.${sign("RSA-SHA256", Buffer.from(data), rsa.privateKey).toString("base64url")}`;
};
const token = tokenFor();
const app = Fastify(); let reads = 0; let apiRequests = 0; const observed: Array<{ origin?: string; url: string }> = [];
registerHttpPolicy(app);
const guard = genesisPrivateReadGuard({ origin, auth: { audience: "fixture-audience", operators: ["operator@example.test"], keys: async () => ({ keys: [key] }) } });
app.addHook("onRequest", async req => { apiRequests++; observed.push({ origin: req.headers.origin, url: req.raw.url ?? "" }); });
app.get("/api/modules/genesis/roster", { onRequest: guard }, async () => { reads++; return { clients: [{ id: "synthetic" }] }; });
app.get("/api/modules/genesis/clients/:clientId/context", { onRequest: guard }, async req => { reads++; return { client_id: (req.params as { clientId: string }).clientId }; });
const api = await app.listen({ port: 0, host: "127.0.0.1" });
const web = spawn("./node_modules/.bin/next", ["dev", "--hostname", "127.0.0.1", "-p", String(port)], { cwd: "../../apps/web", env: { ...process.env, HOLOCENE_API_INTERNAL_URL: api, HOLOCENE_AUTO_GOOGLE_AUDIENCE: "fixture-audience", HOLOCENE_AUTO_OPERATOR_EMAIL: "operator@example.test", HOLOCENE_AUTO_OPERATOR_ORIGIN: origin }, stdio: ["ignore", "pipe", "pipe"] });
let webOutput = ""; web.stdout.on("data", b => { webOutput += b; }); web.stderr.on("data", b => { webOutput += b; });
try {
  for (let i = 0; ; i++) { if (web.exitCode !== null) throw new Error(`Next exited: ${webOutput}`); try { await fetch(origin); break; } catch { if (i === 100) throw new Error(`Next timeout: ${webOutput}`); await delay(300); } }
  for (const method of ["GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const result = await new Promise<{ status: number; cache: string | undefined; cors: string | undefined }>((resolve, reject) => {
      const req = httpRequest(origin, { method, path: "/api/operator-private-read", headers: { origin } }, res => { res.resume(); resolve({ status: res.statusCode ?? 0, cache: res.headers["cache-control"], cors: res.headers["access-control-allow-origin"] }); });
      req.on("error", reject); req.end();
    });
    assert.equal(result.status, 405, method); assert.equal(result.cache, "private, no-store"); assert.equal(result.cors, undefined); assert.equal(apiRequests, 0);
  }
  const slow = await new Promise<{ status: number; cache: string | undefined }>((resolve, reject) => {
    const req = httpRequest(origin, { method: "POST", path: "/api/operator-private-read", headers: { origin, authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": "100" } }, res => { res.resume(); resolve({ status: res.statusCode ?? 0, cache: res.headers["cache-control"] }); req.destroy(); });
    req.on("error", reject); req.write("{");
  });
  assert.equal(slow.status, 503); assert.equal(slow.cache, "private, no-store"); assert.equal(apiRequests, 0);
  console.log("PASS: Next socket method denials and incomplete body deadline, no API requests");
  const socketPost = (target: string, requestedPath: string) => new Promise<number>((resolve, reject) => {
    const body = JSON.stringify({ path: requestedPath });
    const req = httpRequest(origin, { method: "POST", path: target, headers: { origin, authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, res => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on("error", reject); req.end(body);
  });
  const badTarget = await socketPost("/api/%6fperator-private-read", "/api/modules/genesis/roster?");
  assert.notEqual(badTarget, 200); assert.equal(reads, 0);
  const normalizedTarget = await socketPost("/api/%6fperator-private-read", "/api/modules/genesis/roster");
  console.log(`Raw socket encoded endpoint + canonical semantic target: HTTP ${normalizedTarget}`);
  assert.equal(normalizedTarget, 404); assert.equal(reads, 0);
  const helper = await readFile("../web/app/operator-auth/operator-auth.ts", "utf8");
  const js = ts.transpileModule(helper, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage(); let browserOrigin: string | undefined;
    page.on("request", (req: { url(): string; headers(): Record<string, string> }) => { if (req.url() === `${origin}/api/operator-private-read`) browserOrigin = req.headers().origin; });
    await page.route("**/*", async (route: any) => {
      const url = route.request().url();
      if (url === `${origin}/fixture`) return route.fulfill({ contentType: "text/html", body: `<div id="gis"></div><output id="result">waiting</output><script type="module">import {operatorSignIn,readGenesisPrivate} from '/fixture-helper.js'; await operatorSignIn(document.querySelector('#gis'),'fixture-audience',async token=>{const r=await readGenesisPrivate('/api/modules/genesis/roster',token); document.querySelector('#result').textContent=JSON.stringify({status:r.status,body:await r.json()});},()=>document.querySelector('#result').textContent='failed',new AbortController().signal);</script>` });
      if (url === `${origin}/fixture-helper.js`) return route.fulfill({ contentType: "text/javascript", body: js });
      if (url === "https://accounts.google.com/gsi/client") return route.fulfill({ contentType: "text/javascript", body: `window.google={accounts:{id:{initialize(o){window.gisCallback=o.callback},renderButton(el,o){let b=document.createElement('button');b.textContent='Synthetic Google sign-in';b.onclick=()=>window.gisCallback({state:o.state,credential:${JSON.stringify(token)}});el.append(b)}}}}` });
      if (url.startsWith(origin + "/")) return route.continue();
      return route.abort();
    });
    await page.goto(`${origin}/fixture`); await page.getByRole("button", { name: "Synthetic Google sign-in" }).click();
    await page.waitForFunction(() => document.querySelector("#result")?.textContent?.includes('"status":200'));
    assert.deepEqual(JSON.parse(await page.locator("#result").innerText()), { status: 200, body: { clients: [{ id: "synthetic" }] } });
    assert.equal(reads, 1); assert.equal(browserOrigin, origin); assert.equal(observed.at(-1)?.origin, origin);
    const rejectedPaths = ["/api/modules/genesis/roster?", "/api/modules/genesis/roster/", "/api/modules/genesis/%72oster", "/api/modules/genesis/clients/a%3Ab/context"];
    for (const bad of rejectedPaths) {
      const status = await page.evaluate(async ({p, credential}: {p: string; credential: string}) => (await fetch('/api/operator-private-read', { method:'POST', headers: { 'content-type':'application/json', authorization:`Bearer ${credential}` }, body:JSON.stringify({path:p}) })).status, {p: bad, credential: token});
      assert.equal(status, 400); assert.equal(reads, 1);
    }
    for (const identity of ["bad", tokenFor({ exp: now - 1 }), tokenFor({ aud: "other" }), tokenFor({ email: "other@example.test" })]) {
      const status = await page.evaluate(async (credential: string) => (await fetch('/api/operator-private-read', { method:'POST', headers: { 'content-type':'application/json', authorization:`Bearer ${credential}` }, body:JSON.stringify({path:'/api/modules/genesis/roster'}) })).status, identity);
      assert.equal(status, 403); assert.equal(reads, 1);
    }
    const direct = await page.evaluate(async (credential: string) => { const r = await fetch('/api/modules/genesis/roster', { headers: { authorization: `Bearer ${credential}` } }); return r.status; }, token);
    assert.equal(direct, 403); assert.equal(observed.at(-1)?.origin, undefined); assert.equal(reads, 1);
    const context = await page.evaluate(async (credential: string) => { const r = await fetch('/api/operator-private-read', { method:'POST', headers: { 'content-type':'application/json', authorization:`Bearer ${credential}` }, body:JSON.stringify({path:'/api/modules/genesis/clients/a:b/context'}) }); return [r.status, await r.json()]; }, token);
    assert.deepEqual(context, [200, { client_id: "a:b" }]); assert.equal(reads, 2);
    console.log("PASS: GIS callback -> browser POST -> Next -> independent API verifier -> synthetic roster; GET lacked Origin and denied; colon context succeeded");
  } finally { await browser.close(); }
} finally { web.kill("SIGTERM"); await app.close(); }
