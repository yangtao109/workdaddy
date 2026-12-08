# 发布规范（docs/agents/release.md）

适用：发版、打 tag、上传 Release 资产、核验客户端能否收到更新。

公开版没有自建分发后端：客户端更新源是本仓库的 **GitHub Releases**，
仓库内不含容器化部署与内网 CI 配置。

## 版本号（不可协商）

- 版本号以官方 tag 口径为准并独立递增：当前 `1.2.24`，接在官方最后公开 tag
  `1.2.23` 之后。`DAEMON_BASE_WORKDADDY_VERSION` 保持 `1.2.23` 仅作参考。
- 发版前确认**两者一致**：
  1. 产物文件名（`WorkDaddy-Setup-<V>.exe` / `WorkDaddy-Portable-<V>.zip` /
     `WorkDaddy_<V>_<arch>.deb` / `WorkDaddy-<V>.dmg`）
  2. 包内 `scripts/daemon.js` 的 `DAEMON_VERSION`（同时递增 `DAEMON_BUILD_ID`）
- git tag 必须是 `v<V>`；tag 指向的提交必须包含全部待发布改动。
- `node tools/verify-governance.js --release <V>` 会做版本比对，并信息性读取
  GitHub Releases 当前 latest。

## 三端产物命名（客户端按此匹配，命名错了就选不到资产）

| 平台 | 文件名 |
|---|---|
| Windows | `WorkDaddy-Portable-<V>.zip`、`WorkDaddy-Setup-<V>.exe`（AI 版前缀 `WorkDaddy-AI-`） |
| Linux | `WorkDaddy_<V>_amd64.deb`、`WorkDaddy_<V>_arm64.deb` |
| macOS | `WorkDaddy-<V>.dmg` |

`*-win64.zip` 只是打包中间产物，不是发布资产。

## 自动更新资产

Windows 运行时更新固定下载 **portable ZIP**，`Setup.exe` 仅作首次安装与兜底。
原因：Inno Setup 升级会沿用注册表 `InstallLocation`，曾把新版装到运行目录之外，
导致静默更新失败（见 ADR-0006）。`apply-update.ps1` 的 zip 分支会去掉
`WorkDaddy.portable` 标记、补回安装版卸载程序，并做磁盘版本 / API 版本 /
目录一致三重校验；状态由 `update-journal.json` 落盘，前端只读它。

**自举限制**：旧版更新器仍固定选 Setup.exe，发新版不会改变旧客户端行为。
必须先手动安装（或热修复）一次含新逻辑的版本，之后一键更新才真正生效。

## Release 正文必须包含

1. `baseOfficialVersion: 1.2.23` —— 关于页据此展示官方基线。
2. 逐文件 SHA-256（`sha256sum` 格式），并附 `SHA256SUMS.txt` 资产供
   `sha256sum -c` 直接校验。

客户端归一化 GitHub Release 时会解析正文里的 `baseOfficialVersion` 与
sha256 行；缺失会导致资产因无校验值被跳过。

## 发布检查清单

1. 产物 hash 与 Release 资产 `digest` 一致。
2. `GET /repos/USCZJJ/WorkDaddy/releases/latest` 的 `tag_name` 去掉 `v` 后等于新版本号。
3. 用旧版本号请求应判定有更新；用新版本号应判定无更新。
4. 每个资产的 `browser_download_url` 必须是 `https://github.com/.../releases/download/...`，
   客户端会拒绝非 `github.com` 或非 https 的下载地址。
5. 资产名与上表完全一致，否则客户端选不到该平台资产。

## 发布红线

- 不擅自 push、不直接改 `main`；不在发布过程中顺手更新本机安装。
- 推 tag 前必须确认远程分支已包含该提交（本机 git 经代理偶发 502，
  `git push` 退出码 0 不代表推上去了，用 `gh api .../branches/<b> --jq .commit.sha`
  与本地 HEAD 比对确认）。
- 移动 annotated tag 最稳的做法：`gh api -X DELETE .../git/refs/tags/<t>` →
  `POST .../git/tags`（建 tag 对象）→ `POST .../git/refs`。
