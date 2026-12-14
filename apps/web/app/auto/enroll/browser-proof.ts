import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

async function main() {
if (!process.env.PLAYWRIGHT_MODULE || !process.env.CHROMIUM_PATH || !process.env.TMPDIR) throw new Error("Set PLAYWRIGHT_MODULE, CHROMIUM_PATH and TMPDIR");
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE);
const requireApi = createRequire(new URL("../../../../api/package.json", import.meta.url));
const Fastify = requireApi("fastify");
const { EnrollmentStore } = requireApi("./src/auto-enrollment-store.ts");
const { enrollmentTranscript } = requireApi("./src/auto-enrollment-proof.ts");
const { registerAutoEnrollmentRoutes } = requireApi("./src/auto-enrollment-routes.ts");
const { registerHttpPolicy } = requireApi("./src/http-policy.ts");
const port = await new Promise<number>(resolve => { const server = createServer(); server.listen(0, "127.0.0.1", () => { const port = (server.address() as { port: number }).port; server.close(() => resolve(port)); }); });
const origin = `http://127.0.0.1:${port}`;
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...rsa.publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256", use: "sig" };
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function token(email: string) {
  const now = Math.floor(Date.now() / 1000);
  const data = `${encode({ alg: "RS256", kid: "fixture" })}.${encode({ iss: "https://accounts.google.com", aud: "synthetic-audience", email, email_verified: true, iat: now, exp: now + 600 })}`;
  return `${data}.${sign("RSA-SHA256", Buffer.from(data), rsa.privateKey).toString("base64url")}`;
}
let clock = Date.now();
const store = new EnrollmentStore(":memory:", () => clock);
function createCode() {
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const begin = store.begin(key.publicKey.export({ type: "spki", format: "der" }).toString("base64url"));
  const proof = sign("sha256", enrollmentTranscript("create", begin.request_id, begin.challenge), key.privateKey).toString("base64url");
  return store.confirm(begin.request_id, proof).code as string;
}
const app = Fastify();
registerHttpPolicy(app);
await registerAutoEnrollmentRoutes(app, { store, issuer: { issue: async () => { throw new Error("unexpected credential issuance"); } }, registry: { enroll: async () => { throw new Error("unexpected registry enrollment"); } }, operatorOrigin: origin, auth: { audience: "synthetic-audience", operators: ["operator@example.test"], keys: async () => ({ keys: [jwk] }) } });
const api = await app.listen({ port: 0, host: "127.0.0.1" });
const web = spawn("./node_modules/.bin/next", ["dev", "--hostname", "127.0.0.1", "-p", String(port)], { cwd: process.cwd(), env: { ...process.env, HOLOCENE_API_INTERNAL_URL: api, HOLOCENE_AUTO_GOOGLE_AUDIENCE: "synthetic-audience", NEXT_TELEMETRY_DISABLED: "1" }, stdio: ["ignore", "pipe", "pipe"] });
let output = ""; web.stdout.on("data", chunk => { output += chunk; }); web.stderr.on("data", chunk => { output += chunk; });
try {
  for (let i = 0; ; i++) { if (web.exitCode !== null) throw new Error(`Next exited: ${output}`); try { await fetch(`${origin}/auto/enroll`); break; } catch { if (i === 100) throw new Error(`Next timeout: ${output}`); await delay(300); } }
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors: string[] = []; const writes: string[] = []; let requests = 0;
    page.on("console", (message: { text(): string }) => { errors.push(message.text()); });
    page.on("request", (request: { url(): string; method(): string; postData(): string | null }) => { if (request.url() === `${origin}/api/auto-enrollment/approve`) { requests++; writes.push(request.postData() ?? ""); } });
    await page.route("**/*", async (route: any) => {
      const url = route.request().url();
      if (url === "https://accounts.google.com/gsi/client") return route.fulfill({ contentType: "text/javascript", body: `window.google={accounts:{id:{initialize(o){window.testCallback=o.callback},renderButton(el,o){window.testStates=(window.testStates||[]).concat(o.state);const b=document.createElement('button');b.textContent='Synthetic sign in';b.onclick=()=>window.testCallback({state:o.state,credential:window.testToken});el.append(b)}}}}` });
      if (url.startsWith(origin + "/")) return route.continue();
      return route.abort();
    });
    await page.goto(`${origin}/auto/enroll`);
    const anonymously = await page.evaluate(async () => (await fetch('/api/auto-enrollment/approve', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:'00000000'})})).status);
    assert.equal(anonymously, 403);
    requests = 0; writes.length = 0;
    const enter = async (value: string) => { await page.getByLabel("Installation code").fill(value); await page.getByRole("button", { name: "Continue", exact: true }).click(); await page.getByRole("button", { name: "Synthetic sign in" }).waitFor(); };
    const setToken = async (value: string) => page.evaluate((v: string) => { (window as any).testToken = v; }, value);
    const operatorToken = token("operator@example.test");
    const outsiderToken = token("other@example.test");
    const code = createCode();
    await enter(code);
    const firstState = await page.evaluate(() => (window as any).testStates.at(-1));
    await page.getByRole("button", { name: "Change code" }).click();
    await enter(code);
    await page.evaluate((state: string) => (window as any).testCallback({ state, credential: (window as any).testToken }), firstState);
    assert.equal(requests, 0, "stale attempt must not send");
    await setToken(outsiderToken);
    await page.getByRole("button", { name: "Synthetic sign in" }).click();
    await page.getByRole("alert").getByText(/Approval was denied/).waitFor();
    assert.equal(requests, 1);
    await enter(code); await setToken(operatorToken);
    await page.getByRole("button", { name: "Synthetic sign in" }).click();
    await page.getByRole("heading", { name: "Approval sent" }).waitFor();
    assert.deepEqual(JSON.parse(writes.at(-1)!), { code });
    await page.getByRole("button", { name: "Approve another installation" }).click();
    await enter(code); await page.getByRole("button", { name: "Synthetic sign in" }).click();
    await page.getByRole("alert").getByText(/invalid, expired or already used/).waitFor();
    const expired = createCode(); clock += 600001;
    await enter(expired); await page.getByRole("button", { name: "Synthetic sign in" }).click();
    await page.getByRole("alert").getByText(/invalid, expired or already used/).waitFor();
    const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage }, cookies: document.cookie }));
    for (const value of [code, expired, operatorToken, outsiderToken]) {
      assert.ok(!storage.includes(value), "code and synthetic identities must not persist in browser storage");
      assert.ok(!errors.some(line => line.includes(value)), "code and synthetic identities must not appear in console");
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "phone viewport must not overflow");
    assert.ok(requests > 0);
    assert.ok(writes.every(body => { const parsed = JSON.parse(body); return Object.keys(parsed).length === 1 && typeof parsed.code === "string"; }), "approval payload contains only the code");
    console.log("PASS: phone Chromium actual Next rewrite and HOLOC-105 Fastify/store: anonymous and nonoperator denial; stale sign-in rejected; synthetic operator approval; used and expired retry; no code or identity in storage/console; no horizontal overflow");
    console.log(`PASS: ${requests} approval requests, all synthetic; issuer and registry never invoked`);
  } finally { await browser.close(); }
} finally { web.kill("SIGTERM"); await app.close(); store.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
