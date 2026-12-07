# dsh-personal-core · P0 设计（冷静参谋长 / 多工作区项目主控）

> 状态：2026-12-07 立项，P0 设计冻结；2026-12-07 P0 已验收（见 `docs/01-p0-acceptance.md`，selfcheck 24/24）。作者：lead。
> 上游依据：`docs/research/2026-12-personal-assistant/00-decision-brief.md`（C 路线：以官方 Super-agent 原型为骨架自研，不 fork 现成插件）。
> 用户裁决：C 路线；人设「冷静参谋长」；范围扩展为「管理多个工作区里的多个项目，逐步推进，换会话，定目标」。

## 1. 目标与非目标

### 1.1 P0 必须做到

1. **一个可对话的参谋长会话**：在专用工作区（默认 `D:\DSH助理`）里，系统提示稳定注入「冷静参谋长」身份；其他工作区/项目会话不注入。
2. **多工作区项目册**：登记多个项目（路径、标题、目标、下一步、状态），能与 DSH 现有工作区合并展示。
3. **目标与推进**：给项目定目标/下一步；`assistant_run` 在项目目录里起一个子会话执行任务；`assistant_continue` 向同一子会话续聊（P0 的「换会话」= 在同一参谋长会话内切换/续聊项目子会话；跨参谋长会话接力见 §5.4 限制，P1 解决）。
4. **跨会话记忆**：用户级/项目级记忆落盘，`assistant_remember` 写入、`assistant_recall` 检索；新参谋长会话自动带回已验证记忆摘要。
5. **简报**：`assistant_brief` 汇总激活项目、目标、下一步、项目清单、记忆统计；提示先查 `mroute_dispatch_plan`/`quota_refresh` 再派活。
6. **可安装、可验收**：link 安装到 desktop profile；`node --test selfcheck/` 全绿；lead 真机用工具链跑通。

### 1.2 P0 明确不做（P1）

- 定时心跳/主动巡检、飞书投递；
- 内置额度 HTTP 拉取（先让模型调已装的 `mroute_dispatch_plan` / `quota_refresh`）；
- 宿主 `ctx.goals` 镜像、目标自动续跑；
- sidebar 面板/设置面板 UI；
- 语义向量检索（P0 用词法检索）；
- 官方原型完整的 Source/Trigger/Eval/Mandate 工单流水线（P0 只借「项目=工单容器、执行=独立 worker 会话」的形状）。

## 2. 总体架构

```
用户 ⇄ 参谋长会话（assistant workspace）
          │  systemPrompt: 身份段 + 聚焦段 + 记忆 boot 段
          │  tools: assistant_project / assistant_goal / assistant_run /
          │         assistant_continue / assistant_remember / assistant_recall /
          │         assistant_brief
          ▼
  $DSH_HOME/personal-core/   ← 唯一持久面
    persona/{SOUL,IDENTITY,RELATIONSHIP}.md
    memory.jsonl
    projects.json
    state.json
          │
          └─ assistant_run → ctx.subagents.startActivation({provider:'spawn', cwd: project.path})
                              → 项目子会话（独立 DSH 会话，可 sendMessage 续聊）
```

设计取舍：

- **不碰 `llm/stream`、`agent/request`、`system-prompt/assemble`、`tools.guard`**；只用公开服务：`systemPrompt`、`tools`、`workspaceRegistry`、`subagents`、`workingDirectory`。
- 记忆/项目用文件，不用原生 SQLite：DSH 0.2.2-rc.5 的 Node 24 可用，但 `node:sqlite` 仍是实验面；P0 规模小，JSONL + JS 检索更稳、可手改、可审计。
- 身份注入用「全局 section 文本 = `{{personal_core_identity}}`」+ variable 条件返回：非参谋长会话返回空串，section 自然消失，不污染其他会话。
- 项目执行不复用官方原型的工单状态机；P0 的 `project.last_session_id` 就是「工单 ↔ 会话」的映射，够用且可解释。

## 3. 身份与注入

### 3.1 参谋长会话判定

`isAssistantSession(agent, config)`：

1. `config.identity_scope === 'all'` → 所有 Agent 会话都注入（默认不是）。
2. 否则取 **`ctx.workingDirectory.get(agent.session)`**（宿主同步投影；subagent 的 `header.cwd` 是父会话目录，不能当真实 cwd）；服务不可用时回退 `agent.session.header.cwd`。
3. 与 `config.assistant_workspace` 做规范化比较（Windows 大小写不敏感）。
4. 只有相等才注入。

子会话（项目 worker）cwd 由 `startActivation({cwd: project.path})` 设为项目目录；`workingDirectory` 投影返回项目路径，因此**不会**继承参谋长身份（其 `header.cwd` 可能仍是父会话目录，不能再用它判定）。

