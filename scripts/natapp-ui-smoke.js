#!/usr/bin/env node

// Independent browser check for the NATAPP route. It never downloads, installs
// or executes a vendor installer: the caller must supply an official client
// already installed locally (NATAPP_SMOKE_CLIENT or ~/.local2open/bin/natapp).
// The harness copies that client into a throwaway data directory and verifies
// that a deliberately fake Authtoken is rejected without reaching the UI
// state, logs or this report.

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDemoServer, DEMO_MARKER } from '../examples/demo-site/server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'docs', 'screenshots');
const REPORT_PATH = path.join(ROOT, 'docs', 'verification', 'natapp-ui-smoke.json');
const ENTRY = path.join(ROOT, 'bin', 'local2open.js');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (message) => process.stdout.write(`[${new Date().toISOString().slice(11, 19)}] ${message}\n`);
const clientSource = process.env.NATAPP_SMOKE_CLIENT
  || path.join(os.homedir(), '.local2open', 'bin', process.platform === 'win32' ? 'natapp.exe' : 'natapp');

function findChrome() {
  const found = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean).find((candidate) => existsSync(candidate));
  if (!found) throw new Error('没有找到 Chrome/Edge。请设置 CHROME_PATH 后重试。');
  return found;
}

class Cdp {
  constructor(webSocketUrl) {
    this.webSocketUrl = webSocketUrl;
    this.nextId = 0;
    this.pending = new Map();
  }

