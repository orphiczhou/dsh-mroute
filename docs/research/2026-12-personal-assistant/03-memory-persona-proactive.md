# 03 · 记忆 / 人设 / 主动性插件横评 + OpenClaw 参考

> 研究产物，2026-12-07。素材：npm registry 元数据（`registry.npmjs.org`）、各包 README 全文、市场目录 `%TEMP%\awesome-dsh-plugins.json`、clawdocs.org 文档镜像（`%TEMP%\research03-openclaw\`）、同目录 [04-dsh-capability-map.md](04-dsh-capability-map.md)（DSH 宿主原语对照，本文直接引用其结论）。只读调研，未安装任何包。不确定处标【推断】。
>
> 同名包纪律：`dsh-auto-memory`（146★，Claude Code 式）≠ `@a9i5k4/dsh-auto-memory`（216★，语义唤起引擎）；`dsh-engram`（无名版）≠ `@kenz1117/dsh-engram`（83★，记忆宫殿）；`dsh-plugin-memory` 有三个同名 npm 包，本文取 50★/3.2 万下载的 LLM-Wiki 版（v0.22.0）；`dsh-proactive` 取 18★ 唤醒版而非市场目录里同名的多模型调度包。

---

## 1. 记忆插件矩阵

| 插件（npm 最新版 / 许可 / 更新） | 存储介质 | 检索 | 注入点 | 作用域 | 容量与治理 | 依赖 | 成熟度 |
|---|---|---|---|---|---|---|---|
| **@kenz1117/dsh-engram** 0.13.18 / MIT / 12-04 | SQLite 三库：`user.db`（跟人）+ `project-<gitOrigin哈希>.db`（跟仓库，无 git 回退 cwd sha256）+ `shared.db`，目录 `$DSH_HOME/engram` | FTS5 + 本地向量 + RRF 融合；SM-2 间隔复习 | `[RECALL]` 会话首条消息自动召回 + 工具按需 | 用户/项目/共享三宫殿，逐条判 scope 落库 | 巩固蒸馏、衰减遗忘、历史会话回填（幂等 (会话,轮次) 键）、pending 补做 | 无（宿主注入 peers） | 83★/1.3 万下载，活跃（PR 治理成熟），**记忆类最完整** |
| **dsh-prime-memory** 0.31.2 / MIT / 12-06 | `~/.dsh/memory/`（conversations/records/scenes/ + memory.db SQLite，滚动清理默认 365 天） | BM25 + 向量混合 | `agent/pre-step` 合成消息 + agent 作用域 `systemPrompt.context` 稳定区（`<user-persona>`） | chat/work 双族隔离 | L0-L3 蒸馏（原子事实→场景→画像），去重、时效加权 0.5^(d/30) 地板 0.5 | sqlite-vec、jieba、undici、schemastery | 59★/18.8 万下载（下载量记忆类第一）；与 dsh-layered-memory 同源（俄文 README 即同一套架构，dist-tags 带 dsh-0.1.5/0.1.7/0.2.1 通道） |
| **dsh-layered-memory** 0.11.0 / MIT / 09-07 | 同 prime-memory（`~/.dsh/memory/`） | 同上 | 同上（README 明写 pre-step + systemPrompt.context） | chat/work | 同上；实测：注入占每轮输入 ~10.3%、蒸馏每条 ≈2727 输入/240 输出 token、缓存率 89.1% 不伤 KV | 同上 | 22★/1375d，prime-memory 社区热度更高 |
| **@a9i5k4/dsh-auto-memory** 3.4.7 / BSD-3-Clause / 12-03 | 三层 Markdown：`~/.dsh/memory/MEMORY.md`（用户级）+ `~/.dsh/memory/workspaces/{ws}/MEMORY.md`（项目）+ 每日日志；config `~/.dsh/dsh-auto-memory.json` | 词法+语义+时间三臂融合（Transformers.js 本地模型，Python 引擎可选 ~200-400MB venv+539MB 模型） | 静态纪律进 system prompt（字节级稳定）+ 动态记忆运行时快照**固定边界**注入（前缀缓存永不失效）+ Tier-0 目录渐进披露 | 用户/项目 | 交接账本+PLAN 白板跨窗口；自动化沉淀每日限额+30min 冷却；水位感知 | 无 npm deps（语义引擎自带） | 216★/1.9 万下载，最热；**唯一认真处理 KV 缓存与注入体积计量** |
| **dsh-auto-memory**（Claude Code 式）1.13.0 / MIT / 12-04 | 纯 Markdown typed 文件 + `MEMORY.md` 索引（兼容 CC 生态） | 关键词/索引（无 embedding） | system prompt 段（order 4000）每步重求值，无记忆零占用；写入下一会话生效 | 工作区+用户双层，跨项目隔离 | 可信状态机 candidate/verified/disputed/superseded，disputed 永不注入；跨进程文件锁；毒提示守卫（`{{{ }}}` 炸弹拦截） | yaml、schemastery | 146★/2.5 万下载；**治理设计最硬**但检索最弱 |
| **dsh-engram**（无名版）0.9.7 / MIT / 11-25 | 宿主 `ctx.storageDomain` 单元 `~/.dsh/storages/dsh_engram.json`（**不另建 SQLite**，复用 `ctx.sessionQuery` FTS） | 确定性 BM25 + 可选跨会话 FTS + 可选跨工作区召回 | 首条消息 `[RECALL]` ≤3 条（默认 700 字符）+ `[ENGRAM]` 符号索引按会话冻结（前缀稳定） | 工作区默认隔离，`recallScope: global` 可开 | 记忆 GC（TTL 归档+超容量淘汰）；ESR 任务证据闭环（esr_close 需 artifact+evaluation+memory_refs）；Context Ledger 净 token 账本 | zod | 9★，但设计深度高（π-ESR 理念） |
| **meow-memory** 0.33.6 / MIT / 12-04 | `node:sqlite` 七层表：soul/user/project/fact/lesson/topic/rules | 关键词（层内查询） | 静态 section `meow-memory:guide` 一次注册（cache 友好）+ 关键词命中注入 + 首条消息 | 七层天然分作用域 | idle 窗口 dream 整理（峰时抑制）；228 测试 | 无（node:sqlite 内置） | 未知★（市场目录收录）；轻量干净 |
| **memory-eternal（@mengbot/mem）** 0.60.0 / MIT / 12-05 | 本地 SQLite WAL（vault 默认 `~/.dsh/memory-vault`；云端按 owner 分目录可选）；**DSH 侧挂成 MCP 服务**（`~/.dsh/mcp-servers.json`） | FTS5/BM25 全在 SQLite，**召回零模型调用**（p50 2.3ms） | MCP 工具按需（非自动注入） | 一人一库；多库；多客户端共享（DSH/Claude Code/Codex/Cursor/OpenClaw...） | **三库分离（提案/待审/主库）+不可变审计日志+人工审批才入库**；token 账本 | schemastery | 244★/1633d；审批治理最严，跨客户端迁移性唯一 |
| **@furongjun1999/dsh-memory** 0.11.4 / MIT / 12-03 | （README 未采集到详情）【推断：普通本地记忆】 | — | — | — | — | schemastery | 低热度，备选 |
| **@openviking/dsh-memory-plugin** 1.0.1 / Apache-2.0 / 12-03 | **外部 OpenViking 服务器**（`viking://~/memories`） | 服务器侧 | `agent/pre-step` waterfall 注入 **user 消息**（source.kind `plugin:openviking-memory`）而非 system prompt——因 DSH preset `persona complete:true` 会 assembly 后整替 prompt 丢掉其他 section | 客户端上下文空间 | 服务器治理 | 无 | 依赖外部服务，个人栈不适用，但**注入位研究价值高** |
| **graph-memory** 1.5.8 / 无 license 字段 / 2026-04 | SQLite（`~/.openclaw/graph-memory.db`，@photostructure/sqlite 预编译） | 类型图节点(TASK/SKILL/EVENT)+关系边，社区+PPR 排序 | OpenClaw 侧 `systemPromptAddition`（XML）；`recallMaxNodes 6` | per-agent | 社区聚类 | openai（嵌入） | 683★，OpenClaw 插件，DSH 需改造 |
| **feiyu-memory** 4.1.0 / MIT / 11-08 | `~/.dsh/feiyu-diary/`（diary/*.jsonl 第一人称日记 + 手记.md） | 关键词+salience（每天衰减） | `systemPrompt.section('feiyu:memory')`（默认预算 3000/6000 token、recallFanout 15、includePersona 可关） | 用户（跨会话） | 无审批 | 无 | 19★/3386d；日记式人格记忆，与人设耦合最深 |
| **dsh-plugin-memory**（LLM-Wiki）0.22.0 / MIT / 11-30 | 纯 markdown + git（LLM-Wiki 模式）默认 `~/.memory`（解析序 `$MEMORY_DIR`→`./.memory`→`~/.memory`，`memoryDir` 可指进项目） | BM25F 中文 2/3/4-gram + 同义词 | **boot 块**（默认首条消息后注入+仅当前会话；boot 快照模式 session 冻结保前缀缓存） | 记忆库即作用域 | remember/recall/consolidate/forget 工具；`/memory on\|off` chip | 无 | 50★/3.2 万下载（下载量极高）；**附带 SOUL.md 人格，与本任务三积木一站式** |
| **dsh-chat**（对话记忆视角）0.1.0-rc.36 / MIT / 09-14 | 房间状态文件（仅所有者权限） | — | @提及+冷会话唤醒投递 | 房间 | — | 无 | 4★，主要是主动沟通积木（见 §3） |

**矩阵结论**：注入点四流派——① system prompt 段（dsh-auto-memory CC 式、feiyu、whale-persona 记忆）：缓存友好但响应慢；② pre-step hook（prime/layered、openviking）：DSH 原生推荐位（04 报告 §2）；③ 首条消息 boot 块（dsh-plugin-memory、kenz engram [RECALL]、meow、a9i5k4 唤起）：一次注入+会话内稳定；④ MCP/工具按需（memory-eternal）：零自动成本。治理光谱从「全自动」(prime/a9i5k4) 到「全自动+证据门」(dsh-engram 无名版 ESR) 到「人工审批」(memory-eternal、whale-persona proposed→confirm)。

---

## 2. 人设/身份插件矩阵

| 插件 | 人设存放 | 注入层 | 多套切换 | 与记忆/关系耦合 | 影响工具行为 |
|---|---|---|---|---|---|
| **dsh-persona-dafeiyu** 0.8.0（127★/1.5 万下载） | profile 下 `personas.json` + 面板 | system prompt 注入**当前选中人设**；resolvePersona() 阶梯：会话→工作区→全局（「本会话不启用人设」是终止符不再回落） | ✓ 三档+库导入；输入框上方切换条（0.2.1-rc.3+ slots.inject chip） | 独立，无记忆耦合 | 否（纯 prompt） |
| **whale-persona** 0.17.7（15★） | config.json（自称/称呼/关系立场/性格/工作契约/思维链语言/形象/语气，opt-in、可按模型覆盖） | 系统提示词**具名段三段**（order 0/20/10200）；两种入口（DSH 插件段 vs CC hook）禁止同时挂（tests G5/G9/G10 段名零交集） | ✓ SillyTavern 角色卡 v2/v3 导入导出 | **深度耦合**：长期记忆人工确认闸门（AI 只能提 proposed 候选→人 confirm 转正→append-only 重放；注入为「数据非指令」引号块）；reflex 条件反射规则代码层注入一步指令（默认零规则） | 部分（reflex 规则） |
| **dsh-agent-persona** 0.2.4（22★/4852d） | `~/.dsh/dsh-agent-persona/` | system prompt **section `agent-persona` 紧跟 DSH 自带身份行**；保存后已组装会话空闲自动刷新（维护轮不调模型，0.2.2-rc.1 实测） | ✓ 按工作区路径/会话 id 分发（exact/prefix/contains/regex；会话 3 分>工作区 1 分）+ 默认人设兜底（同时仅一条） | 独立 | 否；「替换」模式只动自己那段，Agent 预设 persona 优先 |
| **dsh-global-prompt** 0.1.2（3★） | 全局/各工作区 `AGENTS.md`（GUI 编辑） | 重启用 dsh-agent-instructions 注入（web-app 默认禁用该 bundle）+可选「我是 DeepSeek Harness」身份行；`{{model}}/{{cwd}}` 占位 | ✗（文件即人设） | 与 AGENTS.md 工作区指令同位 | 弱 |
| **dsh-persona-shell** 0.5.6（12★/3266d） | 预设四人格 | **不在系统提示词**：每条助手汇报用选定人格**转述**（输出侧包装） | ✓ 会话级开关 | 无 | 否（输出层） |
| **dsh-soul-md** 0.14.0（README 仅 141B，产品信息不足） | 【推断：SOUL.md 文件】 | 【推断：注入 SOUL.md】 | ? | ?（名字与 OpenClaw SOUL.md 同构，可能直接移植该设计） | ? |
| **dsh-chat** 0.1.0-rc.36 | 会话本身即角色载体 | 群聊室 @提及 | 房间=多角色 | 无 | 否 |

**矩阵结论**：人设注入的三个坑——① **order 0 破前缀复用**（04 报告结论：身份段应放高 order 稳定尾部）；② DSH preset `persona.complete:true` 会丢弃其他 section（openviking 实证）→ 人设插件必须走具名段或预设内 persona，不能裸拼；③ 输出侧转述（persona-shell）与 prompt 侧人设是正交能力。whale-persona 是唯一「人设+记忆+关系」三位一体但最重；dafeiyu 是市场份额第一的分发器。

---

## 3. 主动性插件矩阵

| 插件 | 唤醒机制 | 冷会话拉起 | 触发后做什么 | 防骚扰/烧钱 | 权限边界 |
|---|---|---|---|---|---|
| **dsh-proactive** 0.3.2（18★/8792d） | `proactive_set` 自设闹钟：once/interval/cron+jitter；声明式 schedule 文件幂等同步 | 冷会话 **session resume** 唤醒 | agent turn（宿主 `agent.followup()` 通道【推断】） | 安静时段+每日投递预算+`min_idle_seconds`；`proactive_reclaim` 墓碑折叠 | host 级挂载；web 面板（settings 节+会话页签 SSE） |
| **@kanadego/dsh-heartbeat** 2.4.0（35★/5537d） | 默认 60min±20% 随机心跳（自动注册心跳专用 preset） | 心跳专用会话（数据 `~/.dsh/heartbeat-data`） | 按兴趣上网逛→素材池→攒够向**绑定会话递素材**（说不说由会话 agent 定）；`person_write/person_read` 维护兴趣画像 | 静默时段/主会话忙/每日上限/冷却**全在代码层**；决策表达相**不调模型** | 自主但只产素材不直发用户 |
| **dsh-simulated-life** 0.1.3（7★/1779d） | 无真正唤醒——被动跟随 | — | `.life/` 近 24h 生活事件每轮注入（滑动窗口+会话去重）；`life_react` 工具回填 | 注入体积受窗口限制 | 依赖 @deepseek-ai/cordis、dsh-llm、dsh-agent |
| **@stardustlc/dsh-dream** 0.20.1（14★/10966d） | 无定时唤醒——任务后触发 | — | 任务经验提取→人工审阅队列（J 采纳/K 备忘/A 归档/D 删除）→召回采纳经验→AGENTS.md 规则 diff 预览回滚 | 人工审阅闸门 | dream-protocol skill；@stardustlc/dsh-updates 依赖 |
| **dsh-chat**（群聊） | @提及+冷会话唤醒投递 | 宿主 session-persistence 拉起 | 跨会话/跨主机消息路由（dsh-weave） | 需要自建房间 | 房间状态文件仅所有者 |
| （宿主原生） | **schedule_create** 会话工具=定时唤醒原语（04 报告 §5：本会话/固定新会话/每次新会话三目标）；`agent.followup()` 唤醒热会话 | 宿主冷会话投递链已存在 | — | — | — |

**矩阵结论**：DSH 侧「真·主动」只有 dsh-proactive（定时+预算+冷会话）；kanadego-heartbeat 是「自主生活流」（素材投喂型，成本最低因决策不调模型）；simulated-life/dream 是被动增强。事件驱动唤醒（OpenClaw 的 exec 完成唤醒）在 DSH 侧需 `agent.inject()` 监听外部事件自行拼装【推断】。

---

## 4. 组合冲突判断

**注入顺序 / KV 缓存**：
- persona 段 order 0（whale）+ 记忆 system prompt 段（dsh-auto-memory CC 式 order 4000）：段位不撞可共存，但 whale 三段中 order 0 段在身份行之前会**破前缀复用**（04 报告）——建议 whale 的身份类段改高 order 或接受缓存损失。
- 两款记忆同时挂（如 prime + kenz-engram）：各自走 pre-step/首条消息注入，**token 双倍消耗**，语义重叠（都召回「用户偏好」），非互斥但无收益。
- feiyu-memory `includePersona` 默认 true——与任何人设插件同装会**人设注入两遍**，需手动关其一（README 明示装别的 persona 插件就关）。
- whale-persona 双入口（插件段 + CC hook）同挂=注入两遍（其 tests 钉死禁止）。
- openviking 用 user 消息注入避开 preset persona 整替——若同装 system prompt 段型人设（dafeiyu/agent-persona），两者物理不撞（一个在 prompt、一个在消息流），**可共存且互补**。
- pre-step 注入型（prime/layered）+ 首条消息 boot 型（plugin-memory）：注入位不同可共存；但 prime 每轮 ~10% 输入开销 + boot 一次性，预算要合并算。

**存储路径**：
- `~/.dsh/memory/`（prime/layered）与 `~/.dsh/memory/MEMORY.md`（a9i5k4 用户层）与 `~/.dsh/memory/workspaces/`（a9i5k4）——**prime/layered 的 memory.db 和 a9i5k4 的 MEMORY.md 同根但不同文件，不互斥但易混淆**；卸载清理语义上危险（删目录=删对方数据）。
- kenz-engram `$DSH_HOME/engram`、dsh-engram(无名) `~/.dsh/storages/dsh_engram.json`、feiyu `~/.dsh/feiyu-diary/`、plugin-memory `~/.memory`：各自独立无冲突。
- **注意**：prime-memory 与 dsh-auto-memory(CC 式) 同装会争 `~/.dsh/memory/` 语义（prime 是 SQLite 目录、CC 式是 MEMORY.md），文件不重叠但人清洗时会误伤——记为「共存但清理陷阱」。

**面板入口**：
- kenz-engram 用 `sidebar.panellist`+`main` 顶层侧栏；a9i5k4 十二页签面板；feiyu/plugin-memory 各有面板/看板；dafeiyu 有切换条+设置页；whale 有 whale-persona-ui。DSH 侧栏槽位有限（04 报告 §4），3+ 个重面板插件同装会**侧栏拥挤**，非互斥。
- dsh-global-prompt 重启注入依赖 dsh-agent-instructions（web-app 默认禁用）——与任何「已组装会话空闲刷新」型（agent-persona）机制重叠但对象不同（全局文件 vs 人设条目），可共存。

**Preset / 会话模型**：
- kanadego-heartbeat 自动注册心跳专用 preset——若用户会话预设已指定 persona，心跳会话将**继承该 persona**（prompt 面正常行为，但设计时要意识到心跳人格=主会话人格）。
- dsh-chat 群聊会话与普通会话并存无冲突。

**互斥清单（硬）**：whale 双入口同挂；feiyu includePersona 与其他人设插件同开；两款 dsh-auto-memory 同装（npm 包名不同可同装但语义完全撞车，**绝对不要**）；dsh-proactive 与宿主 schedule_create 并用非互斥但计划重复（建议 proactive 管跨会话、schedule_create 管会话内提醒）。

**可共存推荐对**：kenz-engram（记忆）+ dafeiyu 或 agent-persona（人设）+ dsh-proactive（唤醒）——注入位（首条消息/system prompt 段/宿主调度）三不撞，存储三目录独立，面板只有 kenz 一个重面板。

---

## 5. OpenClaw 拆解（v2026.10.4，clawdocs.org）

**Gateway 进程模型**：每 host 一个长驻 Node 进程，拥有 messaging channels、跑 agent turns、WebSocket+HTTP 单端口（默认 127.0.0.1:18789）。CLI/ControlUI/桌面移动 app/paired nodes 都是它的客户端。协议 v4 JSON 文本帧（req/res/event）；握手 challenge nonce+Ed25519 设备签名；token/password/trusted-proxy 认证；**命令队列按 sessionKey 串行**（同会话同时只有一个 run）；exec approvals（full/ask/auto）；RPC 含 chat.send/sessions.create/agent.wait/heartbeat last-heartbeat/set-heartbeats/wake/memory.*/agents.*/config.*/plugins.*；idempotencyKey 去重；openclaw.json 热重载。

