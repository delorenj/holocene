// Actual Next application QA, attached only to a workspace-owned loopback Chrome.
import { repairChecks } from "./repair-browser-checks.mjs";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
const [endpoint, base, output] = process.argv.slice(2);
if (!endpoint || !base || !output?.startsWith("/")) throw Error("Usage: node browser-check.mjs <workspace-loopback-CDP> <Next-loopback-base> <absolute-output-dir>");
for (const url of [endpoint, base]) assert.equal(new URL(url).hostname, "127.0.0.1");
await mkdir(output, { recursive: true });
const get = async (path) => { const r = await fetch(base + path); assert.equal(r.status, 200, path); return r.json(); };
const control = async (body = {}) => { const r = await fetch(base + "/api/modules/fixture/control", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); assert.equal(r.status, 200); return r.json(); };
const provenance = await get("/api/modules/fixture/provenance");
assert.match(provenance.fixture, /NOT live/);
if (process.env.HOLOC77_EXPECT_SHA) { assert.equal(provenance.sha, process.env.HOLOC77_EXPECT_SHA); assert.equal(provenance.dirty, false); assert.ok(provenance.nextBuildId); }
const targets = () => fetch(endpoint + "/json/list").then((r) => r.json());
const target = (await targets()).find((t) => t.type === "page" && t.url.startsWith(base));
assert.ok(target, "Open candidate in workspace-owned Chrome first");
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { socket.addEventListener("open", r, { once: true }); socket.addEventListener("error", j, { once: true }); });
let next = 0;
const pending = new Map(), errors = [], requests = [], results = [];
socket.addEventListener("message", ({ data }) => {
  const m = JSON.parse(data);
  if (m.id) { const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result); } }
  if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails);
  if (m.method === "Network.requestWillBeSent") requests.push({ url: m.params.request.url, method: m.params.request.method });
});
const cdp = (method, params = {}) => new Promise((resolve, reject) => { const id = ++next; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
const ev = async (expression) => { const r = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
const wait = async (expression, message = expression, ms = 12000) => { const until = Date.now() + ms; do { if (await ev(expression)) return; await new Promise((r) => setTimeout(r, 100)); } while (Date.now() < until); throw Error("Timed out: " + message); };
const nav = async (path, ready) => { await cdp("Page.navigate", { url: base + path }); await wait(`location.href===${JSON.stringify(base + path)} && ${ready}`, path); };
const click = async (selector, button = "left", modifiers = 0) => {
  const p = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing control '+${JSON.stringify(selector)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", button, modifiers, clickCount: 1, ...p });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", button, modifiers, clickCount: 1, ...p });
};
const button = async (text) => { await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(e=>e.textContent===${JSON.stringify(text)});if(!b)throw Error('Missing button '+${JSON.stringify(text)});b.dataset.qaAction='target'})()`); await click('[data-qa-action="target"]'); await ev("document.querySelector('[data-qa-action]')?.removeAttribute('data-qa-action')"); };
const key = async (key, code, n) => {
  // Chrome needs the character payload for native button activation, not only the key code.
  const text = key === "Enter" ? "\r" : key === " " ? " " : undefined;
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: n, ...(text ? { text, unmodifiedText: text } : {}) });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: n });
};
const select = async (id) => { await ev(`(()=>{const s=document.querySelector('.hierarchy-selector select');s.value=${JSON.stringify(id)};s.dispatchEvent(new Event('change',{bubbles:true}))})()`); await wait(`document.querySelector('.project-hierarchy')?.dataset.selection===${JSON.stringify(id)}`); };
const check = async (name, screenshot = true) => {
  const state = await ev(`({url:location.href,width:innerWidth,scrollWidth:document.documentElement.scrollWidth,headings:[...document.querySelectorAll('h1,h2,h3')].map(e=>e.textContent),selection:document.querySelector('.project-hierarchy')?.dataset.selection,fact:document.querySelector('.activity-marker[aria-pressed=true]')?.dataset.factId})`);
  if (await ev("!!document.querySelector('.hierarchy-scene')")) {
    state.fit = await ev(`(()=>{const v=document.querySelector('.hierarchy-viewport').getBoundingClientRect(),s=document.querySelector('.hierarchy-scene'),m=new DOMMatrix(getComputedStyle(s).transform),b=JSON.parse(s.dataset.fitBounds),ids=JSON.parse(s.dataset.fitIds),f=[...document.querySelectorAll('button')].find(e=>e.textContent==='Fit all');return {bounds:{left:v.left+b.x*m.a+m.e,top:v.top+b.y*m.d+m.f,right:v.left+(b.x+b.width)*m.a+m.e,bottom:v.top+(b.y+b.height)*m.d+m.f},viewport:{left:v.left,top:v.top,right:v.right,bottom:v.bottom},ids,selectedVisible:!!s.querySelector('[data-node-id="'+document.querySelector('.project-hierarchy').dataset.selection+'"]'),fitOutside:!s.contains(f)}})()`);
    const { bounds: b, viewport: v } = state.fit;
    assert.ok([b.left,b.top,b.right,b.bottom].every(Number.isFinite), name + ': finite fit');
    assert.ok(b.left >= v.left - 1 && b.top >= v.top - 1 && b.right <= v.right + 1 && b.bottom <= v.bottom + 1, name + ': full descendant bounds fit');
    assert.ok(state.fit.selectedVisible && state.fit.fitOutside, name + ': selected node and outside-scene Fit all');
  }
  assert.ok(state.scrollWidth <= state.width, name + ": no document overflow " + JSON.stringify(state));
  results.push({ name, ...state });
  if (screenshot) { const r = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); await writeFile(resolve(output, name + ".png"), Buffer.from(r.data, "base64")); }
  return state;
};
try {
  await cdp("Runtime.enable"); await cdp("Page.enable"); await cdp("Network.enable");
  // Existing signed proxy remains unchanged. Only this loopback QA browser supplies a synthetic edge identity.
  await cdp("Network.setExtraHTTPHeaders", { headers: { "x-forwarded-user": "reviewer@fixture.invalid" } });
  await control({ reset: true });
  assert.equal((await fetch(base + '/api/projects/alpha/home')).status, 401, 'existing signed home proxy still denies missing edge identity');
  await ev("localStorage.setItem('holocene.hub.theme','ledger')");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp("Emulation.setEmulatedMedia", { features: [] });
  await nav("/?view=agents", "!!document.querySelector('[data-project-id=\"alpha\"]')");
  const list = await get("/api/modules/project-activity");
  assert.deepEqual(await ev("[...document.querySelectorAll('[data-project-id]')].map(e=>e.dataset.projectId)"), list.projects.map((p) => p.id));
  assert.equal(list.projects.length, 6); assert.equal(list.projects.at(-1).id, "crank-only");
  assert.equal(await ev("!!document.querySelector('[aria-label=\"Agent canvas\"]')"), false);
  assert.match(await ev("document.body.innerText"), /Synthetic.*NOT live/);
  for (const [id, text] of [["alpha", "Launch"], ["beta", "Polish"], ["default-mode", "confirmed absent · default"], ["invalid-mode", "Unavailable"], ["steady-mode", "steady alias"], ["crank-only", "Unknown — no attributable work observed"]]) assert.ok(await ev(`document.querySelector('[data-project-id="${id}"]').innerText.includes(${JSON.stringify(text)})`));
  await check("recent-complete-union");
  await click('.hub-theme'); await wait("document.querySelector('.hub-root').dataset.theme==='ledger-night'");
  await check('recent-night'); await click('.hub-theme'); await wait("document.querySelector('.hub-root').dataset.theme==='ledger'");
  await ev("window.qaRow=document.querySelector('[data-project-id=\"alpha\"]');document.querySelector('[data-project-id=\"alpha\"] a').focus()");
  await control({ reorder: true });
  await wait("document.querySelector('[data-project-id]')?.dataset.projectId==='beta'", "automatic polling reorders", 25000);
  assert.equal(await ev("qaRow===document.querySelector('[data-project-id=\"alpha\"]')"), true, "keyed node retained");
  assert.equal(await ev("document.activeElement.closest('[data-project-id]')?.dataset.projectId"), "alpha");
  await check("recent-poll-reorder-focus-stable");
  await control({ down: ["registry", "crank", "events", "mode"] });
  await wait("document.querySelector('.activity-sources')?.innerText.includes('registry: stale')", "dated last-good source outage", 25000);
  assert.equal(await ev("document.querySelectorAll('[data-project-id]').length"), 6);
  assert.match(await ev("document.querySelector('[data-project-id=\"crank-only\"]').innerText"), /last known/);
  await check("recent-source-outage-last-good");
  await control(); await wait("document.querySelector('.activity-sources')?.innerText.includes('registry: ok')", "automatic recovery", 25000);
  await check("recent-source-recovery");
  await control({ down: ["activity"] }); await button("Refresh projects");
  await wait("document.querySelector('[role=status]')?.innerText.includes('Project activity unavailable')");
  assert.equal(await ev("document.querySelectorAll('[data-project-id]').length"), 6); await check("transport-outage-last-good");
  await nav("/?view=agents", "document.body.innerText.includes('Project activity unavailable')");
  assert.equal(await ev("document.querySelectorAll('[data-project-id]').length"), 0); await check("first-read-transport-unavailable");
  await control(); await wait("document.querySelectorAll('[data-project-id]').length===6", "first-read automatic recovery", 25000);
  // Native Ctrl and middle click: browser page targets, not synthetic click handlers.
  for (const [name, btn, mods] of [["ctrl", "left", 2], ["middle", "middle", 0]]) {
    const before = new Set((await targets()).map((t) => t.id));
    await click('[data-project-id="alpha"] a', btn, mods);
    let opened; for (let i = 0; i < 40; i++) { opened = (await targets()).find((t) => !before.has(t.id) && t.url === base + "/projects/alpha"); if (opened) break; await new Promise((r) => setTimeout(r, 100)); }
    assert.ok(opened, name + " creates native canonical project page");
    assert.equal(await ev("location.pathname"), "/");
    results.push({ name: "native-" + name, url: opened.url }); await cdp("Target.closeTarget", { targetId: opened.id });
  }
  await ev("document.querySelector('[data-project-id=\"alpha\"] a').focus()"); await key("Tab", "Tab", 9); // actual keyboard modality
  await ev("document.querySelector('[data-project-id=\"alpha\"] a').focus()");
  assert.equal(await ev("document.activeElement.matches(':focus-visible')"), true);
  assert.ok(parseFloat(await ev("getComputedStyle(document.activeElement).outlineWidth")) >= 2);
  await key("Enter", "Enter", 13);
  await wait("location.pathname==='/projects/alpha' && document.querySelectorAll('.activity-marker').length===4 && !!document.querySelector('#project-walks')");
  assert.match(await ev("document.body.innerText"), /Synthetic walkthrough/);
  const history = await cdp("Page.getNavigationHistory");
  await cdp("Page.navigateToHistoryEntry", { entryId: history.entries[history.currentIndex - 1].id });
  await wait("location.pathname==='/' && !!document.querySelector('[data-project-id=\"alpha\"]')");
  await cdp("Page.navigateToHistoryEntry", { entryId: history.entries[history.currentIndex].id });
  await wait("location.pathname==='/projects/alpha' && !!document.querySelector('.activity-track')");
  await check("keyboard-native-project-history");
  // Default 24h timeline and explicit actual projection GET.
  const timeline = await get("/api/modules/project-activity/alpha/timeline?window=24h");
  assert.equal(timeline.work.length, 4); assert.equal(timeline.work[2].outcome, "failed");
  assert.equal(await ev("document.querySelector('.activity-windows [aria-pressed=true]').textContent"), "24h");
  await click('.activity-marker.is-failed'); await wait("document.querySelector('.activity-detail')?.innerText.includes('bloodbank.agent.tool.completed')");
  await ev("document.querySelector('.activity-marker:not(.is-failed)').focus()"); await key('Enter','Enter',13);
  await wait("document.querySelector('.activity-marker[aria-pressed=true]')?.dataset.factId==='alpha-0'");
  await click('.activity-marker.is-failed');
  await click('.hub-theme'); await wait("document.querySelector('.hub-root').dataset.theme==='ledger-night'"); await check('timeline-night');
  await click('.hub-theme'); await wait("document.querySelector('.hub-root').dataset.theme==='ledger'");
  assert.match(await ev("document.querySelector('.activity-detail').innerText"), /director/);
  assert.equal(await ev("document.querySelectorAll('.activity-gap.is-quiet').length"), 0, "production model does not invent observation");
  await control({ observedCoverage: true }); await button("Refresh activity");
  await wait("!!document.querySelector('.activity-gap.is-quiet')");
  assert.equal(await ev("document.querySelector('.activity-gap.is-quiet').style.width"), "25%");
  assert.equal(await ev("document.querySelector('.activity-gap.is-unknown').style.width"), "75%");
  for (const [width, height, label] of [[1440, 1000, "desktop"], [390, 844, "phone390"], [320, 740, "phone320"]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
    await wait("innerWidth===" + width);
    await ev("document.querySelector('.activity-track').scrollIntoView({block:'center'})");
    const metrics = await ev(`(()=>{const t=document.querySelector('.activity-track'),r=t.getBoundingClientRect();return [...t.querySelectorAll('button')].map(e=>({id:e.dataset.factId,left:parseFloat(e.style.left),x:(e.getBoundingClientRect().left+e.getBoundingClientRect().width/2-r.left-1)/(r.width-2)*100,width:e.getBoundingClientRect().width,label:e.getAttribute('aria-label')}))})()`);
    for (const m of metrics) { assert.ok(Math.abs(m.x - m.left) < .7, label + " proportional marker " + JSON.stringify(m)); assert.ok(m.width >= 44); assert.ok(m.label); }
    assert.ok(metrics[2].left - metrics[1].left > 60, "16h gap remains proportional");
    await click('.activity-marker.is-failed'); await check(label + "-timeline24h");
    await button("1h"); await wait("document.querySelectorAll('.activity-marker').length===1"); await check(label + "-timeline1h");
    assert.match(await ev("document.querySelector('.activity-detail').innerText"), /outside this bounded window/);
    await button("3d"); await wait("document.querySelectorAll('.activity-marker').length===4"); await check(label + "-timeline3d");
    await button("24h"); await wait("document.querySelectorAll('.activity-marker').length===4");
    assert.equal(await ev("document.querySelector('.activity-marker[aria-pressed=true]')?.dataset.factId"), "alpha-2");
  }
  await control({ down: ["events", "crank"], reorder: true });
  await wait("document.querySelector('.activity-sources')?.innerText.includes('events: down')", "timeline poll outage", 25000);
  assert.equal(await ev("document.querySelector('.activity-marker[aria-pressed=true]')?.dataset.factId"), "alpha-2");
  assert.ok(await ev("!!document.querySelector('#project-walks')")); await check("timeline-outage-preserves-selection-catalog");
  await control(); await wait("document.querySelector('.activity-sources')?.innerText.includes('events: ok')", "timeline recovery", 25000);
  await control({ down: ["catalog"] }); await button("Refresh catalog");
  await wait("!!document.querySelector('.project-alert')"); assert.equal(await ev("document.querySelectorAll('.activity-marker').length"), 4);
  await check("catalog-outage-does-not-break-activity");
  await control(); await button("Retry"); await wait("!document.querySelector('.project-alert')");
  // Existing catalog revision link is canonical and unchanged; never capture or Send.
  assert.equal(await ev("document.querySelector('.project-rev-link').getAttribute('href')"), "/projects/alpha/review/" + "b".repeat(64));
  await nav("/projects/crank-only", "!!document.querySelector('.activity-track')");
  assert.equal(await ev("document.querySelectorAll('.activity-marker').length"), 0);
  assert.ok(await ev("document.querySelector('.activity-metadata').textContent.includes('not work')"));
  await check("crank-only-metadata-not-work");
  for (const [width, height, label] of [[1440, 1000, "desktop"], [390, 844, "phone390"], [320, 740, "phone320"]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
    await nav("/?view=agents", "!!document.querySelector('[data-project-id=\"alpha\"]')"); await check(label + "-recent");
    await click('a[href="/?view=agents&agents=hierarchy"]'); await wait("!!document.querySelector('[data-node-id=\"project:quiet\"]')");
    const directory = await get("/api/modules/project-activity/registered"); assert.equal(directory.projects.length, 7);
    for (const p of directory.projects) assert.ok(await ev(`!!document.querySelector('[data-node-id="project:${p.id}"]')`));
    await select("project:quiet"); await check(label + "-quiet-project-fit");
    await control({ reorder: true }); await wait("document.querySelector('[aria-label=\"Organizational hierarchy\"] [role=status]').innerText.includes('Registry: ok')");
    await new Promise((r) => setTimeout(r, 5500)); assert.equal(await ev("document.querySelector('.project-hierarchy').dataset.selection"), "project:quiet");
    await select("agent:director"); await control({ down: ["org"] });
    await wait("document.querySelector('[aria-label=\"Organizational hierarchy\"] [role=status]').innerText.includes('organization: unavailable')", "org outage", 25000);
    assert.equal(await ev("document.querySelector('.project-hierarchy').dataset.selection"), "agent:director"); await check(label + "-hierarchy-outage");
    await control(); await wait("!document.querySelector('[aria-label=\"Organizational hierarchy\"] [role=status]').innerText.includes('organization: unavailable')", "org recovery", 25000);
    await button("Fit all"); await wait("document.querySelector('.project-hierarchy').dataset.selection==='ceo'"); await check(label + "-hierarchy-fit-all");
    await button("Hide inspector"); await check(label + "-hierarchy-inspector-closed");
  }
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await select("project:quiet"); assert.equal(await ev("getComputedStyle(document.querySelector('.hierarchy-scene')).transitionDuration"), "0s"); await check("hierarchy-reduced-motion");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await nav("/?view=agents&focus=director", "!!document.querySelector('[aria-label=\"Selected agent\"]')");
  assert.equal(await ev("!!document.querySelector('#recent-projects')"), false); await check("existing-agent-focus-deep-link");
  await nav("/?view=projects", "!!document.querySelector('.hub-canvas')"); await check("existing-project-dependency-map");
  await nav("/projects/alpha", "!!document.querySelector('.activity-track')");
  assert.equal(await ev("getComputedStyle(document.querySelector('.activity-marker')).transitionDuration"), "0s"); await check("timeline-reduced-motion");
  await repairChecks({ cdp, ev, nav, wait, click, key, button, control, get, targets, check, base, results });
  assert.deepEqual(errors, [], "no browser runtime exceptions");
  assert.ok(requests.every((r) => r.method === "GET"), "UI is read-only; no capture, annotation, Send or other mutation requests");
  assert.ok(requests.every((r) => r.url.startsWith(base) || r.url.startsWith("data:")), "candidate browser requested no operational or external sources");
} finally {
  await writeFile(resolve(output, "browser-results.json"), JSON.stringify({ provenance, checks: results.length, errors, requests, results }, null, 2)); socket.close();
}
console.log(JSON.stringify({ checks: results.length, runtimeExceptions: errors.length, provenance, output }));
