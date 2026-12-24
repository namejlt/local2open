import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { AppError } from '../src/errors.js';
import { Local2OpenServer } from '../src/server.js';

const TOKEN = 'test-bootstrap-token-that-is-long-enough-0123456789';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class StubManager {
  constructor() {
    this.state = {
      status: 'idle',
      provider: null,
      target: null,
      publicUrl: null,
      error: null,
      logs: [],
      capabilities: { tailscale: { installed: false } },
    };
    this.startCalls = [];
    this.stopCalls = 0;
    this.startError = null;
    this.adminPort = null;
  }

  setAdminPort(port) {
    this.adminPort = port;
  }

  getState() {
    return structuredClone(this.state);
  }

  async start(payload) {
    this.startCalls.push(payload);
    if (this.startError) throw this.startError;
    this.state = { ...this.state, status: 'starting', provider: payload.provider ?? 'quick', target: payload.target };
    return this.getState();
  }

  async stop() {
    this.stopCalls += 1;
    this.state = { ...this.state, status: 'idle', provider: null, target: null };
    return this.getState();
  }
}

async function makeServer(t, options = {}) {
  const manager = new StubManager();
  const loggerLines = [];
  const server = new Local2OpenServer({
    manager,
    bootstrapToken: TOKEN,
    logger: (line) => loggerLines.push(line),
    ...options,
  });
  const origin = await server.listen();
  t.after(async () => {
    await server.close();
  });
  return { manager, server, origin, loggerLines };
}

async function postJson(origin, path, body, { cookie, originHeader = origin, guard = '1', contentType = 'application/json', rawBody, extraHeaders = {} } = {}) {
  const headers = { ...extraHeaders };
  if (cookie) headers.Cookie = cookie;
  if (originHeader !== null) headers.Origin = originHeader;
  if (guard !== null) headers['X-Local2Open'] = guard;
  if (contentType !== null) headers['Content-Type'] = contentType;
  return fetch(`${origin}${path}`, {
    method: 'POST',
    headers,
    body: rawBody ?? JSON.stringify(body),
    redirect: 'manual',
  });
}

async function json(response) {
  return response.json();
}

async function bootstrap(origin, token = TOKEN) {
  const response = await postJson(origin, '/api/session', { token });
  assert.equal(response.status, 200);
  const setCookie = response.headers.get('set-cookie');
  return { cookie: setCookie.split(';')[0], setCookie };
}

function rawRequest(origin, { method = 'GET', path = '/', headers = {}, chunks } = {}) {
  const url = new URL(origin);
  return new Promise((resolve, reject) => {
    const request = http.request(
      { hostname: url.hostname, port: url.port, path, method, headers, setHost: false },
      (response) => {
        const parts = [];
        response.on('data', (part) => parts.push(part));
        response.on('end', () => resolve({
          status: response.statusCode,
          headers: response.headers,
          text: Buffer.concat(parts).toString('utf8'),
        }));
      },
    );
    request.on('error', reject);
    if (chunks) for (const chunk of chunks) request.write(chunk);
    request.end();
  });
}

