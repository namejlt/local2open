import { spawn as spawnProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { findTailscale as findTailscaleBinary } from './binaries.js';
import { ensureCloudflared } from './cloudflared.js';
import { ensureCpolar, writeCpolarConfig } from './cpolar.js';
import { AppError, publicError } from './errors.js';
import { ensureNatapp, writeNatappConfig } from './natapp.js';
import { probeLocal } from './network.js';
import {
  buildProviderArgs,
  natappFailureFromLine,
  natappReconnectingFromLine,
  onlineUrlFromLine,
  sanitizeLogLine,
} from './providers.js';
import { validateStartPayload } from './validation.js';

const MAX_LOG_LINES = 240;
const MAX_LOG_LINE_LENGTH = 500;
const MAX_PROVIDER_LINE_BUFFER = 32768;
const ACTIVE_STATES = new Set(['starting', 'online', 'reconnecting', 'stopping']);

function emptyState() {
  return {
    status: 'idle',
    provider: null,
    target: null,
    publicUrl: null,
    startedAt: null,
    onlineAt: null,
    restarts: 0,
    error: null,
    logs: [],
    emailProtection: false,
  };
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** Wait until a process emits exit, or return false at the deadline. */
function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (exited) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('exit', onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once('exit', onExit);
  });
}

/**
 * Stop the tunnel client we launched. On Windows taskkill also ends its child
 * processes; elsewhere our detached child is a process-group leader.
 */
export async function terminateProcessTree(
  child,
  { platform = process.platform, timeoutMs = 3000, spawnImpl = spawnProcess } = {},
) {
  if (!child) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = waitForExit(child, timeoutMs);

  if (platform === 'win32' && Number.isInteger(child.pid)) {
    const taskkillDone = await new Promise((resolve) => {
      let killer;
      try {
        killer = spawnImpl('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
      } catch {
        resolve(false);
        return;
      }
      killer.once('error', () => resolve(false));
      killer.once('close', (code) => resolve(code === 0));
    });
    if (!taskkillDone) {
      try { child.kill(); } catch { /* already exited */ }
    }
    await exited;
    return;
  }

  if (Number.isInteger(child.pid)) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try { child.kill('SIGTERM'); } catch { /* already exited */ }
    }
  }
  const graceful = await exited;
  if (graceful) return;
  if (Number.isInteger(child.pid)) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      try { child.kill('SIGKILL'); } catch { /* already exited */ }
    }
  }
  await waitForExit(child, 1000);
}

function providerSpecificHint(provider) {
  if (provider === 'named') {
    return '请核对 Tunnel Token、Cloudflare 中的公开主机名与本地服务端口是否一致。';
  }
  if (provider === 'tailscale') {
    return '请确认 Tailscale 已登录、Funnel 已在该 tailnet 启用，并查看下方客户端日志。';
  }
  if (provider === 'cpolar') {
    return '请确认 cpolar 的 Authtoken 复制完整且仍然有效、免费隧道额度可用，并查看下方客户端日志。';
  }
  if (provider === 'natapp') {
    return '请确认 NATAPP 的 Authtoken 有效、隧道为 Web 协议且本地端口与官网配置一致，并查看下方客户端日志。';
  }
  return '请检查网络或代理后重试，并查看下方客户端日志。';
}

