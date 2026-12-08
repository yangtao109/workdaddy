'use strict';

// 开机自启动（Windows）：唯一的「事实来源」是 HKCU\...\Run 下以产品名命名的
// 字符串值，值指向本安装目录的 launcher-hidden.vbs（wscript 无控制台入口）。
// 安装器可选项、面板开关、卸载脚本都读写这一个值，避免出现两套状态。
//
// 设计约束：
//  - 只操作自己命名的、且值形如 wscript + launcher-hidden.vbs 的启动项，
//    绝不删除同名但属于其他程序的值。
//  - 目标路径由运行时 __dirname 决定，不信任注册表的 InstallLocation，
//    避免旧版本把 Run 值写到错误安装目录的问题。
//  - 全程用户态（HKCU），不申请管理员权限、不弹 UAC。
//  - 用 UTF-8 base64 传参，避免中文路径/引号破坏 PowerShell 命令行。

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const RUN_PS_PATH = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';

function launcherScript() {
  return path.join(__dirname, 'launcher-hidden.vbs');
}

function wscriptBinary() {
  return path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'wscript.exe');
}

/** 与 scripts/win/workdaddy.iss 的 AutostartCommand() 完全一致 */
function expectedValue() {
  return '"' + wscriptBinary() + '" //nologo "' + launcherScript() + '"';
}

function isOurValue(value) {
  if (!value) return false;
  const lower = String(value).toLowerCase();
  return lower.includes('launcher-hidden.vbs') && lower.includes('wscript');
}

function normalizeValue(value) {
  return String(value || '').replace(/"/g, '').replace(/\//g, '\\').toLowerCase().trim();
}

function b64(text) {
  return Buffer.from(String(text), 'utf8').toString('base64');
}

function psDecode(variable, encoded) {
  return `$${variable}=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'));`;
}

function runPowerShell(script) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message).trim()));
      resolve(String(stdout || '').trim());
    });
  });
}

function readRunValue(name) {
  const script = psDecode('n', b64(name)) +
    `$v=(Get-ItemProperty -Path '${RUN_PS_PATH}' -Name $n -ErrorAction SilentlyContinue).$n;` +
    `if($v){[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$v))}else{''}`;
  return runPowerShell(script).then((out) => out ? Buffer.from(out, 'base64').toString('utf8') : null);
}

function writeRunValue(name, value) {
  const script = psDecode('n', b64(name)) + psDecode('v', b64(value)) +
    `New-ItemProperty -Path '${RUN_PS_PATH}' -Name $n -Value $v -PropertyType String -Force | Out-Null`;
  return runPowerShell(script);
}

function deleteRunValue(name) {
  const script = psDecode('n', b64(name)) +
    `Remove-ItemProperty -Path '${RUN_PS_PATH}' -Name $n -ErrorAction SilentlyContinue`;
  return runPowerShell(script);
}

function isSupported() {
  return process.platform === 'win32';
}

function baseState(installName) {
  return {
    supported: isSupported(),
    platform: process.platform,
    targetName: String(installName || 'WorkDaddy'),
    expected: isSupported() ? expectedValue() : null,
    value: null,
    enabled: false,
    valid: false,
    foreign: false,
    error: null,
  };
}

/**
 * 读取当前自启动状态。
 * enabled：存在我们格式的启动项；valid：该项指向当前运行中的安装目录。
 * foreign：同名启动项存在但不是我们写的（不再自动覆盖或删除）。
 */
function getState(options) {
  const opts = options || {};
  const name = String(opts.installName || 'WorkDaddy');
  const state = baseState(name);
  if (!isSupported()) return Promise.resolve(state);
  if (!fs.existsSync(launcherScript())) {
    return Promise.resolve({ ...state, supported: false, error: '未找到隐藏启动入口 launcher-hidden.vbs' });
  }
  return readRunValue(name).then((value) => {
    if (!value) return state;
    state.value = value;
    if (!isOurValue(value)) {
      state.foreign = true;
      return state;
    }
    state.enabled = true;
    state.valid = normalizeValue(value) === normalizeValue(state.expected);
    return state;
  }).catch((e) => ({ ...state, error: e.message }));
}

/** 设置自启动；返回设置后的真实状态。失败时抛错，由调用方转成 5xx。 */
function setEnabled(enabled, options) {
  const opts = options || {};
  const name = String(opts.installName || 'WorkDaddy');
  if (!isSupported()) return Promise.reject(new Error('当前系统不支持开机自启动'));
  return getState(opts).then((state) => {
    if (state.error) throw new Error(state.error);
    if (state.foreign) throw new Error('同名启动项由其他程序占用，未作修改');
    if (enabled) {
      return writeRunValue(name, state.expected).then(() => getState(opts));
    }
    if (!state.enabled) return Promise.resolve(state);
    return deleteRunValue(name).then(() => getState(opts));
  });
}

module.exports = {
  isSupported,
  expectedValue,
  isOurValue,
  getState,
  setEnabled,
};
