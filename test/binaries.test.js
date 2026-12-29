import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { findTailscale, locateCloudflared, locateOnPath, managedBinaryPath } from '../src/binaries.js';
import {
  ensureCloudflared,
  releaseAssetFor,
  releaseDownloadUrl,
} from '../src/cloudflared.js';

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'local2open-binaries-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('releaseAssetFor maps supported platform architectures to current official assets', () => {
  assert.deepEqual(releaseAssetFor('win32', 'x64'), { asset: 'cloudflared-windows-amd64.exe', archive: false });
  assert.deepEqual(releaseAssetFor('win32', 'ia32'), { asset: 'cloudflared-windows-386.exe', archive: false });
  assert.deepEqual(releaseAssetFor('linux', 'x64'), { asset: 'cloudflared-linux-amd64', archive: false });
  assert.deepEqual(releaseAssetFor('linux', 'arm64'), { asset: 'cloudflared-linux-arm64', archive: false });
  assert.deepEqual(releaseAssetFor('darwin', 'arm64'), { asset: 'cloudflared-darwin-arm64.tgz', archive: true });
  assert.deepEqual(releaseAssetFor('darwin', 'x64'), { asset: 'cloudflared-darwin-amd64.tgz', archive: true });
  assert.throws(() => releaseAssetFor('aix', 'x64'), { code: 'UNSUPPORTED_PLATFORM' });
  assert.equal(
    releaseDownloadUrl('linux', 'x64'),
    'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64',
  );
});

