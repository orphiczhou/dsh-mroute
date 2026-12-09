# 07 · orb 融合架构侦察（personal-core × dsh-orb-quota）

> 状态：**侦察报告 / 只读分析**（未修改任何插件源码、未安装插件、未动 profile）
> 侦察时间：2026-12-07
> 基座：`plugin-orb-quota`（= `mini-yifan/dsh-orb-cordis` 0.2.1 fork，`0.2.1-quota.1`）
> 上游对照：`vendors/mini-yifan--dsh-orb-cordis-0.3.2/dsh-orb-cordis-plugin-v0.3.2`（tag `plugin-v0.3.2`）
> 被融合方：`plugin-personal-core`（`@local/dsh-personal-core` 0.3.0-p1.2）
> 目标读者：lead（用于写 P2 规划）

**本报告边界（未完成项，如实标注）**：
- 源码级结论只覆盖"关键路径"（建会话/权限/历史/设置/helper/IPC/code_agent/personal-core 工具面），未逐行通读 `orb.ts`(135 KB)、`client-settings/client.js`(180 KB)、`helper/src/main.ts`(40 KB) 全文，可能存在行为细节遗漏；
- 按任务约定**未装插件、未动 profile、未跑真机**：所有"能通"的判断是静态证据，P2.0 必须先真机冒烟（尤其 `assistant_run` 依赖的 `dsh-subagent` + spawn provider）；
- 宿主 `subagents`/`permissionPresets` 的 API 签名未在本机类型定义中核对（工作站 asar 内 `.d.ts` 被剔除），本报告以其既有调用点（`run.js:195-203`、`services.ts:74`）为证据；
- 平台差异未评估（本机 Windows；orb 的 `menu.ts`/`os-trash.ts`/`windows-foreground.ts` 有 macOS 分支）。

---

## 1. 结论（TL;DR）

**一句话**：融合的可行路径不是"把 personal-core 塞进 orb 的球里"，而是"**orb 壳 + personal-core 内核**"——保留 orb 的 Electron 浮球/聊天渲染/历史/权限/设置/额度全部前端与宿主生命周期，把 personal-core 从"自带 Electron 窗口的插件"降级为"一组宿主工具 + 一个 preset + 一份人格/记忆注入"，再用**一个新的 `参谋长` preset** 让球内会话直接拥有 `assistant_*` 8 工具与人格，把"多步后台工作"从 `code_agent`（standard 会话）改道到 `assistant_run`（项目目录 spawn）。两处已实证的机制让这条路不需要改 DSH 内核：`code_agent` 本就接受 `cwd`（`code-agent.ts:289-294`），`assistant_run` 本就是 `subagents.startActivation({cwd: project.path})`（`plugin-personal-core/lib/tools/run.js:195-203`）。

### 1.1 八问速查表

| # | 问题 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | 浮球会话怎么建 / preset 来源 / 与主窗共享 | `ctx.sessionController.create({workspaceId, agentPreset:'computer-use'})`；preset 来自 bundle patch 声明的 `computer-use`；共享靠"同一个 DSH 会话 + 同一个 orb 工作区"，不是镜像；主窗侧栏可见，球内互斥占屏 | `orb.ts:1105-1118`、`orb.ts:1155-1160`、`orb.ts:2613-2630`、`bundle/cordis.patch.yml`(preset id:computer-use) |
| 2 | `code_agent` 机制 / 能否改派项目子会话 | 建 `standard` 会话、挂在"当前球工作区"或显式 `cwd` 解析到的已注册 workspace、完成摘要靠 `code-agent-completion` 轮询会话后注入一条 notice 用户消息（无超时/无持久化）；**能改**，且两条路都已通：`code_agent{cwd}` 或 `assistant_run`（推荐后者） | `code-agent.ts:324-350`、`code-agent.ts:155-187`、`code-agent-completion.ts:88-119/185-198/249-267`、`run.js:195-203` |
| 3 | 权限/Access chip 三层怎么传、能否限定项目目录 | helper 写 `{type:'permission',preset}` → host 落盘 `orb-permission.json` 并对"orb 会话"批量 `permissionPresets.set`；限定判据是**单根子树**（`cwd==workspace` 或前缀匹配），**没有项目白名单**；改白名单=换 `isOrbWorkspace` + workspace 路由校验 | `shell.js:24`、`main.ts:371`、`orb.ts:2342/2427-2431`、`preferences.ts:416-419/735-752`、`services.ts:41-93` |
| 4 | 设置页分区注册方式 / 新增"参谋长"最小改法 | 两个插件各自 `slots.register('settings.section')`；personal-core 已有 `personal-core` 分区（label 参谋长），**可原样保留**，只需把"浮球/派发"字段指向 orb 路由，或在 orb 分区加一行跳转 | `client-settings/client.js`(sid/OrbSettingsSection:918)、`personal-core/client.js:31-33/503-525` |
| 5 | helper 生命周期 / IPC / 换头像标题菜单改哪里 | host spawn Electron（`--user-data-dir` + main.js），TCP loopback 换行 JSON，首帧 `hello{token}`；头像=`assets/*`+host `/avatar` 路由，标题=host `chrome.title`，菜单=`helper/src/menu.ts`+`shell.js` | `orb.ts:1784-1819`、`orb.ts:861`、`main.ts:496`、`main.ts:423-457`、`menu.ts`、`shell.js:402` |
| 6 | 复用 / 替换 / 删除 | 复用：球前端+聊天渲染+历史+设置+权限+额度；替换：`code_agent` 的 standard 会话通道、`computer-use` 后台策略文案、任务分类；删除：personal-core 的 Electron 窗口/球/托盘（`lib/ui/*`、`helper.cjs`） | 见 §2.6 三分表 |
| 7 | 8 工具挂哪、文件清单、依赖方向 | 挂**宿主 service + 工具注册**（不新增路由）；preset 内挂工具；身份/记忆走 `systemPrompt.variable`（已实现）；建议 personal-core 只保留 `index.js` 工具层 + `lib/{persona,memory,projects,paths,assistant-*}`,删 UI 层 | `personal-core/index.js:122-128/160-170`、`lib/tools/*` |
| 8 | 双装冲突与替换 | 双球/双托盘/双 Electron/双 profile 目录/双 `assistant_ui`/两套旧版升级通道都会冲突；替换策略=**版本换芯**：orb 分支升级到 0.3.2 + personal-core 去 UI 化后合并为一个 bundle，insert id 只保留一套 | 见 §5 风险表 |

### 1.2 三条总判断

1. **不需要两套 Electron**。orb 的 helper 已经是一个完整的透明窗口 + 聊天面板 + 托盘 + 设置桥，personal-core 的 `lib/ui/*` 与 `helper.cjs` 是重复投资，且是"双球/双工具/双 profile"冲突的唯一根源。
2. **"参谋长"不是一个新的 GUI 进程，而是一个 preset + 一套工具**。参谋长的能力（人格/项目册/目标/记忆/派发）全部是**会话级**能力，它需要的是"在任何会话里可用"，而不是"一个独立窗口"。球只是它的**前台**之一（另两个前台：主窗会话、飞书/入口）。
3. **最大的隐性成本在 preset，不在 UI**。球会话的 preset 决定了球看到什么工具、什么系统提示、历史列表是否列得出来（`history.ts:943-944`）。融合的真正工程重心是"设计一个 `参谋长` preset 并把派发纪律写进它的 persona"，而不是拼装窗口。

