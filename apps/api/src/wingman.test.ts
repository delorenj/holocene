import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import Fastify from "fastify";
import {
  cleanTab, createWingman, defaultWingmanDeps, digestSinceHuman, humanPrompt, joinCrankPanes, profileVoice, registerWingmanRoutes,
  registryName, type Run, type WingmanDeps,
} from "./wingman.js";

const BEARER = "d".repeat(40);
const devices = async () => [BEARER];
const auth = { authorization: `Bearer ${BEARER}` };

const panes = {
  session: "Workspace", zellijReadable: true, panes: [
    { session: "Workspace", tabId: 0, tabName: "ToLT 🟢", paneId: 0, pid: 100, agent: "claude", cwd: "/x/tolt", project: "/x/tolt", sessionId: "11111111-1111-1111-1111-111111111111", status: "busy" },
    { session: "Workspace", tabId: 1, tabName: "IPM", paneId: 2, pid: 200, agent: "claude", cwd: "/x/ipm", project: "/x/ipm", sessionId: "22222222-2222-2222-2222-222222222222", status: "idle" },
    { session: "Workspace", tabId: 2, tabName: "NoCrank", paneId: 3, pid: 300, agent: "claude", cwd: "/x/n", project: null, sessionId: null, status: "idle" },
  ],
};
const cranks = [
  { enabled: true, alive: true, pid: 200, paneId: "2", zellijSession: "Workspace", projectSlug: "ipm", sessionId: "x", cli: "claude" },
  { enabled: true, alive: true, pid: 100, paneId: "0", zellijSession: "Workspace", projectSlug: "tolt", sessionId: "x", cli: "claude" },
  { enabled: false, alive: true, pid: 300, paneId: "3", zellijSession: "Workspace", projectSlug: null, sessionId: "x", cli: "claude" },
];

const claudeLines = [
  { type: "user", origin: { kind: "human" }, timestamp: "t1", message: { content: "old human prompt" } },
  { type: "assistant", message: { content: [{ type: "text", text: "old work" }] } },
  { type: "user", origin: { kind: "human" }, timestamp: "t2", message: { content: "please fix the login bug" } },
  { type: "assistant", message: { content: [{ type: "text", text: "Looking at auth." }, { type: "tool_use", name: "Bash", input: { description: "Run tests" } }] } },
  { type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } },
  { type: "user", origin: { kind: "human" }, timestamp: "t3", message: { content: "[crank] continue" } },
  { type: "user", isMeta: true, message: { content: "Base directory for this skill: x" } },
  { type: "user", origin: { kind: "human" }, message: { content: "Automatic message from zellij-reconstitute, not typed" } },
  { type: "assistant", message: { content: [{ type: "text", text: "Fixed and pushed." }] } },
].map(l => JSON.stringify(l));

async function fixture(overrides: Partial<WingmanDeps> = {}, runOverride?: Run) {
  const home = await mkdtemp(path.join(os.tmpdir(), "wingman-"));
  await mkdir(path.join(home, ".claude/projects/-x-tolt"), { recursive: true });
  await writeFile(path.join(home, ".claude/projects/-x-tolt/11111111-1111-1111-1111-111111111111.jsonl"), claudeLines.join("\n") + "\n");
  await mkdir(path.join(home, ".hermes/profiles/33god-pm"), { recursive: true });
  await writeFile(path.join(home, ".hermes/profiles/33god-pm/config.yaml"), "tts:\n  provider: vox\n  vox:\n    base_url: x\n    voice: kurzgesagt\n  voice: other\n");
  await writeFile(path.join(home, "registry.yaml"), "ipm-pm:\n  role: pm\n  display_name: IPM PM\ntolt-pm:\n  display_name: ToLT PM\n");
  await writeFile(path.join(home, "roster.json"), JSON.stringify({ agents: [{ id: "tolt-pm", name: "Toltie", color: "#123456", avatar: "/roster/avatars/tolt.jpg" }] }));
  const calls: Array<{ cmd: string; args: string[]; input?: string }> = [];
  const state = { panes: structuredClone(panes), sendCode: 0 };
  const run: Run = runOverride ?? (async (cmd, args, opts) => {
    calls.push({ cmd, args, input: opts?.input });
    if (args[0] === "crank" && args[1] === "panes") return { code: 0, stdout: JSON.stringify(state.panes), stderr: "" };
    if (args[0] === "crank" && args[1] === "list") return { code: 0, stdout: JSON.stringify(cranks), stderr: "" };
    if (args[0] === "info") return { code: 0, stdout: JSON.stringify({ ok: true, manifest: { agents: { [`${args[1]}-director`]: { role: "director" }, [`${args[1]}-pm`]: { role: "pm" } } } }), stderr: "" };
    if (cmd.endsWith("zcrank-send")) return { code: state.sendCode, stdout: "", stderr: state.sendCode ? "zcrank-send: refused: busy" : "" };
    return { code: 1, stdout: "", stderr: "unknown" };
  });
  const fetches: Array<{ url: string; body?: unknown }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    fetches.push({ url, body: init?.body });
    if (url.endsWith("/chat/completions")) return new Response(JSON.stringify({ model: "gpt-6.1-terra", choices: [{ message: { content: "Grolf here: login bug fixed and pushed." } }] }), { headers: { "x-automaticai-route": "automaticai/personal/terra-6.1" } });
    if (url.endsWith("/synthesize-url")) return new Response(JSON.stringify({
      audio_url: "https://vox/audio.ogg", engine: "voxcpm", voice_source: "registered", bytes: 4, format: "ogg_opus",
    }));
    if (url === "https://vox/audio.ogg") return new Response(new Uint8Array([79, 103, 103, 83]));
    if (url.endsWith("/v1/audio/transcriptions")) return new Response(JSON.stringify({ text: " Ship it\nnow. " }));
    return new Response("nope", { status: 404 });
  }) as typeof fetch;
  let clock = 1_000_000;
  const deps: WingmanDeps = {
    run, fetchImpl, secrets: async () => "k", home, now: () => clock,
    env: { WINGMAN_ROSTER_PATH: path.join(home, "roster.json"), HERMES_REGISTRY_PATH: path.join(home, "registry.yaml"), VOX_API_KEY: "v" },
    statePath: path.join(home, "state/attempts.json"), ...overrides,
  };
  const app = Fastify();
  registerWingmanRoutes(app, createWingman(deps), devices);
  await app.ready();
  return { app, calls, fetches, state, deps, tick: (ms: number) => { clock += ms; } };
}

