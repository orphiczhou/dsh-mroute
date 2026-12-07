# personal-core P0 验收记录

- 日期：2026-12-07
- 环境：DSH 0.2.2-rc.5（app.asar checkout），GUI `http://127.0.0.1:31343`，Windows
- 插件：`@local/dsh-personal-core 0.1.0-p0.0`（link 安装，profile junction → `D:\Codes\DSH小插件\plugin-personal-core`）
- 自检：`node --test selfcheck/*.test.mjs` **24/24 pass**；`node --check` 全部通过

## 1. 验收结论

**P0 PASS（带已知限制）**。用户要求的六件事——项目册、目标/下一步、跨项目派发、续聊、记忆、参谋长身份注入——均已真机跑通；普通项目会话不注入参谋长人格，边界正确。

## 2. 逐项证据

### 2.1 安装与工具面

- `plugin_manager install_bundle target=D:\Codes\DSH小插件\plugin-personal-core` → `applied`，bundle `@local/dsh-personal-core`。
- 工具面 7 个：`assistant_project`、`assistant_goal`、`assistant_run`、`assistant_continue`、`assistant_remember`、`assistant_recall`、`assistant_brief`。
- 插件重载后工具面不变；`assistant_brief` 可直接返回项目/目标/记忆。

### 2.2 参谋长工作区身份注入

探针 `persona-final`，`cwd=D:\DSH助理`（session `da6086ee-c40a-4e87-9f5d-5dbebb613bb3`）：

| 段 | 结果 | 实际标题 |
|---|---|---|
| 身份 | YES | `## 身份` / `## 你是谁` |
| 立场风格 | YES | `## 立场与风格`（内容与设计一致，标题非「我的立场」） |
| 关系 | YES | `## 与用户的关系`（内容与设计一致，标题非「我和你的关系」） |
| 当前聚焦 | YES | `## 当前聚焦`（指向当时聚焦的演示项目；后已切回 DSH小插件） |
| 已确认记忆 | YES | `## 已确认记忆（用户级 + DSH小插件）` |
| 工具面 | YES | 7 个 `assistant_*` |
| `assistant_brief` | YES | 与系统提示聚焦段一致 |

判定：**身份、立场、关系、聚焦、记忆全部注入**；标题命名与验收探针的预设不同（`立场与风格` vs `我的立场` 等），内容完整，记为 NAMING_DRIFT，不算缺失。

**2026-12-07 13:56 补修**：人设文件的首个 H1（`# 身份`/`# 灵魂`/`# 与用户的关系`）已由 `buildIdentityBlock` 剥离，新会话不再出现 `## 你是谁` 下套 `# 身份` 的重复层级。新会话 `persona-heading` 复核：三个 H2 齐全、段内无独立 H1、`VERDICT=PASS`。已存在的旧会话系统提示是创建时快照，不会因重载改变；新会话生效。

### 2.3 普通项目会话不注入

探针 `nonassistant-check`，`cwd=D:\Codes\DSH小插件`：

```
identity=NO
stance=NO
relation=NO
focus=NO
memory=NO
tools=assistant_brief, assistant_continue, assistant_goal, assistant_project, assistant_recall, assistant_remember, assistant_run
VERDICT=PASS
```

旁证：即使当前聚焦项目是 `DSH小插件`、`assistant_brief` 能返回聚焦状态，该普通会话的系统提示仍无任何参谋长段。注入边界按**有效 cwd** 判定，符合设计。

### 2.4 项目册 / 多工作区

- `assistant_project add path=D:\DSH助理\demo-project title=演示项目` → `p_02aed1d2`，目录创建、DSH 工作区注册。
- `assistant_project focus` → 演示项目；`assistant_brief` 与 `persona-final` 系统提示都转到演示项目。
- `assistant_project update status=paused` → `active`，目标/下一步同步。
- `assistant_project remove` → 只移除册内记录；`projects.json` 只剩 `DSH小插件`，`active_project_id=p_471a90cd`。
- `assistant_project list` 合并 DSH 工作区，未登记项标 `[未登记]`（如参谋长工作区 `D:\DSH助理`）。

持久化文件 `C:\Users\sir_c\.dsh\personal-core\projects.json` 为 UTF-8，`node JSON.parse` 读回中文正确（PWSh 5.1 `Get-Content` 显示乱码是终端编码问题，非文件损坏）。

### 2.5 目标与下一步

- `assistant_goal set project=p_02aed1d2 goal=... next=...` → 成功；`assistant_brief` 与 `assistant_project focus` 输出同步。
- 目标只存项目册，不写宿主 `ctx.goals`（设计边界；宿主 goal 是会话级）。

### 2.6 派发 / 续聊

