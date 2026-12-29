import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { deflateRawSync } from 'node:zlib';

import { locateCpolar, managedBinaryPath } from '../src/binaries.js';
import {
  CPOLAR_RELEASE_BASE,
  CPOLAR_VERSION,
  cpolarDownloadUrl,
  cpolarReleaseAssetFor,
  ensureCpolar,
  extractCpolarArchive,
  extractZipEntry,
  serializeCpolarConfig,
  verifyCpolarBinary,
  writeCpolarConfig,
} from '../src/cpolar.js';

const AUTHTOKEN = 'AbCd+/0123456789-_SECRET';
const EXE = process.platform === 'win32' ? 'cpolar.exe' : 'cpolar';

async function temporaryDirectory(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'local2open-cpolar-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Small fixture writer for stored/deflated ZIP entries, independent of the production reader. */
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, method = 8 } of entries) {
    const raw = Buffer.from(data);
    const nameBytes = Buffer.from(name);
    const compressed = method === 8 ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc32(raw), 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + compressed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

test('cpolar release assets map supported platforms to the official portable ZIPs', () => {
  assert.deepEqual(cpolarReleaseAssetFor('win32', 'x64'), { asset: 'cpolar-stable-windows-amd64.zip', version: CPOLAR_VERSION });
  assert.deepEqual(cpolarReleaseAssetFor('linux', 'x64'), { asset: 'cpolar-stable-linux-amd64.zip', version: CPOLAR_VERSION });
  assert.deepEqual(cpolarReleaseAssetFor('linux', 'arm64'), { asset: 'cpolar-stable-linux-arm64.zip', version: CPOLAR_VERSION });
  assert.deepEqual(cpolarReleaseAssetFor('darwin', 'arm64'), { asset: 'cpolar-stable-darwin-arm64.zip', version: CPOLAR_VERSION });
  assert.equal(
    cpolarDownloadUrl('win32', 'x64'),
    `${CPOLAR_RELEASE_BASE}/${CPOLAR_VERSION}/cpolar-stable-windows-amd64.zip`,
  );
  assert.throws(() => cpolarReleaseAssetFor('win32', 'arm64'), { code: 'UNSUPPORTED_PLATFORM' });
  assert.throws(() => cpolarReleaseAssetFor('aix', 'ppc64'), { code: 'UNSUPPORTED_PLATFORM' });
});

test('ZIP extraction accepts stored/deflated files, rejects corruption, and ignores sibling paths', async (t) => {
  const archive = zip([
    { name: 'README.txt', data: 'official notes' },
    { name: 'bin/cpolar', data: 'stored executable', method: 0 },
    { name: '../outside/decoy.bin', data: 'must never be extracted' },
  ]);
  assert.equal((await extractZipEntry(archive, 'cpolar')).toString(), 'stored executable');
  assert.equal((await extractZipEntry(zip([{ name: 'cpolar.exe', data: 'deflated executable' }]), 'CPOLAR.EXE')).toString(), 'deflated executable');
  await assert.rejects(extractZipEntry(archive, 'missing'), /not found/);
  await assert.rejects(extractZipEntry(Buffer.from('not a zip'), 'cpolar'), /too small/);
  const corrupted = Buffer.from(archive);
  const dataOffset = archive.indexOf(Buffer.from('stored executable'));
  corrupted[dataOffset] ^= 0xff;
  await assert.rejects(extractZipEntry(corrupted, 'cpolar'), /checksum/);

  const dir = await temporaryDirectory(t);
  const archivePath = path.join(dir, 'cpolar.zip');
  await fs.writeFile(archivePath, archive);
  const extracted = await extractCpolarArchive(archivePath, dir, { platform: 'linux' });
  assert.equal(extracted, path.join(dir, 'cpolar'));
  assert.equal(await fs.readFile(extracted, 'utf8'), 'stored executable');
  assert.deepEqual((await fs.readdir(dir)).sort(), ['cpolar', 'cpolar.zip']);
});

test('ensureCpolar downloads the official archive, verifies it, installs it, and reuses it', async (t) => {
  const dataDir = await temporaryDirectory(t);
  const archive = zip([
    { name: EXE, data: 'portable binary' },
    { name: 'README.txt', data: 'sibling' },
  ]);
  const requests = [];
  const progress = [];
  const checked = [];
  const destination = managedBinaryPath(dataDir, process.platform, 'cpolar');
  const result = await ensureCpolar({
    dataDir,
    env: { PATH: '' },
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return new Response(archive, { status: 200, headers: { 'content-length': String(archive.length) } });
    },
    verifyBinary: async (binary) => {
      checked.push(binary);
      return true;
    },
    onProgress: (line) => progress.push(line),
    retryDelaysMs: [],
  });
  assert.equal(result, destination);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, cpolarDownloadUrl(process.platform, process.arch));
  assert.equal(requests[0].options.redirect, 'follow');
  assert.equal((await fs.readFile(destination, 'utf8')).length, 'portable binary'.length);
  assert.equal(path.basename(checked[0]), EXE);
  assert.match(progress[0], new RegExp(`官方下载客户端.*v${CPOLAR_VERSION.replaceAll('.', '\\.')}`));
  assert.equal(progress.at(-1), 'cpolar 已就绪。');
  assert.deepEqual((await fs.readdir(path.dirname(destination))).sort(), [EXE].sort(), 'no temporary download files remain');

  const reuse = await ensureCpolar({
    dataDir,
    env: { PATH: '' },
    fetchImpl: async () => assert.fail('an installed client must not be downloaded again'),
  });
  assert.equal(reuse, destination);
});

