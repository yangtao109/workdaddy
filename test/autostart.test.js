'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(repoRoot, 'scripts', name), 'utf8').replace(/\r\n/g, '\n');
const readRoot = (name) => fs.readFileSync(path.join(repoRoot, name), 'utf8').replace(/\r\n/g, '\n');

// 开机自启动必须只有一个事实来源：HKCU Run 里以产品名命名的值。
// 历史上曾经出现过「手工注册的计划任务 + cmd.exe」导致登录时弹出常驻黑窗，
// 且安装器 / 卸载脚本 / 面板各写各的启动项，这组用例防止回归。
test('autostart module owns a single windowless Run value', () => {
  const mod = read('autostart.js');
  assert.match(mod, /HKCU:\\+Software\\+Microsoft\\+Windows\\+CurrentVersion\\+Run/);
  assert.match(mod, /launcher-hidden\.vbs/);
  assert.match(mod, /wscript\.exe/);
  assert.match(mod, /New-ItemProperty/);
  assert.match(mod, /Remove-ItemProperty/);
  assert.match(mod, /isOurValue/);
  assert.match(mod, /foreign/);
  assert.doesNotMatch(mod, /Register-ScheduledTask|schtasks|cmd\.exe/);
});

test('autostart value format matches the installer entry', () => {
  const mod = read('autostart.js');
  const iss = read('win/workdaddy.iss');
  assert.match(mod, /\/\/nologo/);
  assert.match(iss, /\/\/nologo/);
  assert.match(iss, /\{sys\}\\wscript\.exe/);
  assert.match(iss, /\{app\}\\scripts\\launcher-hidden\.vbs/);
  assert.match(iss, /\[Tasks\]/);
  assert.match(iss, /Name: "autostart"/);
  assert.match(iss, /Flags: unchecked/);
  assert.match(iss, /Tasks: autostart/);
  assert.match(iss, /uninsdeletevalue/);
  assert.match(iss, /RemoveOwnAutostart\(\)/);
});

test('autostart module rejects foreign entries and exposes state shape', () => {
  const autostart = require(path.join(repoRoot, 'scripts', 'autostart.js'));
  const expected = autostart.expectedValue();
  assert.match(expected, /launcher-hidden\.vbs/);
  assert.match(expected, /wscript\.exe/);
  assert.equal(autostart.isOurValue(expected), true);
  assert.equal(autostart.isOurValue('C:\\SomeOtherApp\\bootstrap.exe'), false);
  assert.equal(autostart.isOurValue(null), false);
  assert.equal(typeof autostart.getState, 'function');
  assert.equal(typeof autostart.setEnabled, 'function');
  assert.equal(autostart.isSupported(), process.platform === 'win32');
});

test('daemon exposes /api/autostart without making it a public route', () => {
  const daemon = read('daemon.js');
  assert.match(daemon, /const autostart = require\('\.\/autostart\.js'\)/);
  assert.match(daemon, /p === '\/api\/autostart'/);
  assert.match(daemon, /autostart\.getState\(\{ installName: WORKDADDY_INSTALL_NAME \}\)/);
  assert.match(daemon, /autostart\.setEnabled\(enabled, \{ installName: WORKDADDY_INSTALL_NAME \}\)/);
  // 写操作必须带面板 token，不能把 /api/autostart 放进 PUBLIC_API_PATHS。
  const publicBlock = daemon.slice(daemon.indexOf('const PUBLIC_API_PATHS'), daemon.indexOf('function isAllowedApiOrigin'));
  assert.doesNotMatch(publicBlock, /\/api\/autostart/);
});

test('about page has a startup switch wired to /api/autostart', () => {
  const inject = read('inject.js');
  assert.match(inject, /id="wbs-autostart-switch"/);
  assert.match(inject, /id="wbs-autostart-card"/);
  assert.match(inject, /api\('\/api\/autostart'\)/);
  assert.match(inject, /api\('\/api\/autostart', \{/);
  assert.match(inject, /JSON\.stringify\(\{ enabled: want \}\)/);
  assert.match(inject, /autostartSwitch\.checked = !want/);
  assert.match(inject, /'已开启开机自启动'/);
});

test('install and uninstall scripts no longer delete both profiles blindly', () => {
  const install = read('install-win.ps1');
  const uninstall = read('uninstall-win.ps1');
  assert.match(install, /\[switch\]\$AutoStart/);
  assert.match(install, /保持现有设置/);
  assert.doesNotMatch(install, /foreach \(\$runName in @\('WorkDaddy', 'WorkDaddy AI'\)\)/);
  assert.match(uninstall, /launcher-hidden\\\.vbs/);
  assert.doesNotMatch(uninstall, /foreach \(\$runName in @\('WorkDaddy', 'WorkDaddy AI'\)\)/);
});

test('own release version is 1.0.11 everywhere in the client', () => {
  const daemon = read('daemon.js');
  assert.match(daemon, /const DAEMON_VERSION = '1\.0\.11'/);
  assert.match(daemon, /const DAEMON_BUILD_ID = 'release-1\.0\.11'/);
  assert.match(daemon, /\/\/ 1\.0\.11：恢复「逐账号发送后精确删除本轮会话」/);
  assert.match(readRoot('README-使用说明.md'), /WorkDaddy 1\.0\.11/);
});

test('agent guide documents the startup contract', () => {
  const agents = readRoot('AGENTS.md');
  assert.match(agents, /Startup on login has exactly one source of truth/);
  assert.match(agents, /Never register a free-standing scheduled task/);
});
