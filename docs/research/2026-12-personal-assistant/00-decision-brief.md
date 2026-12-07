# 00 · 决策稿：DSH 个人主控助手（Super Agent 式）

> 2026-12-07 · 输入：01 官方原型深读 / 02 社区横评 / 03 记忆人设主动性 / 04 宿主能力地图
> 结论先行：**没有现成插件同时满足「自有记忆 + 独立人格立场 + 目标取向 + 管理 DSH/算力/任务」**；最贴近的是社区四强，但全部缺「多渠道算力调度」这一层——而这恰好是本工作区 mroute/quota/lan/tree 的现成能力。建议走 **C 路线：自研薄主控插件 `dsh-personal-core`**，复用四强与官方原型的设计，不 fork 任何一家。

---

## 1. 需求拆解（用户原话 → 五个能力）

| # | 能力 | 含义 | 现状 |
|---|---|---|---|
| 1 | 自身记忆 | 跨会话记住用户偏好、项目事实、历史决策、关系 | 组件成熟，但无一家与目标/人格深度绑定 |
| 2 | 独立人格立场 | 稳定身份、价值观、表达方式；敢不同意、给理由 | 人设插件多，但多为「语气皮肤」，无立场账本 |
| 3 | 目标取向 | 长期目标/项目/优先级，主动推进而非被动应答 | 官方原型与四强基本没有「目标」实体 |
| 4 | 管理 DSH/算力/任务 | 知道有哪些模型渠道/余额/节点/任务树，能派发与验收 | 四强全空白；mroute/quota/lan/tree 已有 |
| 5 | 一起工作 | 常驻、可被唤醒、有节奏地汇报与复盘 | 主动性组件有，但「看目标」而非「看环境」 |

一句话：市场供给是「记忆/人设/唤醒」三块分散积木 + 四个「陪伴或派发」成品；**缺的是把三者与算力/任务管理缝在一起的「参谋长」层**。

---

## 2. 官方原型：能抄什么，不能抄什么

仓库 `deepseek-ai/dsh-superagent-prototype`（MIT，25.2k★）是「GitHub 仓库值守」的团队工单系统，不是个人助手。

- **不能抄**：它的「记忆」是 `src/core/memory.ts` 49 行测试用内存仓储；KV 键族无任何用户画像；工单结束上下文封存（仅 human 消息可 wake）。README 自认「复刻不了人格、长不成私人助理」。
- **值得抄**：
  - `src/admission.ts` 的 3×3 准入矩阵 + `observe → auto` 强度阶梯（个人助手可简化为「唯一 owner=explicit」）；
  - `src/kv.ts` 的 typed KV 键族纪律；`src/app/store.ts` 的 SAVEPOINT + afterCommit 事务模式；
  - `src/executor/dsh.ts` 的 `worker-<ticketId>` 会话映射、目录 prepare、瞬态重试、WorkerSlots 并发槽、人消息加塞；
  - `src/app/prompts.ts` 的版本化/409/builtInBase 比对；policy 每请求重生成 `systemPrompt.section` 的注入点；
  - SETUP 的独立 profile/stateDir/文件锁/小时守护部署隔离。

## 3. 社区四强（全要素）

| 项目 | 强项 | 硬伤 | 适配结论 |
|---|---|---|---|
| **dsh-world** 0.8.8（606★/1.9 万下载，MIT，npm） | 纯文件记忆（note/日记/认识 wiki）+ 人设 + 自唤醒 + 微信/QQ；市场验证最好；默认全关的开关哲学 | 陪伴优先，工程任务编排弱；不调度渠道/余额 | 路线 A 首选；可作「生活面」参考，不作主控底座 |
| **droy**（moonoops，MIT，私有仓） | 官方原型的个人化深改：Core4 身份四文件、准全双工派发、多角色 Worker、3+1 算力槽 | 需 clone+build+link；engines 锁 0.2.1-alpha.2；长期记忆押注默认关闭的外部 Hindsight | 工程派发设计最值得抄，不建议直接装 |
| **dsh-living** 0.3.17（MIT，npm） | 10–60min 唤醒网格、三层 SQLite 记忆+夜睡整理、日预算/外发审计 | 明言不管 coding 会话；与第二个记忆插件互斥 | 唤醒与记忆机制参考 |
| **jingshen** 0.4.6（MIT，精确锁 rc.5） | 唯一可回滚改自身/宿主源码；语音/视觉 | 0★ 单人维护；自认「应用层控制不是防篡改边界」；Breeze 云 TTS | 只作设计参考，不作生产 |