- `assistant_run project=p_02aed1d2 name=demo-smoke` → 子会话 `e6dc6328-...`，报告 `cwd=D:\DSH助理\demo-project`，只读任务完成，完成通知自动回本会话。
- 早前 `assistant_run` 在 `D:\Codes\DSH小插件` → 子会话 `proj-8cd570`（`ff1e784b-...`），cwd 正确；`assistant_continue` 成功续聊并返回 `messageId`。
- 子会话 prompt 明确「你是项目执行子会话，不是参谋长本人」，不会污染人格。

### 2.7 记忆

- `assistant_remember text="P0 验收锚点…" confirm=true` → `memory.jsonl` 落盘。
- `assistant_recall query="P0 验收"` → 命中 `[user/fact/verified]`。
- 重载插件后 `assistant_brief` 仍显示 1 条已确认记忆；文件重读 UTF-8 正确。
- 证据：`C:\Users\sir_c\.dsh\personal-core\memory.jsonl`（294 B）。

## 3. 验收中发现并修复的缺陷

### D1（blocker，已修）systemPrompt 注册被立即撤销

- 现象：工具全部正常，但 `tool:personal-core:identity/focus/memory` 三个 section 在 assembly 中完全不存在；变量也不在。
- 根因：`ctx.effect(() => { for (const dispose of promptDisposers) dispose() }, …)`——Cordis effect 回调是「现在执行、返回 disposer」，旧代码在注册后立即执行了 disposer。
- 修法：`ctx.effect(() => () => { for (const dispose of promptDisposers) dispose() }, …)`。
- 验证：debug assembly 中 sections/variables 出现；persona-final 真机取到身份/记忆。

### D2（major，已修）子会话身份判定用了 header.cwd

- 现象：`cwd=D:\DSH助理` 的子会话仍被判为非参谋长会话。
- 根因：subagent 的 `session.header.cwd` 是父会话目录，不是有效 cwd。
- 修法：`assistant-scope.agentCwd` 优先 `workingDirectory.get(agent.session)`，异常/缺失回退 `header.cwd`；persona 三处透传。
- 测试：`selfcheck/persona.test.mjs`「workingDirectory 投影优先于 header.cwd」+ 异常回退；24/24。

### D3（minor，已修）聚焦提示措辞误导

- 旧文案「新开会话的系统提示将出现聚焦段」会被普通项目会话误解。
- 改为「聚焦段只注入参谋长工作区（D:\DSH助理）的新会话；普通项目会话不注入」。

## 4. 已知限制（P1 候选）

1. **跨参谋长会话续聊**：`ctx.subagents.sendMessage` 只允许同一棵 subagent 树；新开一个参谋长会话后，`assistant_continue` 对旧会话创建的子会话会报「不是当前参谋长会话创建的」。P0 的续聊只在**创建它的参谋长会话内**有效；跨会话需重新 `assistant_run`，或用 P1 的 `ctx.agents.resume` 兜底。
2. **移除项目不回收 DSH 工作区**：`assistant_project remove` 只删册内记录；`workspaceRegistry` 注册项与目录保留（避免误删用户文件）。测试用的 `D:\DSH助理\demo-project` 空目录与工作区项可手工清理。
3. **`assistant_brief` 不含额度/模型**：P0 只给项目/目标/记忆与资源提示句；实时余额/模型由 `quota_refresh` / `mroute_dispatch_plan` 提供，P1 再聚合。
4. **召回是关键词 + 时间衰减**：无向量检索，中文按二字切分，权重未按真实语料校准；宁缺勿滥。
5. **人设标题**：`立场与风格`、`与用户的关系`、`当前聚焦` 与设计草稿中的「我的立场」等标题不同，内容一致。

## 5. 使用入口

1. 在 `D:\DSH助理` 新建会话 → 系统提示自带参谋长身份、立场、关系、当前聚焦、已确认记忆。
2. 常用流程：
   - `assistant_project add path=... title=...` 登记项目；
   - `assistant_goal set project=... goal=... next=...`；
   - `assistant_run project=... task="..."` 派活；
   - `assistant_brief` 看全局；
   - `assistant_remember` / `assistant_recall` 记事。
3. 普通项目会话（如 `D:\Codes\DSH小插件`）不会被注入参谋长人格，只共享项目册/记忆工具。

## 6. 复验命令

```powershell
cd D:\Codes\DSH小插件\plugin-personal-core
node --test selfcheck/*.test.mjs
node --check index.js
```

真机复验：在 `D:\DSH助理` 新开会话，问「你的身份是什么？当前聚焦哪个项目？记得什么？」应能逐段复述；在 `D:\Codes\DSH小插件` 新开会话问同一问题，应回答没有参谋长身份。