test("pure helpers", () => {
  assert.equal(cleanTab("ToLT 🟢"), "ToLT");
  assert.equal(cleanTab("SoundJangler 🔴"), "SoundJangler");
  assert.equal(humanPrompt("[crank] continue"), false);
  assert.equal(humanPrompt("hello [crank relay] draft"), false);
  assert.equal(humanPrompt("<task-notification>x"), false);
  assert.equal(humanPrompt("fix it"), true);
  assert.equal(registryName("a-pm:\n  display_name: A PM\nb-pm:\n  display_name: B\n", "b-pm"), "B");
  assert.equal(registryName("a-pm:\n  role: pm\n", "a-pm"), undefined);
  assert.equal(profileVoice("tts:\n  vox:\n    voice: kurz\n  voice: flat\n"), "flat");
  assert.equal(profileVoice("tts:\n  provider: x\n  voice: flat\n"), "flat");
  assert.equal(profileVoice("tts:\n  vox:\n    voice: kurz\n"), "kurz");
  assert.equal(profileVoice("tts:\n  voice: [invalid]\n  vox:\n    voice: kurz\n"), "kurz");
  assert.equal(profileVoice("other:\n  vox:\n    voice: not-a-tts-voice\n"), undefined);
  assert.equal(profileVoice("tts: [malformed"), undefined);
  const joined = joinCrankPanes(panes.panes, cranks);
  assert.deepEqual(joined.map(p => p.pid), [100, 200], "pane order wins, only enabled live cranks");
});

test("digest starts after the last human prompt and labels crank nudges", () => {
  const d = digestSinceHuman(claudeLines);
  assert.equal(d.prompt, "please fix the login bug");
  assert.equal(d.since, "t2");
  assert.match(d.body, /Agent: Looking at auth\./u);
  assert.match(d.body, /Tool: Bash: Run tests/u);
  assert.match(d.body, /Crank nudge: \[crank\] continue/u);
  assert.match(d.body, /Fixed and pushed/u);
  assert.doesNotMatch(d.body, /old work|Base directory/u);
  assert.equal(d.truncated, false);
  const capped = digestSinceHuman(claudeLines, 20);
  assert.equal(capped.body.length, 20);
  assert.equal(capped.truncated, true);
});

test("every route needs the device bearer", async () => {
  const { app, calls } = await fixture();
  for (const [method, url] of [["GET", "/api/wingman/panes"], ["POST", "/api/wingman/summary"], ["POST", "/api/wingman/crank/transcribe"], ["POST", "/api/wingman/crank/send"]] as const) {
    const res = await app.inject({ method, url, payload: method === "POST" ? {} : undefined });
    assert.equal(res.statusCode, 401, url);
    const bad = await app.inject({ method, url, headers: { authorization: "Bearer wrong" }, payload: method === "POST" ? {} : undefined });
    assert.equal(bad.statusCode, 401, url);
  }
  assert.equal(calls.length, 0);
});

test("panes: crank panes only, tab order, project PM with roster look", async () => {
  const { app } = await fixture();
  const res = await app.inject({ method: "GET", url: "/api/wingman/panes", headers: auth });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["cache-control"], "no-store");
  const body = res.json();
  assert.deepEqual(body.panes.map((p: any) => [p.key, p.pmId, p.pmName, p.tabName, p.busy]), [
    ["Workspace:0:100", "tolt-pm", "Toltie", "ToLT", true],
    ["Workspace:2:200", "ipm-pm", "IPM PM", "IPM", false],
  ]);
  assert.equal(body.panes[0].avatar, "/roster/avatars/tolt.jpg");
  assert.equal(body.panes[0].color, "#123456");
});

