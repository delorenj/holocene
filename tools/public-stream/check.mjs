// The public-path check for a Holocene module stream (mobile-deploy-hub Story 16.6).
//
// It drives the signed-in Chrome through Kapture (http://127.0.0.1:61822): it opens its own tab on an
// `/api/modules/<module>/stream` URL on holocene.delo.sh, so the request crosses Cloudflare's edge, the cloudflared
// tunnel, Traefik (google-auth) and Next's rewrite exactly as the page's does. Chrome renders a `text/event-stream`
// answer as growing `<pre>` text; the check polls the tab's DOM, notes when each SSE frame is first seen, and asserts
// the first `ping` within `--ping-within` seconds of opening and, for each `--change <cmd>`, a matching frame within
// `--frame-within` seconds of the command's exit. It never reads cookies and always closes the tab it opened.
// Re-run it after any change to Traefik or its middlewares, the cloudflared image, Cloudflare settings or Next.
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execAsync = promisify(exec);
// Every Kapture call and change command is bounded, so a stalled browser or command can never hang the check.
const KAPTURE_TIMEOUT_MS = 60_000;
const COMMAND_TIMEOUT_MS = 120_000;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

// Chrome escapes `&`, `<` and `>` (and may escape quotes) inside the `<pre>`; frames are parsed from the decoded text.
export function decodeHtml(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity) => {
    if (entity[0] !== '#') return NAMED[entity.toLowerCase()] ?? whole;
    const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '�';
  });
}

// Complete SSE frames only (a block not yet ended by a blank line is still arriving). `retry:` alone is a frame with
// event `message` and empty data, so frame indexes stay stable as the text grows.
export function parseFrames(text) {
  const blocks = text.replace(/\r\n?/g, '\n').split('\n\n').slice(0, -1);
  return blocks.map(block => {
    const frame = { event: 'message', id: undefined, data: '' };
    const data = [];
    for (const line of block.split('\n')) {
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'data') data.push(value);
      else if (field === 'event' || field === 'id') frame[field] = value;
    }
    frame.data = data.join('\n');
    return frame;
  });
}

// The first time each frame index was seen; a later poll never moves it.
export function createTimeline() {
  const firstSeen = [];
  return {
    observe(frames, now) {
      return frames.map((frame, index) => {
        if (firstSeen[index] === undefined) firstSeen[index] = now;
        return { ...frame, index, time: firstSeen[index] };
      });
    }
  };
}

const signedOut = message => Object.assign(new Error(message), { signedOut: true });
const seconds = ms => (ms / 1000).toFixed(1);

