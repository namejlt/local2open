#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDemoServer, DEMO_MARKER } from '../examples/demo-site/server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'docs', 'screenshots');
const REPORT_PATH = path.join(ROOT, 'docs', 'verification', 'ui-smoke.json');
const ENTRY = path.join(ROOT, 'bin', 'local2open.js');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error('没有找到 Chrome/Edge。请设置 CHROME_PATH 后重试。');
  return found;
}

async function unusedLoopbackPort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

class Cdp {
  constructor(webSocketUrl) {
    this.webSocketUrl = webSocketUrl;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async open() {
    this.socket = new WebSocket(this.webSocketUrl);
    await new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', () => reject(new Error('无法连接 Chrome DevTools')), { once: true });
    });
    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message}`));
        else pending.resolve(message.result);
        return;
      }
      for (const listener of this.listeners.get(message.method) ?? []) listener(message.params);
    });
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, listener) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(listener);
  }

  async evaluate(expression) {
    const response = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (response.exceptionDetails) {
      throw new Error(`页面脚本异常：${response.exceptionDetails.exception?.description ?? response.exceptionDetails.text}`);
    }
    return response.result.value;
  }

  close() {
    try { this.socket?.close(); } catch { /* already closed */ }
  }
}

async function readDevToolsEndpoint(userDataDir) {
  const activePort = path.join(userDataDir, 'DevToolsActivePort');
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const [port] = (await readFile(activePort, 'utf8')).trim().split(/\r?\n/);
      if (port) return port;
    } catch { /* Chrome is still starting */ }
    await sleep(100);
  }
  throw new Error('Chrome 没有在 10 秒内打开 DevTools 端口');
}

function optionsJson(report, key, value) {
  report.checks[key] = value;
  return value;
}

const report = {
  kind: 'local2open-ui-smoke',
  startedAt: new Date().toISOString(),
  environment: { platform: process.platform, arch: process.arch, node: process.version },
  expectedMarker: DEMO_MARKER,
  screenshots: [],
  checks: {},
  ok: false,
};

const say = (message) => process.stdout.write(`[${new Date().toISOString().slice(11, 19)}] ${message}\n`);
let demo;
let cli;
let chrome;
let cdp;
let userDataDir;
let cliStdout = '';
let chromeStderr = '';

async function screenshot(name) {
  await sleep(240);
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    captureBeyondViewport: false,
  });
  const file = path.join(SHOTS, name);
  await writeFile(file, Buffer.from(data, 'base64'));
  report.screenshots.push({ file: `docs/screenshots/${name}`, bytes: Buffer.from(data, 'base64').length });
  say(`已保存截图 docs/screenshots/${name}`);
}

async function waitFor(expression, { timeout = 15000, description = expression } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await cdp.evaluate(expression)) return;
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }
  throw new Error(`等待超时：${description}${lastError ? `（${lastError.message}）` : ''}`);
}

async function fill(selector, value) {
  const changed = await cdp.evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(element, ${JSON.stringify(value)});
    element.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!changed) throw new Error(`没有找到输入框 ${selector}`);
}

async function click(selector) {
  const clicked = await cdp.evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element || element.disabled) return false;
    element.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`无法点击 ${selector}`);
}

async function setViewport(width, height, mobile) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile,
    screenWidth: width,
    screenHeight: height,
  });
}

async function navigate(url) {
  await cdp.send('Page.navigate', { url });
  await waitFor('document.readyState === "complete"', { timeout: 15000, description: `页面加载 ${url}` });
}

async function reachablePublic(url) {
  const deadline = Date.now() + 90000;
  let last = '尚未请求';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { 'Cache-Control': 'no-cache' } });
      const text = await response.text();
      last = `HTTP ${response.status}`;
      if (response.status === 200 && text.includes(DEMO_MARKER)) return { httpStatus: 200, markerFound: true };
    } catch (error) {
      last = error?.name ?? 'fetch-error';
    }
    await sleep(1500);
  }
  throw new Error(`公网地址没有返回演示标记（最后：${last}）`);
}

try {
  await mkdir(SHOTS, { recursive: true });
  await mkdir(path.dirname(REPORT_PATH), { recursive: true });
  const dataDir = option('--data-dir', undefined);
  const chromePath = findChrome();
  report.environment.browser = chromePath;
  demo = createDemoServer();
  const demoOrigin = await demo.listen();
  report.demoOrigin = demoOrigin;
  say(`演示服务：${demoOrigin}`);

  cli = spawn(process.execPath, [ENTRY, '--no-open', '--port', '0', ...(dataDir ? ['--data-dir', path.resolve(dataDir)] : [])], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, NO_COLOR: '1' },
  });
  let cliStderr = '';
  cli.stderr.on('data', (chunk) => { cliStderr = (cliStderr + chunk).slice(-8000); });
  const consoleUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CLI 没有打印控制台地址。\n${cliStdout}\n${cliStderr}`)), 15000);
    cli.stdout.on('data', (chunk) => {
      cliStdout = (cliStdout + chunk).slice(-30000);
      const match = cliStdout.match(/http:\/\/127\.0\.0\.1:(\d+)\/#t=([A-Za-z0-9_-]+)/);
      if (match) {
        clearTimeout(timer);
        resolve({ origin: `http://127.0.0.1:${match[1]}`, token: match[2], href: match[0] });
      }
    });
    cli.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`CLI 提前退出（${code}）。\n${cliStdout}\n${cliStderr}`));
    });
  });
  report.consoleOrigin = consoleUrl.origin;
  say(`CLI 启动，控制台：${consoleUrl.origin}`);

  userDataDir = await mkdtemp(path.join(os.tmpdir(), 'local2open-ui-'));
  chrome = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  chrome.stderr.on('data', (chunk) => { chromeStderr = (chromeStderr + chunk).slice(-6000); });
  const debugPort = await readDevToolsEndpoint(userDataDir);
  const pages = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const page = pages.find((target) => target.type === 'page');
  if (!page?.webSocketDebuggerUrl) throw new Error('Chrome 没有可用的页面目标');
  cdp = new Cdp(page.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  report.environment.browserVersion = (await cdp.send('Browser.getVersion')).product;

  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: [
      'window.__uiErrors = [];',
      'window.addEventListener("error", (event) => window.__uiErrors.push(String(event.message)));',
      'window.addEventListener("unhandledrejection", (event) => window.__uiErrors.push(String(event.reason)));',
    ].join('\n'),
  });
  await setViewport(1440, 1120, false);
  await navigate(consoleUrl.href);
  await waitFor('!document.getElementById("app").hidden && document.getElementById("booting").hidden', {
    description: '控制台应用完成密钥交换并显示',
  });
  await cdp.evaluate('document.fonts.ready.then(() => true)');
  await sleep(350);
  const initial = await cdp.evaluate(`({
    hash: location.hash,
    title: document.title,
    setupVisible: !document.getElementById('panel-setup').hidden,
    runHidden: document.getElementById('panel-run').hidden,
    connection: document.getElementById('connection-label').textContent,
    headline: document.getElementById('hero-title')?.textContent ?? document.querySelector('h1')?.textContent,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    activeElement: document.activeElement?.tagName,
    duplicateIds: [...document.querySelectorAll('[id]')].map((element) => element.id).filter((id, index, ids) => ids.indexOf(id) !== index),
  })`);
  report.initial = initial;
  optionsJson(report, 'appVisibleAfterBootstrap', true);
  optionsJson(report, 'oneTimeTokenRemovedFromUrl', initial.hash === '');
  optionsJson(report, 'desktopNoHorizontalOverflow', initial.overflow <= 0);
  optionsJson(report, 'domHasUniqueIds', initial.duplicateIds.length === 0);
  if (initial.hash !== '') throw new Error('一次性片段仍留在地址栏');
  if (!initial.setupVisible || !initial.runHidden) throw new Error('初始界面没有显示设置表单');
  await screenshot('desktop-idle.png');

  const cpolarForm = await cdp.evaluate(`(() => {
    document.getElementById('provider-cpolar').click();
    const panel = document.querySelector('.provider-panel[data-provider="cpolar"]');
    const input = document.getElementById('cpolar-token');
    const tokenToggle = document.getElementById('toggle-cpolar-token');
    const links = [...panel.querySelectorAll('a')].map((link) => ({ href: link.href, text: link.textContent.trim() }));
    tokenToggle.click();
    const visibleType = input.type;
    tokenToggle.click();
    return {
      panelVisible: !panel.hidden,
      otherPanelsHidden: [...document.querySelectorAll('.provider-panel')]
        .filter((element) => element !== panel).every((element) => element.hidden),
      links,
      tokenType: input.type,
      visibleType,
      tokenInPasswordInput: input.autocomplete === 'off',
      toggledLabel: tokenToggle.getAttribute('aria-label'),
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  report.cpolarForm = cpolarForm;
  const officialLinks = new Set(cpolarForm.links.map((link) => link.href));
  optionsJson(report, 'cpolarRouteOffersOfficialSignupLoginAndTokenGuide',
    ['https://dashboard.cpolar.com/signup', 'https://dashboard.cpolar.com/login', 'https://dashboard.cpolar.com/auth']
      .every((url) => officialLinks.has(url)));
  optionsJson(report, 'cpolarTokenMaskedByDefaultAndToggleRestoresMask',
    cpolarForm.panelVisible && cpolarForm.otherPanelsHidden && cpolarForm.tokenType === 'password'
      && cpolarForm.visibleType === 'text' && cpolarForm.tokenInPasswordInput);
  optionsJson(report, 'cpolarFormNoHorizontalOverflow', cpolarForm.overflow <= 0);
  await screenshot('desktop-cpolar.png');

  await fill('#target', demoOrigin);
  await click('#start-button');
  await waitFor('!document.getElementById("form-error").hidden', { description: 'cpolar 未填写 Authtoken 时显示表单提示' });
  const cpolarMissingToken = await cdp.evaluate(`({
    message: document.getElementById('form-error-text').textContent,
    focused: document.activeElement?.id,
    setupVisible: !document.getElementById('panel-setup').hidden,
    runHidden: document.getElementById('panel-run').hidden,
  })`);
  report.cpolarMissingToken = cpolarMissingToken;
  optionsJson(report, 'cpolarMissingTokenIsExplainedWithoutStartingTunnel',
    cpolarMissingToken.message.includes('Authtoken') && cpolarMissingToken.focused === 'cpolar-token'
      && cpolarMissingToken.setupVisible && cpolarMissingToken.runHidden);
  await fill('#cpolar-token', 'not-a-real-token');
  if (await cdp.evaluate('document.getElementById("form-error").hidden !== true')) {
    throw new Error('编辑 cpolar 表单后错误提示没有清除');
  }
  await cdp.evaluate('document.getElementById("provider-quick").click()');
  await fill('#target', '');

  const deadPort = await unusedLoopbackPort();
  await fill('#target', `127.0.0.1:${deadPort}`);
  await click('#start-button');
  await waitFor('document.getElementById("panel-run").dataset.status === "error"', {
    timeout: 20000,
    description: '无法连接的本地端口进入错误状态',
  });
  const errorPanel = await cdp.evaluate(`({
    status: document.getElementById('panel-run').dataset.status,
    failureVisible: !document.getElementById('failure-block').hidden,
    message: document.getElementById('failure-message').textContent,
    lineCount: document.querySelectorAll('#logs .log-line').length,
    retryVisible: !document.getElementById('retry-button').hidden,
  })`);
  report.errorState = errorPanel;
  optionsJson(report, 'unreachableTargetShowsFriendlyError', errorPanel.failureVisible && errorPanel.message.includes('无法连接本地服务'));
  if (!errorPanel.failureVisible || !errorPanel.message.includes('无法连接本地服务')) throw new Error('错误状态没有显示可执行的中文说明');
  await screenshot('desktop-error.png');

  await click('#back-button');
  await waitFor('!document.getElementById("panel-setup").hidden', { description: '返回修改表单' });
  const prefilled = await cdp.evaluate('document.getElementById("target").value');
  optionsJson(report, 'returnToFormKeepsTarget', prefilled === `127.0.0.1:${deadPort}`);
  await fill('#target', demoOrigin);
  await click('#start-button');
  await waitFor('!document.getElementById("panel-run").hidden && ["starting","online"].includes(document.getElementById("panel-run").dataset.status)', {
    timeout: 15000,
    description: '启动真实 Quick Tunnel',
  });
  await sleep(500);
  if (await cdp.evaluate('document.getElementById("panel-run").dataset.status === "starting"')) {
    await screenshot('desktop-starting.png');
  }
  await waitFor('["online","error"].includes(document.getElementById("panel-run").dataset.status)', {
    timeout: 300000,
    description: '真实隧道出现在线状态',
  });
  if (await cdp.evaluate('document.getElementById("panel-run").dataset.status === "error"')) {
    const failure = await cdp.evaluate(`({
      message: document.getElementById('failure-message')?.textContent ?? '',
      logs: [...document.querySelectorAll('#logs .log-line')].map((line) => line.textContent),
    })`);
    report.failureState = failure;
    throw new Error(`隧道未能在线：${failure.message}`);
  }
  const online = await cdp.evaluate(`({
    status: document.getElementById('panel-run').dataset.status,
    publicUrl: document.getElementById('public-url').href,
    publicText: document.getElementById('public-url').textContent,
    copyVisible: !document.getElementById('copy-button').hidden,
    stopEnabled: !document.getElementById('stop-button').disabled,
    logCount: document.querySelectorAll('#logs .log-line').length,
    title: document.title,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
  })`);
  report.online = online;
  report.publicUrl = online.publicUrl;
  optionsJson(report, 'onlineShowsCopyableHttpsUrl', /^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/?$/.test(online.publicUrl) && online.copyVisible && online.publicText === online.publicUrl);
  optionsJson(report, 'onlineShowsLogsAndStop', online.logCount > 0 && online.stopEnabled);
  optionsJson(report, 'onlineNoHorizontalOverflow', online.overflow <= 0);
  await screenshot('desktop-online.png');

  report.publicProbe = await reachablePublic(online.publicUrl);
  optionsJson(report, 'publicUrlReachedDemoFromRealBrowserSession', report.publicProbe.markerFound);
  say(`真实公网往返成功：${online.publicUrl} 返回独有演示标记`);

  await setViewport(390, 844, true);
  await sleep(350);
  report.mobileOnlineOverflow = await cdp.evaluate('document.documentElement.scrollWidth - window.innerWidth');
  await screenshot('mobile-online.png');
  await setViewport(1440, 1120, false);
  await sleep(200);

  await click('#stop-button');
  await waitFor('document.getElementById("panel-run").hidden && !document.getElementById("panel-setup").hidden', {
    timeout: 20000,
    description: '收回隧道后回到开窗表单',
  });
  optionsJson(report, 'stopReturnsToIdleForm', true);
  await screenshot('desktop-idle-after-stop.png');

  await setViewport(390, 844, true);
  await cdp.send('Page.reload');
  await waitFor('document.readyState === "complete" && !document.getElementById("app").hidden && document.getElementById("booting").hidden', {
    description: '窄屏刷新后保留会话并显示表单',
  });
  await cdp.evaluate('document.fonts.ready.then(() => true)');
  const mobile = await cdp.evaluate(`({
    width: window.innerWidth,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    setupVisible: !document.getElementById('panel-setup').hidden,
    connection: document.getElementById('connection-label').textContent,
  })`);
  report.mobile = mobile;
  optionsJson(report, 'mobileNoHorizontalOverflow', mobile.overflow <= 0);
  optionsJson(report, 'sessionSurvivesReload', mobile.setupVisible);
  await screenshot('mobile-idle.png');

  await setViewport(1440, 1000, false);
  await cdp.send('Network.enable');
  await cdp.send('Network.clearBrowserCookies');
  await navigate(consoleUrl.origin);
  await waitFor('!document.getElementById("gate").hidden', { description: '清除会话后显示本机门页' });
  const gate = await cdp.evaluate(`({
    title: document.getElementById('gate-title').textContent,
    message: document.getElementById('gate-message').textContent,
    appHidden: document.getElementById('app').hidden,
    retryVisible: !document.getElementById('gate-retry').hidden,
  })`);
  report.gate = gate;
  optionsJson(report, 'unauthorizedBrowserSeesGateNotForm', gate.appHidden && gate.retryVisible && gate.message.length > 10);
  await screenshot('desktop-gate.png');

  report.pageErrors = await cdp.evaluate('window.__uiErrors ?? []');
  optionsJson(report, 'noUncaughtPageErrors', report.pageErrors.length === 0);
  if (report.pageErrors.length) throw new Error(`页面抛出未捕获错误：${report.pageErrors.join(' | ')}`);
  const failedChecks = Object.entries(report.checks ?? {}).filter(([, passed]) => !passed).map(([name]) => name);
  if (failedChecks.length) throw new Error(`界面断言未通过：${failedChecks.join(', ')}`);
  report.ok = true;
  say('真实浏览器交互验证通过。');
} catch (error) {
  report.error = { name: error?.name ?? 'Error', message: error?.message ?? String(error) };
  say(`界面验证失败：${report.error.message}`);
  try {
    report.failureState = await cdp.evaluate(`({
      status: document.getElementById('panel-run')?.dataset.status ?? null,
      message: document.getElementById('failure-message')?.textContent ?? '',
      logs: [...document.querySelectorAll('#logs .log-line')].slice(-30).map((line) => line.textContent),
    })`);
    await screenshot('failure.png');
  } catch { /* page or debugging session may already be gone */ }
  if (chromeStderr) report.chromeStderrTail = chromeStderr.slice(-2000);
  if (cliStdout) report.cliOutputTail = cliStdout.slice(-6000);
  process.exitCode = 1;
} finally {
  cdp?.close();
  if (cli && cli.exitCode === null) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(cli.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      cli.kill('SIGTERM');
    }
  }
  if (chrome && chrome.exitCode === null) chrome.kill();
  try { await demo?.close(); } catch { /* process is exiting */ }
  await sleep(250);
  if (userDataDir) {
    try { await rm(userDataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }); } catch { /* temporary browser profile */ }
  }
  report.finishedAt = new Date().toISOString();
  try {
    await mkdir(path.dirname(REPORT_PATH), { recursive: true });
    await writeFile(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    say(`界面验证记录已写入：${REPORT_PATH}`);
  } catch { /* a failed report write should not mask the real result */ }
}