test("summary failures log only allowlisted diagnostics and request correlation", async () => {
  const cases = [
    { reason: "llm_transport", fetch: async () => { throw new Error("private transport detail"); }, upstream: undefined },
    { reason: "llm_upstream_http", fetch: async () => new Response("private response body", { status: 429 }), upstream: 429 },
    { reason: "llm_invalid_json", fetch: async () => new Response("private invalid json"), upstream: 200 },
    { reason: "llm_empty", fetch: async () => Response.json({ choices: [] }), upstream: 200 },
    { reason: "llm_route_refused", fetch: async () => Response.json({ model: "anthropic/test", choices: [] }), upstream: 200 },
  ];
  for (const c of cases) {
    const { app } = await fixture({ fetchImpl: c.fetch as typeof fetch });
    const logs: unknown[] = [];
    app.log.warn = ((entry: unknown) => { logs.push(entry); }) as typeof app.log.warn;
    const res = await app.inject({ method: "POST", url: "/api/wingman/summary", headers: auth, payload: { key: "Workspace:0:100" } });
    assert.equal(res.statusCode, 502);
    assert.equal(res.json().reason, c.reason);
    assert.equal(logs.length, 1);
    assert.deepEqual(logs[0], { requestId: "req-1", reason: c.reason, status: 502, ...(c.upstream === undefined ? {} : { upstreamStatus: c.upstream }) });
    assert.doesNotMatch(JSON.stringify(logs), /private|prompt|https?:|audio|Bearer/u);
    await app.close();
  }
});

test("summary: router fast model, Grolf's voice, OGG back", async () => {
  const { app, fetches } = await fixture();
  const res = await app.inject({ method: "POST", url: "/api/wingman/summary", headers: auth, payload: { key: "Workspace:0:100" } });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.ok, true);
  assert.equal(body.text, "Grolf here: login bug fixed and pushed.");
  assert.equal(body.audio_b64, Buffer.from("OggS").toString("base64"));
  assert.equal(body.audio_status, "rendered_admission_unavailable");
  assert.equal(body.spoken_text, body.text);
  assert.equal(body.engine, "voxcpm");
  assert.equal(body.voice_source, "registered");
  assert.equal(body.generation, undefined, "a render must never pretend to be an authoritative publication");
  const llm = JSON.parse(String(fetches.find(f => f.url.endsWith("/chat/completions"))!.body));
  assert.equal(llm.model, "automaticai/auto/fast");
  assert.match(llm.messages[1].content, /please fix the login bug/u);
  assert.doesNotMatch(llm.messages[1].content, /old work/u);
  assert.equal(JSON.parse(String(fetches.find(f => f.url.endsWith("/synthesize-url"))!.body)).voice, "other", "flat rendered assignment wins");
  const gone = await app.inject({ method: "POST", url: "/api/wingman/summary", headers: auth, payload: { key: "Workspace:9:9" } });
  assert.equal(gone.statusCode, 404);
});

test("summary sends the whole displayed text to Vox, not a silent 450-character prefix", async () => {
  const text = "The project made progress, and this sentence must be read in full. ".repeat(14);
  let synthesis: any;
  const { app } = await fixture({
    fetchImpl: (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/chat/completions")) return Response.json({ model: "gpt", choices: [{ message: { content: text } }] });
      if (url.endsWith("/synthesize-url")) {
        synthesis = JSON.parse(String(init?.body));
        return Response.json({ audio_url: "https://vox/audio.ogg", engine: "vibevoice", voice_source: "registered", bytes: 4, format: "ogg_opus" });
      }
      return new Response("OggS");
    }) as typeof fetch,
  });
  const body = (await app.inject({ method: "POST", url: "/api/wingman/summary", headers: auth, payload: { key: "Workspace:0:100" } })).json();
  assert.ok(body.text.length > 450);
  assert.equal(synthesis.text, body.text);
  assert.equal(body.spoken_text, body.text);
  assert.deepEqual(synthesis.engines, ["voxcpm", "vibevoice"]);
  assert.ok(body.audio_b64);
});