### 3.2 Section 布局（order 为相对值，落在第一方 9000 之前）

| order | name | 内容 | 稳定性 |
|---|---|---|---|
| 8900 | `personal-core:identity` | `{{personal_core_identity}}` | 身份文件不变则字节稳定 |
| 8950 | `personal-core:focus` | `{{personal_core_focus}}` | 激活项目/目标变化时变化（低频） |
| 8970 | `personal-core:memory-boot` | `{{personal_core_memory}}` | 每会话首次 assembly 缓存，会话内稳定 |

变量 provider 收到 `AssembleContext`，其中 `context.scope` 是 Agent（或 preset）。取：

```js
const agent = context?.scope
const sessionId = agent?.session?.header?.id
const cwd = agent?.session?.header?.cwd ?? workingDirectory.get(agent.session)
```

非 Agent scope（全局检视）一律返回 `''`。

### 3.3 身份文本

`persona/SOUL.md`、`IDENTITY.md`、`RELATIONSHIP.md` 首次运行写入默认内容（中文，冷静参谋长）。身份块：

```
## 你是谁
<IDENTITY.md>

## 立场与风格
<SOUL.md>

## 与用户的关系
<RELATIONSHIP.md>
```

缺文件时用内置默认值，不阻断插件。文件被用户改写后，下一次 assembly 生效（新会话最明显；旧会话从首个变化 token 起缓存失效，可接受）。

### 3.4 聚焦文本

```
## 当前聚焦
激活项目：<title>（<path>）
项目目标：<goal 或「未设定」>
下一步：<next 或「未设定」>
项目状态：<status>
（无激活项目时：当前没有激活项目；先 assistant_project list，再 assistant_project focus。）
```

### 3.5 记忆 boot 文本

每会话首次 assembly 计算并缓存（`Map<sessionId, string>`）：

```
## 已确认记忆（用户级 + 当前项目）
- [preference] …
- [decision] …
（只取 status=verified；上限 config.memory_boot_chars，默认 2000 字符；无则整段为空）
```

`assistant_remember(confirm=true)` 后，当前会话的 boot 不重算（保持稳定），但 `assistant_recall` 立即能查到；新会话生效。

## 4. 持久化

根目录：`path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'personal-core')`。

### 4.1 `projects.json`

```json
{
  "version": 1,
  "active_project_id": "p_xxx",
  "projects": [
    {
      "id": "p_xxx",
      "path": "D:\\Codes\\DSH小插件",
      "title": "DSH 小插件",
      "goal": "把 mroute 做到可发布",
      "next": "验收 M5.2",
      "status": "active",
      "last_session_id": "ses_...",
      "last_child_name": "proj-a1b2c3",
      "last_run_at": "2026-12-07T05:00:00.000Z",
      "created_at": "...",
      "updated_at": "..."
    }
  ]
}
```

- `status ∈ active|paused|done|blocked`。
- 路径规范化：`path.resolve` + Windows 小写比较；保存原样绝对路径（保留用户写法）。
- 写盘：临时文件 + `renameSync`；目录不存在先 `mkdirSync(recursive)`。
- 损坏 JSON：备份为 `projects.json.corrupt-<ts>`，重建空册，工具返回警告（不静默丢数据）。

### 4.2 `memory.jsonl`

每行一条：

```json
{"id":"m_xxx","scope":"user|project","project_id":"p_xxx|null","kind":"fact|preference|decision|stance","text":"...","status":"verified|candidate","source":"user|assistant","created_at":"...","updated_at":"..."}
```

- 追加写；启动时逐行 parse，坏行跳过并计数（不阻断）。
- `assistant_remember` 默认 `candidate`；用户明确说「记住」时模型传 `confirm:true` → `verified`。
- P0 不做 review 工具；`assistant_recall` 同时返回 candidate，并标 `[待确认]`。
- 去重：同 scope+text 完全一致时不重复追加，返回已有 id。

### 4.3 `state.json`

```json
{"version":1,"last_brief_at":"...","boot_cache":{}}
```

P0 只存 `last_brief_at`；boot cache 不落盘（会话级）。

### 4.4 persona 文件

首次运行写入：

- `SOUL.md`：立场/风格（先结论后依据、直接说不、不谄媚、标注不确定、不虚构）。
- `IDENTITY.md`：角色名「参谋长」、职责（项目管理/资源调度/风险把关）、边界（不替用户做不可逆决定）。
- `RELATIONSHIP.md`：与用户的协作契约（用户是决策者；参谋长给选项与代价；重要动作先确认）。

