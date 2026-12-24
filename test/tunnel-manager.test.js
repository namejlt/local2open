import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { PassThrough } from 'node:stream';

import { probeLocal } from '../src/network.js';
import { TunnelManager } from '../src/tunnel-manager.js';

const TOKEN = 'eyJhIjoiZXhhbXBsZSIsInQiOiJ0b2tlbiIsInMiOiJzZWNyZXQifQ==';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, { timeout = 2500, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(4);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

class FakeChild extends EventEmitter {
  constructor(pid) {
    super();
    this.pid = pid;
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.exitCode = null;
    this.signalCode = null;
  }

  write(text, stream = 'stdout') {
    this[stream].write(text);
  }

  close(code = 0, signal = null) {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.exitCode = code;
    this.signalCode = signal;
    this.stdout.end();
    this.stderr.end();
    this.emit('close', code, signal);
  }
}

function harness(t, options = {}) {
  const spawnCalls = [];
  const children = [];
  const terminated = [];
  const loggerLines = [];
  const stats = { ensureCalls: 0, probeCalls: 0 };
  let nextPid = 10000;
  const defaults = {
    dataDir: 'unused-test-dir',
    platform: 'linux',
    probeImpl: async () => {
      stats.probeCalls += 1;
      return { ok: true };
    },
    ensureCloudflaredImpl: async ({ onProgress } = {}) => {
      stats.ensureCalls += 1;
      onProgress?.('测试：官方客户端已就绪。');
      return '/fake/cloudflared';
    },
    findTailscaleImpl: () => null,
    spawnImpl: (binary, args, spawnOptions) => {
      spawnCalls.push({ binary, args, options: spawnOptions });
      const child = new FakeChild(nextPid++);
      children.push(child);
      return child;
    },
    terminateImpl: async (child) => {
      terminated.push(child);
      if (child.exitCode === null && child.signalCode === null) child.close(0, null);
    },
    logger: (line) => loggerLines.push(line),
    retryDelaysMs: [25, 25],
    startTimeoutMs: 400,
    killTimeoutMs: 40,
  };
  const manager = new TunnelManager({ ...defaults, ...options });
  t.after(async () => {
    await manager.shutdown();
    for (const child of children) child.close(0, null);
  });
  return { manager, spawnCalls, children, terminated, loggerLines, stats };
}

test('start probes the target, launches cloudflared, and reports online only from its URL log', async (t) => {
  const { manager, spawnCalls, children, loggerLines } = harness(t);
  assert.deepEqual(manager.getCapabilities(), { tailscale: { installed: false } });

  const started = await manager.start({ provider: 'quick', target: 'localhost:3000' });
  assert.equal(started.status, 'starting');
  await waitFor(() => children.length === 1, { label: 'cloudflared spawn' });
  assert.equal(spawnCalls[0].binary, '/fake/cloudflared');
  assert.deepEqual(spawnCalls[0].args, ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', 'http://localhost:3000']);
  assert.equal(spawnCalls[0].options.stdio[0], 'ignore');
  assert.equal(spawnCalls[0].options.windowsHide, true);
  assert.equal(spawnCalls[0].options.detached, true);

  children[0].write('\u001b[32mINF\u001b[0m Starting tunnel to https://api.trycloudflare.com/docs\n');
  await sleep(15);
  assert.equal(manager.getState().status, 'starting', 'a docs URL must not be treated as the assigned tunnel');

  children[0].write('\u001b[32mINF\u001b[0m Your quick Tunnel is https://soft-fox-likes-music');
  children[0].write('.trycloudflare.com |\r\n');
  await waitFor(() => manager.getState().status === 'online', { label: 'online state' });
  const state = manager.getState();
  assert.equal(state.publicUrl, 'https://soft-fox-likes-music.trycloudflare.com');
  assert.equal(state.provider, 'quick');
  assert.equal(state.target, 'http://localhost:3000');
  assert.equal(state.restarts, 0);
  assert.equal(state.error, null);
  assert.ok(state.startedAt);
  assert.ok(state.onlineAt >= state.startedAt);
  assert.equal(state.logs.some((line) => line.includes('公网入口已就绪')), true);
  assert.equal(state.logs.join('\n').includes('\u001b'), false);
  assert.equal(loggerLines.join('\n').includes('\u001b'), false);
});

test('an unreachable local service fails with a friendly error and can be retried', async (t) => {
  let serviceOnline = false;
  const { manager, children, stats } = harness(t, {
    probeImpl: async () => {
      stats.probeCalls += 1;
      return { ok: serviceOnline };
    },
  });
  await manager.start({ provider: 'quick', target: '3000' });
  await waitFor(() => manager.getState().status === 'error', { label: 'probe error' });
  let state = manager.getState();
  assert.equal(state.error.code, 'LOCAL_SERVICE_UNAVAILABLE');
  assert.match(state.error.message, /无法连接本地服务 http:\/\/localhost:3000/);
  assert.equal(children.length, 0);
  assert.equal(stats.ensureCalls, 0, 'do not download a client when the app is not listening');

  serviceOnline = true;
  await manager.start({ provider: 'quick', target: '3000' });
  await waitFor(() => children.length === 1, { label: 'successful retry spawn' });
  children[0].write('INF https://brave-otter-tests-retry.trycloudflare.com\n');
  await waitFor(() => manager.getState().status === 'online', { label: 'retry online' });
  state = manager.getState();
  assert.equal(state.error, null);
  assert.equal(state.logs.some((line) => line.includes('无法连接本地服务')), false, 'new attempts start with fresh logs');
});

test('an unexpected exit reconnects at most twice, then reports exhaustion', async (t) => {
  const { manager, children } = harness(t, { retryDelaysMs: [20, 20] });
  await manager.start({ provider: 'quick', target: '3000' });
  await waitFor(() => children.length === 1);
  children[0].write('INF https://first-quick-attempt.trycloudflare.com\n');
  await waitFor(() => manager.getState().status === 'online');

  children[0].close(1);
  await waitFor(() => manager.getState().status === 'reconnecting', { label: 'first reconnecting state' });
  assert.equal(manager.getState().restarts, 1);
  assert.equal(manager.getState().publicUrl, null, 'do not keep advertising a dead URL');
  assert.equal(manager.getState().error.code, 'RECONNECTING');

  await waitFor(() => children.length === 2, { label: 'first restart child' });
  assert.equal(manager.getState().status, 'reconnecting');
  children[1].write('INF https://second-quick-attempt.trycloudflare.com\n');
  await waitFor(() => manager.getState().status === 'online');
  assert.equal(manager.getState().restarts, 1);
  assert.equal(manager.getState().publicUrl, 'https://second-quick-attempt.trycloudflare.com');

  children[1].close(1);
  await waitFor(() => manager.getState().restarts === 2, { label: 'second restart scheduled' });
  await waitFor(() => children.length === 3, { label: 'second restart child' });
  children[2].write('INF https://third-quick-attempt.trycloudflare.com\n');
  await waitFor(() => manager.getState().status === 'online');
  assert.equal(manager.getState().publicUrl, 'https://third-quick-attempt.trycloudflare.com');

  children[2].close(1);
  await waitFor(() => manager.getState().status === 'error', { label: 'exhausted error' });
  const state = manager.getState();
  assert.equal(state.error.code, 'RECONNECT_EXHAUSTED');
  assert.match(state.error.message, /已自动重连 2 次仍未恢复/);
  assert.equal(state.publicUrl, null);
  assert.equal(state.restarts, 2);
  await sleep(70);
  assert.equal(children.length, 3, 'no fourth process is launched');
});

test('manual stop during reconnect cancels its timer and never resurrects the tunnel', async (t) => {
  const { manager, children } = harness(t, { retryDelaysMs: [90] });
  await manager.start({ provider: 'quick', target: '3000' });
  await waitFor(() => children.length === 1);
  children[0].write('INF https://cancelled-before-retry.trycloudflare.com\n');
  await waitFor(() => manager.getState().status === 'online');
  children[0].close(1);
  await waitFor(() => manager.getState().status === 'reconnecting');
  const stopped = await manager.stop();
  assert.equal(stopped.status, 'idle');
  assert.equal(stopped.provider, null);
  assert.equal(stopped.publicUrl, null);
  assert.deepEqual(stopped.logs, []);
  await sleep(140);
  assert.equal(children.length, 1);
  assert.equal(manager.getState().status, 'idle');
});

test('stopping an online tunnel terminates its process, ignores late close events, and supports another run', async (t) => {
  const { manager, children, terminated } = harness(t, { retryDelaysMs: [20] });
  await manager.start({ provider: 'quick', target: '3000' });
  await waitFor(() => children.length === 1);
  children[0].write('INF https://first-run-before-stop.trycloudflare.com\n');
  await waitFor(() => manager.getState().status === 'online');

  const stopping = manager.stop();
  assert.equal(manager.getState().status, 'stopping');
  const secondStop = manager.stop();
  assert.equal((await stopping).status, 'idle');
  assert.equal((await secondStop).status, 'idle', 'concurrent stop calls share the same operation');
  assert.deepEqual(terminated, [children[0]]);
  assert.equal(manager.getState().status, 'idle');
  await sleep(45);
  assert.equal(children.length, 1, 'closing the old process must not schedule a retry');

  await manager.start({ provider: 'quick', target: 'http://localhost:4000' });
  await waitFor(() => children.length === 2, { label: 'second run child' });
  children[1].write('INF https://second-run-after-stop.trycloudflare.com\n');
  await waitFor(() => manager.getState().status === 'online');
  assert.equal(manager.getState().target, 'http://localhost:4000');
  const finalState = await manager.stop();
  assert.equal(finalState.status, 'idle');
  assert.deepEqual(terminated, [children[0], children[1]]);
});

test('stop wins over a probe or download still in flight', async (t) => {
  let resolveProbe;
  const { manager, children, stats } = harness(t, {
    probeImpl: () => new Promise((resolve) => { resolveProbe = resolve; }),
  });
  await manager.start({ provider: 'quick', target: '3000' });
  await waitFor(() => resolveProbe !== undefined);
  await manager.stop();
  resolveProbe({ ok: true });
  await sleep(25);
  assert.equal(children.length, 0);
  assert.equal(stats.ensureCalls, 0);
  assert.equal(manager.getState().status, 'idle');

  let resolveEnsure;
  let markEnsureStarted;
  const ensureStarted = new Promise((resolve) => { markEnsureStarted = resolve; });
  const second = harness(t, {
    ensureCloudflaredImpl: () => {
      stats.ensureCalls += 1;
      markEnsureStarted();
      return new Promise((resolve) => { resolveEnsure = resolve; });
    },
  });
  await second.manager.start({ provider: 'quick', target: '3000' });
  await ensureStarted;
  await second.manager.stop();
  resolveEnsure('/fake/late-download');
  await sleep(25);
  assert.equal(second.children.length, 0);
  assert.equal(second.manager.getState().status, 'idle');
});

test('a tunnel that never publishes a URL times out, terminates its child, and does not retry', async (t) => {
  const { manager, children, terminated } = harness(t, { startTimeoutMs: 45 });
  await manager.start({ provider: 'quick', target: '3000' });
  await waitFor(() => children.length === 1);
  children[0].write('INF Connecting to edge…\n');
  await waitFor(() => manager.getState().status === 'error', { label: 'start timeout error' });
  const state = manager.getState();
  assert.equal(state.error.code, 'START_TIMEOUT');
  assert.match(state.error.message, /等待公网地址超时/);
  await waitFor(() => terminated.includes(children[0]), { label: 'timeout child terminated' });
  await sleep(60);
  assert.equal(children.length, 1);
});

test('named tunnel needs the connection log, opens the configured hostname, and never leaks the token', async (t) => {
  const { manager, children, spawnCalls, loggerLines } = harness(t);
  await manager.start({
    provider: 'named',
    target: '3000',
    tunnelToken: TOKEN,
    publicUrl: 'app.example.com',
  });
  await waitFor(() => children.length === 1);
  assert.deepEqual(spawnCalls[0].args, ['tunnel', '--no-autoupdate', 'run', '--token', TOKEN]);
  children[0].write('INF Requesting new tunnel\n');
  await sleep(12);
  assert.equal(manager.getState().status, 'starting');
  children[0].write('INF Registered tunnel connection connIndex=0 location=sin\n', 'stderr');
  await waitFor(() => manager.getState().status === 'online');
  assert.equal(manager.getState().publicUrl, 'https://app.example.com');

  children[0].write(`ERR upstream echoed token=${TOKEN} and ${TOKEN}\n`, 'stderr');
  await sleep(12);
  const state = manager.getState();
  assert.equal(JSON.stringify(state).includes(TOKEN), false, 'state never contains the token');
  assert.equal(state.logs.some((line) => line.includes('[已隐藏]')), true);
  assert.equal(loggerLines.join('\n').includes(TOKEN), false, 'terminal logger never contains the token');
  assert.equal('tunnelToken' in state, false);
});

test('a failed named launch surfaces a redacted client hint and does not retry', async (t) => {
  const { manager, children } = harness(t);
  await manager.start({
    provider: 'named',
    target: '3000',
    tunnelToken: TOKEN,
    publicUrl: 'https://app.example.com',
  });
  await waitFor(() => children.length === 1);
  children[0].write('INF Starting tunnel\n');
  children[0].write(`ERR failed to authenticate token=${TOKEN}; check your credentials\n`, 'stderr');
  children[0].close(1);
  await waitFor(() => manager.getState().status === 'error');
  const state = manager.getState();
  assert.equal(state.error.code, 'PROVIDER_EXITED');
  assert.match(state.error.message, /隧道客户端在建立连接前退出（退出码 1）/);
  assert.match(state.error.message, /客户端提示：ERR failed to authenticate/);
  assert.equal(JSON.stringify(state).includes(TOKEN), false);
  await sleep(50);
  assert.equal(children.length, 1);
});

test('Tailscale is detected but never downloaded; missing client yields setup guidance', async (t) => {
  const missing = harness(t);
  await missing.manager.start({ provider: 'tailscale', target: '3000' });
  await waitFor(() => missing.manager.getState().status === 'error');
  const state = missing.manager.getState();
  assert.equal(state.error.code, 'TAILSCALE_NOT_FOUND');
  assert.match(state.error.message, /安装并登录 Tailscale/);
  assert.equal(state.capabilities.tailscale.installed, false);
  assert.equal(missing.children.length, 0);
  assert.equal(missing.stats.ensureCalls, 0);

  const installed = harness(t, { findTailscaleImpl: () => '/fake/tailscale' });
  assert.deepEqual(installed.manager.getCapabilities(), { tailscale: { installed: true } });
  await installed.manager.start({ provider: 'tailscale', target: 'https://localhost:3443' });
  await waitFor(() => installed.children.length === 1);
  assert.equal(installed.spawnCalls[0].binary, '/fake/tailscale');
  assert.deepEqual(installed.spawnCalls[0].args, ['funnel', 'https://localhost:3443']);
  assert.equal(installed.stats.ensureCalls, 0, 'Tailscale is an existing client, not a downloaded binary');
  installed.children[0].write('Available on the internet:\n');
  installed.children[0].write('https://my-box.tail1234.ts.net/\n', 'stderr');
  await waitFor(() => installed.manager.getState().status === 'online');
  assert.equal(installed.manager.getState().publicUrl, 'https://my-box.tail1234.ts.net');
  assert.equal(installed.manager.getState().capabilities.tailscale.installed, true);
});

test('only one active tunnel is allowed; an errored manager can start again', async (t) => {
  const { manager, children } = harness(t);
  await manager.start({ provider: 'quick', target: '3000' });
  await assert.rejects(manager.start({ provider: 'quick', target: '3001' }), (error) => {
    assert.equal(error.code, 'TUNNEL_BUSY');
    assert.equal(error.status, 409);
    return true;
  });
  await waitFor(() => children.length === 1);
  children[0].write('INF https://only-one-at-a-time.trycloudflare.com\n');
  await waitFor(() => manager.getState().status === 'online');
  await assert.rejects(manager.start({ provider: 'quick', target: '3001' }), { code: 'TUNNEL_BUSY' });
  assert.equal(children.length, 1);
});

test('sync spawn failures and async spawn error events both become redacted, fatal errors', async (t) => {
  const syncFailure = harness(t, {
    spawnImpl: () => {
      const error = new Error('permission denied');
      error.code = 'EACCES';
      throw error;
    },
  });
  await syncFailure.manager.start({ provider: 'quick', target: '3000' });
  await waitFor(() => syncFailure.manager.getState().status === 'error');
  assert.equal(syncFailure.manager.getState().error.code, 'PROVIDER_SPAWN_FAILED');
  assert.match(syncFailure.manager.getState().error.message, /无法启动隧道客户端（EACCES）/);

  const asyncFailure = harness(t);
  await asyncFailure.manager.start({ provider: 'quick', target: '3000' });
  await waitFor(() => asyncFailure.children.length === 1);
  const error = new Error('not found');
  error.code = 'ENOENT';
  asyncFailure.children[0].emit('error', error);
  await waitFor(() => asyncFailure.manager.getState().status === 'error');
  assert.equal(asyncFailure.manager.getState().error.code, 'PROVIDER_EXITED');
  assert.match(asyncFailure.manager.getState().error.message, /无法启动隧道客户端（ENOENT）/);
  assert.equal(asyncFailure.children.length, 1);
});

test('start after shutdown is rejected', async () => {
  const { manager } = harness({ after() {} });
  await manager.shutdown();
  await assert.rejects(manager.start({ provider: 'quick', target: '3000' }), { code: 'MANAGER_CLOSED', status: 503 });
});

test('probeLocal checks a real listening loopback port and rejects an unused one', async (t) => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  assert.deepEqual(await probeLocal(`http://127.0.0.1:${port}`), { ok: true });
  await new Promise((resolve) => server.close(resolve));
  const result = await probeLocal(`http://127.0.0.1:${port}`);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'ECONNREFUSED');
  assert.deepEqual(await probeLocal('not a url'), { ok: false, reason: 'invalid-target' });
});