**workspace 文件（纯 Markdown，无隐藏状态原则）**：默认 `~/.openclaw/workspace`——
- `MEMORY.md`：长期精选记忆，会话启动注入（仅 main private session），bootstrapMaxChars 默认 20000/文件；
- `USER.md`：用户偏好，独立 4000 字符预算；
- `memory/YYYY-MM-DD.md`：日记，不每轮注入（今天+昨天仅 /new 或 /reset 加载），其余靠 memory_search/memory_get；
- `DREAMS.md`：dreaming 输出供人读；`AGENTS.md` 操作指令每会话加载；`SOUL.md` 人设语气；`IDENTITY.md` 名/氛围/emoji。

**memory_search**：混合检索=向量 0.7+FTS5 BM25 0.3 融合 × recency decay（日记 30 天半衰期）×importance×MMR 多样性重排；索引 per-agent 在 `~/.openclaw/agents/<id>/agent/openclaw-agent.sqlite`（Postgres 可选）；嵌入默认 OpenAI（可换 local/ollama/lmstudio）。

**dreaming**（memory-core 插件，默认开，03:00 cron，独立于 heartbeat）：Light(排序去重)→REM(主题反思摘要，不写 MEMORY.md)→Deep(候选晋级写 MEMORY.md)；信号权重 relevance .30/frequency .24/query diversity .15/recency .15/consolidation .10/conceptual richness .06 + minScore 门。插件槽 `plugins.slots.memory` 决定谁填记忆位（memory-core/Active memory/Honono/memory-lancedb/memory-wiki/graph-memory）。

