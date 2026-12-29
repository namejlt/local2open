import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { localUrl, parseState } from '../scripts/service.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serviceScript = path.join(repoRoot, 'scripts', 'service.js');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function invoke(command, args, env, { timeoutMs = 40000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: repoRoot,
      env: { ...process.env, ...env },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`service command timed out: ${command} ${args.join(' ')}`));
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

function service(args, env) {
  return invoke(process.execPath, [serviceScript, ...args], env);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function control(port, route, token, method = 'GET') {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1', port, path: route, method, agent: false,
      headers: { ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }), Connection: 'close' },
      timeout: 2000,
    }, (response) => {
      let body = '';
      response.setEncoding('utf8').on('data', (chunk) => { body += chunk; });
      response.on('end', () => {
        let json = null;
        try { json = JSON.parse(body); } catch { /* status assertions report failures */ }
        resolve({ status: response.statusCode, json, body });
      });
    });
    request.on('timeout', () => request.destroy(new Error('control timeout')));
    request.on('error', reject);
    request.end();
  });
}

function readUrl(output) {
  const found = output.match(/http:\/\/127\.0\.0\.1:\d+\/#t=[A-Za-z0-9_-]{43}/);
  assert.ok(found, `missing one-time console URL in command output: ${output}`);
  return localUrl(found[0]);
}

async function exchange(ready) {
  const token = new URL(ready.url).hash.slice('#t='.length);
  return fetch(`${ready.origin}/api/session`, {
    method: 'POST',
    headers: { Origin: ready.origin, 'X-Local2Open': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
}

async function readState(dir) {
  return JSON.parse(await fs.readFile(path.join(dir, 'service.json'), 'utf8'));
}

async function waitFor(predicate, { timeout = 5000, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(40);
  }
  throw new Error(`timed out waiting for ${label}`);
}

function fixture(t) {
  return fs.mkdtemp(path.join(os.tmpdir(), 'local2open-service-')).then((dir) => {
    const env = { LOCAL2OPEN_SERVICE_DIR: dir };
    t.after(async () => {
      await service(['stop'], env).catch(() => {});
      await waitFor(async () => {
        try {
          const state = await readState(dir);
          return !alive(state.pid);
        } catch {
          return true;
        }
      }, { timeout: 5000, label: 'test service cleanup' }).catch(() => {});
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    });
    return { dir, env };
  });
}

test('service start exposes a usable one-time console, restart replaces it, and stop cleans up', async (t) => {
  const { dir, env } = await fixture(t);
  const firstRun = await service(['start', '--no-open'], env);
  assert.equal(firstRun.code, 0, firstRun.stderr);
  const firstReady = readUrl(firstRun.stdout);
  const first = await readState(dir);
  assert.equal(parseState(JSON.stringify(first))?.pid, first.pid);
  assert.equal(first.origin, firstReady.origin);
  assert.equal(first.port, Number(new URL(firstReady.origin).port));
  assert.equal(first.controlPort > 0 && first.controlPort !== first.port, true);
  assert.equal(alive(first.pid), true);
  const stateText = await fs.readFile(path.join(dir, 'service.json'), 'utf8');
  const logText = await fs.readFile(first.logFile, 'utf8');
  const bootstrapToken = new URL(firstReady.url).hash.slice(3);
  assert.equal(stateText.includes(bootstrapToken), false, 'the bootstrap URL is not stored on disk');
  assert.equal(logText.includes(bootstrapToken), false, 'the bootstrap URL/token is not logged');
  assert.equal(logText.includes('#t='), false);
  assert.equal(logText.includes(first.controlToken), false);
  assert.match(logText, /控制台已就绪/);
  assert.deepEqual((await fs.readdir(dir)).sort(), ['local2open.log', 'service.json']);
  if (process.platform !== 'win32') {
    assert.equal((await fs.stat(path.join(dir, 'service.json'))).mode & 0o777, 0o600);
    assert.equal((await fs.stat(first.logFile)).mode & 0o777, 0o600);
  }

  const health = await control(first.controlPort, '/health', first.controlToken);
  assert.equal(health.status, 200);
  assert.deepEqual(health.json, { ok: true, pid: first.pid, instance: first.instance, origin: firstReady.origin });
  assert.equal((await control(first.controlPort, '/health')).status, 403);
  assert.equal((await control(first.controlPort, '/health', 'wrong-token')).status, 403);
  assert.equal((await control(first.controlPort, '/shutdown')).status, 403);
  assert.equal((await control(first.controlPort, '/health', first.controlToken, 'POST')).status, 404);
  assert.equal(alive(first.pid), true, 'unauthenticated shutdown attempts must have no effect');

  const exchanged = await exchange(firstReady);
  assert.equal(exchanged.status, 200);
  assert.match(exchanged.headers.get('set-cookie'), /HttpOnly/);
  assert.equal((await exchange(firstReady)).status, 401, 'a session URL is single-use');
  const shell = await fetch(`${firstReady.origin}/`, { headers: { Cookie: exchanged.headers.get('set-cookie').split(';')[0] } });
  assert.equal(shell.status, 200);
  assert.match(await shell.text(), /Local2Open/);

  const again = await service(['start', '--no-open'], env);
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, /已在运行/);
  assert.equal((await readState(dir)).pid, first.pid, 'start is idempotent while the service is healthy');

  const restarted = await service(['restart', '--no-open'], env);
  assert.equal(restarted.code, 0, restarted.stderr);
  const secondReady = readUrl(restarted.stdout);
  const second = await readState(dir);
  assert.notEqual(second.pid, first.pid);
  assert.notEqual(second.instance, first.instance);
  assert.notEqual(second.controlToken, first.controlToken);
  assert.notEqual(secondReady.url, firstReady.url);
  assert.equal(alive(first.pid), false, 'restart stops the old supervisor');
  assert.equal(alive(second.pid), true, 'new supervisor is alive');
  const restartedLog = await fs.readFile(second.logFile, 'utf8');
  assert.equal(restartedLog.includes(bootstrapToken), false);
  assert.equal(restartedLog.includes(new URL(secondReady.url).hash.slice(3)), false);
  assert.equal(restartedLog.includes('#t='), false);
  assert.equal((await exchange(secondReady)).status, 200, 'the restarted console issues a fresh usable session');
  await assert.rejects(fetch(`${firstReady.origin}/`));

  const stopped = await service(['stop'], env);
  assert.equal(stopped.code, 0, stopped.stderr);
  assert.match(stopped.stdout, /已安全停止/);
  assert.equal(alive(second.pid), false);
  await waitFor(async () => {
    try { await fs.access(path.join(dir, 'service.json')); return false; } catch { return true; }
  }, { label: 'state removal after stop' });
  const status = await service(['status'], env);
  assert.equal(status.code, 0);
  assert.match(status.stdout, /没有在后台运行/);
  const stopAgain = await service(['stop'], env);
  assert.equal(stopAgain.code, 0);
  assert.match(stopAgain.stdout, /没有在后台运行/);
});

test('service removes stale or malformed state and reports early startup failures', async (t) => {
  const { dir, env } = await fixture(t);
  const stale = {
    version: 1, instance: randomUUID(), pid: 2147483647, controlPort: 1,
    controlToken: 'A'.repeat(43), origin: null, port: null, startedAt: new Date().toISOString(), logFile: path.join(dir, 'local2open.log'),
  };
  await fs.writeFile(path.join(dir, 'service.json'), JSON.stringify(stale));
  const status = await service(['status'], env);
  assert.equal(status.code, 0);
  assert.match(status.stdout, /没有在后台运行/);
  await fs.access(path.join(dir, 'service.json'));
  assert.equal((await readState(dir)).pid, stale.pid, 'status is read-only and preserves evidence of a dead recorded process');
  await fs.writeFile(path.join(dir, 'service.json'), '{not json');
  const failed = await service(['start', '--no-open', '--port', '99999'], env);
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /未能启动/);
  assert.equal(failed.stdout.includes('#t='), false);
  await assert.rejects(fs.access(path.join(dir, 'service.json')), 'failed startup leaves no live state behind');
  const bad = await service(['dance'], env);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /用法/);
});

test('Windows one-click wrappers start, restart, and stop the real background service', { skip: process.platform !== 'win32' }, async (t) => {
  const { dir, env } = await fixture(t);
  const shell = process.env.ComSpec || 'cmd.exe';
  const call = (name, args = '--no-open') => invoke(shell, ['/d', '/c', 'call', path.join(repoRoot, name), args], env);
  const started = await call('start.cmd');
  assert.equal(started.code, 0, started.stderr);
  const first = await readState(dir);
  const firstReady = readUrl(started.stdout);
  assert.equal(first.origin, firstReady.origin);
  const again = await call('start.cmd');
  assert.equal(again.code, 0);
  assert.equal((await readState(dir)).pid, first.pid);
  const restarted = await call('restart.cmd');
  assert.equal(restarted.code, 0, restarted.stderr);
  const second = await readState(dir);
  const secondReady = readUrl(restarted.stdout);
  assert.notEqual(second.pid, first.pid);
  assert.notEqual(secondReady.url, firstReady.url);
  assert.equal(alive(first.pid), false);
  assert.equal((await exchange(secondReady)).status, 200);
  const status = await call('status.cmd');
  assert.equal(status.code, 0);
  assert.match(status.stdout, new RegExp(`PID ${second.pid}`));
  const stopped = await call('stop.cmd');
  assert.equal(stopped.code, 0, stopped.stderr);
  assert.equal(alive(second.pid), false);
  await assert.rejects(fs.access(path.join(dir, 'service.json')));
});

test('concurrent start commands serialize and produce exactly one supervisor', async (t) => {
  const { dir, env } = await fixture(t);
  const [first, second] = await Promise.all([
    service(['start', '--no-open'], env),
    service(['start', '--no-open'], env),
  ]);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(second.code, 0, second.stderr);
  const outputs = [first.stdout, second.stdout];
  assert.equal(outputs.filter((text) => text.includes('#t=')).length, 1, 'exactly one invocation may bootstrap a new console');
  assert.equal(outputs.filter((text) => text.includes('Local2Open 已启动')).length, 1);
  assert.match(outputs.join('\n'), /已在运行/);
  const state = await readState(dir);
  assert.equal(alive(state.pid), true);
  const stopped = await service(['stop'], env);
  assert.equal(stopped.code, 0, stopped.stderr);
  assert.equal(alive(state.pid), false, 'there must be no untracked duplicate supervisor left behind');
});

test('a live process with an unresponsive control endpoint is never treated as stale', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'local2open-service-unresponsive-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const env = { LOCAL2OPEN_SERVICE_DIR: dir };
  const recorded = {
    version: 1,
    instance: randomUUID(),
    pid: process.pid,
    controlPort: 1,
    controlToken: 'B'.repeat(43),
    origin: null,
    port: null,
    startedAt: new Date().toISOString(),
    logFile: path.join(dir, 'local2open.log'),
  };
  const statePath = path.join(dir, 'service.json');
  const original = JSON.stringify(recorded);
  await fs.writeFile(statePath, original);

  const status = await service(['status'], env);
  assert.equal(status.code, 1);
  assert.match(status.stderr, /暂未响应/);
  assert.equal(await fs.readFile(statePath, 'utf8'), original, 'status must not erase state while the PID still exists');

  const again = await service(['start', '--no-open'], env);
  assert.equal(again.code, 1);
  assert.match(again.stderr, /没有重复启动/);
  assert.equal(again.stdout.includes('#t='), false);
  assert.equal(await fs.readFile(statePath, 'utf8'), original, 'start must not overwrite a possibly live instance');

  const stopped = await service(['stop'], env);
  assert.equal(stopped.code, 1);
  assert.match(stopped.stderr, /无法联系/);
  assert.equal(await fs.readFile(statePath, 'utf8'), original, 'a failed stop must retain state for a later retry');
});
