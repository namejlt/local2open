import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { managedBinaryPath, locateCloudflared } from './binaries.js';
import { AppError } from './errors.js';

const RELEASE_BASE = 'https://github.com/cloudflare/cloudflared/releases/latest/download';
const RETRIABLE_INSTALL_CODES = new Set(['EBUSY', 'EACCES', 'EPERM']);

const defaultDelay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const cancelled = () => new AppError('PREPARATION_CANCELLED', '已取消客户端准备。', { status: 499 });

function formatMegabytes(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Windows antivirus scanners may briefly hold a freshly written executable.
 * Retry only transient sharing violations; real filesystem errors stay visible.
 */
export async function installVerifiedBinary(from, to, {
  renameImpl,
  retryDelaysMs,
  delayImpl,
  label = 'cloudflared',
  manualEnv = 'LOCAL2OPEN_CLOUDFLARED',
  signal,
}) {
  let lastError;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    if (signal?.aborted) throw cancelled();
    try {
      await renameImpl(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (!RETRIABLE_INSTALL_CODES.has(error?.code) || attempt === retryDelaysMs.length) break;
      await delayImpl(retryDelaysMs[attempt]);
    }
  }
  // Another console may have finished the same first-run download concurrently.
  try {
    await fs.access(to);
    return;
  } catch {
    // No usable binary exists yet: explain the install failure instead of blaming the network.
  }
  const code = lastError?.code && /^[A-Z0-9_]+$/.test(lastError.code) ? `（${lastError.code}）` : '';
  throw new AppError(
    'BINARY_INSTALL_FAILED',
    `${label} 已下载，但无法安装到本地目录${code}。请稍候重试；若仍失败，请暂时关闭正在扫描或占用该文件的程序，或设置 ${manualEnv} 使用手动安装的客户端。`,
    { status: 500, cause: lastError },
  );
}

/**
 * Asset names published by cloudflared. Windows and Linux ship raw executables;
 * macOS is distributed as a gzip-compressed tar archive containing "cloudflared".
 */
export function releaseAssetFor(platform = process.platform, arch = process.arch) {
  const normalizedArch = { x64: 'amd64', arm64: 'arm64', ia32: '386', arm: 'arm' }[arch] ?? arch;
  if (platform === 'win32' && ['amd64', '386'].includes(normalizedArch)) {
    return { asset: `cloudflared-windows-${normalizedArch}.exe`, archive: false };
  }
  if (platform === 'linux' && ['amd64', 'arm64', '386', 'arm'].includes(normalizedArch)) {
    return { asset: `cloudflared-linux-${normalizedArch}`, archive: false };
  }
  if (platform === 'darwin' && ['amd64', 'arm64'].includes(normalizedArch)) {
    return { asset: `cloudflared-darwin-${normalizedArch}.tgz`, archive: true };
  }
  throw new AppError(
    'UNSUPPORTED_PLATFORM',
    `暂不支持自动下载 ${platform}/${arch} 的 cloudflared。请手动安装后设置 LOCAL2OPEN_CLOUDFLARED 指向可执行文件。`,
    { status: 501 },
  );
}

export function releaseDownloadUrl(platform = process.platform, arch = process.arch) {
  return `${RELEASE_BASE}/${releaseAssetFor(platform, arch).asset}`;
}

export async function verifyCloudflaredBinary(binaryPath, { spawnImpl = spawn, timeoutMs = 15000, signal } = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    let output = '';
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(ok);
    };
    let child;
    let onAbort = () => {};
    try {
      child = spawnImpl(binaryPath, ['--version'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: timeoutMs,
      });
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish(false);
    }, timeoutMs);
    timer.unref?.();
    onAbort = () => {
      try { child.kill(); } catch { /* already gone */ }
      finish(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const capture = (chunk) => {
      if (output.length < 4096) output += String(chunk);
    };
    child.stdout?.on('data', capture);
    child.stderr?.on('data', capture);
    child.once('error', () => finish(false));
    child.once('close', (code) => finish(code === 0 && /cloudflared/i.test(output)));
  });
}

async function extractTarball(archivePath, destination, { spawnImpl = spawn, signal } = {}) {
  await new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelled());
      return;
    }
    let stderr = '';
    let child;
    try {
      child = spawnImpl('tar', ['-xzf', archivePath, '-C', destination, 'cloudflared'], {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    } catch (error) {
      reject(error);
      return;
    }
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 2048) stderr += String(chunk);
    });
    const onAbort = () => {
      try { child.kill(); } catch { /* already gone */ }
      reject(cancelled());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.once('error', reject);
    child.once('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (code === 0) resolve();
      else reject(new Error(`tar exited with ${code}: ${stderr.slice(0, 300)}`));
    });
  });
}

/**
 * Return a usable cloudflared path, downloading the official binary on first use.
 * Nothing is executed until the downloaded artifact passes a real --version check.
 */
