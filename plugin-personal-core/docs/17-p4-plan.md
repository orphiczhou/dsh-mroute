# P4 规划（2026-12-09）— 指挥官工具化 / 派工治理 / 技能 / 值守

> 输入：用户 6 条需求（m10313）＋四份调研（`docs/briefs/p4-toolset.md` / `p4-hermes.md` / `p4-proactive.md` / `p4-memory.md`）＋P3 交付基线 0.7.2-p3.2。
> 本文是**决策稿**：P4-A 可立即开工，B–F 需用户对 D1–D6 拍板后按序推进。

## 0. 需求 → 阶段映射

| 需求 | 落点 | 阶段 | 预估 |
|---|---|---|---|
| ① 指挥官文件搜索/匹配，不用终端 | chief preset 增挂 `tool-fs-search`（官方，零自研） | A | 0.5d |
| ② 派子会话带权限/模型/思考深度，权限归指挥官 | `assistant_dispatch` + 工作区感知校验 + 可选 worker preset | B | 1.5–2d |
| ③ 思考步骤最多 3 行滚动、点击展开折叠 | 浮窗 `chat.css`/`shell.js` | A（进行中） | 0.5d |
| ④ 工具集设置页人工配置 + 局域网 DSH 调度 | Config 9 字段 + `assistant_lan`（先只读） | B/C | 1.5d |
| ⑤ 参考 Hermes 的自建小工具/技能体系 + 管理区 | `personal-core/skills/` + `assistant_skill*` + UI 页 | D | 2–3d |
| ⑥ 记忆/人格对照 + 定时/钩子主动值守 + OpenClaw 迁移预计划 | 记忆强化 + watch MVP + 迁移 Step 0 | E/F | 3–4d |

调研正源：`docs/briefs/p4-toolset.md`（464 行）、`p4-hermes.md`（340）、`p4-proactive.md`（411）、`p4-memory.md`（272）。

## 1. P4-A（立即，0.5–1 天）

**A1 思考块 3 行折叠**（子会话 p4-ui-think 进行中）
- 折叠态：标题行不变 + 正文最多 3 行、内部可滚动（`overscroll-behavior:contain`）；展开态完整正文；点击标题行切换。
- 落两处：`dist/helper/assets/{chat.css,shell.js}` 与 `bundle-v2/helper/assets/…`，`devtools/verify-parity.mjs` 0 diff。

**A2 chief 工具面补全**（改 `plugin-personal-core/cordis.patch.yml` 的 `preset-chief.plugins`）
- 增挂：`@deepseek-ai/dsh-tool-fs-search`（glob/grep）、`@deepseek-ai/dsh-skill-filesystem`（技能发现）、`@deepseek-ai/dsh-tool-skill`（`skill` 工具）。
- 同步 `bundle-v2/cordis.patch.yml`；升 0.8.0-p4.0（或 0.7.3-p3.3，视是否重启并入）。
- 生效条件：重载插件 + **新开 chief 会话**（会话创建时的工具面快照）。
- 验收：新 chief 会话 `Tool.listTools` 含 `glob`/`grep`/`skill`；让 chief 在项目里查一个文件名，全程无终端；`/skills` 目录可见。

**A3 回归**：`npm run check`、`selfcheck`、`verify-parity`、CDP 浮窗冒烟（tab/搜索/折叠不变）。

## 2. P4-B（1.5–2 天）派工治理 + 设置页

**B1 `assistant_dispatch`（新工具，`assistant_run` 保留为兼容别名）**
- 入参：`task`（必填）、`project`、`name`、`provider`/`model`（成对）、`effort`（显式路由时必填）、`permission`（只作上限校验）、`max_depth`、`output_schema`。
- 校验顺序：成对 → effort → 模型白名单（`dispatch_allow_models` ∪ 父会话 `subagent/model-selection-policy`，空=只允许父路由）→ 权限不高于指挥官 → cwd 在项目内。
- 错误码：`E_MODEL_PAIR` / `E_EFFORT_REQUIRED` / `E_MODEL_NOT_ALLOWED` / `E_PERMISSION_ESCALATION` / `E_ACTIVATION_LIMIT`。
- 已知宿主限制（不承诺）：无 per-child sandbox/工具白名单；approval 恒 `never`；显式换路由会丢父 effort（故强制 effort）。

