// Local-only synthetic browser proof: no real identity, credentials, or network calls.
// Run against an explicitly synthetic loopback fixture and owned Chromium CDP.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
const [endpoint, base, output] = process.argv.slice(2);
for (const u of [endpoint, base]) assert.equal(new URL(u).hostname, '127.0.0.1');
assert.ok(output?.startsWith('/')); await mkdir(output, { recursive: true });
const targets = await (await fetch(endpoint + '/json/list')).json();
const page = targets.find(x => x.type === 'page'); assert.ok(page);
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
let seq=0; const pending=new Map(); ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p[1](Error(JSON.stringify(m.error))):p[0](m.result)}}};
const c=(method,params={})=>new Promise((r,j)=>{const id=++seq;pending.set(id,[r,j]);ws.send(JSON.stringify({id,method,params}))});
const ev=async expression=>{const r=await c('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value};
const wait=async q=>{for(let i=0;i<200;i++){if(await ev(q))return;await new Promise(r=>setTimeout(r,100))}throw Error('timeout '+q)};
const key=async()=>{await c('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});await c('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13})};
const install = `(() => {
 let callback; window.google={accounts:{id:{initialize(o){callback=o.callback},renderButton(el,o){const b=document.createElement('button');b.textContent='Synthetic operator sign-in';b.onclick=()=>callback({state:o.state,credential:'synthetic-local-token'});el.append(b)}}}};
 const original=window.fetch; window.qaHold=false;window.qaRequests=[];window.qaReleases=[];
 window.fetch=(url,opts={})=>{if(String(url)!=='/api/operator-private-read')return original(url,opts); const path=JSON.parse(opts.body).path; if(!/^\\/api\\/modules\\/project-activity\\/[a-z0-9._-]+\\/source\\/(1h|24h|3d)\\/[A-Za-z0-9:._-]+$/.test(path)||opts.headers.authorization!=='Bearer synthetic-local-token')throw Error('unexpected synthetic request');
 const parts=path.split('/'), projectId=parts[4],id=parts[7]; window.qaRequests.push(path);
 const payload={projectId,id,type:'fixture.turn',at:new Date().toISOString(),actor:'<img src=x onerror=alert(1)>',basis:'path',kind:'turn',outcome:'completed',producer:'synthetic-producer',source:'synthetic-source',cursor:42,collectedAt:new Date().toISOString()};
 const response=()=>new Response(JSON.stringify(payload),{status:200,headers:{'content-type':'application/json'}});
 return window.qaHold?new Promise(resolve=>window.qaReleases.push(()=>resolve(response()))):Promise.resolve(response());};
})()`;
const open=async index=>{await wait("document.querySelectorAll('.activity-marker').length>=2");await ev(`document.querySelectorAll('.activity-marker')[${index}].focus()`);await key();await wait("!!document.querySelector('.activity-detail summary')");await ev("document.querySelector('.activity-detail summary').focus()");await key();await wait("!![...document.querySelectorAll('button')].find(b=>b.textContent==='Synthetic operator sign-in')");await ev("[...document.querySelectorAll('button')].find(b=>b.textContent==='Synthetic operator sign-in').click()");};
try {
 await c('Page.enable');await c('Runtime.enable');await c('Page.addScriptToEvaluateOnNewDocument',{source:install});
 await c('Page.navigate',{url:base+'/projects/alpha'});await wait("!!document.querySelector('.activity-marker')");
 for(const [name,width,height] of [['desktop',1440,1000],['phone',390,844]]){
  await c('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<500});
  if(name==='phone'){await c('Page.navigate',{url:base+'/projects/alpha'});await wait("!!document.querySelector('.activity-marker')");}
  await open(0);await wait("document.querySelector('[aria-label=\"Source record\"]')?.innerText.includes('synthetic-producer')");
  assert.equal(await ev("!!document.querySelector('[aria-label=\"Source record\"] img')"),false);
  assert.equal(await ev("document.documentElement.scrollWidth<=innerWidth"),true);
  assert.equal(await ev("[...document.querySelectorAll('a[href]')].every(a=>['http:','https:'].includes(a.protocol))"),true, 'safe link protocols');
  await ev("document.querySelector('[aria-label=\"Source record\"]').scrollIntoView({block:'center'})");
  const shot=await c('Page.captureScreenshot',{format:'png'});await writeFile(`${output}/${name}-source-success.png`,Buffer.from(shot.data,'base64'));
 }
 // Delayed fetch deliberately ignores AbortSignal so late resolution tests the UI guard.
 for(const change of ['window','fact','project']){
  await c('Page.navigate',{url:base+'/projects/alpha'});await wait("!!document.querySelector('.activity-marker')");
  await ev('window.qaHold=true');await open(0);await wait('window.qaReleases.length===1');
  if(change==='window')await ev("[...document.querySelectorAll('.activity-windows button')].find(b=>b.textContent==='1h').click()");
  if(change==='fact')await ev("document.querySelectorAll('.activity-marker')[1].click()");
  if(change==='project'){await c('Page.navigate',{url:base+'/projects/beta'});await wait("location.pathname==='/projects/beta'");}
  if(change!=='project')await ev('window.qaReleases[0]()');
  await new Promise(r=>setTimeout(r,300));
  assert.equal(await ev("!!document.querySelector('[aria-label=\"Source record\"]')"),false,change+' stale source');
 }
 console.log('synthetic authenticated success, keyboard desktop/phone, escaping and pending fact/window/project guards passed');
} finally {ws.close()}
