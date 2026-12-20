import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowanceText, headroomCards, headroomTier, money, percent, pivot, surfaceText } from './gateway-model';
import { runAction } from './write-client';
test('formatting never invents missing figures', () => { assert.equal(money(null), 'Unknown'); assert.equal(money(.001), '<$0.01'); assert.equal(money(1.234), '$1.23'); assert.equal(percent(1,0), 'Unknown'); assert.equal(percent(9,10), '90.0%'); });
test('surfaces expose counts and failures', () => { assert.equal(surfaceText({id:'x',label:'x',strategy:'mixed',counts:{auto:68,metered:1}}), '68 auto · 1 metered'); assert.match(surfaceText({id:'x',label:'x',strategy:null,error:'down'}), /Unknown/); });
test('rollups order by period and strategy', () => { const base = { requests:1,failed:0,costUsd:1,inputTokens:1,outputTokens:1,cacheReadTokens:0 }; assert.deepEqual(pivot([{...base, strategy:'b',day:'2026-01-02'}, {...base,strategy:'a',day:'2026-01-01'}],'day').map(r=>r.period), ['2026-01-01','2026-01-02']); });
test('allowance never presents stale capacity as current', () => { const now = Date.parse('2026-12-20T12:00:00Z'); const a = { plan:'kimi', remainingPercent:75, observedAt:'2026-12-20T11:59:00Z', resetAt:'2027-01-01T00:00:00Z', observedAgeSeconds:60, stale:false }; assert.match(allowanceText(a,now), /75.0% remaining · Current · observed 60s ago/); assert.match(allowanceText(a,now+700000), /Headroom unknown · Stale/); assert.match(allowanceText({...a,resetAt:'2026-12-01T00:00:00Z'},now), /Headroom unknown · Stale/); });
test('action client posts JSON and parses errors', async () => { let sent = ''; const mock = (async (_url: string | URL | Request, init?: RequestInit) => { sent = String(init?.body); return new Response(JSON.stringify({ok:true,command:'tokies',exitCode:0,result:{},previewId:'id'})); }) as typeof fetch; const reply = await runAction({action:'use',mode:'preview',strategy:'auto'},mock); assert.equal(JSON.parse(sent).strategy, 'auto'); assert.equal(reply.previewId,'id'); await assert.rejects(() => runAction({action:'sweep',mode:'preview'}, (async () => new Response(JSON.stringify({detail:'Denied'}),{status:403})) as typeof fetch), /Denied/); });

test('headroom tiers split each band into thirds', () => {
  assert.deepEqual(headroomTier(95), { tier:'green', shade:'high' });
  assert.deepEqual(headroomTier(55), { tier:'green', shade:'medium' });
  assert.deepEqual(headroomTier(30), { tier:'green', shade:'low' });
  assert.deepEqual(headroomTier(25), { tier:'yellow', shade:'high' });
  assert.deepEqual(headroomTier(10), { tier:'yellow', shade:'low' });
  assert.deepEqual(headroomTier(7), { tier:'red', shade:'high' });
  assert.deepEqual(headroomTier(0), { tier:'red', shade:'low' });
  assert.deepEqual(headroomTier(null), { tier:'unknown', shade:null });
});
test('headroom shows only the longest current window per account, green to red', () => {
  const r = (account: string, window: string, remainingPercent: number | null, stale = false) => ({ plan:'p', account, window, remainingPercent, observedAgeSeconds:30, stale });
  const cards = headroomCards([
    r('claude-personal','five_hour',100), r('claude-personal','weekly',7),
    r('claude-damien','five_hour',96), r('claude-damien','weekly',34),
    r('kimi','monthly',null,true), r('kimi','weekly',2), r('kimi','monthly',0.2),
    r('zai','weekly',20),
    r('gone','weekly',null,true),
  ]);
  assert.deepEqual(cards.map(c => [c.label, c.window, c.tier]), [
    ['claude-damien','weekly','green'], ['zai','weekly','yellow'], ['claude-personal','weekly','red'], ['kimi','monthly','red'], ['gone','weekly','unknown'],
  ]);
  assert.equal(cards[3].percent, 0.2);
});
