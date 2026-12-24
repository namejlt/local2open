#!/usr/bin/env node

import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createDemoServer, DEMO_MARKER } from '../examples/demo-site/server.js';
import { Local2OpenServer } from '../src/server.js';
import { TunnelManager } from '../src/tunnel-manager.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const timeoutMs = Number(option('--timeout-ms', '240000'));
const reportPath = path.resolve(option('--report', `docs/verification/live-smoke-${new Date().toISOString().slice(0, 10)}.json`));
const dataDir = path.resolve(option('--data-dir', path.join(os.homedir(), '.local2open')));
const report = {
  kind: 'local2open-live-smoke',
  startedAt: new Date().toISOString(),
  environment: { platform: process.platform, arch: process.arch, node: process.version, dataDir },
  provider: 'quick',
  expectedMarker: DEMO_MARKER,
  ok: false,
  transitions: [],
  checks: {},
};

const stamp = () => new Date().toISOString().slice(11, 19);
const say = (message) => process.stdout.write(`[${stamp()}] ${message}\n`);

let demo;
let manager;
let server;
let cookie = '';
let origin = '';
let publicUrl = '';
let active = false;

async function api(pathname, { method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (method !== 'GET') {
    headers.Origin = origin;
    headers['X-Local2Open'] = '1';
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${origin}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => null);
  return { status: response.status, data, headers: response.headers };
}

async function readState() {
  const response = await api('/api/state');
  if (response.status !== 200) {
    throw new Error(`读取控制台状态失败：HTTP ${response.status} ${response.data?.error?.code ?? ''}`);
  }
  const status = response.data.status;
  if (report.transitions.at(-1) !== status) {
    report.transitions.push(status);
    say(`状态 → ${status}`);
  }
  return response.data;
}

async function probePublic(url) {
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      headers: { 'Cache-Control': 'no-cache', 'User-Agent': 'Local2Open-Live-Smoke/1.0' },
      signal: AbortSignal.timeout(15000),
    });
    const text = await response.text();
    return { httpStatus: response.status, markerFound: text.includes(DEMO_MARKER), bytes: Buffer.byteLength(text) };
  } catch (error) {
    return {
      error: error?.cause?.code ?? error?.cause?.name ?? error?.code ?? error?.name ?? 'FetchError',
      httpStatus: null,
      markerFound: false,
    };
  }
}