export async function checkPublicStream({
  url,
  changes = [],
  cleanup,
  pingWithin = 20,
  frameWithin = 2,
  event = 'status',
  pollMs = 100,
  kapture = 'http://127.0.0.1:61822',
  fetchImpl = fetch,
  run = cmd => execAsync(cmd, { timeout: COMMAND_TIMEOUT_MS }),
  // Monotonic: a wall-clock step can never move a measured latency.
  clock = { now: () => performance.now(), sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) },
  log = console.log
}) {
  const lines = [];
  const output = line => { lines.push(line); log(line); };
  const origin = new URL(url).origin;
  const timeline = createTimeline();
  let tab = null;
  let passed = false;
  let sseSeen = false;
  let inFlight = null;

  // A failed Kapture command on a read is a 200 with an `error` body, so every answer is checked for one.
  async function kaptureCall(path, options) {
    const response = await fetchImpl(`${kapture}${path}`, { ...options, signal: AbortSignal.timeout(KAPTURE_TIMEOUT_MS) });
    const body = await response.json();
    if (body?.error) throw new Error(typeof body.error === 'string' ? body.error : body.error.message);
    if (!response.ok) throw new Error(`Kapture answered HTTP ${response.status} on ${path}`);
    return body;
  }
  const postJson = body => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  async function poll() {
    const dom = await kaptureCall(`/tab/${tab}/dom`);
    if (dom.url && new URL(dom.url).origin !== origin) throw signedOut(`the tab left ${origin} for ${new URL(dom.url).origin} (sign in to Holocene in Chrome)`);
    const pre = (dom.html ?? '').match(/<pre(?:\s[^>]*)?>([\s\S]*?)<\/pre>/i);
    const text = pre ? decodeHtml(pre[1].replace(/<[^>]*>/g, '')) : '';
    // Before the first bytes arrive the tab can be empty; only a tab that showed the stream and then lost it is signed out
    // here (an empty tab is judged at the ping deadline).
    if (!/^(?:data|event|id|retry):/m.test(text)) {
      if (sseSeen) throw signedOut('the tab no longer shows SSE field lines (sign in to Holocene in Chrome)');
      return [];
    }
    sseSeen = true;
    return timeline.observe(parseFrames(text), clock.now());
  }

  try {
    try { await kaptureCall('/tabs'); } catch { throw new Error(`kapture unreachable at ${kapture}`); }
    tab = (await kaptureCall('/tabs', postJson({ browser: 'chrome' }))).tabId;
    if (!tab) throw new Error('Kapture returned no tab id');

    const opened = clock.now();
    // The stream never finishes loading, so Kapture's navigate answers "Command timeout": that is the open stream.
    try { await kaptureCall(`/tab/${tab}/navigate`, postJson({ url })); } catch (error) { if (!/command timeout/i.test(error.message)) throw error; }

    for (;;) {
      const ping = (await poll()).find(frame => frame.event === 'ping');
      if (ping) {
        if (ping.time - opened > pingWithin * 1000) throw new Error(`no ping within ${pingWithin} s (first at ${seconds(ping.time - opened)} s)`);
        output(`PUBLIC_STREAM ping first at ${seconds(ping.time - opened)} s`);
        break;
      }
      if (clock.now() - opened >= pingWithin * 1000) {
        if (!sseSeen) throw signedOut(`the tab showed no SSE field lines within ${pingWithin} s (sign in to Holocene in Chrome)`);
        throw new Error(`no ping within ${pingWithin} s`);
      }
      await clock.sleep(pollMs);
    }

    for (const [n, change] of changes.entries()) {
      const label = `change ${n + 1}`;
      const seenBefore = (await poll()).length;
      const started = clock.now();
      // Poll while the command runs, so a frame that lands before the command returns keeps its true arrival time.
      let settled = null;
      // The exit time is taken when the command settles, not at the next poll, so a poll never shortens the latency.
      const running = inFlight = Promise.resolve().then(() => run(change.cmd)).then(() => { settled = { ok: true, at: clock.now() }; }, error => { settled = { ok: false, error }; });
      while (settled === null) {
        await poll();
        await Promise.race([running, clock.sleep(pollMs)]);
      }
      if (!settled.ok) throw new Error(`${label}: the command failed: ${settled.error?.message ?? settled.error}`);
      const exited = settled.at;
      const matches = frame => frame.index >= seenBefore && frame.event === event
        && (change.expect !== undefined ? frame.data.includes(change.expect) : !frame.data.includes(change.gone));
      for (;;) {
        const match = (await poll()).find(matches);
        if (match) {
          const afterExit = match.time - exited;
          if (afterExit > frameWithin * 1000) throw new Error(`${label}: ${event} frame ${seconds(afterExit)} s after exit > ${frameWithin} s`);
          output(`PUBLIC_STREAM ${label}: ${event} frame ${seconds(Math.max(0, afterExit))} s after exit (${seconds(match.time - started)} s from start)`);
          break;
        }
        if (clock.now() - exited >= frameWithin * 1000) throw new Error(`${label}: no matching ${event} frame within ${frameWithin} s of exit`);
        await clock.sleep(pollMs);
      }
    }

    // Success requires the owned tab to have actually closed; a failed close is not proof.
    const closed = await kaptureCall(`/tab/${tab}`, { method: 'DELETE' });
    if (!closed.closed) throw new Error(`close tab ${tab} was not confirmed`);
    tab = null;
    passed = true;
    output('PUBLIC_STREAM_OK');
    return { code: 0, lines };
  } catch (error) {
    const code = error.signedOut ? 2 : 1;
    output(code === 2 ? `PUBLIC_STREAM_SIGNED_OUT ${error.message}` : `PUBLIC_STREAM_FAILED ${error.message}`);
    return { code, lines };
  } finally {
    // A change still running (a poll failed under it) settles first, so the cleanup never races the change it undoes.
    if (inFlight) await inFlight;
    if (!passed && cleanup) {
      try { await run(cleanup); output(`PUBLIC_STREAM cleanup ran: ${cleanup}`); } catch (error) { output(`PUBLIC_STREAM cleanup failed: ${error.message}`); }
    }
    if (tab) {
      try { await kaptureCall(`/tab/${tab}`, { method: 'DELETE' }); } catch (error) { output(`PUBLIC_STREAM close tab ${tab} failed: ${error.message}`); }
    }
  }
}

const FIELDS = { '--url': 'url', '--cleanup': 'cleanup', '--ping-within': 'pingWithin', '--frame-within': 'frameWithin', '--event': 'event', '--poll-ms': 'pollMs', '--kapture': 'kapture' };

export function parseArgs(args) {
  const options = { changes: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') { options.json = true; continue; }
    if (args[i + 1] === undefined || args[i + 1].startsWith('--')) throw new Error(`missing value for ${arg}`);
    const value = args[++i];
    if (arg === '--change') options.changes.push({ cmd: value });
    else if (arg === '--expect' || arg === '--gone') {
      const last = options.changes.at(-1);
      if (!last || last.expect !== undefined || last.gone !== undefined) throw new Error(`${arg} must follow a --change`);
      last[arg.slice(2)] = value;
    } else if (FIELDS[arg]) options[FIELDS[arg]] = value;
    else throw new Error(`unknown option ${arg}`);
  }
  if (!options.url) throw new Error('--url is required');
  if (options.changes.some(change => change.expect === undefined && change.gone === undefined)) throw new Error('each --change needs an --expect or --gone');
  for (const key of ['pingWithin', 'frameWithin', 'pollMs']) {
    if (options[key] === undefined) continue;
    options[key] = Number(options[key]);
    if (!Number.isFinite(options[key]) || options[key] <= 0) throw new Error(`invalid value for ${key}`);
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.json) options.log = () => {};
    const result = await checkPublicStream(options);
    if (options.json) console.log(JSON.stringify(result));
    process.exitCode = result.code;
  } catch (error) {
    console.error(`PUBLIC_STREAM_FAILED ${error.message}`);
    process.exitCode = 1;
  }
}