for (const failure of ["missing", "elevenlabs", "stock", "truncated", "not_ogg", "download"] as const) {
  test(`summary retains valid text when Vox delivery fails: ${failure}`, async () => {
    const { app } = await fixture({
      fetchImpl: (async (url: string) => {
        if (url.endsWith("/chat/completions")) return Response.json({ model: "gpt", choices: [{ message: { content: "The summary is here." } }] });
        if (url.endsWith("/synthesize-url")) {
          if (failure === "missing") return new Response("offline", { status: 503 });
          return Response.json({
            audio_url: "https://vox/audio.ogg", engine: failure === "elevenlabs" ? "elevenlabs" : "voxcpm",
            voice_source: failure === "stock" ? "stock" : "registered", bytes: failure === "truncated" ? 40 : 4, format: "ogg_opus",
          });
        }
        return new Response(failure === "not_ogg" ? "xxxx" : "OggS", { status: failure === "download" ? 404 : 200 });
      }) as typeof fetch,
    });
    const res = await app.inject({ method: "POST", url: "/api/wingman/summary", headers: auth, payload: { key: "Workspace:0:100" } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().ok, true);
    assert.equal(res.json().text, "The summary is here.");
    assert.equal(res.json().audio_b64, null);
    assert.notEqual(res.json().audio_status, "rendered_admission_unavailable");
  });
}

test("a missing configured Grolf profile does not invent a replacement voice", async () => {
  const { app, deps, fetches } = await fixture();
  await writeFile(path.join(deps.home, ".hermes/profiles/33god-pm/config.yaml"), "tts: {}\n");
  const res = await app.inject({ method: "POST", url: "/api/wingman/summary", headers: auth, payload: { key: "Workspace:0:100" } });
  assert.equal(res.json().ok, true);
  assert.equal(res.json().audio_status, "voice_unavailable");
  assert.equal(res.json().audio_b64, null);
  assert.equal(fetches.filter(f => f.url.endsWith("/synthesize-url")).length, 0);
});

for (const stage of ["auth", "render", "metadata", "download", "body"] as const) {
  test(`bounded audio ${stage} returns valid text before the native total deadline and fences its late result`, async () => {
    // Scale the real 90s boundary to 90ms; simulate pane resolution 30 + chat 45 on the injected elapsed clock.
    let elapsed = 0, entered = false, downloads = 0, renders = 0;
    let release!: (value: any) => void;
    const blocked = new Promise<any>(resolve => { release = resolve; });
    const { app, deps } = await fixture({
      summaryTiming: { now: () => elapsed, audioMs: 30, responseMs: 85 },
    });
    const originalRun = deps.run;
    deps.run = async (...args) => {
      const result = await originalRun(...args);
      if (args[1][0] === "info") elapsed = 30;
      return result;
    };
    deps.env.WINGMAN_LLM_KEY = "fixture-llm";
    delete deps.env.VOX_API_KEY;
    deps.env.VOX_API_KEY_REF = "op://DeLoSecrets/test-only/credential";
    deps.secrets = async () => {
      if (stage === "auth") { entered = true; return blocked; }
      return "fixture-vox";
    };
    const meta = { audio_url: "https://vox/audio.ogg", engine: "voxcpm", voice_source: "registered", bytes: 4, format: "ogg_opus" };
    let signal: AbortSignal | undefined;
    deps.fetchImpl = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/chat/completions")) {
        elapsed = 75;
        return Response.json({ model: "gpt", choices: [{ message: { content: "Keep this valid generated text." } }] });
      }
      signal = init?.signal ?? undefined;
      if (url.endsWith("/synthesize-url")) {
        renders++;
        if (stage === "render") { entered = true; return blocked; } // deliberately ignores AbortSignal
        if (stage === "metadata") return { ok: true, json: () => { entered = true; return blocked; } } as unknown as Response;
        return Response.json(meta);
      }
      downloads++;
      if (stage === "download") { entered = true; return blocked; }
      if (stage === "body") return { ok: true, arrayBuffer: () => { entered = true; return blocked; } } as unknown as Response;
      return new Response("OggS");
    }) as typeof fetch;
    let deadline: ReturnType<typeof setTimeout>;
    const nativeDeadline = new Promise<never>((_, reject) => {
      deadline = setTimeout(() => reject(new Error("native total deadline expired before text arrived")), 90);
    });
    const pending = app.inject({ method: "POST", url: "/api/wingman/summary", headers: auth, payload: { key: "Workspace:0:100" } });
    try {
      const response = await Promise.race([pending, nativeDeadline]);
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().ok, true);
      assert.equal(response.json().text, "Keep this valid generated text.");
      assert.equal(response.json().audio_b64, null);
      assert.equal(response.json().audio_status, "audio_timeout");
      assert.ok(entered, `must actually block in ${stage}`);
      if (signal) assert.equal(signal.aborted, true);
      const frozen = response.body;
      release(stage === "auth" ? "late-credential" : stage === "metadata" ? meta
        : stage === "body" ? Uint8Array.from([79, 103, 103, 83]).buffer
        : stage === "render" ? Response.json(meta) : new Response("OggS"));
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(response.body, frozen, "late completion must not mutate the returned text/audio decision");
      if (["auth", "render", "metadata"].includes(stage)) assert.equal(downloads, 0, "late prior stage must not start a download");
      if (stage === "auth") assert.equal(renders, 0, "late credential must not start synthesis");
    } finally {
      clearTimeout(deadline!);
      // Also release a failed baseline's deliberately non-cooperating transport so the test leaves no work hanging.
      release(stage === "auth" ? "late-credential" : stage === "metadata" ? meta
        : stage === "body" ? Uint8Array.from([79, 103, 103, 83]).buffer
        : stage === "render" ? Response.json(meta) : new Response("OggS"));
      await pending;
      await app.close();
    }
  });
}

// ---- the governed publication, through the real Python bridge, authority and coordinator (private journal and bucket) ----
const BRIDGE_FIXTURE = fileURLToPath(new URL("../../../services/inbox-watcher/summary_bridge_fixture.py", import.meta.url));
const SUMMARY = { method: "POST", url: "/api/wingman/summary", headers: auth, payload: { key: "Workspace:0:100" } } as const;

