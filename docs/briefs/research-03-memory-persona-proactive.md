# 任务书：记忆 / 人设 / 主动性插件横评 + OpenClaw 参考（研究）

## 背景
用户想要一个「有自身记忆、独立人格立场、目标取向」的 DSH 个人助手。本任务聚焦三块积木：长期记忆、人格/身份、主动唤醒；并拆解 OpenClaw 的对应设计，给出最小可组合栈建议。

## 环境事实与坑
- 工作区 `D:\Codes\DSH小插件`（下称 WS）。产出写到 `WS\docs\research\2026-12-personal-assistant\03-memory-persona-proactive.md`。
- 市场目录 `%TEMP%\awesome-dsh-plugins.json`（字段含 npm/owner/url/stars/downloads/description）。
- `web_fetch` 对 GitHub raw 404；用 pwsh `Invoke-WebRequest`；npm 元数据用 `https://registry.npmjs.org/<pkg>`。
- 只读研究：不安装、不改 profile、不写凭据。报告中文，证据带 URL/路径行号，不确定标【推断】。

## 候选（逐个看 README/package.json/npm 元数据，可再补同类的高 stars 项）
**记忆**：`dsh-engram`、`dsh-meow-memory`、`dsh-prime-memory`、`memory-eternal`、`@furongjun1999/dsh-memory`、`@openviking/dsh-memory-plugin`、`dsh-auto-memory`（两个同名包注意区分）、`graph-memory`、`feiyu-memory`、`dsh-layered-memory`、`dsh-plugin-memory`。
**人设/身份**：`dsh-persona-dafeiyu`、`whale-persona`、`dsh-soul-md`、`dsh-agent-persona`、`dsh-global-prompt`、`dsh-persona-shell`、`dsh-chat`。
**主动性**：`dsh-heartbeat`、`dsh-proactive`、`dsh-dream`、`dsh-simulated-life`。
**OpenClaw**：`https://clawdocs.org/getting-started/core-concepts`、`https://openclaw-docs.beaverslab.xyz/zh/reference/agentsdefault`、GitHub `openclaw/openclaw` 的 README 与 workspace 模板。

## 必答问题
1. 记忆插件矩阵：存储介质（Markdown/SQLite/图/外部服务）、检索方式（关键词/向量/混合）、注入点（system prompt / 首条消息 / pre-step hook / 工具按需）、作用域（用户/项目/会话）、容量与治理（去重/遗忘/审批）、依赖、许可、成熟度。
2. 人设插件矩阵：人设存放位置（文件/配置/面板）、注入层（system prompt 哪一段）、是否支持多套人设切换、与记忆/关系设定的耦合、是否影响工具行为。
3. 主动性插件矩阵：唤醒机制（定时/事件/心跳）、冷会话拉起方式、触发后做什么、如何避免骚扰/烧钱、权限边界。
4. 组合冲突：这些插件两两叠加时，system prompt 注入顺序、token 预算、存储路径、面板入口会不会打架？给出「可共存」与「互斥」判断。
5. OpenClaw 拆解：Gateway 进程模型、workspace 文件（SOUL.md/AGENTS.md/MEMORY.md/memory/*.md）、memory_search、heartbeat/automations、channel 接入、session 模型；哪些是 DSH 已有原语、哪些需要自研。
6. **最小可组合栈**：若目标是「一个有人格、有记忆、会主动推进目标、能管理 DSH 的助手」，推荐哪 3-5 个插件/机制组合？每个的角色、安装顺序、配置要点、预计 token 成本。
7. 若要自研，记忆/人设/主动性三块分别应「直接复用 / 改造借鉴 / 自研」什么？给出理由与最小数据模型（文件结构 + 注入策略）。

## 产出
写 `WS\docs\research\2026-12-personal-assistant\03-memory-persona-proactive.md`（矩阵 + 组合建议 + 最小数据模型）。完成后回复 ≤15 行摘要。
