# 09 · orb 融合与「指挥官」工作台规划（P2，v3 能力边界回填）

> 状态：**规划稿，等用户拍板**（未改任何源码/配置）
> 日期：2026-12-07
> 依据：`docs/07-orb-fusion-recon.md`（541 行，8 问逐条 file:line）、`docs/08-profile-browser-recon.md`（352 行，profile/preset/会话浏览）
> 决策人：用户；执行：lead + 多模型子会话团队

## 0. 结论（先看这五条）

1. **路线**：`orb 壳 + personal-core 内核`。复用 orb 的球/聊天/历史/设置/权限/helper，personal-core 只保留 host 工具、项目册、记忆、人设注入；**不再新造第二个球，也不再保留独立 Electron 窗口**。
2. **基座**：P2 用**已在本机跑通的 `0.2.1-quota.1` fork** 开局；0.3.2 作为 P3 换芯升级。理由：0.3.2 未在本机 DSH 0.2.2 上跑过，且 quota 增量（quota-feeder 15KB + 设置页 219KB 里的配额段）重放成本最高；融合点两版同构，P2 工作不会白做。
3. **工作模式（preset）**：按你的要求做一个**单独的「指挥官」工作模式**（preset id `chief`，显示名「指挥官」，内部可保留「参谋长」别名），球会话改用它；同步改三处 preset 白名单（`history.ts:943-944`、`orb.ts:3111-3112`、`services.ts:80-85`）。旧 `computer-use` 球历史会不再出现在默认列表——你说旧聊天记录不用管；如需保留，P2.3 可加一个「旧会话（只读）」分桶。
4. **profile**：P2 **不做专用 profile**。桌面端硬编码 `profiles/desktop`、进程单实例、CLI 拒操作 desktop；专用 profile 只能用 CLI/Web + 独立 `DSH_HOME` 另起，桌面里看不到，且会话存储单写者。降噪靠 `chief` preset + 工具白名单 + opt-in guard，不靠 profile。
5. **权限**：`assistant_run` 只接受项目册登记路径（现状已是 `cwd=project.path`）；再加 opt-in `tools.guard` 兜底。原生只在 `session.create({workspaceId})` 分支校验 cwd，显式 `cwd` 无白名单——这点必须如实说明，不能假承诺「全局只能在工作区建会话」。

## 1. 需求 → 落点

| # | 你的要求 | 规划落点 | 验收 |
|---|---|---|---|
| R1 | 不要新蓝球，和原浮球融合 | 只留 orb helper 一个球；personal-core 删 `lib/ui/*`、`helper.cjs` | 全机单球/单托盘/单 Electron |
| R2 | 用 orb 原前端代码，把指挥官的东西融进去 | orb 球/聊天/历史/设置/权限全复用；personal-core 降为 host 内核 | 球内聊天有指挥官人格、记忆、8 工具 |
| R3 | 旧浮球插件不要了，替代它 | 融合版新 bundle 替代 `dsh-orb-quota`；旧包保留 tgz 可回滚 | 旧插件停用，新插件单装 |
| R4 | 能看各工作区会话（树形） | host 用 `workspaceRegistry.list` + `sessionController.list` + `sessionQuery.traceSession` 做快照；球内「会话」抽屉按 workspace 分组、按 parent 画树 | 各工作区会话可见，点开能进 |
| R5 | 权限：只能在注册项目里建会话 | `assistant_run` 项目册白名单；opt-in `tools.guard`；切工作区/恢复历史也校验 | 未登记路径派发被拒 |
| R6 | 指挥官工作区定制，只留调度/指挥 | `chief` preset：persona + personal-core + fs 读写（写/编辑**仅限指挥官工作区与记忆目录**）+ web + todo + plan；**永久不挂** Computer Use、code_agent、pwsh/shell | 指挥官会话看不到 GUI/执行类工具；能读、能改自己的笔记/记忆，不能改项目文件 |
| R7 | 建 profile，别把没用的插件漏进来 | P2 先 `chief` preset 软隔离；P3 再评估专用 profile（独立 DSH_HOME + CLI/Web） | 文档说明边界，不假隔离 |
| R8 | 先出规划给你看 | 本文档 | 你拍板后才动工 |

## 2. 侦察结论（决定方案的关键事实）

### 2.1 两边其实是同构的