**heartbeat**（2026.8.1 起为 system-owned automation）：同一 cron 调度器每 heartbeat-enabled agent 一个 monitor job；config `agents.defaults.heartbeat`/`agents.entries.<id>.heartbeat`=期望态，Gateway 启动写 monitor 行。每 tick=main session 一个 agent turn（prompt 原文作 user 消息，无专属 system prompt）；isolatedSession:true 换新会话、lightContext:true 跳过 bootstrap 文件。回复契约 NO_REPLY 或纯 alert 文本。cadence `every` 默认 30m；activeHours 窗口；busy defer；**事件唤醒**（后台 exec 完成）限流 30s 间隔+60s 内 5 次洪泛守卫；投递路由 target owner/last/channel/none + heartbeatVisibility 三开关全关则跳过；成本=完整 agent turn（非 isolated ~100K token，isolated 降至 ~2K；省钱杠杆序：isolatedSession>便宜模型>更长 every>activeHours>lightContext>小 scratch）；scratch 监控清单存共享状态库、附进 prompt，agent 可经 heartbeat_respond 的 scratch 参数重写；**empty scratch 跳过 run**。

**DSH 已有原语 vs 需自研**（对照 04 报告）：
- 已有：会话/工作区模型、schedule_create（≈ OpenClaw cron 子集）、`agent.followup()`（≈ chat.send 唤醒）、`systemPrompt.section/variable`（≈ bootstrap 注入，且 OpenClaw 无 KV 优化而 DSH 有）、sessionQuery FTS（≈ memory_search 的 BM25 半臂）、storageDomain（≈ workspace 文件）、MCP（≈ 插件槽）。
- 需自研/补：**事件唤醒**（OpenClaw 的 exec 完成唤醒+洪泛守卫——DSH 侧需监听 exec 事件注入）、**memory_search 向量臂**（DSH 无嵌入服务）、**dreaming 整理**（夜间蒸馏——现有插件已各做各的）、**投递路由决策**（target owner/last/channel——DSH 侧需 feishu/web 通知面拼接）、**scratch 清单**（心跳间持久监控状态，DSH 侧可用 storageDomain 实现）。
- 工作区已有 `openclaw acp --session agent:main:main` 外部子代理集成（AGENTS.md §11），异步返回实测 ACP_PROD_OK——**OpenClaw 整体可作为 DSH 的主动性+渠道外挂**而非自研对象。