export class TunnelManager {
  constructor({
    dataDir = path.join(os.homedir(), '.local2open'),
    environment = process.env,
    platform = process.platform,
    spawnImpl = spawnProcess,
    ensureCloudflaredImpl = ensureCloudflared,
    ensureCpolarImpl = ensureCpolar,
    writeCpolarConfigImpl = writeCpolarConfig,
    ensureNatappImpl = ensureNatapp,
    writeNatappConfigImpl = writeNatappConfig,
    findTailscaleImpl = findTailscaleBinary,
    probeImpl = probeLocal,
    terminateImpl = terminateProcessTree,
    logger = () => {},
    startTimeoutMs = 60000,
    retryDelaysMs = [1000, 2000, 4000],
    killTimeoutMs = 3000,
    now = Date.now,
    adminPort,
  } = {}) {
    this._dataDir = dataDir;
    this._environment = environment;
    this._platform = platform;
    this._spawnImpl = spawnImpl;
    this._ensureCloudflaredImpl = ensureCloudflaredImpl;
    this._ensureCpolarImpl = ensureCpolarImpl;
    this._writeCpolarConfigImpl = writeCpolarConfigImpl;
    this._ensureNatappImpl = ensureNatappImpl;
    this._writeNatappConfigImpl = writeNatappConfigImpl;
    this._findTailscaleImpl = findTailscaleImpl;
    this._probeImpl = probeImpl;
    this._terminateImpl = terminateImpl;
    this._logger = logger;
    this._startTimeoutMs = startTimeoutMs;
    this._retryDelaysMs = Array.isArray(retryDelaysMs) ? [...retryDelaysMs] : [];
    this._killTimeoutMs = killTimeoutMs;
    this._now = now;
    this._adminPort = adminPort;

    this._state = emptyState();
    this._runId = 0;
    this._restartCount = 0;
    this._child = null;
    this._config = null;
    this._secret = null;
    this._providerLines = [];
    this._runtimeConfigPath = null;
    this._startTimer = null;
    this._retryTimer = null;
    this._stopPromise = null;
    this._failureCleanup = Promise.resolve();
    this._preparation = null;
    this._prepareController = null;
    this._closed = false;
  }

  getCapabilities() {
    let tailscaleInstalled = false;
    try {
      tailscaleInstalled = Boolean(this._findTailscaleImpl());
    } catch {
      tailscaleInstalled = false;
    }
    return { tailscale: { installed: tailscaleInstalled } };
  }

