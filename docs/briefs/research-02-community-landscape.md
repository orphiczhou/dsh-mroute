# 任务书：社区「个人 SuperAgent / 常驻助手」方案横评（研究）

## 背景
用户想在 DSH 里实现一个「有自有记忆、独立人格立场、目标取向，能管理 DSH / 算力 / 任务」的个人助手，类似 OpenClaw。市场上已有大量插件，你的任务是做**可决策的横评**：哪些能直接装、哪些能组合、哪些只能借鉴，给出 3 条候选路线与风险。

## 环境事实与坑
- 工作区 `D:\Codes\DSH小插件`（下称 WS）。产出写到 `WS\docs\research\2026-12-personal-assistant\02-community-landscape.md`。
- 市场全目录已下载：`%TEMP%\awesome-dsh-plugins.json`（14,730 条；字段 `name/owner/url/npm/description{en,zh}/stars/downloads/category/version/install`）。用它解析 npm 包名、仓库地址、stars。
- `web_fetch` 对 GitHub raw 返回 404；用 pwsh `Invoke-WebRequest` 拉 `https://raw.githubusercontent.com/<owner>/<repo>/main/README.md`，或 `https://registry.npmjs.org/<pkg>` 拉 npm 元数据。
- 仓库克隆到 `$env:TEMP\...`，不要进 WS。只读研究：不安装、不改 profile、不写凭据。
- 报告中文；每个判断带证据（URL / npm 字段 / 文件行号）；不确定处标【推断】。

## 优先候选（逐个看 README / package.json / npm 元数据）
1. `moonoops/dsh-super-agent-droy`（个人本地版 SuperAgent：Core4 身份 + Hindsight 双层记忆 + 多角色 Worker）
2. `@vicfei/dsh-super-agent`（npm 独立实现：admission/ticket/observe，executor-agnostic）
3. `dsh-world`（companion 个人 agent：自唤醒生命线、记忆架构、人设卡、3D 小屋、微信/QQ）
4. `dsh-jingshen`（精神：常驻对话、经验记忆、自主意图、可回滚源码修改）
5. `dsh-living`（自动唤醒网格、三层 SQLite 记忆、夜间整合、自演化人设）
6. `deepseek-servant`（自主助手 + 多 Worker 协作）
7. `dsh-superagent` / `dsh-superagent-local` / `dsh-session-superagent` / `dsh-mini-superagent` / `dsh-windows-superagent`
8. `dsh-personal-workbench`（日历 + 分层任务工作台）
9. `dsh-assistant`（parent+worker 长会话）
10. `Orivii` / `milancat-bot`（陪伴/组织型，作为对照）

必要时再补 3-5 个目录里 stars 更高的同类。

## 必答问题
1. 每个候选：一句话定位；是否有「身份/人设」「长期记忆」「目标/任务」「主动唤醒」「DSH/资源管理」五类能力（有/无/部分）。
2. 安装形态（npm / link / bundle / 依赖外部服务）、DSH 版本要求、许可、stars、下载量、最近更新、明显成熟度风险。
3. 记忆与人设的实现方式（文件 / SQLite / 外部服务；注入点；是否跨会话；是否可迁移）。
4. 与 DSH 原生 subagent/tree/flow/goal 的关系：是替代、包装还是并行？会不会打架（同一会话/同一面板/同一存储）？
5. 对用户目标（管理 DSH + 算力 + 任务，和用户一起实现目标）的覆盖度打分（1-5）与缺口。
6. **三条候选路线**：
   - A 直接装（推荐哪个组合，装完还缺什么）
   - B 组合现有插件 + 少量自研胶水
   - C 自研一个薄「个人主控」插件（借鉴哪些实现）
   每条给：工作量级（人日）、风险、可逆性、对现有工作区插件（mroute/quota/lan/tree/meta）的复用方式。
7. 明确「不建议装」的候选与原因（冲突/停更/许可/安全）。

## 产出
写 `WS\docs\research\2026-12-personal-assistant\02-community-landscape.md`（含对比矩阵 + 三路线 + 推荐）。完成后回复 ≤15 行摘要。
