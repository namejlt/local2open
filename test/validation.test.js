import test from 'node:test';
import assert from 'node:assert/strict';

import { AppError, publicError } from '../src/errors.js';
import {
  normalizeAllowedEmails,
  normalizePublicUrl,
  normalizeTarget,
  validateCpolarToken,
  validateStartPayload,
  validateTunnelToken,
} from '../src/validation.js';
import { buildProviderArgs, onlineUrlFromLine, sanitizeLogLine, stripAnsi } from '../src/providers.js';

const TOKEN = 'eyJhIjoiZXhhbXBsZSIsInQiOiJ0b2tlbiIsInMiOiJzZWNyZXQifQ==';
const AUTHTOKEN = 'AbCd+/0123456789-_SECRET';

test('normalizeTarget accepts friendly local inputs and returns an origin', () => {
  assert.equal(normalizeTarget('3000'), 'http://localhost:3000');
  assert.equal(normalizeTarget('localhost:8080/'), 'http://localhost:8080');
  assert.equal(normalizeTarget('HTTP://LOCALHOST:3000/'), 'http://localhost:3000');
  assert.equal(normalizeTarget('https://127.0.0.1:8443/'), 'https://127.0.0.1:8443');
  assert.equal(normalizeTarget('http://[::1]:3000/'), 'http://[::1]:3000');
});

test('normalizeTarget rejects non-local and ambiguous addresses', () => {
  assert.throws(() => normalizeTarget('http://example.com:3000'), { code: 'TARGET_NOT_LOCAL' });
  assert.throws(() => normalizeTarget('http://localhost.evil.example'), { code: 'TARGET_NOT_LOCAL' });
  assert.throws(() => normalizeTarget('http://127.0.0.2:3000'), { code: 'TARGET_NOT_LOCAL' });
  assert.throws(() => normalizeTarget('ftp://localhost:3000'), { code: 'TARGET_SCHEME' });
  assert.throws(() => normalizeTarget('http://user:pass@localhost:3000'), { code: 'TARGET_CREDENTIALS' });
  assert.throws(() => normalizeTarget('http://localhost:3000/path'), { code: 'TARGET_NOT_ORIGIN' });
  assert.throws(() => normalizeTarget('http://localhost:3000/?a=1'), { code: 'TARGET_NOT_ORIGIN' });
  assert.throws(() => normalizeTarget('http://localhost:3000/#frag'), { code: 'TARGET_NOT_ORIGIN' });
  assert.throws(() => normalizeTarget(''), { code: 'TARGET_REQUIRED' });
  assert.throws(() => normalizeTarget('not a url'), { code: 'TARGET_INVALID' });
  assert.throws(() => normalizeTarget('http://localhost:99999'), { code: 'TARGET_INVALID' });
  assert.throws(() => normalizeTarget('http://local\nhost:3000'), { code: 'TARGET_INVALID' });
});

test('normalizeTarget refuses to expose the console itself', () => {
  assert.throws(() => normalizeTarget('http://localhost:4780', { adminPort: 4780 }), (error) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'TARGET_IS_CONSOLE');
    return true;
  });
  assert.equal(normalizeTarget('http://localhost:3000', { adminPort: 4780 }), 'http://localhost:3000');
});

test('allowed emails accept individual addresses, wildcard domains, and dedupe', () => {
  assert.deepEqual(normalizeAllowedEmails(' Alice@Example.com, bob+dev@example.org;*@Example.com '), [
    'alice@example.com',
    'bob+dev@example.org',
    '*@example.com',
  ]);
  assert.deepEqual(normalizeAllowedEmails(['a@example.com', 'A@example.com']), ['a@example.com']);
  assert.deepEqual(normalizeAllowedEmails(''), []);
  assert.deepEqual(normalizeAllowedEmails(undefined), []);
});

test('allowed emails reject malformed entries and oversized lists', () => {
  assert.throws(() => normalizeAllowedEmails('not-an-email'), { code: 'EMAIL_INVALID' });
  assert.throws(() => normalizeAllowedEmails('a@localhost'), { code: 'EMAIL_INVALID' });
  assert.throws(() => normalizeAllowedEmails('@example.com'), { code: 'EMAIL_INVALID' });
  assert.throws(() => normalizeAllowedEmails('a@b@example.com'), { code: 'EMAIL_INVALID' });
  assert.throws(() => normalizeAllowedEmails('*@*.example.com'), { code: 'EMAIL_INVALID' });
  assert.throws(
    () => normalizeAllowedEmails(Array.from({ length: 21 }, (_, i) => `u${i}@example.com`)),
    { code: 'TOO_MANY_EMAILS' },
  );
});

