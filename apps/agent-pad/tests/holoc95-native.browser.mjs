// HOLOC-95 native-half residuals that cross into the page: isolated Chromium, built assets, every native effect a fixture.
// This is NOT Honda, permission-dialog, audible-speaker or Play-trust proof.
import assert from 'node:assert/strict'
import { rig, command, choose, browser, server, errors } from './driving-fixture.mjs'

const cancels = page => page.evaluate(() => window.__calls.filter(c => c.op === 'cancel-start').length)
const events = page => page.evaluate(() => window.__events)

// Starts a native note whose start the host never answers (the system permission dialog is open), on a controllable clock.
async function pendingStart() {
  const r = await rig('pad', 'parked')
  await r.page.waitForSelector('[data-agent=alpha]')
  await r.page.locator('[data-agent=alpha]').click()
  await r.page.clock.install()
  await r.page.evaluate(() => { window.__deferStart = true })
  await command(r.page, 'toggle_record')
  await r.page.waitForFunction(() => window.__attempt)
  return r
}

const only = process.env.HOLOC95_ONLY // run one group (used to prove each fails on the pre-fix build)
const on = name => !only || only === name
try {
  if (on('sr2')) {
    // SR-2: the 20 s start watchdog must not cancel the attempt while the permission dialog is the driver's to answer.
    const { page, context } = await pendingStart()
    await page.evaluate(() => window.__hnCapturePermission(window.__attempt, 'pending'))
    await page.clock.fastForward(60_000)
    assert.equal(await cancels(page), 0, 'watchdog cancelled the attempt while the permission dialog was open')
    await page.evaluate(() => window.__hnCaptureStarted(window.__attempt, false, 'permission_granted_retry'))
    await command(page, 'select_next')
    assert.ok((await events(page)).some(e => e.t === 'ready' && e.reason === 'permission_granted_retry'), 'late grant lost its ready event')
    assert.equal(await cancels(page), 0, 'a late answer was followed by a cancel')
    await context.close()
  }
  if (on('sr2')) {
    // Bounded: the page does not wait on a dialog for ever. The host ends a real attempt itself; this is the safety net.
    const { page, context } = await pendingStart()
    await page.evaluate(() => window.__hnCapturePermission(window.__attempt, 'pending'))
    await page.clock.fastForward(60_000)
    assert.equal(await cancels(page), 0)
    await page.clock.fastForward(70_000)
    assert.equal(await cancels(page), 1, 'a dialog that never answers must still release the attempt at the ceiling')
    await context.close()
  }
  if (on('sr2')) {
    // Unchanged: no pending signal (a host that never answered) still times out at 20 s; a stale attempt id extends nothing.
    for (const stale of [false, true]) {
      const { page, context } = await pendingStart()
      if (stale) await page.evaluate(() => window.__hnCapturePermission('pad:someone-else', 'pending'))
      await page.clock.fastForward(19_000)
      assert.equal(await cancels(page), 0)
      await page.clock.fastForward(2_000)
      assert.equal(await cancels(page), 1, `no live pending signal must keep the 20 s watchdog (stale=${stale})`)
      await context.close()
    }
  }
  if (on('sr2')) console.log('PASS SR-2 page start watchdog: pending permission suspends it to a bounded ceiling; no signal or a stale attempt keeps 20 s')

  if (on('fq3')) {
    // F-Q3: one owner speaks a capture state. The host says it natively and tells the page; the page stays quiet for that
    // exact message, and still speaks it when told the host did not (or when an older host says nothing).
    const { page, context } = await rig('wingman', 'driving')
    await page.waitForFunction(() => window.__calls.some(c => c.path?.endsWith('/projects')))
    const count = text => page.evaluate(text => window.__spoken.filter(s => s === text).length, text)
    await page.evaluate(() => window.__hnFocusCaptureState('Capture state one.', true)); await page.waitForTimeout(80)
    assert.equal(await count('Capture state one.'), 0, 'page repeated a capture state the host already spoke')
    await page.evaluate(() => window.__hnFocusCaptureState('Capture state two.', false)); await page.waitForTimeout(80)
    assert.equal(await count('Capture state two.'), 1, 'page stayed silent for a state the host did not speak')
    await page.evaluate(() => window.__hnFocusCaptureState('Capture state three.')); await page.waitForTimeout(80)
    assert.equal(await count('Capture state three.'), 1, 'an older host (no flag) lost the page note')
    await page.evaluate(() => window.__hnFocusCaptureState('Capture state one.', true)); await page.waitForTimeout(80)
    await page.evaluate(() => window.__hnFocusCaptureState('Capture state four.')); await page.waitForTimeout(80)
    assert.equal(await count('Capture state one.'), 0, 'host-spoken marker leaked onto a later message')
    assert.equal(await count('Capture state four.'), 1)
    await context.close()
    console.log('PASS F-Q3 Wingman capture state: spoken by one owner (host-told skip, host-silent or older-host speak)')
  }

  if (on('fq5')) {
    // F-Q5: the Wingman page reports whether anything is open, so the host can hand a mapped Cancel back to the radio.
    const { page, context } = await rig('wingman', 'driving')
    await page.waitForFunction(() => window.__calls.some(c => c.path?.endsWith('/projects')))
    const last = async () => (await events(page)).filter(e => e.t === 'menu_state').at(-1)?.reason
    assert.equal(await last(), 'closed', 'the page must report its menu state on mount (an older page never does)')
    await command(page, 'menu')
    assert.equal(await last(), 'open')
    await command(page, 'select_next')
    assert.equal(await last(), 'open')
    await command(page, 'cancel')
    assert.equal(await last(), 'closed', 'Cancel closes the menu and says so')
    const sent = (await events(page)).filter(e => e.t === 'menu_state').length
    await command(page, 'cancel')
    assert.equal((await events(page)).filter(e => e.t === 'menu_state').length, sent, 'unchanged state is not re-sent')
    await context.close()
    console.log('PASS F-Q5 Wingman menu state: reported closed on mount, open with the menu, closed on Cancel, never re-sent unchanged')
  }

  if (on('fq3cancel')) {
    // F-Q3 (round 4): a page-initiated Cancel ("Cancel spoken capture", a Cancel key) is also said by exactly one side. The real host
    // answers asynchronously: it speaks the state natively and flags the callback as spoken. A host that stays silent (an older one,
    // or a cancel with no live capture) leaves the page to speak it.
    const MSG = 'Capture cancelled; nothing delivered.'
    for (const [name, host] of [['sync flagged answer', 'sync'], ['5 ms flagged answer', 5], ['20 ms flagged answer', 20], ['250 ms flagged answer', 250],
      ['host stays silent', 'silent'], ['older host, unflagged answer', 'older']]) {
      const { page, context } = await rig('wingman', 'driving')
      await page.waitForFunction(() => window.__calls.some(c => c.path?.endsWith('/projects')))
      await page.evaluate(host => {
        const N = window.HoloceneNative
        N.captureFocus = () => { window.__hnFocusCaptureState('Listening…', false) }
        N.cancelFocus = () => {
          if (host === 'silent') return
          const answer = () => {
            if (host === 'older') { window.__hnFocusCaptureState('Capture cancelled; nothing delivered.'); return }
            window.__spoken.push('HOST:Capture cancelled; nothing delivered.')
            window.__hnFocusCaptureState('Capture cancelled; nothing delivered.', true)
          }
          if (host === 'sync') answer(); else setTimeout(answer, host === 'older' ? 0 : host)
        }
      }, host)
      await choose(page, 'Record focus draft')
      await page.waitForTimeout(100)
      const before = await page.evaluate(() => window.__spoken.length)
      await command(page, 'cancel')
      await page.waitForTimeout(900)
      const heard = (await page.evaluate(b => window.__spoken.slice(b), before)).filter(t => t === MSG || t === 'HOST:' + MSG)
      assert.equal(heard.length, 1, `cancel was spoken ${heard.length} times (${name}): ${JSON.stringify(heard)}`)
      await context.close()
    }
    // A later, different state is never swallowed by the cancel bookkeeping.
    const { page, context } = await rig('wingman', 'driving')
    await page.waitForFunction(() => window.__calls.some(c => c.path?.endsWith('/projects')))
    await page.evaluate(() => { window.HoloceneNative.cancelFocus = () => { window.__hnFocusCaptureState('Capture cancelled; nothing delivered.', true) } })
    await choose(page, 'Record focus draft'); await command(page, 'cancel'); await page.waitForTimeout(700)
    await page.evaluate(() => window.__hnFocusCaptureState('Capture state five.')); await page.waitForTimeout(80)
    assert.equal(await page.evaluate(() => window.__spoken.filter(t => t === 'Capture state five.').length), 1, 'a state after a cancel was lost')
    await context.close()
    console.log('PASS F-Q3 page-initiated cancel: spoken once whether the host answers at once, late, unflagged or not at all')
  }

  if (on('n4')) {
    // N4 (round 4): Replay on a selection whose digest is not loaded says its outcome aloud on every path. The wait stays armed until the host
    // says "playing" (silent, success) or "unavailable"; a host that refuses without a phase is caught by the 8 s timer; a hidden screen,
    // which the native bridge cannot speak to, ends the wait quietly instead of queueing a cue nobody can hear.
    const AFTER = 'Refreshing the summary.'
    async function replay(kind, { hidden = false, latency = 20, run = 9_000, probeAt = 0 } = {}) {
      const r = await rig('pad', 'driving')
      await r.page.waitForSelector('.tile'); await r.page.waitForTimeout(80)
      await r.page.clock.install()
      await r.page.evaluate(({ kind, hidden, latency }) => {
        window.HoloceneNative.selectDigest = agent => setTimeout(() => window.__hnDigest(agent, { agentId: agent, status: 'available', text: 'alpha finished',
          sourceSessionId: 'session-1', digestId: 'a'.repeat(64), sourceAt: new Date().toISOString() }), hidden ? 300 : 0)
        window.HoloceneNative.playSummary = agent => {
          window.__calls.push({ op: 'summary' })
          if (kind === 'silent') return // a silent refusal: busy, untrusted, not fresh (no phase at all)
          // 'stalled': the host says loading and then never answers. Otherwise the terminal phase arrives after the render latency.
          setTimeout(() => { window.__hnSummary(agent, 'loading'); if (kind !== 'stalled') setTimeout(() => { window.__hnSummary(agent, kind); if (kind === 'playing') window.__spoken.push('HOST:summary audio') }, latency) })
        }
        window.__spoken.length = 0
      }, { kind, hidden, latency })
      await choose(r.page, 'Replay selected session summary')
      if (hidden) await r.page.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }))
      if (!hidden) await r.page.waitForFunction(() => window.__calls.some(c => c.op === 'summary'))
      else await r.page.waitForTimeout(700) // the digest (300 ms on the page clock) arrives while the screen is hidden
      // runFor fires timers in order (a fastForward would jump past a slow render's timers), so the wait and the render interleave as they do live.
      let early = []
      if (probeAt) { await r.page.clock.runFor(probeAt); await r.page.waitForTimeout(30); early = await r.page.evaluate(() => window.__spoken.slice()) }
      await r.page.clock.runFor(run - probeAt)
      await r.page.waitForTimeout(50)
      const spoken = await r.page.evaluate(() => window.__spoken.slice())
      const calls = await r.page.evaluate(() => window.__calls.filter(c => c.op === 'summary').length)
      await r.context.close()
      return { after: spoken.slice(spoken.indexOf(AFTER) + 1), spoken, calls, early: early.slice(early.indexOf(AFTER) + 1) }
    }
    const said = after => after.filter(t => /unavailable|Nothing played/i.test(t))
    const failed = await replay('unavailable')
    assert.equal(failed.calls, 1)
    assert.deepEqual(said(failed.after), ['Summary voice unavailable. Nothing played.'], `a summary the host could not play was never said aloud: ${JSON.stringify(failed.spoken)}`)
    const refused = await replay('silent')
    assert.equal(refused.calls, 1)
    assert.deepEqual(said(refused.after), ['Summary voice unavailable. Nothing played.'], `a summary the host silently refused was never said aloud: ${JSON.stringify(refused.spoken)}`)
    const played = await replay('playing')
    assert.equal(played.calls, 1)
    assert.deepEqual(said(played.after), [], `a summary that played was followed by a false "unavailable": ${JSON.stringify(played.spoken)}`)
    // R4-N4-FALSE-UNAVAILABLE: a real render takes 8-19 s and the native fetch is allowed 30 s; a slow summary that then plays is never called unavailable.
    for (const latency of [7_900, 12_000, 25_000]) {
      const slow = await replay('playing', { latency, run: latency + 2_000 })
      assert.equal(slow.calls, 1)
      assert.deepEqual(said(slow.after), [], `a summary that took ${latency} ms to render was called unavailable before it played: ${JSON.stringify(slow.spoken)}`)
      assert.ok(slow.spoken.includes('HOST:summary audio'), `the slow summary never played (${latency} ms): ${JSON.stringify(slow.spoken)}`)
    }
    // ...and a host that says "loading" and then goes silent is still answered aloud, once the host's own 30 s budget has clearly passed.
    const stalled = await replay('stalled', { run: 36_000, probeAt: 20_000 })
    assert.deepEqual(said(stalled.early), [], `a render still inside the host's budget was called unavailable: ${JSON.stringify(stalled.early)}`)
    assert.deepEqual(said(stalled.after), ['Summary voice unavailable. Nothing played.'], `a stalled summary was never said aloud: ${JSON.stringify(stalled.spoken)}`)
    const hiddenRun = await replay('playing', { hidden: true })
    assert.equal(hiddenRun.calls, 0, 'a hidden screen asked the host to play')
    assert.ok(!hiddenRun.spoken.some(t => /held while the screen is hidden/i.test(t)), `an unhearable hidden-screen cue was queued: ${JSON.stringify(hiddenRun.spoken)}`)
    assert.deepEqual(said(hiddenRun.after), [], 'the hidden wait did not end quietly')
    console.log('PASS N4 refresh-and-replay: a failed or refused summary is said aloud, a playing one is not contradicted, a hidden screen ends quietly')
  }
  assert.deepEqual(errors, [])
} finally { await browser.close(); await new Promise(done => server.close(done)) }
