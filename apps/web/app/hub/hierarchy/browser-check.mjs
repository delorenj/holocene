// Attach ONLY to the workspace-owned loopback CDP endpoint supplied by the reviewer.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const [endpoint, base, output] = process.argv.slice(2);
if (!endpoint || !base || !output) throw new Error("Usage: node browser-check.mjs http://127.0.0.1:<CDP> http://127.0.0.1:<fixture> <absolute-evidence-dir>");
for (const u of [endpoint, base]) assert.equal(new URL(u).hostname, "127.0.0.1", "loopback only");
assert.ok(output.startsWith("/"), "absolute evidence path required");
await mkdir(output, { recursive: true });
const candidate = await (await fetch(`${base}/candidate.json`)).json();
const targets = await (await fetch(`${endpoint}/json/list`)).json();
const target = targets.find((t) => t.type === "page" && t.url.startsWith(base));
assert.ok(target, "Open fixture in workspace-owned browser first");
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { socket.addEventListener("open", res, { once: true }); socket.addEventListener("error", rej, { once: true }); });
let sequence = 0;
const pending = new Map(), errors = [], requests = [], results = [];
socket.addEventListener("message", ({ data }) => {
  const m = JSON.parse(data);
  if (m.id) { const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } }
  else if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.text);
  else if (m.method === "Network.requestWillBeSent") requests.push(m.params.request.url);
});
const cdp = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++sequence; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const r = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
  return r.result.value;
};
const settle = () => evaluate("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))))");
const click = async (selector) => {
  const p = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing control');e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...p });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...p });
  await settle();
};
const button = async (text) => {
  const index = await evaluate(`Array.from(document.querySelectorAll('button')).findIndex(e=>e.textContent===${JSON.stringify(text)})`);
  assert.ok(index >= 0, `button ${text}`);
  const selector = await evaluate(`(()=>{const b=Array.from(document.querySelectorAll('button'))[${index}];b.dataset.qaAction='target';return '[data-qa-action="target"]'})()`);
  await click(selector);
  await evaluate("document.querySelector('[data-qa-action]')?.removeAttribute('data-qa-action')");
};
const select = async (id) => {
  await evaluate(`(()=>{const s=document.querySelector('.hierarchy-selector select');s.value=${JSON.stringify(id)};s.dispatchEvent(new Event('change',{bubbles:true}))})()`); await settle();
};
const fixture = async (id) => {
  await evaluate(`(()=>{const s=document.querySelector('[aria-label="Fixture"]');s.value=${JSON.stringify(id)};s.dispatchEvent(new Event('change',{bubbles:true}))})()`); await settle();
};
const check = async (name, screenshot = false) => {
  const state = await evaluate(`(()=>{
    const v=document.querySelector('.hierarchy-viewport'),s=document.querySelector('.hierarchy-scene');
    if(!s)throw Error('No fitted scene');
    const r=v.getBoundingClientRect(),m=new DOMMatrix(getComputedStyle(s).transform),b=JSON.parse(s.dataset.fitBounds),ids=JSON.parse(s.dataset.fitIds);
    const transformed={left:r.left+b.x*m.a+m.e,top:r.top+b.y*m.d+m.f,right:r.left+(b.x+b.width)*m.a+m.e,bottom:r.top+(b.y+b.height)*m.d+m.f};
    const control=Array.from(document.querySelectorAll('button')).find(e=>e.textContent==='Fit all');
    const nodes=Array.from(s.querySelectorAll('[data-node-id]')).filter(e=>ids.includes(e.dataset.nodeId)).map(e=>{const q=e.getBoundingClientRect();return {id:e.dataset.nodeId,left:q.left,top:q.top,right:q.right,bottom:q.bottom}});
    return {selectedVisible:!!Array.from(s.querySelectorAll('[data-node-id]')).find(e=>e.dataset.nodeId===document.querySelector('.project-hierarchy').dataset.selection),selection:document.querySelector('.project-hierarchy').dataset.selection,ids,transformed,viewport:{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height},nodes,fitOutside:!s.contains(control),overflow:document.documentElement.scrollWidth>innerWidth,scale:m.a,inspector:!!document.querySelector('.hierarchy-inspector'),transform:getComputedStyle(s).transform};
  })()`);
  assert.equal(state.selectedVisible, true, `${name}: selected node is present in the actual DOM`);
  assert.equal(state.fitOutside, true, `${name}: Fit all is outside scene`);
  assert.equal(state.overflow, false, `${name}: no page overflow`);
  assert.ok(state.scale > 0 && Number.isFinite(state.scale), `${name}: finite scale`);
  for (const bounds of [state.transformed, ...state.nodes]) {
    assert.ok(bounds.left >= state.viewport.left - 0.6 && bounds.top >= state.viewport.top - 0.6 && bounds.right <= state.viewport.right + 0.6 && bounds.bottom <= state.viewport.bottom + 0.6, `${name}: target bounds fit ${JSON.stringify(bounds)}`);
  }
  results.push({ name, ...state });
  if (screenshot) {
    await evaluate("document.querySelector('.project-hierarchy').scrollIntoView({block:'start'})"); await settle();
    const shot = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    await writeFile(resolve(output, `${name}.png`), Buffer.from(shot.data, "base64"));
  }
  return state;
};
try {
  await cdp("Runtime.enable"); await cdp("Network.enable");
  await evaluate("localStorage.setItem('holocene.hub.agents.positions',JSON.stringify({'ceo':{x:999999,y:-999999},'director':{x:Infinity,y:NaN}}))");
  await cdp("Page.reload", { ignoreCache: true });
  await new Promise((r) => setTimeout(r, 250)); await settle();
  for (const [width, height, label] of [[1440, 1000, "desktop"], [390, 844, "phone"], [320, 740, "phone320"]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
    await settle(); await select("ceo");
    if (!await evaluate("!!document.querySelector('.hierarchy-inspector')")) await button("Show inspector");
    await check(`${label}-root-inspector-open`, true);
    await select("department:dept%3Aplatform"); const branch = await check(`${label}-branch-inspector-open`, true);
    assert.ok(branch.ids.includes("project:nested")); assert.ok(!branch.ids.includes("agent:commercial"));
    await button("Fold children"); const collapsed = await check(`${label}-collapsed`, true);
    assert.deepEqual(collapsed.ids, branch.ids); assert.equal(collapsed.transform, branch.transform);
    await button("Expand children"); await check(`${label}-expanded`);
    await button("Hide inspector"); await check(`${label}-branch-inspector-closed`, true);
    await select("project:quiet-project"); await check(`${label}-leaf-inspector-closed`, true);
    await select("project:quiet-project"); await check(`${label}-leaf-repeated`);
    await button("Fit all"); const all = await check(`${label}-fit-all`, true); assert.equal(all.selection, "ceo");
    await button("Show inspector"); await select("agent:quiet");
    await button("Toggle outer sidebar"); const sidebar = await check(`${label}-outer-sidebar`); assert.equal(sidebar.selection, "agent:quiet");
    await button("Toggle outer sidebar");
  }
  for (const [width, height, label] of [[1440, 1000, "desktop"], [390, 844, "phone"], [320, 740, "phone320"]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
    for (const open of [true, false]) {
      const suffix = `${label}-inspector-${open ? "open" : "closed"}`;
      await button("Reset R1 fixture"); await button("Fit all");
      if (!await evaluate("!!document.querySelector('.hierarchy-inspector')")) await button("Show inspector");
      await select("department:dept%3Acommercial"); await button("Fold children");
      await select("agent:nested"); await button("Fold children");
      await select("department:dept%3Aplatform"); await button("Fold children");
      if (!open) await button("Hide inspector");
      await button("Select reporting branch externally");
      const external = await check(`controlled-folded-selection-${suffix}`, true);
      assert.equal(external.selection, "agent:nested");
      assert.deepEqual(external.ids, ["agent:nested", "project:nested"]);
      assert.deepEqual(external.nodes.map((n) => n.id), ["agent:nested"], "selected branch stays folded while full descendants fit");
      assert.equal(await evaluate("!!document.querySelector('[data-node-id=\"project:commercial\"]')"), false, "unrelated branch stays folded");
      await select("department:dept%3Aplatform");
      assert.equal(await evaluate("!!document.querySelector('[data-node-id=\"agent:nested\"]')"), true, "revealed ancestor stays unfolded after selection leaves");
      await check(`controlled-reveal-persists-${suffix}`);

      await button("Reset R1 fixture"); await button("Fit all");
      if (!await evaluate("!!document.querySelector('.hierarchy-inspector')")) await button("Show inspector");
      await select("department:dept%3Acommercial"); await button("Fold children");
      await select("agent:nested"); await button("Fold children");
      const before = await check(`selected-before-reparent-${suffix}`);
      if (!open) await button("Hide inspector");
      await button("Toggle reporting parent");
      const moved = await check(`selected-reparent-folded-ancestor-${suffix}`, true);
      assert.equal(moved.selection, before.selection);
      assert.deepEqual(moved.ids, before.ids);
      assert.deepEqual(moved.nodes.map((n) => n.id), ["agent:nested"], "reparenting reveals target without unfolding its own children");
      await button("Fit all"); const all = await check(`reparent-fit-all-${suffix}`);
      assert.equal(all.selection, "ceo"); assert.equal(all.nodes.length, all.ids.length);
    }
  }
  await button("Reset R1 fixture"); await button("Fit all");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }); await settle();
  await select("diagnostics:unassigned"); const old = await check("before-data-update");
  await button("Add canonical project"); const updated = await check("data-update-refit", true);
  assert.equal(updated.selection, old.selection); assert.equal(updated.ids.length, old.ids.length + 1);
  await button("Hide canvas container"); await settle(); assert.equal(await evaluate("document.querySelector('.hierarchy-viewport').getBoundingClientRect().width"), 0);
  await button("Show canvas container"); await check("hidden-viewport-recovery");
  await button("Unknown selection"); const invalid = await check("unknown-selection", true); assert.equal(invalid.selection, "ceo");
  for (const name of ["wide", "deep", "empty", "missing"]) { await fixture(name); await button("Fit all"); await check(`${name}-root`, true); }
  await fixture("normal"); await button("Fit all");
  if (!await evaluate("!!document.querySelector('.hierarchy-inspector')")) await button("Show inspector");
  await button("Fold children"); const foldedRoot = await check("folded-root"); assert.ok(foldedRoot.ids.length > 1);
  await button("Fit all"); const recovered = await check("fit-all-expands-full-tree");
  assert.equal(recovered.nodes.length, recovered.ids.length);
  await click('[data-node-id="agent:quiet"]');
  assert.equal((await check("pointer-node-selection")).selection, "agent:quiet");
  const point = await evaluate(`(()=>{const n=document.querySelector('[data-node-id="agent:quiet"]'),r=n.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,left:n.style.left,top:n.style.top}})()`);
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, x: point.x, y: point.y });
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", button: "left", buttons: 1, x: point.x + 70, y: point.y + 30 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, x: point.x + 70, y: point.y + 30 });
  await settle();
  assert.deepEqual(await evaluate(`(()=>{const n=document.querySelector('[data-node-id="agent:quiet"]');return [n.style.left,n.style.top]})()`), [point.left, point.top]);
  // Browser keyboard activation, not a synthetic click handler call.
  await evaluate("document.querySelector('[data-node-id=\"agent:quiet\"]').focus()"); await settle();
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  assert.equal((await check("keyboard-enter-selection", true)).selection, "agent:quiet");
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 }); await settle();
  assert.equal((await check("keyboard-space-selection")).selection, "agent:quiet");
  const focus = await evaluate("getComputedStyle(document.activeElement).outlineWidth");
  assert.ok(parseFloat(focus) >= 2, "keyboard focus has visible outline");
  const positions = await evaluate("Array.from(document.querySelectorAll('[data-node-id]')).map(e=>[e.dataset.nodeId,e.style.left,e.style.top])");
  for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) { await cdp("Input.dispatchKeyEvent", { type: "keyDown", key }); await cdp("Input.dispatchKeyEvent", { type: "keyUp", key }); }
  await settle(); assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[data-node-id]')).map(e=>[e.dataset.nodeId,e.style.left,e.style.top])"), positions);
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await select("ceo"); await check("reduced-motion", true);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.hierarchy-scene')).transitionDuration"), "0s");
  await button("Toggle night theme"); await check("night-root", true);
  await evaluate("document.querySelector('.hierarchy-inspector button').focus()");
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }); await settle();
  assert.equal(await evaluate("!!document.querySelector('.hierarchy-inspector')"), false);
  assert.equal(await evaluate("document.activeElement.textContent"), "Fit all");
  assert.deepEqual(errors, [], "no runtime exceptions");
  assert.ok(requests.every((url) => url.startsWith(base) || url.startsWith("data:")), "fixture page requested no operational or external sources");
  console.log(JSON.stringify({ candidate, checks: results.length, runtimeExceptions: errors, requests, results }, null, 2));
  await writeFile(resolve(output, "browser-results.json"), JSON.stringify({ candidate, checks: results.length, runtimeExceptions: errors, requests, results }, null, 2));
} finally { socket.close(); }