async function governed(options: { processStart?: string; timing?: { audioMs: number; responseMs: number } } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "wingman-bridge-"));
  const python = (...args: string[]) => execFileSync("/usr/bin/python3", ["-B", BRIDGE_FIXTURE, args[0], root, ...args.slice(1)], { encoding: "utf8" });
  python("init");
  const f = await fixture(options.timing ? { summaryTiming: { now: () => performance.now(), ...options.timing } } : {});
  const spawn = defaultWingmanDeps(process.env).run;
  const inner = f.deps.run;
  const bridge: Array<{ request: any; args: string[]; stdout: string }> = [];
  const hooks: { before?: (op: string, request: any) => unknown; answer?: (op: string, stdout: string) => string } = {};
  f.deps.run = async (cmd, args, opts) => {
    if (cmd !== "/usr/bin/python3") return inner(cmd, args, opts);
    assert.match(args[1], /services\/inbox-watcher\/summary_bridge\.py$/u);
    const request = JSON.parse(opts!.input!);
    await hooks.before?.(request.op, request);
    const out = await spawn(cmd, ["-B", BRIDGE_FIXTURE, "bridge", root], opts);
    const stdout = hooks.answer?.(request.op, out.stdout) ?? out.stdout;
    bridge.push({ request, args, stdout });
    return { ...out, stdout };
  };
  // createWingman reads its settings once, so build the configured app after the fixture's environment is set.
  f.deps.env.HOLOC_WATCHER_CAR_ROUTE = "car";
  if (options.processStart !== "") Object.assign(f.state.panes.panes[0], { processStart: options.processStart ?? "4242" });
  const app = Fastify();
  registerWingmanRoutes(app, createWingman(f.deps), devices);
  await app.ready();
  return { ...f, app, root, bridge, hooks, python, snapshot: () => JSON.parse(python("snapshot")) };
}

test("summary publishes one governed generation the car's snapshot admits, and the Pad offers exactly it", async () => {
  const g = await governed();
  const body = (await g.app.inject(SUMMARY)).json();
  assert.equal(body.audio_status, "published");
  const snap = g.snapshot();
  assert.equal(snap.active.length, 1);
  assert.equal(snap.active[0].generation, body.generation.generation_id);
  assert.equal(body.generation.enrollment_id, snap.enrollment_id);
  assert.deepEqual(g.bridge.map(b => b.request.op), ["capture", "publish"]);
  assert.equal(g.bridge[1].request.text, body.text);
  assert.doesNotMatch(JSON.stringify(g.bridge.map(b => [b.args, b.stdout])), new RegExp(`${BEARER}|login bug`, "u"));
  const tiles = (await g.app.inject({ method: "GET", url: "/api/wingman/panes", headers: auth })).json();
  assert.equal(tiles.panes[0].processStart, undefined, "process identity stays server-side");

  const pad = await import(new URL("../../agent-pad/src/wingman-summary.ts", import.meta.url).href);
  const offers: any[] = [];
  const host = { __hnDigestNonce: "page", HoloceneNative: {
    governedSummaryVersion: () => 1, isDigestPageCurrent: () => true, privateSpeechAdmission: () => {}, cancelGovernedSummary: () => {},
    offerGovernedSummary: (...args: unknown[]) => { offers.push(args); },
  } };
  const summary = new pad.WingmanSummary({
    host, observer: { admission: () => ({ ready: true, allowed: true }), subscribe: () => () => {} },
    request: async () => ({ status: 200, data: body }), text: () => {}, status: () => {}, busy: () => {},
  });
  summary.open(); await summary.run("Workspace:0:100"); summary.close();
  assert.equal(offers.length, 1);
  assert.deepEqual(JSON.parse(offers[0][3]), body.generation);
  await g.app.close();
});

test("a configured summary keeps its text and publishes nothing when pj cannot say which agent it is", async () => {
  const g = await governed({ processStart: "" });
  const body = (await g.app.inject(SUMMARY)).json();
  assert.deepEqual([body.ok, body.text], [true, "Grolf here: login bug fixed and pushed."]);
  assert.deepEqual([body.audio_status, body.audio_b64, body.generation], ["admission_context", null, undefined]);
  assert.equal(g.fetches.filter(x => x.url.endsWith("/synthesize-url")).length, 0, "no wasted render");
  assert.deepEqual([g.bridge.length, g.snapshot().active], [0, []]);
  await g.app.close();
});

test("a summary is a snapshot: an agent that keeps writing neither blocks nor withdraws it", async () => {
  const g = await governed();
  const transcript = path.join(g.deps.home, ".claude/projects/-x-tolt/11111111-1111-1111-1111-111111111111.jsonl");
  const write = (text: string) => appendFileSync(transcript, JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } }) + "\n");
  g.hooks.before = op => write(`written during ${op}`);
  const body = (await g.app.inject(SUMMARY)).json();
  assert.equal(body.audio_status, "published");
  write("written after it was published");
  assert.deepEqual(g.snapshot().active.map((row: any) => row.generation), [body.generation.generation_id]);
  // It names the bytes that were read at the press, not whatever the file holds by now.
  const read = claudeLines.join("\n") + "\n";
  assert.equal(g.bridge[0].request.source_revision, `${Buffer.byteLength(read)}:${createHash("sha256").update(read).digest("hex")}`);
  assert.doesNotMatch(String(g.fetches.find(x => x.url.endsWith("/chat/completions"))!.body), /written during/u);

  g.hooks.before = undefined;
  const again = (await g.app.inject(SUMMARY)).json();
  assert.deepEqual(g.snapshot().active.map((row: any) => row.generation), [again.generation.generation_id], "the newest press replaces it");
  await g.app.close();
});

