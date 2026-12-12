import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";
import { request, createServer } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { registerSessionFocusRoutes, opCredentialsProvider, type FocusDeps } from "./session-focus.js";
import { registerHttpPolicy } from "./http-policy.js";
import { deviceCredentialsProvider } from "./focus-device-auth.js";
const ID = '11111111-1111-4111-8111-111111111111';
const DEVICE = 'fixture-device-' + 'x'.repeat(40);
const AUTH = { authorization: `Bearer ${DEVICE}` };
function build(answer: (method: string, headers: Headers, body: string | undefined) => Response = () => Response.json({ projects: [] }), creds?: FocusDeps['credentials']) {
  const calls: Array<{ url: string; method: string; headers: Headers; body: string | undefined; redirect: string | undefined }> = [];
  const deps: FocusDeps = { baseUrl: 'http://127.0.0.1:8791/v1/session-focus',
    credentials: creds ?? (async () => ({ clientId: 'fixture-sidecar-id', clientSecret: 'fixture-sidecar-secret' })),
    fetchImpl: (async (url, init) => {
      const method = init?.method ?? 'GET', headers = new Headers(init?.headers), body = init?.body as string | undefined;
      calls.push({ url: String(url), method, headers, body, redirect: init?.redirect });
      return answer(method, headers, body);
    }) as typeof fetch };
  const app = Fastify();
  registerSessionFocusRoutes(app, deps, async () => [DEVICE]);
  // Same registration and order as server.ts: exercise the actual global policy, not a bare app.
  registerHttpPolicy(app);
  app.get('/other', async () => ({ ok: true }));
  return { app, calls };
}

test('anonymous, wrong bearer and browser preflights fail closed before upstream; all scope responses no-store', async () => {
  const { app, calls } = build();
  try {
    for (const method of ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS', 'HEAD'] as const) {
      const r = await app.inject({ method, url: '/api/session-focus/sessions', headers: { origin: 'https://untrusted.invalid' } });
      assert.equal(r.statusCode, 401); assert.equal(r.headers['cache-control'], 'no-store');
      assert.equal(r.headers['access-control-allow-origin'], undefined);
    }
    const wrong = await app.inject({ url: '/api/session-focus/projects', headers: { authorization: 'Bearer invalid' } });
    assert.equal(wrong.statusCode, 401); assert.equal(calls.length, 0);
    const opts = await app.inject({ method: 'OPTIONS', url: '/api/session-focus/projects', headers: AUTH });
    assert.equal(opts.statusCode, 404); assert.equal(opts.headers['access-control-allow-origin'], undefined);
    const other = await app.inject('/other'); assert.equal(other.headers['access-control-allow-origin'], '*');
  } finally { await app.close(); }
});

test('authenticated projects forwards only sidecar credentials, refuses traversal and action endpoints', async () => {
  const { app, calls } = build();
  try {
    const r = await app.inject({ url: '/api/session-focus/projects', headers: { ...AUTH, origin: 'https://agent-pad.delo.sh' } });
    assert.equal(r.statusCode, 200); assert.equal(r.headers['access-control-allow-origin'], undefined);
    assert.equal(calls[0].headers.get('authorization'), null);
    assert.equal(calls[0].headers.get('origin'), null);
    assert.equal(calls[0].headers.get('cf-access-client-secret'), 'fixture-sidecar-secret');
    assert.equal(calls[0].redirect, 'error');
    for (const path of ['sessions/%2e%2e', 'sessions/%2Fhands', 'sessions/not-a-uuid', 'hands', 'dispatch']) {
      const refused = await app.inject({ url: '/api/session-focus/' + path, headers: AUTH });
      assert.equal(refused.statusCode, 404); assert.equal(refused.headers['cache-control'], 'no-store');
    }
    assert.equal(calls.length, 1);
    assert.doesNotMatch(r.body, /fixture-sidecar|fixture-device/);
  } finally { await app.close(); }
});

