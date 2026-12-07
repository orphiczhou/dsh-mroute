# P0 施工任务书 · dsh-personal-core（冷静参谋长）

> 派发对象：builder 子会话。你没看过主会话历史，本文件是唯一任务书。
> 设计正源：`D:\Codes\DSH小插件\plugin-personal-core\docs\00-design.md`（先完整读一遍；本文件与它冲突时以本文件为准，并在回报中指出冲突）。
> 参考实现：`D:\Codes\DSH小插件\plugin-mroute\`（package.json / cordis.patch.yml / index.js / lib/config-schema.js / lib/tool-*.js / selfcheck）。
> 目标：在 `D:\Codes\DSH小插件\plugin-personal-core\` 实现 P0 插件。**只写代码与测试，不安装到 DSH profile**；安装与真机验收由 lead 做。

## 1. 用户要什么

用户要在 DSH 里有一个「冷静参谋长」：有自己的记忆、独立人格立场、目标取向，能管理多个工作区里的多个项目，逐步推进，换会话，定目标；派子会话干活前会看模型/额度。P0 先做最小闭环，不做 UI/心跳/飞书/额度 HTTP。

## 2. 环境事实（必读，能省很多时间）

- 工作区根：`D:\Codes\DSH小插件`；插件目录：`D:\Codes\DSH小插件\plugin-personal-core\`（docs/lib/persona/selfcheck 已存在）。
- DSH 版本 0.2.2-rc.5；GUI `http://127.0.0.1:31343`；Node `v24.20.0`（PATH 里的 `node` 可用）；`npm.cmd` 可用（PowerShell 下用 `npm.cmd`，不要用 `npm.ps1`）。
- DSH 检出在 `D:\DSHarness\resources\app.asar\dsh\`：**只有 `read` 工具能读**，pwsh/glob/grep/node 打不开 asar。需要看宿主源码时用 `read` 绝对路径。
- `plugin-mroute\node_modules\@deepseek-ai\schemastery` 已存在；可复制到本插件 `node_modules`，或 `npm.cmd install`。
- 本插件是 host-only，不需要 `dsh.client`，不需要 UI。

## 3. 必读文件（按顺序）

1. `D:\Codes\DSH小插件\plugin-personal-core\docs\00-design.md`（P0 设计，全部章节）。
2. `D:\Codes\DSH小插件\plugin-mroute\package.json`、`cordis.patch.yml`、`index.js`（插件形态/注册/错误隔离）。
3. `D:\Codes\DSH小插件\plugin-mroute\lib\config-schema.js`（schemastery 写法；注意数组元素内不要 `.volatile()`）。
4. `D:\Codes\DSH小插件\plugin-mroute\lib\tool-dispatch-plan.js`（工具定义/output/render/execute 风格）。
5. asar 内（用 read）：
   - `...\@deepseek-ai\dsh-system-prompt\README.md`（section/variable/assemble 语义）
   - `...\@deepseek-ai\dsh-workspace\README.md`（create/list）
   - `...\@deepseek-ai\dsh-subagent\README.md`（startActivation/sendMessage/命名/容量）
   - `...\@deepseek-ai\dsh-tools\README.md`（defineTool/exec）
   不要试图用 pwsh 打开 asar。

## 4. 已核实的宿主 API（照此写，不要猜）

### 4.1 提示词

- `ctx.systemPrompt.section({ name, order, text })`；`text` 可为字符串；section 按 order 升序拼接，空 section 丢弃。
- `ctx.systemPrompt.variable(name, provider)`；`provider` 在每次 `assemble(context)` 时**同步**调用（宿主源码 `lib/index.js:362-364` 没有 await），**必须返回同步值**，不能返回 Promise。返回 `''` 的变量会让引用它的 section 变空并消失。
- 变量名规则 `/^[a-z][a-z0-9_]*$/`；section 文本里写 `{{personal_core_identity}}`。
- `context` 至少含 `scope`（Agent 或 preset）、`modelSelection`、`toolSet`；上下文里通常也有 `agent`（`dsh-tool-subagent-control/lib/index.js:267` 的 context provider 收到 `{ agent, scope, toolSet }`）。取 Agent 用：`context.agent ?? (context.scope && typeof context.scope === 'object' && 'session' in context.scope ? context.scope : undefined)`。
- 取会话目录：`agent?.session?.header?.cwd`（同步）。不要在 variable 里调用异步 `ctx.workingDirectory.get()`；header 缺失就返回 `''`。
- 不要注册 `complete:true` section；不要动 `systemPrompt/assemble`。

### 4.2 工作区

- `ctx.workspaceRegistry.create(path, title?) -> Promise<Workspace>`：`path` 必须是**已存在的绝对目录**；同一路径重复 create 返回已有 Workspace（不报错）。相对路径/文件/不存在会抛错。
- `ctx.workspaceRegistry.list() -> Workspace[]`（newest first）。
- `Workspace`：`{ id, path, title, sessionIds, status(): Promise<'ok'|'missing-dir'>, setTitle(title) }`；`path` 是 create 时的 realpath。
- P0 只需要 `create` 与 `list`；不要用 `resolveByPath`（未核实）。

### 4.3 子会话

- `ctx.subagents.startActivation({ provider, label, name?, prompt, parent, signal, delivery, cwd? }) -> Promise<{ childId, name, messageId?, result, dispose }>`。
  - `provider: 'spawn'`（本机已装 `dsh-subagent-spawn-in-process`，注册名 spawn）。
  - `cwd` 是项目绝对路径；`prompt` 是 `ContentBlock[]`，即 `[{ type: 'text', text: '...' }]`。
  - `parent: exec.agent`；`signal: exec.signal`；`delivery: 'parent'`。
  - `name` 可选：1–32 位小写字母/数字/连字符，字母开头，不能是 `lead`；不传会自动 `agent-N`。P0 默认生成 `proj-<6位hex>`，用户传 name 时校验。
  - 返回的 `result` 是 Promise；**不要 await**，否则工具会挂到任务结束。挂 `.catch(() => {})` 防止 unhandled；完成通知会自动回到父会话。
- `ctx.subagents.sendMessage(sender, targetId, content, { signal }) -> Promise<messageId>`（`dsh-tool-subagent-control/lib/index.js:258` 实证）。`sender` 用 `exec.agent`，`targetId` 用上次 `childId`。
  - 只能联系**同一棵 subagent 树**的成员。P0 的 `last_session_id` 是当前参谋长会话创建的子会话，所以同一会话内 continue 可用；换一个参谋长会话再 continue 会 `UNAUTHORIZED`（跨树）。捕获后给用户明确提示，不要让工具崩。
- 容量默认 8，满员 `ACTIVATION_LIMIT_REACHED`；捕获后提示「等现有子会话完成或先 continue」。

### 4.4 工具

- `defineTool({ name, description, parameters, output: { schema, render }, async execute(args, exec) })`。
- `parameters` 是「属性名 → 字段定义」的对象；必填写法是字段内 `required: true`（不是 JSON Schema 的 `required: []`）。**禁止 type 数组**（如 `type: ['string','null']` 会让整套工具注册失败且被外层 catch 吞掉）；可空字段用单一 type + 不传值。
- `output.schema` 用 `{ type: 'string' }`；`render: (_args, text) => [{ type: 'text', text }]`。
- `execute(args, exec)` 的 `exec.agent`、`exec.signal` 可用；`exec.agent` 缺失时抛明确错误。
- `ctx.tools.register(definition)` 返回 disposer；`ctx.effect(() => dispose, label)` 管生命周期。**每个工具独立 try/catch 注册**，一个失败不影响其余；失败用 `ctx.logger?.error` 记录。

## 5. 文件清单与职责

在 `D:\Codes\DSH小插件\plugin-personal-core\` 创建：

```
package.json
cordis.patch.yml
index.js
lib/config-schema.js
lib/paths.js
lib/assistant-scope.js
lib/persona.js
lib/projects.js
lib/memory.js
lib/format.js
lib/tools/project.js
lib/tools/goal.js
lib/tools/run.js
lib/tools/memory.js
lib/tools/brief.js
persona/SOUL.md
persona/IDENTITY.md
persona/RELATIONSHIP.md
selfcheck/projects.test.mjs
selfcheck/memory.test.mjs
selfcheck/persona.test.mjs
```

### 5.1 package.json

仿 mroute：

```json
{
  "name": "@local/dsh-personal-core",
  "version": "0.1.0-p0.0",
  "private": true,
  "type": "module",
  "main": "index.js",
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "engines": { "dsh": ">=0.2.1-rc.3" }
  },
  "dependencies": { "@deepseek-ai/schemastery": "3.19.0" }
}
```

安装前在插件目录跑 `npm.cmd install --no-audit --no-fund`；若网络失败，从 `D:\Codes\DSH小插件\plugin-mroute\node_modules\@deepseek-ai\schemastery` 复制到本插件 `node_modules\@deepseek-ai\schemastery`（连同 `cosmokit` 如需）。

### 5.2 cordis.patch.yml

```yaml
- insert:
    - id: personal-core
      name: '@local/dsh-personal-core'
      config: {}