test("an agent replaced while its summary was being made never gets that clip", async () => {
  for (const [name, change] of [
    ["restarted", (row: any) => { row.pid = 101; row.processStart = "5000"; }],
    ["reused pid", (row: any) => { row.processStart = "9999"; }],
    ["new conversation", (row: any) => { row.sessionId = "33333333-3333-3333-3333-333333333333"; }],
    ["conversation unknown", (row: any) => { row.sessionId = null; }],
    ["closed", (row: any) => { row.paneId = 99; }],
  ] as const) {
    const g = await governed();
    const inner = g.deps.fetchImpl;
    // As late as possible: the finished render is being downloaded.
    g.deps.fetchImpl = (async (url: string, init?: RequestInit) => {
      if (url === "https://vox/audio.ogg") { await new Promise(resolve => setTimeout(resolve, 200)); change(g.state.panes.panes[0]); }
      return inner(url, init);
    }) as typeof fetch;
    const body = (await g.app.inject(SUMMARY)).json();
    assert.deepEqual([body.ok, body.text, body.audio_status, body.audio_b64, body.generation],
      [true, "Grolf here: login bug fixed and pushed.", "admission_context", null, undefined], name);
    assert.deepEqual([g.bridge.map(b => b.request.op), g.snapshot().active], [["capture"], []], name);
    await g.app.close();
  }
});

test("a press delayed in its lookups never replaces a later press on the same pane", async () => {
  const g = await governed();
  const inner = g.deps.run;
  let release!: () => void, listed = 0;
  const held = new Promise<void>(resolve => { release = resolve; });
  // Only the first press's pane lookup stalls.
  g.deps.run = async (cmd, args, opts) => { if (args[1] === "panes" && ++listed === 1) await held; return inner(cmd, args, opts); };
  const first = g.app.inject(SUMMARY).then(r => r.json());
  while (!listed) await new Promise(resolve => setTimeout(resolve, 5));
  const second = (await g.app.inject(SUMMARY)).json();
  release();
  const late = await first;
  assert.equal(second.audio_status, "published");
  assert.deepEqual([late.ok, late.audio_status, late.generation], [true, "admission_context", undefined]);
  assert.deepEqual(g.bridge.map(b => b.request.op), ["capture", "publish"], "the replaced press was never recorded");
  assert.deepEqual(g.snapshot().active.map((row: any) => row.generation), [second.generation.generation_id]);
  await g.app.close();
});

test("a press whose recording stalls does not let a later one be recorded before it", async () => {
  const g = await governed();
  let captures = 0, second: Promise<any> | undefined;
  g.hooks.before = async op => {
    if (op !== "capture" || ++captures !== 1) return;
    second = g.app.inject(SUMMARY).then(r => r.json());
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(captures, 1, "the second press waits its turn");
  };
  const first = (await g.app.inject(SUMMARY)).json();
  const later = await second;
  assert.deepEqual([first.audio_status, later.audio_status], ["admission_context", "published"]);
  assert.deepEqual(g.snapshot().active.map((row: any) => row.generation), [later.generation.generation_id]);
  await g.app.close();
});

test("a press during an upload of more than five seconds still wins, even if it cannot be recorded", async () => {
  for (const recorded of [true, false]) {
    const g = await governed();
    await writeFile(path.join(g.root, "stall"), "6");
    let second: Promise<any> | undefined, captures = 0;
    g.hooks.before = async op => {
      if (op === "capture" && ++captures === 2 && !recorded) throw new Error("the recorder is gone");
      if (op === "publish" && !second) second = new Promise(resolve => setTimeout(resolve, 500)).then(async () => {
        await writeFile(path.join(g.root, "stall"), "0");
        return (await g.app.inject(SUMMARY)).json();
      });
    };
    const first = (await g.app.inject(SUMMARY)).json();
    const later = await second;
    assert.deepEqual([first.ok, first.audio_status, first.generation], [true, "admission_context", undefined]);
    assert.deepEqual([later.ok, later.audio_status], [true, recorded ? "published" : "admission_context"]);
    assert.deepEqual(g.snapshot().active.map((row: any) => row.generation), recorded ? [later.generation.generation_id] : []);
    await g.app.close();
  }
});

test("a press that cannot be recorded keeps its text within the audio budget and says why", async () => {
  const stalled = await governed({ timing: { audioMs: 300, responseMs: 85_000 } });
  let release!: () => void;
  stalled.hooks.before = () => new Promise<void>(resolve => { release = resolve; });
  const started = performance.now();
  const body = (await stalled.app.inject(SUMMARY)).json();
  assert.deepEqual([body.ok, body.text, body.audio_status], [true, "Grolf here: login bug fixed and pushed.", "audio_timeout"]);
  assert.ok(performance.now() - started < 2_000);
  assert.equal(stalled.fetches.filter(x => x.url.endsWith("/synthesize-url")).length, 0);
  release();
  await stalled.app.close();

  const unreadable = await governed();
  unreadable.hooks.answer = () => "";
  assert.equal((await unreadable.app.inject(SUMMARY)).json().audio_status, "admission_context");
  await unreadable.app.close();
});

test("a publication slower than the audio budget returns the text and is withdrawn, not left playable", async () => {
  const g = await governed({ timing: { audioMs: 1500, responseMs: 85_000 } });
  await writeFile(path.join(g.root, "stall"), "2.5");
  const body = (await g.app.inject(SUMMARY)).json();
  assert.deepEqual([body.ok, body.audio_status, body.generation, body.audio_b64], [true, "audio_timeout", undefined, null]);
  for (let i = 0; i < 200 && g.bridge.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 50));
  const snap = g.snapshot();
  assert.deepEqual([snap.active.length, snap.withdrawals.length], [0, 1]);
  await g.app.close();
});

