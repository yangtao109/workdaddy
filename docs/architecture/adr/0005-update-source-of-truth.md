# ADR-0005 更新状态以落盘 journal 为唯一事实来源

- 状态：**Partial**，2026-11-30。journal、启动对账、真实进度与终态卡片已落地；
  SSE 事件流、版本化目录与回滚槽位延后。
- 日期：2026-11-30
- 触发：用户反馈「更新状态栏太丑」+「更新后自动重启并没有更新成功」

## 背景

现有链路里发起者、执行者、观察者没有共享事实：

- `updateState` 只是 daemon 的**内存对象**；
- `last-attempt.json` 只写 `started`，不写终态；
- 安装结果只落在 `apply.log` 文本，前端完全不消费；
- daemon 发起更新后 800ms `process.exit(0)`，UI 的轮询对象直接消失；
- 面板只能靠 `s.version !== WBS_VERSION` 猜结果，猜不到就转 120 秒假重启流程。

于是 UI 只能用编造的进度和刷日志填补不确定性：`REBOOT_STEPS` 按经过时间
编 12/30/55/80/95%，`appendUpdateLog()` 每秒一行带时间戳、留 80 行（6 秒成墙），
状态枚举里的 `done` 从未赋值，前端另有一套 `rebooting` 词汇。
**「丑」不是审美问题，是缺少事实来源的功能缺失。**

## 决策（待实施）

1. `update-journal.json` 原子写、`seq` 递增，字段含
   `phase / targetVersion / installDir / attempt / error / updatedAt`。
   **只有它能定义状态**，UI 只读不推断。
2. 状态机：`idle → checking → available → downloading → verifying →
   staged → applying → boot → healthy → done`，失败分支 `failed → rolled-back`。
   `staged` 是可停留态（「重启后生效」）。
3. 每次跃迁先写盘、再发 SSE 事件；进度来自**真实字节数**，不来自时钟。
4. Boot Verifier：daemon 启动读 journal 对账，`applying/boot` 崩溃后能续做或判定失败。
5. 成功判据三重校验：磁盘 `DAEMON_VERSION` == journal `targetVersion` ==
   `/api/status.version`，且 `installDir` 与当前运行目录一致；不满足立即
   `failed + rollback`，不再白等 60 秒。
6. UI：四阶段条 + 真实进度 + 终态卡片 + 折叠事件，红色只用于失败终态。

## 已落地 / 未落地（2026-11-30）

已落地：`update-journal.json` 原子写（`seq` / `phase` / `targetVersion` /
`installDir` / `error`）；daemon 在下载、校验、应用各阶段写盘，
`apply-update.ps1` 写 `done` / `failed` / `rolled-back` 终态；
daemon 启动时 `reconcileUpdateJournal()` 用「当前进程实际版本」对账，
所以装错目录不会被误报成功；`/api/update-status` 暴露 `journal` 与 `installDir`。
前端四阶段条、真实字节进度、终态卡片、折叠事件，删掉 `REBOOT_STEPS` 假进度
与每秒时间戳日志墙。

未落地：SSE 事件推送（仍为 1 秒轮询）、版本化目录与 N−1 回滚槽位、
端到端签名、灰度与差分下载。

## 业界依据

Squirrel.Windows（版本目录 + `.not-finished` 标记）、electron-updater（事件流 +
`update-downloaded` 下次启动生效）、VS Code（后台下载 + 重启生效）、
Firefox MAR（`update.status` 落盘 + 回滚）、Chrome Omaha（原子 `current` 指针 +
pingback）。共性：下载与应用解耦、journal 持久化、进度来自事件、自检失败自动回滚。

## 后果

- 需要动 daemon 状态机、注入面板、watchdog 与 apply 脚本，属于 P1 工作量，
  建议与 0006 一起做，避免两次改同一块。
- 落地后需补三条从未覆盖的回归：安装目录不一致、exit 0 但文件未变、
  更新窗口期 watchdog 用旧版复活。

## 何时重新评估

实施前先确认是否同时上 0006 的版本化目录替换协议，两者共享 installDir 语义。
