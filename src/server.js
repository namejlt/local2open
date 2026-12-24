import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { AppError, publicError } from './errors.js';

const DEFAULT_PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url));
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1']);
const SESSION_COOKIE = 'local2open_session';
const STATIC_ASSETS = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'application/javascript; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/favicon.svg', { file: 'favicon.svg', type: 'image/svg+xml; charset=utf-8' }],
]);
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');
const MAX_TOKEN_LENGTH = 512;

class HttpError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export function createBootstrapToken() {
  return randomBytes(32).toString('base64url');
}

function constantTimeTextEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function parseCookies(header) {
  const cookies = new Map();
  if (typeof header !== 'string') return cookies;
  for (const piece of header.split(';')) {
    const separator = piece.indexOf('=');
    if (separator < 1) continue;
    const name = piece.slice(0, separator).trim();
    if (cookies.has(name)) continue; // Browsers send one value; never let a duplicate override it.
    let value = piece.slice(separator + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    cookies.set(name, value);
  }
  return cookies;
}

/**
 * The loopback-only web console. It keeps tunnel secrets in the manager, never
 * in browser state, and requires both a same-origin header guard and a session.
 */
export class Local2OpenServer {
  constructor({
    manager,
    bootstrapToken = createBootstrapToken(),
    host = '127.0.0.1',
    port = 0,
    publicDir = DEFAULT_PUBLIC_DIR,
    logger = () => {},
    sessionTtlMs = 12 * 60 * 60 * 1000,
    maxBodyBytes = 16 * 1024,
    maxBootstrapFailures = 8,
    bootstrapLockoutMs = 30_000,
    now = Date.now,
  } = {}) {
    if (!manager || typeof manager.start !== 'function' || typeof manager.getState !== 'function') {
      throw new TypeError('Local2OpenServer requires a tunnel manager');
    }
    if (!LOOPBACK_HOSTS.has(host)) throw new TypeError('The console may only listen on loopback');
    if (typeof bootstrapToken !== 'string' || bootstrapToken.length < 32) {
      throw new TypeError('The bootstrap token must be at least 32 characters');
    }
    this._manager = manager;
    this._bootstrapToken = bootstrapToken;
    this._host = host;
    this._requestedPort = port;
    this._publicDir = publicDir;
    this._logger = logger;
    this._sessionTtlMs = sessionTtlMs;
    this._maxBodyBytes = maxBodyBytes;
    this._maxBootstrapFailures = maxBootstrapFailures;
    this._bootstrapLockoutMs = bootstrapLockoutMs;
    this._now = now;
    this._sessions = new Map();
    this._bootstrapFailures = 0;
    this._bootstrapLockedUntil = 0;
    this._origin = null;
    this._allowedHost = null;
    this._server = http.createServer((request, response) => {
      this._handle(request, response).catch((error) => this._fail(response, error));
    });
    this._server.requestTimeout = 15_000;
    this._server.headersTimeout = 10_000;
    this._server.keepAliveTimeout = 5_000;
    this._server.on('clientError', (_error, socket) => {
      if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    });
  }

  get origin() {
    return this._origin;
  }

  get listening() {
    return this._server.listening;
  }

  async listen(port = this._requestedPort) {
    if (this._server.listening) throw new Error('Console server is already listening');
    await new Promise((resolve, reject) => {
      const onError = (error) => reject(error);
      this._server.once('error', onError);
      this._server.listen(port, this._host, () => {
        this._server.off('error', onError);
        resolve();
      });
    });
    const address = this._server.address();
    if (!address || typeof address === 'string') throw new Error('Console server has no TCP address');
    this._origin = `http://${this._host === '::1' ? '[::1]' : this._host}:${address.port}`;
    this._allowedHost = new URL(this._origin).host.toLowerCase();
    // Validation uses this to refuse exposing the console through its own tunnel.
    this._manager.setAdminPort?.(address.port);
    return this._origin;
  }

  async close() {
    if (!this._server.listening) return;
    await new Promise((resolve, reject) => {
      this._server.close((error) => (error ? reject(error) : resolve()));
      this._server.closeAllConnections?.();
    });
  }

  async _handle(request, response) {
    this._setBaseHeaders(response);
    if (!this._origin) throw new HttpError(503, 'NOT_READY', '控制台还没有开始监听，请稍候再试。');

    const hostHeaders = request.headersDistinct?.host ?? [request.headers.host].filter(Boolean);
    if (hostHeaders.length !== 1 || hostHeaders[0].toLowerCase() !== this._allowedHost) {
      throw new HttpError(403, 'INVALID_HOST', '只接受来自本机控制台地址的请求。');
    }

    const rawUrl = request.url;
    if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/') || rawUrl.startsWith('//')) {
      throw new HttpError(400, 'INVALID_URL', '请求地址格式不正确。');
    }
    let url;
    try {
      url = new URL(rawUrl, this._origin);
    } catch {
      throw new HttpError(400, 'INVALID_URL', '请求地址格式不正确。');
    }
    if (url.origin !== this._origin || url.search) throw new HttpError(404, 'NOT_FOUND', '没有这个页面或接口。');

    const method = request.method;
    if (method !== 'GET' && method !== 'POST') {
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', '这个控制台只支持 GET 和 POST。', { Allow: 'GET, POST' });
    }

    const asset = STATIC_ASSETS.get(url.pathname);
    if (asset) {
      if (method !== 'GET') throw new HttpError(405, 'METHOD_NOT_ALLOWED', '静态页面只支持 GET。', { Allow: 'GET' });
      await this._serveStatic(response, asset);
      return;
    }

    if (url.pathname === '/api/session') {
      if (method !== 'POST') throw new HttpError(405, 'METHOD_NOT_ALLOWED', '这个接口只支持 POST。', { Allow: 'POST' });
      this._assertWriteGuard(request);
      await this._exchangeSession(request, response);
      return;
    }

    if (url.pathname === '/api/state') {
      if (method !== 'GET') throw new HttpError(405, 'METHOD_NOT_ALLOWED', '这个接口只支持 GET。', { Allow: 'GET' });
      this._requireSession(request);
      this._sendJson(response, 200, this._manager.getState());
      return;
    }

    if (url.pathname === '/api/tunnel/start') {
      if (method !== 'POST') throw new HttpError(405, 'METHOD_NOT_ALLOWED', '这个接口只支持 POST。', { Allow: 'POST' });
      this._assertWriteGuard(request);
      this._requireSession(request);
      const body = await this._readJsonObject(request);
      const state = await this._manager.start(body);
      this._sendJson(response, 202, state);
      return;
    }

    if (url.pathname === '/api/tunnel/stop') {
      if (method !== 'POST') throw new HttpError(405, 'METHOD_NOT_ALLOWED', '这个接口只支持 POST。', { Allow: 'POST' });
      this._assertWriteGuard(request);
      this._requireSession(request);
      const state = await this._manager.stop();
      this._sendJson(response, 200, state);
      return;
    }

    throw new HttpError(404, 'NOT_FOUND', '没有这个页面或接口。');
  }

  _setBaseHeaders(response) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  }

  _assertWriteGuard(request) {
    if (request.headers.origin !== this._origin) {
      throw new HttpError(403, 'ORIGIN_REJECTED', '已拒绝来自其他页面的请求。请从终端显示的控制台地址操作。');
    }
    if (request.headers['x-local2open'] !== '1') {
      throw new HttpError(403, 'CSRF_HEADER_MISSING', '请求缺少控制台标记，已拒绝执行。');
    }
    const fetchSite = request.headers['sec-fetch-site'];
    if (fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      throw new HttpError(403, 'CROSS_SITE_REJECTED', '已拒绝跨站请求。');
    }
  }

  _pruneSessions() {
    const now = this._now();
    for (const [id, session] of this._sessions) {
      if (session.expiresAt <= now) this._sessions.delete(id);
    }
  }

  _requireSession(request) {
    this._pruneSessions();
    const sessionId = parseCookies(request.headers.cookie).get(SESSION_COOKIE);
    const session = sessionId ? this._sessions.get(sessionId) : undefined;
    if (!session || session.expiresAt <= this._now()) {
      if (sessionId) this._sessions.delete(sessionId);
      throw new HttpError(401, 'UNAUTHENTICATED', '控制台会话无效或已过期。请从启动终端重新打开带密钥的完整地址。');
    }
    return session;
  }

  async _exchangeSession(request, response) {
    const now = this._now();
    if (now < this._bootstrapLockedUntil) {
      throw new HttpError(429, 'TOO_MANY_ATTEMPTS', '尝试次数过多，请稍等片刻，再使用终端里显示的完整地址打开控制台。', {
        'Retry-After': String(Math.max(1, Math.ceil((this._bootstrapLockedUntil - now) / 1000))),
      });
    }
    const body = await this._readJsonObject(request, MAX_TOKEN_LENGTH + 256);
    const candidate = typeof body.token === 'string' ? body.token : '';
    const expected = this._bootstrapToken;
    const valid = candidate.length <= MAX_TOKEN_LENGTH && constantTimeTextEqual(candidate, expected);
    if (!valid || expected === null) {
      this._bootstrapFailures += 1;
      if (this._bootstrapFailures >= this._maxBootstrapFailures) {
        this._bootstrapFailures = 0;
        this._bootstrapLockedUntil = now + this._bootstrapLockoutMs;
      }
      throw new HttpError(401, 'INVALID_BOOTSTRAP', '控制台密钥无效或已经使用过。请从启动终端重新打开完整地址。');
    }

    // Consume the boot credential before issuing the browser its own session.
    this._bootstrapToken = null;
    this._bootstrapFailures = 0;
    const sessionId = randomBytes(32).toString('base64url');
    this._sessions.set(sessionId, { expiresAt: now + this._sessionTtlMs });
    const maxAge = Math.max(1, Math.floor(this._sessionTtlMs / 1000));
    response.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE}=${sessionId}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`,
    );
    this._sendJson(response, 200, { authenticated: true, expiresAt: now + this._sessionTtlMs });
  }

  async _readJsonObject(request, limit = this._maxBodyBytes) {
    const contentType = request.headers['content-type'] ?? '';
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType.trim())) {
      throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', '请求内容需要使用 application/json。');
    }
    const declared = request.headers['content-length'];
    if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求内容过大，已拒绝处理。');
    }

    const raw = await new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      let settled = false;
      request.on('data', (chunk) => {
        if (settled) return;
        total += chunk.length;
        if (total > limit) {
          settled = true;
          reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求内容过大，已拒绝处理。'));
          return;
        }
        chunks.push(chunk);
      });
      request.once('end', () => {
        if (settled) return;
        settled = true;
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
      request.once('error', () => {
        if (settled) return;
        settled = true;
        reject(new HttpError(400, 'REQUEST_ABORTED', '请求内容没有完整送达，请重试。'));
      });
      request.once('aborted', () => {
        if (settled) return;
        settled = true;
        reject(new HttpError(400, 'REQUEST_ABORTED', '请求内容没有完整送达，请重试。'));
      });
    });

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new HttpError(400, 'INVALID_JSON', '请求内容不是有效的 JSON。');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpError(400, 'INVALID_JSON', '请求内容需要是一个 JSON 对象。');
    }
    return parsed;
  }

  async _serveStatic(response, asset) {
    let content;
    try {
      content = await readFile(path.join(this._publicDir, asset.file));
    } catch {
      this._logger(`[local2open] 无法读取界面资源：${asset.file}`);
      throw new HttpError(500, 'ASSET_UNAVAILABLE', '界面文件不完整，请重新安装或解压完整项目后再试。');
    }
    response.writeHead(200, {
      'Content-Type': asset.type,
      'Content-Length': content.length,
    });
    response.end(content);
  }

  _sendJson(response, status, payload, extraHeaders = {}) {
    if (response.writableEnded) return;
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': body.length,
      ...extraHeaders,
    });
    response.end(body);
  }

  _fail(response, error) {
    if (response.writableEnded || response.destroyed) return;
    if (response.headersSent) {
      response.destroy();
      return;
    }
    if (error instanceof HttpError) {
      if (error.status === 413) response.setHeader('Connection', 'close');
      this._sendJson(response, error.status, { error: { code: error.code, message: error.message } }, error.headers);
      return;
    }
    if (error instanceof AppError) {
      this._sendJson(response, error.status ?? 500, { error: publicError(error) });
      return;
    }
    this._logger(`[local2open] 请求处理失败：${typeof error?.code === 'string' ? error.code : 'unexpected-error'}`);
    this._sendJson(response, 500, { error: publicError(error) });
  }
}