test("a car that hangs up while its summary is publishing leaves nothing active; a delivered one stays", async () => {
  for (const hangUp of [true, false]) {
    const g = await governed();
      await writeFile(path.join(g.root, "stall"), "0.5");
    const base = await g.app.listen({ port: 0, host: "127.0.0.1" });
    const controller = new AbortController();
    if (hangUp) g.hooks.before = op => { if (op === "publish") setTimeout(() => controller.abort(), 100); };
    const response = fetch(`${base}${SUMMARY.url}`, { method: "POST", signal: controller.signal, headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(SUMMARY.payload) }).then(r => r.json());
    if (hangUp) await assert.rejects(response);
    else assert.equal((await response as any).audio_status, "published");
    await g.app.close();
    for (let i = 0; i < 100 && hangUp && g.bridge.length < 3; i++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(g.bridge.map(b => b.request.op), hangUp ? ["capture", "publish", "cancel"] : ["capture", "publish"]);
    assert.equal(g.snapshot().active.length, hangUp ? 0 : 1);
  }
});

test("a withdrawal the authority could not confirm is tried again", async () => {
  const g = await governed({ timing: { audioMs: 1500, responseMs: 85_000 } });
  await writeFile(path.join(g.root, "stall"), "2");
  let cancels = 0;
  // The publisher's own withdrawal is hidden, and the first cancel never reaches the authority.
  g.hooks.answer = (op, stdout) => op === "publish" ? "" : stdout;
  g.hooks.before = op => { if (op === "cancel" && ++cancels === 1) throw new Error("spawn failed"); };
  assert.equal((await g.app.inject(SUMMARY)).json().audio_status, "audio_timeout");
  for (let i = 0; i < 200 && g.bridge.length < 3; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual([cancels, g.bridge.at(-1)!.request.op, JSON.parse(g.bridge.at(-1)!.stdout).ok], [2, "cancel", true]);
  assert.equal(g.snapshot().active.length, 0);
  await g.app.close();
});

test("a result that arrives after the budget, a malformed grant, or an unreadable answer is cancelled by exact attempt", async () => {
  for (const kind of ["late", "malformed", "truncated"] as const) {
    let elapsed = 0;
    const { deps } = await fixture({ summaryTiming: { now: () => elapsed, audioMs: 30_000, responseMs: 85_000 } });
    deps.env.HOLOC_WATCHER_CAR_ROUTE = "car";
    const inner = deps.run, requests: any[] = [];
    deps.run = async (cmd, args, opts) => {
      if (cmd !== "/usr/bin/python3") {
        const out = await inner(cmd, args, opts);
        return args[1] === "panes" ? { ...out, stdout: out.stdout.replace('"pid":100', '"pid":100,"processStart":"4242"') } : out;
      }
      const request = JSON.parse(opts!.input!); requests.push(request);
      if (request.op === "publish" && kind === "late") elapsed = 31_000;
      const stdout = JSON.stringify(request.op === "publish" ? { ok: true, generation: { generation_id: "g" } } : { ok: true, context: {} });
      return { code: 0, stderr: "", stdout: request.op === "publish" && kind === "truncated" ? stdout.slice(0, -3) : stdout };
    };
    const app = Fastify();
    registerWingmanRoutes(app, createWingman(deps), devices);
    const body = (await app.inject(SUMMARY)).json();
    assert.deepEqual([body.ok, body.generation, body.audio_status], [true, undefined, kind === "late" ? "audio_timeout" : "admission_publication"]);
    assert.match(requests[1].attempt, /^[0-9a-f]{32}$/u);
    assert.deepEqual(requests.slice(2), [{ op: "cancel", attempt: requests[1].attempt }]);
    await app.close();
  }
});

test("an unconfigured API spawns no publisher and an early-exiting child cannot crash it", async () => {
  const { app, calls } = await fixture();
  assert.equal((await app.inject(SUMMARY)).json().audio_status, "rendered_admission_unavailable");
  assert.equal(calls.some(c => c.cmd.includes("python")), false);
  await app.close();
  const out = await defaultWingmanDeps(process.env).run("/bin/true", [], { input: "x".repeat(4_000_000) });
  assert.equal(typeof out.code, "number");
});

test("text ready after the response target skips audio instead of adding another full stage budget", async () => {
  let elapsed = 0, synthesis = 0;
  const { app, deps } = await fixture({ summaryTiming: { now: () => elapsed, audioMs: 30, responseMs: 85 } });
  const originalFetch = deps.fetchImpl;
  deps.fetchImpl = (async (url: string, init?: RequestInit) => {
    const result = await originalFetch(url, init);
    if (url.endsWith("/chat/completions")) elapsed = 100;
    if (url.endsWith("/synthesize-url")) synthesis++;
    return result;
  }) as typeof fetch;
  const response = await app.inject({ method: "POST", url: "/api/wingman/summary", headers: auth, payload: { key: "Workspace:0:100" } });
  assert.equal(response.json().ok, true);
  assert.equal(response.json().text, "Grolf here: login bug fixed and pushed.");
  assert.equal(response.json().audio_status, "audio_timeout");
  assert.equal(response.json().audio_b64, null);
  assert.equal(synthesis, 0);
  await app.close();
});

test("summary refuses an Anthropic-served answer", async () => {
  const { app } = await fixture({
    fetchImpl: (async (url: string) => url.endsWith("/chat/completions")
      ? new Response(JSON.stringify({ model: "claude-sonnet", choices: [{ message: { content: "x" } }] }))
      : new Response("{}")) as typeof fetch,
  });
  const res = await app.inject({ method: "POST", url: "/api/wingman/summary", headers: auth, payload: { key: "Workspace:0:100" } });
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().reason, "llm_route_refused");
});

test("crank: transcribe binds an attempt, send types it once, untagged, into that pane", async () => {
  const { app, calls, deps } = await fixture();
  const t = await app.inject({ method: "POST", url: "/api/wingman/crank/transcribe", headers: auth, payload: { key: "Workspace:2:200", audio_b64: Buffer.from("OggS..").toString("base64") } });
  assert.equal(t.statusCode, 200);
  const { attempt, text } = t.json();
  assert.equal(text, "Ship it now.");
  assert.equal(calls.filter(c => c.cmd.endsWith("zcrank-send")).length, 0, "transcribe never types");
  const s = await app.inject({ method: "POST", url: "/api/wingman/crank/send", headers: auth, payload: { attempt } });
  assert.deepEqual(s.json(), { ok: true, outcome: "sent", detail: "" });
  const sends = calls.filter(c => c.cmd.endsWith("zcrank-send"));
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0].args, ["--operator", "--session", "Workspace", "-p", "terminal_2", "--tab", "IPM", "--message-file", "-"]);
  assert.equal(sends[0].input, "Ship it now.");
  const again = await app.inject({ method: "POST", url: "/api/wingman/crank/send", headers: auth, payload: { attempt } });
  assert.equal(again.json().outcome, "sent");
  assert.equal(again.json().repeat, true);
  assert.equal(calls.filter(c => c.cmd.endsWith("zcrank-send")).length, 1, "a repeat never re-types");
  const stored = JSON.parse(await readFile(deps.statePath, "utf8"));
  assert.equal(stored[attempt].state, "done");
});