try {
  demo = createDemoServer();
  const demoOrigin = await demo.listen();
  say(`本地演示服务已启动：${demoOrigin}`);
  report.demoOrigin = demoOrigin;

  const bootstrapToken = randomBytes(32).toString('base64url');
  manager = new TunnelManager({ dataDir, logger: (line) => say(line) });
  server = new Local2OpenServer({
    manager,
    bootstrapToken,
    port: 0,
    logger: (line) => say(line),
  });
  origin = await server.listen();
  report.consoleOrigin = origin;
  say(`仅本机可访问的控制台已启动：${origin}`);

  let response = await api('/api/session', { method: 'POST', body: { token: bootstrapToken } });
  if (response.status !== 200) throw new Error(`一次性密钥交换失败：HTTP ${response.status}`);
  const setCookie = response.headers.get('set-cookie') ?? '';
  cookie = setCookie.split(';')[0];
  if (!cookie.startsWith('local2open_session=')) throw new Error('控制台没有返回会话 Cookie');
  const initial = await readState();
  if (initial.status !== 'idle') throw new Error(`初始状态应为 idle，实际为 ${initial.status}`);
  report.checks.idleBeforeStart = true;

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('--timeout-ms 需要正数');
  const startDeadline = Date.now() + timeoutMs;
  response = await api('/api/tunnel/start', { method: 'POST', body: { provider: 'quick', target: demoOrigin } });
  if (response.status !== 202) {
    throw new Error(`启动请求失败：HTTP ${response.status} ${response.data?.error?.message ?? ''}`);
  }
  active = true;
  say('已通过控制台 API 发起 Cloudflare Quick Tunnel。首次运行会下载官方 cloudflared…');

  let state;
  while (Date.now() < startDeadline) {
    state = await readState();
    if (state.status === 'online' && state.publicUrl) break;
    if (state.status === 'error') {
      throw new Error(`隧道未就绪：${state.error?.message ?? '未知错误'}`);
    }
    await sleep(1000);
  }
  if (!state?.publicUrl || state.status !== 'online') throw new Error(`等待公网地址超时（${timeoutMs}ms）`);
  publicUrl = state.publicUrl;
  report.publicUrl = publicUrl;
  report.checks.onlineFromConsole = true;
  report.startupElapsedMs = state.startedAt ? Date.now() - state.startedAt : null;
  say(`隧道在线：${publicUrl}`);

  let probe;
  const reachDeadline = Date.now() + Math.min(90000, timeoutMs);
  while (Date.now() < reachDeadline) {
    probe = await probePublic(publicUrl);
    if (probe.httpStatus === 200 && probe.markerFound) break;
    say(`等待公网入口生效… ${probe.httpStatus ?? probe.error}`);
    await sleep(2000);
  }
  report.checks.publicGetReachedDemo = probe?.httpStatus === 200 && probe?.markerFound === true;
  report.publicProbe = probe;
  if (!report.checks.publicGetReachedDemo) throw new Error('公网地址尚未返回带演示标记的页面');
  say(`公网 GET 成功：HTTP ${probe.httpStatus}，收到独有标记 ${DEMO_MARKER}（${probe.bytes} 字节）`);

  response = await api('/api/tunnel/stop', { method: 'POST' });
  if (response.status !== 200) throw new Error(`停止请求失败：HTTP ${response.status}`);
  active = false;
  let stoppedState = response.data;
  const stopDeadline = Date.now() + 15000;
  while (stoppedState?.status !== 'idle' && Date.now() < stopDeadline) {
    await sleep(400);
    stoppedState = await readState();
  }
  report.checks.consoleReturnedToIdle = stoppedState?.status === 'idle';
  if (!report.checks.consoleReturnedToIdle) throw new Error(`停止后状态未回到 idle：${stoppedState?.status}`);
  say('已通过控制台停止，状态回到 idle。正在确认旧公网地址不再返回演示页…');

  let afterStop;
  const afterDeadline = Date.now() + 45000;
  while (Date.now() < afterDeadline) {
    afterStop = await probePublic(publicUrl);
    if (!(afterStop.httpStatus === 200 && afterStop.markerFound)) break;
    say('旧入口仍有短暂缓存，继续确认收回…');
    await sleep(2500);
  }
  report.checks.publicUrlStoppedServingDemo = !(afterStop?.httpStatus === 200 && afterStop?.markerFound);
  report.publicAfterStop = afterStop;
  if (!report.checks.publicUrlStoppedServingDemo) throw new Error('停止后旧公网地址仍能返回演示内容');
  say(`旧公网入口已收回：${afterStop.httpStatus ?? afterStop.error}，不再包含演示标记。`);

  report.finalLogs = manager.getState().logs.slice(-12);
  report.ok = true;
  report.finishedAt = new Date().toISOString();
  say(`真实验证通过：本机 idle → ${report.transitions.join(' → ')} → 公网往返 → 收回。`);
} catch (error) {
  report.error = { name: error?.name ?? 'Error', message: error?.message ?? String(error) };
  if (manager) {
    try { report.failureLogs = manager.getState().logs.slice(-20); } catch { /* best effort */ }
  }
  say(`验证失败：${report.error.message}`);
  if (report.failureLogs?.length) {
    say('最近的控制台日志：');
    for (const line of report.failureLogs) say(`  ${line}`);
  }
  process.exitCode = 1;
} finally {
  if (cookie && active) {
    try {
      await api('/api/tunnel/stop', { method: 'POST' });
      say('已在清理阶段通过控制台请求停止隧道。');
    } catch { /* the manager shutdown below is the final backstop */ }
  }
  try { await manager?.shutdown(); } catch { /* shutdown still closes the console */ }
  try { await server?.close(); } catch { /* process is exiting */ }
  try { await demo?.close(); } catch { /* process is exiting */ }
  report.finishedAt = new Date().toISOString();
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  say(`验证记录已写入：${reportPath}`);
}
