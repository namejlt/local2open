import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../src/public/index.html', import.meta.url), 'utf8');
const app = await readFile(new URL('../src/public/app.js', import.meta.url), 'utf8');

test('public HTML has unique ids and every app lookup resolves', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
  assert.deepEqual(duplicates, [], '页面不应包含重复 id，否则 getElementById 可能拿到隐藏的表单控件');

  const lookups = [...app.matchAll(/\$\('([^']+)'\)/g)].map((match) => match[1]);
  assert.ok(lookups.length > 20);
  const missing = [...new Set(lookups)].filter((id) => !ids.includes(id));
  assert.deepEqual(missing, [], '浏览器脚本引用的每个 id 都必须存在于页面中');
});

test('the public address and the named hostname input use distinct elements', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(ids.filter((id) => id === 'public-url').length, 1);
  assert.ok(ids.includes('named-public-host'));
  assert.match(html, /<a class="public-url" id="public-url"/);
  assert.match(html, /<input id="named-public-host" name="publicUrl"/);
  assert.match(app, /publicHost: \$\('named-public-host'\)/);
  assert.match(app, /publicUrl: \$\('public-url'\)/);
});