test('the shell is public and carries CSP and anti-framing headers', async (t) => {
  const { origin } = await makeServer(t);
  const response = await fetch(`${origin}/`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/html/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.match(await response.text(), /Local2Open/);
});

test('bootstrap exchanges a one-time token for an HttpOnly SameSite session cookie', async (t) => {
  const { origin } = await makeServer(t);
  let response = await fetch(`${origin}/api/state`);
  assert.equal(response.status, 401);
  assert.equal((await json(response)).error.code, 'UNAUTHENTICATED');

  // The fragment is never sent to the server; an empty or forged cookie cannot authenticate.
  response = await fetch(`${origin}/api/state`, { headers: { Cookie: 'local2open_session=forged' } });
  assert.equal(response.status, 401);

  response = await postJson(origin, '/api/session', { token: TOKEN }, { guard: null });
  assert.equal(response.status, 403);
  assert.equal((await json(response)).error.code, 'CSRF_HEADER_MISSING');
  response = await postJson(origin, '/api/session', { token: TOKEN }, { originHeader: 'http://127.0.0.1:1' });
  assert.equal(response.status, 403);
  assert.equal((await json(response)).error.code, 'ORIGIN_REJECTED');

  const exchanged = await postJson(origin, '/api/session', { token: TOKEN });
  assert.equal(exchanged.status, 200);
  const setCookie = exchanged.headers.get('set-cookie');
  assert.match(setCookie, /^local2open_session=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=43200$/);
  assert.equal(setCookie.includes(TOKEN), false);
  const body = await json(exchanged);
  assert.deepEqual(Object.keys(body).sort(), ['authenticated', 'expiresAt']);
  assert.equal(body.authenticated, true);
  assert.equal(JSON.stringify(body).includes(TOKEN), false);

  const cookie = setCookie.split(';')[0];
  response = await fetch(`${origin}/api/state`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  assert.equal((await json(response)).status, 'idle');

  // Reusing the same bootstrap credential cannot mint a second session.
  response = await postJson(origin, '/api/session', { token: TOKEN });
  assert.equal(response.status, 401);
  assert.equal((await json(response)).error.code, 'INVALID_BOOTSTRAP');
  response = await fetch(`${origin}/api/state`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200, 'a failed reuse attempt does not revoke the legitimate session');

  // A duplicate cookie cannot shadow the valid first cookie with an attacker-chosen one.
  response = await fetch(`${origin}/api/state`, { headers: { Cookie: `local2open_session=forged; ${cookie}` } });
  assert.equal(response.status, 401);
});

test('state-changing routes require same origin, the console header, and a live session', async (t) => {
  const { origin, manager } = await makeServer(t);
  const { cookie } = await bootstrap(origin);
  const attempts = [
    { name: 'missing origin', options: { originHeader: null } },
    { name: 'foreign origin', options: { originHeader: 'http://evil.example' } },
    { name: 'other local port', options: { originHeader: 'http://127.0.0.1:9' } },
    { name: 'missing console header', options: { guard: null } },
    { name: 'wrong console header', options: { guard: 'true' } },
    { name: 'cross-site fetch metadata', options: { extraHeaders: { 'Sec-Fetch-Site': 'cross-site' } } },
  ];
  for (const attempt of attempts) {
    for (const path of ['/api/tunnel/start', '/api/tunnel/stop']) {
      const response = await postJson(origin, path, {}, { cookie, ...attempt.options });
      assert.equal(response.status, 403, `${path}: ${attempt.name}`);
      assert.match((await json(response)).error.code, /^(ORIGIN_REJECTED|CSRF_HEADER_MISSING|CROSS_SITE_REJECTED)$/);
    }
  }
  assert.equal(manager.startCalls.length, 0);
  assert.equal(manager.stopCalls, 0);

  let response = await postJson(origin, '/api/tunnel/start', {}, { originHeader: null });
  assert.equal(response.status, 403, 'guard runs before revealing session state');
  response = await postJson(origin, '/api/tunnel/start', {});
  assert.equal(response.status, 401);
  assert.equal((await json(response)).error.code, 'UNAUTHENTICATED');
  response = await postJson(origin, '/api/tunnel/stop', {}, { cookie: `${cookie}; local2open_session=evil` });
  assert.equal(response.status, 200, 'the valid first cookie is used');
  assert.equal(manager.stopCalls, 1);
  assert.equal(manager.startCalls.length, 0);
});

test('authorized start and stop reach the manager, with validation and unknown errors kept safe', async (t) => {
  const { origin, manager, loggerLines } = await makeServer(t);
  const { cookie } = await bootstrap(origin);
  let response = await postJson(origin, '/api/tunnel/start', { provider: 'quick', target: '3000', ignored: 'x' }, { cookie });
  assert.equal(response.status, 202);
  assert.deepEqual(manager.startCalls[0], { provider: 'quick', target: '3000', ignored: 'x' });
  assert.equal((await json(response)).status, 'starting');

  manager.startError = new AppError('TARGET_NOT_LOCAL', '只允许本机回环地址。', { status: 400 });
  response = await postJson(origin, '/api/tunnel/start', { provider: 'quick', target: 'https://example.com' }, { cookie });
  assert.equal(response.status, 400);
  assert.deepEqual(await json(response), { error: { code: 'TARGET_NOT_LOCAL', message: '只允许本机回环地址。' } });

  const hiddenMessage = 'SECRET-DO-NOT-LEAK /srv/private/path';
  manager.startError = new Error(hiddenMessage);
  response = await postJson(origin, '/api/tunnel/start', {
    provider: 'named',
    target: '3000',
    tunnelToken: 'secret-tunnel-token-value',
    publicUrl: 'app.example.com',
  }, { cookie });
  assert.equal(response.status, 500);
  const text = await response.text();
  assert.equal(text.includes(hiddenMessage), false);
  assert.equal(text.includes('secret-tunnel-token-value'), false);
  assert.deepEqual(JSON.parse(text), { error: { code: 'INTERNAL_ERROR', message: '操作没有成功。请稍后重试，或查看启动终端的日志。' } });
  assert.equal(loggerLines.join('\n').includes(hiddenMessage), false);
  assert.equal(loggerLines.join('\n').includes('secret-tunnel-token-value'), false);

  manager.startError = new AppError('TUNNEL_BUSY', '已有一条隧道在运行或正在启动，请先停止它。', { status: 409 });
  response = await postJson(origin, '/api/tunnel/start', { provider: 'quick', target: '3000' }, { cookie });
  assert.equal(response.status, 409);
  assert.equal((await json(response)).error.code, 'TUNNEL_BUSY');

  response = await postJson(origin, '/api/tunnel/stop', null, { cookie, rawBody: '' });
  assert.equal(response.status, 200);
  assert.equal(manager.stopCalls, 1);
  assert.equal((await json(response)).status, 'idle');
});

test('API rejects wrong media types, malformed JSON, non-objects, and oversized bodies', async (t) => {
  const { origin, manager } = await makeServer(t, { maxBodyBytes: 256 });
  const { cookie } = await bootstrap(origin);

  let response = await postJson(origin, '/api/tunnel/start', { provider: 'quick', target: '3000' }, { cookie, contentType: 'text/plain' });
  assert.equal(response.status, 415);
  assert.equal((await json(response)).error.code, 'UNSUPPORTED_MEDIA_TYPE');
  response = await postJson(origin, '/api/tunnel/start', null, { cookie, rawBody: '{"target":' });
  assert.equal(response.status, 400);
  assert.equal((await json(response)).error.code, 'INVALID_JSON');
  for (const rawBody of ['[]', '"quick"', 'null', '123']) {
    response = await postJson(origin, '/api/tunnel/start', null, { cookie, rawBody });
    assert.equal(response.status, 400, rawBody);
    assert.equal((await json(response)).error.code, 'INVALID_JSON', rawBody);
  }
  assert.equal(manager.startCalls.length, 0);

  response = await postJson(origin, '/api/tunnel/start', { target: 'x'.repeat(300) }, { cookie });
  assert.equal(response.status, 413);
  assert.equal((await json(response)).error.code, 'PAYLOAD_TOO_LARGE');

  // Also exercise a chunked body without Content-Length, so the streaming cap is tested.
  response = await fetch(`${origin}/api/tunnel/start`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: origin, 'X-Local2Open': '1', 'Content-Type': 'application/json' },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"target":"'));
        controller.enqueue(new TextEncoder().encode('x'.repeat(150)));
        controller.enqueue(new TextEncoder().encode('x'.repeat(150)));
        controller.enqueue(new TextEncoder().encode('"}'));
        controller.close();
      },
    }),
    duplex: 'half',
  });
  assert.equal(response.status, 413);
  assert.equal((await json(response)).error.code, 'PAYLOAD_TOO_LARGE');
  assert.equal(manager.startCalls.length, 0);
});