test('CRUD preserves verbatim payload, exact If-Match and ETag including 412/428', async () => {
  const { app, calls } = build((method, headers) => {
    if (method === 'PATCH') return Response.json({ error: 'changed' }, { status: headers.has('if-match') ? 412 : 428 });
    return Response.json({ session: { session_id: ID, revision: 3, intent: 'monitoring_only', action_authorized: false }, monitoring: { status: 'off_duty' } }, { status: method === 'POST' ? 201 : 200, headers: { etag: '"3"' } });
  });
  try {
    for (const method of ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] as const) {
      const url = '/api/session-focus/sessions' + (method === 'POST' ? '' : '/' + ID);
      const payload = ['POST', 'PATCH', 'PUT'].includes(method) ? { text: 'Verbatim  two spaces', projects: [{ mention: 'ambiguous' }] } : undefined;
      const r = await app.inject({ method, url, headers: { ...AUTH, 'if-match': '"2"' }, payload });
      assert.equal(r.statusCode, method === 'POST' ? 201 : method === 'PATCH' ? 412 : 200);
      assert.equal(r.headers['cache-control'], 'no-store');
      if (method === 'PATCH' || method === 'PUT' || method === 'DELETE') assert.equal(calls.at(-1)?.headers.get('if-match'), '"2"');
      if (payload) assert.deepEqual(JSON.parse(calls.at(-1)!.body!), payload);
      if (method !== 'PATCH') assert.equal(r.headers.etag, '"3"');
    }
    const missing = await app.inject({ method: 'PATCH', url: '/api/session-focus/sessions/' + ID, headers: AUTH, payload: { text: 'x' } });
    assert.equal(missing.statusCode, 428);
  } finally { await app.close(); }
});

test('upstream authentication is generic 503; 401 invalidates cache, later request resolves rotation without blind replay', async () => {
  let invalidated = 0, read = 0;
  const provider = Object.assign(async () => { read++; return { clientId: 'id', clientSecret: invalidated ? 'rotated' : 'old' }; }, { invalidate: () => { invalidated++; } });
  const { app, calls } = build((_, h) => h.get('cf-access-client-secret') === 'old' ? Response.json({ error: 'private-sidecar-auth' }, { status: 401 }) : Response.json({ projects: [] }), provider);
  try {
    const first = await app.inject({ url: '/api/session-focus/projects', headers: AUTH });
    assert.equal(first.statusCode, 503); assert.deepEqual(first.json(), { error: 'focus_unavailable' });
    assert.equal(invalidated, 1); assert.equal(calls.length, 1);
    assert.equal((await app.inject({ url: '/api/session-focus/projects', headers: AUTH })).statusCode, 200);
    assert.equal(read, 2);
  } finally { await app.close(); }
});

test('upstream forbidden, server failure, non-JSON and network failure never leak internals', async () => {
  for (const answer of [() => Response.json({ error: 'private detail' }, { status: 403 }), () => Response.json({ error: 'private detail' }, { status: 500 }), () => new Response('private html'), () => { throw Error('private socket') }]) {
    const { app } = build(answer);
    try { const r = await app.inject({ url: '/api/session-focus/projects', headers: AUTH }); assert.equal(r.statusCode, 503); assert.deepEqual(r.json(), { error: 'focus_unavailable' }); }
    finally { await app.close(); }
  }
});

test('device provider reuses HOLOC-73 map, per-device override and exact existing vault reference', async () => {
  const ref = 'op://DeLoSecrets/Holocene Auto digest device/secret';
  const refs: string[] = [];
  const load = deviceCredentialsProvider({ JEV_DIGEST_DEVICES: JSON.stringify({ 'holocene-auto': 'short' }), JEV_DIGEST_DEVICE_HOLOCENE_AUTO: ref }, async r => { refs.push(r); return DEVICE });
  assert.deepEqual(await load(), [DEVICE]); assert.deepEqual(refs, [ref]);
  assert.deepEqual(await deviceCredentialsProvider({})(), []);
  assert.deepEqual(await deviceCredentialsProvider({ JEV_DIGEST_DEVICES: '[]' })(), []);
  assert.deepEqual(await deviceCredentialsProvider({ JEV_DIGEST_DEVICE_X: ref }, async () => { throw Error('private') })(), []);
});

test('real HTTP encoded static segments cannot bypass empty-device auth or OPTIONS policy in either hook order', async () => {
  for (const policyFirst of [false, true]) {
    const app = Fastify(); let calls = 0;
    if (policyFirst) registerHttpPolicy(app);
    registerSessionFocusRoutes(app, { baseUrl: 'http://127.0.0.1:8791/v1/session-focus',
      credentials: async () => ({ clientId: 'fixture', clientSecret: 'fixture' }),
      fetchImpl: (async () => { calls++; return Response.json({ fixture: true }); }) as typeof fetch }, async () => []);
    if (!policyFirst) registerHttpPolicy(app);
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const cases = [
        ['GET', '/api/%73ession-focus/projects'], ['POST', '/api/session%2dfocus/sessions'],
        ['PUT', '/%61pi/session-focus/sessions/' + ID], ['PATCH', '/api/session-focus/sessions/%31' + ID.slice(1)],
        ['DELETE', '/api/%73ession-focus/sessions/' + ID], ['OPTIONS', '/api/%73ession-focus/projects'],
        ['OPTIONS', '/%61pi/session%2Dfocus/sessions'],
      ];
      for (const [method, path] of [...cases, ['GET', '/api/session-focus/projects'], ['OPTIONS', '/api/session-focus/projects']]) {
        const result = await new Promise<{ status: number; headers: Record<string, unknown> }>((resolve, reject) => {
          const req = request(address + path, { method, headers: { origin: 'https://untrusted.invalid', 'content-type': 'application/json' } }, res => {
            res.resume(); res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers }));
          });
          req.on('error', reject); req.end(method === 'POST' || method === 'PUT' || method === 'PATCH' ? '{"text":"fixture","projects":[]}' : undefined);
        });
        assert.equal(result.status, path.includes('%') ? 404 : 401, `${method} ${path}, policyFirst=${policyFirst}`);
        assert.equal(result.headers['cache-control'], 'no-store');
        assert.equal(result.headers['access-control-allow-origin'], undefined);
        assert.equal(result.headers['access-control-allow-methods'], undefined);
      }
      assert.equal(calls, 0);
    } finally { await app.close(); }
  }
});

