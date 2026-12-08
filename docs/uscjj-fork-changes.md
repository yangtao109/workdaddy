# USCZJJ 二开版改动说明

> 本文件说明本仓库相对**官方最后公开版本 `1.2.23`**（内部版本 `1.2.88`）做了哪些改动、为什么做。
> 面向两类读者：想知道自己装的东西和官方有什么差别的普通用户；想 review 或继续维护的开发者。
>
> 本仓库是**非官方 fork**，与原作者无关。WorkDaddy / WorkBuddy 名称与标识归原作者所有。
> 许可遵循 [AGPL-3.0](../LICENSE)。

## 一句话概括

官方仓库已从 GitHub 移除，代码停在 `1.2.23`。本仓库接过来继续维护：修掉新版本 WorkBuddy
下会「坏掉」的功能，补上一批官方没有的自动化与清理能力，把更新源换成任何人可自行核验的
GitHub Releases，并让 Windows / macOS / Linux 三端同版本一起发布。

版本号以**官方 tag 口径**递增：官方最后 tag 是 `1.2.23`，本仓库从 `1.2.24` 起独立往上走。
（早期曾用过「官方内部版本 + 1」的 `1.2.89`，该口径已废弃，见 [ADR-0007](architecture/adr/0007-public-fork-tag-version-line.md)。）

---

## 一、修复：WorkBuddy 5.12+ 账号显示「(已加密)」

**这是本 fork 存在的主要理由，也是唯一一处可以直接回馈上游的纯 bug 修复。**

- **现象**：升级到 WorkBuddy 5.12 后，面板里账号信息全部变成「(已加密)」，
  「登录新账号」连续读取失败，等于账号管理功能整体不可用。
- **根因**：WorkBuddy 5.12 改成了版本化安装目录。根目录的 `WorkBuddy.exe`
  只是个启动壳，以 `ELECTRON_RUN_AS_NODE` 方式运行脚本时不会暴露存储绑定，
  所以取不到解密密钥。真正的 Electron 主程序在 `versions/<版本>/WorkBuddy-app.exe`。
  官方代码的取钥候选列表里只有根目录那个壳，于是取钥失败 → 字段显示「(已加密)」。
- **修复**：`scripts/lib.js` 新增 `wdCompatVersionedExeCandidates()`，
  按版本号倒序扫描 `versions/*/WorkBuddy-app.exe` / `WorkBuddyAI-app.exe`，
  并**优先于**旧布局候选；旧布局（5.12 之前）仍保留原候选兜底，不影响老安装。
- **影响面**：只改候选顺序，不改解密逻辑，不改任何数据结构。

## 二、新增功能

### 1. 一键成长计划

官方只有零散的自动化任务，没有「把官方成长任务一次性做完」的能力。

- 新增 `scripts/growth-plane.js`：把官方成长任务抽象成数据化的 UI 动作表
  （发消息、装技能、用模板、召唤专家 / 专家团、发现应用、分享技能链接……），
  状态机严格按 **刷新 → 接取 → 执行 → 校验 → 领取** 推进。
- 新增 4 个内置任务（`scripts/builtin/automations/growth-one-click-*.json`）：
  当前账号 / 全部账号，各有「标准」与「完整」两档。
- **安全边界是硬约束**，不是提示：
  - 执行时优先切到 Hy4 限时免费模型，检测到服务端计数后**立即停止**剩余生成，降低 Token 消耗。
  - `scripts/growth-session-cleanup.js` 只删除**本轮运行自己创建的会话**，
    调用方必须传精确白名单，模块自己不会去「发现」或删除任何别的东西。
  - `scripts/growth-resource-cleanup.js` 只回滚本轮创建的技能等资源，
    依据是调用方给的确切台账（ledger），运行前就存在的一律不动。
  - 「分享技能给好友」任务**只复制链接到剪贴板**，不向任何好友发消息。
  - 等待类、人工类、失败类任务明确保留，不会假装完成。

### 2. 会话备份体积体检与回收

