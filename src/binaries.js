import fs from 'node:fs';
import path from 'node:path';

function envValue(env, name) {
  if (env[name] !== undefined) return env[name];
  if (process.platform === 'win32') {
    const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
    return key ? env[key] : undefined;
  }
  return undefined;
}

function isExecutable(file, platform) {
  try {
    fs.accessSync(file, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

export function executableNames(base, platform = process.platform, env = process.env) {
  if (platform !== 'win32') return [base];
  const extensions = String(envValue(env, 'PATHEXT') ?? '.EXE;.CMD;.BAT;.COM')
    .split(';')
    .map((ext) => ext.trim().toLowerCase())
    .filter(Boolean);
  return [...new Set(['.exe', ...extensions])].map((ext) => `${base}${ext}`);
}

/** Locate a command on PATH without invoking a shell. Returns an absolute path or null. */
export function locateOnPath(base, { env = process.env, platform = process.platform } = {}) {
  const entries = String(envValue(env, 'PATH') ?? '')
    // PATH describes the host filesystem we are inspecting, so its native delimiter applies.
    .split(path.delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
  for (const entry of entries) {
    for (const name of executableNames(base, platform, env)) {
      const candidate = path.resolve(entry, name);
      if (isExecutable(candidate, platform)) return candidate;
    }
  }
  return null;
}

export function managedBinaryPath(dataDir, platform = process.platform, base = 'cloudflared') {
  return path.join(dataDir, 'bin', platform === 'win32' ? `${base}.exe` : base);
}

function overridePath(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Resolution order: explicit override → managed download → PATH → common install locations. */
export function locateCloudflared({
  dataDir,
  env = process.env,
  platform = process.platform,
} = {}) {
  const override = overridePath(envValue(env, 'LOCAL2OPEN_CLOUDFLARED'));
  if (override) return override;
  if (dataDir) {
    const managed = managedBinaryPath(dataDir, platform);
    if (isExecutable(managed, platform)) return managed;
  }
  const onPath = locateOnPath('cloudflared', { env, platform });
  if (onPath) return onPath;

  const roots = [];
  if (platform === 'win32') {
    const programFiles = envValue(env, 'ProgramFiles') ?? 'C:\\Program Files';
    const programFilesX86 = envValue(env, 'ProgramFiles(x86)') ?? 'C:\\Program Files (x86)';
    roots.push(
      path.join(programFiles, 'cloudflared', 'cloudflared.exe'),
      path.join(programFilesX86, 'cloudflared', 'cloudflared.exe'),
      path.join(envValue(env, 'LOCALAPPDATA') ?? '', 'cloudflared', 'cloudflared.exe'),
    );
  } else if (platform === 'darwin') {
    roots.push('/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared');
  } else {
    roots.push('/usr/bin/cloudflared', '/usr/local/bin/cloudflared', '/snap/bin/cloudflared');
  }
  return roots.find((candidate) => candidate && isExecutable(candidate, platform)) ?? null;
}

/** Tailscale is never downloaded for the user: its daemon requires an interactive login. */
export function findTailscale({
  env = process.env,
  platform = process.platform,
} = {}) {
  const override = overridePath(envValue(env, 'LOCAL2OPEN_TAILSCALE'));
  if (override) return override;
  const onPath = locateOnPath('tailscale', { env, platform });
  if (onPath) return onPath;
  const candidates = [];
  if (platform === 'win32') {
    const programFiles = envValue(env, 'ProgramFiles') ?? 'C:\\Program Files';
    const programFilesX86 = envValue(env, 'ProgramFiles(x86)') ?? 'C:\\Program Files (x86)';
    candidates.push(
      path.join(programFiles, 'Tailscale', 'tailscale.exe'),
      path.join(programFilesX86, 'Tailscale', 'tailscale.exe'),
    );
  } else if (platform === 'darwin') {
    candidates.push(
      '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
      '/usr/local/bin/tailscale',
      '/opt/homebrew/bin/tailscale',
    );
  } else {
    candidates.push('/usr/bin/tailscale', '/usr/local/bin/tailscale', '/usr/sbin/tailscale');
  }
  return candidates.find((candidate) => isExecutable(candidate, platform)) ?? null;
}

/**
 * Locate a user-installed cpolar client. The managed download lives beside
 * cloudflared, but overriding LOCAL2OPEN_CPOLAR always takes precedence.
 */
export function locateCpolar({
  dataDir,
  env = process.env,
  platform = process.platform,
} = {}) {
  const override = overridePath(envValue(env, 'LOCAL2OPEN_CPOLAR'));
  if (override) return override;
  if (dataDir) {
    const managed = managedBinaryPath(dataDir, platform, 'cpolar');
    if (isExecutable(managed, platform)) return managed;
  }
  const onPath = locateOnPath('cpolar', { env, platform });
  if (onPath) return onPath;

  const candidates = [];
  if (platform === 'win32') {
    const programFiles = envValue(env, 'ProgramFiles') ?? 'C:\\Program Files';
    const programFilesX86 = envValue(env, 'ProgramFiles(x86)') ?? 'C:\\Program Files (x86)';
    candidates.push(
      path.join(programFiles, 'cpolar', 'cpolar.exe'),
      path.join(programFilesX86, 'cpolar', 'cpolar.exe'),
      path.join(envValue(env, 'LOCALAPPDATA') ?? '', 'cpolar', 'cpolar.exe'),
    );
  } else if (platform === 'darwin') {
    candidates.push('/usr/local/bin/cpolar', '/opt/homebrew/bin/cpolar');
  } else {
    candidates.push('/usr/bin/cpolar', '/usr/local/bin/cpolar', '/opt/cpolar/cpolar');
  }
  return candidates.find((candidate) => candidate && isExecutable(candidate, platform)) ?? null;
}

/**
 * Locate a NATAPP client installed manually by the user. Check our managed
 * binary directory, LOCAL2OPEN_NATAPP, PATH, and common official extraction
 * locations such as ~/natapp. Never downloads or runs an installer here.
 */
export function locateNatapp({
  dataDir,
  env = process.env,
  platform = process.platform,
} = {}) {
  const override = overridePath(envValue(env, 'LOCAL2OPEN_NATAPP'));
  if (override) return override;
  if (dataDir) {
    const managed = managedBinaryPath(dataDir, platform, 'natapp');
    if (isExecutable(managed, platform)) return managed;
  }
  const onPath = locateOnPath('natapp', { env, platform });
  if (onPath) return onPath;

  const home = envValue(env, 'HOME') || envValue(env, 'USERPROFILE') || '';
  const candidates = [];
  if (platform === 'win32') {
    const programFiles = envValue(env, 'ProgramFiles') ?? 'C:\\Program Files';
    const programFilesX86 = envValue(env, 'ProgramFiles(x86)') ?? 'C:\\Program Files (x86)';
    candidates.push(
      home ? path.join(home, 'natapp', 'natapp.exe') : '',
      path.join(programFiles, 'natapp', 'natapp.exe'),
      path.join(programFilesX86, 'natapp', 'natapp.exe'),
      path.join(envValue(env, 'LOCALAPPDATA') ?? '', 'natapp', 'natapp.exe'),
    );
  } else {
    candidates.push(
      home ? path.join(home, 'natapp', 'natapp') : '',
      '/usr/local/bin/natapp',
      '/usr/bin/natapp',
    );
  }
  return candidates.find((candidate) => candidate && isExecutable(candidate, platform)) ?? null;
}