## 4. 组件生态（路线 B 的积木）

- **记忆**：`@kenz1117/dsh-engram`（SQLite 三库 FTS+向量 RRF、SM-2，技术最完整）；`dsh-prime-memory`（18.8 万下载，BM25+向量，pre-step 注入）；`dsh-auto-memory`（CC 式，candidate/verified/disputed 治理最硬，检索最弱）；`memory-eternal`（MCP，人工审批入库，跨客户端）。
- **人设**：`dsh-persona-dafeiyu`（份额第一，分发器）；`dsh-agent-persona`（具名 section，按工作区/会话分发）；`whale-persona`（人设+记忆+关系三位一体，最重）。
- **主动性**：`dsh-proactive`（唯一真·定时+预算+冷会话 resume）；`@kanadego/dsh-heartbeat`（素材投喂，决策零模型成本）；宿主 `schedule_create` + `agent.followup()` 是原生原语。
- **硬互斥**：两款 `dsh-auto-memory` 同装；`feiyu-memory includePersona` 与其他人设插件；whale 双入口；`dsh-living` 与第二个记忆插件。
- **注入坑**：DSH preset `persona.complete:true` 会丢弃其他 section（openviking 实证）→ 人设必须走具名 section；order 0 会破 KV 前缀复用。

## 5. 宿主能力（0.2.2-rc.5 可用的正道）

- 提示词：`ctx.systemPrompt.section({name, order, text})`（每 step assemble，全局/agent 作用域可覆盖）+ `variable('name', () => value)`（模板 `{{name}}` 每次解析）。身份放高 order 稳定尾部，动态目标/记忆放 variable。
- 子会话：`ctx.subagents.startActivation({provider,label,name?,prompt,parent,signal,delivery,agentOptions})` → `{childId,result,dispose}`；`sendMessage` 续聊；`listDescendants` 发现；默认 maxDepth=1、maxActive=8。
- 目标：宿主 goal 是**会话级**，无跨会话创建 API → 个人目标必须自建存储。
- 定时：`schedule` 可冷拉起会话（`target: session/new_once/new`，new 下限 60s，Host 必须在跑）；会话工具面 `schedule_create`。
- 存储：`ctx.storageDomain.open(defineDomain({name,version,tables}))`，JSON/SQLite 后端；`domain/changed` 仅进程内。
- 资源读取：inject 共享服务 / 工具调用 / loopback HTTP（`webServer.port` + `connection.authenticatedUrl`，带凭据 URL 零日志）。
- 红线：guard 必须 opt-in；工具 schema 禁 type 数组（否则整套工具静默消失）；不碰 llm/stream、agent/request；凭据只走 `ctx.credentials`。

---

## 6. 三条路线

### A. 直接装成品
- 装 `dsh-world`（约 1–2h，npm + 重启）：立刻有陪伴型人格、文件记忆、自唤醒、微信/QQ。
- 代价：不是「参谋长」；工程任务/算力管理弱；它的记忆栈会占住坑位，后续自研要处理共存。
- 适合：先要「有个性的人」陪聊/生活，工作另配。

### B. 组合装配
- `@kenz1117/dsh-engram`（记忆）+ `dsh-agent-persona`（人设）+ `dsh-proactive`（唤醒）+ mroute/quota（算力）+ 现有 tree/flow（任务）。
- 代价：约 1 天可跑；但**没有目标实体与目标推进循环**；多面板/多状态目录；记忆与人设不绑定；「独立立场」仍是提示词皮肤。
- 适合：快速验证「记忆+人设+唤醒」体验，再决定是否自研。

