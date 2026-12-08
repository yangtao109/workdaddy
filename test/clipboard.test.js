const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(repoRoot, 'scripts', name), 'utf8').replace(/\r\n/g, '\n');

// WorkBuddy 的 file:// renderer 里 navigator.clipboard.writeText 在 clipboard-write
// 权限被拒时会「假成功」（resolve 但系统剪贴板不变），所以复制必须走 daemon。
test('daemon exposes a system clipboard endpoint with UTF-8 safe payload', () => {
  const daemon = read('daemon.js');
  assert.match(daemon, /req\.method === 'POST' && p === '\/api\/clipboard'/);
  assert.match(daemon, /function writeSystemClipboard\(text\)/);
  assert.match(daemon, /Set-Clipboard -Value \$t/);
  assert.match(daemon, /FromBase64String/);
  assert.match(daemon, /text\.length > 1024 \* 1024/);
  assert.match(daemon, /'pbcopy'/);
});

test('panel copy goes through daemon first and keeps a browser fallback', () => {
  const inject = read('inject.js');
  const fnStart = inject.indexOf('function copyPlainText(text) {');
  assert.ok(fnStart > 0, 'copyPlainText must exist');
  const fn = inject.slice(fnStart, fnStart + 700);
  assert.match(fn, /api\('\/api\/clipboard', \{/);
  assert.match(fn, /method: 'POST'/);
  assert.match(fn, /JSON\.stringify\(\{ text: text \}\)/);
  assert.match(fn, /catch\(function \(\) \{[\s\S]*copyPlainTextViaBrowser\(text\)/);
  assert.match(inject, /function copyPlainTextViaBrowser\(text\)/);
  assert.match(inject, /navigator\.clipboard\.writeText\(text\)/);
});

test('share-download button still uses the shared copy helper', () => {
  const inject = read('inject.js');
  const start = inject.indexOf("querySelector('#wbs-about-share-download')");
  assert.ok(start > 0, 'share-download button must exist');
  const handler = inject.slice(start, start + 700);
  assert.match(handler, /copyPlainText\(link\)/);
  assert.match(handler, /下载链接已复制，可直接分享/);
});
