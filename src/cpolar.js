import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import * as zlib from 'node:zlib';

import { locateCpolar, managedBinaryPath } from './binaries.js';
import { installVerifiedBinary } from './cloudflared.js';
import { AppError } from './errors.js';

// A pinned, tested official portable build avoids scraping the download page on every launch.
export const CPOLAR_VERSION = '3.3.12';
export const CPOLAR_RELEASE_BASE = 'https://www.cpolar.com/static/downloads/releases';
const MAX_EXTRACTED_BYTES = 256 * 1024 * 1024;

const defaultDelay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const inflateRawAsync = promisify(zlib.inflateRaw);
const cancelled = () => new AppError('PREPARATION_CANCELLED', '已取消客户端准备。', { status: 499 });

function formatMegabytes(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function cpolarReleaseAssetFor(platform = process.platform, arch = process.arch) {
  const normalizedArch = { x64: 'amd64', arm64: 'arm64', ia32: '386', arm: 'arm' }[arch] ?? arch;
  const os = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[platform];
  const supported = os && (
    (platform === 'win32' && ['amd64', '386'].includes(normalizedArch)) ||
    (platform === 'darwin' && ['amd64', 'arm64'].includes(normalizedArch)) ||
    (platform === 'linux' && ['amd64', '386', 'arm64', 'arm'].includes(normalizedArch))
  );
  if (!supported) {
    throw new AppError(
      'UNSUPPORTED_PLATFORM',
      `暂不支持自动下载 ${platform}/${arch} 的 cpolar。请手动安装后设置 LOCAL2OPEN_CPOLAR 指向可执行文件。`,
      { status: 501 },
    );
  }
  return { asset: `cpolar-stable-${os}-${normalizedArch}.zip`, version: CPOLAR_VERSION };
}

export function cpolarDownloadUrl(platform = process.platform, arch = process.arch) {
  const { asset, version } = cpolarReleaseAssetFor(platform, arch);
  return `${CPOLAR_RELEASE_BASE}/${version}/${asset}`;
}

/**
 * Prefer Node's native CRC-32 (available on supported Node 22 builds) so
 * checksumming stays off the purely interpreted hot path. On older 22.x
 * builds, yield between chunks so a large ZIP cannot freeze the console.
 */
async function crc32Async(buffer) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buffer) >>> 0;
  let crc = 0xffffffff;
  for (let start = 0; start < buffer.length; start += 65536) {
    const end = Math.min(buffer.length, start + 65536);
    for (let index = start; index < end; index += 1) {
      crc ^= buffer[index];
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Read one regular file out of an untrusted zip archive without extracting
 * sibling entries or trusting their paths. Only stored/deflated entries are accepted.
 */
export async function extractZipEntry(buffer, expectedName) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw new Error('zip is too small');
  let eocd = -1;
  const earliest = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= earliest; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50 && offset + 22 + buffer.readUInt16LE(offset + 20) === buffer.length) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip end record not found');
  if (buffer.readUInt16LE(eocd + 4) !== 0 || buffer.readUInt16LE(eocd + 6) !== 0) throw new Error('multi-disk zip is not supported');
  const entries = buffer.readUInt16LE(eocd + 10);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);
  if (entries === 0xffff || directoryOffset === 0xffffffff || entries > 10000) throw new Error('zip64 is not supported');
  if (directoryOffset >= buffer.length) throw new Error('zip directory is out of bounds');

  let cursor = directoryOffset;
  for (let index = 0; index < entries; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error('invalid zip directory entry');
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const checksum = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > buffer.length) throw new Error('truncated zip directory entry');
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength).replace(/\\/g, '/');
    cursor = next;
    if (path.posix.basename(name).toLowerCase() !== expectedName.toLowerCase()) continue;
    if ((flags & 1) !== 0) throw new Error('encrypted zip entries are not supported');
    if (method !== 0 && method !== 8) throw new Error('unsupported zip compression method');
    if (uncompressedSize > MAX_EXTRACTED_BYTES) throw new Error('zip entry is too large');
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('invalid zip local header');
    const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
    if (dataStart + compressedSize > buffer.length) throw new Error('truncated zip entry');
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    const output = method === 0
      ? Buffer.from(compressed)
      : await inflateRawAsync(compressed, { maxOutputLength: MAX_EXTRACTED_BYTES });
    if (output.length !== uncompressedSize) throw new Error('zip entry size mismatch');
    if (await crc32Async(output) !== checksum) throw new Error('zip entry checksum mismatch');
    return output;
  }
  throw new Error('cpolar executable not found in zip');
}

