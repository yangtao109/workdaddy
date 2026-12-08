#!/usr/bin/env node
/**
 * WorkDaddy Windows watchdog.
 *
 * The loopback lock belongs to the OS and disappears automatically when this
 * process exits. watchdog.pid is only a hint for the native install helper;
 * it is never trusted on its own for process termination.
 */
'use strict';

const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { getProfile, profileDataDir } = require('./profiles.js');

const PROFILE_ID = process.env.WBSWITCH_PROFILE || 'workbuddy-cn';
const PROFILE = getProfile(PROFILE_ID);
const DATA_DIR = process.env.WBSWITCH_DATA_DIR || profileDataDir(PROFILE);
const PID_FILE = path.join(DATA_DIR, 'watchdog.pid');
const LOG_FILE = path.join(DATA_DIR, 'watchdog.log');
const DAEMON_FILE = path.join(__dirname, 'daemon.js');
const LOCK_PORT = ({'workbuddy-cn':47932,'workbuddy-ai':47933,'codebuddy-cn':47934,'codebuddy-intl':47935})[PROFILE.id];
const UPDATE_PENDING_FILE = path.join(DATA_DIR, 'update', 'pending.json'); // 静默更新进行中标记
const UPDATE_JOURNAL_FILE = path.join(DATA_DIR, 'update', 'update-journal.json');

let child = null;
let stopping = false;
let restartDelay = 3000;

// 静默更新期间 daemon 会主动退出释放文件锁；此时 watchdog 不能把它复活，
// 否则会抢占 47832 端口、占用安装目录文件，导致 apply-update.ps1 替换失败。
// 标记由 apply-update.ps1 在 finally 中删除；有活跃更新进程或标记未过期时一律跳过重启。
function updateProcessIsActive(pid) {
  if (process.platform !== 'win32' || !Number.isSafeInteger(pid) || pid <= 0) return false;
  const command = `Get-CimInstance Win32_Process -Filter \"ProcessId = ${pid}\" -ErrorAction SilentlyContinue | ` +
    `Where-Object { $_.Name -match '^(powershell|pwsh)(\\.exe)?$' -and $_.CommandLine -match '(?i)apply-update\\.ps1' } | ` +
    'Select-Object -First 1 ProcessId | ConvertTo-Json -Compress';
  const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], {
    encoding: 'utf8', timeout: 10000, windowsHide: true,
  });
  return !result.error && result.status === 0 && /ProcessId/.test(String(result.stdout || ''));
}

