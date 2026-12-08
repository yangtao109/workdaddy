'use strict';

const path = require('node:path');

// P2 groundwork：为 P5 的 scripts/ 物理搬迁提供统一路径解析入口。
// 目前 162 个测试与 23 个构建脚本仍写死 ../scripts/...，
// 迁移时先让它们逐个改用这里的 source()，再把 SOURCE_DIR 指向 apps/workdaddy/src。
const ROOT = path.resolve(__dirname, '..');

const SOURCE_DIR = process.env.WORKDADDY_SOURCE_DIR
  ? path.resolve(ROOT, process.env.WORKDADDY_SOURCE_DIR)
  : path.join(ROOT, 'scripts');

function source(file) {
  return path.join(SOURCE_DIR, file);
}

module.exports = {
  ROOT,
  SOURCE_DIR,
  source,
  daemonSource: () => source('daemon.js'),
  injectSource: () => source('inject.js'),
  launcherSource: () => source('win-launcher.js'),
  watchdogSource: () => source('watchdog.js'),
};
