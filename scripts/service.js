#!/usr/bin/env node

/**
 * Manage Local2Open as a small background service.
 *
 * `start`, `restart`, `stop`, and `status` are short-lived commands. The
 * detached `__supervise` process owns the real CLI, keeps its one-time
 * bootstrap URL out of logs, and exposes only an authenticated loopback
 * shutdown/health control to later invocations.
 */
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { runCli } from '../src/cli.js';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '..');
const ownPid = process.pid;

function pathsFor(env = process.env, root = repoRoot) {
  const runDir = env.LOCAL2OPEN_SERVICE_DIR
    ? path.resolve(env.LOCAL2OPEN_SERVICE_DIR)
    : path.join(root, '.run');
  return {
    runDir,
    stateFile: path.join(runDir, 'service.json'),
    logFile: path.join(runDir, 'local2open.log'),
    lockFile: path.join(runDir, 'operation.lock'),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A recorded PID is evidence of a live process even when its event loop is busy. */
function processExists(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/**
 * Serialize mutating commands with an exclusive-create lock. A dead holder's
 * lock is reclaimed; a live holder is waited for rather than bypassed.
 */
async function acquireOperationLock(paths, timeoutMs = 35000) {
  await fs.mkdir(paths.runDir, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const handle = await fs.open(paths.lockFile, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify({ pid: ownPid, id, createdAt: Date.now() }));
      } finally {
        await handle.close();
      }
      return async () => {
        try {
          const current = JSON.parse(await fs.readFile(paths.lockFile, 'utf8'));
          if (current?.id === id) await fs.unlink(paths.lockFile);
        } catch {
          // A lock from another instance is never ours to remove.
        }
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      let owner = null;
      try {
        owner = JSON.parse(await fs.readFile(paths.lockFile, 'utf8'));
      } catch {
        // A partially written or malformed lock is reclaimed only after a short grace period.
        try {
          const stat = await fs.stat(paths.lockFile);
          if (Date.now() - stat.mtimeMs > 5000) {
            await fs.rm(paths.lockFile, { force: true });
            continue;
          }
        } catch {
          continue;
        }
      }
      if (owner && Number.isInteger(owner.pid) && !processExists(owner.pid)) {
        await fs.rm(paths.lockFile, { force: true });
        continue;
      }
      if (Date.now() >= deadline) return null;
      await sleep(80);
    }
  }
}

function parseState(text) {
  try {
    const state = JSON.parse(text);
    if (
      state?.version !== 1 ||
      typeof state.instance !== 'string' || !/^[0-9a-f-]{36}$/i.test(state.instance) ||
      !Number.isInteger(state.pid) || state.pid <= 0 ||
      !Number.isInteger(state.controlPort) || state.controlPort < 1 || state.controlPort > 65535 ||
      typeof state.controlToken !== 'string' || !/^[A-Za-z0-9_-]{20,}$/.test(state.controlToken) ||
      !(state.origin === null || typeof state.origin === 'string')
    ) return null;
    return state;
  } catch {
    return null;
  }
}

async function readState(paths) {
  try {
    return parseState(await fs.readFile(paths.stateFile, 'utf8'));
  } catch {
    return null;
  }
}

async function writeState(paths, state) {
  await fs.mkdir(paths.runDir, { recursive: true, mode: 0o700 });
  const temporary = `${paths.stateFile}.${ownPid}.${randomUUID()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  try {
    await fs.rename(temporary, paths.stateFile);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

async function removeOwnState(paths, instance) {
  try {
    const current = parseState(await fs.readFile(paths.stateFile, 'utf8'));
    if (current?.instance === instance) await fs.unlink(paths.stateFile);
  } catch {
    // The launcher may already have removed a stale entry; never touch a newer instance.
  }
}

function bearerMatches(header, expected) {
  if (typeof header !== 'string') return false;
  const supplied = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '', 'utf8');
  const wanted = Buffer.from(expected, 'utf8');
  return supplied.length === wanted.length && timingSafeEqual(supplied, wanted);
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    Connection: 'close',
  });
  response.end(body);
}

/** Loopback-only control API. The random bearer token lives only in the private state file. */
async function startControl({ instance, controlToken, getOrigin, onShutdown }) {
  let stopping = false;
  const server = http.createServer((request, response) => {
    if (!bearerMatches(request.headers.authorization, controlToken)) {
      sendJson(response, 403, { ok: false, error: 'FORBIDDEN' });
      return;
    }
    if (request.method === 'GET' && request.url === '/health') {
      sendJson(response, 200, { ok: true, pid: ownPid, instance, origin: getOrigin() });
      return;
    }
    if (request.method === 'POST' && request.url === '/shutdown') {
      if (stopping) {
        sendJson(response, 202, { ok: true, stopping: true });
        return;
      }
      stopping = true;
      const body = '{"ok":true}';
      response.writeHead(202, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), Connection: 'close' });
      // Emit after the acknowledgement is handed to the socket, then let the
      // console's normal shutdown path stop tunnels, clean configs, and close.
      response.end(body, () => setImmediate(onShutdown));
      return;
    }
    sendJson(response, 404, { ok: false, error: 'NOT_FOUND' });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { server, port: server.address().port };
}

function controlRequest(state, method, route, timeoutMs = 1800) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1',
      port: state.controlPort,
      method,
      path: route,
      agent: false,
      headers: { Authorization: `Bearer ${state.controlToken}`, Connection: 'close' },
      timeout: timeoutMs,
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        if (body.length < 16384) body += chunk;
      });
      response.on('end', () => {
        let json = null;
        try { json = JSON.parse(body); } catch { /* report the status without trusting a body */ }
        resolve({ status: response.statusCode, json });
      });
    });
    request.on('timeout', () => request.destroy(new Error('CONTROL_TIMEOUT')));
    request.on('error', reject);
    request.end();
  });
}

/** Confirm identity with the control server, so a stale PID or reused port is never mistaken for our service. */
async function liveService(paths) {
  const state = await readState(paths);
  if (!state) return null;
  try {
    const reply = await controlRequest(state, 'GET', '/health');
    if (reply.status === 200 && reply.json?.ok === true && reply.json.pid === state.pid && reply.json.instance === state.instance) {
      return { state, origin: reply.json.origin ?? null, responsive: true };
    }
  } catch {
    // The control request may time out while a legitimate, live service is busy.
  }
  // Never delete state, start a duplicate, or kill a recorded PID merely because
  // the loopback health check missed its deadline. Only a definitely dead PID
  // makes the state stale. A reused PID can delay recovery, never cause a second copy.
  if (processExists(state.pid)) return { state, origin: null, responsive: false };
  return null;
}

function localUrl(line) {
  const trimmed = line.trim();
  const match = trimmed.match(/^(http:\/\/127\.0\.0\.1:(\d+))\/#t=([A-Za-z0-9_-]{43})$/);
  if (!match) return null;
  return { url: trimmed, origin: match[1], port: Number(match[2]) };
}

function lineSink(onLine) {
  let pending = '';
  return new Writable({
    write(chunk, _encoding, callback) {
      pending += chunk.toString();
      let newline;
      while ((newline = pending.search(/\r?\n|\r/)) !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + (pending[newline] === '\r' && pending[newline + 1] === '\n' ? 2 : 1));
        onLine(line);
      }
      callback();
    },
    final(callback) {
      if (pending) onLine(pending);
      pending = '';
      callback();
    },
  });
}

async function supervise(forwardArgs, paths, env) {
  if (!process.send) throw new Error('supervisor must be started by the service command');
  const instance = randomUUID();
  const controlToken = randomBytes(32).toString('base64url');
  let origin = null;
  let announced = false;
  let logStream;
  let control;
  let stateWritten = false;

  const state = () => ({
    version: 1, instance, pid: ownPid, controlPort: control.port, controlToken,
    origin, port: origin ? Number(new URL(origin).port) : null,
    startedAt: new Date().toISOString(), logFile: paths.logFile,
  });

  const writeSafeLine = (line) => {
    if (!line.trim()) return;
    if (line.includes('#t=')) {
      const ready = allowedUrl(line);
      if (ready && !announced) {
        announced = true;
        origin = ready.origin;
        void (async () => {
          try {
            await writeState(paths, state());
            stateWritten = true;
            process.send?.({ type: 'ready', pid: ownPid, origin: ready.origin, port: ready.port, url: ready.url }, () => process.channel?.unref());
          } catch {
            // Without a durable state entry the service cannot be managed; close it again.
            process.emit('SIGTERM');
          }
        })();
      }
      return; // Bootstrap URLs never reach the log, even when they are malformed.
    }
    void logStream?.write(`${line}\n`);
  };

  const allowedUrl = (line) => localUrl(line);
  await fs.mkdir(paths.runDir, { recursive: true, mode: 0o700 });
  logStream = createWriteStream(paths.logFile, { flags: 'w', mode: 0o600 });
  let code = 1;
  try {
    control = await startControl({ instance, controlToken, getOrigin: () => origin, onShutdown: () => process.emit('SIGTERM', 'SIGTERM') });
    // Record a starting entry immediately so a shutdown racing startup can find us.
    await writeState(paths, state());
    stateWritten = true;
    const stdout = lineSink(writeSafeLine);
    const stderr = lineSink((line) => writeSafeLine(line));
    try {
      code = await runCli({ argv: forwardArgs, cwd: process.cwd(), env, stdout, stderr });
    } catch (error) {
      writeSafeLine(`Local2Open 启动失败：${typeof error?.code === 'string' ? error.code : 'UNEXPECTED_ERROR'}`);
    }
  } finally {
    control?.server.close();
    control?.server.closeAllConnections?.();
    if (!logStream.writableEnded) await new Promise((resolve) => logStream.end(resolve));
    if (stateWritten) await removeOwnState(paths, instance);
  }
  return code;
}

function spawnSupervisor(forwardArgs, paths, env) {
  return spawn(process.execPath, [scriptPath, '__supervise', ...forwardArgs], {
    cwd: repoRoot,
    env: { ...env, LOCAL2OPEN_SERVICE_DIR: paths.runDir },
    detached: true,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
}

async function readLogTail(paths, maxChars = 1200) {
  try {
    const text = await fs.readFile(paths.logFile, 'utf8');
    // This log is sanitized before writing; strip fragments here as a last guard.
    const safe = text.split(/\r?\n/).filter((line) => line.trim() && !line.includes('#t='));
    return safe.join('\n').slice(-maxChars);
  } catch {
    return '';
  }
}

async function start(forwardArgs = [], { env = process.env, paths = pathsFor(env), quiet = false } = {}) {
  const say = quiet ? () => {} : (line) => process.stdout.write(`${line}\n`);
  const release = await acquireOperationLock(paths);
  if (!release) {
    if (!quiet) process.stderr.write('另一个启动或停止操作仍在进行，请稍后重试。\n');
    return 1;
  }
  try {
    return await startLocked(forwardArgs, paths, env, quiet, say);
  } finally {
    await release();
  }
}

async function startLocked(forwardArgs, paths, env, quiet, say) {
  await fs.mkdir(paths.runDir, { recursive: true, mode: 0o700 });
  const existing = await liveService(paths);
  if (existing) {
    if (!existing.responsive) {
      if (!quiet) process.stderr.write(`Local2Open 的后台进程（PID ${existing.state.pid}）仍存在，但控制接口暂未响应；没有重复启动，也没有删除运行状态。请稍后运行 status 查看，或待其恢复后运行 restart。\n`);
      return 1;
    }
    say(`Local2Open 已在运行（PID ${existing.state.pid}，控制台 ${existing.origin ?? '正在启动'}）。`);
    say('要取得新的一次性控制台地址，请运行 restart；要停止请运行 stop。');
    return 0;
  }
  // No live process exists for this state (or it is malformed). Any leftover
  // entry is definitively stale and may be replaced while holding the lock.
  await fs.rm(paths.stateFile, { force: true });

  const child = spawnSupervisor(forwardArgs, paths, env);
  return await new Promise((resolve) => {
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(code);
    };
    const timer = setTimeout(async () => {
      if (settled) return;
      child.kill();
      process.stderr.write('启动 Local2Open 超时。请查看 .run/local2open.log，或直接运行 npm start 查看终端输出。\n');
      finish(1);
    }, 30000);
    child.on('error', (error) => {
      if (settled) return;
      process.stderr.write(`无法启动后台服务（${error.code ?? 'spawn-error'}）。\n`);
      finish(1);
    });
    child.on('message', (message) => {
      if (settled || message?.type !== 'ready' || typeof message.url !== 'string') return;
      const ready = localUrl(message.url);
      if (!ready) return;
      if (!quiet) {
        process.stdout.write([
          `Local2Open 已启动（PID ${message.pid}）。`,
          `控制台：${message.origin}`,
          '',
          '一次性登录地址（本机密钥，请勿分享、截图或记入日志）：',
          message.url,
          '',
          `日志：${paths.logFile}`,
          '停止：stop.cmd / stop.sh　重启并获取新地址：restart.cmd / restart.sh',
          '',
        ].join('\n'));
      }
      child.removeAllListeners('exit');
      child.removeAllListeners('message');
      try { child.disconnect(); } catch { /* already disconnected */ }
      child.unref();
      finish(0);
    });
    child.on('exit', async (code) => {
      if (settled) return;
      const tail = await readLogTail(paths);
      if (!quiet) {
        process.stderr.write(`Local2Open 未能启动（退出码 ${code ?? 'unknown'}）。\n`);
        if (tail) process.stderr.write(`${tail}\n`);
      }
      finish(1);
    });
  });
}

async function stop({ env = process.env, paths = pathsFor(env), quiet = false, quietIfAbsent = false } = {}) {
  const say = quiet ? () => {} : (line) => process.stdout.write(`${line}\n`);
  const release = await acquireOperationLock(paths);
  if (!release) {
    if (!quiet) process.stderr.write('另一个启动或停止操作仍在进行，请稍后重试。\n');
    return { ok: false, wasRunning: false };
  }
  try {
    return await stopLocked(paths, quiet, quietIfAbsent, say);
  } finally {
    await release();
  }
}

async function stopLocked(paths, quiet, quietIfAbsent, say) {
  const live = await liveService(paths);
  if (!live) {
    await fs.rm(paths.stateFile, { force: true });
    if (!quietIfAbsent) say('Local2Open 当前没有在后台运行。');
    return { ok: true, wasRunning: false };
  }
  const { state } = live;
  try {
    const reply = await controlRequest(state, 'POST', '/shutdown', 5000);
    if (reply.status !== 202 && reply.status !== 200) {
      process.stderr.write(`无法请求 Local2Open 退出（控制接口返回 ${reply.status}）。\n`);
      return { ok: false, wasRunning: true };
    }
  } catch {
    process.stderr.write('无法联系 Local2Open 的后台进程，它可能正在退出或已失去响应。请稍后重试。\n');
    return { ok: false, wasRunning: true };
  }
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const current = await readState(paths);
    if (!current || current.instance !== state.instance) {
      say(`Local2Open 已安全停止（原 PID ${state.pid}）。`);
      return { ok: true, wasRunning: true };
    }
    await sleep(80);
  }
  process.stderr.write('Local2Open 未在 15 秒内停止。请查看后台日志或任务管理器。\n');
  return { ok: false, wasRunning: true };
}

async function restart(forwardArgs = [], options = {}) {
  const stopped = await stop({ ...options, quietIfAbsent: true });
  if (!stopped.ok) return 1;
  if (stopped.wasRunning && !options.quiet) process.stdout.write('正在重新启动…\n');
  return await start(forwardArgs, options);
}

async function status({ env = process.env, paths = pathsFor(env) } = {}) {
  const live = await liveService(paths);
  if (live?.responsive) {
    process.stdout.write(`Local2Open 正在运行（PID ${live.state.pid}）。\n控制台：${live.origin ?? '正在启动'}\n启动时间：${live.state.startedAt}\n日志：${live.state.logFile}\n`);
    return 0;
  }
  if (live) {
    process.stderr.write(`Local2Open 的后台进程（PID ${live.state.pid}）仍存在，但控制接口暂未响应。运行状态已保留；请稍后重试，不会重复启动。\n`);
    return 1;
  }
  process.stdout.write('Local2Open 当前没有在后台运行。\n');
  return 0;
}

export { pathsFor, parseState, liveService, start, stop, restart, status, supervise, localUrl, processExists };

async function main(argv = process.argv.slice(2)) {
  const [action = 'start', ...rest] = argv;
  const paths = pathsFor(process.env);
  if (action === '__supervise') {
    try {
      return await supervise(rest, paths, process.env);
    } catch {
      return 1;
    }
  }
  if (action === 'start') return await start(rest, { paths });
  if (action === 'restart') return await restart(rest, { paths });
  if (action === 'stop') return (await stop({ paths })).ok ? 0 : 1;
  if (action === 'status') return await status({ paths });
  process.stderr.write('用法：node scripts/service.js <start|restart|stop|status> [local2open 选项]\n');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  main().then((code) => { process.exitCode = code; }).catch(() => {
    process.stderr.write('后台服务脚本遇到未预期的问题，请直接运行 npm start 查看错误。\n');
    process.exitCode = 1;
  });
}