### C. 自研薄主控（推荐）
- 一个插件 `dsh-personal-core`，把身份/记忆/目标/资源/主动性做成**一个 coherent 核心**；复用官方原型的准入与执行器设计、droy 的 Core4 身份、dsh-world 的文件记忆、dsh-living 的唤醒网格、以及本工作区 mroute/quota/lan/tree。
- 代价：MVP 约 3–5 个工作日（agent 连续施工 + lead 真机验收），完整形态约 2 周。
- 收益：唯一贴合「管 DSH/算力/任务」的路线；所有数据本地、可迁移；不被上游版本/作者绑架。
- 风险：记忆检索质量、注入 token 预算、主动性成本、私有服务漂移。

**推荐：C。** 若想先要「人」再要「参谋长」，可先 A 试用一周，但不要把 dsh-world 的记忆栈当底座（后续会冲突）。

---

## 7. C 路线架构（`dsh-personal-core`）

### 7.1 数据模型（`$DSH_HOME/personal-core/`）

```
personal-core/
├── persona/
│   ├── SOUL.md          # 语气/价值观/边界（字节稳定，具名 section 注入）
│   ├── IDENTITY.md      # 名字/角色/能力边界
│   ├── RELATIONSHIP.md  # 与用户的工作契约：如何分歧、如何汇报、称呼
│   └── HISTORY/         # 版本快照 + 变更审批记录
├── memory/
│   ├── memory.db        # SQLite WAL：facts / episodes / stances / review_queue（FTS5）
│   └── export/          # 可选 Markdown 镜像（人可读、可迁移）
├── goals/
│   ├── active.json      # [{id, statement, why, success, deadline, status, next_check, scratch, project}]
│   └── done.jsonl       # append-only 归档
└── state.json           # 心跳：last_tick / 今日预算 / 静默时段 / 上次简报
```

### 7.2 五个模块

1. **身份（persona）**
   - 三份 Markdown + 历史版本；设置面板可编辑，保存走「快照 + 用户确认」。
   - 注入：`systemPrompt.section('personal-core:identity', order≈9000)`，只读、字节稳定；`RELATIONSHIP` 中明确「可以不同意、必须给理由与置信度、不得谄媚」。
   - 立场账本：`stances` 表记录「对某项目/决策的当前立场 + 置信度 + 依据 + 时间」，跨会话保持一致；变更留痕。
2. **记忆（memory）**
   - 三层作用域：`user`（跟人走）、`project`（跟工作区走）、`episode`（每日事件）。
   - 写入：`assistant_remember` 工具（AI 只能写 candidate）；用户确认或证据门后转 verified；disputed 永不注入。
   - 读取：`assistant_recall(query, scope)`；新会话 boot 摘要（verified 事实 top-N + 活跃目标 + 最近决策）≤2000 字符。
   - 治理：去重、时效衰减、容量上限、导出/删除；绝不存凭据。
3. **目标（goals）**
   - 目标实体含「为什么/成功标准/下次检查/进展便条」；工具 `goal_add/update/list/review`。
   - 注入：`variable('personal_core_goals', () => 摘要)`，只放 top 3 + 到期检查；不破坏前缀缓存。
   - 推进循环：心跳读目标与 scratch → 确定性 diff → 有变化/到期才唤醒主会话；无变化 NO_REPLY（零模型成本）。
4. **资源（resources）**
   - `assistant_brief` 工具聚合：quota 快照（loopback HTTP）、mroute 动态快照/渠道表（读配置或 HTTP）、LAN 节点状态（`/status`）、tree/flow 运行中任务、schedule 清单。
   - 派发纪律：派子会话前先取 mroute 清单；`assistant_dispatch`（P1）封装 `startActivation` + 模型降级链（被策略门拒则省略 assignee）。
