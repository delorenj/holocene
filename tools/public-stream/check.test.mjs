// Hermetic tests for the public-stream check: a fake Kapture (fetchImpl), a fake command runner and a fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decodeHtml, parseFrames, createTimeline, checkPublicStream, parseArgs } from './check.mjs';

const URL_ = 'https://holocene.test/api/modules/mobile-deploy-hub/stream';

// A fake Kapture tab on the stream. `frames` is the stream so far; `scheduled` frames appear once the clock reaches
// their time; a ping appears at 15 s unless `noPing`. `run('lease')` / `run('release')` takes `cmdMs` and schedules a
// status frame `frameDelayMs` after the command started (`frameDelayMs < cmdMs` lands it while the command runs).
function rig({ mode = 'healthy', noPing = false, cmdMs = 300, frameDelayMs = 700, failCmd = false, entities = false } = {}) {
  const state = { now: 0, closed: false, cleanup: 0, opened: 0, order: [] };
  const frames = ['retry: 3000\n\n', 'id: b-1\nevent: ready\ndata: {"held":"free"}\n\n'];
  let scheduled = [];
  let leased = false;
  let pendingRun = null;
  // Only `sleep` moves the clock; a running command resolves once the clock reaches its end.
  const clock = { now: () => state.now, sleep: async ms => { state.now += ms; if (pendingRun && state.now >= pendingRun.at) { const { resolve } = pendingRun; pendingRun = null; resolve(); } } };
  const answer = value => ({ ok: true, status: 200, json: async () => value });
  const escape = text => (entities ? text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;') : text);

  const fetchImpl = async (url, options = {}) => {
    if (mode === 'down') throw new Error('connect ECONNREFUSED 127.0.0.1:61822');
    const path = new URL(url).pathname;
    if (path === '/tabs') { if (options.method === 'POST') state.opened++; return answer(options.method === 'POST' ? { tabId: '7' } : []); }
    if (options.method === 'DELETE') { if (mode === 'closeFails') return answer({ error: 'close refused' }); if (mode === 'closeUnconfirmed') return answer({ success: true, closed: false }); state.closed = true; return answer({ success: true, closed: true }); }
    if (path.endsWith('/navigate')) return answer(mode === 'timeout' ? { error: { message: 'Command timeout: navigate. A JavaScript dialog may be blocking this tab' } } : { success: true });
    if (mode === 'signedout') return answer({ url: 'https://accounts.google.com/o/oauth2/v2/auth', html: '<body>Sign in</body>' });
    if (mode === 'nosse') return answer({ url: URL_, html: '<body><p>Hello</p></body>' });
    if (mode === 'emptyFirst' && state.now < 500) return answer({ url: URL_, html: '<body><pre></pre></body>' });
    if (mode === 'pollFailsUnderChange' && state.running) throw new Error('tab gone');
    if (!noPing && state.now >= 15_000 && !frames.some(f => f.includes('event: ping'))) frames.push('event: ping\ndata: {}\n\n');
    for (const item of scheduled.filter(s => s.at <= state.now)) frames.push(item.frame);
    scheduled = scheduled.filter(s => s.at > state.now);
    return answer({ url: URL_, html: `<body><pre style="word-wrap: break-word;">${escape(frames.join(''))}</pre></body>` });
  };

  const run = async cmd => {
    if (cmd === 'cleanup') { state.cleanup++; state.order.push('cleanup'); return; }
    if (failCmd) throw new Error('exit 75');
    const start = state.now;
    leased = cmd === 'lease';
    const body = leased ? '{"lease_id":"l-abc","why":"a & b <c>"}' : '{"lease_id":null}';
    scheduled.push({ at: start + frameDelayMs, frame: `id: b-${frames.length + 1}\nevent: status\ndata: ${body}\n\n` });
    if (mode === 'pollFailsUnderChange') {
      state.running = true;
      await new Promise(resolve => setImmediate(resolve));
      state.running = false;
      state.now += cmdMs;
      state.order.push(`settled ${cmd}`);
      return;
    }
    await new Promise(resolve => { pendingRun = { at: start + cmdMs, resolve }; });
  };

  const options = {
    url: URL_, fetchImpl, clock, run, log() {}, cleanup: 'cleanup',
    changes: [{ cmd: 'lease', expect: '"l-abc"' }, { cmd: 'release', gone: '"l-abc"' }]
  };
  return { options, state };
}

test('decodeHtml decodes named and numeric entities and leaves unknown ones', () => {
  assert.equal(decodeHtml('&amp;&lt;&gt;&quot;&apos;&#65;&#x42;&nbsp;'), '&<>"\'AB&nbsp;');
});

test('parseFrames keeps complete frames only, joins data lines, and timeline keeps first-seen times', () => {
  const frames = parseFrames('retry: 3000\n\nid: 1\nevent: status\ndata: one\ndata: two\n\nevent: partial');
  assert.equal(frames.length, 2);
  assert.deepEqual([frames[1].id, frames[1].event, frames[1].data], ['1', 'status', 'one\ntwo']);
  const timeline = createTimeline();
  assert.equal(timeline.observe(frames, 10)[1].time, 10);
  assert.equal(timeline.observe(frames, 20)[1].time, 10, 'a later poll never moves a first-seen time');
});

test('healthy: first ping at 15 s, lease and release frames timed from command exit, tab closed, no cleanup', async () => {
  const { options, state } = rig();
  const result = await checkPublicStream(options);
  const text = result.lines.join('\n');
  assert.equal(result.code, 0, text);
  assert.match(text, /PUBLIC_STREAM ping first at 15\.0 s/);
  assert.match(text, /change 1: status frame 0\.4 s after exit \(0\.7 s from start\)/);
  assert.match(text, /change 2: status frame 0\.4 s after exit/);
  assert.match(text, /PUBLIC_STREAM_OK$/);
  assert.equal(state.opened, 1);
  assert.ok(state.closed);
  assert.equal(state.cleanup, 0);
});

test('a frame that lands while the command runs keeps its arrival time (0.0 s after exit)', async () => {
  const { options } = rig({ cmdMs: 900, frameDelayMs: 200 });
  const result = await checkPublicStream(options);
  assert.equal(result.code, 0, result.lines.join('\n'));
  assert.match(result.lines.join('\n'), /change 1: status frame 0\.0 s after exit \(0\.2 s from start\)/);
});

test('entities inside the <pre> are decoded before matching', async () => {
  const { options } = rig({ entities: true });
  const result = await checkPublicStream(options);
  assert.equal(result.code, 0, result.lines.join('\n'));
});

test('navigate "Command timeout" is the open stream, not a failure', async () => {
  const { options } = rig({ mode: 'timeout' });
  assert.equal((await checkPublicStream(options)).code, 0);
});

test('no ping within 20 s fails, runs cleanup, closes the tab', async () => {
  const { options, state } = rig({ noPing: true });
  const result = await checkPublicStream(options);
  assert.equal(result.code, 1);
  assert.match(result.lines.join('\n'), /PUBLIC_STREAM_FAILED no ping within 20 s/);
  assert.equal(state.cleanup, 1);
  assert.ok(state.closed);
});

test('a matching frame 3.1 s after exit fails the change, runs cleanup, closes the tab', async () => {
  const { options, state } = rig({ frameDelayMs: 3_400 });
  const result = await checkPublicStream(options);
  assert.equal(result.code, 1);
  assert.match(result.lines.join('\n'), /PUBLIC_STREAM_FAILED change 1: no matching status frame within 2 s of exit/);
  assert.equal(state.cleanup, 1);
  assert.ok(state.closed);
});

test('with a coarse poll a frame past the bound still fails the change', async () => {
  const { options } = rig({ frameDelayMs: 2_600 });
  const result = await checkPublicStream({ ...options, frameWithin: 2, pollMs: 500 });
  assert.equal(result.code, 1);
  assert.match(result.lines.join('\n'), /change 1: (status frame 2\.\d s after exit > 2 s|no matching status frame within 2 s of exit)/);
});

test('a failing change command fails the run and cleans up', async () => {
  const { options, state } = rig({ failCmd: true });
  const result = await checkPublicStream(options);
  assert.equal(result.code, 1);
  assert.match(result.lines.join('\n'), /change 1: the command failed: exit 75/);
  assert.equal(state.cleanup, 1);
});

test('a redirect off the origin, or no SSE lines, is PUBLIC_STREAM_SIGNED_OUT (exit 2) and the tab is closed', async () => {
  for (const mode of ['signedout', 'nosse']) {
    const { options, state } = rig({ mode });
    const result = await checkPublicStream(options);
    assert.equal(result.code, 2, mode);
    assert.match(result.lines.join('\n'), /^PUBLIC_STREAM_SIGNED_OUT /m);
    assert.ok(state.closed, mode);
  }
});

test('a failed tab close cannot report success', async () => {
  const { options } = rig({ mode: 'closeFails' });
  const result = await checkPublicStream(options);
  assert.equal(result.code, 1);
  assert.match(result.lines.join('\n'), /PUBLIC_STREAM_FAILED close refused/);
  assert.doesNotMatch(result.lines.join('\n'), /PUBLIC_STREAM_OK/);
});

test('an unconfirmed tab close cannot report success', async () => {
  const { options } = rig({ mode: 'closeUnconfirmed' });
  const result = await checkPublicStream(options);
  assert.equal(result.code, 1);
  assert.ok(result.lines.includes('PUBLIC_STREAM_FAILED close tab 7 was not confirmed'));
  assert.doesNotMatch(result.lines.join('\n'), /PUBLIC_STREAM_OK/);
});

test('Kapture down fails naming its URL and opens nothing', async () => {
  const { options, state } = rig({ mode: 'down' });
  const result = await checkPublicStream(options);
  assert.equal(result.code, 1);
  assert.match(result.lines.join('\n'), /PUBLIC_STREAM_FAILED kapture unreachable at http:\/\/127\.0\.0\.1:61822/);
  assert.equal(state.opened, 0);
});

test('parseArgs pairs each change with --expect or --gone and validates numbers', () => {
  const parsed = parseArgs(['--url', URL_, '--change', 'a b', '--expect', 'x', '--change', 'c', '--gone', 'x', '--ping-within', '30', '--json']);
  assert.deepEqual(parsed.changes, [{ cmd: 'a b', expect: 'x' }, { cmd: 'c', gone: 'x' }]);
  assert.equal(parsed.pingWithin, 30);
  assert.equal(parsed.json, true);
  assert.throws(() => parseArgs(['--url', URL_, '--change', 'a']), /needs an --expect or --gone/);
  assert.throws(() => parseArgs(['--expect', 'x', '--url', URL_]), /must follow a --change/);
  assert.throws(() => parseArgs(['--change', 'a', '--expect', 'x']), /--url is required/);
  assert.throws(() => parseArgs(['--url', URL_, '--poll-ms', '0']), /invalid value/);
  assert.throws(() => parseArgs(['--url', URL_, '--nope', '1']), /unknown option/);
});

test('an empty tab before the first bytes is not signed out: the stream that follows passes', async () => {
  const { options } = rig({ mode: 'emptyFirst' });
  const result = await checkPublicStream(options);
  assert.equal(result.code, 0, result.lines.join('\n'));
});

test('a poll failing under a running change lets the change settle before cleanup runs', async () => {
  const { options, state } = rig({ mode: 'pollFailsUnderChange' });
  const run = options.run;
  // Mark a pending command so the fake tab read fails while it runs.
  options.run = async cmd => { if (cmd !== 'cleanup') { state.order.push(`start ${cmd}`); } return run(cmd); };
  const result = await checkPublicStream(options);
  assert.equal(result.code, 1);
  assert.deepEqual(state.order, ['start lease', 'settled lease', 'cleanup']);
  assert.ok(state.closed);
});

const CLI = fileURLToPath(new URL('./check.mjs', import.meta.url));
test('the CLI entry point parses, runs and sets its exit code', () => {
  const bad = spawnSync(process.execPath, [CLI], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /PUBLIC_STREAM_FAILED --url is required/);
  // Port 9 on loopback refuses at once, so no live Kapture or stream is touched.
  const down = spawnSync(process.execPath, [CLI, '--url', URL_, '--kapture', 'http://127.0.0.1:9', '--json'], { encoding: 'utf8' });
  assert.equal(down.status, 1);
  assert.deepEqual(JSON.parse(down.stdout.trim()), { code: 1, lines: ['PUBLIC_STREAM_FAILED kapture unreachable at http://127.0.0.1:9'] });
});
