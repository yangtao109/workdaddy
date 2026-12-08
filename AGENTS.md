# WorkDaddy Agent Guide

> 仓库唯一入口规范。先读本文件，再按任务跳到对应子文档。
> 完整历史规则保留在 `docs/agents/legacy-agent-guide.md`，本文件不重复细则。

## 这是什么

WorkDaddy 是 WorkBuddy 桌面端的本地增强层：CDP 注入控制面板 + 只监听回环的
本地 daemon。运行时是纯 Node.js 与浏览器 JS，没有前端编译步骤。

本仓库是 **USCZJJ 二开公开版**：基于官方最后公开版本 `1.2.23` 继续维护，
版本号以官方 tag 口径独立递增（当前 `1.2.24`）。更新源为 GitHub Releases，
仓库内**不包含**任何自建分发后端、容器化部署或内网 CI 配置。

## 目录地图（两块）

| 块 | 路径 | 职责 |
|---|---|---|
| ① 客户端 | `scripts/`（运行时源码）、`test/`（回归测试） | 注入 UI、daemon、进程生命周期、三平台打包、回归测试 |
| ② 规范层 | 根 `AGENTS.md`（入口）、`docs/agents/`（分层规范）、`docs/architecture/adr/`（决策记录） | 项目结构、硬规则、历史完整指南 |
| 其它 | `examples/`、`schemas/`、`tools/`、`docs/`、`release/` | 示例、schema、治理脚本、产品文档、构建产物（不入库） |

## 依赖方向

客户端 `scripts/` 必须**自包含**：不得 `require` 任何仓库内的后端实现或契约层
（公开版已不包含 `services/` 与 `packages/`）。本地 API 只监听回环，
不读任何远程数据库。

## 不可协商的硬规则

1. 不修改 WorkBuddy 官方安装、签名或 `app.asar`；只通过 CDP 与本地文件工作。
2. 不记录/上传 token、cookie、账号备份、会话正文、模型 API Key、截图或用户文件。
3. 本地 API 只绑 `127.0.0.1`；请求体与文件路径先校验。
4. 改动进入长驻进程的代码时，递增 `DAEMON_VERSION` 与 `DAEMON_BUILD_ID`。
5. 发版前确认：包文件名与包内 `DAEMON_VERSION` 一致，且 tag 为 `v<VERSION>`。
6. 版本号以官方 tag 口径为准（`1.2.24` 接在官方最后公开 tag `1.2.23` 之后）；
   `DAEMON_BASE_WORKDADDY_VERSION` 保持官方基线，仅作参考。
7. 公开仓库**不得内置任何私有/内网地址**。更新源默认 GitHub Releases；
   `WORKDADDY_UPDATE_BASE_URL` 仅在用户显式设置时生效，默认不访问任何自建服务。
8. 临时脚本、排查截图、安装包与诊断日志不入库。
9. Startup on login has exactly one source of truth: 登录自启动只认 HKCU
   `Software\Microsoft\Windows\CurrentVersion\Run` 下以 `PROFILE.appName` 命名的
   `"<WINDIR>\System32\wscript.exe" //nologo "<scripts>/launcher-hidden.vbs"`；
   installer `[Tasks] autostart`、About 页开关（`/api/autostart`）、
   `install-win.ps1 -AutoStart` 与卸载清理都读写同一个值。
   Never register a free-standing scheduled task，也不要用 `cmd.exe` 作启动入口
   （交互式 cmd 会弹常驻控制台窗口）。静默升级必须保留用户既有选择，
   目标路径取运行目录 `__dirname`，不取注册表 `InstallLocation`。
10. Windows 产物文件名模板（打包脚本约定）：
    `WorkDaddy-Setup-<VERSION>.exe`、`WorkDaddy-AI-Setup-<VERSION>.exe`、
    `WorkDaddy-Portable-<VERSION>.zip`、`WorkDaddy-AI-Portable-<VERSION>.zip`；`*-win64.zip` 仅作暂存。
11. Windows `.cmd` 必须**纯 CRLF**（不允许混合换行）：裸 LF 会让 `cmd.exe`
    解析括号块失败。
12. 规范由 `tools/verify-governance.js` 可执行校验；改目录结构、版本常量或
    依赖方向后，本地先跑一次再提交。

## 按任务读哪份文档

| 任务 | 读 |
|---|---|
| 改注入 UI / 主题 / daemon / 账号逻辑 | `docs/agents/ui.md` |
| Windows / macOS / Linux 打包、安装包校验 | `docs/agents/legacy-agent-guide.md` 的 Packaging Runbook |
| 发布流程、Release 资产与校验值 | `docs/agents/release.md` |
| 安全、剪贴板、更新目录 | `docs/agents/security.md` |
| 跑测试、判断回归归属 | `docs/agents/testing.md` |
| 「为什么这样设计」 | `docs/architecture/adr/README.md` |
| 相对官方 1.2.23 改了什么 | `docs/uscjj-fork-changes.md` |

## 常用命令

```bash
node --test test/*.test.js              # 回归测试
node tools/verify-governance.js         # 治理红线自检
node tools/verify-governance.js --release 1.2.24   # 附加发布版本比对
```