**B2 设置页字段（`lib/config-schema.js`，均 `.volatile()`）**
`assistant_tools_enabled`、`dispatch_default_model`、`dispatch_default_effort`、`dispatch_permission_ceiling`、`dispatch_allow_models`、`lan_enabled`、`lan_coordinator_url`、`lan_token_ref`（凭据引用名，不存密钥）、`lan_timeout_ms`。
- 生效：工具开关随 Config watch 热更；模型白名单每次派工实时读。
- 验收：设置页六分区可读写；改 `dispatch_allow_models` 后非法模型立刻被拒。

**B3 worker preset（可选，拍板后）**：新增 `chief-worker`（read/glob/grep/todo，无 web、无 shell），`assistant_dispatch` 用 `agentPreset` 指定，实现"只要读"的子会话。

## 3. P4-C（1 天）局域网调度

- **C1 只读（先做）**：`assistant_lan` 的 `health/status/workers/tasks` 转发 A 节点（`http://192.168.3.23:3091`）。鉴权用 `ctx.credentials.get(lan_token_ref)`；URL 限 host:port；响应 ≤256KB；失败矩阵见表。
- **C2 写口（单独立项，需改 A 节点插件并重启 A）**：`POST /task`、`GET /task/:id`、`POST /task/:id/cancel`（幂等键 + 租约），`assistant_lan` 转发 `submit/task/cancel`。
- 决策点 D1：先只读，还是一次做到写。

## 4. P4-D（2–3 天）技能/自建工具体系

按 Hermes 调研的**方案 C（宿主发现层 + 自研管理层）**：
- 目录：`$DSH_HOME/personal-core/skills/<name>/{SKILL.md,references/,scripts/}` + `.usage.json` + `.archive/`；agentskills 兼容，`cp -r` 可提升到 `~/.dsh/skills`。
- 工具（固定名，`when:isChief`）：`assistant_skill`（list/get/create/patch/archive/restore/export/import）、`assistant_skill_run`（本次补交付：只跑已确认技能目录内的脚本，realpath 前缀校验、仅 node、超时 5–120s、stdout/stderr 各 8KB、`runs.jsonl` 审计行）、`assistant_skill_index`。
- prompt 第 4 段「技能索引」`{{personal_core_skills}}`（name + ≤60 字描述，不进正文）。
- 权限门：fs-guard 拦截裸写 SKILL.md；导入走 `pending/` staged + dry-run；导出显式 `confirm:true` + diff。
- UI：浮窗「技能」页（列表/详情/新建/导入导出/归档）。
- 验收：建技能→新 chief 会话可见索引→`assistant_skill_run` 跑通（`confirm:true` + 技能 `confirmed` + 脚本必须位于技能目录内 + 超时/审计行）→非 chief 会话不可见→写 SKILL.md 被拦并给替代提示。

## 5. P4-E（3–3.5 天）主动工作与值守

分三层：**触发**（schedule 锚点 + 60s 插件 timer + 事件钩子）× **判定**（指纹去重/冷却/静默/活跃抑制/预算）× **表达**（`followup` 唤醒 / `inject` 不唤醒）。
- M0（0.5d，先证伪）：插件能否 `agent.followup(createUserMessage(source.kind='personal-core-watch'))` 唤醒 idle chief；`ctx.schedule.create` 可编程调用。失败即退回「纯 schedule + prompt 约定」。
- M1（1d）：`watch.json`/`watch-state.json` + `assistant_watch` + `file-changed`/`dsh-schedule-due` + 去重/退避/审计。
- M2（1d）：`job-failed`/`git-dirty`/`subagent-pending`/`goal-stale` + digest + 预算/暂停。
- M3（0.5–1d）：schedule 锚点同步 + prompt 值守摘要 + 配置项（**watch.enabled 默认 false，opt-in**；关闭时只挂 `assistant_watch` 不启动 60s loop）。
- 红线：自动只做只读巡检/汇总/提醒；写文件/改配置/装插件/对外发送/花钱/批 gate 一律人工。

## 6. P4-F（1–2 天）记忆/人格 + OpenClaw 迁移预计划