### 1.3 最重要的同构发现：两边其实是同一个东西

personal-core 的"参谋长球"**不是**自研 LLM 聊天，它同样是一个 **DSH agent 会话的可视壳**：

- `plugin-personal-core/index.js:20-21` 同时 import `createUi`（`lib/ui/index.js`）与 `createChatSession`（`lib/chat/session.js`）；
- `lib/chat/session.js:1-6` 注释原文：`一个持久会话：$DSH_HOME/personal-core/chat-session.json 记 session_id`、`恢复优先 resolveAgent（resolve-or-resume），失败才新建：create 打不开有历史的会话`；
- `lib/chat/session.js:14` `const AGENT_PRESET = 'standard'`；`:34-38` 从 `chat-session.json` 读 `session_id`/`sessionId`；
- 宿主服务面：`index.js:25-34` `inject = ['systemPrompt','tools','workspaceRegistry','subagents','agents','sessions','workspaceController','sessionController']`。

⇒ **两个插件是同一架构的两个实例**（"一个持久 DSH 会话 + 一个 Electron 壳 + 一套工具"），差异只有三处：**preset**（`standard` vs `computer-use`）、**工作区**（`assistant_workspace` vs `$DSH_HOME/dsh_orb`）、**会话文件**（`personal-core/chat-session.json` vs orb 的 `sessionFile`）。所以融合不是"移植"，而是"二选一 + 合并差异"：留 orb 的壳与会话文件，把 preset 换成 `staff`，把工具面补上 `assistant_*`。这也说明**双装时两套会话/两套壳必然并存**（见 §5 R5），删掉 personal-core 的壳不会有任何能力损失。

### 1.4 基座推荐（lead 要求明确表态）

**推荐：P2 用 `0.2.1-quota.1` fork 开局；把 0.3.2 作为 P3 的"换芯升级"，现在就冻结一份可重放的 quota 移植清单。**

理由（按权重）：
1. **已验证的完整性**：0.2.1 fork 已装、已实测（额度链路 M2 七场景全绿、helper 真实进程、设置面板/权限/历史都在跑）；0.3.2 在 DSH 0.2.2 上尚未在本机跑过，等于把"融合"和"基座升级"两个风险叠加。
2. **我们要改的地方两版差异小**：preset 常量、三处 preset 白名单、`isOrbWorkspace`、`policy.ts` 文案——0.3.2 里这些完全同构（`BALL_PRESET='computer-use'` 未变，`services.ts/history.ts` 同款），所以**融合工作不会白做**，P3 换基座时可平移。
3. **0.3.2 的增量对我们不是刚需**：`mesh`（默认 `https://dshorb.top` 远端服务器，隐私面）、`@dsh-orb/desktop`（koffi/native + 每会话子进程）、`desktop` preset（后台 worker 规则，含 fs/jobs/skills/goal）——第三项其实有用，但可以用 8 行 yml 在 0.2.1 上自建 `staff` preset 替代（§3.4）。
4. **反对意见与代价**：0.3.2 的 `code-agent` 后台 preset 已从 `standard` 改为 `desktop`、且续跑守卫改成 `desktop|standard`（`code-agent.ts:192/518/553-554`），说明上游正在把"后台会话"标准化成独立 preset——这与我们"用 `staff` preset 承载参谋长"的方向一致，长期看升级 0.3.2 是必然；代价是要重放 quota 增量（`quota-feeder.ts` 15KB + `preferences.ts` ≈4KB + `routes.ts` 内 quota 端点 + `client.js` 内 quota 卡，而 0.3.2 的 `client.js` 已从 180KB 涨到 219KB，重放 UI 段最贵）。
   ⇒ **触发条件**：若用户在 P2 期间提出"要 mesh 远控/多机"或"要桌面原生视觉工具"，则 P2 直接切 0.3.2；否则维持 0.2.1。

**落地做法**：P2.0 先产出一份 `docs/08-quota-delta-port-list.md`（逐文件 diff 清单 + 冲突点），确保 P3 换基座时是"按清单重放"而不是"重新理解"。

---

## 2. 逐问证据

### Q1 浮球聊天会话是怎么建的？系统提示/agent preset 从哪来？球内聊天与主窗会话如何共享？

**建会话**

- 首次/切换工作区：`packages/host/src/orb.ts:1105-1118`
  ```ts
  async createSession(...) {
    const workspaceId = await this.createWorkspace()
    const saved = readSavedSession(this.sessionFile)
    ...
  }
  ```
- `createWorkspace()`：`orb.ts:1155-1160`
  ```ts
  const dir = this.store.workspaceDirectory()   // 默认 $DSH_HOME/dsh_orb
  mkdirSync(dir, { recursive: true })
  return this.ctx.workspaceController.create({ path: dir })
  ```
- 有历史会话时走 `resolveAgent` 恢复（**create 无法打开有历史的会话**）：`orb.ts:1129-1142`（注释原文："create 无法打开有历史的会话"）。
- 新对话：`orb.ts:2613-2630` —— 先 `currentIsBlank()`（空白则原地清空复用），否则 `ctx.sessionController.create({ workspaceId, agentPreset:'computer-use' })`。
- 工作区默认值：`preferences.ts:128-129`
  ```ts
  export function defaultWorkspaceDirectory(): string {
    return resolve(dshHomePath('dsh_orb'))
  }
  ```
  可被 `orb-workspace.json{path}` 覆盖：`preferences.ts:628-640`；`null` 即删除回默认。
- 记住会话并对外公布：`orb.ts:1186-1199 remember()` —— 写 `sessionFile{sessionId}`、`publishScreenOwner(sessionId)`、广播 `{type:'session',sessionId}`。

**preset / 系统提示来源**

- 硬编码在 host：`orb.ts` 多处 `agentPreset: 'computer-use'`（1105-1118、2613-2630 等）。
- preset 本体由 bundle 声明：`packages/bundle/cordis.patch.yml`（共 82 行），行 5 `- id: preset-computer-use`，`config.id: computer-use`、`name: Computer Use 模式`、`order: 5`，persona 前缀见行 18-21（`You are a desktop GUI agent powered by the {{model}} model.`）。
- **球 preset 的工具集很小**（行 13-70，全部嵌套在该 preset 下）：`persona` / `tool-bash` / `tool-pwsh` / `compaction`(group：`compaction-basic`+`command-compact`+`tool-result-pruner`) / `tool-ask-user` / `tool-web` / `tool-computer-use`(`dsh-orb-quota/computer-use`) / `tool-code-agent`。**没有 fs / jobs / skill / todo / plan**——这是"浮球=GUI 助手"的精简设计；参谋长要读项目、派活，必须另加工具行。
- app 级行（同文件 71-82）：`orb-code-agent-registry`、`orb-lasso`、`orb-host`、`ui-settings-orb`（不属于 preset）。
- **不是 standard**：`code_agent` 派生的后台会话才是 `agentPreset:'standard'`（`code-agent.ts:344-347`）。球本身是 `computer-use`。

**与主窗共享**