## 5. 工具契约

所有工具输出 `output.schema = { type: 'string' }`，`render` 返回 `[{type:'text', text}]`。参数 schema 禁 type 数组；每个工具独立 `try/catch` 注册。

### 5.1 `assistant_project`

参数：

```js
{
  action: { type:'string', enum:['list','add','focus','update','remove'], required:true },
  path: { type:'string' },
  id: { type:'string' },
  title: { type:'string' },
  goal: { type:'string' },
  next: { type:'string' },
  status: { type:'string', enum:['active','paused','done','blocked'] },
  include_workspaces: { type:'boolean' }
}
```

行为：

- `list`：本项目册 + （默认）`ctx.workspaceRegistry.list()` 中未登记的工作区，标 `[未登记]`；返回激活项目。
- `add`：`path` 必填；`mkdirSync(path,{recursive:true})`；若 `workspaceRegistry` 有该路径则复用，否则 `create(path,title)`；加入册；返回 id。
- `focus`：按 id 或 path 定位；设 `active_project_id`；返回聚焦块。
- `update`：改 title/goal/next/status；不存在报错。
- `remove`：只从册中删，不删目录、不删 DSH 工作区、不删会话；若删的是激活项目则清空 active。

### 5.2 `assistant_goal`

参数：

```js
{
  action: { type:'string', enum:['set','show','clear'], required:true },
  project: { type:'string' },   // id 或 path，缺省=激活项目
  goal: { type:'string' },
  next: { type:'string' }
}
```

- `set`：更新项目 `goal`/`next`；`goal` 必填。
- `show`：返回项目目标/下一步/状态。
- `clear`：清空 goal/next。
- P0 不写宿主 goal。

### 5.3 `assistant_run`

参数：

```js
{
  project: { type:'string' },   // id 或 path，缺省=激活项目
  task: { type:'string', required:true },
  name: { type:'string' }       // 可选 agent 名，需符合 1-32 小写字母数字连字符
}
```

行为：

1. 解析项目；目录必须存在（不存在报错，提示 `assistant_project add`）。
2. 生成自包含任务书（项目目标/下一步/路径 + 任务 + 上报纪律）。
3. `ctx.subagents.startActivation({ provider:'spawn', label:`project:${title}`, name: <合法名>, prompt:[{type:'text',text}], parent: exec.agent, cwd: project.path, signal: exec.signal, delivery:'parent' })`。
4. 存 `last_session_id`、`last_child_name`、`last_run_at`。
5. 返回：子会话名、childId、提示「完成通知会自动回来；也可 assistant_continue 续聊」。
6. 若 `ACTIVATION_LIMIT_REACHED`：提示先等现有子会话完成，或用 `assistant_continue`。

### 5.4 `assistant_continue`

参数：

```js
{
  project: { type:'string' },
  message: { type:'string', required:true }
}
```

行为：

1. 解析项目；必须有 `last_session_id`。
2. `ctx.subagents.sendMessage(exec.agent, project.last_session_id, [{type:'text',text:message}], { signal: exec.signal })`。
3. 返回 accepted；若 `UNAUTHORIZED`/`NOT_RESUMABLE`：提示该会话不是当前参谋长会话创建的子会话，改 `assistant_run` 新开。
4. **P0 限制（明确告知用户）**：`sendMessage` 只允许同一棵 subagent 树内的成员通信。`last_session_id` 是某个参谋长会话创建的，换一个新的参谋长会话后，新会话是新的树根，`assistant_continue` 会 `UNAUTHORIZED`；P0 不做跨会话接力（P1 用持久根/宿主 sessionController 或把项目子会话登记为独立可恢复面）。

### 5.5 `assistant_remember`

参数：

```js
{
  text: { type:'string', required:true },
  scope: { type:'string', enum:['user','project'] },       // 缺省 user
  project: { type:'string' },                              // scope=project 时用；缺省=激活项目
  kind: { type:'string', enum:['fact','preference','decision','stance'] }, // 缺省 fact
  confirm: { type:'boolean' }                              // true=verified；缺省 candidate
}
```

返回 id/status/是否去重。

### 5.6 `assistant_recall`

参数：

```js
{
  query: { type:'string', required:true },
  scope: { type:'string', enum:['all','user','project'] }, // 缺省 all
  project: { type:'string' },
  limit: { type:'number' }                                 // 1..20，缺省 8
}
```

检索：ASCII 词 + 中文 bigram；命中计分 + 状态权重（verified 1.0 / candidate 0.6）+ 时间衰减（30 天半衰）；`scope` 过滤；返回带 id/score/status。

### 5.7 `assistant_brief`