test('Tunnel Token validation fails closed without echoing the supplied secret', () => {
  assert.equal(validateTunnelToken(`  ${TOKEN}\n`), TOKEN);
  assert.throws(() => validateTunnelToken(''), { code: 'TOKEN_REQUIRED' });
  assert.throws(() => validateTunnelToken('short-but-invalid!'), (error) => {
    assert.equal(error.code, 'TOKEN_INVALID');
    assert.equal(error.message.includes('short-but-invalid!'), false);
    return true;
  });
});

test('cpolar Authtoken validation is trimmed, length-bounded, and never echoed', () => {
  const cpolarToken = 'AbCd+/0123456789-_SECRET';
  assert.equal(validateCpolarToken(` \t${cpolarToken}\n`), cpolarToken);
  assert.throws(() => validateCpolarToken(''), { code: 'TOKEN_REQUIRED' });
  assert.throws(() => validateCpolarToken('   '), { code: 'TOKEN_REQUIRED' });
  for (const bad of ['too-short', 'contains spaces and is long enough', 'validlengthprefix:secret:value', '换行不能混入有效令牌abcdefgh', 'a'.repeat(4097)]) {
    assert.throws(() => validateCpolarToken(bad), (error) => {
      assert.equal(error.code, 'TOKEN_INVALID');
      assert.equal(error.message.includes(bad.trim().slice(0, 12)), false);
      return true;
    });
  }
});

test('public hostname is normalized and restricted to a clean origin', () => {
  assert.equal(normalizePublicUrl('app.example.com'), 'https://app.example.com');
  assert.equal(normalizePublicUrl('https://APP.example.com:8443/'), 'https://app.example.com:8443');
  assert.equal(normalizePublicUrl('http://example.com'), 'http://example.com');
  for (const bad of ['', 'localhost', 'https://127.0.0.1', 'https://user:pw@example.com', 'ftp://example.com', 'https://example.com/path', 'https://example.com?x=1']) {
    assert.throws(() => normalizePublicUrl(bad), { code: bad ? 'PUBLIC_URL_INVALID' : 'PUBLIC_URL_REQUIRED' });
  }
});

test('start payload picks only the provider-specific fields', () => {
  assert.deepEqual(
    validateStartPayload({ provider: 'quick', target: '3000', allowedEmails: 'me@example.com', tunnelToken: 'ignored', extra: true }),
    { provider: 'quick', target: 'http://localhost:3000', allowedEmails: ['me@example.com'] },
  );
  assert.deepEqual(validateStartPayload({ provider: 'quick', target: '3000', allowedEmails: '' }), {
    provider: 'quick',
    target: 'http://localhost:3000',
  });
  assert.deepEqual(
    validateStartPayload({ provider: 'named', target: '3000', tunnelToken: TOKEN, publicUrl: 'app.example.com' }),
    { provider: 'named', target: 'http://localhost:3000', tunnelToken: TOKEN, publicUrl: 'https://app.example.com' },
  );
  assert.deepEqual(validateStartPayload({ provider: 'tailscale', target: 'https://localhost:3443' }), {
    provider: 'tailscale',
    target: 'https://localhost:3443',
  });
  assert.deepEqual(
    validateStartPayload({
      provider: 'cpolar',
      target: '3000',
      tunnelToken: '  AbCd+/0123456789-_SECRET  ',
      publicUrl: 'attacker.example',
      allowedEmails: 'me@example.com',
      runtimeConfigPath: 'C:\\injected.yml',
    }),
    { provider: 'cpolar', target: 'http://localhost:3000', tunnelToken: 'AbCd+/0123456789-_SECRET' },
  );
  assert.throws(() => validateStartPayload({ provider: 'cpolar', target: '3000' }), { code: 'TOKEN_REQUIRED' });
  assert.throws(() => validateStartPayload({ provider: 'cpolar', target: '3000', tunnelToken: 'bad token with spaces' }), { code: 'TOKEN_INVALID' });
  assert.throws(() => validateStartPayload(null), { code: 'INVALID_REQUEST' });
  assert.throws(() => validateStartPayload({ provider: 'ngrok', target: '3000' }), { code: 'PROVIDER_UNKNOWN' });
  assert.throws(() => validateStartPayload({ provider: 'named', target: '3000' }), { code: 'TOKEN_REQUIRED' });
});

test('provider args use official tunnel clients and keep provider flags separate', () => {
  assert.deepEqual(buildProviderArgs({ provider: 'quick', target: 'http://localhost:3000' }), [
    'tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', 'http://localhost:3000',
  ]);
  assert.deepEqual(
    buildProviderArgs({ provider: 'quick', target: 'http://localhost:3000', allowedEmails: ['me@example.com', '*@example.org'] }),
    ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', 'http://localhost:3000', '--allowed-mail', 'me@example.com,*@example.org'],
  );
  assert.deepEqual(buildProviderArgs({ provider: 'named', target: 'http://localhost:3000', tunnelToken: TOKEN }), [
    'tunnel', '--no-autoupdate', 'run', '--token', TOKEN,
  ]);
  assert.deepEqual(buildProviderArgs({ provider: 'tailscale', target: 'http://localhost:3000' }), ['funnel', 'http://localhost:3000']);
  assert.deepEqual(
    buildProviderArgs({ provider: 'cpolar', target: 'http://localhost:3000', tunnelToken: 'must-not-enter-argv', runtimeConfigPath: '/private/run.yml' }),
    ['start', 'local2open', '-config=/private/run.yml', '-log=stdout'],
  );
  assert.throws(() => buildProviderArgs({ provider: 'cpolar', target: 'http://localhost:3000' }), /not prepared/);
});

