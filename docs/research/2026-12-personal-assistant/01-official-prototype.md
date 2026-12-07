# 01 · 官方 dsh-superagent-prototype 源码深读（个人助手视角）

> 调研日期 2026-12-07 · 仓库 `github.com/deepseek-ai/dsh-superagent-prototype`（MIT，depth-1 克隆于 `%TEMP%\superagent-prototype`，commit 略）· 宿主对照 `D:\DSHarness\resources\app.asar\dsh\`（0.2.2-rc.5）
> 定位：GitHub 仓库值守代理（Team/PR 特化）。本文回答任务书 10 问，逐条带文件路径+行号证据；【推断】=未逐行核验处。

## 0. 架构一句话

事件驱动工单系统：Source（GitHub/飞书）把外部消息归一为不可变 Trigger → Thread 防抖缓冲 → Policy 门（3×3 准入矩阵）→ Eval（一次 LLM 研判）→ accept 产生不可变 Mandate+Ticket → Executor 为每工单开独立 DSH 会话（`worker-<ticketId>`）+ 独立工作目录执行 → 状态经 Engine 单事务写回 SQLite（`orchestrator.sqlite`）→ Outbox 回信源。主会话（`orchestrator-<hash>`）只做研判与通知，**不干活**。

## 1. 领域模型（Q1）

全部形状在 `src/core/model.ts`：
- **Trigger**（L23-39）：`{id, source, threads, actor:{source,id}, human, addressed?:'mention'|'direct', at, text, channel?, url?, meta}`——不可变、幂等审计单位。
- **Thread**（L157-182）：`{key, ref, createdAt, lastAt, subscriptions, context?, correlated, pending[](防抖缓冲), evaluating?, meta{label,facts}}`；同时至多一个 Eval（doc `docs/001-domain.md` L33-35）。
- **Ticket**（L277-308）：`{id, title, decisionId, mandate, channels, ended?{by:'executor'|'human', outcome}, attention?, assignments, inputs, undelivered, follows?, answers?, origin:{triggerId,triggerIds}, execution?{name,directory,assignment}, delivery?}`；open→ended，自定状态不随 Executor（doc 003 L8-9）。
- **Mandate**（L126-133）：`{strength:'explicit'|'inferred', policyVersion, basis{via:'addressed'|'followup'|'admission'|'listed'|'bot',...}, actor, scope}`——不可变，Ticket 结束不撤销（doc 002 L30-31）。
- **Assignment**（L218-233）：`{state:'pending'|'running'|'ended', report?{state:ReportState,summary,at}, deliveredAt?, idleAt?}`；ReportState∈{progress,waiting,ready,blocked,failed,dropped}。
- **Attention**（L275）：`{id, question, triggerId?}`——待人工决定的提问。
- **Source/Channel**：Source=事件流+读位（`src/sources/*`，doc 001 L25-27）；Channel=线程写侧（Trigger.channel / Ticket.channels，`src/sources/kind.ts`）。

状态机：Thread.pending 防抖 → Evaluation（L136-154，`{deadline, delivered?, pausedAt?}`）→ Decision（L190-209，`{kind:ignore|accept|reopen|stop|unavailable, reason, strength, ticketId?, mandate?, audit}`）→ Ticket/Assignment 生命周期；Eval 超时重排 2 次、第 3 次记 unavailable（doc 002 L127-141 概述，实现在 `src/core/evals.ts`）【推断：evals.ts 细节未逐行读，行为按 docs 与 engine.ts 接口印证】。

## 2. 「记忆」真相（Q2）——关键发现

`src/core/memory.ts` 全文 49 行是 **`MemoryRepositories`：给测试/临时引擎用的内存仓储实现**（Map + structuredClone + snapshot 回滚），**不是个人记忆存储**。原型中不存在"记住用户偏好/人格/长期事实"的机制。跨时间的持续状态只有三处：
1. **Store（SQLite）**：Ticket/Thread/Decision/Trigger 历史 + KV（`src/app/store.ts` L30-44 索引；`src/kv.ts` L21-58 键族清单——settings/prompts/masterId/session-prompts/游标，全无"用户画像"键）。
2. **会话持久化**：靠 DSH 自带 `session-persistence`（`src/app/runtime.ts` L243 shutdown 时 flush）。
3. **Prompt 注入**：worker/主会话每次模型请求动态重生成 policy 段（`src/app/sessions.ts` L244-249 systemPrompt.section），无跨工单检索。

工单结束=上下文封存：`src/core/tickets.ts` L345-363 `end()` 删 attention/delivery、收 readUntil；恢复唯一靠 `wake()` L252-270 把 'resumed' 输入插回 worker 会话让模型自己看 worktree/git 历史接续。**结论：README 明言"复刻不了人格、长不成私人助理"，代码层证据就是 memory.ts 的真身 + KV 无任何长期记忆键。**

## 3. 工单生命周期与持久化（Q3）

- 创建：`src/core/tickets.ts` L37-56（从 accept Decision 构造+订阅+executor.start+emit ticket.created）。
- 受理：observe 模式下 accept 被 `assessmentOutcome()` 降级为 ignore+`would_accept:true` 审计（`src/policy.ts` L55-58）。
- 执行/重试：`retry()` L168-180（canRetry→endAssignment('retried')→requeueUntaken→新 Assignment）；transient 网络错误 3 次指数退避（`src/executor/dsh.ts` L30/L44-55/L555-575）。
- 恢复：`wake()` L252-270——**仅 human Trigger 可 resume 已结束工单**，bot/CI 不行；重启恢复 `src/executor/dsh.ts` L524-537 `resume()`：running→cancel(keepInbox)+assignmentInterrupted，pending 非 waitsForPerson 重排，oldest first。
- 封存：`end()` L345-363 + `letGo()` L294-309（放掉未达/未取的人消息，无人 owner 则回 Eval 队列）。
- 存储：`src/app/store.ts`——`node:sqlite` DatabaseSync，表 kv/trigger/thread/ticket/decision/outbox/effect/trigger_thread（L30-44），PRAGMA WAL+FULL（L64），chmod 600，SCHEMA_VERSION=11 单事务迁移（migrateTo11），`atomic()`=SAVEPOINT 嵌套+afterCommit 队列（L140-162）；Settings 全版本化快照（SettingsVersion，KV `settings-version:`）。会话↔工单映射：`worker-<ticketId>` ↔ `ticketOfSession()`（dsh.ts L24-26）。

## 4. 执行器（Q4）

`src/executor/dsh.ts`（673 行）：
- worker 会话=固定 ID `worker-<ticketId>`；目录=`executionRoot/<worktree名>-<id前12>`（`ticketExecution` L97-111；worktree 名经 `WorktreeNameSchema` 校验）。
- 目录准备：`prepareDirectory()` L247-262——`sh -c <prepare command>`+执行环境变量（docs/003 L67-74：DSH_SUPERAGENT_DIR/TICKET/GITHUB_REPOSITORY 等，`src/app/execution-environment.ts`），10 分钟超时，失败 `PrepareFailed` **不自动重试**（L277-283 注释：已存在目录视为 prepared，重试会把残骸当好货）。
- 注入：首条消息 JSON（ticket_id/title/assignment≤1500 字截断+read 资源路径/trigger 卡片≤600 字/batch 行/retried 注记，L449-464）；投递模式 queue/steer/{inject}（`src/app/sessions.ts` L162-167）。
- 跟进/停止：`deliverQueued()` L290-328 逐条 steer；`stop()` L357-370 afterCommit 取消 turn+停后台；worker idle 后 `workerIdle()` L601-672——handoff（报告 ready/question/blocked/failed）立即放 slot，后台 shell job 最多跑 30 分钟（L32 BACKGROUND_LIMIT_MS）后杀并 inject 通知；subagent 停、留给人的 job 收集结束事件再通知（L588-599）。
- 模型选择：`Sessions.ensure()` → `initializeRoleModel`（eval.model / executor.model，`src/app/sessions.ts` L150）——**只在会话创建时应用**（docs/003 L143 同述）；改配置不换在跑 worker。
- 并发：`WorkerSlots` L171-199——maxWorkers 默认 3（`src/policy.ts` L93），launch 与 wake 共享池，**人消息多 1 个额外 slot**（L194）；launch 经 Effects 队列（limit=空槽数，retry 5s→300s，L232-233）。

## 5. Prompt 组装（Q5）

`src/app/prompts.ts` + `prompts/` 目录（`src/app/context.ts` 引内置默认）：
- 层次：shared+role → team 三段（communication/scope/delivery，团队可编辑）→ subscriptions/replies → dispatch(主)/work(worker) → admission(仅主) → handoff → environment(生成) → **policy(仅主，每次模型请求按 settings 重生成)**（`src/app/prompts.ts` L102-116 组装序；docs/004 L46-58）。
- 身份：worker preset persona 前缀「You are a coding agent powered by {{model}}」（`cordis.patch.yml` agent preset 块）；**主会话 router preset 无 persona——身份刻意留白**（doc 001 L55-57「拒绝 Persona 实体，人只是 Trigger metadata」）。
- 记忆/焦点：无记忆层；"当前焦点"= policy 段（`policySection` prompts.ts L92-97，一行一条规则）+ 工单 assignment 文本 + thread facts（tickets.ts note L395-401，明确「不授权」）。
- mandate 强度注入：inferred 工单加受限授权提示（dsh.ts L91-95）。
- 注入点：`agent.ctx.systemPrompt.section({name:'dsh-superagent-policy', order:9999})`（sessions.ts L244-249）。
- 版本化：每次 save 不可变 revision，409 冲突，"Default updated" 用 builtInBase 哈希比对（prompts.ts Prompts.save）。

## 6. 授权与安全（Q6）

- Mandate 字段见 §1；policyVersion 哈希只含 rules+mode+sources（`src/policy.ts` L116-118）——**换模型/并发/pause 不作废既有授权**（L113-115 注释）。
- Gate 判定顺序（`settingsPolicy().gate` L191-211）：非人触发→machineGate（bot list 才 inferred，否则 not_human）→ 人触发：allowed+addressed=explicit('addressed') → admission cell 查表（explicit cell 优先于 followup，L203「线程工单不得削弱显式请求」）→ participating thread→followup → inferred cell 且 mode≠off → 拒（not_a_member/admission_ignored/no_mention）。
- 准入表：每 Source×scope 三 cell（listedUnaddressed/unlistedAddressed/unlistedUnaddressed），默认 `{inferred, ignore, ignore}`（`src/admission.ts` L13）。
- observe 默认：eval.mode 默认 'observe'（policy.ts L84）——记录 would_accept 不执行；auto 才真接受 inferred。
- accept 硬校验：direction settled（implementation_requested+target_basis≠undetermined+无设计决策，L26-29）+≥1 matched enabled rule+intent_evidence（L51-53）；每条 enabled rule 恰好评估一次（L44-46）。
- 拒绝路径：revalidate（L213-240）+ `policyEffects()`（L144-165，配置变更→逐 open ticket 注 policy-changed 输入，tickets.ts L200-208）。
- 工具面安全：worker 工单结束后工具全禁（sessions.ts L289-297 'Ticket ended; new work needs a new authorized ticket'）；主会话工具白名单 6 个+noWait guard（拒 sleep/>30s shell/>5s job wait，L77-86/L263）；worker 白名单 L61-62（无 ask_user/present/plugin_manager/schedule/goal）；subagent 沿父链上溯限制（L303-312）。

## 7. 面板/设置（Q7）

- UI：客户端 bundle（`src/client/`，React+Cordis client 插件）；侧栏 Superagent 入口，6 tab：Overview/Sources/Trigger(线程)/Eval/Execution/Settings（docs/005；`src/client/overview.tsx`/`source.tsx`/`thread.tsx`/`ticket.tsx`/`settings-kit.tsx`）。
- 可配置：sources 开关、policy（rules/sources allowed+admission+bots）、eval（mode/timeout/model）、executor（model/maxWorkers/directory/prepare/blockedCommands）、prompts 三段编辑+全量 part 覆盖+历史回滚（SettingsSchema policy.ts L99-105；Save 块 `policy|eval|executor|source:*|pause` L108）。
- 存储：SQLite settings-version KV（版本化快照，store.ts Versions）；挂载配置（stateDir、prompt 上限等）在 `cordis.patch.yml` 的 config 段；管理面走自建 HTTP（`src/app/http.ts` registerHttp，runtime.ts L203）而非 DSH settings——`src/index.ts` L13 显式关闭 DSH 自动生成设置页。

## 8. 安装与兼容（Q8）

- engines：node ^22.19||>=24、dsh ^0.2.1-alpha.2（package.json L53-56）；deps 仅 proper-lockfile+zod，peerDeps 全套 `@deepseek-ai/dsh-* ^0.2.1-alpha.2`+cordis ^4.0.5-alpha.1+schemastery ^3.18.5-alpha.1。
- `cordis.patch.yml` 插 4 行：主插件+github-watch+feishu-watch(disabled)+两个 agent preset（dsh-superagent-worker/router）。
- 本机 0.2.2-rc.5（asar package.json L4/L342：cordis 4.1.0、schemastery 3.19.0）：**semver caret 范围内**【推断：0.x prerelease 边界规则需实测，`^0.2.1-alpha.2` 对 `0.2.2-rc.5` 理论放行】。
- 具体风险契约：① `inject` 13 服务（index.ts L8：agents/sessionController/sessionPersistence/workspaceRegistry/permissionPresets/tools/systemPrompt/skills/webServer/llm/subprocess）——0.2.2-rc.5 均在（asar package.json L30/237/247/339/212/317/280/265/189/195/278），但接口形状漂移无 .d.ts 可查，须装后实测；② `ctx.settings.configure({auto:false})`（index.ts L13）+ settings describe 重读（L19 注释里有 TODO「drop the read once DSH's settings service rereads…」——**上游已知兼容性补丁**，0.2.2-rc.5 是否已修未知【推断】）；③ agent preset 需宿主重启重扫 client graph（本工作区 M3 经验同款闸）；④ `proper-lockfile` 在 Windows stateDir 的文件锁行为未验证。另：engines 只写 dsh 不写 dsh-desktop-runtime，桌面 bundle 版本对齐靠 peerDeps。
- 部署形态（docs/006/SETUP.md L55-57）：独立 profile `superagent`、独立端口 3082、state `<home>/.dsh/state/superagent`、小时级守护自愈（操作者主 profile schedule 检查拉活）——**刻意与操作者日常 profile 隔离，防重启互杀**。

## 9. 个人助手缺口（Q9）

代码证据下的缺什么（对「有记忆/有人格/有目标/管 DSH 算力任务」）：
1. **记忆分层**：无。memory.ts=测试内存仓储；KV 无画像键（kv.ts L21-58 全列）；工单结束即封存（tickets.ts end L345-363）。需要：偏好/事实/事件三层记忆库+检索注入（挂 systemPrompt.section 即可，先例 L244-249）。
2. **身份持久化**：无。doc 001 L55-57 显式拒绝 Persona 实体；worker persona 只是模型名模板。需要：稳定人格段（ prompts 版本化机制可直接承载，prompts.ts save/conflict/revision 全套现成）。
3. **目标管理**：无 Goal 概念；Ticket 是一次性授权单元，ended 不可续（wake 仅同 scope）。DSH 原生有 dsh-goal/goal-round-driver（asar package.json L175-176）可桥接。
4. **主动唤醒**：无自发议程。Passes 循环（runtime.ts L157-158）只 pump 外部事件；Policy 明确「只在被问或规则允许时行动」（doc 000）。需要：cron/条件触发器+主动候选生成+（沿用 observe→auto 的强度阶梯控制风险）。
5. **资源感知**：无额度/成本概念（引擎无 quota 交互）。本工作区 mroute/quota 插件正好补此位。
6. **单人特化**：全套准入矩阵/bot list/allowed list 是**多人团队值守设计**（docs/002）；个人助手可整层简化为「唯一 owner=explicit，其余 ignore」。

## 10. 可复用清单（Q10）

**直接复用（MIT，整文件/函数移植）**
- `src/admission.ts`（13 行准入矩阵+默认值）——授权语义内核，零依赖。
- `src/kv.ts`（58 行 typed KV 键族模式）——配置/游标存储纪律。
- `src/executor/dsh.ts` 的 `transient()`（L44-55 网络瞬态判定正则）与 `WorkerSlots`（L171-199 并发槽+人消息加塞）——与业务无关的工具件。
- `src/app/store.ts` 的 `atomic()`（SAVEPOINT+afterCommit 模式 L140-162）——写事务纪律。
- prompts 版本化（`src/app/prompts.ts` Prompts：revision/409/builtInBase 比对）——个人助手人格段编辑器直接搬。
- `prompts/` 全部 md 提示词（MIT，改写即用）。

**改造借鉴（抄设计改实现）**
- 域模型骨架（Trigger/Thread/Ticket/Mandate）——个人助手可砍掉 admission 矩阵与 Eval 双层，保留「不可变授权单元」思想防越权。
- worker 会话映射（`worker-<ticketId>` 固定 ID+目录+prepare command+环境变量注入，dsh.ts L24/L97-111）——个人助手多任务执行面照此建。
- transient 重试/backoff/后台 job 30 分钟回收/交给人的 job 收集（dsh.ts L555-575/L588-599）。
- resume/wake 恢复语义（仅人消息可复活工单+requeueUntaken 防 cancel 丢消息，tickets.ts L252-270/L333-337）。
- policy 重生成注入（每次请求重算 systemPrompt.section，sessions.ts L244-249）——记忆/焦点注入挂同一点。
- Settings 版本化快照+分块保存（store.ts Versions + policy.ts L108 SettingsSave）。
- 部署隔离（独立 profile/stateDir/锁/小时守护，runtime.ts L91-94 + SETUP.md L55-57）。

**仅参考**
- Eval 研判链（evals.ts/assessment）——个人助手 owner 恒 explicit，LLM 研判可大幅简化。
- Source 层（github/feishu 三千行拉取游标逻辑）——个人助手信道完全不同（本地 GUI/飞书私聊），但「读位+幂等 Trigger ID+防抖 Thread」的信源归一模式值得照抄概念。
- client 面板（React+Cordis client 插件 6 tab）——参考布局，个人助手需要的是对话优先+状态页。

**依赖与风险**：peerDeps 全 0.2.1-alpha.2 系（见 §8）；移植文件多依赖 cordis Context 类型，剥离时需 stub；`node:sqlite` 要求 node 22+（本机 24 ✓）；proper-lockfile/zod 为仅有的两个真依赖。

## 证据索引（速查）

| 结论 | 证据 |
|---|---|
| memory.ts=测试内存仓储 | `src/core/memory.ts:1-49` |
| 无长期记忆 KV 键 | `src/kv.ts:21-58` |
| 工单结束封存 | `src/core/tickets.ts:345-363` |
| 仅人消息可 resume | `src/core/tickets.ts:252-270` |
| worker 会话=worker-<id> | `src/executor/dsh.ts:24-26` |
| 并发槽+人加塞 | `src/executor/dsh.ts:171-199` |
| 模型只在创建时选 | `src/app/sessions.ts:150` |
| policy 每请求重生成注入 | `src/app/sessions.ts:244-249` |
| 工单结束禁工具 | `src/app/sessions.ts:289-297` |
| 准入默认矩阵 | `src/admission.ts:13` |
| observe 降级 would_accept | `src/policy.ts:55-58` |
| 配置不作废授权 | `src/policy.ts:113-118` |
| SQLite WAL+SCHEMA 11 | `src/app/store.ts:30-64` |
| stateDir 文件锁 | `src/app/runtime.ts:91-94` |
| inject 13 服务 | `src/index.ts:8` |
| 宿主 0.2.2-rc.5 | `D:\DSHarness\...\dsh\package.json:4,342` |