- 物理上是**同一个 DSH 会话**：球只持有 `sessionId` 并 `openConversation`，主窗侧栏按 workspace 列表可见同一会话；emotion/UI 状态不共享。
- 互斥：`publishScreenOwner(sessionId)` + `screen-owner.ts`（`BALL_PRESET='computer-use'`，`screen-owner.ts:27`）保证"同一时刻只有一个会话是屏幕所有者"，其余会话降级为无 GUI 的普通会话。
- **坑（融合必须改）**：历史列表与 open 校验写死了 preset 白名单
  - `history.ts:943-944`：`preset === undefined || preset === 'computer-use'`
  - `orb.ts:3111-3112`：同款判定
  ⇒ 一旦球会话换 preset（如 `staff`/`chief`），球的历史列表会**变空**、历史点击会**被拒**。这是"换 preset"的头号返工点。

### Q2 `code_agent` 后台会话如何创建、挂在哪个 workspace、如何回传完成摘要？能否改成"在项目目录派发参谋长子会话"？

**创建**

`packages/computer-use/src/code-agent.ts:324-350`：

```ts
const createdSession = await ctx.sessionController.create({
  agentPreset: 'standard',
  ...location,
})
```
- `cwd` 省略时：在**当前球会话 cwd 下建唯一子目录**（`uniqueDirectory(caller.session.header.cwd, slugFromTask(task))`，L336-340）。
- `cwd` 显式时：`locationForCreate()`（`code-agent.ts:179-187`）
  ```ts
  const workspaceId = await workspaceIdForDirectory(ctx, directory)
  if (workspaceId !== undefined) return { workspaceId }
  if (directory === undefined) return {}
  return { cwd: directory }
  ```
  `workspaceIdForDirectory()`（`code-agent.ts:155-171`）用 `ctx.get('workspaceRegistry').resolveByPath(path)`：
  - 目录**已注册为 DSH workspace** → 返回 `{workspaceId}`（子会话出现在主窗该侧栏文件夹下）；
  - 未注册/相对路径 → 返回 `{cwd}`（会话只带 cwd）；
  - 异常吞掉（"Missing or relative directories cannot join a Workspace record"）。

**摘要回传（0.2.1 实现 = 轮询 + 通知注入，不是事件流）**

`packages/computer-use/src/code-agent-completion.ts`（267 行）：
- 起会话后挂 `watchCodeAgentCompletion`（`:64`）返回 AbortController；
- `runWatch`（`:88-119`）：先等 `intervalHasStarted`（`:126-127`，判据是"本次 `requestId` 的 prompt 已离开队列"，注释解释了为什么不能只看 running——followup 可能在上一段仍在跑时排队）→ `code.whenIdle()` → 取 `lastAssistantText(code)`（`:185-198`，倒序找最后一条非空 assistant text）或 `NO_ASSISTANT`（`:25`）→ 等 `caller.whenIdle()` → `caller.followup(createUserMessage({ content:[{text: completionNoticeText(...)}], source:{ kind:'computer-use', form:'notice' } }))`，即**把完成摘要作为一条 notice 用户消息注入球会话**；
- 通知文本（`:249-267`）：`Background Code agent session <id> finished this task:\n<task>\n\n<outcome>`，正文封顶 `COMPLETION_BODY_MAX_CHARS = 4000`（`:23`，截断后仍保留"别重跑"守卫与屏幕忙提示 `:32`）；
- 用户从主窗点停止：`lastTurnEndedUserAborted`（`:206`，判据是 turn/end 的 cause 为 user）→ 文案换成"stopped by the user … Last output before it stopped"；
- **没有超时**：该文件不含 timeout，后台会话跑多久就等多久；delegation 只存在内存 `Map`（`callerDelegations`，`code-agent.ts:202-211`），宿主重启即丢，且 `session_id` 必须由球自己记住才能续跑。

⇒ 这套"轮询 + notice 注入 + 无持久化"是本 fork 的**短命设计**；`assistant_run`/`assistant_continue` 则是"项目册持久化 `last_session_id` + `agents.resume` 跨会话恢复"（`run.js:93-128`），更适合参谋长的长周期派发。

**能否改成"在项目目录派发参谋长子会话" —— 能，且有两条已经通的路**

| 路径 | 机制 | 现状 | 改装量 |
|---|---|---|---|
| A. `code_agent{cwd: 项目路径}` | 建 `standard` 会话 + workspace 解析 | 已支持 `cwd` 参数（schema `code-agent.ts:289-294`）；项目目录若是已注册 workspace 会挂到侧栏 | 小：只需在策略里允许/要求带 cwd；但产物仍是"standard 会话"，无 personal-core 工具 |
| B. `assistant_run`（**推荐**） | `ctx.subagents.startActivation({provider:'spawn', prompt, cwd: project.path})` | **已经是这样实现的**（`plugin-personal-core/lib/tools/run.js:195-203`） | 零：把球会话的工具面接上 `assistant_*` 即可 |

`run.js` 关键行（`plugin-personal-core/lib/tools/run.js`）：
- L163-164：缺 `ctx.subagents.startActivation` 直接报"assistant_run 需要装载 dsh-subagent（+ spawn provider）"；
- L181-203：任务书拼装（项目目标/下一步/纪律）+ `activation = await subagents.startActivation({ provider:'spawn', ..., prompt:[{type:'text',text:prompt}], cwd: project.path })`；
- L211：`last_session_id = activation.childId`（项目册记会话 id，供续聊）；
- L93-128：续聊优先"同树 sendMessage"，跨树 `UNAUTHORIZED` 时降级 `ctx.agents.resume/get + agent.followup`；
- L246-266：`subagents.sendMessage(agent, last_session_id, ...)`。

⇒ **结论**：融合不需要"把 code_agent 改造成参谋长派发"，而是"让球会话直接拥有 `assistant_run`，把 code_agent 降级/移除为可选的 GUI 时代遗留"。`assistant_run` 的 `cwd` 语义比 `code_agent` 更干净：它不依赖 workspaceRegistry，项目目录不存在/未注册也能起会话（cwd 直接透传 spawn provider）。

**代价/前置**：`assistant_run` 依赖 `dsh-subagent` + spawn provider（`run.js:24` 明确提示"检查 dsh-subagent-spawn-in-process 是否已装载"）。当前桌面 profile 若未装 spawn provider，`assistant_run` 会失败——这是融合的**硬依赖**，P2 必须先验证。

### Q3 球的权限 / Access chip（view-only / workspace edits / full）在 host 与 helper 各层如何传递、如何校验？能否限定"只能在注册项目目录建会话"？

**三层链路**

1. **helper（UI）**：`packages/helper/assets/shell.js:24` 的三值（`read-only` / `workspace-write` / `danger-full-access`）→ `api.setPermission(preset)` → `main.ts:371 write({type:'permission',preset})`。
2. **host（落盘 + 应用）**：
   - 收：`orb.ts:2342-2343`，先 `isPermissionPreset` 守卫，再 `this.run('permission', () => this.setPermission(preset))`；
   - 存：`orb.ts:2430-2434 setPermission()` = `store.setPermission(preset)` + `pinSessionId(...)` + `publishChrome()`；
   - 持久化：`preferences.ts:416-419` 写 `orb-permission.json{preset}`；
   - 默认：`preferences.ts:735-752 readPermission()`
     - 文件不存在（ENOENT）→ **`danger-full-access`**（这是刻意设计：新装即全权）；
     - JSON 解析失败 / 非法值 → `workspace-write` + `fallback:true`（设置页会显示 fallback 提示）。