test('log parsing recognizes each provider only at the real online signal', () => {
  assert.equal(onlineUrlFromLine('quick', 'INF |  https://soft-fox-likes-music.trycloudflare.com  |'), 'https://soft-fox-likes-music.trycloudflare.com');
  assert.equal(onlineUrlFromLine('quick', 'https://api.trycloudflare.com/docs'), null);
  assert.equal(onlineUrlFromLine('quick', 'starting request for https://evil.trycloudflare.com.attacker.example'), null);
  assert.equal(onlineUrlFromLine('named', 'INF Registered tunnel connection connIndex=0', 'https://app.example.com'), 'https://app.example.com');
  assert.equal(onlineUrlFromLine('named', 'INF Requesting new quick Tunnel', 'https://app.example.com'), null);
  assert.equal(onlineUrlFromLine('tailscale', 'Available on the internet:\nhttps://my-box.tail1234.ts.net/', 'x'), 'https://my-box.tail1234.ts.net');
  assert.equal(onlineUrlFromLine('tailscale', 'https://my-box.tail1234.ts.net.evil.example', 'x'), null);
  assert.equal(onlineUrlFromLine('cpolar', 'Tunnel established at https://a1b2c3d4.r6.cpolar.top', null), 'https://a1b2c3d4.r6.cpolar.top');
  assert.equal(onlineUrlFromLine('cpolar', '\u001b[32mINF\u001b[0m Forwarding https://a1b2c3d4.cpolar.top -> http://localhost:3000', null), 'https://a1b2c3d4.cpolar.top');
  assert.equal(onlineUrlFromLine('cpolar', 'Forwarding https://a1b2c3d4-echo.cpolar.cn:443 -> http://127.0.0.1:3000', null), 'https://a1b2c3d4-echo.cpolar.cn');
  for (const line of [
    'Forwarding https://www.cpolar.com/docs -> http://localhost:3000',
    'Forwarding https://api.cpolar.top -> http://localhost:3000',
    'Tunnel established at https://a1b2c3d4.cpolar.top/docs',
    'Forwarding https://a1b2c3d4.cpolar.top.attacker.example -> http://localhost:3000',
    '更新日志请见 https://www.cpolar.com/blog',
    'Tunnel established at http://a1b2c3d4.cpolar.top',
  ]) assert.equal(onlineUrlFromLine('cpolar', line, null), null, line);
});

test('ANSI and secrets are stripped from logs, with generic token redaction', () => {
  assert.equal(stripAnsi('\u001b[32mINF\u001b[0m ready'), 'INF ready');
  const token = 'eyJabcDEF1234567890+/=SECRET';
  assert.equal(sanitizeLogLine(`err ${token}`, [token]), 'err [已隐藏]');
  assert.equal(sanitizeLogLine('GET /?token=abc123&x=1', [token]), 'GET /?token=[已隐藏]&x=1');
  assert.equal(sanitizeLogLine('cloudflared --token abc123', [token]), 'cloudflared --token [已隐藏]');
  assert.equal(sanitizeLogLine('{"token":"abc123"}', [token]), '{"token":"[已隐藏]"}');
  assert.equal(sanitizeLogLine(`authtoken: ${AUTHTOKEN}`), 'authtoken: [已隐藏]');
  assert.equal(sanitizeLogLine(`cpolar authtoken ${AUTHTOKEN}`), 'cpolar authtoken [已隐藏]');
  assert.equal(sanitizeLogLine(`--authtoken=${AUTHTOKEN}`), '--authtoken=[已隐藏]');
  assert.equal(sanitizeLogLine(`{"authtoken":"${AUTHTOKEN}"}`), '{"authtoken":"[已隐藏]"}');
  assert.equal(sanitizeLogLine(`unexpected raw ${AUTHTOKEN}`, [AUTHTOKEN]), 'unexpected raw [已隐藏]');
});

test('publicError hides internal error messages', () => {
  assert.deepEqual(publicError(new AppError('BAD', '可展示', { status: 422 })), { code: 'BAD', message: '可展示' });
  assert.deepEqual(publicError(new Error('C:\\secret\\path')), {
    code: 'INTERNAL_ERROR',
    message: '操作没有成功。请稍后重试，或查看启动终端的日志。',
  });
});