---

## 6. 最小可组合栈（推荐）

目标「一个有人格、有记忆、会主动推进目标、能管理 DSH 的助手」，推荐 4 件套（皆为 MIT，注入位/存储/面板三不撞）：

1. **@kenz1117/dsh-engram**（记忆主干）——角色：用户/项目双层长期记忆+自动摄取+复习+衰减。安装顺序第一位（先攒数据）。配置要点：开 `ingest`（自动摄取）、画像注入默认开、`dbDir` 留默认跟 `$DSH_HOME`。成本：FTS+本地向量零 API，摄取走宿主当前模型每轮一次（低 confidence 写入）+蒸馏提示，估算每会话 ~1-3K token。
2. **dsh-agent-persona**（人设分发）——角色：主控助手人格按工作区分发+默认人设兜底。配置要点：人设写在 section `agent-persona`（紧跟身份行、高稳定位），用「替换」模式避免与预设 persona 打架；每工作区一条+一条默认人设。成本：人设正文本身（~500-2000 字符）+ 空闲刷新维护轮（不调模型）。
3. **dsh-proactive**（主动唤醒）——角色：跨会话目标推进的定时器（once/interval/cron）。配置要点：schedule 声明式文件入库；开安静时段+每日投递预算；与宿主 schedule_create 分工（proactive 管跨会话、schedule_create 管会话内）。成本：每 tick 一个 agent turn（建议 isolated 心智：短上下文任务）。
4. **宿主原语直接用**（第 4 件是「零安装」）：`agent.followup()` 唤醒热会话、feishu 插件投递通知面（AGENTS.md §4 的 lark-cli/feishu 通道）——主动性栈的「最后一公里」不装新插件。