3. **应用到会话**：`packages/host/src/services.ts`
   - `:41-46 watchOrbPermissions`：监听 `session/created`，对**所有新会话**调 `pinSession`；
   - `:52-61 pinSessionId`：把已开会话补钉一次；
   - `:63-78 pinSession`：先 `isOrbSession`，再 `isOrbWorkspace`，最后 `ctx.get('permissionPresets').set(session, preset)`；
   - `:80-85 isOrbSession`：`preset ∈ {computer-use, standard}` **且** cwd 存在；
   - `:87-93 isOrbWorkspace`：`cwd === 工作区` **或** `cwd` 在该工作区子树内（前缀匹配）。

**能否限定"只能在注册项目目录建会话"？**
- 现状**不能**：判据是"单根子树"，不是白名单；`isOrbWorkspace` 只看一个 root。
- 改造点（三处，都很小）：
  1. `services.ts:87-93` 换成 `projectRegistry.isRegistered(cwd)`（personal-core 已有 `lib/projects.js` 项目册，可直接复用为白名单源）；
  2. `routes.ts:301-308 POST /.dsh-orb/workspace`（切工作区）加同一校验，错误码走 `workspaceErrorStatus`（`routes.ts:172-178` 已有 400/409/500 映射）；
  3. `orb.ts:1129-1142`（恢复历史会话）加 cwd 归属校验，避免"旧会话 cwd 已不在项目册"时越权。
- 更彻底的方案是把"权限"从"全局单值 + 按会话钉"改为"按项目册条目"（每项目一份权限），但那会牵动 `publishChrome`/设置页/路由三处，P2 不建议做。

### Q4 设置页 Floating Ball 分区的 host/client 注册方式、现有字段；新增「参谋长」分区/字段的最小改法

**orb 侧**
- client 半：`packages/client-settings/client.js`（180 KB 单文件 bundle）
  - client 插件 id：`@dsh-orb/client-ui-settings-orb`（`packages/client-settings/package.json`，client.js:2；bundle 层名称才是 `@local/dsh-orb-quota`）；
  - 挂载：`ctx.slots.inject('settings.section', () => ctx.slots.register({ name:'settings.section', ... }))`；
  - 组件：`Toggle`、`ModelPicker`、`LassoSatelliteCard(≈694)`、`OrbSettingsSection(≈918)`、`WorkspaceCard(≈1460)`、`HistoryCard(≈1614)` 等；
  - 数据面：`request(path)` / `mutate(path, body)` → `POST /.dsh-orb/*`，读快照 `GET /.dsh-orb/settings`。
- host 半：`routes.ts` 的 `/.dsh-orb/settings`（GET 快照 + POST 变更），快照里含 `permissionFallback`（`routes.ts:595/640`）。
- 现有字段分组（从 `client.js` 与 `preferences.ts` 归纳）：外观（主题/头像/尺寸/文案）、`lasso*`、`quotaYellow`/`quotaChannels`（本 fork 新增）、工作区（含 `WorkspaceCard`/`HistoryCard`）、模型（overlay/background 双轨）、语音、更新、whats-new。

**personal-core 侧（已存在，可复用）**
- `plugin-personal-core/client.js`
  - L31 `SECTION_ID = 'personal-core'`，L33 `LABEL = '参谋长'`；
  - L503-525 `apply(ctx)`：`if (!remote.settings?.describe) return`（幂等降级）→ `ctx.slots.inject('settings.section', ...)` → `exports.inject = ['slots','remote','remote.settings']`；
  - 读写：`remote.settings.describe()` 解包 `{ok,value}` 信封（L70-238）、`mutate('personal-core', ops, revision)`（L298）、`remote.$on('settings/document-updated')` 热刷新（L266-267）；
  - 现有字段：参谋长工作区、身份注入范围 `assistant|all`、记忆注入上限等。

**最小改法（推荐）**
1. **保留** personal-core 的 `personal-core` 分区（`order` 独立，两分区并存已证实无冲突；orb 分区 `SECTION_ID='orb'`/`order:25`，`client.js:3236-3242`）；
2. 在该分区加 1 个按钮「打开浮球设置」→ **直接复用 orb 已验证的跨分区跳转配方**（`client.js:3196-3235 showOrbSettings()`）：
   ```js
   const entries  = ctx.slots.entries('sidebar.settings')
   const sections = ctx.slots.entries('settings.section')
   // 先确认 'orb' 分区在场，再 handle.create()（同一实例才算 mounted）
   // → instance.actions.openSection('orb')
   ```
   注意两个已写进注释的坑：`openSection` **不校验 id**（分区不在场会打开空白面板）；`handle.create()` 若每次返回新实例说明 shell 未挂载，必须放弃并让调用方重试；
3. 若要把"派发开关/浮球常驻"放在 orb 分区：在 `OrbSettingsSection` 里加一个 `card`，读写走 **`/.dsh-orb/settings`**（不要走 `remote.settings`，否则穿两套配置面，M3 的 `{ok,value}` 信封坑会重现）；
4. 新字段的真源放 `preferences.ts` 的 `Store`（新增 1-2 个 `readX/writeX`），**不要**放 schemastery 的 `Config`（`cordis.patch.yml` 已 materialize 的键改默认不生效——mroute M4 血泪教训，AGENTS.md §7）。

### Q5 helper 进程/窗口/球/托盘生命周期与 IPC 协议；替换球头像、标题、菜单要改哪些文件？

**生命周期**
1. host `OrbService` 在 `install()` 中解析 Electron 二进制（`packages/host/src/electron-runtime.ts`（24 KB），运行时缓存 `dshHomePath('dsh-orb')/electron-runtime/`），`launch()` 起子进程；
2. `orb.ts:1784-1802`（见下）；
3. helper 退出/崩溃 → host 侧 `failures` 计数、退避重启；`halted` 时不重启；
4. 宿主卸载/停用 → `stop()`/`halt()` 杀子进程；
5. 球窗口：`main.ts:423-457` `new BrowserWindow({ transparent, frame:false, skipTaskbar, ... })` + `setAlwaysOnTop(true,'screen-saver')`；`main.ts:205 win.loadFile('../assets/floating.html')`；
6. 托盘：`main.ts` 内 `Tray` + `menu.ts` 的 `showContextMenu(window, definition, handlers)`（84 行，纯契约 + 平台分支）。

**spawn 细节**：`orb.ts:1784-1802`
```ts
const env = {
  ...process.env,
  DSH_ORB_TOKEN: this.token,
  DSH_ORB_SOCKET: `127.0.0.1:${this.port}`,
  DSH_ORB_WEB_PORT: String(this.ctx.webServer.port),
  ...(appearance 非空 ? { DSH_ORB_APPEARANCE: JSON.stringify(this.appearance) } : {})
}
delete env.ELECTRON_RUN_AS_NODE
spawn(this.binary, [`--user-data-dir=${userData}`, helperMain()], {
  env, stdio:['ignore','pipe','pipe'], windowsHide: true,
})
```
- 日志逐行过滤含 token / `api_key` / `authorization` 的行（`orb.ts:1810-1819`）；
- 60s 稳定窗口后 `failures=0`（`orb.ts:1805-1808`）。