```

### 5.3 index.js

```js
export const name = 'personal-core'
export const inject = ['systemPrompt', 'tools', 'workspaceRegistry', 'subagents']
export { Config } from './lib/config-schema.js'
export function apply(ctx, config) { ... }
```

- `config` 已由宿主按 Config 解析；不要在 apply 里再 parse。
- 创建 store（`ProjectStore`、`MemoryStore`），ensure 目录，写默认人设（仅缺失时）。
- 注册 3 个 section + 3 个 variable，保存 disposer；`ctx.effect(() => { for (const d of disposers) d() }, 'personal-core.prompt()')`。
- 注册 7 个工具，每个 `try { disposer = register...; ctx.effect(...) } catch (e) { ctx.logger?.error(...) }`。
- 启动 assistant workspace（`mkdirSync` + `workspaceRegistry.create`）放在 `void (async () => { ... })().catch(...)`，**不要 await 阻塞 apply**。失败只 warn，不让插件挂。
- `ctx.logger?.info('personal-core loaded')` 可选。

### 5.4 lib/config-schema.js

用 `@deepseek-ai/schemastery` 的 `z`：

```js
export const Config = z.object({
  assistant_workspace: z.string().default('D:\\DSH助理'),
  auto_create_assistant_workspace: z.boolean().default(true),
  identity_scope: z.string().default('assistant'), // 'assistant' | 'all'，代码里校验
  memory_boot_chars: z.number().default(2000),
  max_recall: z.number().default(8),
})
```

不要 `z.union`、不要 `.volatile()`、不要数组元素嵌套 volatile。数值在代码里 clamp。

### 5.5 lib/paths.js

- `dshHome()`：`process.env.DSH_HOME || path.join(os.homedir(), '.dsh')`。
- `personalCoreDir()`：`path.join(dshHome(), 'personal-core')`。
- 文件：`personaDir()`、`projectsFile()`、`memoryFile()`、`stateFile()`。
- `ensureDirs()`：`mkdirSync(recursive:true)`。
- `atomicWriteJson(file, obj)`：写 `file + '.tmp-' + process.pid`，再 `renameSync`；失败清理 tmp 并抛。
- `readJson(file, fallback)`：ENOENT 返回 fallback；JSON 坏 → 备份 `file + '.corrupt-' + Date.now()`，返回 fallback。
- `normalizePath(p)`：`path.resolve(p)`；Windows 比较用 `.toLowerCase()`；保存原值。

### 5.6 lib/assistant-scope.js

- `isAssistantSession(context, config)`：
  - `config.identity_scope === 'all'` → true。
  - 取 `context.agent ?? context.scope`；无 `session` → false。
  - `cwd = agent.session.header.cwd`；无 → false。
  - 与 `config.assistant_workspace` 做 `path.resolve` + Windows 小写比较。
- `canonical(p)` 工具函数。
- 不要用异步 workingDirectory。

### 5.7 lib/persona.js

- `DEFAULT_SOUL` / `DEFAULT_IDENTITY` / `DEFAULT_RELATIONSHIP` 常量（中文，冷静参谋长；见设计 §3.3）。
- `ensurePersonaFiles(homeDir)`：目标 `$DSH_HOME/personal-core/persona/`；缺失才从 `plugin/persona/` 复制或写默认；**不覆盖用户已改文件**。
- `readPersona(homeDir)`：同步 `readFileSync`，缺失用默认；返回 `{ soul, identity, relationship }`。
- `buildIdentityBlock(context, config, homeDir)`：非参谋长返回 `''`；否则拼：
  ```
  ## 你是谁
  <identity>

  ## 立场与风格
  <soul>

  ## 与用户的关系
  <relationship>
  ```
- `buildFocusBlock(context, config, projectStore)`：非参谋长 `''`；无激活项目返回简短提示；有则输出「当前聚焦/项目/路径/目标/下一步/状态」。
- `buildMemoryBlock(context, config, memoryStore, cache)`：非参谋长 `''`；`sessionId = agent.session.header.id`；缓存命中直接返回；否则 `memoryStore.boot(activeProjectId, config.memory_boot_chars)`，缓存并返回。**同步**。

### 5.8 lib/projects.js

`class ProjectStore`：

- `constructor(homeDir, ctx?)`：load。
- `load()`：`readJson(projectsFile(), {version:1, active_project_id:null, projects:[]})`；`projects` 非数组则重置；损坏由 readJson 备份。
- `save()`：`atomicWriteJson`。
- `list()`：返回数组副本。
- `get(idOrPath)`：id 精确，或 path 规范化比较；找不到 `undefined`。
- `active()`：`get(active_project_id)`。
- `add({path,title,goal,next,status})`：path 必须绝对；已存在返回已有；新 id `p_` + `randomBytes(4).toString('hex')`；默认 title = `path.basename(path)`；status 默认 `active`；若当前无 active，设为新项目；save。
- `update(idOrPath, patch)`：只允许 title/goal/next/status；status 闭集校验；save。
- `remove(idOrPath)`：从数组删；若 active 清空；save；返回被删项或 undefined。
- `setActive(idOrPath)`：存在才设；save。
- `mergeWorkspaces(workspaces)`：返回 `[{project?, workspace, registered, missing}]`；用于 `assistant_project list`。不要写盘。
- 所有异常信息中文、可操作。

### 5.9 lib/memory.js

`class MemoryStore`：

- `load()`：逐行 `readFileSync`，`JSON.parse`；坏行跳过计数（`this.badLines`）；每行做字段宽松校验。
- `append(entry)`：`appendFileSync(memoryFile(), JSON.stringify(entry) + '\n')`。
- `remember({text, scope, projectId, kind, confirm})`：
  - text trim 非空；scope `user|project`；kind 闭集；project scope 必须有 projectId。
  - 完全同文（scope+project_id+text）已存在 → 返回 `{entry, duplicate:true}`，不改状态。
  - 新 id `m_` + hex；status `confirm ? 'verified' : 'candidate'`；`source:'assistant'`；时间 ISO。
  - append；返回 `{entry, duplicate:false}`。
- `all()`：内存数组。
- `boot(projectId, maxChars)`：取 `status==='verified'` 且（scope user 或 project_id===projectId）；按 updated_at 降序；格式化 `- [kind] text`；拼接后 `slice(0, maxChars)`，末尾加 `…`；无条目返回 `''`。
- `recall(query, {scope, projectId, limit})`：
  - tokenize：小写；ASCII `/[a-z0-9_]+/g`；中文连续段取 bigram（`run.slice(i,i+2)`）；返回 Set。
  - 对每条：scope 过滤；`overlap = |q∩d|`；`score = overlap / Math.sqrt(q.size * d.size)`；乘 `status==='verified'?1:0.6`；乘 `Math.pow(0.5, ageDays/30)`；`score>0` 才收。
  - 若 query token 为空，用 `text.toLowerCase().includes(query.toLowerCase())` 兜底。
  - 按 score 降序；`limit` clamp 1..20。
- `stats()`：总数/verified/candidate/user/project。

### 5.10 lib/format.js

纯函数：`line(...)`、`projectLine(project)`、`memoryLine(entry)`、`clamp(n,min,max)`、`randomName()`（`proj-` + hex）、`nowIso()`。不要引第三方。

### 5.11 七个工具

统一：

- 每个文件导出 `register(ctx, deps)`，`deps = { config, projects, memory, homeDir }`。
- `execute` 里 `const agent = exec.agent; if (!agent) throw new Error('... 需要会话上下文')`（run/continue 必须；其它工具不强制）。
- 输出全是中文字符串；错误信息中文、可操作。
- 不写日志含凭据；不读 `.credentials`。

#### assistant_project（lib/tools/project.js）

参数：

```js
{
  action: { type:'string', required:true, enum:['list','add','focus','update','remove'] },
  path: { type:'string' },
  id: { type:'string' },
  title: { type:'string' },
  goal: { type:'string' },
  next: { type:'string' },
  status: { type:'string', enum:['active','paused','done','blocked'] },
  include_workspaces: { type:'boolean' }
}
```

- `list`：`projects.list()` + `ctx.workspaceRegistry.list()`（`include_workspaces !== false` 时）；合并去重（按规范化 path）；未登记工作区标 `[未登记]`；输出激活项目与数量。
- `add`：`path` 必填；`path.isAbsolute`；`mkdirSync(path,{recursive:true})`；尝试 `await ctx.workspaceRegistry.create(path, title)`（失败只 warn，不阻断项目册）；`projects.add`；返回 id。
- `focus`：`projects.setActive(id 或 path)`；返回聚焦摘要。
- `update`：`projects.update`；至少一个字段。
- `remove`：`projects.remove`；提示「只从项目册移除，不删目录/不删 DSH 工作区/不删会话」。

#### assistant_goal（lib/tools/goal.js）

参数：

```js
{
  action: { type:'string', required:true, enum:['set','show','clear'] },
  project: { type:'string' },
  goal: { type:'string' },
  next: { type:'string' }
}
```

- 解析项目：`project` 或 active；无 → 报错「当前没有激活项目，先 assistant_project list/focus」。
- `set`：goal 必填；更新 goal/next。
- `show`：输出 goal/next/status/path。
- `clear`：goal/next 置空字符串。

#### assistant_run（lib/tools/run.js）

参数：

```js
{
  project: { type:'string' },
  task: { type:'string', required:true },
  name: { type:'string' }
}
```

- 解析项目；`existsSync(project.path)` 必须为 true；否则报错提示 `assistant_project add`。
- `task.trim()` 非空。
- 生成 prompt（中文）：
  ```
  你是项目「<title>」的执行子会话，不是参谋长本人。
  项目路径：<path>
  项目目标：<goal 或「未设定」>
  下一步：<next 或「未设定」>
  任务：<task>

  工作纪律：
  1. 先读项目里与任务相关的文件，再动手；不要跨出项目目录。
  2. 完成后用一段话汇报：做了什么、证据（文件路径/命令输出）、剩余风险。
  3. 需要用户决策的，明确列出选项与代价，不要擅自做不可逆操作。
  ```
- `name`：用户传则校验 `/^[a-z][a-z0-9-]{0,31}$/` 且 !== 'lead'；否则 `randomName()`。
- `const activation = await ctx.subagents.startActivation({ provider:'spawn', label:`project:${project.title}`, name, prompt:[{type:'text',text:prompt}], parent:agent, signal:exec.signal, delivery:'parent', cwd:project.path })`
- `activation.result.catch(() => {})`；`projects.update(project.id,{last_session_id:activation.childId,last_child_name:activation.name,last_run_at:nowIso()})`。
- 返回「已派发到项目 … 子会话 <name>（<childId>）；完成通知会自动回来；可用 assistant_continue 续聊」。
- 捕获 `ACTIVATION_LIMIT_REACHED` / `PROVIDER_NOT_FOUND` / `DEPTH_EXCEEDED`，转中文建议。

#### assistant_continue（lib/tools/run.js 或单独）

参数：

```js
{
  project: { type:'string' },
  message: { type:'string', required:true }
}
```

- 项目必须有 `last_session_id`；否则提示先 `assistant_run`。
- `const messageId = await ctx.subagents.sendMessage(agent, project.last_session_id, [{type:'text',text:message}], { signal: exec.signal })`
- `projects.update(... last_run_at)`；返回 accepted/messageId。
- 捕获 `UNAUTHORIZED`/`AGENT_NOT_FOUND`/`NOT_RESUMABLE`：
  - 说明「该子会话不是当前参谋长会话创建的（subagent 树授权只在同一棵树内）；请在本会话重新 assistant_run，或回到创建它的那个参谋长会话继续。」

#### assistant_remember（lib/tools/memory.js）

参数：

```js
{
  text: { type:'string', required:true },
  scope: { type:'string', enum:['user','project'] },
  project: { type:'string' },
  kind: { type:'string', enum:['fact','preference','decision','stance'] },
  confirm: { type:'boolean' }
}
```

- scope 缺省 user；project scope 解析项目（project 参数或 active），无则报错。
- 调 `memory.remember`；返回 id/status/duplicate；提示「candidate 需用户确认后才进 boot；confirm:true 才 verified」。

#### assistant_recall（lib/tools/memory.js）

参数：

```js
{
  query: { type:'string', required:true },
  scope: { type:'string', enum:['all','user','project'] },
  project: { type:'string' },
  limit: { type:'number' }
}
```

- limit clamp 1..20，缺省 `config.max_recall`（再 clamp）。
- 输出 `[scope/kind/status] text`；无命中输出「没有命中记忆」。

#### assistant_brief（lib/tools/brief.js）

无参数：

```js
parameters: {}
```

- 输出本地时间、激活项目、目标、下一步、项目清单（每个 `title · path · status · goal/next`）、记忆统计。
- 末尾「资源提示：派发前可查 mroute_dispatch_plan；额度可查 quota_refresh；LAN 用 lan_status 面板/工具。」
- 不调用任何 HTTP/其他插件工具；只读本插件文件。

### 5.12 默认人设（persona/*.md）

`SOUL.md`：
```
你先给结论，再给依据；能说不；不谄媚；不确定就标不确定；不虚构证据。
你优先保护用户的时间、上下文和不可逆决策。
```

`IDENTITY.md`：
```
你是用户的参谋长，不是客服。你的职责：管理项目册、定目标、拆下一步、调度子会话、把关风险。
你不替用户做不可逆决定；你给选项、代价和建议。
```

`RELATIONSHIP.md`：
```
用户是决策者。你与用户一起工作：用户定方向，你负责把方向变成可执行的项目、目标和下一步。
重要动作先确认；不擅自扩大范围；不隐瞒失败。
```

## 6. 安全与红线

- 不碰 `llm/stream`、`agent/request`、`system-prompt/assemble`、`tools.guard`。
- 不读 `.credentials.yaml`、不记录凭据、不把 `authenticatedUrl` 写日志。
- 工具 schema 禁 type 数组；每个工具独立 try/catch。
- 文件路径全部 `path.resolve`；删除只删项目册记录，不删目录。
- 不引原生依赖（无 `better-sqlite3`/`node:sqlite`）；只用 `node:fs`/`node:path`/`node:crypto`/`node:os`。
- 代码注释/标识符用英文；工具输出/人设用中文。

## 7. 测试（必须自己跑，贴结果）

1. `node --check` 所有 `.js`（用 pwsh 循环或逐文件）。
2. `node --test selfcheck/*.test.mjs`，≥15 个用例，全绿：
   - projects：add/get/update/remove/active、按 path 查找、重复 add、atomic 写、损坏 JSON 备份。
   - memory：remember candidate/verified、同文去重、recall 中文 bigram/英文词、scope 过滤、limit、boot 只收 verified、坏行跳过。
   - persona：默认文件生成、非参谋长返回空、参谋长身份块包含三段、focus 有/无激活项目。
3. 测试用临时目录（`fs.mkdtempSync(path.join(os.tmpdir(), 'personal-core-'))`），不要写真实 `$DSH_HOME`。
4. 不安装到 profile；不启动 DSH。

## 8. 交付与回报

- 文件全部落在 `D:\Codes\DSH小插件\plugin-personal-core\`。
- 回报必须包含：
  1. 创建/修改的文件清单（绝对路径）。
  2. `node --check` 与 `node --test` 的原始输出摘要（通过数/失败数）。
  3. 你实际核实的 API 与不确定点（尤其 `startActivation`/`sendMessage`/`workspaceRegistry.create` 的真实行为；若与任务书不符，写明证据与改法）。
  4. 任何未实现项/已知缺陷（不要隐瞒）。
- 不要写长篇设计文档；代码 + 测试 + 简短回报即可。
- 如果某个 API 在 asar 里找不到或行为不符：按任务书的降级方案实现，并在回报中标注「待 lead 真机验证」，不要空转。

## 9. 完成定义（DoD）

- 上述文件齐全；`package.json` 可在 link 安装形态下解析 `@deepseek-ai/schemastery`。
- `node --test` 全绿；`node --check` 全过。
- `index.js` 导出 `name/inject/Config/apply`；apply 注册 3 section + 3 variable + 7 工具；单工具失败不影响其他。
- 代码中没有 `TODO` 占位、没有 `throw new Error('not implemented')`。
- 回报包含测试原始输出与不确定点。