test('sessions expire on the server even if a client keeps an old cookie', async (t) => {
  const { origin, manager } = await makeServer(t, { sessionTtlMs: 45 });
  const { cookie } = await bootstrap(origin);
  let response = await fetch(`${origin}/api/state`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  await sleep(70);
  response = await fetch(`${origin}/api/state`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 401);
  assert.equal((await json(response)).error.code, 'UNAUTHENTICATED');
  const stop = await postJson(origin, '/api/tunnel/stop', {}, { cookie });
  assert.equal(stop.status, 401);
  assert.equal(manager.stopCalls, 0);
});

test('repeated bad bootstrap attempts trigger a temporary lockout without consuming the valid token', async (t) => {
  const { origin } = await makeServer(t, { maxBootstrapFailures: 3, bootstrapLockoutMs: 70 });
  for (let i = 0; i < 3; i += 1) {
    const response = await postJson(origin, '/api/session', { token: `wrong-${i}` });
    assert.equal(response.status, 401);
  }
  let response = await postJson(origin, '/api/session', { token: TOKEN });
  assert.equal(response.status, 429);
  assert.equal((await json(response)).error.code, 'TOO_MANY_ATTEMPTS');
  assert.ok(Number(response.headers.get('retry-after')) >= 1);
  await sleep(90);
  response = await postJson(origin, '/api/session', { token: TOKEN });
  assert.equal(response.status, 200);
});

test('host allowlisting, method limits, and closed route tables reject traversal and unauthenticated probing', async (t) => {
  const { origin } = await makeServer(t);
  const url = new URL(origin);
  let response = await rawRequest(origin, { path: '/api/state', headers: { Host: 'evil.example' } });
  assert.equal(response.status, 403);
  assert.equal(JSON.parse(response.text).error.code, 'INVALID_HOST');
  response = await rawRequest(origin, { path: '/api/state', headers: { Host: `127.0.0.1:${Number(url.port) + 1}` } });
  assert.equal(response.status, 403);
  response = await rawRequest(origin, { path: '//evil.example/api/state', headers: { Host: url.host } });
  assert.equal(response.status, 400);

  for (const path of ['/package.json', '/src/server.js', '/..%2fpackage.json', '/%2e%2e/package.json', '/api/unknown', '/api/state?x=1', '/assets/../package.json']) {
    response = await fetch(`${origin}${path}`);
    assert.equal(response.status, 404, path);
    const text = await response.text();
    assert.equal(text.includes('"scripts"'), false, path);
  }
  response = await fetch(`${origin}/api/state`, { method: 'HEAD' });
  assert.equal(response.status, 405);
  response = await fetch(`${origin}/api/state`, { method: 'POST' });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET');
  response = await fetch(`${origin}/api/tunnel/start`, { method: 'GET' });
  assert.equal(response.status, 405);
  response = await fetch(`${origin}/api/session`, { method: 'OPTIONS', headers: { Origin: origin } });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  response = await rawRequest(origin, { method: 'GET', path: `http://evil.example/`, headers: { Host: url.host } });
  assert.equal(response.status, 400);
});

test('the listener is loopback-only and tells the manager its actual port', async (t) => {
  const { origin, manager, server } = await makeServer(t);
  const address = server._server.address();
  assert.equal(address.address, '127.0.0.1');
  assert.equal(Number(new URL(origin).port), address.port);
  assert.equal(manager.adminPort, address.port);
  assert.throws(
    () => new Local2OpenServer({ manager, bootstrapToken: TOKEN, host: '0.0.0.0' }),
    /loopback/,
  );
  assert.throws(
    () => new Local2OpenServer({ manager, bootstrapToken: 'short' }),
    /at least 32/,
  );
});