**IPC 协议**
- 传输：`node:net` TCP loopback（`orb.ts:861 createServer`），换行分隔 JSON（NDJSON），单连接；
- 鉴权：首帧 `{type:'hello', token, pid}`（`main.ts:496`），host 校验 `helperTokenOk`（`routes.ts:762` 同 token 面）；
- helper → host 消息（`main.ts:277-993`）：`lasso-dismiss`/`question-answer`/`question-cancel`/`history`/`open`/`open-settings`/`open-main`/`agent-open`/`agent-dismiss`/`new`/`permission`/`stop`/`pinned`/`activity`/`menu`（L928-936）/`set-overlay|set-background|set-selection|set-lasso`/`update`/`disable`/`set-millifraction`；
- host → helper 广播：`chrome`（`publishChrome()` `orb.ts:1869`：权限/双模型/目录/头像版本）、`quota`、`state`、`appearance`、`menu`；
- 顶层 `menu` 定义由 host 生成（`orb.ts` 内 `menu` 构建），helper 只渲染。

**替换清单（文件级）**

| 想改什么 | 要动的文件 |
|---|---|
| 头像/角色图 | `packages/helper/assets/deepseek-avatar-square.gif` 等 + `avatar-presets`（`preferences.ts` 内）+ host `GET /.dsh-orb/avatar`（`routes.ts`）+ 设置页 `avatarCard` |
| 球标题/副标题 | host 广播的 `chrome.title`（`orb.ts` 内 `publishChrome`）+ helper `shell.js:402` 消费点 + `preferences.ts` 文案 |
| 上下文菜单项 | `packages/helper/src/menu.ts` + `main.ts:928-936` 回调 + `shell.js` 内菜单构建 + host 侧对应 command 分支 |
| 托盘菜单 | `main.ts` 的 Tray 分支 + `menu.ts` |
| 系统提示 | `packages/bundle/assets/orb-agent/*.md` + `cordis.patch.yml` 的 `preset.personaPrefix` |

### Q6 复用 / 替换 / 删除三分表

**可直接复用（零改动或仅改名）**

| 模块 | 位置 | 说明 |
|---|---|---|
| 球前端与浮层 | `packages/helper/assets/{floating.html,shell.js,chat.css,floating.css,theme.css,highlight.js,markdown.js,math.js}` | 透明置顶窗、拖拽、贴边、卫星贴片 |
| 聊天渲染 | `assets/transcript-model.js` + markdown/highlight/math | 流式增量、工具卡、token 用量 |
| 历史 | `packages/host/src/history.ts`（39 KB）+ `os-trash.ts` | 扫描/回收站/保留期 |
| 设置页 | `packages/client-settings/client.js` | 分区 slot + 路由数据面 |
| 权限 | `preferences.ts` + `services.ts` + Access chip | 三值 + 按会话钉 |
| 额度 | `packages/host/src/quota-feeder.ts` + 卫星贴片 | 本 fork 增量，与 upstream 0.3.2 不冲突 |
| Electron 运行时管理 | `packages/host/src/electron-runtime.ts` | 下载/校验/缓存（24 KB） |
| 更新通道 | `packages/host/src/update.ts` | 版本检查/安装（注意 UPDATE_REPO 已改占位） |

**必须替换/改造**

| 模块 | 位置 | 为什么 | 改成什么 |
|---|---|---|---|
| 后台任务通道 | `computer-use/src/code-agent.ts`（DESCRIPTION `:55`、BACKGROUND_ROLE `:75`、`agentPreset:'standard'` `:345`、续跑守卫 `:379`） | 它是"GUI 助手拆活给代码助手"的语义，与"参谋长派活给项目子会话"不同 | `assistant_run`；`code_agent` 降级为"临时脚本活"或删除 |
| 任务分类纪律 | `computer-use/src/policy.ts:38-49`（"Decide each stretch yourself" 分类表 + code_agent 的 cwd 规则） | 分类维度变了：自查 vs 派发 vs GUI 观察 | 重写为"先查项目册→派发到项目目录→等回执" |
| 系统提示/人格 | `bundle/assets/orb-agent/task.md` 等 | 现在是"浮球助手"人格 | 换成参谋长人格（复用 personal-core `lib/persona.js` 三段注入） |
| 球会话 preset | `orb.ts:1105-1118/2613-2630` + `history.ts:943-944` + `orb.ts:3111-3112` | 硬编码 `computer-use` | 新增 `staff`（参谋长）preset，三处白名单同步 |

**应该删除（融合后无意义）**

| 模块 | 位置 | 理由 |
|---|---|---|
| personal-core 独立窗口与会话壳 | `plugin-personal-core/lib/ui/*`（`index.js`/`helper.cjs`/`launch.js`/`preload.cjs`/`service.js`/`ball-position.js`）+ `lib/chat/*`（`session.js`/`events.js`） | 与 orb helper + orb 会话壳完全重复（同构发现见 §1.3）；保留会形成两套 session/两套壳 |
| `assistant_run_ui` / `assistant_ui` 的启动路径 | `index.js:170`（`createUiTool`） | 融合后"打开参谋长"= 打开球面板，不再拉起第二个 Electron |
| personal-core 自带 settings 分区的"浮球开关"类字段 | `client.js` 内 ui 相关字段 | 归一到 orb 分区 |

### Q7 现有 personal-core 的 8 个工具/项目册/记忆/人格注入，最小侵入地挂到 orb host 的哪些 service/路由？

**现状（personal-core 自带 host 插件）**
- `plugin-personal-core/index.js`
  - L122-128：三个系统提示变量 `personal_core_identity` / `personal_core_focus` / `personal_core_memory`（**人格注入已经是 `systemPrompt.variable`，不是字符串拼装**）；
  - L160-170：8 工具注册表
    ```js
    ['assistant_project', createProjectTool], ['assistant_goal', createGoalTool],
    ['assistant_run', createRunTool],       ['assistant_continue', createContinueTool],
    ['assistant_remember', createRememberTool], ['assistant_recall', createRecallTool],
    ['assistant_brief', createBriefTool],   ['assistant_ui', createUiTool],
    ```
  - L160-161：惰性依赖 `needsProjects` / `needsMemory`（按工具名启用子服务）；
  - L186-193：`ctx.tools.register(definition)`，失败只 `logger.warn`（"工具未注册"静默坑，AGENTS.md §4 同款）。
- 数据层：`lib/persona.js`（人格三段）、`lib/memory.js`（记忆库）、`lib/projects.js`（项目册）、`lib/paths.js`（路径）、`lib/assistant-scope.js`（身份范围）。

**建议挂法（最小侵入）**

| personal-core 能力 | 挂到哪 | 形式 | 侵入度 |
|---|---|---|---|
| 8 个 `assistant_*` 工具 | **保留独立 host 插件**，只删 UI 层 | `ctx.tools.register` 不变 | 极低（删文件即可） |
| 人格注入 | 保留 `ctx.systemPrompt.variable`，但**变量只在 `staff` preset 内被引用** | preset 的 `systemPrompt` 段引用 `{{personal_core_identity}}` 等 | 低（改 yml） |
| 项目册 / 记忆 | 保留 `lib/projects.js` / `lib/memory.js` + `$DSH_HOME/personal-core/*.json(csv)` | 无路由，纯文件 + service | 无 |
| "打开浮球"/"派发预检" | orb host 新增 **2 条路由**（可选）：`GET /.dsh-orb/staff/state`、`POST /.dsh-orb/staff/open` | 复用 `routes.ts` 的 prefix handler + CSRF | 低 |
| 参谋长分区 | personal-core `client.js` 已有，保留 | settings.section | 无 |
| 权限白名单源 | orb `services.ts` 读 personal-core 的项目册（跨插件读文件或走 `ctx.get('personalCoreProjects')` service） | 建议 personal-core `provide('personalCoreProjects')`，orb `inject` 它 | 中（新增 service 契约） |