// 执行者（apply-update.ps1）异常退出、来不及写终态时，由 watchdog 做超时对账：
// 原子写 failed 终态，让面板拿到明确结果，也避免 daemon 重启后再次把 applying 结算。
function settleStaleUpdateJournal(reason) {
  try {
    const previous = fs.existsSync(UPDATE_JOURNAL_FILE)
      ? JSON.parse(fs.readFileSync(UPDATE_JOURNAL_FILE, 'utf8')) : {};
    if (previous && ['done', 'failed', 'rolled-back'].includes(previous.phase)) return;
    const next = {
      ...previous,
      phase: 'failed',
      message: '更新中断，已保留旧版本',
      error: reason,
      seq: (Number(previous.seq) || 0) + 1,
      updatedAt: new Date().toISOString(),
    };
    const temporary = UPDATE_JOURNAL_FILE + '.tmp.' + process.pid;
    fs.writeFileSync(temporary, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(temporary, UPDATE_JOURNAL_FILE);
  } catch (error) {
    log('写入更新中断终态失败: ' + error.message);
  }
}

function updatePendingIsActive() {
  if (!fs.existsSync(UPDATE_PENDING_FILE)) return false;
  // 执行者已把 journal 写到终态时，pending.json 只是残留标记，不该继续阻塞重启。
  try {
    const journal = JSON.parse(fs.readFileSync(UPDATE_JOURNAL_FILE, 'utf8'));
    if (journal && ['done', 'failed', 'rolled-back'].includes(journal.phase)) {
      try { fs.unlinkSync(UPDATE_PENDING_FILE); } catch (_) {}
      log('更新 journal 已到终态，清理 pending.json 并恢复守护');
      return false;
    }
  } catch (_) {}
  let pending = null;
  try { pending = JSON.parse(fs.readFileSync(UPDATE_PENDING_FILE, 'utf8')); } catch (_) {}
  const attemptId = pending && typeof pending.attempt === 'string' ? pending.attempt : '';
  let attempt = null;
  try {
    const attemptFile = path.join(path.dirname(UPDATE_PENDING_FILE), 'last-attempt.json');
    attempt = JSON.parse(fs.readFileSync(attemptFile, 'utf8'));
  } catch (_) {}
  // last-attempt.json 里的主键是 id（不是 attemptId），此前字段名写错会让进程探测恒为 false。
  const scriptPid = Number(attempt && attempt.id === attemptId ? attempt.scriptPid : 0);
  if (updateProcessIsActive(scriptPid)) return true;
  let markedAt = pending && Date.parse(pending.at);
  if (!Number.isFinite(markedAt)) {
    try { markedAt = fs.statSync(UPDATE_PENDING_FILE).mtimeMs; } catch (_) {}
  }
  // 正常更新最长约 90 秒（替换 + 60 秒 daemon 就绪轮询）；5 分钟足够宽裕，
  // 又不会让「脚本崩了但 pending.json 还在」把守护阻塞太久。
  const gracePeriodMs = 5 * 60 * 1000;
  if (Number.isFinite(markedAt) && Date.now() - markedAt < gracePeriodMs) return true;
  settleStaleUpdateJournal('更新执行者已退出且未写入终态，超时对账判定为失败');
  try {
    fs.unlinkSync(UPDATE_PENDING_FILE);
    log('已按超时对账写 failed 终态并清理 pending.json，继续启动 daemon');
  } catch (error) {
    log('清理过期 pending.json 失败: ' + error.message);
    return true;
  }
  return false;
}

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.join(' ')}\n`;
  try { fs.appendFileSync(LOG_FILE, line); } catch (_) {}
  try { process.stdout.write(line); } catch (_) {}
}

function writePidFile() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const temporary = PID_FILE + '.tmp.' + process.pid;
  fs.writeFileSync(temporary, String(process.pid), 'utf8');
  try {
    fs.renameSync(temporary, PID_FILE);
  } catch (_) {
    try { fs.unlinkSync(PID_FILE); } catch (_) {}
    fs.renameSync(temporary, PID_FILE);
  }
}

function removePidFile() {
  try {
    if (Number(fs.readFileSync(PID_FILE, 'utf8').trim()) === process.pid) fs.unlinkSync(PID_FILE);
  } catch (_) {}
}

function startDaemon() {
  if (stopping) return;
  const args = ['--experimental-sqlite', DAEMON_FILE];
  log('启动 daemon: ' + process.execPath + ' ' + args.join(' '));
  child = spawn(process.execPath, args, { stdio: 'ignore', windowsHide: true, env: process.env });
  child.on('error', (error) => log('daemon 启动错误: ' + error.message));
  child.on('exit', (code, signal) => {
    child = null;
    if (stopping) {
      log('daemon 已退出（watchdog 停止中）');
      return;
    }
    if (updatePendingIsActive()) {
      log('检测到静默更新标记 pending.json，跳过自动重启 daemon（等待 apply-update.ps1 完成替换）');
      return;
    }
    const delay = restartDelay;
    log('daemon 退出 code=' + code + ' signal=' + signal + '，' + delay + 'ms 后重启');
    setTimeout(startDaemon, delay);
    restartDelay = Math.min(restartDelay * 2, 60000);
  });
  setTimeout(() => { restartDelay = 3000; }, 60000);
}

function shutdown() {
  if (stopping) return;
  stopping = true;
  log('watchdog 收到停止信号，结束 daemon');
  if (child) {
    try { child.kill(); } catch (_) {}
  }
  setTimeout(() => {
    removePidFile();
    try { lockServer.close(); } catch (_) {}
    process.exit(0);
  }, 800);
}

const lockServer = net.createServer();
lockServer.unref();
lockServer.once('error', (error) => {
  if (error && error.code === 'EADDRINUSE') {
    log('当前 profile 的 watchdog 已在运行，本实例退出');
    process.exit(0);
  }
  throw error;
});
lockServer.listen({ host: '127.0.0.1', port: LOCK_PORT, exclusive: true }, () => {
  writePidFile();
  log('watchdog 已获取回环单实例锁 port=' + LOCK_PORT + ' pid=' + process.pid);
  startDaemon();
});

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('exit', removePidFile);