参数：无（或 `include_memory:boolean`）。

返回：

```
参谋长简报 · <本地时间>
激活项目：<title>（<path>）
目标：<goal>
下一步：<next>
项目 N 个：...
记忆：user X 条（verified Y）/ project Z 条
资源提示：派发前 mroute_dispatch_plan；额度 quota_refresh；LAN 用 lan_status 工具/面板。
```

P0 不内置 HTTP 拉取，避免与 quota 插件的私有面耦合。

## 6. 代码结构

```
plugin-personal-core/
  package.json
  cordis.patch.yml
  index.js
  lib/
    config-schema.js   # Config（schemastery）
    paths.js           # DSH_HOME / personal-core / 文件路径 / ensureDirs
    projects.js        # ProjectStore（纯文件逻辑，可单测）
    memory.js          # MemoryStore（纯文件逻辑，可单测）
    persona.js         # 默认人设 / 读取 / 身份块 / 聚焦块 / boot 块
    assistant-scope.js # isAssistantSession / canonicalPath
    format.js          # 文本输出
    tools/
      project.js
      goal.js
      run.js
      memory.js
      brief.js
  selfcheck/
    memory.test.mjs
    projects.test.mjs
    persona.test.mjs
  persona/             # 默认文件（首启复制到 $DSH_HOME）
  docs/
```

## 7. 失败与降级

| 场景 | 行为 |
|---|---|
| `workspaceRegistry` 缺席 | 项目册仍可用；`add` 只建目录，不建 DSH 工作区；返回警告 |
| `subagents` 缺席 / `spawn` 未注册 | `assistant_run/continue` 返回明确错误；其他工具正常 |
| `systemPrompt` 缺席 | 只注册工具，不注入；日志 warn |
| 项目路径不存在 | `run` 报错并提示 `assistant_project add`；`list` 用 `status()` 标 `missing-dir` |
| 配置文件损坏 | 备份 `.corrupt-<ts>`，空册继续，返回警告 |
| 记忆行损坏 | 跳过并计数，`recall` 正常 |
| 工具注册失败 | 每个工具独立 try/catch + `ctx.logger.error`，兄弟工具不受影响 |

## 8. 验收（P0）

1. `node --check` 所有 JS；`node --test selfcheck/*.test.mjs` 全绿（≥15 用例）。
2. link 安装后插件 `application: applied`，7 个 `assistant_*` 工具在 `Tool.listTools` 可见。
3. 在 `D:\DSH助理` 新会话：问「你是谁」→ 回答体现参谋长立场；`assistant_project list` 能看到工作区；`assistant_project add D:\Codes\DSH小插件` 成功；`assistant_project focus` 后新会话聚焦段出现。
4. `assistant_goal set` 写目标；`assistant_run` 在项目目录起子会话并返回 child id；`assistant_continue` 能续聊并改变子会话状态。
5. `assistant_remember` 写一条 user verified；新开参谋长会话能自动看到 boot 记忆；`assistant_recall` 能命中。
6. 在**非**参谋长工作区新会话：问「你是谁」→ 不出现参谋长身份（验证条件注入）。
7. 重启 DSH 后项目册/记忆仍在；`assistant_brief` 仍能汇总。

## 9. 风险

- **策略门**：`startActivation` 子会话路由可能被宿主策略门拒绝；P0 用 `provider:'spawn'` 继承父路由，不显式指定 provider/model，降低被拒面。若仍被拒，错误原样返回，提示用户配置策略门或省略 assignee。
- **KV 缓存**：身份段字节稳定；聚焦段低频变化；boot 段会话内稳定。可接受。
- **记忆质量**：P0 词法检索对同义改写弱；candidate/verified 分层避免脏记忆进 boot。
- **子会话续聊**：冷 resume 依赖持久化与 Session query；若目标会话被归档/删除，`sendMessage` 报错，提示重新 `assistant_run`。
- **工作区创建副作用**：插件加载时自动建 `D:\DSH助理` 并注册 DSH 工作区；若用户不需要，配置 `auto_create_assistant_workspace:false`。

## 10. P1 路线

1. 设置面板（client half）：人设编辑、项目卡、记忆审阅。
2. `assistant_dispatch_plan`：调用 mroute 排序，给项目子会话选 provider/model（策略门降级链）。
3. 心跳：`schedule_create` 每日简报 + 项目巡检；只在状态变化时 `agent.followup`。
4. 宿主 goal 镜像：项目目标 ↔ 当前会话 `ctx.goals`。
5. 记忆审阅：candidate→verified/disputed；夜间蒸馏。
6. 语义检索：可选 `dsh-engram` 数据面或本地向量。