/** Extract just the cpolar executable from its official release archive. */
export async function extractCpolarArchive(archivePath, destination, { platform = process.platform } = {}) {
  const executable = platform === 'win32' ? 'cpolar.exe' : 'cpolar';
  const archive = await fs.readFile(archivePath);
  let bytes;
  try {
    bytes = await extractZipEntry(archive, executable);
  } catch (error) {
    throw new AppError(
      'DOWNLOAD_FAILED',
      `cpolar 压缩包校验或解压失败。请重试或手动安装（${error.message}）。`,
      { status: 502, cause: error },
    );
  }
  const target = path.join(destination, executable);
  await fs.writeFile(target, bytes, { mode: 0o700, flag: 'wx' });
  return target;
}

export async function verifyCpolarBinary(binaryPath, { spawnImpl = spawn, timeoutMs = 15000, signal } = {}) {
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
      child = spawnImpl(binaryPath, ['version'], {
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
    child.once('close', (code) => finish(code === 0 && /cpolar/i.test(output)));
  });
}

/**
 * Return a usable cpolar path, downloading the official portable ZIP on first use.
 * The archive is checksum-checked while extracting and the executable must pass `cpolar version`.
 */
export async function ensureCpolar({
  dataDir,
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  fetchImpl = fetch,
  verifyBinary = verifyCpolarBinary,
  extractArchive = extractCpolarArchive,
  renameImpl = fs.rename,
  retryDelaysMs = [150, 350, 700, 1200, 2000, 3000],
  delayImpl = defaultDelay,
  onProgress = () => {},
  timeoutMs = 180000,
  signal,
} = {}) {
  if (signal?.aborted) throw cancelled();
  const existing = locateCpolar({ dataDir, env, platform });
  if (existing) return existing;

  const { asset } = cpolarReleaseAssetFor(platform, arch);
  const destination = managedBinaryPath(dataDir, platform, 'cpolar');
  const binDir = path.dirname(destination);
  const nonce = randomUUID();
  const downloadPath = path.join(binDir, `.cpolar-download-${process.pid}-${nonce}.zip`);
  const extractDir = path.join(binDir, `.cpolar-extract-${process.pid}-${nonce}`);
  const url = `${CPOLAR_RELEASE_BASE}/${CPOLAR_VERSION}/${asset}`;

  await fs.mkdir(binDir, { recursive: true, mode: 0o700 });
  onProgress(`首次使用正在从 cpolar 官方下载客户端（v${CPOLAR_VERSION}）…`);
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
        throw new AppError('DOWNLOAD_TIMEOUT', '下载 cpolar 超时。请检查网络后重试。', { status: 502 });
      }
      throw new AppError('DOWNLOAD_FAILED', '无法连接 cpolar 官网下载客户端。请检查网络后重试，或设置 LOCAL2OPEN_CPOLAR 使用手动安装的客户端。', { status: 502 });
    }
    if (!response.ok || !response.body) {
      throw new AppError('DOWNLOAD_FAILED', `下载 cpolar 失败（HTTP ${response.status}）。请稍后重试或手动安装。`, { status: 502 });
    }
    try {
      const totalBytes = Number(response.headers?.get?.('content-length')) || 0;
      let receivedBytes = 0;
      let reportedBytes = 0;
      let lastReportAt = Date.now();
      const report = (text) => {
        try { onProgress(text); } catch { /* progress is best effort */ }
      };
      const progress = new Transform({
        transform(chunk, _encoding, callback) {
          receivedBytes += chunk.length;
          const now = Date.now();
          if (receivedBytes - reportedBytes >= 1024 * 1024 || now - lastReportAt >= 2500) {
            reportedBytes = receivedBytes;
            lastReportAt = now;
            const total = totalBytes ? ` / ${formatMegabytes(totalBytes)}` : '';
            report(`正在下载 cpolar… ${formatMegabytes(receivedBytes)}${total}`);
          }
          callback(null, chunk);
        },
        flush(callback) {
          if (receivedBytes > 0) {
            const total = totalBytes ? ` / ${formatMegabytes(totalBytes)}` : '';
            report(`cpolar 下载完成（${formatMegabytes(receivedBytes)}${total}），正在校验…`);
          }
          callback();
        },
      });
      await pipeline(Readable.fromWeb(response.body), progress, createWriteStream(downloadPath, { mode: 0o600 }), { signal: requestSignal });
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (signal?.aborted) throw cancelled();
      if (timeoutSignal.aborted || error?.name === 'TimeoutError') {
        throw new AppError('DOWNLOAD_TIMEOUT', '下载 cpolar 超时。请检查网络后重试。', { status: 502 });
      }
      throw new AppError('DOWNLOAD_FAILED', '下载 cpolar 时连接中断。请检查网络后重试。', { status: 502 });
    }

    if (signal?.aborted) throw cancelled();
    let candidatePath = downloadPath;
    if (asset.endsWith('.zip')) {
      await fs.mkdir(extractDir, { recursive: true, mode: 0o700 });
      candidatePath = await extractArchive(downloadPath, extractDir, { platform, signal });
    }
    if (signal?.aborted) throw cancelled();
    await fs.chmod(candidatePath, 0o755);
    let verified = false;
    try {
      verified = await verifyBinary(candidatePath, { signal });
    } catch {
      verified = false;
    }
    if (signal?.aborted) throw cancelled();
    if (!verified) {
      throw new AppError('BINARY_INVALID', '下载的 cpolar 未通过版本检查，已清理临时文件。请重试或设置 LOCAL2OPEN_CPOLAR 手动安装。', { status: 502 });
    }
    await installVerifiedBinary(candidatePath, destination, {
      renameImpl,
      retryDelaysMs,
      delayImpl,
      label: 'cpolar',
      manualEnv: 'LOCAL2OPEN_CPOLAR',
      signal,
    });
    if (signal?.aborted) throw cancelled();
    onProgress('cpolar 已就绪。');
    return destination;
  } finally {
    await fs.rm(downloadPath, { force: true }).catch(() => {});
    await fs.rm(extractDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Build cpolar's minimal YAML configuration. Values are JSON-quoted strings,
 * which are valid YAML scalars and cannot inject extra keys or lines.
 */
export function serializeCpolarConfig({ target, tunnelToken }) {
  if (typeof target !== 'string' || !/^https?:\/\/[^\s"\\]+$/.test(target)) throw new TypeError('target must be a normalized local URL');
  if (typeof tunnelToken !== 'string' || !tunnelToken || /[\s"\\]/.test(tunnelToken)) throw new TypeError('tunnelToken must be a non-empty token');
  return [
    `authtoken: ${JSON.stringify(tunnelToken)}`,
    'region: cn',
    'log: stdout',
    'log_level: info',
    'console_ui: false',
    // Port 0 asks the OS for a free inspector port, avoiding another cpolar's port 4040.
    'web_addr: 127.0.0.1:0',
    'tunnels:',
    '  local2open:',
    '    proto: http',
    `    addr: ${JSON.stringify(target)}`,
    '    inspect: false',
    '',
  ].join('\n');
}

/** Write a private, one-run configuration file; cpolar itself requires a file for authtoken. */
export async function writeCpolarConfig({ dataDir, config }) {
  const runtimeDir = path.join(dataDir, 'runtime');
  await fs.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
  const configPath = path.join(runtimeDir, `cpolar-${process.pid}-${randomUUID()}.yml`);
  await fs.writeFile(configPath, serializeCpolarConfig(config), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  return configPath;
}
