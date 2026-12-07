# 04 · DSH 宿主能力面（个人主控助手插件立项用）

> 研究子会话 host-capability 产出 · 2026-12-07 · 环境：DSH **0.2.2-rc.5**（asar `D:\DSHarness\resources\app.asar\dsh\`，`dsh\package.json` 确认），desktop profile 只读。
> 证据约定：路径均为 asar 内 `node_modules\@deepseek-ai\<pkg>` 或工作区相对路径；README/源码行号在文中标注。inspect exact-query 本 build 损坏，Service 形状以源码 + 运行时 catalog 双证。

## 0. 结论速览

| 能力面 | 可用性 | 正道入口 |
|---|---|---|
| 系统提示词注入 | ✅ 强 | `ctx.systemPrompt.section()/variable()`（每 step 重算、KV 友好） |
| 自定义 preset | ✅ | bundle patch insert `preset-<id>`（`dsh-agent-preset` 声明行） |
| 子会话编排 | ✅ | 工具面 `subagent/subagent_fork`；插件层 `ctx.subagents.startActivation()` |
| 工具注册 | ✅ | `ctx.tools.register(defineTool(...))` + `ctx.effect` 清理 |
| 持久化 | ✅ | `ctx.storageDomain.open(defineDomain(...))`（JSON/SQLite 后端） |
| 定时/唤醒 | ✅ | `schedule_create`（会话工具）或 schedule 管理 API（宿主内）；goal 为会话级 |
| 跨插件取数 | ✅ | ①inject 共享服务 ②工具调用 ③loopback HTTP（`webServer.port`+`connection.authenticatedUrl()`） |
| UI 注册 | ✅ | client 半 `ctx.slots`（`settings.section`/`sidebar.panellist`/`main`） |
| 红线 | ⚠️ | 不碰 llm/stream、agent/request；凭据只走 `ctx.credentials` |

---

## 1. Q1 · 系统提示词注入面（核心）

正源 = `dsh-system-prompt`（README 全文已读）：

- **`ctx.systemPrompt.section({ name, order, text })`** — 全局分区，order 升序拼接；agent-scoped 同名分区 shadow 全局同名分区。注入插件身份/行为准则的标准入口（mroute 用它做全局派遣提示句，`plugin-mroute/index.js:1-140` 实证）。
- **`ctx.systemPrompt.variable('name', () => value)`** — 模板变量，prompt 文本里 `{{name}}` 引用，**每次 assemble 解析**（动态值如当前时间、当前 goal 摘要可行）。
- **`assemble(context)` 时机**：每个拟议 step 调用一次（agent/pre-step 之前），入参 `context.modelSelection + toolSet`；`refreshContext` 每个pre-step刷新动态事实。⇒ 「当前目标/记忆」这类动态上下文用 variable，不要手拼。
- **KV cache**：渲染结果不变 ⇒ prompt 前缀稳定可命中缓存；改 `personaPrefix`（order 0）会破坏前缀复用。身份类文本放高 order（靠后），动态内容放尾部/variable。
- **机制强度阶梯**（practices.md:18）：`tools.restrict < tools.guard < waterfall 重写 < system-prompt/assemble 整替`。助手插件只需 section/variable，不要碰 assemble 整替。
- **per-agent 注入**：`agent.inject()`（落 `agent/inbox/spliced`，进下一个 admitted step，**不唤醒 agent**；唤醒用 `agent.followup()`）；`agent/request` 事件监听**不能改**请求消息（0.2.2 起 route 改道被拒，step-fixed selection）。
- **AGENTS.md 链**（dsh-agent-instructions）：项目根→cwd broad-to-specific，预算 65536 字节/链；`$DSH_HOME/AGENTS.md` 是用户级层——**用户级常驻指令可以直接写这里**，但那是用户文件，插件不该改。
- 推荐组合：`persona`（identity）+ `section('assistant-memory', order≈5000, text=记忆摘要)` + `variable('assistant_current_goal', () => goalBrief)`。

## 2. Q2 · 新增 preset

- preset = `@deepseek-ai/dsh-agent-preset` 的一行声明。内置 web preset 在 `dsh-web-app\presets\*.patch.yml`（standard/ptc/minimal/cordis；`minimal.patch.yml` 78 行 = 最小样例）。
- 形状：bundle 的 `cordis.patch.yml` 里 `- insert: - id: preset-<my-id>, name: '@deepseek-ai/dsh-agent-preset', config: { id, order, name?, description?, plugins: [...] }`；`plugins` 必填，元素 = Loader row（`id/name/config/disabled`），override 按 row id 整替。
- standard（`standard.patch.yml:1-137`）展示了组插件技巧：`cordis:group` + `group: true` + `isolate: {compaction: true / terminals: true / workflowEngine: true}` 把共享 fiber 隔离进组。
- 编辑器保存的行级 override 落 profile patch，按 id 覆盖 `config.plugins`。
- 用 `spawn({agentPreset})` 可给子会话传独立 preset（fork/外部 provider 拒）。

## 3. Q3 · 会话与子会话 API

**dsh-subagent**（README 全文）：

- `startActivation({ provider, label, name?, prompt, parent, signal, delivery })` → `{ childId, name, messageId?, result, dispose }`。name 1-32 字符小写字母数字连字符、禁 lead 开头；重名 `DUPLICATE_AGENT_NAME`。`agentOptions` 覆盖子模型设置；`delivery: 'parent'|'caller'`。
- 限制：minDepth 由「Plugins→Subagent 设置 maxDepth」（默认 1）控制；`maxActiveSubagents` 默认 8，满员拒 `ACTIVATION_LIMIT_REACHED`。
- `sendMessage()` 同树内按 Session id 定位，Steer 或起 idle turn；`listDescendants()` 递归发现；冷 resume 恢复目标自己的 preset；descriptor log-only 跨 compaction 保留（⇒ 插件可低成本跟踪子会话状态）。
- 外部 provider（ACP/SDK/Codex/Claude Code）一次性执行，mint 新 SubagentRun.id。

会话层工具面（助手插件可直接教模型用，也可插件内直接调宿主服务）：`subagent`/`subagent_fork`/`wait_agent`/`list_agents`/`send_message`/`session_search`/`session_handoff`；`subagent` 支持 `assignee {provider, model, reasoning_effort}`（注意本机策略门对 child route 的放行面按模型档位浮动——工作区 mroute 实录：v4-pro 放行、chat 拒；被拒时省略 assignee 继承父路由 proven）。
工作区先例：tree-engine（`D:\Codes\dsh-tree-harness\packages\dsh-tree-engine`）与 flow-engine 都编排真实子会话并收割结构化结果；flow journal 可 resume（`flow_resume` 验证 hash 链）。取子会话状态：`ctx.agents.list()`（只列活 agent，对象，`agent.id`=session id、cwd/标题取 `agent.session`，标题经 `ctx.get('sessionProjections')?.snapshot(session)?.values?.title`）+ `session_event_search` 工具面。

## 4. Q4 · ctx.tools.register 与 guard

- 签名（dsh-tools README + mroute 先例）：
  ```js
  const dispose = ctx.tools.register(defineTool({
    name: 'assistant_recall',
    description: '...',
    parameters: { path: { type: 'string', required: true, description: '...' } },
    output: { schema: { type: 'object' }, render: (args, value) => [{ type: 'text', text: summary(value) }] },
    async execute(args, exec) { return { ok: true } }   // 返回值必须符合 output.schema
  }))
  ctx.effect(() => dispose, 'name')
  ```
- 统一 schema DSL：string/number/integer/boolean/null/array/object/json/oneOf；**禁 type 数组**（`type:['string','null']` 注册即抛、且外层 try/catch 吞掉会让整套工具消失——工作区 M4.8 实录；可空=单一 type + 无值不发键）。
- 条件工具：`register(definition, { when })`；`resolve({agent, modelSelection, signal})` → ResolvedToolSet。
- **guard**：`ctx.tools.guard(fn)` 同步单调拒绝，位于 pre-execute waterfall 之后；`restrict(filter)` per-agent 工具遮罩。事件管线 `tools/pre-execute(allow/deny/ask)` → guards → `tools/execute` → `tools/post-execute` → finalizeContent → `tools/result`。助手类插件 advisory 默认、guard 类能力必须 opt-in（mroute 红线同款）。
- 工具输出 value 必须是声明过的 JSON 值（宿主拒收非对象 value——quota 插件 round-12 实录）。

## 5. Q5 · 存储面

- `ctx.storage` 是注册表；消费者 `ctx.storageDomain.open(spec)`，模块加载期 `defineDomain({ name, version, tables: { workspaces: domainTable(schema) } })`（version 非负整数，拒绝 null global）。
- 域 API：`domain.table('t').put/get/update`（get 同步）；写持久化后 resolve 并发，广播进程内事件 `domain/changed`（**跨进程不可见**——多实例 LAN 场景要靠文件/HTTP）。
- 后端 `dsh-storage-json`（JSON 落 `<DSH_HOME>/storages/<domain>.json`，schedule 域实证）/`dsh-storage-sqlite`。
- 配置持久化（配置 ≠ 数据）：`ctx.fiber.entry` + `ctx.get('configEditor').edit(entry, current => ({ ...current, field: value }))`；普通字段编辑重启插件再生效，`.volatile()` 字段热更。会话日志（goal 事实源、审计）= `session.v4.jsonl.zstd`（**多帧拼接**，zstd 单帧解压只出第一帧，审计要逐帧切分——工作区 audit-sessions.mjs 实录）。
- **推荐**：助手记忆/任务台账走自有 storage domain（JSON 起步）；用户偏好走 config schema（volatile 热更项）；绝不把凭据或大文本塞 config。`ctx.remote.settings` 是 web/client 半的 settings 读写面（`{ok, value}` 信封，须 unwrapResult——mroute M3 实录）。

## 6. Q6 · goal 与 schedule 的作用域

- **goal 是会话级**：单会话单目标，四 durable 相位 active/paused/blocked/complete；`get(agent)` 返回 GoalView `{phase, roundsStarted, maxGoalRounds, activation}`；CAS 更新带 `{id, revision}`；唯一持久源 = session log（`goal/change` v1 事件）；resume/fork 后目标 disarm，需显式 resume。**插件没有"给别的会话创建 goal"的 API**——要跨会话驱动，用 schedule 投递 prompt（由目标会话自己 create_goal）或 agent.inject()。
- **schedule 可以冷拉起会话**：`create({ title, prompt, timing, target })`，`timing.kind ∈ after/at/every/daily/weekly/cron/rrule`，`target ∈ session/new_once/new`；`new` 目标交付下限 60s（`newSessionIntervalSeconds` 60..604800 可配）；`session` 目标需 SessionPersistence.stat 校验（不激活，投给活/可冷 resume 会话）；Host 必须在跑才投递；重启后 recurring 只补发最新一次错过；崩溃后至少一次语义。
- 管理 API（create/edit/list/view/delete 等）**Host 级、无任务级授权，delegated caller 被拒**——插件进程内调用 OK，跨进程不行。
- 会话工具面 `schedule_create/schedule_edit/...` 是任意会话可用的正道（含 `this_session` 目标）。

## 7. Q7 · 跨插件资源读取三方式

1. **inject 共享服务**：Host 插件 `inject:['llm']` 先例（dsh-agent-loop `static inject=['llm']`，`LlmRuntime.stream/prepareCall` 公开，dsh-llm lib L2387/L2225）；插件声明 inject 数组即可拿服务句柄（quota 插件 function-plugin 形态闭包局部、不可 inject——反面例）。
2. **工具调用**：mroute 三个工具全局注册，任何子会话工具面直接调用（probe 实证子会话可见）；适合"消费别家数据"而非"别家消费你"。
3. **loopback HTTP**（跨进程/跨插件快照唯一干净面）：`ctx.webServer.port` + `ctx.connection.authenticatedUrl('http://127.0.0.1:' + port + path)` 组装**带凭据 URL**（GET 免 CSRF）；`ctx.webServer.register(route)` 挂路由、`getOrigin()` 取 origin。**authenticatedUrl 严禁写日志/落盘**（orb-quota BUILD.md 冻结纪律）。先例：mroute M2 拉 quota 快照、orb-quota quota-feeder（`packages/host/src/orb.ts:3399-3401`）、lan-status `/lan-status/*` 同源代理（`plugin-lan-status/lib/panel-proxy.js`）。

## 8. Q8 · UI 注册（client 半）

- client 半形状（`plugin-lan-status/client.js:5-80` 最小样例）：
  ```js
  window.__ModuleLoader__.load({ id: '@local/dsh-xxx', factory: (require) => {
    const React = require('react'); const h = React.createElement
    const module = { exports: {} }
    module.exports.inject = ['slots', 'locale']
    module.exports.apply = (ctx) => {
      ctx.effect(() => ctx.locale.register(NS, { zh: {...}, en: {...} }), 'ns:dictionaries')
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
        { name: 'sidebar.panellist', id, order: 40, locale: NS, label: () => t('panel') }, PanelIcon))
      ctx.slots.inject('main', () => ctx.slots.register(
        { name: 'main', key: id, locale: NS, inject: () => ({}) }, PanelPage))
    }
    return module.exports
  }})
  ```
- `settings.section`：mroute M3（`plugin-mroute/client.js:1379`）order 18 落 models/orb 之间；读写走 `ctx.remote.settings/remote.credentials`（`{ok,value}` 信封须解包；minified 无法核对 configForms ⇒ 弃 settingsSchema）。
- 主题 token：`--dsw-alias-bg-base` 等（Theme inspect provider 可查当前 token）。CSP 纪律：iframe 同源需 `frame-ancestors 'self'`。
- **重启闸**：新增 `dsh.client` 声明需宿主重启重扫 client graph（页面刷新无效）；改 client.js 后 `plugin_manager set_bundle` 关→开可热重载。

## 9. Q9 · 0.2.2-rc.5 相对 0.2.1 的关键面与「安全子集」

- asar ~230 个 `@deepseek-ai/*` 包全部 0.2.2-rc.5；技能文档路径已迁 `skills/dsh-doc/references/*`。
- 已知收紧：agent/request 改 route 被拒（step-fixed selection）；策略门对 child assignee 放行面按模型档位浮动；inspect exact-query with input 损坏（input must be an object 报错）。
- 易漂移私有面（升级首查）：`connection.authenticatedUrl(baseUrl)`、`webServer.getOrigin()/register(route)/port`、`LlmRuntime.stream/prepareCall`、`ctx.sessionProjections.snapshot()`、`slots` 键名（`settings.section`/`sidebar.panellist`/`main`）。
- **安全子集**（公开契约、多版本稳定、先例充分）：`ctx.systemPrompt.section/variable`、`ctx.tools.register/guard/restrict`、`ctx.storageDomain.open(defineDomain)`、`ctx.configEditor`（config 持久化）、`ctx.credentials`、`ctx.effect`、`ctx.locale`、`ctx.slots.inject/register`、schedule 管理 API、`subagent` 工具面。
- 绕开：`system-prompt/assemble` 整替、`agent/request` 改写、llm/stream 改道、`aggregation`/私有 UI 内部组件、把 `authenticatedUrl` 写日志。

## 10. Q10 · 推荐插件骨架

```
plugin-assistant/
  package.json          # name@dsh-assistant; "dsh": { "bundle": { "patch": "cordis.patch.yml" }, "client": "client.js" }
                        # dependencies: 声明 @deepseek-ai/schemastery（install link 目录须自带 node_modules）
  cordis.patch.yml      # config schema（schemastery，volatile 热更项）+ 可选 preset-<id> insert
  index.js              # export { name, inject, Config, apply }
  lib/memory.js         # storage domain: defineDomain({name:'assistant', version:1, tables:{...}})
  lib/tools.js          # defineTool × N（recall/remember/plan_next/...），平级独立 try 注册
  lib/schedule.js       # schedule 管理 API 包装（可选）
  client.js             # settings.section + sidebar 入口（首版可砍）
  locale/zh-CN.json en-US.json  icon.js
  tests/  docs/  NOTICE.md
```

- `inject` 候选最小集：`['systemPrompt','tools','storage','configEditor']`（+ 按需 `webServer,connection,agents,schedule`）。
- `apply(ctx, config)`：全部注册走 `ctx.effect(() => dispose, 'name')`；可选服务纪律（服务缺席只降级不炸激活，mroute 模式）；`Config` 用 schemastery `z.object(...)`，默认值注意「schema 默认 ≠ 已 materialize 值」（patch 已存在时改 schema 默认不生效）。
- 安装：tgz 放 ASCII 路径 + `npm pack --ignore-scripts`；宿主注入解析 `@deepseek-ai/*`，dependencies 可留空。
- 目录骨架/验收按 `docs/plugin-standard.md`。

## 11. 最大风险清单

1. **策略门/放行面漂移**：child route 允许集随模型档位浮动，跨版本无契约——派遣代码必须带降级链（省略 assignee 继承父路由，proven）。
2. **私有服务形状漂移**：`authenticatedUrl`/`webServer`/`sessionProjections` 等非公开契约，宿主升级要单点核对（orb-quota 把改点收敛到 `quotaStatusUrl()` 一个函数是范本）。
3. **单进程事件边界**：`domain/changed` 跨进程不可见；LAN 多实例下助手记忆同步要显式设计。
4. **guard 滥用**：任何阻断类能力必须 opt-in 默认关（mroute 红线）；系统提示注入是 advisory，模型可能不遵——关键约束要落到工具 schema 校验层。
5. **凭据红线**：`ctx.credentials` 唯一入口；`authenticatedUrl` 带凭据，零日志零落盘。
6. **工具注册静默失败**：schema type 数组 + 外层 try/catch 吞错 ⇒ 整套工具消失而 fiber 仍 active；注册结果要落日志或探针（`Tool.listTools`）。

---
证据索引：dsh-system-prompt / dsh-subagent / dsh-goal / dsh-schedule / dsh-tools / dsh-agent-instructions / dsh-storage(-domain) README（asar）；dsh-web-app\presets\{standard,minimal}.patch.yml；plugin-mroute\index.js:1-140、client.js:1379；plugin-lan-status\client.js:5-80、AGENTS.md；plugin-orb-quota\BUILD.md、NOTICE.md、packages\host\src\{index,orb}.ts:162/3399；工作区 AGENTS.md 环境事实段。
