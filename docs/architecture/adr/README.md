# 架构决策记录（ADR）

记录「为什么这样设计」，避免后来者按常识把已经踩过坑的地方改回去。
状态含义：`Accepted` 已落地 / `Proposed` 已分析待实施 / `Partial` 部分落地 /
`Implemented (pending release)` 代码已改但未发布与端到端实测 / `Superseded` 已被取代。

| 编号 | 决策 | 状态 |
|---|---|---|
| [0003](0003-own-version-line.md) | 自有版本 `1.0.x` 与官方基线 `1.2.x` 严格分离（内网线） | Accepted（公开线见 0007） |
| [0005](0005-update-source-of-truth.md) | 更新状态以落盘 journal 为唯一事实来源 | **Partial**（journal + UI 已实现；SSE / 版本化目录延后） |
| [0006](0006-silent-update-install-dir.md) | 运行时更新不再调用 Inno Setup | **Implemented (pending release)** |
| [0007](0007-public-fork-tag-version-line.md) | 公开二开版以官方 tag 口径递增（`1.2.24`） | Accepted |

## 怎么新增

- 一份 ADR 只记一个决策，写清背景、备选方案、后果与「什么情况下要重新评估」。
- 决策变了不要删旧文件：标 `Superseded` 并指向新编号。
- 状态必须与实际代码一致。**分析过但没实现的写 `Proposed`**，
  不能因为写了方案就标 `Accepted`（例如 0005 / 0006）。