personal-core 的「参谋长球」也不是自研聊天：`lib/chat/session.js` 是「一个持久 DSH 会话 + 一个 Electron 壳 + 一套工具」，preset=`standard`；orb 是同一架构的另一个实例，preset=`computer-use`，工作区 `$DSH_HOME/dsh_orb`。所以融合不是移植，是**二选一 + 合并差异**：留 orb 的壳与会话文件，把 preset 的工具面收成「指挥官」。

### 2.2 球的 preset 是硬编码白名单

- 建会话：`orb.ts:1105-1118` / `2613-2630`，`agentPreset:'computer-use'`；
- 历史：`history.ts:943-944` 只认 `undefined | computer-use`；
- 打开：`orb.ts:3111-3112` 同款；
- 权限：`services.ts:80-85` 只认 `computer-use | standard`。

⇒ P2 给球换 `chief` id，必须同步改这三处白名单，且旧历史会先空（你说不用管）。P2.0 先**不改 id**、只在现有 `computer-use` 行追加 personal-core 行，验证工具面/人格；P2.2 再改 `chief` 并逐项回归历史、打开、Access chip。若白名单回归失败，回退方案是保留 `computer-use` id 只改内容并重命名显示名（见 §6 风险表）。

### 2.3 派发已有两条路，推荐 `assistant_run`

- `assistant_run` 现状：`subagents.startActivation({provider:'spawn', cwd: project.path, prompt, delivery:'parent'})`（`run.js:195-203`），项目册持久化 `last_session_id`，续聊支持同树/跨会话恢复。
- `code_agent` 也能带 `cwd`（`code-agent.ts:289-294`），但它是「standard 会话 + 轮询 + notice 注入 + 无持久化」，语义是 GUI 助手拆活，不适合指挥官长周期派发。**P2 永久从指挥官工具面移除**，保留代码但不在默认 preset。
- **P2.0 必须先验证**：当前 desktop profile 是否装了 `dsh-subagent` + spawn provider；没有则 `assistant_run` 直接报错（`run.js:163-164`）。

### 2.4 profile 不是「工作区级插件开关」

- 桌面端写死 `$DSH_HOME/profiles/desktop`（`main.js:7612-7617`），单实例锁（`main.js:14451-14465`），CLI 拒绝普通命令操作 desktop（`args.ts:83-87`）。
- 专用 profile 只能 `dsh rescue --from-default-profile web --profile chief` + `dsh --profile chief web`，且必须独立 `$DSH_HOME`（同 home 两个宿主会争 session 存储单写者）；桌面 GUI 打不开它。
- 真正的一等公民是 **agent preset**（每会话插件子组合）、`ctx.tools.restrict`（agent 作用域）、`ctx.tools.guard`（只能拒不能藏）、`systemPrompt` 条件变量。
- 结论：P2 用 `chief` preset 收口；专用 profile 只作为 P3 的「物理隔离实验」，不作为默认。

### 2.5 会话浏览：不靠 session-tree 的 host API

- session-tree 1.9.0 只有客户端侧栏 UI + `tree_send`/`session_handoff` 两工具 + client Inspect provider，**没有 host 会话列表 service**，不能当 orb 的数据源。
- 最稳数据源：`workspaceRegistry.list()`（分组权威）→ `sessionQuery.filterSessions/traceSession`（血缘）→ `sessionController.list()`（标题/运行态行）→ `agents.get()`（live 状态）；冷会话要有 `header.cwd` 才进列表。
- `archived/pinned` 不在 SessionHeader，P2 不做；subagent 是否可续聊不能只从 header 判定，P2 只标「子会话」，不承诺可续。

### 2.6 设置页

personal-core 的 `personal-core` 分区已存在（`client.js:31-33/503-525`），orb 分区是 `orb`/order 25；两分区并存无冲突。融合后保留 personal-core 分区，浮球字段归 orb 分区；**不要**把浮球字段塞进 schemastery Config（已 materialize 的键改默认不生效）。

## 3. 目标架构

```
DSH 桌面主进程（单实例，profile=desktop）
├─ preset: chief（新增，主窗与球共用） ← 指挥官的「干净会话」
│    显示名「指挥官」；persona + personal-core(8 工具) + fs 读写 + web + todo + plan
│    fs 写/编辑仅限指挥官工作区/记忆目录；永久不放 Computer Use、code_agent、pwsh；旧 computer-use 历史不默认列出
├─ dsh-orb-quota（改造成 dsh-orb-assistant）
│    ├─ orb host：球/聊天/历史/设置/权限/额度/helper 生命周期
│    ├─ personal-core host：项目册/记忆/人设/assistant_* 工具（无 UI）
│    └─ 新增：会话快照 /.dsh-orb/staff/state、项目抽屉数据
└─ orb helper（唯一 Electron）：球 + 聊天面板 + 项目/会话抽屉
```

