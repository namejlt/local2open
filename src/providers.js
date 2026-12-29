export const PROVIDERS = Object.freeze({
  quick: Object.freeze({
    id: 'quick',
    label: 'Cloudflare 快速隧道',
    lifetime: '临时',
    cost: '免费 · 免账号',
    summary: '零配置打开，域名每次随机。适合演示、调试与临时分享。',
  }),
  named: Object.freeze({
    id: 'named',
    label: 'Cloudflare 固定隧道',
    lifetime: '长期',
    cost: '免费套餐 · 需自有域名',
    summary: '使用你控制的公网主机名，适合长期运行。需要 Tunnel Token 与 Cloudflare 配置。',
  }),
  tailscale: Object.freeze({
    id: 'tailscale',
    label: 'Tailscale Funnel',
    lifetime: '长期',
    cost: '免费计划 · 需安装登录',
    summary: '固定 *.ts.net 域名，免费计划可用。仅支持 443 / 8443 / 10000 公网端口。',
  }),
  cpolar: Object.freeze({
    id: 'cpolar',
    label: 'cpolar 极点云',
    lifetime: '临时',
    cost: '免费套餐 · 需注册',
    summary: '国内节点，免费随机公网地址。注册登录后复制 Authtoken 即可，地址可能变化。',
  }),
  natapp: Object.freeze({
    id: 'natapp',
    label: 'NATAPP 内网穿透',
    lifetime: '免费试用',
    cost: '国内节点 · 免费 Web 试用需注册',
    summary: '国内节点，官方客户端有免费 Web 试用。注册、实名与当前额度以 NATAPP 官网为准；每条隧道的地址由官网分配。',
  }),
});

// Strip CSI, OSC, and simple two-byte escape sequences before parsing logs.
export function stripAnsi(value) {
  return String(value)
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-_]/g, '');
}

export function buildProviderArgs(config) {
  switch (config.provider) {
    case 'quick': {
      const args = ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', config.target];
      if (config.allowedEmails?.length) {
        args.push('--allowed-mail', config.allowedEmails.join(','));
      }
      return args;
    }
    case 'named':
      // The token is intentionally only present in argv, never in our own logs/state.
      return ['tunnel', '--no-autoupdate', 'run', '--token', config.tunnelToken];
    case 'tailscale':
      // Foreground mode keeps the tunnel under this manager's lifecycle.
      return ['funnel', config.target];
    case 'cpolar':
      if (!config.runtimeConfigPath) throw new Error('cpolar configuration is not prepared');
      // The authtoken stays in a private temporary file; it is never placed in argv or logs.
      return ['start', 'local2open', `-config=${config.runtimeConfigPath}`, '-log=stdout'];
    case 'natapp':
      if (!config.runtimeConfigPath) throw new Error('natapp configuration is not prepared');
      // Official config.ini mode keeps the authtoken out of argv and the child's environment.
      return [`-config=${config.runtimeConfigPath}`];
    default:
      throw new Error(`Unknown tunnel provider: ${config.provider}`);
  }
}

/** Returns the public origin once a provider's log proves it is accepting traffic. */
export function onlineUrlFromLine(provider, rawLine, namedPublicUrl) {
  const line = stripAnsi(rawLine);
  if (provider === 'quick') {
    // A real quick-tunnel endpoint stands alone; a docs URL such as /docs is not an online signal.
    const match = line.match(/https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.trycloudflare\.com(?![/a-z0-9.-])/i);
    return match ? new URL(match[0]).origin : null;
  }
  if (provider === 'named') {
    return /\bRegistered tunnel connection\b/i.test(line) ? namedPublicUrl : null;
  }
  if (provider === 'tailscale') {
    const match = line.match(/https:\/\/(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]+\.ts\.net(?![a-z0-9.-])/i);
    return match ? new URL(match[0]).origin : null;
  }
  if (provider === 'cpolar') {
    // Ignore documentation/update hosts: only accept an address on a forwarding/tunnel-established line.
    if (!/(?:\bTunnel established at\b|\bForwarding\b)/i.test(line)) return null;
    const match = line.match(/https:\/\/(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:cpolar\.(?:top|cn|io|com))(?::\d+)?(?![a-z0-9.\-/])/i);
    if (!match) return null;
    const url = new URL(match[0]);
    if (/^(?:www|api|dashboard|docs|status|admin|device-metrics)\./i.test(url.hostname)) return null;
    return url.origin;
  }
  if (provider === 'natapp') {
    const fields = parseNatappStatusLine(line);
    if (!fields || fields.status !== 'online') return null;
    const raw = fields.forwarding;
    if (!raw) return null;
    let url;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    const host = url.hostname.toLowerCase();
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.username || url.password ||
      (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash ||
      !host.includes('.') || host === 'localhost' || host.endsWith('.localhost') ||
      host.endsWith('.local') || /^[0-9.]+$/.test(host) || host.includes(':')
    ) return null;
    return url.origin;
  }
  return null;
}

/**
 * Parse only NATAPP's structured [STAT] status records. Ordinary output is never
 * treated as a status, even if it contains the words "status=online".
 */
export function parseNatappStatusLine(rawLine) {
  const line = stripAnsi(rawLine).trim();
  const match = line.match(/\[STAT\]\s*NATAPP\s+([^\r\n]+)$/i);
  if (!match) return null;
  const fields = {};
  const pattern = /([A-Za-z][A-Za-z0-9_]*)=("(?:\\.|[^"\\])*"|[^\s]+)/g;
  let field;
  while ((field = pattern.exec(match[1])) !== null) {
    let value = field[2];
    if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).replace(/\\(["\\])/g, '$1');
    }
    fields[field[1].toLowerCase()] = value;
  }
  return Object.keys(fields).length ? fields : null;
}

