#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['bin', 'src', 'scripts', 'examples', 'test'];
const files = [];

async function collect(relative) {
  for (const entry of await readdir(path.join(ROOT, relative), { withFileTypes: true })) {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) await collect(child);
    else if (/\.(?:m?js)$/.test(entry.name)) files.push(child);
  }
}

for (const dir of ROOTS) await collect(dir);
files.sort();

for (const file of files) {
  const checked = spawnSync(process.execPath, ['--check', path.join(ROOT, file)], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (checked.status !== 0) {
    process.stderr.write(checked.stderr || checked.stdout || `语法检查失败：${file}\n`);
    process.exit(checked.status ?? 1);
  }
}

console.log(`语法检查通过：${files.length} 个 JavaScript 文件。`);