### 3.1 会话与派发

- 球聊天 = 指挥官前台，会话 cwd 仍 `$DSH_HOME/dsh_orb`（草稿纸），preset 改 `chief`。
- 项目派发 = `assistant_run`：在 `project.path` 起子会话；子会话完成回球；`assistant_continue` 续聊。
- `code_agent` **永久**从指挥官工具面移除，保留代码但不在默认 preset；未来也不作为「指挥官自己写脚本」的入口。
- `computer-use` **永久移除**：指挥官不直接操作 GUI，不「看屏幕」，不做点击/输入/截图操作；需要 GUI 操作时由被派发的项目子会话按自己的 preset 处理，不回流指挥官工具面。

### 3.2 会话浏览数据契约

```ts
// host 侧输出给 helper；P2 只读
type StaffSessionNode = {
  workspaceId: string | null   // null = Ungrouped
  projectId?: string           // personal-core 项目册按 path join，可缺
  sessionId: string
  title?: string               // 可能缺；不臆造
  status: 'running' | 'idle' | 'not-live'
  cwd?: string
  parentSessionId?: string
  origin?: 'subagent'
  agentPreset?: string
  updatedAt: number
  children: StaffSessionNode[]
}
```

- 分组：`workspaceRegistry.list()` 顺序；未覆盖的会话进 Ungrouped。
- 层级：`parentSessionId` 反推；或 `sessionQuery.traceSession`。
- 刷新：冷启动全量 + `session/event`/`session/projection` 增量；`updatedAt` 不因纯工具事件推进（如实显示）。
- 点开：`sessionController.resolveAgent(sessionId)`（orb 已有）；只读/续聊状态由按钮控制，不假装所有子会话都能续。

### 3.3 权限

| 层 | 做法 | 边界 |
|---|---|---|
| `assistant_run` | 只接受 `projects.json` 中 `status=active/paused` 的 `path`，且目录存在 | 指挥官派发路径强制 |
| `assistant_continue` | 只续项目册 `last_session_id` | 同上 |
| 切工作区/恢复历史 | orb `isOrbWorkspace` 改为项目册路径集合（P2.4） | 影响 orb 旧行为，需回归 |
| guard（opt-in） | `execution.agent.session.header.cwd` 不在指挥官工作区/项目册 → 拒绝派发工具 | 只能拒，不能隐藏；默认关 |
| 原生 | `session.create({workspaceId})` 会 attach 并复验 `header.cwd` | 只保证 Workspace 入口；显式 `cwd` 无白名单 |

### 3.4 「指挥官」工作模式与权限（回答你的两个问题）

**能不能单独做一个工作模式？能。**
DSH 里你看到的「极简 / 创新 / 一般」就是 **agent preset（工作模式）**：它决定该会话的插件子组合、工具集、系统提示、skills。新增一条 `@deepseek-ai/dsh-agent-preset` 行，`id: chief`、`name: 指挥官`，把 personal-core 的 8 个工具与人格变量放进 `config.plugins`，它就会出现在新会话的模式选择器里；其他模式不受影响。

**能不能在这个工作模式里动权限？部分能，要说清楚边界。**
- preset **不携带**沙箱/审批权限；权限是另一个维度 `permissionPresets`（`read-only` / `workspace-write` / `danger-full-access` + ask/never），按**会话**设置。
- 可以做到：创建 `chief` 会话时按配置写默认权限（建议 `workspace-write` + 询问；「极简」可映射 `read-only`），并在 orb 的 **Access chip** 里继续切换；这就是你说的「悬浮球界面上的权限选择」。
- 不能做到：让 preset 本身“强制”权限不可改——用户仍可通过 Access chip 改；要强制就用 opt-in `tools.guard`，但它只拦工具调用，不是沙箱。
- 结论：**工作模式 + 默认权限 + 球上 Access chip** 三层组合；preset 负责“看到什么工具”，permission 负责“能改什么”，guard 负责“派发路径白名单”。

### 3.5 「指挥官」能力边界（m03989 定案）

指挥官是**指挥调度岗**，不是项目执行者，也不是 GUI 操作员。它能读、能改**自己的**工作区/记忆，但不能碰项目文件：

