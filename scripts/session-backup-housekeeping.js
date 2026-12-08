'use strict';

// WorkBuddy 会在每个会话目录下保存「文件修改前快照」（modify_backup_v2 + .modify_backup_meta），
// 用于撤销/回滚。它按被改动的文件全量留底，一旦某次会话移动/删除了大体积二进制目录
// （例如清理 C 盘时搬走微信、飞书、CUDA 的 exe/dll），单个会话就会在 C 盘留下十几 GB
// 且不会过期。本模块提供按会话看的体积体检与超限回收。
//
// 只删除「修改前备份」本身，不触碰会话消息、任务、产物；因此代价是该会话的历史撤销能力，
// 而不是会话内容。为避免和工作中的写入撞车，只处理超过 minAgeMs 未变动的目录。

const fs = require('fs');
const path = require('path');

const DEFAULT_LIMIT_BYTES = 2 * 1024 * 1024 * 1024;
const DEFAULT_MIN_AGE_MS = 60 * 60 * 1000;
const SCAN_CAP_FACTOR = 1.25;

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function isDisabled() {
  const raw = String(process.env.WORKDADDY_NO_BACKUP_PRUNE || '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

function limitBytes(options = {}) {
  const mb = positiveNumber(options.limitMb || process.env.WORKDADDY_BACKUP_LIMIT_MB, 0);
  if (mb > 0) return Math.round(mb * 1024 * 1024);
  return DEFAULT_LIMIT_BYTES;
}

async function directoryBytes(dir, capBytes) {
  let bytes = 0;
  let files = 0;
  let capped = false;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = await fs.promises.readdir(current, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const entry of entries) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) { stack.push(target); continue; }
      if (!entry.isFile()) continue;
      try {
        const stat = await fs.promises.lstat(target);
        bytes += stat.size;
        files += 1;
      } catch (_) {}
      if (bytes > capBytes) { capped = true; return { bytes, files, capped }; }
    }
  }
  return { bytes, files, capped };
}

async function listSessionDirs(dataRoot) {
  const root = path.join(dataRoot, 'workspace', 'sessions');
  let entries;
  try {
    entries = await fs.promises.readdir(root, { withFileTypes: true });
  } catch (_) {
    return [];
  }
  return entries.filter(entry => entry.isDirectory()).map(entry => entry.name);
}

async function measureSessionBackup(dataRoot, id, capBytes) {
  const base = path.join(dataRoot, 'workspace', 'sessions', id);
  const backupDir = path.join(base, 'modify_backup_v2');
  let stat;
  try {
    stat = await fs.promises.lstat(backupDir);
  } catch (_) {
    return null;
  }
  if (!stat.isDirectory()) return null;
  const measured = await directoryBytes(backupDir, capBytes);
  return { id, dir: base, backupDir, bytes: measured.bytes, files: measured.files, capped: measured.capped, mtimeMs: stat.mtimeMs };
}

// 只报告，不删除。用于界面/诊断，成本是每个会话一遍目录遍历。
async function scanSessionBackups(dataRoot, options = {}) {
  const cap = limitBytes(options) * SCAN_CAP_FACTOR;
  const ids = await listSessionDirs(dataRoot);
  const rows = [];
  for (const id of ids) {
    const row = await measureSessionBackup(dataRoot, id, cap);
    if (row && row.files > 0) rows.push(row);
  }
  rows.sort((a, b) => b.bytes - a.bytes);
  return rows;
}

// 超过上限的会话整份回收修改备份（先删索引再删快照，避免留下指向空快照的撤销项）。
// 返回被清理的会话与释放字节数，调用方负责记日志。
async function pruneSessionBackups(dataRoot, options = {}) {
  const limit = limitBytes(options);
  const minAgeMs = positiveNumber(options.minAgeMs, DEFAULT_MIN_AGE_MS);
  const result = { limited: limit, scanned: 0, pruned: [], skipped: [], freedBytes: 0, disabled: isDisabled() };
  if (result.disabled) return result;
  const now = Date.now();
  const cap = Math.round(limit * SCAN_CAP_FACTOR);
  const ids = await listSessionDirs(dataRoot);
  for (const id of ids) {
    result.scanned += 1;
    const row = await measureSessionBackup(dataRoot, id, cap);
    if (!row || row.bytes <= limit) continue;
    // 正在写入的会话不动：目录 mtime 近期被改过就留到下一轮。
    if (now - row.mtimeMs < minAgeMs) {
      result.skipped.push({ id, reason: 'recent', bytes: row.bytes });
      continue;
    }
    try {
      await fs.promises.rm(path.join(row.dir, '.modify_backup_meta'), { recursive: true, force: true });
      await fs.promises.rm(row.backupDir, { recursive: true, force: true });
      result.pruned.push({ id, bytes: row.bytes, files: row.files, capped: row.capped === true });
      result.freedBytes += row.bytes;
    } catch (error) {
      result.skipped.push({ id, reason: 'error', error: String(error && error.message || error).slice(0, 160) });
    }
  }
  return result;
}

module.exports = {
  DEFAULT_LIMIT_BYTES,
  DEFAULT_MIN_AGE_MS,
  scanSessionBackups,
  pruneSessionBackups,
};