- 新增 `scripts/session-backup-housekeeping.js`。
- **解决的问题**：WorkBuddy 会在每个会话目录下留「文件修改前快照」
  （`modify_backup_v2` + `.modify_backup_meta`）用于撤销。它按被改动的文件全量留底，
  一旦某次会话搬走 / 删除了大体积二进制目录（清理 C 盘时搬微信、飞书、CUDA 的 exe/dll），
  单个会话就能在 C 盘留下十几 GB，而且**永不自动过期**。
- **做法**：按会话做体积体检，超限（默认 2 GB）且超过 1 小时未变动才回收。
  只删「修改前备份」本身，不碰会话消息、任务和产物——代价是该会话的历史撤销能力，
  不是会话内容。

### 3. 开机自启动产品化

- 新增 `scripts/autostart.js`。
- **唯一事实来源**是 `HKCU\...\Run` 下以产品名命名的字符串值，
  指向本安装目录的 `launcher-hidden.vbs`（wscript 无控制台入口）。
  安装器可选项、面板开关、卸载脚本都只读写这一个值，避免两套状态打架。
- 只操作「自己命名、且值形如 wscript + launcher-hidden.vbs」的启动项，
  **绝不删除同名但属于其他程序的值**。
- 目标路径由运行时 `__dirname` 决定，不信任注册表里的 `InstallLocation`
  （旧版本曾把 Run 值写到错误安装目录）。
- 全程用户态（HKCU），不申请管理员权限、不弹 UAC。
- 移除了游离的计划任务自启方式。

### 4. 关于页增强

- 「检测更新」按钮：手动强制检查，带加载态与结果提示
  （修过一个官方遗留 bug——误用局部作用域的 `t()` 导致点击报 `ReferenceError`）。
- 「下载地址」按钮：一键复制指向最新版的稳定下载链接。
- 剪贴板修复：此前「复制成功」只是提示，没真的写进系统剪贴板。
  新增 `/api/clipboard`，由 daemon 写系统剪贴板。

### 5. 自动化稳定性修复（官方遗留问题）

- **切号自锁**：会话同步失败标记加了时效，历史作业过期不再当准入门槛；
  CDP / 面板探测加重试，停止等待同步最多 10 秒。
  官方逻辑下一次 partial 同步会**永久**阻断后续任务。
- **恢复 session.delete**：补回「逐账号发送后精确删除本轮会话」的自动化能力与内置步骤；
  删除失败只记日志不阻断后续账号；修复了内置任务升级标记过旧导致 upgrades 被跳过的问题。

## 三、更新与分发链路重做

### 1. 一键静默更新（Windows）

官方做法是下载 `Setup.exe` 后调 Inno Setup。这条路有个致命问题：
**Inno Setup 升级会沿用注册表里早先记录的 `InstallLocation`**，可能把新版装到和运行目录
完全不同的地方——实测出现过 exit code 0、注册表显示新版本、但运行目录一个文件都没被替换，
脚本对着旧目录轮询 60 秒后报失败，而 Setup 分支从不备份，失败后进程已被全停，只能靠进程自己复活。

本 fork 的做法（详见 [ADR-0006](architecture/adr/0006-silent-update-install-dir.md)）：

- Windows 运行时更新**固定下载 portable ZIP**，`Setup.exe` 只作历史发布兜底。
- 整目录替换：备份旧目录 → 解压 → 删除 `WorkDaddy.portable` 标记 → `robocopy /MIR`
  → 补回安装版独有的卸载程序 → 无窗口入口启动 → 校验版本 / BUILD_ID / daemon 脚本路径，失败自动回滚。
- `update-journal.json` 作为**跨进程唯一事实来源**，面板只读它，展示四阶段进度 + 真实字节数 + 终态卡片。
- `scripts/watchdog.js` 配合：静默更新期间 daemon 主动退出释放文件锁，
  watchdog **不能**把它复活（否则抢占端口、占用安装目录文件导致替换失败）；
  执行者异常退出时由 watchdog 做超时对账，原子写 failed 终态。

### 2. 更新源切到 GitHub Releases

- 默认更新 API：`https://api.github.com/repos/USCZJJ/WorkDaddy/releases/latest`。
- 新增 `normalizeGithubReleaseManifest()`：把 GitHub 的 `tag_name` / `body` /
  `assets[].digest` / `browser_download_url` 归一成客户端既有 manifest 结构。