  async open() {
    this.socket = new WebSocket(this.webSocketUrl);
    await new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', () => reject(new Error('无法连接 Chrome DevTools')), { once: true });
    });
    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message}`));
      else pending.resolve(message.result);
    });
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const response = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) {
      throw new Error(`页面脚本异常：${response.exceptionDetails.exception?.description ?? response.exceptionDetails.text}`);
    }
    return response.result.value;
  }

  close() {
    try { this.socket?.close(); } catch { /* already closed */ }
  }
}

const report = {
  kind: 'local2open-natapp-ui-smoke',
  startedAt: new Date().toISOString(),
  environment: { platform: process.platform, arch: process.arch, node: process.version },
  expectedMarker: DEMO_MARKER,
  screenshots: [],
  checks: {},
  ok: false,
};

let demo;
let cli;
let chrome;
let cdp;
let chromeProfile;
let dataDir;
let cliStdout = '';
let cliStderr = '';
let chromeStderr = '';

async function screenshot(name) {
  await sleep(240);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
  const bytes = Buffer.from(data, 'base64');
  await writeFile(path.join(SHOTS, name), bytes);
  report.screenshots.push({ file: `docs/screenshots/${name}`, bytes: bytes.length });
  say(`已保存截图 docs/screenshots/${name}`);
}

async function waitFor(expression, { timeout = 15000, description = expression } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await cdp.evaluate(expression)) return;
    } catch { /* navigation or rendering in progress */ }
    await sleep(150);
  }
  throw new Error(`等待超时：${description}`);
}

async function fill(selector, value) {
  const changed = await cdp.evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, ${JSON.stringify(value)});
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

async function waitForExit(child, timeout) {
  if (!child || child.exitCode !== null) return;
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    sleep(timeout),
  ]);
}

async function cleanup() {
  cdp?.close();
  if (chrome && chrome.exitCode === null) {
    spawnSync('taskkill', ['/pid', String(chrome.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  }
  if (cli && cli.exitCode === null) {
    spawnSync('taskkill', ['/pid', String(cli.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  }
  await waitForExit(chrome, 3000);
  await waitForExit(cli, 3000);
  await demo?.close().catch(() => {});
  await Promise.all([
    chromeProfile ? rm(chromeProfile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }).catch(() => {}) : Promise.resolve(),
    dataDir ? rm(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }).catch(() => {}) : Promise.resolve(),
  ]);
}

try {
  await mkdir(SHOTS, { recursive: true });
  await mkdir(path.dirname(REPORT_PATH), { recursive: true });
  const chromePath = findChrome();
  report.environment.browser = chromePath;
  if (!existsSync(clientSource)) {
    throw new Error('未找到已安装的官方 NATAPP 客户端。请先按官方教程安装并登录创建隧道，随后用 NATAPP_SMOKE_CLIENT 指向官方 natapp/natapp.exe；本脚本不会用假凭据反复请求官网安装脚本。');
  }
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'local2open-natapp-ui-data-'));
  const binaryDir = path.join(dataDir, 'bin');
  const binaryName = process.platform === 'win32' ? 'natapp.exe' : 'natapp';
  await mkdir(binaryDir, { recursive: true, mode: 0o700 });
  await copyFile(clientSource, path.join(binaryDir, binaryName));
  await chmod(path.join(binaryDir, binaryName), 0o700).catch(() => {});
  report.environment.client = 'official NATAPP client installed by its vendor installer; path not recorded';
  chromeProfile = await mkdtemp(path.join(os.tmpdir(), 'local2open-natapp-ui-chrome-'));

  demo = createDemoServer();
  report.demoOrigin = await demo.listen();
  say(`演示服务：${report.demoOrigin}`);
  cli = spawn(process.execPath, [ENTRY, '--no-open', '--port', '0', '--data-dir', dataDir], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, NO_COLOR: '1' },
  });
  cli.stderr.on('data', (chunk) => { cliStderr = (cliStderr + chunk).slice(-8000); });
  const consoleUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CLI 没有打印控制台地址。\n${cliStdout}\n${cliStderr}`)), 15000);
    cli.stdout.on('data', (chunk) => {
      cliStdout = (cliStdout + chunk).slice(-30000);
      const match = cliStdout.match(/http:\/\/127\.0\.0\.1:(\d+)\/#t=([A-Za-z0-9_-]+)/);
      if (match) {
        clearTimeout(timer);
        resolve({ origin: `http://127.0.0.1:${match[1]}`, href: match[0] });
      }
    });
    cli.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`CLI 提前退出（${code}）。\n${cliStdout}\n${cliStderr}`));
    });
  });
  report.consoleOrigin = consoleUrl.origin;
  say(`CLI 启动，控制台：${consoleUrl.origin}`);

  chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--remote-debugging-port=0', `--user-data-dir=${chromeProfile}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  chrome.stderr.on('data', (chunk) => { chromeStderr = (chromeStderr + chunk).slice(-6000); });
  let debugPort;
  for (let attempt = 0; attempt < 100 && !debugPort; attempt += 1) {
    try {
      [debugPort] = (await readFile(path.join(chromeProfile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
    } catch { /* Chrome is starting */ }
    if (!debugPort) await sleep(100);
  }
  if (!debugPort) throw new Error('Chrome 没有在 10 秒内打开 DevTools 端口');
  const pages = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const page = pages.find((target) => target.type === 'page');
  if (!page?.webSocketDebuggerUrl) throw new Error('Chrome 没有可用的页面目标');
  cdp = new Cdp(page.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  report.environment.browserVersion = (await cdp.send('Browser.getVersion')).product;
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: 'window.__uiErrors=[];addEventListener("error",e=>__uiErrors.push(String(e.message)));addEventListener("unhandledrejection",e=>__uiErrors.push(String(e.reason)));',
  });
  const viewport = (width, height, mobile) => cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile, screenWidth: width, screenHeight: height,
  });
  await viewport(1440, 1120, false);
  await cdp.send('Page.navigate', { url: consoleUrl.href });
  await waitFor('document.readyState === "complete"');
  await waitFor('!document.getElementById("app").hidden && document.getElementById("booting").hidden', { description: '控制台完成密钥交换' });
  await cdp.evaluate('document.fonts.ready.then(() => true)');
  await sleep(350);
  await click('#provider-natapp');
  await waitFor('!document.getElementById("panel-setup").hidden && !document.querySelector(".provider-panel[data-provider=\\"natapp\\"]").hidden');
  await sleep(250);
  const form = await cdp.evaluate(`(() => {
    const input = document.getElementById('natapp-token');
    const panel = document.querySelector('.provider-panel[data-provider="natapp"]');
    const links = [...panel.querySelectorAll('.setup-steps a')].map((link) => ({
      href: link.href, external: link.target === '_blank' && link.rel.includes('noopener'),
    }));
    const before = { type: input.type, autocomplete: input.autocomplete };
    document.getElementById('toggle-natapp-token').click();
    const shown = input.type;
    document.getElementById('toggle-natapp-token').click();
    return {
      visibility: panel.hidden ? 'hidden' : 'shown',
      links,
      before,
      shown,
      restored: input.type,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  report.form = form;
  Object.assign(report.checks, {
    officialSignupLink: form.links[0]?.href === 'https://natapp.cn/register' && form.links[0]?.external,
    officialLoginLink: form.links[1]?.href === 'https://natapp.cn/login' && form.links[1]?.external,
    officialTunnelListLink: form.links[2]?.href === 'https://natapp.cn/tunnel/lists' && form.links[2]?.external,
    tokenMaskedByDefault: form.before.type === 'password' && form.before.autocomplete === 'off',
    explicitToggleRevealsThenRemasks: form.shown === 'text' && form.restored === 'password',
    desktopNoHorizontalOverflow: form.overflow <= 0,
  });
  await screenshot('desktop-natapp.png');
  await viewport(390, 844, true);
  await sleep(300);
  const mobileOverflow = await cdp.evaluate('document.documentElement.scrollWidth - window.innerWidth');
  report.checks.mobileNoHorizontalOverflow = mobileOverflow <= 0;
  say(`移动端 NATAPP 表单横向溢出：${mobileOverflow}px`);
  await viewport(1440, 1120, false);
  await sleep(250);

  await fill('#natapp-token', '');
  await fill('#target', report.demoOrigin);
  await click('#start-button');
  await waitFor('!document.getElementById("form-error").hidden', { description: '缺少 Authtoken 的提示' });
  const missing = await cdp.evaluate('({ message: document.getElementById("form-error").textContent, focus: document.activeElement?.id, setupVisible: !document.getElementById("panel-setup").hidden })');
  report.checks.missingTokenExplainedWithoutStarting = missing.message.includes('Authtoken') && missing.focus === 'natapp-token' && missing.setupVisible;

  // Not a credential: an unmistakably synthetic value used only to exercise the
  // real client's rejection path. Never put the value in the report.
  const fakeToken = `UITEST${randomBytes(5).toString('hex').toUpperCase()}`;
  await fill('#natapp-token', fakeToken);
  report.checks.formErrorClearsOnInput = await cdp.evaluate('document.getElementById("form-error").hidden');
  say('表单检查完成；提交合成凭据，等待本机官方 NATAPP 客户端认证结果…');
  await click('#start-button');
  await waitFor('!document.getElementById("panel-run").hidden && ["starting","error","online"].includes(document.getElementById("panel-run").dataset.status)', { description: '进入运行页' });
  await waitFor('document.getElementById("panel-run").dataset.status === "error" || document.getElementById("panel-run").dataset.status === "online"', { timeout: 120000, description: 'NATAPP 客户端结束认证尝试' });
  await sleep(700);
  const final = await cdp.evaluate(`({
    status: document.getElementById('panel-run').dataset.status,
    provider: document.getElementById('run-provider').textContent,
    message: document.getElementById('failure-message')?.textContent ?? '',
    failureVisible: !document.getElementById('failure-block').hidden,
    publicHidden: document.getElementById('public-block').hidden,
    retryHidden: document.getElementById('retry-button').hidden,
    backVisible: !document.getElementById('back-button').hidden,
    tokenCleared: document.getElementById('natapp-token').value === '',
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    logs: [...document.querySelectorAll('#logs .log-line')].map((node) => node.textContent),
    errors: window.__uiErrors,
  })`);
  const runtimeFiles = await readdir(path.join(dataDir, 'runtime')).catch(() => []);
  const serialized = JSON.stringify(final);
  report.failure = {
    status: final.status,
    provider: final.provider,
    message: final.message,
    logCount: final.logs.length,
    redactedLogLines: final.logs.filter((line) => line.includes('[已隐藏]')).slice(0, 8),
    runtimeFilesAfterFailure: runtimeFiles,
  };
  Object.assign(report.checks, {
    officialClientRejectedFakeTokenCleanly: final.status === 'error' && final.provider.includes('NATAPP') && final.message.includes('Authtoken 无效'),
    officialClientLogsRedactText: final.logs.some((line) => line.includes('[已隐藏]')),
    failureOnlyShowsTroubleshootingNotPublicUrl: final.failureVisible && final.publicHidden && final.retryHidden && final.backVisible,
    inputTokenCleared: final.tokenCleared,
    runtimeCredentialsRemovedAfterFailure: runtimeFiles.length === 0,
    fakeTokenAbsentFromUiAndLogs: !serialized.includes(fakeToken),
    fakeTokenAbsentFromReport: !JSON.stringify(report).includes(fakeToken),
    noUnhandledUiErrors: final.errors.length === 0,
    errorViewNoHorizontalOverflow: final.overflow <= 0,
  });
  await screenshot('natapp-auth-failure.png');
  report.ok = Object.values(report.checks).every(Boolean);
  say(report.ok ? 'NATAPP 浏览器端到端验证通过。' : `NATAPP 浏览器验证存在失败项：${Object.entries(report.checks).filter(([, passed]) => !passed).map(([name]) => name).join(', ')}`);
} catch (error) {
  report.error = String(error?.message ?? error);
  say(`NATAPP 浏览器验证失败：${report.error}`);
} finally {
  report.finishedAt = new Date().toISOString();
  // Store no process output containing the synthetic credential; diagnostics
  // are intentionally limited to booleans and already-redacted UI log lines.
  report.diagnostics = { cliExited: cli ? cli.exitCode !== null : null };
  await cleanup();
  await writeFile(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  say(`验证记录：${REPORT_PATH}`);
}
process.exitCode = report.ok ? 0 : 1;