备选替换：若要人格与记忆深度耦合（「它记得你」的体验），把 1+2 换成 **whale-persona**（人格+关系+记忆闸门一体）+ 保留 kenz-engram 做项目记忆（两者注入位：whale 具名段 + kenz 首条消息，可共存；注意 whale 身份段 order 0 的缓存代价与 feiyu 陷阱不适用因不装 feiyu）。若要 OpenClaw 级生活流体验，加装 **@kanadego/dsh-heartbeat**（素材投喂，决策零模型成本）。

**不推荐同装**：两款 dsh-auto-memory 任一与 kenz-engram（记忆语义重叠双成本）；dsh-persona-shell 与 agent-persona（输出转述与 prompt 人设叠加人格漂移）；feiyu 与任何人设插件（includePersona 陷阱）。

## 7. 自研三分法 + 最小数据模型

| 块 | 直接复用 | 改造借鉴 | 自研 |
|---|---|---|---|
| **记忆** | 宿主 `ctx.sessionQuery`（FTS 半臂）、`ctx.storageDomain`（数据落点）、kenz-engram 的「用户库/项目库分离+逐条判 scope」数据布局 | OpenClaw memory_search 的混合权重公式（向量 0.7+BM25 0.3×recency×importance×MMR）——抄设计换实现（DSH 无嵌入服务，先 BM25-only，向量臂后补）；kenz 的 SM-2 复习与衰减遗忘调度 | **注入策略与治理**：三档信任状态机（candidate/verified/disputed——dsh-auto-memory CC 版的治理设计直接搬）+ ESR 式证据门（记忆晋级需证据引用）——治理是所有现有插件最弱的一环；事件记忆→长期记忆的晋升规则 |
| **人设** | DSH 具名段机制（`systemPrompt.section`，order 放高稳定尾）；agent-persona 的分发打分（会话 3>工作区 1，精确>前缀） | OpenClaw SOUL.md/IDENTITY.md/USER.md 三文件分工（语气/身份/用户偏好分离——比单块 personas.json 更清晰） | **人设与记忆的引用绑定**：人设条目可引用记忆条目（「称呼偏好」指向 USER 库某条 verified 记忆），人设更新走记忆同款审批闸门——没有任何现成插件做这个 |
| **主动性** | 宿主 `schedule_create`/`agent.followup()`/feishu 通知面 | OpenClaw heartbeat 的「scratch 清单+empty scratch 跳过+busy defer+洪泛守卫」成本治理四件套（抄代码层防骚扰逻辑）；dsh-proactive 的墓碑折叠 | **目标推进循环**：心跳 tick 读「目标清单」（storageDomain JSON）→对照 scratch 判断进展→只在状态变化时唤醒主会话并投递——OpenClaw 的 tick 是「看一眼环境」，DSH 个人助手需要「看一眼目标」，这是空白 |