test("crank: an in-flight attempt left by a crash is never re-typed", async () => {
  const { app, calls, deps } = await fixture();
  const t = await app.inject({ method: "POST", url: "/api/wingman/crank/transcribe", headers: auth, payload: { key: "Workspace:2:200", audio_b64: "T2dnUw==" } });
  const { attempt } = t.json();
  const stored = JSON.parse(await readFile(deps.statePath, "utf8"));
  stored[attempt].state = "inflight";
  await writeFile(deps.statePath, JSON.stringify(stored));
  const s = await app.inject({ method: "POST", url: "/api/wingman/crank/send", headers: auth, payload: { attempt } });
  assert.equal(s.statusCode, 409);
  assert.equal(calls.filter(c => c.cmd.endsWith("zcrank-send")).length, 0);
});

test("crank: expired, unknown and changed-pane attempts type nothing", async () => {
  const { app, calls, state, tick } = await fixture();
  const mk = async () => (await app.inject({ method: "POST", url: "/api/wingman/crank/transcribe", headers: auth, payload: { key: "Workspace:2:200", audio_b64: "T2dnUw==" } })).json().attempt;
  const old = await mk();
  tick(6 * 60_000);
  assert.equal((await app.inject({ method: "POST", url: "/api/wingman/crank/send", headers: auth, payload: { attempt: old } })).statusCode, 410);
  const unknown = await app.inject({ method: "POST", url: "/api/wingman/crank/send", headers: auth, payload: { attempt: "00000000-0000-4000-8000-000000000000" } });
  assert.equal(unknown.statusCode, 410);
  const moved = await mk();
  state.panes.panes[1].sessionId = "33333333-3333-3333-3333-333333333333";
  const res = await app.inject({ method: "POST", url: "/api/wingman/crank/send", headers: auth, payload: { attempt: moved } });
  assert.equal(res.json().outcome, "stale");
  assert.equal(calls.filter(c => c.cmd.endsWith("zcrank-send")).length, 0);
});

test("crank: refused and unconfirmed exits are reported, not retried", async () => {
  const { app, calls, state } = await fixture();
  state.sendCode = 3;
  const attempt = (await app.inject({ method: "POST", url: "/api/wingman/crank/transcribe", headers: auth, payload: { key: "Workspace:2:200", audio_b64: "T2dnUw==" } })).json().attempt;
  const s = await app.inject({ method: "POST", url: "/api/wingman/crank/send", headers: auth, payload: { attempt } });
  assert.equal(s.json().outcome, "unconfirmed");
  assert.equal(s.json().ok, false);
  await app.inject({ method: "POST", url: "/api/wingman/crank/send", headers: auth, payload: { attempt } });
  assert.equal(calls.filter(c => c.cmd.endsWith("zcrank-send")).length, 1);
});

test("transcribe refuses slash commands and empty audio", async () => {
  const { app } = await fixture({
    fetchImpl: (async () => new Response(JSON.stringify({ text: "/clear" }))) as typeof fetch,
  });
  const bad = await app.inject({ method: "POST", url: "/api/wingman/crank/transcribe", headers: auth, payload: { key: "Workspace:2:200", audio_b64: "" } });
  assert.equal(bad.statusCode, 400);
  const cmd = await app.inject({ method: "POST", url: "/api/wingman/crank/transcribe", headers: auth, payload: { key: "Workspace:2:200", audio_b64: "T2dnUw==" } });
  assert.equal(cmd.json().reason, "command_text");
});