  /** Called once the console listener knows its actual port, including port 0. */
  setAdminPort(port) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('adminPort must be a valid TCP port');
    this._adminPort = port;
  }

  getState() {
    const state = this._state;
    return {
      ...state,
      error: state.error ? { ...state.error } : null,
      logs: [...state.logs],
      capabilities: this.getCapabilities(),
    };
  }

  async start(payload) {
    if (this._closed) {
      throw new AppError('MANAGER_CLOSED', '控制台正在退出，无法启动新的隧道。', { status: 503 });
    }
    if (this._state.status !== 'idle' && this._state.status !== 'error') {
      throw new AppError('TUNNEL_BUSY', '已有一条隧道在运行或正在启动，请先停止它。', { status: 409 });
    }
    const config = validateStartPayload(payload, { adminPort: this._adminPort });
    const runId = ++this._runId;
    this._clearTimers();
    this._config = config;
    this._secret = config.tunnelToken ?? null;
    this._restartCount = 0;
    this._providerLines = [];
    this._state = {
      ...emptyState(),
      status: 'starting',
      provider: config.provider,
      target: config.target,
      startedAt: this._now(),
      emailProtection: Boolean(config.allowedEmails?.length),
    };
    const providerLabel = {
      quick: 'Cloudflare 快速隧道',
      named: 'Cloudflare 固定隧道',
      tailscale: 'Tailscale Funnel',
      cpolar: 'cpolar 极点云',
      natapp: 'NATAPP 内网穿透',
    }[config.provider];
    this._appendLog(`准备通过 ${providerLabel} 开放 ${config.target}`);
    void this._attempt(runId);
    return this.getState();
  }

  /**
   * Manually close the active tunnel. Invalidates every pending probe, download,
   * retry and exit callback before anything else can happen.
   */
  async stop() {
    if (this._state.status === 'idle') return this.getState();
    if (this._state.status === 'stopping' && this._stopPromise) return this._stopPromise;
    if (this._state.status === 'error') {
      this._runId += 1;
      this._clearTimers();
      this._config = null;
      this._secret = null;
      this._providerLines = [];
      this._state = emptyState();
      return this.getState();
    }

    const stopPromise = (async () => {
      const runId = ++this._runId;
      this._clearTimers();
      this._prepareController?.abort();
      const preparation = this._preparation;
      this._config = null;
      const child = this._child;
      this._child = null;
      this._state.status = 'stopping';
      this._state.publicUrl = null;
      this._state.error = null;
      this._appendLog('正在停止隧道并收回公网入口…');
      const terminate = async () => {
        if (!child) return;
        try {
          await this._terminateImpl(child, { timeoutMs: this._killTimeoutMs });
        } catch {
          // The client may already have exited. State is cleared below either way.
        }
      };
      // A first-run download/verify may own child processes and temporary files.
      // Do not report "stopped" or clear the runtime config until it has unwound.
      await Promise.allSettled([terminate(), preparation]);
      if (runId === this._runId) {
        this._state = emptyState();
        this._secret = null;
        this._providerLines = [];
      }
      await this._disposeRuntimeConfig();
      return this.getState();
    })();
    this._stopPromise = stopPromise;
    try {
      return await stopPromise;
    } finally {
      if (this._stopPromise === stopPromise) this._stopPromise = null;
    }
  }

  /** Called on console shutdown. After this resolves no managed client should remain. */
  async shutdown() {
    this._closed = true;
    await this.stop();
    await Promise.allSettled([this._failureCleanup]);
  }

  _clearTimers() {
    if (this._startTimer) clearTimeout(this._startTimer);
    if (this._retryTimer) clearTimeout(this._retryTimer);
    this._startTimer = null;
    this._retryTimer = null;
  }

  /** Delete the private runtime credential file; the secret must not outlive the client process. */
  async _disposeRuntimeConfig() {
    const configPath = this._runtimeConfigPath;
    this._runtimeConfigPath = null;
    if (!configPath) return;
    await fs.rm(configPath, { force: true }).catch(() => {});
  }

  _isCurrent(runId) {
    return runId === this._runId && !this._closed;
  }

  _appendLog(rawText) {
    const clean = sanitizeLogLine(rawText, this._secret ? [this._secret] : []);
    if (!clean) return;
    for (const piece of clean.split(/\r?\n/)) {
      const line = piece.trim().slice(0, MAX_LOG_LINE_LENGTH);
      if (!line) continue;
      this._state.logs.push(line);
      if (this._state.logs.length > MAX_LOG_LINES) {
        this._state.logs.splice(0, this._state.logs.length - MAX_LOG_LINES);
      }
      this._logger(`[local2open] ${line}`);
    }
  }

  _hintForProviderError(error) {
    if (!error) return '请检查网络或代理后重试。';
    if (error.code === 'TAILSCALE_NOT_FOUND') return error.message;
    if (this._config?.provider === 'cpolar') {
      return '请检查网络后重试，或设置 LOCAL2OPEN_CPOLAR 指向手动安装的 cpolar 客户端。';
    }
    if (this._config?.provider === 'natapp') {
      return '请检查本地 NATAPP 客户端是否安装完整，或用 LOCAL2OPEN_NATAPP 指向手动安装的客户端。';
    }
    return '请检查网络或代理后重试，或设置 LOCAL2OPEN_CLOUDFLARED 指向手动安装的客户端。';
  }

  async _attempt(runId) {
    const controller = new AbortController();
    const preparation = this._prepareAttempt(runId, controller.signal);
    this._prepareController = controller;
    this._preparation = preparation;
    try {
      await preparation;
    } finally {
      if (this._preparation === preparation) {
        this._preparation = null;
        this._prepareController = null;
      }
    }
  }

  async _prepareAttempt(runId, signal) {
    const config = this._config;
    if (!config || !this._isCurrent(runId)) return;
    try {
      this._appendLog(`正在检查本地服务 ${config.target} 是否可以连接…`);
      let probe;
      try {
        probe = await this._probeImpl(config.target, { signal });
      } catch {
        probe = { ok: false };
      }
      if (!this._isCurrent(runId)) return;
      if (!probe?.ok) {
        throw new AppError(
          'LOCAL_SERVICE_UNAVAILABLE',
          `无法连接本地服务 ${config.target}。请确认服务已启动并正在监听这个地址，然后重试。`,
          { status: 422 },
        );
      }
      this._appendLog('本地服务已响应。');

      let binaryPath;
      if (config.provider === 'tailscale') {
        this._appendLog('正在查找 Tailscale 客户端…');
        try {
          binaryPath = this._findTailscaleImpl();
        } catch {
          binaryPath = null;
        }
        if (!binaryPath) {
          throw new AppError(
            'TAILSCALE_NOT_FOUND',
            '未检测到 Tailscale。请先安装并登录 Tailscale 客户端，然后重新检测；本工具不会代你登录。',
            { status: 422 },
          );
        }
      } else if (config.provider === 'cpolar') {
        this._appendLog('正在准备官方 cpolar 客户端…');
        try {
          binaryPath = await this._ensureCpolarImpl({
            dataDir: this._dataDir,
            env: this._environment,
            platform: this._platform,
            signal,
            onProgress: (text) => {
              if (this._isCurrent(runId)) this._appendLog(text);
            },
          });
        } catch (error) {
          if (error instanceof AppError) throw error;
          throw new AppError(
            'CPOLAR_UNAVAILABLE',
            this._hintForProviderError(error),
            { status: 502 },
          );
        }
      } else if (config.provider === 'natapp') {
        this._appendLog('正在准备 NATAPP 官方客户端…');
        try {
          binaryPath = await this._ensureNatappImpl({
            dataDir: this._dataDir,
            env: this._environment,
            platform: this._platform,
            onProgress: (text) => {
              if (this._isCurrent(runId)) this._appendLog(text);
            },
          });
        } catch (error) {
          if (error instanceof AppError) throw error;
          throw new AppError(
            'NATAPP_UNAVAILABLE',
            this._hintForProviderError(error),
            { status: 502 },
          );
        }
      } else {
        this._appendLog('正在准备官方 cloudflared 客户端…');
        try {
          binaryPath = await this._ensureCloudflaredImpl({
            dataDir: this._dataDir,
            env: this._environment,
            platform: this._platform,
            signal,
            onProgress: (text) => {
              if (this._isCurrent(runId)) this._appendLog(text);
            },
          });
        } catch (error) {
          if (error instanceof AppError) throw error;
          throw new AppError(
            'CLOUDFLARED_UNAVAILABLE',
            this._hintForProviderError(error),
            { status: 502 },
          );
        }
      }
      if (!this._isCurrent(runId)) return;
      if (!binaryPath) {
        const code = config.provider === 'cpolar'
          ? 'CPOLAR_UNAVAILABLE'
          : config.provider === 'natapp' ? 'NATAPP_UNAVAILABLE' : 'CLOUDFLARED_UNAVAILABLE';
        throw new AppError(code, this._hintForProviderError(), { status: 502 });
      }
      let launchConfig = config;
      if (config.provider === 'cpolar') {
        let runtimeConfigPath;
        try {
          runtimeConfigPath = await this._writeCpolarConfigImpl({ dataDir: this._dataDir, config });
          if (!runtimeConfigPath) throw new Error('missing runtime config path');
        } catch (error) {
          if (!this._isCurrent(runId)) return;
          throw new AppError('CPOLAR_CONFIG_FAILED', '无法写入 cpolar 的临时配置。请检查本机数据目录的写入权限后重试。', { status: 500, cause: error });
        }
        if (!this._isCurrent(runId)) {
          await fs.rm(runtimeConfigPath, { force: true }).catch(() => {});
          return;
        }
        this._runtimeConfigPath = runtimeConfigPath;
        launchConfig = { ...config, runtimeConfigPath };
      } else if (config.provider === 'natapp') {
        let runtimeConfigPath;
        try {
          runtimeConfigPath = await this._writeNatappConfigImpl({ dataDir: this._dataDir, config });
          if (!runtimeConfigPath) throw new Error('missing runtime config path');
        } catch (error) {
          if (!this._isCurrent(runId)) return;
          throw new AppError('NATAPP_CONFIG_FAILED', '无法写入 NATAPP 的临时配置。请检查本机数据目录的写入权限后重试。', { status: 500, cause: error });
        }
        if (!this._isCurrent(runId)) {
          await fs.rm(runtimeConfigPath, { force: true }).catch(() => {});
          return;
        }
        this._runtimeConfigPath = runtimeConfigPath;
        launchConfig = { ...config, runtimeConfigPath };
      }
      this._launchChild(runId, launchConfig, binaryPath);
    } catch (error) {
      if (!this._isCurrent(runId)) return;
      const safeError = error instanceof AppError
        ? error
        : new AppError('TUNNEL_START_FAILED', publicError(error).message, { status: 500 });
      this._handleAttemptFailure(runId, safeError);
    }
  }

  _handleAttemptFailure(runId, error) {
    if (!this._isCurrent(runId)) return;
    if (this._state.status === 'reconnecting') {
      this._appendLog(error.message);
      this._scheduleRetryOrFail(runId, error);
    } else {
      this._failNow(runId, error);
    }
  }

  _launchChild(runId, config, binaryPath) {
    let child;
    let args;
    try {
      args = buildProviderArgs(config);
      child = this._spawnImpl(binaryPath, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: this._platform !== 'win32',
        env: this._environment,
      });
      if (!child || typeof child.once !== 'function') throw new Error('spawn did not return a child process');
    } catch (error) {
      const code = error?.code && /^[A-Z0-9_]+$/.test(error.code) ? `（${error.code}）` : '';
      this._handleAttemptFailure(
        runId,
        new AppError(
          'PROVIDER_SPAWN_FAILED',
          `无法启动隧道客户端${code}。请确认客户端已正确安装且可以运行。`,
          { status: 502 },
        ),
      );
      return;
    }

    this._child = child;
    this._providerLines = [];
    this._appendLog('隧道客户端已启动，正在等待公网地址…');

    const handleLine = (rawLine) => this._onOutputLine(runId, child, rawLine);
    const flushReaders = [];
    for (const stream of [child.stdout, child.stderr]) {
      if (!stream || typeof stream.on !== 'function') continue;
      let buffer = '';
      stream.on?.('data', (chunk) => {
        buffer += chunk.toString();
        const pieces = buffer.split(/\r?\n|\r/);
        buffer = pieces.pop() ?? '';
        for (const piece of pieces) {
          if (piece.trim()) handleLine(piece);
        }
        if (buffer.length > MAX_PROVIDER_LINE_BUFFER) {
          handleLine(buffer.slice(0, MAX_PROVIDER_LINE_BUFFER));
          buffer = '';
        }
      });
      flushReaders.push(() => {
        if (buffer.trim()) handleLine(buffer);
        buffer = '';
      });
    }

    let spawnError = null;
    let handled = false;
    const finish = (code, signal) => {
      if (handled) return;
      handled = true;
      for (const flush of flushReaders) flush();
      this._onChildFinished(runId, child, { code, signal, error: spawnError });
    };
    child.once('error', (error) => {
      spawnError = error;
      finish(null, null);
    });
    child.once('close', (code, signal) => finish(code, signal));

    this._startTimer = setTimeout(() => {
      if (!this._isCurrent(runId) || this._child !== child || this._state.status === 'online') return;
      this._startTimer = null;
      const seconds = Math.round(this._startTimeoutMs / 1000);
      this._appendLog(`等待公网地址超时（${seconds} 秒）。`);
      this._failNow(
        runId,
        new AppError(
          'START_TIMEOUT',
          `等待公网地址超时（${seconds} 秒）。${providerSpecificHint(config.provider)}`,
          { status: 504 },
        ),
        child,
      );
    }, this._startTimeoutMs);
  }

  _onOutputLine(runId, child, rawLine) {
    if (!this._isCurrent(runId) || this._child !== child) return;
    const provider = this._config?.provider;
    if (!provider) return;
    this._appendLog(rawLine);
    const clean = sanitizeLogLine(rawLine, this._secret ? [this._secret] : []);
    if (clean) {
      this._providerLines.push(clean);
      if (this._providerLines.length > 12) this._providerLines.shift();
    }
    if (provider === 'natapp') {
      const failure = natappFailureFromLine(rawLine);
      if (failure) {
        this._failNow(runId, new AppError(failure.code, failure.message, { status: 502 }), child);
        return;
      }
      const reconnecting = natappReconnectingFromLine(rawLine);
      if (reconnecting && ['starting', 'online', 'reconnecting'].includes(this._state.status)) {
        // NATAPP retries transient disconnects inside its own process. Reflect
        // that outage immediately instead of advertising a stale public URL.
        this._state.status = 'reconnecting';
        this._state.publicUrl = null;
        this._state.onlineAt = null;
        this._state.error = {
          code: 'RECONNECTING',
          message: `NATAPP 客户端正在自动重连${reconnecting.retry === null ? '' : `（第 ${reconnecting.retry} 次）`}…`,
        };
        this._appendLog('NATAPP 连接中断，正在等待官方客户端恢复连接…');
        return;
      }
    }
    if (this._state.status !== 'starting' && this._state.status !== 'reconnecting') return;
    let url = null;
    try {
      url = onlineUrlFromLine(provider, rawLine, this._config?.publicUrl);
    } catch {
      url = null;
    }
    if (!url) return;
    this._clearStartTimer();
    this._state.status = 'online';
    this._state.publicUrl = url;
    this._state.onlineAt = this._now();
    this._state.error = null;
    this._appendLog(`公网入口已就绪：${url}`);
  }

  _clearStartTimer() {
    if (this._startTimer) clearTimeout(this._startTimer);
    this._startTimer = null;
  }

  _describeExit({ code, signal, error }) {
    if (error) {
      const reason = typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'spawn-error';
      return `（${reason}）`;
    }
    if (signal) return `（信号 ${signal}）`;
    if (Number.isInteger(code)) return `（退出码 ${code}）`;
    return '';
  }

  _onChildFinished(runId, child, details) {
    if (!this._isCurrent(runId) || this._child !== child) return;
    this._child = null;
    this._clearStartTimer();
    void this._disposeRuntimeConfig();
    const { code, signal, error } = details;
    const suffix = this._describeExit(details);
    if (this._state.status === 'online' || this._state.status === 'reconnecting') {
      this._appendLog(`隧道客户端已退出${suffix}。`);
      const errorObject = new AppError('PROVIDER_EXITED', `隧道客户端意外退出${suffix}。`, { status: 502 });
      this._scheduleRetryOrFail(runId, errorObject);
      return;
    }
    if (this._state.status === 'starting') {
      const hint = (this._providerLines ?? []).slice().reverse().find((line) => {
        return line.trim() && !/^\s*(?:INF|DBG|TRC)\b/i.test(line);
      });
      const cleanHint = hint ? sanitizeLogLine(hint, this._secret ? [this._secret] : []) : '';
      const trimmedHint = cleanHint.length > 180 ? `${cleanHint.slice(0, 177)}…` : cleanHint;
      const description = error
        ? `无法启动隧道客户端${suffix}`
        : `隧道客户端在建立连接前退出${suffix}`;
      const nextStep = trimmedHint ? `客户端提示：${trimmedHint}` : providerSpecificHint(this._config?.provider);
      this._failNow(
        runId,
        new AppError('PROVIDER_EXITED', `${description}。${nextStep}`, { status: 502 }),
      );
    }
  }

  _scheduleRetryOrFail(runId, error) {
    if (!this._isCurrent(runId)) return;
    this._clearTimers();
    const maxRestarts = this._retryDelaysMs.length;
    if (this._restartCount >= maxRestarts) {
      const detail = error instanceof AppError ? ` ${error.message}` : '';
      this._failNow(
        runId,
        new AppError(
          'RECONNECT_EXHAUSTED',
          `隧道连接中断，已自动重连 ${this._restartCount} 次仍未恢复。${detail}${providerSpecificHint(this._config?.provider)}`,
          { status: 502 },
        ),
      );
      return;
    }
    const retryDelay = Math.max(0, this._retryDelaysMs[this._restartCount]);
    this._restartCount += 1;
    this._state.status = 'reconnecting';
    this._state.publicUrl = null;
    this._state.onlineAt = null;
    this._state.restarts = this._restartCount;
    this._state.error = {
      code: 'RECONNECTING',
      message: `连接中断，正在进行第 ${this._restartCount}/${maxRestarts} 次自动重连…`,
    };
    this._appendLog(
      `将在 ${Math.max(1, Math.round(retryDelay / 1000))} 秒后自动重连（${this._restartCount}/${maxRestarts}）…`,
    );
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null;
      if (!this._isCurrent(runId) || this._state.status !== 'reconnecting') return;
      this._appendLog('正在重新建立隧道…');
      void this._attempt(runId);
    }, retryDelay);
  }

  _failNow(runId, error, child = this._child) {
    if (!this._isCurrent(runId)) return;
    this._clearTimers();
    if (this._child === child) this._child = null;
    const safeError = error instanceof AppError
      ? error
      : new AppError('INTERNAL_ERROR', publicError(error).message, { status: 500 });
    this._state.status = 'error';
    this._state.publicUrl = null;
    this._state.onlineAt = null;
    this._state.error = { code: safeError.code, message: safeError.message };
    this._appendLog(`未建立连接：${safeError.message}`);
    this._config = null;
    this._secret = null;
    this._providerLines = [];
    void this._disposeRuntimeConfig();
    if (child && child.exitCode === null && child.signalCode === null) {
      this._failureCleanup = Promise.resolve()
        .then(() => this._terminateImpl(child, { timeoutMs: this._killTimeoutMs }))
        .catch(() => {})
        .then(() => delay(0));
    }
  }
}

export { ACTIVE_STATES };
