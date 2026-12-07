# 任务书：官方 dsh-superagent-prototype 源码深读（研究）

## 背景
用户想在 DSH 里实现一个「有自有记忆、独立人格立场、目标取向，能管理 DSH / 算力 / 任务」的个人助手，参考 DeepSeek Super-agent 架构与 OpenClaw。你的任务是把官方原型读透：哪些机制可复用、哪些是团队值守特化、对个人助手还缺什么。**只研究，不安装、不改 profile。**

## 环境事实与坑
- 工作区 `D:\Codes\DSH小插件`（下称 WS）。产出写到 `WS\docs\research\2026-12-personal-assistant\01-official-prototype.md`。
- 仓库 `https://github.com/deepseek-ai/dsh-superagent-prototype`（MIT，约 25k stars）。克隆到 `$env:TEMP\superagent-prototype`（`git clone --depth 1`），**不要克隆进 WS**。
- `web_fetch` 对 GitHub raw 返回 404（走 DeepSeek fetch 端点）；请用 `git clone` 或 pwsh `Invoke-WebRequest`。
- DSH 实现检出在 `D:\DSHarness\resources\app.asar\dsh\`，只有 `read` 工具能读；pwsh/glob/grep 打不开。需要对照宿主 API 时用 `read` 逐文件读。
- Node v24.20.0，git 2.56。网络可用。
- 禁止写 DSH profile、禁止装插件、禁止把任何凭据写进报告。
- 报告用中文；每个结论带证据（文件相对路径 + 行号）；不确定处标【推断】。

## 必读
- 仓库 `README.md`、`SETUP.md`、`package.json`、`cordis.patch.yml`
- `docs/000-philosophy.md` ~ `docs/008-cookbook.md`
- `src/core/{model,memory,tickets,engine,evals,assignments,intake}.ts`
- `src/app/{sessions,prompts,settings,runtime,store,effects}.ts`
- `src/executor/{dsh,background}.ts`、`src/index.ts`

## 必答问题（逐条编号）
1. 领域模型：Trigger / Thread / Ticket / Mandate / Attention / Source / Channel 的实际 TypeScript 形状（关键字段）与状态机。
2. 「记忆」：`src/core/memory.ts` 存什么？数据结构？谁写入？如何被读进 prompt？是否跨会话/跨工单？与工单历史是什么关系？
3. 工单生命周期与持久化：创建、受理（observe/accept）、执行、重试、恢复、封存；KV/store 存储格式；会话与工单的映射。
4. 执行器：如何创建 worker 会话/目录/worktree；如何注入 prompt、如何跟进（followup）与停止；模型如何选择；并发与配额限制。
5. Prompt 组装：Router 与 Worker 的系统提示词分别由哪些部分组成（文件/函数）；身份、原则、记忆、当前焦点分别在哪一层注入；是否支持「人格」。
6. 授权与安全：Mandate 的字段、Gate/Admission 判定顺序、observe 默认值、拒绝路径。
7. 面板/设置：注册了哪些 UI 区域；哪些行为可配置；配置存储位置。
8. 安装与兼容：`package.json` engines、`cordis.patch.yml` 插入行、依赖；对照本机 DSH 0.2.2-rc.5（读 asar 内 package.json 或 `dsh --version`）评估风险点（列出具体 API/契约）。
9. 个人助手缺口：官方明确「工单结束上下文封存、复刻不了人格、长不成私人助理」——从代码看，要变成个人助手还缺哪些能力（记忆分层、身份持久化、目标管理、主动唤醒、资源感知）？
10. 可复用清单：按「直接复用（文件/函数）/ 改造借鉴 / 仅参考」三类列出，标依赖与风险。

## 产出
写 `WS\docs\research\2026-12-personal-assistant\01-official-prototype.md`（建议 150-300 行，含证据表）。完成后回复 ≤15 行摘要：架构一句话 + 5 条最关键发现 + 可复用点。
