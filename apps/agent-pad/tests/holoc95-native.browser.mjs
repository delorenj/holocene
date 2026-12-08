// HOLOC-95 native-half residuals that cross into the page: isolated Chromium, built assets, every native effect a fixture.
// This is NOT Honda, permission-dialog, audible-speaker or Play-trust proof.
import assert from 'node:assert/strict'
import { rig, command, browser, server, errors } from './driving-fixture.mjs'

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
  assert.deepEqual(errors, [])
} finally { await browser.close(); await new Promise(done => server.close(done)) }