test('ensureCpolar cleans temporary files and reports network, invalid binary, and platform failures', async (t) => {
  const dataDir = await temporaryDirectory(t);
  const base = { dataDir, env: { PATH: '' }, retryDelaysMs: [] };
  await assert.rejects(
    ensureCpolar({ ...base, fetchImpl: async () => { throw new TypeError('fetch failed'); } }),
    (error) => error.code === 'DOWNLOAD_FAILED' && /LOCAL2OPEN_CPOLAR/.test(error.message),
  );
  await assert.rejects(
    ensureCpolar({ ...base, fetchImpl: async () => { throw new DOMException('timed out', 'TimeoutError'); } }),
    { code: 'DOWNLOAD_TIMEOUT' },
  );
  await assert.rejects(
    ensureCpolar({ ...base, fetchImpl: async () => new Response('missing', { status: 404, headers: { 'content-length': '7' } }) }),
    (error) => error.code === 'DOWNLOAD_FAILED' && /HTTP 404/.test(error.message),
  );

  const archive = zip([{ name: EXE, data: 'not really cpolar' }]);
  await assert.rejects(
    ensureCpolar({
      ...base,
      fetchImpl: async () => new Response(archive, { status: 200 }),
      verifyBinary: async () => false,
    }),
    (error) => error.code === 'BINARY_INVALID' && /LOCAL2OPEN_CPOLAR/.test(error.message),
  );
  const binDir = path.dirname(managedBinaryPath(dataDir, process.platform, 'cpolar'));
  assert.deepEqual(await fs.readdir(binDir), [], 'invalid binaries and partial downloads are cleaned up');

  await assert.rejects(
    ensureCpolar({ ...base, platform: 'aix', arch: 'ppc64', fetchImpl: async () => assert.fail('must not download') }),
    { code: 'UNSUPPORTED_PLATFORM' },
  );
  assert.equal(locateCpolar({ dataDir, env: { PATH: '', LOCAL2OPEN_CPOLAR: ' /custom/cpolar ' }, platform: 'linux' }), '/custom/cpolar');
});

test('cancelling cpolar download aborts the HTTP stream and removes partial files', async (t) => {
  const dataDir = await temporaryDirectory(t);
  const controller = new AbortController();
  const result = ensureCpolar({
    dataDir,
    env: { PATH: '' },
    retryDelaysMs: [],
    signal: controller.signal,
    fetchImpl: async (_url, { signal } = {}) => {
      assert.ok(signal, 'the download must receive a cancellation-aware signal');
      return new Response(new ReadableStream({
        start(stream) {
          stream.enqueue(Buffer.from('partial archive'));
          setTimeout(() => controller.abort(), 20);
        },
      }), { status: 200, headers: { 'content-length': '90000000' } });
    },
  });
  await assert.rejects(result, { code: 'PREPARATION_CANCELLED' });
  assert.deepEqual(await fs.readdir(path.dirname(managedBinaryPath(dataDir, process.platform, 'cpolar'))), [], 'aborted download leaves no partial archive or binary');
});

test('cpolar never fetches when cancellation is already requested', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(ensureCpolar({
    dataDir: 'unused',
    env: { PATH: '' },
    signal: controller.signal,
    fetchImpl: async () => assert.fail('a cancelled preparation must not start a download'),
  }), { code: 'PREPARATION_CANCELLED' });
});

test('verifyCpolarBinary requires a zero exit and a cpolar version response', async () => {
  const run = (closeCode, output, spawnError = null) => verifyCpolarBinary('/fake/cpolar', {
    spawnImpl: (_binary, args) => {
      assert.deepEqual(args, ['version']);
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      queueMicrotask(() => {
        if (spawnError) child.emit('error', spawnError);
        else {
          child.stdout.end(output);
          child.emit('close', closeCode);
        }
      });
      return child;
    },
  });
  assert.equal(await run(0, 'cpolar version 3.3.12\n'), true);
  assert.equal(await run(1, 'cpolar version 3.3.12\n'), false);
  assert.equal(await run(0, 'some other executable\n'), false);
  assert.equal(await run(0, '', new Error('ENOENT')), false);
});

test('cpolar YAML keeps credentials in a private file and rejects injection', async (t) => {
  const serialized = serializeCpolarConfig({ target: 'http://localhost:3000', tunnelToken: AUTHTOKEN });
  assert.match(serialized, /^authtoken: "AbCd\+\/0123456789-_SECRET"$/m);
  assert.match(serialized, /^region: cn$/m);
  assert.ok(serialized.includes('tunnels:\n  local2open:\n    proto: http\n    addr: "http://localhost:3000"\n'));
  assert.match(serialized, /^web_addr: 127\.0\.0\.1:0$/m);
  assert.throws(() => serializeCpolarConfig({ target: 'http://localhost:3000', tunnelToken: `${AUTHTOKEN}"\nwebsites: evil` }), TypeError);
  assert.throws(() => serializeCpolarConfig({ target: 'file:///etc/passwd', tunnelToken: AUTHTOKEN }), TypeError);

  const dir = await temporaryDirectory(t);
  const configPath = await writeCpolarConfig({ dataDir: dir, config: { target: 'http://localhost:3000', tunnelToken: AUTHTOKEN } });
  const secondPath = await writeCpolarConfig({ dataDir: dir, config: { target: 'http://localhost:3000', tunnelToken: AUTHTOKEN } });
  assert.notEqual(configPath, secondPath);
  assert.equal(path.dirname(configPath), path.join(dir, 'runtime'));
  assert.equal(await fs.readFile(configPath, 'utf8'), serialized);
  if (process.platform !== 'win32') {
    assert.equal((await fs.stat(configPath)).mode & 0o777, 0o600);
  }
});