export async function ensureCloudflared({
  dataDir,
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  fetchImpl = fetch,
  verifyBinary = verifyCloudflaredBinary,
  extractArchive = extractTarball,
  renameImpl = fs.rename,
  retryDelaysMs = [150, 350, 700, 1200, 2000, 3000],
  delayImpl = defaultDelay,
  onProgress = () => {},
  timeoutMs = 180000,
  signal,
} = {}) {
  if (signal?.aborted) throw cancelled();
  const existing = locateCloudflared({ dataDir, env, platform });
  if (existing) return existing;

  const { asset, archive } = releaseAssetFor(platform, arch);
  const destination = managedBinaryPath(dataDir, platform);
  const binDir = path.dirname(destination);
  const nonce = randomUUID();
  const downloadPath = path.join(binDir, `.download-${process.pid}-${nonce}${platform === 'win32' ? '.exe' : archive ? '.tgz' : ''}`);
  const extractDir = path.join(binDir, `.extract-${process.pid}-${nonce}`);
  const url = `${RELEASE_BASE}/${asset}`;

  await fs.mkdir(binDir, { recursive: true, mode: 0o700 });
  onProgress('首次使用正在从 Cloudflare 官方 GitHub Release 下载 cloudflared…');
  try {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    let response;
    try {
      response = await fetchImpl(url, {
        redirect: 'follow',
        headers: { 'User-Agent': 'Local2Open/1.0 (+https://github.com/namejlt/local2open)' },
        signal: requestSignal,
      });
    } catch (error) {
      if (signal?.aborted) throw cancelled();
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new AppError('DOWNLOAD_TIMEOUT', '下载 cloudflared 超时。请检查网络或代理后重试。', { status: 502 });
      }
      throw new AppError('DOWNLOAD_FAILED', '无法连接 GitHub 下载 cloudflared。请检查网络或代理后重试。', { status: 502 });
    }
    if (!response.ok || !response.body) {
      throw new AppError('DOWNLOAD_FAILED', `下载 cloudflared 失败（HTTP ${response.status}）。请稍后重试或手动安装。`, { status: 502 });
    }
    try {
      const totalBytes = Number(response.headers?.get?.('content-length')) || 0;
      let receivedBytes = 0;
      let reportedBytes = 0;
      let lastReportAt = Date.now();
      const report = (text) => {
        // A diagnostic callback must never be able to abort the transfer itself.
        try { onProgress(text); } catch { /* progress is best effort */ }
      };
      const progress = new Transform({
        transform(chunk, _encoding, callback) {
          receivedBytes += chunk.length;
          const now = Date.now();
          if (receivedBytes - reportedBytes >= 4 * 1024 * 1024 || now - lastReportAt >= 2500) {
            reportedBytes = receivedBytes;
            lastReportAt = now;
            const total = totalBytes ? ` / ${formatMegabytes(totalBytes)}` : '';
            report(`正在下载 cloudflared… ${formatMegabytes(receivedBytes)}${total}`);
          }
          callback(null, chunk);
        },
        flush(callback) {
          if (receivedBytes > 0) {
            const total = totalBytes ? ` / ${formatMegabytes(totalBytes)}` : '';
            report(`cloudflared 下载完成（${formatMegabytes(receivedBytes)}${total}），正在校验…`);
          }
          callback();
        },
      });
      await pipeline(Readable.fromWeb(response.body), progress, createWriteStream(downloadPath, { mode: 0o700 }), { signal: requestSignal });
    } catch (error) {
      if (signal?.aborted) throw cancelled();
      if (timeoutSignal.aborted || error?.name === 'TimeoutError') {
        throw new AppError('DOWNLOAD_TIMEOUT', '下载 cloudflared 超时。请检查网络或代理后重试。', { status: 502 });
      }
      throw new AppError('DOWNLOAD_FAILED', '下载 cloudflared 时连接中断。请检查网络后重试。', { status: 502 });
    }

    if (signal?.aborted) throw cancelled();
    let candidatePath = downloadPath;
    if (archive) {
      await fs.mkdir(extractDir, { recursive: true, mode: 0o700 });
      try {
        await extractArchive(downloadPath, extractDir, { signal });
      } catch (error) {
        if (signal?.aborted || error?.code === 'PREPARATION_CANCELLED') throw cancelled();
        throw new AppError('DOWNLOAD_FAILED', 'cloudflared 压缩包解压失败。请重试或手动安装。', { status: 502 });
      }
      candidatePath = path.join(extractDir, 'cloudflared');
    }
    if (signal?.aborted) throw cancelled();
    await fs.chmod(candidatePath, 0o755);
    const verified = await verifyBinary(candidatePath, { signal });
    if (signal?.aborted) throw cancelled();
    if (!verified) {
        throw new AppError('BINARY_INVALID', '下载的 cloudflared 未通过版本检查，已清理临时文件。请重试或手动安装。', { status: 502 });
    }
    await installVerifiedBinary(candidatePath, destination, { renameImpl, retryDelaysMs, delayImpl, signal });
    if (signal?.aborted) throw cancelled();
    onProgress('cloudflared 已就绪。');
    return destination;
  } finally {
    await fs.rm(downloadPath, { force: true }).catch(() => {});
    await fs.rm(extractDir, { recursive: true, force: true }).catch(() => {});
  }
}