5. **主动性（rhythm）**
   - 心跳：每日 09:00 简报 + 可选 60min 目标巡检；静默时段、每日预算、洪泛守卫、空 scratch 跳过（抄 OpenClaw 四件套）。
   - 唤醒：`agent.followup()` 唤醒热会话；冷会话用 `schedule` 投递。
   - 投递：复用已装飞书 mirror / `feishu_send`，不新建渠道。

### 7.3 注入策略（不撞 KV 前缀）

| 层 | 内容 | 位置 | 稳定性 |
|---|---|---|---|
| 身份 | SOUL + IDENTITY + RELATIONSHIP | 具名 section，order 高（≈9000） | 字节稳定，改文件才变 |
| 目标 | top 3 活跃目标 + 到期检查 | `variable`，prompt 尾部 | 每 step 解析，变化小 |
| 记忆 | boot 摘要（首条消息后） | 首条消息 `[MEMORY]` 块 | 会话内冻结 |
| 资源 | `assistant_brief` 按需工具 | 工具结果 | 不常驻 |

### 7.4 MVP（P0，3–5 天）

- 插件骨架 + Config schema + storage/domain。
- persona 三文件 + 具名 section + 编辑/版本。
- memory 表 + `remember/recall` + boot 摘要。
- goals 表 + `goal_*` 工具 + 注入。
- `assistant_brief`（quota + mroute + LAN）。
- settings section（只读预览 + 简单编辑）。
- selfcheck（单元 + 安装/重启真机验收）。

### 7.5 P1（再 3–5 天）

- 心跳 + 每日简报 + 飞书投递。
- `assistant_dispatch` + 策略门降级链。
- sidebar 面板（身份/目标/记忆审核/资源）。
- 记忆夜间蒸馏（LLM 提炼 + 人工审核队列）。

### 7.6 验收标准（P0）

1. `plugin_manager` 安装后工具面出现 5 个 `assistant_*`，无静默消失。
2. 新会话 system prompt 含身份段；不同会话身份一致。
3. 会话 A 说「记住我偏好 X」→ 新会话 B 能召回；重装/重启后仍在。
4. 目标新增后，新会话注入 top 3；`assistant_brief` 返回真实 quota/mroute/LAN 数字。
5. 修改 persona 文件后新会话生效；旧会话不串。
6. selfcheck 全绿 + lead 真机复跑。

---

## 8. 风险与红线

1. **策略门**：子会话 assignee 放行面随模型档位漂移 → 派发代码必须带降级链（省略 assignee 继承父路由）。
2. **私有服务漂移**：`connection.authenticatedUrl` / `webServer` / `sessionProjections` 无公开契约 → 收敛到单函数，升级首查。
3. **工具静默失败**：schema 禁 type 数组；每个工具平级 try 注册；注册结果落日志 + `Tool.listTools` 探针。
4. **记忆质量**：先人工审核 + 简单检索，不要一上来做向量库；避免「记了一堆没用的」。
5. **主动性成本**：心跳决策零模型；唤醒用短上下文；每日预算硬上限。
6. **人格不是魔法**：独立立场靠「人设 + 立场账本 + 分歧协议」三件套，不承诺「有意识」；用户可随时改人设。
7. **不碰红线**：llm/stream、agent/request 改道、guard 默认关、凭据只走 `ctx.credentials`、`authenticatedUrl` 零日志。

## 9. 待用户拍板

1. 路线：C 自研（推荐）/ A 先装 dsh-world / B 组合 / D 试 droy。
2. 助手人设：名字与风格（冷静参谋长 / 直言合伙人 / 温和管家 / 自定义）。
3. 主动性边界：只日报 / 定时提醒与推进 / 预算内可自主派发子任务 / 可改 DSH 配置（需逐次确认）。
4. 记忆隐私：是否允许记录项目路径、决策理由、个人偏好；哪些绝不入库。

---

*证据索引：同目录 01/02/03/04 四份报告；市场目录 `%TEMP%\awesome-dsh-plugins.json`（2026-12-04，14,730 条）；宿主 asar `D:\DSHarness\resources\app.asar\dsh\`（0.2.2-rc.5）。*