**依赖方向（重要）**

```
        ┌──────────────────────────────┐
        │  orb-host (Electron 壳/球/路由)│
        └───────┬──────────────┬───────┘
                │ inject       │ 读项目册 service（单向）
        ┌───────▼──────┐  ┌────▼──────────────┐
        │ orb-services │  │ personal-core     │
        │ (权限/额度)   │  │ (工具/人格/记忆)   │
        └──────────────┘  └───────────────────┘
```
- **orb 不得依赖 personal-core 的 UI**；personal-core **不得**依赖 orb 的 helper；
- 唯一共享面建议是 1 个只读 service（`personalCoreProjects`）或 1 个 JSON 文件路径常量；
- 反向（personal-core 需要"打开球"）走 orb 的路由，而不是 require 对方模块。

**建议文件清单（P2 施工用）**

新增（orb 侧）：
- `packages/bundle/assets/staff-preset/*.md`（参谋长人格/边界/派发纪律，从 personal-core `lib/persona.js` 迁移）
- `packages/bundle/cordis.patch.yml` 内 `preset id: staff`（工具集 = `assistant_*` + `tool-fs*` + `tool-web` + `tool-jobs` + `tool-todo` + `tool-plan`?）
- `packages/host/src/staff.ts`（薄层：球 ↔ 参谋长会话的路由/事件，若需要）

改动：
- `packages/host/src/orb.ts`：preset 常量抽成 `BALL_AGENT_PRESET`；`createSession`/`newSession` 共用；`publishChrome` 加 `staff` 态
- `packages/host/src/services.ts`：`isOrbSession` 的 preset 白名单加 `staff`；`isOrbWorkspace` 换项目册校验
- `packages/host/src/history.ts:943-944`、`orb.ts:3111-3112`：preset 白名单
- `packages/host/src/policy.ts`（computer-use）：把"GUI vs code_agent"改成"自查/派发/观察"
- `packages/helper/assets/shell.js`：Access chip 文案、菜单项、标题
- `packages/client-settings/client.js`：新增"参谋长"卡片（读 `/.dsh-orb/staff/state`）

删除（personal-core 侧）：
- `lib/ui/*`（`index.js`/`helper.cjs`/`launch.js`/`preload.cjs`/`ball-preload.cjs`/`service.js`/`ball-position.js`/`format.js`）、`lib/chat/*`（`session.js`/`events.js`）、`assistant_ui` 工具（改造为"打开球"）、`persona/` 目录迁入 orb preset assets、相应 selfcheck（`selfcheck/{ball,chat,ui,overview}.test.mjs`）下线

### Q8 迁移风险：0.2.1-quota.1 与 0.3.0-p1.2 并存，融合后如何替换、避免双球/双工具/双 profile 冲突？

**并存现状**
- profile 内两个 bundle：`@local/dsh-orb-quota`（或 `dsh-orb-quota`）+ `@local/dsh-personal-core`；
- 两个 Electron 进程：orb helper（`--user-data-dir=$DSH_HOME/dsh-orb/...`）+ personal-core 窗口（`--user-data-dir` 自己的）；
- 两个托盘图标、两个悬浮球（64px 参谋长球 + 56px 卫星）、两套 `dsh.client` 设置分区；
- 工具面：`assistant_*` 8 个全局注册（personal-core），orb 的 `code_agent` 只在 `computer-use` preset 内。

**冲突矩阵与替换策略**

| 冲突 | 触发 | 规避 |
|---|---|---|
| 双球/双托盘 | 两插件同时启用 | 融合后 **只保留 orb helper**；personal-core 删 `lib/ui/*` + 不再 spawn |
| 双 Electron user-data 目录 | 各自写 `$DSH_HOME/<name>` | 删掉 personal-core 的那份（保留 orb 的，含设置/缓存） |
| 双 `assistant_ui`/`assistant_run_ui` | personal-core 工具仍全局注册 | 保留 `assistant_*` 8 工具（这是核心能力），但 `assistant_ui` 改造为"打开球"或删除 |
| 双设置分区 | 两个 `settings.section` | 允许并存（已证实无冲突）；把"浮球相关"归到 orb 分区 |
| preset 白名单打架 | 球换 `staff` 后 history/open 拒 | 三处白名单（`history.ts:943-944`、`orb.ts:3111-3112`、`services.ts:80-85`）同步 |
| 权限钉错会话 | `isOrbSession` 只认 `computer-use|standard` | 加 `staff`；且 `isOrbWorkspace` 换项目册白名单 |
| 升级通道互覆 | orb 的 `UPDATE_REPO` 指 fork；personal-core 走 `install_bundle` | 融合后**统一走 orb 的更新通道**（或本地 link 开发，不发布） |
| 版本漂移（0.2.1 vs 0.3.2） | 上游 0.3.2 已改 `code_agent` 预设为 `desktop`、新增 `desktop` 包+mesh | **必须先决策基座**（见 §6 D1）：0.2.1 稳但旧、0.3.2 新但改动面大 |

**替换顺序（建议）**
1. 在 `plugin-orb-quota` 分支上做融合（**不新建插件目录**），把 personal-core 作为 `packages/personal-core` 子包或独立 host 插件依赖；
2. 先关 personal-core 的 UI 入口（`assistant_ui` 返回"已由浮球接管"），再删 `lib/ui/*`；
3. 卸载/停用 personal-core bundle 的 Electron 依赖（`package.json` 去掉 electron 相关 deps）；
4. 一次性换装：`plugin_manager install_bundle`（ASCII 路径 tgz）；
5. 验收清单见 §4 P2.5。

---

## 3. 建议架构

### 3.1 形态选择（三选一）

| 方案 | 描述 | 优点 | 代价 | 结论 |
|---|---|---|---|---|
| **A. 融合进 orb（推荐）** | orb 分支吸收 personal-core 的 host 能力；球会话换 `staff` preset；`assistant_run` 派发 | 单壳单球单托盘；复用 90% 前端；与"参谋长独立浮窗"目标一致 | 需改 preset/白名单/权限判据；基座版本要拍板 | ✅ 推荐 |
| B. 双插件共存 + 球调用 personal-core | 球内加"参谋长"按钮，调 personal-core 的窗口 | 改动最小 | 双球/双托盘/双 Electron 全保留，与项目目标（独立浮窗）相悖 | ❌ |
| C. personal-core 自建壳，orb 只留额度 | personal-core 抄 orb 的 helper | 解耦 | 重复造 9000 行 helper + 设置页 + 历史，且额度贴片要重做 | ❌ 成本最高 |

### 3.2 目标分层