test('registry authenticates independently, revokes and fails closed through real focus route and router', async () => {
  const root = await mkdtemp(join(tmpdir(), 'focus-registry-'));
  const a = 'fixture-a-' + 'a'.repeat(40), b = 'fixture-b-' + 'b'.repeat(40);
  const ids = ['a'.repeat(26), 'b'.repeat(26)];
  let available = true, duplicate = false, removedA = false;
  const bao = createServer((req, res) => {
    const id = req.url?.split('/').at(-1);
    if (!available || (removedA && id === ids[0]) || !ids.includes(id ?? '')) { res.writeHead(404).end(); return; }
    const secret = id === ids[0] || duplicate ? a : b;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: { data: { origin: 'native', item: { id, fields: [{ id: 'credential', label: 'credential', value: secret }] } }, metadata: { version: 1 } } }));
  });
  await new Promise<void>(resolve => bao.listen(0, '127.0.0.1', resolve));
  const addr = bao.address(); assert(addr && typeof addr !== 'string');
  const registry = join(root, 'registry.json'), router = join(root, 'router.json'), token = join(root, 'token');
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  const devices = { a: { status: 'enrolled', credential_ref: `op://DeLoSecrets/${ids[0]}/credential`, credential_digest: digest(a) }, b: { status: 'enrolled', credential_ref: `op://DeLoSecrets/${ids[1]}/credential`, credential_digest: digest(b) } };
  const save = () => writeFile(registry, JSON.stringify({ version: 1, devices }));
  await writeFile(token, 'synthetic');
  await writeFile(router, JSON.stringify({ mode: 'primary', bao_addr: `http://127.0.0.1:${addr.port}`, token_file: token }));
  await save();
  const provider = deviceCredentialsProvider({ ...process.env, HOLOCENE_DEVICE_REGISTRY: registry, OP_ROUTER_CONFIG: router, XDG_STATE_HOME: root, JEV_DIGEST_DEVICE_LEGACY: DEVICE });
  const app = Fastify(); let calls = 0;
  registerSessionFocusRoutes(app, { baseUrl: 'http://127.0.0.1:8791/v1/session-focus', credentials: async () => ({ clientId: 'id', clientSecret: 'secret' }), fetchImpl: (async () => { calls++; return Response.json({ projects: [] }); }) as typeof fetch }, provider);
  const run = (secret?: string) => app.inject({ url: '/api/session-focus/projects', headers: secret ? { authorization: `Bearer ${secret}` } : {} });
  try {
    assert.equal((await run(a)).statusCode, 200); assert.equal((await run(b)).statusCode, 200);
    for (const wrong of [undefined, DEVICE, 'fixture-unknown-' + 'u'.repeat(40)]) assert.equal((await run(wrong)).statusCode, 401);
    devices.a.status = 'revoked'; await save(); removedA = true;
    assert.equal((await run(a)).statusCode, 401); assert.equal((await run(b)).statusCode, 200);
    duplicate = true; assert.equal((await run(b)).statusCode, 401); duplicate = false;
    available = false; const denied = await run(b); assert.equal(denied.statusCode, 401); assert.doesNotMatch(denied.body, /fixture|credential|op:\/\//);
    assert.equal(calls, 3);
    await rm(registry); assert.equal((await run(b)).statusCode, 401);
  } finally { await app.close(); await new Promise<void>(resolve => bao.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
});

test('real op provider exposes explicit invalidation without exposing cached values', async () => {
  const provider = opCredentialsProvider(); assert.equal(typeof provider.invalidate, 'function'); provider.invalidate?.();
});