**最小数据模型**（单插件 `dsh-personal-core`，目录 `$DSH_HOME/personal-core/`）：

```
personal-core/
├── persona/
│   ├── SOUL.md          # 语气/性格/表达方式（高 order 具名段，字节稳定）
│   ├── IDENTITY.md      # 名字/角色定位/能力边界
│   └── bindings.json    # 分发规则：工作区/会话 → persona 条目（agent-persona 打分制）
├── memory/
│   ├── user.db          # 用户级（跟人走）：偏好/事实/关系（SQLite，FTS5）
│   ├── project-<hash>.db# 项目级（跟仓库走），无 git 回退 cwd 哈希
│   └── review-queue.jsonl # 晋升队列：candidate → (人工/证据门) → verified/disputed
├── goals/
│   ├── active.json      # 目标清单：[{id, statement, next_check, scratch}]
│   └── done.jsonl       # 已结目标存档（append-only）
└── state.json           # 心跳状态：last_tick/每日预算计数/静默时段配置
```

**注入策略**（三积木三条线，互不撞 KV）：
1. **人设**：system prompt 具名段（SOUL+IDENTITY 拼接），order 高位（尾稳定区），每步重求值但字节级不变（除非用户改文件）——缓存零损失。
2. **记忆**：会话首条消息后注入 boot 块（`[MEMORY]` 精选 ≤2000 字符 + `[GOALS]` 活跃目标一行一条）；工具 `memory_search/memory_save` 按需；晋升写入走 review-queue（会话内 AI 只能提 candidate）。
3. **主动性**：心跳=宿主 `schedule_create` 定时（60min±jitter）→ 读 `goals/active.json` 对照 `scratch` → 状态无变化 NO_REPLY 跳过、有变化 `agent.followup()` 唤醒主会话+feishu 投递；预算/静默/洪泛守卫抄 OpenClaw 四件套进代码层。

**成本估算**（每心跳）：scratch 对照零模型调用（确定性 JSON diff）；唤醒时一个短上下文 turn（isolated 式 ~2K token 起）；记忆 boot 块每新会话一次性 ~2000 字符。

---

*证据索引：npm registry 各包 metadata（`%TEMP%\research03-npm\`）；README 全文（`%TEMP%\research03-readmes\`，行号见内文）；OpenClaw 文档（`%TEMP%\research03-openclaw\`：architecture-memory-system/heartbeat/gateway/overview、guides-soul-md、reference-configuration）；DSH 宿主原语（同目录 04-dsh-capability-map.md）；市场目录（`%TEMP%\awesome-dsh-plugins.json`）。*