| 允许 | 不允许 |
|---|---|
| 读任意可读文件/目录/搜索（read/list/grep/glob） | 写/改项目文件或其他工作区文件 |
| 写/编辑**仅限**指挥官工作区（默认 `D:\DSH助理`）与 personal-core 记忆目录（`$DSH_HOME/personal-core`） | 执行 shell/pwsh、跑构建/测试 |
| 看各工作区会话与树形关系 | 直接操作 GUI（Computer Use：点击/输入/截图/看屏幕） |
| 记笔记、写记忆、维护项目册/目标 | 直接用 `code_agent` 或 `tool-computer-use` |
| `assistant_run`/`assistant_continue` 派发/续聊项目子会话 | 在未登记路径起会话（guard 兜底） |
| web 读取、todo、plan、ask_user | 把「执行类」工具偷偷挂回指挥官工具面 |

实现上：
- `chief` 的 `plugins` = persona + personal-core + **fs 读写** + web + todo + plan；**不放** `tool-pwsh`、`tool-jobs`、`tool-code-agent`、`tool-computer-use`。
- fs 的 `write_file`/`edit_file`（以及同包的删除/移动等写类工具）必须过 `tools.guard`：
  - 目标路径 `realpath` 后，只允许落在 `assistant_workspace`（默认 `D:\DSH助理`）或 `$DSH_HOME/personal-core` 下；
  - 其余路径（`D:\Codes\DSH小插件`、任何登记项目、用户目录）一律拒绝，错误中文写明「指挥官只能修改自己的工作区/记忆文件」；
  - guard 的路径判断不能依赖 `cwd`，必须用绝对路径解析，防止会话切到项目目录后绕过。
- 默认权限 `workspace-write`，chief 会话 cwd 固定为指挥官工作区；沙箱是第二层，guard 是第一层；两层都保留。
- 读工具不受此路径限制（仍受沙箱读权限）；`assistant_remember`/笔记写入走 personal-core，不需要 fs 写权限。
- 子会话（项目执行者）按自己的 preset/权限改项目文件；指挥官只读回执、记笔记、继续派发，不直接改它们的工作区。

## 4. 分阶段

### P2.0 最小闭环 spike（0.5 天，先做，不破坏现网）

1. 在一份测试 bundle 里加 `chief` preset（personal-core + fs 读写 + web + todo + plan），装到 desktop，开新会话选 `chief`：确认 8 工具可见、人格段出现、`standard` 会话看不到；确认 `tool-pwsh`/`tool-code-agent`/`tool-computer-use` 不可见；确认 `write_file`/`edit_file` 能改 `D:\DSH助理`，改 `D:\Codes\DSH小插件` 被 guard 拒绝。
2. 验证 `dsh-subagent` + spawn provider：在 `D:\Codes\DSH小插件\plugin-mroute` 起一个 `assistant_run` 子会话并回执。
3. 先不改球 preset id：在现有 `computer-use` 行追加 personal-core 行，验证历史/打开/Access chip 不坏；再在 P2.2 改 `chief`。
4. 产出 `docs/10-p2.0-spike.md`；任一项失败，先修或降级，不进入 P2.1。

### P2.1 personal-core 去 UI 化（0.5 天）

- 删 `lib/ui/*`、`helper.cjs`、`lib/chat/*`、`assistant_ui` 的 Electron 启动；`assistant_ui` 改为「打开 orb 球/聚焦聊天」。
- 从 `dsh.client`/`package.json` 移除独立浮窗依赖；保留 8 工具、项目册、记忆、人设变量。
- 验收：停用 personal-core UI 后不再出现第二个球/托盘；8 工具仍全局可用。

### P2.2 指挥官工作模式 + 球融合（1 天）

- 在 `plugin-orb-quota/packages/bundle/cordis.patch.yml` 新增 `preset-chief`（`id: chief`，`name: 指挥官`）：
  - `plugins` = persona（引用 personal-core 变量）+ personal-core 8 工具 + **fs 读写** + web + todo + plan；
  - **永久不放** `tool-computer-use` / `tool-code-agent` / `tool-pwsh` / `tool-jobs`；fs 写/编辑保留，但只允许指挥官工作区/记忆目录（guard）。
  - guard 规则：`write_file`/`edit_file` 等写类工具，绝对路径必须落在 `assistant_workspace` 或 `$DSH_HOME/personal-core` 下；其余拒绝。
- 球会话改用 `chief`：
  - `BALL_PRESET`/建会话处从 `computer-use` 改 `chief`；
  - 同步改三处白名单：`history.ts:943-944`、`orb.ts:3111-3112`、`services.ts:80-85`；
  - 旧 `computer-use` 球会话不再进默认历史；需要时 P2.3 加「旧会话」只读分桶。
