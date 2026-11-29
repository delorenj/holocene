// Additional actual-Next regressions for the two independent P2 findings. No response interception.
import assert from "node:assert/strict";
export async function repairChecks({ cdp, ev, nav, wait, click, key, button, control, get, targets, check, base, results }) {
  const focused = "!!document.querySelector('[aria-label=\"Selected agent\"] .insp-project a')";
  const link = '[aria-label="Selected agent"] a.hub-btn.is-primary';
  for (const [width, height] of [[1440, 1000], [390, 844], [320, 740]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
    await control({ reset: true });
    await nav('/?view=agents&focus=director', focused);
    const controls = await ev(`([...document.querySelectorAll('[aria-label="Selected agent"] a')].filter(e=>e.textContent==='Fixture alpha'||e.textContent==='Open project').map(e=>({tag:e.tagName,href:e.getAttribute('href')})))`);
    assert.equal(controls.length, 2); assert.ok(controls.every((e) => e.tag === 'A' && e.href === '/projects/alpha'));
    for (const selector of ['.insp-project a', link]) for (const [name, btn, mods] of [["ctrl", "left", 2], ["middle", "middle", 0]]) {
      const before = new Set((await targets()).map((t) => t.id));
      await click(selector, btn, mods);
      let opened;
      for (let i = 0; i < 40; i++) { opened = (await targets()).find((t) => !before.has(t.id) && t.url === base + '/projects/alpha'); if (opened) break; await new Promise((r) => setTimeout(r, 100)); }
      assert.ok(opened, `focus ${width} ${selector} native ${name}`);
      assert.equal(await ev('location.search'), '?view=agents&focus=director');
      await cdp('Target.closeTarget', { targetId: opened.id });
    }
    await click('.insp-project a'); await wait("location.pathname==='/projects/alpha' && !!document.querySelector('.activity-track')");
    await ev('history.back()'); await wait("location.search==='?view=agents&focus=director' && !!document.querySelector('.insp-project a')");
    await ev(`document.querySelector(${JSON.stringify(link)}).focus()`); await key('Tab', 'Tab', 9);
    await ev(`document.querySelector(${JSON.stringify(link)}).focus()`); assert.equal(await ev("document.activeElement.matches(':focus-visible')"), true);
    await key('Enter', 'Enter', 13); await wait("location.pathname==='/projects/alpha' && !!document.querySelector('.activity-track')");
    await ev('history.back()'); await wait("location.search==='?view=agents&focus=director' && !!document.querySelector('.insp-project a')");
    await check(`repair-focus-native-${width}`);
    await click('[aria-label="Selected agent"] a[href="/?view=projects&focus=alpha"]');
    await wait("location.search==='?view=projects&focus=alpha' && !!document.querySelector('.hub-canvas')");
    await check(`repair-separate-dependency-map-${width}`);
  }
  const hitTargets = async () => {
    await ev("document.querySelector('.activity-track').scrollIntoView({block:'center'})");
    const boxes = await ev(`([...document.querySelectorAll('.activity-track button')].map(e=>{const r=e.getBoundingClientRect();return {id:e.dataset.factId||e.dataset.clusterIds,x:r.x,y:r.y,w:r.width,h:r.height,hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===e}}))`);
    for (let i = 0; i < boxes.length; i++) {
      const a = boxes[i]; assert.ok(a.hit && a.w >= 44 && a.h >= 44, JSON.stringify(a));
      for (const b of boxes.slice(i + 1)) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, 'no overlapping marker rectangles');
    }
    return boxes;
  };
  for (const [width, height] of [[1440, 1000], [390, 844], [320, 740]]) for (const burst of ['coincident', 'near', 'dense']) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
    await control({ burst });
    const count = burst === 'dense' ? 500 : 4;
    const timeline = await get('/api/modules/project-activity/alpha/timeline?window=24h');
    assert.equal(timeline.work.length, count); assert.equal(timeline.work.find((w) => w.id === burst + '-0').outcome, 'failed');
    await nav('/projects/alpha', "!!document.querySelector('.activity-cluster')");
    await wait(`JSON.parse(document.querySelector('.activity-cluster').dataset.clusterIds).length===${count}`);
    for (const window of ['24h', '1h', '3d']) {
      if (window !== '24h') await button(window);
      await wait(`document.querySelector('.activity-windows [aria-pressed=true]').textContent===${JSON.stringify(window)} && !!document.querySelector('.activity-cluster')`);
      await hitTargets();
      assert.match(await ev("document.querySelector('.activity-cluster').getAttribute('aria-label')"), /1 explicit failures/);
      await click('.activity-cluster'); await wait("!!document.querySelector('#activity-fact-picker')");
      assert.equal(await ev("document.querySelectorAll('[data-picker-fact-id]').length"), count);
      for (const index of count === 4 ? [0, 1, 2, 3] : [0, 499]) {
        const id = `${burst}-${index}`;
        await click(`[data-picker-fact-id="${id}"]`);
        await wait(`document.querySelector('.activity-detail').dataset.selectedFactId===${JSON.stringify(id)}`);
        assert.match(await ev("document.querySelector('.activity-detail').innerText"), index === 0 ? /Explicit failure/ : /Work fact/);
      }
      // Keyboard selection remains an ordinary native button, not only a pointer picker.
      await ev(`document.querySelector('[data-picker-fact-id="${burst}-0"]').focus()`); await key('Enter', 'Enter', 13);
      await wait(`document.querySelector('.activity-detail').dataset.selectedFactId==='${burst}-0'`);
      assert.ok(await ev(`([...document.querySelectorAll('details summary')].some(e=>e.textContent==='All ${count} retained work facts (keyboard list)'))`));
      await control({ reverseFacts: true }); await button('Refresh activity');
      await wait(`document.querySelector('.activity-detail').dataset.selectedFactId==='${burst}-0'`);
      await check(`repair-${burst}-${width}-${window}`);
      await button('Close fact picker');
    }
    await control({ down: ['events'] }); await button('Refresh activity');
    await wait("document.querySelector('.activity-sources').innerText.includes('events: down')");
    await hitTargets(); await click('.activity-cluster'); await click(`[data-picker-fact-id="${burst}-0"]`);
    assert.equal(await ev("document.querySelector('.activity-detail').dataset.selectedFactId"), `${burst}-0`);
    await control(); await button('Refresh activity'); await wait("document.querySelector('.activity-sources').innerText.includes('events: ok')");
    assert.equal(await ev("document.querySelector('.activity-detail').dataset.selectedFactId"), `${burst}-0`);
    results.push({ name: `repair-${burst}-${width}-poll-outage-identity`, count });
  }
  await control({ reset: true });
}
