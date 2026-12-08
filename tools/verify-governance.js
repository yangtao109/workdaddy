#!/usr/bin/env node
/**
 * WorkDaddy 规范可执行校验（P3）
 *
 * 把 AGENTS.md / ADR 里的硬规则变成 CI 能阻断的红线。
 * 默认纯静态、不联网；加 --release <version> 才会向更新中心比对 latestVersion。
 *
 *   node tools/verify-governance.js
 *   node tools/verify-governance.js --release 1.2.24
 *
 * 退出码：0 全部通过；1 有红线被破坏。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const results = [];

function check(name, fn) {
  try {
    const detail = fn();
    results.push({ ok: true, name, detail: detail || '' });
  } catch (err) {
    results.push({ ok: false, name, detail: String(err && err.message || err) });
  }
}

function fail(msg) { throw new Error(msg); }
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
function readBuf(rel) { return fs.readFileSync(path.join(ROOT, rel)); }
function exists(rel) { return fs.existsSync(path.join(ROOT, rel)); }

function walk(dir, out = []) {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return out;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (['.git', 'node_modules', 'runtime', 'release', '.tmp', '_archive'].includes(entry.name)) continue;
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) walk(rel, out);
    else out.push(rel);
  }
  return out;
}

// ---------------------------------------------------------------- 1. 依赖方向
// 公开版已移除自建分发后端（services/）与共享契约层（packages/），
// 客户端 scripts/ 必须是自包含的，不依赖任何仓库内后端实现。
check('客户端自包含（不依赖仓库内后端实现）', () => {
  const hits = [];
  for (const rel of walk('scripts').filter((f) => f.endsWith('.js'))) {
    if (/require\(\s*['"][^'"]*(services\/distribution|packages\/contracts)/.test(read(rel))) hits.push(rel);
  }
  if (hits.length) fail('客户端引用了已移除的后端/契约层：' + hits.join(', '));
  return 'scripts/ 下无 services/distribution / packages/contracts 引用';
});

// ---------------------------------------------------------------- 2. 版本线
let ownVersion = null;
check('版本线合法（内网 1.0.x / USCZJJ 公开版 1.2.x），官方基线仅作参考', () => {
  const daemon = read('scripts/daemon.js');
  const vm = daemon.match(/const\s+DAEMON_VERSION\s*=\s*'([^']+)'/);
  const bm = daemon.match(/const\s+DAEMON_BASE_WORKDADDY_VERSION\s*=\s*'([^']+)'/);
  if (!vm) fail('找不到 DAEMON_VERSION');
  if (!bm) fail('找不到 DAEMON_BASE_WORKDADDY_VERSION');
  ownVersion = vm[1];
  const isForkLine = /^1\.2\.\d+$/.test(vm[1]);
  const isInternalLine = /^1\.0\.\d+$/.test(vm[1]);
  if (!isForkLine && !isInternalLine) fail('DAEMON_VERSION 不是合法版本线（1.0.x / 1.2.x）：' + vm[1]);
  if (!/^1\.2\.\d+$/.test(bm[1])) fail('官方基线不是 1.2.x：' + bm[1]);
  if (vm[1] === bm[1]) fail('自有版本与官方基线不得相同');
  // 公开版回到 1.2.x 时必须有明确 fork 标识，且与官方基线可区分（严格大于基线）。
  if (isForkLine) {
    if (!/const\s+DAEMON_IS_FORK\s*=\s*true/.test(daemon)) fail('1.2.x 公开版缺少 DAEMON_IS_FORK 标识');
    const [vo, vb] = [vm[1], bm[1]].map((v) => v.split('.').map(Number));
    const gt = vo[0] > vb[0] || (vo[0] === vb[0] && (vo[1] > vb[1] || (vo[1] === vb[1] && vo[2] > vb[2])));
    if (!gt) fail('公开版版本必须严格大于官方基线 ' + bm[1]);
  }
  return `${isForkLine ? '公开版' : '内网版'} ${vm[1]} / 官方基线 ${bm[1]}`;
});

check('DAEMON_BUILD_ID 与自有版本同步', () => {
  if (!ownVersion) fail('版本未解析');
  const daemon = read('scripts/daemon.js');
  const m = daemon.match(/const\s+DAEMON_BUILD_ID\s*=\s*'([^']+)'/);
  if (!m) fail('找不到 DAEMON_BUILD_ID');
  if (!m[1].includes(ownVersion)) fail(`BUILD_ID ${m[1]} 未包含版本 ${ownVersion}`);
  return m[1];
});

// ---------------------------------------------------------------- 3. Windows cmd 换行
// 必须「纯 CRLF」：只判断「含不含 CRLF」会漏掉混合换行——1.2.24 发版时就因为
// Install-WorkDaddy.cmd 里混进 1 个裸 LF 被 Windows runner 拦下。裸 LF 会让
// cmd.exe 解析括号块失败，因此这里按裸 LF / 裸 CR 计数，>0 即判失败。
check('Windows .cmd 必须纯 CRLF（不允许混合换行）', () => {
  const cmds = walk('scripts').filter((f) => f.endsWith('.cmd'));
  if (!cmds.length) fail('未找到任何 .cmd');
  const broken = [];
  for (const f of cmds) {
    const buf = readBuf(f);
    const crlf = buf.toString('latin1').split('\r\n').length - 1;
    const bareLf = buf.toString('latin1').split('\n').length - 1 - crlf;
    const bareCr = buf.toString('latin1').split('\r').length - 1 - crlf;
    if (crlf === 0) broken.push(`${f}（纯 LF）`);
    else if (bareLf > 0 || bareCr > 0) broken.push(`${f}（混合：裸LF=${bareLf} 裸CR=${bareCr}）`);
  }
  if (broken.length) fail('cmd.exe 解析括号块会失败：' + broken.join(', '));
  return `${cmds.length} 个 .cmd 均为纯 CRLF`;
});

// ---------------------------------------------------------------- 6. 临时产物不入库
check('临时发布脚本 / 排查产物不入库', () => {
  const junk = walk('.').filter((f) =>
    /(^|\/)(publish|deploy)-[^/]*\.ps1$/i.test(f) ||
    /(^|\/)(Clipboard_Screenshot|download)\.png$/i.test(f) ||
    /(^|\/)update-debug\.log$/i.test(f));
  if (junk.length) fail('发现：' + junk.join(', '));
  return '无临时发布脚本 / 截图 / 调试日志';
});

// ---------------------------------------------------------------- 7. 规范入口
check('根 AGENTS.md 精简且路由完整', () => {
  const text = read('AGENTS.md');
  const lines = text.split(/\r?\n/).length;
  if (lines > 120) fail(`AGENTS.md ${lines} 行，超过 120 行上限；细则应下沉到 docs/agents/`);
  for (const marker of ['目录地图', '按任务读哪份文档', 'docs/architecture/adr']) {
    if (!text.includes(marker)) fail('缺少必需段落/路由：' + marker);
  }
  // 这两句是 test/autostart.test.js 的既有断言，精简时不能丢
  for (const phrase of [
    'Startup on login has exactly one source of truth',
    'Never register a free-standing scheduled task',
  ]) {
    if (!text.includes(phrase)) fail('删除了自启动契约原文：' + phrase);
  }
  return `${lines} 行，入口与硬规则完整`;
});

check('分层规范与 ADR 索引齐备', () => {
  const required = [
    'docs/agents/ui.md', 'docs/agents/release.md',
    'docs/agents/testing.md', 'docs/agents/security.md',
    'docs/agents/legacy-agent-guide.md',
    'docs/architecture/adr/README.md',
  ];
  const missing = required.filter((f) => !exists(f));
  if (missing.length) fail('缺失：' + missing.join(', '));
  const index = read('docs/architecture/adr/README.md');
  const adrFiles = walk('docs/architecture/adr').filter((f) => /^\d{4}-.*\.md$/.test(path.basename(f)));
  const unlisted = adrFiles.filter((f) => !index.includes(path.basename(f)));
  if (unlisted.length) fail('ADR 未登记到索引：' + unlisted.join(', '));
  return `${adrFiles.length} 份 ADR 全部登记`;
});

// ---------------------------------------------------------------- 8. 可选：线上版本比对
const releaseArg = process.argv.indexOf('--release');
const releaseVersion = releaseArg === -1 ? null : process.argv[releaseArg + 1];
if (releaseArg !== -1 && !releaseVersion) {
  results.push({ ok: false, name: '发布版本比对', detail: '--release 后需要版本号' });
}
if (releaseVersion && ownVersion && releaseVersion !== ownVersion) {
  results.push({ ok: false, name: '发布版本比对', detail: `期望 ${releaseVersion} 与包内 DAEMON_VERSION ${ownVersion} 不一致` });
}

// 线上版本比对分两条线：
//  - 内网 1.0.x：比对自建更新中心 latest（阻断）。
//  - 公开 1.2.x：更新源是 GitHub Releases。门禁跑在发布之前，此时最新 Release
//    必然还是上一版，阻断没有意义；因此只做信息性读取，不作为红线。
async function verifyUpdateCenter(expected) {
  // 公开仓库不内置任何自建/内网更新中心地址，必须由 CI 显式注入。
  const base = String(process.env.WORKDADDY_UPDATE_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!base) {
    results.push({ ok: false, name: '线上 latestVersion 比对', detail: '未设置 WORKDADDY_UPDATE_BASE_URL，内网线需显式提供更新中心地址' });
    return;
  }
  const url = `${base}/api/v1/updates/latest?profile=workbuddy-cn&platform=win32&arch=x64&currentVersion=1.0.0`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) fail(`更新中心返回 HTTP ${res.status}`);
    const body = await res.json();
    if (body.latestVersion !== expected) {
      fail(`线上 latestVersion=${body.latestVersion}，期望 ${expected}`);
    }
    results.push({ ok: true, name: '线上 latestVersion 比对', detail: `${base} → ${body.latestVersion}` });
  } catch (err) {
    results.push({ ok: false, name: '线上 latestVersion 比对', detail: String(err && err.message || err) });
  } finally {
    clearTimeout(timer);
  }
}

async function reportGithubLatest(expected) {
  const repo = process.env.WORKDADDY_GITHUB_REPO || 'USCZJJ/WorkDaddy';
  const url = `https://api.github.com/repos/${repo}/releases/latest`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) {
      results.push({ ok: true, name: 'GitHub Releases（信息性）', detail: `${repo} 尚无 Release（HTTP ${res.status}）` });
      return;
    }
    const body = await res.json();
    const latest = String(body.tag_name || '').replace(/^v/, '');
    const note = latest === expected
      ? `已发布 ${latest}`
      : `当前最新 ${latest || '未知'}，本次发布后应为 ${expected}`;
    results.push({ ok: true, name: 'GitHub Releases（信息性）', detail: `${repo} → ${note}` });
  } catch (err) {
    results.push({ ok: true, name: 'GitHub Releases（信息性）', detail: `读取失败，不阻断：${String(err && err.message || err)}` });
  } finally {
    clearTimeout(timer);
  }
}

(async () => {
  if (releaseVersion && (!ownVersion || releaseVersion === ownVersion)) {
    if (/^1\.2\.\d+$/.test(ownVersion || '')) await reportGithubLatest(releaseVersion);
    else await verifyUpdateCenter(releaseVersion);
  }

  for (const r of results) {
    const tag = r.ok ? 'PASS' : 'FAIL';
    console.log(`[${tag}] ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) {
    console.error('\n规范红线被破坏，请先修复再提交。');
    process.exit(1);
  }
})();