- 记忆：混合检索（关键词 + 后续向量）、每日日志分层（先设计再实现）、`memory_boot_chars` 守护。
- 人格：三文件只读 + hash 校验 + 版本治理（对齐 OpenClaw chmod 444 防漂移）。
- 迁移：按 `p4-memory.md` §4 的 Step 0–4 执行；**Step 0 需先拿到 LAN 实例只读快照**（决策点 D3）。

## 7. 需要用户拍板（D1–D6）

| # | 问题 | 选项 | 建议 |
|---|---|---|---|
| D1 | 局域网调度做到哪一步 | 只读 D2 / 做到写口 D3 | 先只读；写口单独立项（要重启 A 节点） |
| D2 | 值守落点与频率 | 主指挥官会话 / 专用值守会话；60s 脉冲；每日预算 | 专用值守会话 + 60s 确定性检查 + 仅命中才唤醒 |
| D3 | OpenClaw 取样通道 | 授权我经 LAN DSH 只读取证 / 你提供快照 / 暂不迁移 | 先授权只读盘点（脱敏），再定映射 |
| D4 | 技能脚本执行 | agent 自建即运行 / 首次需人工确认 / 只允许白名单解释器 | 首次人工确认 + 之后按技能信任 |
| D5 | 派工默认权限上限 | workspace-write / read-only | workspace-write（危险动作仍要人确认） |
| D6 | chief 是否挂 `skill` 工具 | 挂 / 不挂 | 挂（否则第 ⑤ 条在 chief 内不可用） |

## 8. 版本与验收口径

- 版本：P4-A 并入 0.8.0-p4.0；B/C/D/E/F 各自 +0.1；每阶段 `npm run check` exit 0、`node --test selfcheck/*.test.mjs` 全绿、`verify-parity` 0 diff、独立审计（异族模型）blocker 清零、lead 真机抽验。
- 文档：每阶段一页 `docs/17-p4-*.md`（需求/实现/证据/回滚），README 与 AGENTS §8 同步版本行。
- 回滚：每阶段改前备份 `tmp/p4-<stage>-baseline.zip`；插件重载路径 `plugin_manager disable/enable include:personal-core`；浮窗改动保留 0.7.2-p3.2 备份目录。
## 9. 交付状态（2026-12-09，lead 接线后）

| 项 | 状态 | 证据 |
|---|---|---|
| P4-B 派工（assistant_dispatch） | 已交付，静态过 | selfcheck 17 例；宿主不支持 per-call 权限/工具集，靠 cwd 白名单 + fs-guard |
| P4-C 局域网调度（assistant_lan） | 已交付；A 侧写口未部署 | 本机只读实测 A 4/4、台账 37 任务；A:3093 ECONNREFUSED（E_OFFLINE） |
| P4-D 技能（assistant_skill / _index / _run） | 已交付；`assistant_skill_run` 本次补交付（执行门见 §4/§9.1） | 目录 `~/.dsh/personal-core/skills/`；prompt 第 4 段索引；运行门：confirm + confirmed + 目录内 node + 超时 + `runs.jsonl` 审计 |
| P4-E 值守（assistant_watch + 60s 心跳） | 已交付；**默认关闭（opt-in）**，心跳未启动 | 开启后 `watch/events.jsonl` 才有 `watch.started`（interval 60s，预算 20/日）；关闭时 apply 记 debug「值守已关闭（opt-in）」 |
| P4-F 记忆 v2 + 人格只读 | 已交付：记忆 v2 库 + 接线（dailyLog/promoteDaily/persona verify）；`assistant_skill_run` 见 §9.1 修复记录 | 3-gram 哈希混合检索 0.7/0.3；remember 写 daily、启动 promoteDaily、启动 verifyPersona + brief 人设行 |
| chief preset 工具面（glob/grep/skill） | 已写入 bundle patch，**待新开会话自证** | `plugin-personal-core/cordis.patch.yml` L34-39；preset-chief 在活树（Config Inspect） |
| 设置页新分组（dispatch/lan/watch） | 已写入 volatile 字段，待 UI 抽验 | 需关闭重开设置页 |
| 文档 | docs/18–22 五份 + 本节 | 各阶段报告 |

