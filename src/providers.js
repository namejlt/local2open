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
  return null;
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
    .replace(/("?(?:token|TUNNEL_TOKEN)"?\s*[:=]\s*"?)[^\s",}&]+/gi, '$1[已隐藏]');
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
