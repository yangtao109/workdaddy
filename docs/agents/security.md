# 安全规范（docs/agents/security.md）

适用：本地 API、CDP、文件读写、剪贴板、更新下载、密钥与日志。

## 边界

- 不修改 WorkBuddy 官方安装、签名或 `app.asar`；只通过 CDP 与本地文件工作。
- 本地 daemon API 只绑 `127.0.0.1`；请求体与文件路径先校验再使用。
- 进程匹配按精确路径 / PID / profile / 端口，禁止按镜像名批量杀进程。

## 敏感数据

- 不记录、不上传 token、cookie、账号备份、会话正文、模型 API Key、截图或用户文件。
- 日志与 `update-journal` 只写状态、版本、错误码与路径，不写请求正文。

## 剪贴板与本地端点

- `/api/clipboard` 是本地端点，Windows 走 PowerShell `Set-Clipboard`
  （UTF-8 base64 传参防乱码），macOS 走 `pbcopy`；带长度上限与错误处理。
- 不要相信浏览器 `navigator.clipboard.writeText()` 的 resolved：Electron 里
  权限 denied 也可能返回成功（1.0.7 的真实故障），`execCommand('copy')` 同样可能假成功。

## 更新链路

- 下载资产必须校验 `sha256` 与大小；release 记录与资产文件成对。
- 当前只有哈希校验，**没有端到端签名**，属于已知缺口（P4 目标）。
- 自动更新的目标目录以**当前运行进程的实际路径 `__dirname`** 为唯一判据，
  不取注册表 `InstallLocation`（16:15 静默更新装到 `E:\WorkDaddy\` 的根因）。
- 安装器 exit 0 不等于成功：必须核对目标目录内 `DAEMON_VERSION`、
  `/api/status.version` 与期望版本三者，且目录一致；否则立刻失败并回滚。
- 静默升级必须保留用户既有的开机自启动选择。

## 登录自启动

唯一事实来源是 HKCU `Software\Microsoft\Windows\CurrentVersion\Run` 下以
`PROFILE.appName` 命名的 `"<WINDIR>\System32\wscript.exe" //nologo "<scripts>/launcher-hidden.vbs"`。
Never register a free-standing scheduled task，也不要用 `cmd.exe` 作启动入口
（CUI 子系统会弹常驻控制台黑窗）。