- 权限：
  - 创建 `chief` 会话时按配置写默认 `permissionPresets`（默认 `workspace-write` + ask；可在设置里改）；
  - 保留 orb 球上的 Access chip（read-only/workspace-write/danger-full-access），运行时可切；
  - 设置页加「指挥官默认权限」字段，不塞进 preset 本身。
- 验收：球内 8 工具可用；新历史正常；Access chip 正常；主窗选「指挥官」模式工具面干净；`standard` 会话不出现 `assistant_*`。

### P2.3 会话浏览器（1 天）

- host 新增 `staffSessionsSnapshot()`（workspace 分组 + parent 树 + title/status/cwd）；`GET /.dsh-orb/staff/state` 只读。
- helper 球面板加「会话」抽屉；复用 orb history 渲染；点击 `resolveAgent` 打开。
- 验收：各工作区会话出现在正确分组；子会话挂在父下；点开可看；无数据不伪造。

### P2.3a 语音输入（新增，m04151，0.5–1 天）

目标：在指挥官浮球上放一个圆形麦克风按钮，用微信桌面版做 ASR，不自己接语音模型。

**状态（2026-12-07）**：底层注入器 spike 已完成——`lib/voice/injector.ps1` + `lib/voice/injector.js` + `lib/ui/voice-gesture.js`，`npm run selfcheck` 99/99，真机 `GetAsyncKeyState` 证明 Ctrl+Win 按下/释放、不卡键（22/22）。**UI 圆钮尚未接**，按计划等 P2.2 球融合后接上；微信端到端（合成键是否被微信接受、转写是否落 contenteditable）仍需人工说话验证。

- 交互：
  - 64px 球体右下角叠一个 26px 圆形麦克风徽标（`-webkit-app-region: no-drag`）；点它开始/停止，点球体其他区域仍开关主窗。
  - 点按模式：第一次点击 → 聚焦聊天输入框并开始；再点同一按钮或按 `Space` → 停止。录音中 `Space` 必须 `preventDefault`，不能往输入框里打空格。
  - 按住模式：**右 Ctrl** 按住说话，松开停止；右 Alt 作为同义手势（可在设置里只留一个）。只在浮球/聊天窗有焦点时监听，不做全局键盘钩子；点球会聚焦，所以「点球→按住右 Ctrl」可用。
  - 防误触：右 Ctrl/Alt 按下后 120ms 内若出现其他按键，取消本次录音；录音中按 Esc 也停止。
- 微信映射（不改微信、不装输入法）：
  - 本地手势**不发送**右 Ctrl/Alt；helper 调常驻注入器，合成标准 `Ctrl+Win` 的 **down/up**（扫描码 `SendInput`，与 wetype-voice 同路），微信收到的是它自己的全局快捷键。
  - 微信 4.2.0.53 的语音输入是「按住 Ctrl+Win 说话」；因此点按模式也实现为：start 时按下 Ctrl+Win 并保持，stop 时释放。若微信版本支持切换模式，再作优化。
  - 注入器单例、串行、崩溃/窗口关闭时 `finally` 释放按键，避免 Win 键卡住。
- 转写落点：
  - 只投到指挥官聊天输入框（先 focus，再 start）；不承诺往其他应用输入。
  - 若 Electron contenteditable 收不到微信合成文本：降级为 stop 后读剪贴板并回填 + 提示「已从剪贴板取回」；再不行退回「聊天页内麦克风 + 手动粘贴」，不阻塞主线。
- 前置/错误：微信未运行、注入器启动失败、无焦点、微信快捷键被改，都给中文可读错误；不记录音频/转写内容到日志。
- 验收：点按 start/stop、右 Ctrl 按住/松开、Space 停止、Esc 停止、微信未运行报错、按键不卡住、聊天框收到文字（或明确降级提示）。

### P2.4 权限收口（0.5 天）

- `isOrbWorkspace` 改项目册白名单；切工作区/恢复历史加校验；`assistant_run` 已有 cwd=project.path，补路径存在/在册校验。
- opt-in guard：默认关，配置开；错误中文。
- 验收：未登记路径派发被拒；已登记项目通过；普通球聊天不受影响。

### P2.5 换装与回归（1 天）