```
DSH 宿主（profile: desktop）
├─ preset: staff（参谋长）      ← 新增；工具=assistant_* + fs/jobs/web/todo/plan
│    persona: {{personal_core_identity}} + 派发纪律
├─ preset: computer-use（保留可选）← 球可直接当 GUI 助手；不再作为唯一后台通道
├─ orb-host   : 路由 /.dsh-orb/*、权限、额度、Electron 生命周期、helper IPC
├─ orb-helper : 球窗口 + 聊天面板 + 托盘 + 菜单（唯一 Electron）
└─ personal-core-host : 8 工具 + 项目册 + 记忆 + 人格变量（无 UI、无 Electron）
```

### 3.3 会话与派发语义（融合后的"人话"模型）

- **球会话 = 参谋长的前台**（复用 orb 壳与 orb 的会话文件；**不再**使用 `personal-core/chat-session.json`）：它读项目册、看目标、决定"自己做/派人做/问用户"；
- **派活 = `assistant_run`**：在**项目目录**起一个子会话（spawn provider），任务书带项目目标/下一步/纪律；子会话完成后 `assistant_continue` 续聊，`assistant_brief` 汇总；
- **球自身的工作区**只作为"参谋长的草稿纸"（默认 `$DSH_HOME/dsh_orb`），不再是派活的 cwd；
- **`code_agent` 降级**为"临时脚本/一次性代码活"，可保留但默认不推荐；`computer-use` GUI 能力作为"参谋长能看屏幕"的可选插件。

### 3.4 新增接口契约草案

| 类型 | 名称 | 说明 |
|---|---|---|
| service | `personalCoreProjects`（personal-core provide） | `list()/get(id)/isRegistered(path)`，供 orb 权限判据用 |
| 路由 | `GET /.dsh-orb/staff/state` | 返回 `{ projects, activeProject, goals, memoryStats, lastDispatch }`（只读，走 CSRF） |
| 路由 | `POST /.dsh-orb/staff/open` | 打开/聚焦球面板（或切到参谋长视图） |
| 工具 | `assistant_ui` | **改造**：不再 spawn Electron，返回 `{ opened: 'ball' }` 并通过 orb 路由聚焦 |
| preset | `staff` | persona + 工具集；`agentPreset: 'staff'` |

**`staff` preset 的最小工具行**（现 `computer-use` preset 只有 bash/pwsh/web/ask_user/computer-use/code-agent，缺读项目能力）：
```yml
- id: preset-staff
  name: '@deepseek-ai/dsh-agent-preset'
  config:
    id: staff
    name: 参谋长
    order: 4
    plugins:
      - { id: persona,  config: { prefix: <参谋长人格> } }
      - { id: tool-pwsh }  { id: tool-bash }
      - { id: tool-fs } { id: tool-fs-search }      # 读项目、改文档
      - { id: tool-jobs } { id: tool-todo }          # 长任务与清单
      - { id: tool-web }  { id: tool-ask-user }      # 查资料、问用户
      - { id: personal-core }                        # 8 个 assistant_* 工具
      - { id: compaction, ... }                       # 同 computer-use 的 compaction 组
```
> 若基座选 0.3.2，可直接拿上游 `preset-desktop`（含 fs/jobs/skills/goal/instructions）当底再追加 `personal-core` 行，省一半 yml 工作量（见 `bundle/cordis.patch.yml` 的新增段）。

---

## 4. 分阶段（供 P2 规划）

| 阶段 | 目标 | 交付/验收 | 预估 |
|---|---|---|---|
| **P2.0 基座决策 + 冒烟** | 定基座（0.2.1 fork vs 0.3.2 上游）；验证 `dsh-subagent`+spawn provider 可用（`assistant_run` 前置） | 一条 `assistant_run` 在项目目录起子会话并回执；`code_agent{cwd}` 对照 | 0.5 天 |
| **P2.1 去 UI 化** | personal-core 删 `lib/ui/*`/`helper.cjs`/`launch.js`，`assistant_ui` 改为"打开球" | 停用 personal-core 后**不再出现第二个球/托盘**；8 工具仍全局可用 | 0.5 天 |
| **P2.2 staff preset** | 新增 `staff` preset（persona + 工具集），球会话改用它；三处白名单同步 | 球内能看到 `assistant_*` 工具、历史列表非空、Access chip 正常 | 1 天 |
| **P2.3 派发纪律** | `policy.ts`/`code-agent.ts` 文案改为"查项目册→派发→回执"；`assistant_run` 成为默认通道 | 球内说"派给 mroute 项目做 X"→ 子会话在 `D:\Codes\DSH小插件\plugin-mroute` 起，完成后摘要回球 | 1 天 |
| **P2.4 权限收口** | `isOrbWorkspace` 换项目册白名单；workspace 路由加校验；错误提示 | 在未注册目录起会话被拒；已注册项目可通过 | 0.5 天 |
| **P2.5 换装 + 回归** | 单 bundle 打包（ASCII 路径 tgz）、卸载旧的两插件、安装融合版 | 冒烟 10 项：球/聊天/历史/权限/额度/设置/派发/续聊/记忆/更新 | 1 天 |

---

## 5. 风险表

| # | 风险 | 等级 | 证据 | 缓解 |
|---|---|---|---|---|
| R1 | preset 换名导致球历史空/点击被拒 | **高** | `history.ts:943-944`、`orb.ts:3111-3112`、`services.ts:80-85` | 三处白名单同步；先在 `staff` 内保留 `computer-use` 兼容 |
| R2 | `isOrbWorkspace` 单根子树判据 → 越权/漏权 | **高** | `services.ts:87-93` | 换项目册白名单（P2.4） |
| R3 | 默认权限 = `danger-full-access`（文件缺失时） | **高** | `preferences.ts:735-741` | 首次启动写入默认 `workspace-write`；设置页明示 |
| R4 | `assistant_run` 依赖 spawn provider 未装 | **中** | `run.js:163-164/24` | P2.0 冒烟先验证；失败则降级 `code_agent{cwd}` |
| R5 | 双 Electron/双 profile 残留 | **中** | personal-core `launch.js`/`helper.cjs` | P2.1 删除 + 卸载验证 `floating-session.json` |
| R6 | 上游 0.3.2 已改后台 preset=`desktop`/新增 mesh | **中** | 0.3.2 `code-agent.ts:192/518`、`bundle` patch | 基座决策（D1）；若选 0.3.2，融合点改 `desktop` 而非 `standard` |
| R7 | 工具注册静默失败（`logger.warn` 吞掉） | **中** | `index.js:186-193`、AGENTS.md §4 | 启动自检：`ctx.tools.get('assistant_run')` + 失败落盘 |
| R8 | 设置两套配置面（`remote.settings` vs `/.dsh-orb/settings`） | **中** | `client.js`(orb) vs `personal-core/client.js:70-298` | 参谋长字段留 personal-core 面；浮球字段走 orb 面，不交叉 |
| R9 | 打包体积（orb tgz ~57 MB + Electron 下载） | **低** | `BUILD.md` | 复用已下载 runtime；发布用 local link |
| R10 | 策略门拒绝子会话模型（`not allowed for this Session`） | **中** | `run.js:43` 已做降级识别、AGENTS.md §7 | 省略 assignee 继承父路由（proven） |
| R11 | 更新通道互覆（`UPDATE_REPO`） | **低** | `update.ts` 占位 | 融合版继续用占位仓库 |
| R12 | 人格注入与 `staff` persona 重复/冲突 | **低** | `index.js:122-128` + `bundle/assets/orb-agent/*` | 只保留一条来源：persona 文件引用变量 |

