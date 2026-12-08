# ADR-0006 运行时更新不再调用 Inno Setup

- 状态：**Implemented (released in 1.0.9)**，2026-11-30。修复已随 1.0.9
  发布到更新中心（release `rel_mx2pogqj_a081882472ca`，portable + setup 两资产）；
  本机安装仍是 1.0.7，端到端真机实测待用户手动安装 1.0.9 后进行。
- 日期：2026-11-30
- 触发：16:15 本机 1.0.6 → 1.0.7 真实「一键静默更新」失败

## 背景（实测证据链）

1. 1.0.6 点更新 → 下载 Setup 1.0.7 → SHA-256 校验通过 → `apply-update.ps1` 启动，
   停掉 WorkBuddy 与 watchdog → `/VERYSILENT` 跑 Setup，**返回 code=0**。
2. 注册表却显示 `DisplayVersion=1.0.7 / InstallLocation=E:\WorkDaddy\` ——
   Inno Setup 升级沿用了注册表里早先记录的目录，把新版**装进了工作区**。
3. 实际运行目录是 `C:\Users\admin\AppData\Local\Programs\WorkDaddy`，
   文件时间戳仍停在 11-27，一个文件都没被替换。
4. 脚本对着旧目录轮询 `/api/status` 等新版本，60 秒持续报
   「daemon version 不匹配」，最终 FAILED。
5. Setup 分支从不置 `$backupMade`，`catch` 里的 `Rollback-App` 永远不会执行；
   而它已经把 WorkBuddy / watchdog / daemon 全停了，失败只能靠进程自己复活。

三个逻辑漏洞：落盘目录不可控（既没传 `/DIR` 也没检查装到哪）；
成功判据太弱（只轮询端口，不核对磁盘版本）；Setup 分支没有备份回滚。

## 决策（2026-11-30 实际落地范围）

- `selectUpdateAsset()` 在 Windows **优先 portable ZIP**，Setup.exe 仅作历史发布兑底。
  自动更新不再触发 Inno Setup，从根上避开注册表 `InstallLocation` 决策。
- 目标目录仍是**当前运行目录** `WORKDADDY_DIR_WIN`（`__dirname` 上一级）；
  `apply-update.ps1` 开头本来就有 `Test-SameWindowsPath` 脚本位置校验。
- 复用已有的 zip 分支：`Move-Item AppDir → AppDir.old` 备份 → 解压 →
  删除 `WorkDaddy.portable` 标记（否则 daemon 会判定为便携版并拒绝后续更新）→
  `robocopy /MIR` → 补回安装版独有的卸载程序 → 启动 `launcher-hidden.vbs` →
  `Assert-DaemonStatusIdentity` 校验版本 / BUILD_ID / daemon 脚本路径，失败自动回滚。
- Setup 分支新增**装后磁盘版本校验**：exit 0 但目标目录版本不符时立即失败，
  不再白等 60 秒端口轮询。
- **未做**：版本化目录 `versions/<v>/`、原子 `current.json` 指针、launcher stub、
  回滚槽位 N−1。当前仍是「整目录替换 + `.old` 备份回滚」，属 P2 之后的下一阶段。

## 备选方案

| 方案 | 评价 |
|---|---|
| B 最小改动：Setup 加 `/DIR` + 装后磁盘版本校验 + Setup 分支备份回滚 | 改动小，但仍受注册表/卸载项影响，可作为 P0 临时止血 |
| A 版本化目录 + 原子指针 | 推荐目标态，与业界做法一致，工作量较大 |
| 维持现状，只把超时从 60 秒改短 | 不解决装错目录，只是更快失败 |

## P0 止血（已执行）

自动更新资产由 `setup` 改 `portable`，走 `apply-update.ps1` 已有的 zip 分支，
并补上「去掉便携标记 / 补回卸载程序 / 装后磁盘版本校验」三处必须的保护。

## 后果

- 本机 16:15 之后是**手工**补齐到 1.0.7（从固定下载链接取 portable 包，
  只覆盖 3 个差异文件），不是一键更新生效。
- **自举问题**：线上 1.0.8 及更早、本机 1.0.7 的更新器仍固定选 Setup.exe，
  服务端发 1.0.9 也不会改变旧客户端行为。必须先手动安装（或热修复）一次
  含新逻辑的版本，之后一键更新才会走 portable + journal 链路。
  1.0.9 已发布；用户手动安装前请勿在旧客户端点「立即更新」。
  这是本次修复无法通过一次 OTA 自动传达给用户的原因。
- 误装到 `E:\WorkDaddy\` 的产物已归档到 `_archive/misinstalled-1.0.7/`，
  卸载三件套保留原位（注册表卸载项仍指向它们）。
- 落地后须补测「注册表 InstallLocation ≠ 运行目录」的 CI 回归。

## 何时重新评估

与 0005 同一批实施；若先做 B 方案止血，需记录何时切换到 A。