- 单 bundle 打包（ASCII 路径 tgz；bundle 内 `npm.cmd install` 自帶 node_modules；避免中文路径 install_bundle）。
- 先禁用旧 `dsh-orb-quota` 与 personal-core UI，再装融合版；保留旧 tgz 回滚。
- 冒烟 10 项：单球/聊天/历史/权限/额度/设置/派发/续聊/记忆/更新。
- 验收：`plugin_manager` 只有融合版 active；全机单球；回滚步骤文档化。

## 5. 总验收清单

1. 全机只有一个指挥官球；旧 orb 球与 personal-core 球都不再启动。
2. 球点击打开指挥官聊天；系统提示有「你是谁/立场/关系/已确认记忆」。
3. 球会话 preset id 为 `chief`（指挥官），工具面=读+调度+受限写；写/编辑只落在指挥官工作区/记忆目录，项目文件拒改；全机不出现 Computer Use/code_agent/pwsh 执行入口。
4. 项目册/目标/记忆工具可用；`assistant_run` 在项目目录派发，完成回球；`assistant_continue` 能续。
5. 「会话」抽屉按 workspace 分组、按 parent 树形；点击能打开；无标题不伪造。
6. 未登记路径派发被拒，错误可读；opt-in guard 生效。
7. 设置页「指挥官」分区可读写；无 namespace 错误。
8. 单测（orb 原有 + personal-core 回归）全绿；tgz 安装；重启后仍单球。
9. 旧包/tgz 可回滚；文档含回滚步骤。
10. 球上圆形麦克风可用：点按/右 Ctrl 按住/Space 停止；微信未运行时中文报错；不卡 Win/Ctrl 键。

## 6. 风险

| 风险 | 等级 | 缓解 |
|---|---|---|
| preset 子作用域内 personal-core 的 tools/variables 不兼容 | 高 | P2.0 第一 spike；失败则退回根注册 + guard（工具仍全局可见，功能先通） |
| 改 `chief`/三处白名单导致球历史/权限/Access chip 回归 | 中 | P2.0 先不改 id 只追加行；P2.2 改 id 后逐项回归；失败回退保留 `computer-use` id 只改内容 |
| `assistant_run` 依赖 spawn provider 未装 | 中 | P2.0 先验；失败降级 `code_agent{cwd}` 或装 provider |
| 0.2.1 基座技术债 | 中 | P3 按 `docs/11-quota-delta-port-list.md` 重放 quota 后升 0.3.2；触发条件=要 mesh/桌面视觉 |
| 专用 profile 共享 sessions/锁 | 中 | P2 不做；P3 用独立 DSH_HOME + CLI/Web 实验 |
| 中文路径 install_bundle 损坏 | 中 | tgz/临时目录纯 ASCII；bundle 内 npm.cmd install |
| 双球/双 helper 残留 | 中 | 先禁用旧插件；验收 `floating-session.json`/进程表 |
| 工具 schema 禁 type 数组、注册静默失败 | 中 | 启动自检 `ctx.tools.get('assistant_run')`；失败落盘 |
| 默认权限 `danger-full-access` | 高 | 首次写 `workspace-write` 默认；设置页明示 |

## 7. 用户已拍板 / 剩余默认

已定：
1. **基座**：P2 用 `0.2.1-quota.1`，0.3.2 留 P3。
2. **工作模式**：新建独立 `chief`「指挥官」preset；球会话改用它；旧球聊天记录不强制保留（需要时加只读分桶）。
3. **profile**：P2 不建专用 profile；用 `chief` preset + 工具白名单 + guard。
4. **权限**：保留 orb 的 Access chip；`chief` 会话按配置写默认权限（建议 `workspace-write` + ask）；项目册白名单 + opt-in guard。
5. **能力边界（m03989 / m04108）**：指挥官只指挥调度；**永久移除 Computer Use**，不放 pwsh/shell、`code_agent`；允许读、**写/编辑自己的工作区与记忆文件**（`write_file`/`edit_file` 保留，路径 guard 只放行指挥官工作区/记忆目录）、维护项目册/目标、派发与续聊；项目文件只读不改。

仍按默认、你可随时改：
- **旧聊天记录**：默认只列新 `chief` 历史；P2.3 可加「旧会话（只读）」分桶。
- **默认权限**：`workspace-write` + ask；你可在球上 Access chip 切 `read-only`/`danger-full-access`。

## 8. 下一步（你确认后）

先做 **P2.0 spike**（不改现网）：验证 preset 子作用域、`assistant_run` spawn、球内追加工具三项；出 `docs/10-p2.0-spike.md`。三项任一失败，先修/降级，不进入 P2.1。