const NATAPP_NETWORK_REASONS = new Set([
  'auth_unreachable', 'disconnected', 'connection_stale', 'smux_handshake_failed', 'server_error',
]);
const NATAPP_TERMINAL_MESSAGES = Object.freeze({
  token_invalid: 'NATAPP Authtoken 无效或不属于这条隧道。请打开 NATAPP「我的隧道」重新复制，并确认已创建 Web 隧道。',
  tunnel_banned: '这条 NATAPP 隧道已被停用或封禁，请登录 NATAPP 后台查看隧道状态或联系官方支持。',
  traffic_exhausted: '这条 NATAPP 隧道的免费流量已用尽。请登录 NATAPP 后台查看额度与续购选项。',
  tunnel_expired: '这条 NATAPP 隧道已到期。请登录 NATAPP 后台查看是否为免费试用到期，并按要求续期或完成实名。',
  account_locked: 'NATAPP 账号已被锁定，请登录 NATAPP 后台或联系官方支持处理。',
  arrears: 'NATAPP 账号存在欠费，请登录 NATAPP 后台查看账单或改用其他路线。',
  trial_ended: 'NATAPP 免费 Web 试用已结束（未实名通常会到期）。请登录 NATAPP 后台完成实名认证或查看套餐，也可以改用其他路线。',
  clienttoken_disabled: '这条 NATAPP 隧道的客户端凭据已被禁用，请登录 NATAPP 后台重新启用或复制新的 Authtoken。',
  auth_rejected: 'NATAPP 拒绝了这条隧道的认证。请确认隧道状态正常，并在「我的隧道」重新复制 Authtoken。',
  ip_blocked: '当前网络出口被 NATAPP 拒绝。请切换网络，或登录 NATAPP 后台确认账号与访问限制。',
  already_registered: '这条 NATAPP 隧道已在别处运行。请先停止旧的 NATAPP 客户端或另一台设备上的同一条隧道，再重新启动。',
  tcp_port_in_use: 'NATAPP 的 TCP 端口已被占用。请登录 NATAPP 后台更换端口，或改用其他路线。',
  udp_port_in_use: 'NATAPP 的 UDP 端口已被占用。请登录 NATAPP 后台更换端口，或改用其他路线。',
  local_unreachable: 'NATAPP 无法连接后台为该隧道配置的本机端口。请把 NATAPP「我的隧道」中的本地端口改成与当前本地服务端口一致，并让服务保持运行。',
});

/**
 * Convert explicit NATAPP business failures into actionable errors. Network
 * failures remain retryable until the manager's own timeout / retry policy.
 */
export function natappFailureFromLine(rawLine) {
  const fields = parseNatappStatusLine(rawLine);
  if (!fields || fields.status !== 'error' && fields.status !== 'offline') return null;
  const reason = String(fields.reason || '').toLowerCase();
  if (!/^[a-z0-9_]+$/.test(reason)) return null;
  const known = Object.hasOwn(NATAPP_TERMINAL_MESSAGES, reason);
  const fatal = fields.fatal === 'true';
  if (!known && !fatal) return null;
  // The client retries routine network errors itself; only a fatal=true record
  // proves it has stopped trying. A fatal network error must not be swallowed.
  if (NATAPP_NETWORK_REASONS.has(reason) && !fatal) return null;
  return {
    code: `NATAPP_${reason.toUpperCase()}`,
    message: known ? NATAPP_TERMINAL_MESSAGES[reason] : `NATAPP 客户端报告了无法继续的错误（${reason}）。请登录 NATAPP 后台查看隧道状态，或改用其他路线。`,
  };
}

/** Return the official client's own retry notice; it retries in-process, not via our restart loop. */
export function natappReconnectingFromLine(rawLine) {
  const fields = parseNatappStatusLine(rawLine);
  if (!fields || fields.status !== 'reconnecting') return null;
  const reason = String(fields.reason || '').toLowerCase();
  return {
    reason: /^[a-z0-9_]+$/.test(reason) ? reason : 'unknown',
    retry: /^\d+$/.test(fields.retry ?? '') ? Number(fields.retry) : null,
  };
}

/** Redact credentials from arbitrary provider output and error text. */
export function sanitizeLogLine(value, secrets = []) {
  let line = stripAnsi(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) line = line.split(secret).join('[已隐藏]');
  }
  line = line
    .replace(/([?&]token=)[^&\s"']+/gi, '$1[已隐藏]')
    .replace(/(--token(?:=|\s+))[^\s"']+/gi, '$1[已隐藏]')
    .replace(/("?(?:authtoken|token|TUNNEL_TOKEN)"?\s*[:=]\s*"?)[^\s",}&]+/gi, '$1[已隐藏]')
    .replace(/(-{1,2}authtoken(?:=|\s+))[^\s"']+/gi, '$1[已隐藏]')
    // Some clients log a bare "authtoken VALUE". Require an ASCII credential
    // containing a digit, so ordinary text such as "Authtoken 无效" survives.
    .replace(/(\bauthtoken\s+)(?=[A-Za-z0-9+/=_-]*\d)[A-Za-z0-9+/=_-]{8,}/gi, '$1[已隐藏]');
  return line.trim();
}

/** Strip credentials before surfacing an error line from a failed process. */
export function actionableLogHint(lines, secrets = []) {
  const useful = [...lines].reverse().find((line) => {
    const clean = sanitizeLogLine(line, secrets);
    return clean && !/^\s*(?:INF|DBG|TRC)\b/i.test(clean) && !/^\s*$/.test(clean);
  });
  if (!useful) return '';
  const clean = sanitizeLogLine(useful, secrets);
  return clean.length > 180 ? `${clean.slice(0, 177)}…` : clean;
}
