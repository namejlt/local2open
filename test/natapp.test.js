import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  ensureNatapp,
  serializeNatappConfig,
  writeNatappConfig,
} from '../src/natapp.js';
import {
  buildProviderArgs,
  natappFailureFromLine,
  natappReconnectingFromLine,
  onlineUrlFromLine,
  parseNatappStatusLine,
  sanitizeLogLine,
} from '../src/providers.js';
import { validateNatappToken, validateStartPayload } from '../src/validation.js';

const TOKEN = 'AbCdEf0123456789';
const EXE = 'natapp.exe';
const status = (body) => `[2026-12-29 12:59:55][STAT]NATAPP ${body}`;

async function temporaryDirectory(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'local2open-natapp-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('NATAPP token validation trims input, rejects non-alphanumeric values, and never echoes them', () => {
  assert.equal(validateNatappToken(` \t${TOKEN}\n`), TOKEN);
  assert.throws(() => validateNatappToken(''), { code: 'TOKEN_REQUIRED' });
  for (const bad of ['too-short', `${TOKEN}x`, 'abc def ghi jklm', '无效令牌无效令牌无效令牌无效令牌', 'abcdefghijklmnop!']) {
    assert.throws(() => validateNatappToken(bad), (error) => {
      assert.equal(error.code, 'TOKEN_INVALID');
      if (bad.trim()) assert.equal(error.message.includes(bad.trim()), false);
      return true;
    });
  }
  assert.deepEqual(
    validateStartPayload({ provider: 'natapp', target: '3000', tunnelToken: ` ${TOKEN} `, publicUrl: 'ignored.example', runtimeConfigPath: '/injected' }),
    { provider: 'natapp', target: 'http://localhost:3000', tunnelToken: TOKEN },
  );
  assert.deepEqual(
    buildProviderArgs({ provider: 'natapp', target: 'http://localhost:3000', tunnelToken: TOKEN, runtimeConfigPath: '/private/run.ini' }),
    ['-config=/private/run.ini'],
  );
  assert.throws(() => buildProviderArgs({ provider: 'natapp', target: 'http://localhost:3000', tunnelToken: TOKEN }), /not prepared/);
});

test('NATAPP config is private, unique per run, and rejects injection', async (t) => {
  const serialized = serializeNatappConfig({ tunnelToken: TOKEN });
  assert.equal(serialized, `[default]\nauthtoken=${TOKEN}\nlog=stdout\nloglevel=INFO\nhttp_proxy=\n`);
  for (const bad of ['', 'short', `${TOKEN}\n[evil]`, `${TOKEN}\r\nhttp_proxy=evil`, `${TOKEN} extra_characters`]) {
    assert.throws(() => serializeNatappConfig({ tunnelToken: bad }), TypeError);
  }
  const dir = await temporaryDirectory(t);
  const first = await writeNatappConfig({ dataDir: dir, config: { tunnelToken: TOKEN } });
  const second = await writeNatappConfig({ dataDir: dir, config: { tunnelToken: TOKEN } });
  assert.notEqual(first, second);
  assert.equal(path.dirname(first), path.join(dir, 'runtime'));
  assert.equal(await fs.readFile(first, 'utf8'), serialized);
  if (process.platform !== 'win32') assert.equal((await fs.stat(first)).mode & 0o777, 0o600);
});

test('ensureNatapp reuses an explicit client and never downloads in that case', async () => {
  const result = await ensureNatapp({
    dataDir: 'unused',
    env: { PATH: '', LOCAL2OPEN_NATAPP: ' /already/natapp ' },
    platform: 'linux',
    tunnelToken: TOKEN,
    fetchImpl: async () => { throw new Error('must not fetch'); },
  });
  assert.equal(result, '/already/natapp');
});