验收口径：`npm.cmd run check` exit 0；`node --test --test-concurrency=1 selfcheck/*.test.mjs` 209/209；`devtools/verify-parity.mjs` 121/121 diff 0；重载后 12 个 assistant_* 工具在活树（值守默认关闭时不注册 `assistant_watch`，开启后 13 个）。

未覆盖：chief 新会话工具面、watch 真机唤醒、技能 prompt 注入、A 侧写口部署、设置页新分组渲染。

### 9.1 P4 审计修复记录（2026-12-09，p4-fix-1）

- `assistant_skill_run` 补交付：执行门 = `confirm:true` + 技能 `confirmed` + 脚本 realpath 必须位于技能目录内 + 仅 node + 超时 5–120s + stdout/stderr 各 8KB + `runs.jsonl` 审计行（写失败不影响执行结果）。
- 技能内容变更回落：`confirmed` 技能改正文/脚本/描述/标签任一 → `pending`，STATE.json 记 `reverted_from`/`reverted_at`（描述/标签也进 prompt 注入面）。
- 记忆/人设接线：`assistant_remember` 成功后写当日 daily；启动时 `promoteDaily({ days:7, minCount:2 })`；启动时 `verifyPersona` 漂移告警；`assistant_brief` 输出「人设文件」一行。
- 文档勘误：本节 §4/§9 的技能执行口径与 `docs/22-p4-memory.md` §7 的「无消费方」自述已按实现更正。

### 9.2 P4 审计修复记录（2026-12-09，p4-fix-2；对应 `p4-audit-B-beh.md` / `p4-audit-A-sec.md`）

- **M-1 值守默认关闭**：`config-schema.js` `watch.enabled` 由 `true` 改 `false`；`index.js` 只在 `readConfigValue(config.watch).enabled === true` 时注册 `assistant_watch` 并 `startWatchLoop`，否则 apply 记 debug「值守已关闭（opt-in）」。§5 与 `docs/21-p4-watch.md` 的默认值表同步为本口径。
- **M-2 父会话不静默回落**：`lib/watch/runner.js` `resolveWatchTarget` 顺序＝显式 `session_id` → `meta.watch_session_id` → 标题找回（行为不变）→ 配置了 `parent_session_id` 时**只在该 id 精确存在**时新建 D2（`target_preset` 缺省 `chief`，空串不下发 `agentPreset`）；父 id 失效记 `watch.skipped {reason:'parent_unavailable'}`，**不回落 `all[0]`、不派发、不消费指纹**；未配置 parent 时投递**自身会话**（`ctx.agent`/`agents.current()`），自身不可得记 `self_unavailable`。交付失败仍只记 `deliver_failed` + warn，不抛宿主。
- **M-4 / docs19-130 token_ref 凭据化**：`lib/tools/lan.js` 优先解析 `lan.token_ref`（兼容扁平 `lan_token_ref`），经宿主 `credentials.get(ref)`（兼容 `resolve`）取密钥；取不到才回落明文 `lan.token`，并在工具返回尾附 `token_source: "plaintext"` 警告；两者皆无 ⇒ `E_TOKEN_MISSING`。明文 `token` 仅留作过渡，不再作为主路径。
- **S-1 lan 挂载静默跳过**：`index.js` LAN 段的 `import().catch(()=>null)` 改为显式 warn 并跳过；模块缺 `createLanTool` 导出、tool 形状不符、`ctx.tools.register` 抛错均留痕（debug/warn），不再静默。
- **S-2 fs-guard 自检与生产同形**：`lib/fs-guard.js` `canonical()` 改为逐级向上找最近存在目录再 realpath（修复「父目录不存在被误判越界」）；`createFsGuard` 去掉 `isChief` 放行（**所有会话同一规则**）；白名单＝参谋长工作区 + 记忆目录 + `extraRoots`（项目册已登记根 + `dispatch.allow_cwd_roots`）；`index.js` 注册处同步并记额外根数；`selfcheck/fs-guard.test.mjs` 用与生产相同的 `extraRoots` 形状，覆盖深层新建/相对穿越/delete-move/非 chief。
- 测试同步：watch 新增 parent 失效/自身投递/self_unavailable/target_preset 用例；lan 新增凭据/明文回落/双缺用例；schema 新增 watch opt-in 与 lan.token_ref 默认断言。