- SHA-256 优先取 GitHub 资产自带的 `digest`，否则从 Release 正文的
  `SHA256: <hex>` 或 sha256sum 行按文件名取——**任何人都能自行核验**。
- 资产按平台自动选择：Windows 取 `WorkDaddy-Portable-<V>.zip`（兜底 `Setup-<V>.exe`），
  macOS 取 `WorkDaddy-<V>.dmg`，Linux 取 `.deb`。
- 保留 `WORKDADDY_UPDATE_BASE_URL` 环境变量，可改回自建更新中心。

### 3. 自建更新与插件分发后端

  固定 `latest` / `download` 别名、插件包校验。
  OpenAPI spec），后端镜像只含 contracts + distribution，**不 COPY 客户端源码**。
- 这部分主要服务内网发行线；公开版默认走 GitHub Releases，但代码保留、可随时切回。

## 四、工程化与治理

官方仓库没有 CI 门禁。本仓库加了：

- `tools/verify-governance.js`：把架构红线变成可执行检查，共 8 项——
  客户端自包含（不依赖仓库内后端/契约层）、版本线合法性、`DAEMON_BUILD_ID` 同步、
  Windows `.cmd` 必须纯 CRLF、临时产物不入库、`AGENTS.md` 精简且路由完整、
  ADR 全部登记。
  公开版额外要求：必须带 `DAEMON_IS_FORK` 标识，且版本严格大于官方基线。
- 新增 ADR（`docs/architecture/adr/`），记录版本线、更新源、静默更新等决策的
  **背景与被否掉的备选方案**，避免后来者把踩过坑的地方改回去。
- 根 `AGENTS.md` 精简到 120 行以内，细则下沉到 `docs/agents/`。
- 新增测试：`autostart` / `clipboard` / `growth-one-click` /
  `growth-resource-cleanup` / `growth-session-cleanup`。

> 本仓库**不包含** CI 流水线与自建分发后端：更新源直接用 GitHub Releases，
> 产物由本机打包后手动上传到 Release。仓库内也没有任何容器化部署配置或内网地址。

## 五、三端同版本发布

本仓库的同一个 tag 会同时产出：

| 平台 | 产物 | 说明 |
|---|---|---|
| Windows | `WorkDaddy-Setup-<V>.exe`、`WorkDaddy-Portable-<V>.zip` | 便携 ZIP 是运行时自动更新用的；Setup 供首次安装 |
| macOS | `WorkDaddy-<V>.dmg` | 保留 `.app` 壳结构与签名，只覆盖内部前端代码 |
| Linux | `WorkDaddy_<V>_amd64.deb`、`WorkDaddy_<V>_arm64.deb` | 自带 Node 运行时；Linux 目前**不提供自动更新**，需手动装新版 deb |

每个 Release 正文附 SHA-256 校验值。

## 六、相对官方的改动规模

以 `git diff 1.2.23..HEAD` 计：**101 个文件、+11599 / −947 行**。
其中 `scripts/daemon.js`（+2641）、`scripts/inject.js`（+900）、
`scripts/growth-plane.js`（新增 453）、`scripts/growth-resource-cleanup.js`（新增 204）
是主要部分。

## 七、我们**没有**做的事

- 没有修改官方安装包，也不改客户端签名——本工具仍然只通过本机回环 CDP 注入。
- 没有改账号数据的存储格式，账号与配置全部留在本机。
- 没有把官方原样的行为「顺手优化」：出现行为差异时以官方 tag `1.2.23` 为基准比对，
  **只复原确认是本 fork 改错的部分**。
- 没有把内网 `1.0.x` 发行线的改动混进公开版；两条线版本号互不比较。

## 八、如何自行核对

```bash
git clone https://github.com/USCZJJ/WorkDaddy.git
cd WorkDaddy
git diff 1.2.23..HEAD              # 相对官方最后公开 tag 的全部改动
node tools/verify-governance.js    # 8 项治理红线
```

Release 资产可用正文里的 SHA-256 校验：

```bash
sha256sum WorkDaddy-Portable-1.2.24.zip
```
