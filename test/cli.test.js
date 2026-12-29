import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { helpText, parseArgs, runCli, VERSION } from '../src/cli.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.join(HERE, '..', 'bin', 'local2open.js');

test('parseArgs accepts documented flags, equals syntax, and defaults to an ephemeral loopback port', () => {
  const home = path.join(path.parse(process.cwd()).root, 'home', 'window');
  const cwd = path.join(path.parse(process.cwd()).root, 'workspace');
  assert.deepEqual(parseArgs([], { cwd, homedir: home }), {
    help: false,
    version: false,
    port: 0,
    noOpen: false,
    dataDir: path.join(home, '.local2open'),
  });
  assert.deepEqual(
    parseArgs(['--port', '43127', '--no-open', '--data-dir', './data'], { cwd, homedir: home }),
    { help: false, version: false, port: 43127, noOpen: true, dataDir: path.resolve(cwd, 'data') },
  );
  assert.equal(parseArgs(['--port=0', '--data-dir=~/custom'], { cwd, homedir: home }).dataDir, path.join(home, 'custom'));
  assert.equal(parseArgs(['--help'], { cwd, homedir: home }).help, true);
  assert.equal(parseArgs(['-v'], { cwd, homedir: home }).version, true);
});

test('parseArgs rejects unknown flags and unusable ports with actionable Chinese messages', () => {
  assert.throws(() => parseArgs(['--port']), /--port 后面需要一个端口号/);
  for (const invalid of ['abc', '-1', '65536', '3.14', '123456']) {
    assert.throws(() => parseArgs(['--port', invalid]), /0 到 65535 的整数/, invalid);
  }
  assert.throws(() => parseArgs(['--data-dir']), /--data-dir 后面需要一个目录路径/);
  assert.throws(() => parseArgs(['--data-dir=']), /--data-dir 后面需要一个目录路径/);
  assert.throws(() => parseArgs(['serve']), /不认识的参数：serve/);
  assert.match(helpText(), /Cloudflare Quick Tunnel/);
  assert.match(helpText(), /NATAPP/);
  assert.doesNotMatch(helpText(), /npx local2open/);
  assert.match(helpText(), /请勿分享/);
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
});

test('help and version exit successfully without starting a manager or server', async () => {
  let stdout = '';
  let called = false;
  const failed = () => { throw new Error('factory must not be called'); };
  const code = await runCli({
    argv: ['--help'],
    stdout: { write: (chunk) => { stdout += chunk; } },
    stderr: { write: failed },
    managerFactory: failed,
    serverFactory: failed,
  });
  assert.equal(code, 0);
  assert.match(stdout, /用法：/);
  assert.match(stdout, /--no-open/);

  stdout = '';
  const versionCode = await runCli({
    argv: ['--version'],
    stdout: { write: (chunk) => { stdout += chunk; } },
    stderr: { write: failed },
    managerFactory: called = failed,
  });
  assert.equal(versionCode, 0);
  assert.equal(stdout, `local2open ${VERSION}\n`);
  assert.equal(typeof called, 'function');

  stdout = '';
  const badCode = await runCli({
    argv: ['--port', 'seven'],
    stdout: { write: failed },
    stderr: { write: (chunk) => { stdout += chunk; } },
    managerFactory: failed,
  });
  assert.equal(badCode, 2);
  assert.match(stdout, /0 到 65535/);
});

test('a shutdown signal closes the manager before the console and resolves cleanly', async () => {
  const signals = new EventEmitter();
  let stdout = '';
  let stderr = '';
  let shutdown = false;
  let closed = false;
  let opened = null;
  let started = false;
  const token = 'a'.repeat(43);
  const manager = { shutdown: async () => { shutdown = true; } };
  const server = {
    origin: 'http://127.0.0.1:43127',
    listen: async () => { started = true; },
    close: async () => { closed = true; assert.equal(shutdown, true); },
  };
  const running = runCli({
    argv: ['--port', '43127'],
    signals,
    stdout: { write: (chunk) => { stdout += chunk; } },
    stderr: { write: (chunk) => { stderr += chunk; } },
    managerFactory: () => manager,
    serverFactory: () => server,
    bootstrapToken: token,
    openBrowser: (url) => { opened = url; return true; },
  });
  while (!started) await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(opened, `http://127.0.0.1:43127/#t=${token}`);
  assert.match(stdout, /请勿分享/);
  assert.match(stdout, /Ctrl\+C/);
  signals.emit('SIGINT');
  assert.equal(await running, 0);
  assert.equal(shutdown, true);
  assert.equal(closed, true);
  assert.equal(stderr, '');
  assert.match(stdout, /已安全退出/);
  assert.equal(signals.listenerCount('SIGINT'), 0);
});

test('the packaged command boots, serves its one-time URL, and exchanges that key for a session', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'local2open-cli-'));
  const child = spawn(process.execPath, [ENTRY, '--no-open', '--port', '0', '--data-dir', dataDir], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, NO_COLOR: '1' },
  });
  t.after(async () => {
    if (child.exitCode === null) child.kill();
    await rm(dataDir, { recursive: true, force: true });
  });
  let stdout = '';
  let stderr = '';
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CLI did not print an address in time.\n${stdout}\n${stderr}`)), 15000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      const match = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)\/#t=([A-Za-z0-9_-]+)/);
      if (match) {
        clearTimeout(timer);
        resolve({ port: match[1], token: match[2], href: match[0] });
      }
    });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`CLI exited early with ${code}.\n${stdout}\n${stderr}`));
    });
  });
  assert.match(stdout, /控制台已就绪/);
  const origin = `http://127.0.0.1:${url.port}`;

  let response = await fetch(`${origin}/api/state`);
  assert.equal(response.status, 401);
  response = await fetch(`${origin}/api/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Local2Open': '1', Origin: origin },
    body: JSON.stringify({ token: url.token }),
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  assert.match(cookie, /^local2open_session=/);
  assert.match(response.headers.get('set-cookie'), /HttpOnly/);
  assert.match(response.headers.get('set-cookie'), /SameSite=Strict/);
  response = await fetch(`${origin}/api/state`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  const state = await response.json();
  assert.equal(state.status, 'idle');
});
