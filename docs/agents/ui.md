# 注入 UI 规范（docs/agents/ui.md）

适用：`scripts/inject.js`、`scripts/theme-patches.js` 及注入面板相关改动。
本文只写视觉与交互细则；目录与依赖规则见根 `AGENTS.md`。

## 视觉基线

- 复用 `--wb-*` CSS 变量与现有紧凑密度：面板约 460px、标题 13–16px、正文 11–13px。
- 不引入新字体、渐变、投影堆叠或第二套设计语言；新增组件先找同面板已有组件复用。
- 明暗两套主题都要验证：`html.cb-dark` / `html[data-theme="dark"]`。
- 中文文案一律走 `wbsTranslateString(text, WBS_LANGUAGE)`。**当前作用域没有 `t()`**，
  误用会抛 `ReferenceError` 并让按钮看起来「点了没反应」（1.0.4 的真实故障）。

## 更新状态栏（2026-11-30 已重做）

下列目标已在 `inject.js` 落地（四阶段条、真实字节进度、终态卡片、折叠事件，
假进度与日志墙已删除）；后续改动按此收敛：

- 进度必须来自**真实字节数 / 事件**，禁止按经过时间编造百分比
  （`REBOOT_STEPS` 的 12/30/55/80/95% 是假进度）。
- `#wbs-update-bar` 不能只在「重启阶段」才 `display:none → block`；
  下载阶段就要可见。
- 结构化事件默认折叠，不要每秒一行带时间戳的日志墙
  （`appendUpdateLog()` 留 80 行，6 秒即成墙）。
- 红色只用于**失败终态**，不要拿红色边框/红底当常态容器。
- 终态卡片：成功显示版本号，失败给原因 + 重试 + 折叠日志入口。
- 状态词汇以服务端 `update-journal` 为准，前端不得自行发明 `rebooting` /
  `installer-opened` 等并行词汇。

## 交互与幂等

- 注入 DOM 必须幂等：重复注入前清理旧根节点、定时器、监听器与 MutationObserver。
- 事件委托优先；`innerHTML` 写入前转义用户/账号文本。
- 按钮的禁用态要有明确恢复路径，`try/finally` 保证异常时不会永久 disabled。
- 复制类操作**不能相信** `navigator.clipboard.writeText()` 的 resolved：
  Electron 里会出现权限 denied 却假成功。走 daemon `/api/clipboard` 写系统剪贴板，
  浏览器 API 只作兜底。

## 验证方式（项目约定）

不要在 UI 改动后只补自动化断言了事。按人为操作在真实界面验证：
真实鼠标事件 + 读界面反馈（明暗主题、窄屏换行、reload / 重新注入后的幂等性）。
