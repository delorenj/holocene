// Isolated built page with fake native effects. Not Honda, audio, or installed-app proof.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
const dist = resolve(process.env.PAD_TEST_DIST)
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
try {
  const context = await browser.newContext()
  const page = await context.newPage()
  const denied = []
  await page.route('**/*', async route => {
    const u = new URL(route.request().url())
    if (u.origin !== 'http://fixture.invalid') { denied.push(u.href); return route.abort() }
    const path = u.pathname === '/' ? '/index.html' : u.pathname
    if (path !== '/index.html' && !/^\/assets\/[-\w.]+$/.test(path)) { denied.push(u.href); return route.abort() }
    return route.fulfill({ body: await readFile(resolve(dist, '.' + path)), contentType: path.endsWith('.js') ? 'text/javascript' : 'text/html' })
  })
  await page.addInitScript(() => {
    window.__calls = []; window.__events = []; window.__spoken = []; window.__hnDigestNonce = 'fixture'
    window.HoloceneNative = {
      hostState: () => JSON.stringify({ driving:true, noText:true, noVideo:true, noKeyboard:true, noSetup:true, maxItems:1, maxLabel:8 }),
      speakUi: text => window.__spoken.push(text),
      padEvent: raw => window.__events.push(JSON.parse(raw)),
      beginCapture: () => window.__calls.push({ forbidden:'capture' }),
      focusRequest: (id, method, path, raw) => {
        const body = raw ? JSON.parse(raw) : null
        window.__calls.push({method,path,body})
        const answer = path.endsWith('/panes') ? {panes:[{key:'pane-a',pmName:'Alpha',tabName:'One'},{key:'pane-b',pmName:'Beta',tabName:'Two'}]} : {ok:true,text:'fixture summary'}
        queueMicrotask(() => window.__hnFocusReply(id,{status:200,body:answer}))
      },
    }
  })
  await page.goto('http://fixture.invalid/?surface=wingman')
  await page.waitForFunction(() => typeof window.__hnControl === 'function' && window.__calls.some(c => c.path === '/api/wingman/panes'))
  await page.waitForTimeout(100)
  await page.evaluate(() => window.__hnControl({action:'select_next'}))
  await page.waitForFunction(() => window.__events.some(e => e.t === 'selected' && e.id === 'pane-b'))
  await page.evaluate(() => window.__hnControl({action:'menu'}))
  await page.waitForFunction(() => window.__spoken.some(s => s.includes('Summary for Beta')))
  await page.evaluate(() => window.__hnControl({action:'toggle_record'}))
  await page.waitForFunction(() => window.__calls.some(c => c.path === '/api/wingman/summary'))
  const calls = await page.evaluate(() => window.__calls)
  assert.deepEqual(calls.filter(c => c.path === '/api/wingman/summary'), [{method:'POST',path:'/api/wingman/summary',body:{key:'pane-b'}}])
  assert.equal(calls.filter(c => c.forbidden || c.path?.includes('/crank/')).length,0)
  assert.deepEqual(denied,[])
  await context.close()
  console.log('PASS built Wingman page: selected pane-b, opened menu, one fake Summary request bound to pane-b; no capture or crank. Native Activity not joined in this test.')
} finally { await browser.close() }