### 5.5 构建 / 打包风险（lead 点名）

| # | 风险 | 证据（本机已实录） | 缓解 |
|---|---|---|---|
| B1 | tgz 体积与平台包拉取 | `BUILD.md`：pnpm 204 包 → build 7 包 + assemble → pack.mjs → **~57-60 MB（1330 entries）**，tar + npmmirror 拉平台包 | 本地 link 开发；发布再 pack；网络差时先缓存平台包 |
| B2 | 中文路径下 `install_bundle` 必炸 | AGENTS §9 实录：`file:` URL 编码损坏（「小插件」→乱码），**且曾清空源目录** | 安装 target 与 tgz 一律放纯 ASCII（`$env:TEMP`）；`npm pack --ignore-scripts` 绕 prepare |
| B3 | link 目录安装不装依赖 | AGENTS §4：`install_bundle` 对本地 link 目录 "added 0" | bundle 目录内先 `npm.cmd install`（npm.ps1 被 ExecutionPolicy 挡）自带 node_modules 再装 |
| B4 | Electron 运行时首次下载（~200 MB 级） | `packages/host/src/electron-runtime.ts`（24 KB，下载/校验/缓存到 `$DSH_HOME/dsh-orb/electron-runtime/`） | 复用已缓存的 `electron.exe`；离线环境预置目录 |
| B5 | `dsh.client` 新增声明需宿主重启才重扫 client graph | AGENTS §7 M3 实录（页面刷新无效） | P2.2/P2.5 验收排"一次重启"窗口 |
| B6 | 工具 schema 禁 `type` 数组，注册失败被 `logger.warn` 吞 | AGENTS §4（M4.8 三工具全消失实录）、`index.js:186-193` | 新增工具只发单一 type 字符串；启动自检 + 失败落盘 |
| B7 | schemastery 数组元素内禁 `.volatile()` | AGENTS §4 探针（`volatile fields require a fixed object path`） | `staff` 配置放 `preferences.ts` 的 JSON store，不进 schemastery 数组 |
| B8 | 上游一键升级会覆盖 fork | `update.ts` 的 `UPDATE_REPO` 已改占位（AGENTS §10） | 融合版继续用占位；或在 `preferences.ts` 关掉自动检查 |
| B9 | 双包体积叠加（orb ~57 MB + personal-core 的 electron 依赖） | `plugin-personal-core/package.json` 含 electron 相关依赖 | P2.1 删 UI 层时同步瘦身 deps，回归看 tgz 尺寸变化 |
| B10 | 打包后 helper 的 `assets/*` 与 `dist/helper/lib/main.js` 相对路径 | `orb.ts:1798` `helperMain()`；`main.ts:205 loadFile('../assets/floating.html')` | assemble 脚本的复制清单需新增 `staff` 态资源（若加图标/文案） |

---

## 6. 未决问题（需 lead/用户拍板）

| # | 问题 | 选项 | 代价 |
|---|---|---|---|
| **D1** | 基座选 0.2.1 fork 还是上游 0.3.2？ | **已给推荐（§1.4）：P2 用 0.2.1-quota 开局，P3 升 0.3.2**；切换触发条件=需要 mesh 远控/桌面原生视觉工具 | A：技术债，P3 需按 `docs/08-quota-delta-port-list.md` 重放移植（免费）<br>B：现在切 = 先花 1-2 天重放 quota + 回归，再开始融合 |
| **D2** | 球会话 preset 取什么名/要不要保留 `computer-use` 双档？ | A. 球只有一个 `staff`<br>B. 球可切 `staff`/`computer-use` | B 多一套切换 UI + 权限判据分叉 |
| **D3** | `code_agent` 保留还是删除？ | A. 删（彻底改道 `assistant_run`）<br>B. 保留为"临时脚本活" | A 更干净但失去"球自己写代码"能力；B 留两套后台语义 |
| **D4** | GUI/computer-use 是否保留为参谋长能力？ | A. 保留（参谋长能看屏幕）<br>B. 砍掉，只要会话/派发 | A 保留 9000 行 computer-use；B 大幅瘦身 |
| **D5** | 权限是否升级为"按项目册条目"？ | A. 保持全局单值 + 项目白名单<br>B. 每项目一份权限 | B 牵动三处 + 设置页，P2 不建议 |
| **D6** | 融合后是否还保留 personal-core 独立仓库/版本号？ | A. 合并为一个 bundle（orb 分支）<br>B. 保持两包，orb 依赖 personal-core host | A 单发版；B 便于独立迭代但双 bundle 管理 |

---

## 附录 A · 源码索引

| 主题 | 文件:行 |
|---|---|
| 建会话 | `plugin-orb-quota/packages/host/src/orb.ts:1105-1118` |
| 建工作区 | `orb.ts:1155-1160`；`preferences.ts:128-129/628-640` |
| 新对话 | `orb.ts:2613-2630` |
| 恢复会话 | `orb.ts:1129-1142` |
| 记住会话 | `orb.ts:1183-1199` |
| 历史 preset 过滤 | `history.ts:943-944`；`orb.ts:3111-3112` |
| 权限 UI | `helper/assets/shell.js:24`；`helper/src/main.ts:371` |
| 权限 host | `orb.ts:2343`（调用）/`2430-2434`（定义）/`1869`（publishChrome）；`preferences.ts:416-419/735-752` |
| 权限应用 | `packages/host/src/services.ts:41-46/52-61/63-78/80-85/87-93` |
| 路由 | `routes.ts:38/131-148/184-197/281-296/301-308/762`；`workspaceErrorStatus:172-178` |
| helper spawn | `orb.ts:1784-1802/1805-1819` |
| IPC server | `orb.ts:861`；`main.ts:496`；消息表 `main.ts:277-993/928-936` |
| 窗口 | `main.ts:423-457/205` |
| 菜单 | `helper/src/menu.ts`（84 行） |
| 标题 | `helper/assets/shell.js:402` |
| code_agent 建会话 | `computer-use/src/code-agent.ts:324-350`；`locationForCreate:179-187`；`workspaceIdForDirectory:155-171` |
| code_agent 参数 | `code-agent.ts:281-294`（`task`/`session_id`/`cwd`） |
| code_agent 文案 | `code-agent.ts:55`（DESCRIPTION）、`:75`（BACKGROUND_ROLE）、`:345`（`agentPreset:'standard'`）、`:379`（续跑守卫） |
| 完成摘要 | `computer-use/src/code-agent-completion.ts:64/88-119/126-127/185-198/249-267`；`code-agent.ts:202-211`（内存 delegation） |
| 设置页 | `client-settings/client.js`（`OrbSettingsSection:918`、`WorkspaceCard:1460`、`HistoryCard:1614`） |
| personal-core 工具 | `plugin-personal-core/index.js:122-128/160-170/186-193` |
| personal-core 派发 | `plugin-personal-core/lib/tools/run.js:93-128/163-164/195-211/246-266` |
| personal-core 分区 | `plugin-personal-core/client.js:31-33/503-525` |
| 上游 0.3.2 差异 | `vendors/mini-yifan--dsh-orb-cordis-0.3.2/.../packages/host/src/mesh.ts`、`packages/desktop/src/*`、`computer-use/src/code-agent.ts:192`（`DESKTOP_PRESET='desktop'`）、`bundle/cordis.patch.yml` |