test('ensureNatapp uses only a locally installed client and never downloads or executes an installer', async (t) => {
  const dataDir = await temporaryDirectory(t);
  const env = { PATH: '', HOME: dataDir, USERPROFILE: dataDir, LOCALAPPDATA: dataDir, ProgramFiles: path.join(dataDir, 'pf'), 'ProgramFiles(x86)': path.join(dataDir, 'pf86') };
  let fetched = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetched += 1; throw new Error('must not fetch an installer'); };
  try {
    await assert.rejects(ensureNatapp({ dataDir, env, platform: 'win32' }), (error) => {
      assert.equal(error.code, 'NATAPP_CLIENT_NOT_FOUND');
      assert.match(error.message, /LOCAL2OPEN_NATAPP/);
      assert.match(error.message, /不会自动下载或执行 NATAPP 安装脚本/);
      return true;
    });
    assert.equal(fetched, 0);
    assert.deepEqual(await fs.readdir(dataDir), [], 'no installer script or partial client is left behind');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('NATAPP structured records parse the official templates, including quoted messages and reconnects', () => {
  assert.deepEqual(
    parseNatappStatusLine(status('status=starting version=3.0.6 os=windows arch=amd64 pid=49668 token=AbCd')),
    { status: 'starting', version: '3.0.6', os: 'windows', arch: 'amd64', pid: '49668', token: 'AbCd' },
  );
  assert.deepEqual(
    parseNatappStatusLine(status('status=error phase=auth reason=token_invalid code=1101 fatal=true msg="authtoken无效"')),
    { status: 'error', phase: 'auth', reason: 'token_invalid', code: '1101', fatal: 'true', msg: 'authtoken无效' },
  );
  assert.deepEqual(
    parseNatappStatusLine('\u001b[32m' + status('status=error phase=tunnel reason=already_registered fatal=false msg="busy \\"now\\""') + '\u001b[0m'),
    { status: 'error', phase: 'tunnel', reason: 'already_registered', fatal: 'false', msg: 'busy "now"' },
  );
  assert.deepEqual(
    parseNatappStatusLine(status('status=reconnecting reason=connection_stale retry=3')),
    { status: 'reconnecting', reason: 'connection_stale', retry: '3' },
  );
  assert.equal(parseNatappStatusLine(status('status=online plain ordinary log')).forwarding, undefined);
  assert.equal(parseNatappStatusLine('ordinary output status=online forwarding=https://evil.example'), null);
  assert.equal(parseNatappStatusLine('[STAT]NATAPP'), null);
});

test('NATAPP publishes only an explicitly online forwarding origin', () => {
  const online = (extra) => status(`status=online proto=http forwarding=https://abc123.natapp4.cc local=http://127.0.0.1:3000${extra}`);
  assert.equal(onlineUrlFromLine('natapp', online(''), null), 'https://abc123.natapp4.cc');
  assert.equal(onlineUrlFromLine('natapp', online(' suffix'), null), 'https://abc123.natapp4.cc');
  assert.equal(onlineUrlFromLine('natapp', `${online('')}\r\n`, null), 'https://abc123.natapp4.cc');
  assert.equal(onlineUrlFromLine('natapp', status('status=starting forwarding=https://early.natapp4.cc'), null), null);
  assert.equal(onlineUrlFromLine('natapp', status('status=reconnecting reason=connection_stale retry=1'), null), null);
  assert.equal(onlineUrlFromLine('natapp', status('status=error phase=auth reason=token_invalid fatal=true msg="bad"'), null), null);
  for (const forwarding of [
    'https://localhost', 'http://127.0.0.1:3000', 'https://intranet', 'ftp://abc.natapp4.cc', 'https://user:pw@abc.natapp4.cc',
    'not-a-url', 'https://abc.natapp4.cc/path',
  ]) {
    const line = status(`status=online proto=http forwarding=${forwarding} local=http://127.0.0.1:3000`);
    assert.equal(onlineUrlFromLine('natapp', line, null), null, forwarding);
  }
});

test('NATAPP terminal failures are actionable, unknown errors require fatal=true, and routine network errors retry', () => {
  assert.deepEqual(
    natappFailureFromLine(status('status=error phase=auth reason=token_invalid code=1101 fatal=true msg="authtoken无效"')),
    { code: 'NATAPP_TOKEN_INVALID', message: 'NATAPP Authtoken 无效或不属于这条隧道。请打开 NATAPP「我的隧道」重新复制，并确认已创建 Web 隧道。' },
  );
  assert.equal(natappFailureFromLine(status('status=error phase=auth reason=tunnel_expired fatal=true msg="expired"')).code, 'NATAPP_TUNNEL_EXPIRED');
  assert.equal(natappFailureFromLine(status('status=error phase=tunnel reason=traffic_exhausted fatal=false msg="quota"')).code, 'NATAPP_TRAFFIC_EXHAUSTED');
  assert.equal(natappFailureFromLine(status('status=offline reason=account_locked fatal=false msg="locked"')).code, 'NATAPP_ACCOUNT_LOCKED');
  assert.match(natappFailureFromLine(status('status=error phase=x reason=new_business_error fatal=true msg="no"')).message, /new_business_error/);
  assert.equal(natappFailureFromLine(status('status=error phase=x reason=new_business_error fatal=false msg="no"')), null);
  assert.equal(natappFailureFromLine(status('status=error phase=tunnel reason=server_error fatal=false msg="temporary"')), null);
  assert.equal(natappFailureFromLine(status('status=error phase=auth reason=auth_unreachable fatal=true msg="offline"')).code, 'NATAPP_AUTH_UNREACHABLE');
  assert.equal(natappFailureFromLine(status('status=error phase=x reason=bad-reason fatal=true')), null);
  assert.equal(natappFailureFromLine(status('status=reconnecting reason=disconnected retry=1')), null);
  assert.equal(natappFailureFromLine(status('status=online proto=http forwarding=https://abc.natapp4.cc')), null);
  assert.deepEqual(natappReconnectingFromLine(status('status=reconnecting reason=disconnected retry=2')), { reason: 'disconnected', retry: 2 });
  assert.deepEqual(natappReconnectingFromLine(status('status=reconnecting reason=bad-reason retry=x')), { reason: 'unknown', retry: null });
  assert.equal(natappReconnectingFromLine(status('status=online proto=http forwarding=https://abc.natapp4.cc')), null);
});

test('NATAPP log redaction hides credentials without corrupting ordinary error prose', () => {
  const actual = '[2026-12-29 12:59:55][STAT]NATAPP status=starting version=3.0.6 os=windows arch=amd64 pid=49668 token=AbCd';
  assert.equal(sanitizeLogLine(actual, [TOKEN]), actual.replace('token=AbCd', 'token=[已隐藏]'));
  assert.equal(
    sanitizeLogLine(`{"authtoken":"${TOKEN}"}`, [TOKEN]),
    '{"authtoken":"[已隐藏]"}',
  );
  assert.equal(sanitizeLogLine(`natapp -config=x.ini -authtoken ${TOKEN}`), 'natapp -config=x.ini -authtoken [已隐藏]');
  for (const prose of [
    'NATAPP Authtoken 无效或不属于这条隧道。请打开 NATAPP「我的隧道」重新复制，并确认已创建 Web 隧道。',
    'NATAPP 客户端正在等待 Authtoken 验证',
    'cpolar authtoken is missing from config',
  ]) {
    assert.equal(sanitizeLogLine(prose, [TOKEN]), prose);
  }
});
