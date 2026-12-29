import { AppError } from './errors.js';

export const PROVIDER_IDS = Object.freeze(['quick', 'named', 'tailscale', 'cpolar', 'natapp']);
export const MAX_ALLOWED_EMAILS = 20;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const EMAIL_LOCAL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i;
const EMAIL_DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function invalid(code, message) {
  return new AppError(code, message, { status: 400 });
}

/**
 * Accepts a full loopback URL, or the friendly shorthand "3000" / "localhost:3000".
 * Returns a normalized URL origin without trailing whitespace or a path.
 */
export function normalizeTarget(input, { adminPort } = {}) {
  if (typeof input !== 'string' || !input.trim()) {
    throw invalid('TARGET_REQUIRED', '请填写本地服务地址，例如 http://localhost:3000。');
  }
  const raw = input.trim();
  if (raw.length > 2048 || /[\u0000-\u001f\u007f]/.test(raw)) {
    throw invalid('TARGET_INVALID', '地址中包含无效字符，请重新输入。');
  }

  let candidate = raw;
  if (/^\d{1,5}$/.test(raw)) {
    candidate = `http://localhost:${raw}`;
  } else if (/^(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}(?:\/)?$/i.test(raw)) {
    candidate = `http://${raw}`;
  }

  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw invalid('TARGET_INVALID', '地址格式不正确；请填写完整的 http://localhost:端口。');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw invalid('TARGET_SCHEME', '本地地址需要以 http:// 或 https:// 开头。');
  }
  if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    throw invalid('TARGET_NOT_LOCAL', '为保护本机安全，只允许 localhost、127.0.0.1 或 [::1]。');
  }
  if (url.username || url.password) {
    throw invalid('TARGET_CREDENTIALS', '本地地址中请不要包含用户名或密码。');
  }
  if (url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw invalid('TARGET_NOT_ORIGIN', '请只填写服务地址与端口，不要带路径、查询参数或 # 片段。');
  }

  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  if (adminPort !== undefined && Number(adminPort) === port) {
    const hostIsAdminHost = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    if (hostIsAdminHost) {
      throw invalid('TARGET_IS_CONSOLE', '不能把开窗控制台自身作为隧道目标，请填写你的业务服务端口。');
    }
  }
  return `${url.protocol}//${url.host}`;
}

export function normalizeAllowedEmails(value) {
  if (value === undefined || value === null) return [];
  let entries;
  if (typeof value === 'string') {
    entries = value.split(/[\s,;]+/);
  } else if (Array.isArray(value)) {
    entries = value.flatMap((entry) => (typeof entry === 'string' ? entry.split(/[\s,;]+/) : [entry]));
  } else {
    throw invalid('EMAIL_INVALID', '访客邮箱列表格式不正确。');
  }

  const normalized = [];
  for (const entry of entries) {
    if (typeof entry !== 'string') {
      throw invalid('EMAIL_INVALID', '访客邮箱格式不正确，请使用 name@example.com。');
    }
    const email = entry.trim().toLowerCase();
    if (!email) continue;
    const at = email.indexOf('@');
    const local = at > 0 ? email.slice(0, at) : '';
    const domain = at > 0 ? email.slice(at + 1) : '';
    if (
      email.length > 254 ||
      at !== email.lastIndexOf('@') ||
      !(local === '*' || (local.length <= 64 && EMAIL_LOCAL.test(local))) ||
      domain.length > 253 ||
      !EMAIL_DOMAIN.test(domain)
    ) {
      const shown = email.length > 80 ? `${email.slice(0, 77)}…` : email;
      throw invalid('EMAIL_INVALID', `访客邮箱格式不正确：${shown}。可使用 name@example.com 或 *@example.com。`);
    }
    if (!normalized.includes(email)) normalized.push(email);
  }
  if (normalized.length > MAX_ALLOWED_EMAILS) {
    throw invalid('TOO_MANY_EMAILS', `访客邮箱最多填写 ${MAX_ALLOWED_EMAILS} 个。`);
  }
  return normalized;
}