test('locateOnPath uses absolute existing executables and ignores shell syntax', async (t) => {
  const dir = await tempDir(t);
  const bin = path.join(dir, 'bin');
  const empty = path.join(dir, 'empty');
  await fs.mkdir(bin);
  await fs.mkdir(empty);
  const fake = path.join(bin, `cloudflared${process.platform === 'win32' ? '.exe' : ''}`);
  await fs.writeFile(fake, '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(locateOnPath('cloudflared', { env: { PATH: `"${bin}"${path.delimiter}${path.join(dir, 'nope')}` }, platform: process.platform }), fake);
  assert.equal(locateOnPath('cloudflared', { env: { PATH: empty }, platform: process.platform }), null);
});

test('locateCloudflared honors override, managed download, then PATH', async (t) => {
  const dir = await tempDir(t);
  const bin = path.join(dir, 'bin');
  await fs.mkdir(bin);
  const binary = managedBinaryPath(dir, 'linux');
  await fs.writeFile(binary, '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(locateCloudflared({ dataDir: dir, env: { PATH: '' }, platform: 'linux' }), binary);
  assert.equal(
    locateCloudflared({ dataDir: dir, env: { PATH: '', LOCAL2OPEN_CLOUDFLARED: ' /custom/cloudflared ' }, platform: 'linux' }),
    '/custom/cloudflared',
  );
  assert.equal(locateCloudflared({ dataDir: path.join(dir, 'empty'), env: { PATH: '' }, platform: 'linux' }), null);
});

test('findTailscale checks override, PATH and does not download', async (t) => {
  const dir = await tempDir(t);
  const binary = path.join(dir, `tailscale${process.platform === 'win32' ? '.exe' : ''}`);
  await fs.writeFile(binary, '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(findTailscale({ env: { PATH: dir }, platform: process.platform }), binary);
  assert.equal(
    findTailscale({ env: { PATH: '', LOCAL2OPEN_TAILSCALE: '/mnt/tailscale' }, platform: 'linux' }),
    '/mnt/tailscale',
  );
  assert.equal(findTailscale({ env: { PATH: path.join(dir, 'nope') }, platform: 'linux' }), null);
});

test('ensureCloudflared reuses an existing binary without downloading', async (t) => {
  const dir = await tempDir(t);
  let fetched = false;
  const result = await ensureCloudflared({
    dataDir: dir,
    env: { LOCAL2OPEN_CLOUDFLARED: '/already/here' },
    platform: 'linux',
    arch: 'x64',
    fetchImpl: async () => { fetched = true; throw new Error('must not fetch'); },
  });
  assert.equal(result, '/already/here');
  assert.equal(fetched, false);
});

test('ensureCloudflared streams the official binary, verifies it, and stores it atomically', async (t) => {
  const dir = await tempDir(t);
  const payload = Buffer.from('fake cloudflared executable bytes');
  let requested;
  const server = http.createServer((req, res) => { res.end(payload); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const progress = [];
  const destination = await ensureCloudflared({
    dataDir: dir,
    env: { PATH: '' },
    platform: 'win32',
    arch: 'x64',
    fetchImpl: async (url, options) => {
      requested = { url, redirect: options.redirect };
      return fetch(`http://127.0.0.1:${server.address().port}/binary`, options);
    },
    verifyBinary: async (candidate) => {
      assert.equal((await fs.readFile(candidate)).toString(), payload.toString());
      assert.match(path.basename(candidate), /\.exe$/);
      return true;
    },
    onProgress: (line) => progress.push(line),
  });
  assert.equal(destination, managedBinaryPath(dir, 'win32'));
  assert.equal(requested.url, 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe');
  assert.equal(requested.redirect, 'follow');
  assert.deepEqual(await fs.readFile(destination), payload);
  assert.equal((await fs.readdir(path.dirname(destination))).some((name) => name.startsWith('.download-')), false);
  assert.equal(progress.length, 3);
  assert.match(progress[1], /下载完成/);
  assert.match(progress[2], /已就绪/);
});

test('ensureCloudflared retries a transient Windows install lock without downloading again', async (t) => {
  const dir = await tempDir(t);
  let fetches = 0;
  let renames = 0;
  const progress = [];
  const destination = await ensureCloudflared({
    dataDir: dir,
    env: { PATH: '' },
    platform: 'win32',
    arch: 'x64',
    fetchImpl: async () => {
      fetches += 1;
      return new Response('verified binary', { headers: { 'content-length': '15' } });
    },
    verifyBinary: async () => true,
    renameImpl: async (from, to) => {
      renames += 1;
      if (renames < 3) throw Object.assign(new Error('temporarily scanned'), { code: 'EBUSY' });
      await fs.rename(from, to);
    },
    retryDelaysMs: [0, 0, 0],
    delayImpl: async () => {},
    onProgress: (line) => progress.push(line),
  });
  assert.equal(fetches, 1);
  assert.equal(renames, 3);
  assert.equal(await fs.readFile(destination, 'utf8'), 'verified binary');
  assert.equal(progress.at(-1), 'cloudflared 已就绪。');
  assert.equal((await fs.readdir(path.dirname(destination))).some((name) => name.startsWith('.download-')), false);
});

test('ensureCloudflared explains a persistent install failure and removes its temporary binary', async (t) => {
  const dir = await tempDir(t);
  await assert.rejects(
    ensureCloudflared({
      dataDir: dir,
      env: { PATH: '' },
      platform: 'win32',
      arch: 'x64',
      fetchImpl: async () => new Response('verified binary'),
      verifyBinary: async () => true,
      renameImpl: async () => { throw Object.assign(new Error('still locked'), { code: 'EPERM' }); },
      retryDelaysMs: [0, 0],
      delayImpl: async () => {},
    }),
    (error) => error.code === 'BINARY_INSTALL_FAILED'
      && error.status === 500
      && error.message.includes('EPERM')
      && error.message.includes('LOCAL2OPEN_CLOUDFLARED'),
  );
  assert.deepEqual(await fs.readdir(path.join(dir, 'bin')), []);
});

test('ensureCloudflared verifies and moves a macOS archive binary', async (t) => {
  const dir = await tempDir(t);
  const server = http.createServer((req, res) => { res.end('tgz-bytes'); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  let extracted = false;
  const destination = await ensureCloudflared({
    dataDir: dir,
    env: { PATH: '' },
    platform: 'darwin',
    arch: 'arm64',
    fetchImpl: () => fetch(`http://127.0.0.1:${server.address().port}/binary`),
    extractArchive: async (archivePath, targetDir) => {
      extracted = true;
      assert.equal(await fs.readFile(archivePath, 'utf8'), 'tgz-bytes');
      await fs.writeFile(path.join(targetDir, 'cloudflared'), 'macho-binary');
    },
    verifyBinary: async (binary) => (await fs.readFile(binary, 'utf8')) === 'macho-binary',
  });
  assert.equal(extracted, true);
  assert.equal(destination, managedBinaryPath(dir, 'darwin'));
  assert.equal(await fs.readFile(destination, 'utf8'), 'macho-binary');
  if (process.platform !== 'win32') {
    assert.equal((await fs.stat(destination)).mode & 0o111, 0o111);
  }
});

test('ensureCloudflared reports an HTTP failure and leaves no partial files', async (t) => {
  const dir = await tempDir(t);
  await assert.rejects(
    ensureCloudflared({
      dataDir: dir,
      env: { PATH: '' },
      platform: 'linux',
      arch: 'x64',
      fetchImpl: async () => new Response('upstream error', { status: 503 }),
    }),
    (error) => error.code === 'DOWNLOAD_FAILED' && error.status === 502 && error.message.includes('503'),
  );
  assert.deepEqual(await fs.readdir(path.join(dir, 'bin')), []);
});

test('ensureCloudflared maps timeouts and network failures to friendly errors', async (t) => {
  const dir = await tempDir(t);
  const base = { dataDir: dir, env: { PATH: '' }, platform: 'linux', arch: 'x64' };
  await assert.rejects(
    ensureCloudflared({ ...base, fetchImpl: async () => { throw new TypeError('fetch failed'); } }),
    { code: 'DOWNLOAD_FAILED', status: 502 },
  );
  await assert.rejects(
    ensureCloudflared({ ...base, fetchImpl: async () => { throw new DOMException('timed out', 'TimeoutError'); } }),
    { code: 'DOWNLOAD_TIMEOUT', status: 502 },
  );
});

test('ensureCloudflared removes a download that fails version verification', async (t) => {
  const dir = await tempDir(t);
  const server = http.createServer((req, res) => { res.end('<html>proxy error page</html>'); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await assert.rejects(
    ensureCloudflared({
      dataDir: dir,
      env: { PATH: '' },
      platform: 'linux',
      arch: 'x64',
      fetchImpl: () => fetch(`http://127.0.0.1:${server.address().port}/binary`),
      verifyBinary: async () => false,
    }),
    { code: 'BINARY_INVALID', status: 502 },
  );
  assert.deepEqual(await fs.readdir(path.join(dir, 'bin')), []);
});

test('ensureCloudflared reports failed archive extraction cleanly', async (t) => {
  const dir = await tempDir(t);
  const server = http.createServer((req, res) => { res.end('not-a-tarball'); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await assert.rejects(
    ensureCloudflared({
      dataDir: dir,
      env: { PATH: '' },
      platform: 'darwin',
      arch: 'x64',
      fetchImpl: () => fetch(`http://127.0.0.1:${server.address().port}/binary`),
      extractArchive: async () => { throw new Error('bad archive'); },
    }),
    { code: 'DOWNLOAD_FAILED' },
  );
  assert.deepEqual(await fs.readdir(path.join(dir, 'bin')), []);
});

test('cancelling cloudflared download aborts the HTTP stream and removes partial files', async (t) => {
  const dir = await tempDir(t);
  const controller = new AbortController();
  const result = ensureCloudflared({
    dataDir: dir,
    env: { PATH: '' },
    platform: 'linux',
    arch: 'x64',
    signal: controller.signal,
    fetchImpl: async (_url, { signal } = {}) => {
      assert.ok(signal);
      return new Response(new ReadableStream({
        start(stream) {
          stream.enqueue(Buffer.from('partial executable'));
          setTimeout(() => controller.abort(), 20);
        },
      }), { status: 200, headers: { 'content-length': '90000000' } });
    },
  });
  await assert.rejects(result, { code: 'PREPARATION_CANCELLED' });
  assert.deepEqual(await fs.readdir(path.join(dir, 'bin')), []);
});
