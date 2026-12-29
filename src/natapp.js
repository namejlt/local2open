import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { locateNatapp } from './binaries.js';
import { AppError } from './errors.js';

export const NATAPP_DOWNLOAD_URL = 'https://natapp.cn/#download';

/** Serialize the tiny official config.ini; the authtoken is an unpolluted alphanumeric scalar. */
export function serializeNatappConfig({ tunnelToken }) {
  if (typeof tunnelToken !== 'string' || !/^[A-Za-z0-9]{16}$/.test(tunnelToken)) {
    throw new TypeError('tunnelToken must be a 16-character NATAPP authtoken');
  }
  return [
    '[default]',
    `authtoken=${tunnelToken}`,
    'log=stdout',
    'loglevel=INFO',
    'http_proxy=',
    '',
  ].join('\n');
}

/** Write a private one-run configuration; the authtoken never enters argv or the environment. */
export async function writeNatappConfig({ dataDir, config }) {
  const runtimeDir = path.join(dataDir, 'runtime');
  await fs.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
  const configPath = path.join(runtimeDir, `natapp-${process.pid}-${randomUUID()}.ini`);
  await fs.writeFile(configPath, serializeNatappConfig(config), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  return configPath;
}

/**
 * Return an already-installed NATAPP executable. We deliberately never fetch
 * or execute NATAPP's token-bound installation script: it is arbitrary remote
 * code, cannot be authenticated as a native binary beforehand, and may contain
 * the authtoken. The user installs the official client explicitly, once.
 */
export async function ensureNatapp({ dataDir, env = process.env, platform = process.platform } = {}) {
  const existing = locateNatapp({ dataDir, env, platform });
  if (existing) return existing;
  throw new AppError(
    'NATAPP_CLIENT_NOT_FOUND',
    `未检测到本地 NATAPP 客户端。请打开 ${NATAPP_DOWNLOAD_URL} 手动下载官方客户端并完成一次登录；如安装在其他位置，请设置 LOCAL2OPEN_NATAPP 指向对应可执行文件。本工具不会自动下载或执行 NATAPP 安装脚本。`,
    { status: 422 },
  );
}