export function validateTunnelToken(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw invalid('TOKEN_REQUIRED', '请填写 Cloudflare Tunnel Token。');
  }
  const token = value.trim();
  if (token.length < 20 || token.length > 4096 || !/^[A-Za-z0-9+/=_-]+$/.test(token)) {
    throw invalid('TOKEN_INVALID', 'Tunnel Token 看起来不完整或格式不正确，请从 Cloudflare 控制台重新复制。');
  }
  return token;
}

/** cpolar Authtokens are opaque dashboard secrets; accept its URL-safe alphabet, never echo on failure. */
export function validateCpolarToken(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw invalid('TOKEN_REQUIRED', '请填写 cpolar 的 Authtoken（在官网后台「验证」页复制）。');
  }
  const token = value.trim();
  if (token.length < 16 || token.length > 4096 || !/^[A-Za-z0-9+/=_-]+$/.test(token)) {
    throw invalid('TOKEN_INVALID', 'Authtoken 看起来不完整或格式不正确，请从 cpolar 后台重新复制。');
  }
  return token;
}

/** NATAPP issues one 16-character alphanumeric authtoken per tunnel. Never echo it on failure. */
export function validateNatappToken(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw invalid('TOKEN_REQUIRED', '请填写 NATAPP 隧道的 Authtoken（在「我的隧道」列表复制）。');
  }
  const token = value.trim();
  if (!/^[A-Za-z0-9]{16}$/.test(token)) {
    throw invalid('TOKEN_INVALID', 'NATAPP Authtoken 应为 16 位字母或数字，请从 NATAPP 的「我的隧道」列表重新复制完整的 Authtoken。');
  }
  return token;
}

export function normalizePublicUrl(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw invalid('PUBLIC_URL_REQUIRED', '请填写你在 Cloudflare 中配置的公开主机名，例如 https://app.example.com。');
  }
  let raw = value.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw invalid('PUBLIC_URL_INVALID', '公开主机名格式不正确，例如 https://app.example.com。');
  }
  const host = url.hostname.toLowerCase();
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username ||
    url.password ||
    (url.pathname !== '/' && url.pathname !== '') ||
    url.search ||
    url.hash ||
    !host.includes('.') ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    /^[0-9.]+$/.test(host)
  ) {
    throw invalid('PUBLIC_URL_INVALID', '请填写你在 Cloudflare 中配置的公开主机名，不要带路径或参数，例如 https://app.example.com。');
  }
  return `${url.protocol}//${url.host}`;
}

/** Converts untrusted API input into the minimal configuration a provider needs. */
export function validateStartPayload(payload, { adminPort } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw invalid('INVALID_REQUEST', '请求内容格式不正确。');
  }
  const provider = payload.provider ?? 'quick';
  if (!PROVIDER_IDS.includes(provider)) {
    throw invalid('PROVIDER_UNKNOWN', '请选择 Cloudflare 快速隧道、Cloudflare 固定隧道、Tailscale Funnel、cpolar 极点云或 NATAPP。');
  }
  const config = { provider, target: normalizeTarget(payload.target, { adminPort }) };

  if (provider === 'quick') {
    const allowedEmails = normalizeAllowedEmails(payload.allowedEmails);
    if (allowedEmails.length) config.allowedEmails = allowedEmails;
  } else if (provider === 'named') {
    config.tunnelToken = validateTunnelToken(payload.tunnelToken);
    config.publicUrl = normalizePublicUrl(payload.publicUrl);
  } else if (provider === 'cpolar') {
    config.tunnelToken = validateCpolarToken(payload.tunnelToken);
  } else if (provider === 'natapp') {
    config.tunnelToken = validateNatappToken(payload.tunnelToken);
  }
  return config;
}
