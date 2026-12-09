# 08 · profile 机制与会话浏览侦察（供 P2「参谋长融合 orb」规划）

> 状态：**只读侦察报告**。未修改任何配置 / 插件 / profile，未安装插件，未重启宿主。
> 侦察时间：2026-12-07
> 侦察对象：本机 desktop profile（DSH `0.2.2-rc.5`，`D:\DSHarness` Electron 44.7.0）
> 方法：`D:\DSHarness\resources\app.asar` 内源码 + 运行时文档（`docs/subsystems/*.md`）用 read / Electron-as-node 只读助手读取；`~/.dsh` 与工作区源码用常规只读读取。
> 读者：lead（P2 规划）

---

## 1. 结论（TL;DR）

| # | 问题 | 结论 |
|---|---|---|
| A1 | profile 是什么 | profile = `$DSH_HOME/profiles/<name>/` 下一个**具名插件组合**：`package.json.dsh.profile.bundles`（有序 bundle 层）+ 本目录 `cordis.patch.yml`（用户层）+ `node_modules`。启动时再叠 `$DSH_HOME/cordis.patch.yml`（home 层，优先级更高）与 `--patch` 覆盖。桌面端**硬编码 `profiles/desktop`**，GUI 无 profile 选择器。 |
| A2 | 能否做专用 profile / 有无按会话或工作区的可见性开关 | 能做**专用 profile，但只能由 CLI/Web 起**（`dsh --profile <name> web`），桌面 GUI 不能按 profile 启动；一个 `DSH_HOME` 只有一个 desktop profile，且桌面进程单实例。**没有 workspace 级插件开关**；真正的一等公民是 **agent preset**（决定该会话的插件子组合 = 工具/提示），另有 `ctx.tools.restrict`（agent 作用域内收窄工具集）、`ctx.tools.guard`（只能拒、不能隐藏）、`systemPrompt` 条件注入（personal-core 现在用的就是这条）。 |
| A3 | 参谋长工作区隐藏无关插件/工具 | 推荐 **B：自定义 `chief` preset 收口 personal-core + 必要工具**，外加 cwd 白名单 guard 兜底；**A：独立 profile/CLI 实例**只在用户要"整个参谋长实例"物理隔离时才值得；**C：仅 guard** 达不到"隐藏"目的，只作补强。三条方案的代价/风险见 §4。 |
| B4 | session-tree 1.9.0 暴露什么 | 它是**客户端侧栏 UI + 两个 Host 工具**（`tree_send`/`session_handoff`）+ 一个只在客户端存在的 Inspect provider（`SessionTree.snapshot`）。**没有 Host 侧"按工作区列会话"的 service/remote API**，不能直接被 orb 当数据源；可复用的是它的数据取用方式（`remote.session.list` + projections）与交互模型。 |
| B5 | 最稳的按工作区列会话数据源 | host 侧组合：`ctx.workspaceRegistry.list()`（工作区分组/顺序/成员权威）→ `ctx.sessionQuery.filterSessions([{kind:'id',values:[...]}])` 或 `ctx.sessionController.list()`（浏览器形状行）→ `ctx.sessionProjections`（标题）→ `ctx.agents.get/list`（live 运行态）。**"只允许在注册项目目录新建会话"的原生校验只存在于 `create({workspaceId})` 分支**（gateway 取 workspace.path 并在 attach 时复验 header.cwd）；显式 `cwd` 分支无白名单，必须插件自研。 |
| B6 | orb 会话浏览器数据契约 | 建议以 `workspace` 分组、`sessionId` 为键、`title/status/updatedAt/parent/children` 为主字段（§7 给了 TS 接口与逐字段来源）。**拿不到/不稳的**：标题可能缺失（无 title 折叠）、`children` 需自行按 parent 反推、`archived/pinned` 不在 SessionHeader（属于 workspace-controller 视图态）、`project`（参谋长项目册）与 DSH workspace 不是同一实体、subagent 是否"可续聊"无法只从 header 判定。 |

**对 P2 最要紧的一条**：`07-orb-fusion-recon.md` 已查明 orb 的**历史列表与打开校验写死 `agentPreset === 'computer-use'`**（`history.ts:943-944`、`orb.ts:3111-3112`）。因此"给球换一个新 preset"会直接打断球的历史与打开；若走 preset 路线，**更稳的是把 personal-core 工具行挂进现有 `computer-use` preset**（球 preset id 不变），而把独立 `chief` preset 留给主窗/独立浮窗会话。详见 §4.2 与 §8。

---

## 2. A1：profile 机制到底是什么

### 2.1 组成与层序

- profile 是"**命名组合**"而非独立安装：`$DSH_HOME/profiles/<name>/` 下有 `package.json`（`dsh.profile.bundles` 数组，决定 bundle 层顺序）、`cordis.patch.yml`（profile 自己的用户层）、`cordis.yml`（根条目，**恒为空 entry list**，启动时重写）、`node_modules`（插件）。
  证据：`...\@deepseek-ai\dsh\docs\architecture.md:15-27`；`...\dsh\src\profile-boot.ts:80-88`；`~/.dsh/profiles/desktop/{package.json,cordis.patch.yml,cordis.yml}` 实存（`cordis.patch.yml` 25,564 B；`cordis.yml` 223 B）。
- 层序（低 → 高）：**各 bundle 自带 patch 层（按 bundles 顺序）→ profile 的 `cordis.patch.yml` → `$DSH_HOME/cordis.patch.yml`（home 层）→ `--patch` 文件覆盖 → telemetry**。
  证据：`profile-boot.ts:1-5`（头注释）、`:67-75`（`homePatchPath() = join(resolveDshHome(), PROFILE_PATCH_FILENAME)`，注释原文 "applied over every profile's own layer"）；`architecture.md:17-25`。
- 首次创建：`dsh rescue --from-default-profile <shipped>` 用内置模板初始化（只复制模板 bundles 列表；staging 目录换入、删旧目录、shipped 名保留）。证据：`profile-boot.ts:90-113`；`args.ts:92-99` 示例 `dsh rescue --from-default-profile web`。
- profile 名即目录名；`args.ts:168` 的 `--profile <name>` 描述就是 "the profile under $DSH_HOME/profiles to boot"。CLI 也支持位置参数别名：`dsh <name>` ≡ `dsh --profile <name>`（`args.ts:9-14, 206-208`）。

### 2.2 启动途径（CLI / 桌面）

| 途径 | 行为 | 证据 |
|---|---|---|
| `dsh <name> [app-args]` / `dsh --profile <name> [app-args]` | 启动该 profile 的 app（`--no-open/--host/--port` 等 app-args 透传） | `args.ts:9-14, 146, 168, 206-208` |
| `dsh plugin --profile <name> add …` | 在 profile 目录里代跑 pnpm（初始化首次使用） | `args.ts:187-202` |
| `dsh rescue --from-default-profile <template>` | 用模板重置自定义 profile | `args.ts:169`；`profile-boot.ts:90-113` |
| `dsh --patch ./extra.yml` | 额外 patch 覆盖层 | `args.ts:170`；`profile-boot.ts:1-5` |
| `dsh --dump-config[-schema|-default-config]` | 只打印组合树/ schema，不挂载 | `args.ts:171-173, 125-135` |
| 桌面端"打开" | 只启动 **desktop** profile：`profiles/desktop` 硬编码 | `main.js:7612-7617`；`dsh-desktop-host/lib/index.js:350-380` |

桌面端链路的准确形状（这是 A2 的关键）：

1. Electron 主进程解析 home：`resolveDshHome(configured, env)`，优先级 **显式配置 > `$DSH_HOME` > `~/.dsh`**（`main.js:7591-7603`）。
2. `resolveDesktopPaths(dshHome)` 返回 `{ profile: join(dshHome,"profiles","desktop"), lock: …/desktop/lock }`——**profile 名写死 `desktop`**（`main.js:7612-7617`）。
3. 主进程 spawn Desktop Host child，argv 传 `runtimeDir`、`projectDir`、`primaryRuntime`、pnpm/node（`main.js:11778-11802`，`cwd=projectDir`）。
4. Desktop Host 取 `projectDir = process.argv[3]` → `loadProfileDirectory("dsh", projectDir, installAnchor)` → `runProfile({ profile:"desktop", …, patchFiles:[], args:["--no-open","--host","127.0.0.1","--port","0"] })`（`dsh-desktop-host/lib/index.js:350-380`）。这里的 `"desktop"` 只是标签，真正的 profile 目录由 Electron 传的 `projectDir` 决定；而 Electron 只传 `$DSH_HOME/profiles/desktop`。
5. 桌面进程**单实例**：`requestSingleInstanceLock()` 失败即 `quit()`（`main.js:14451-14465`）。所以即使给第二个进程换 `$DSH_HOME`，也无法起第二个桌面实例（锁按应用 userData，不按 DSH_HOME）。
6. 保留名约束：CLI 明确拒绝普通命令操作 desktop profile（"profile 'desktop' is managed exclusively by the Electron application"，`args.ts:83-87`）；只有 Desktop 自带的 CLI 载具用 `manageDesktopProfile:true`（`dsh-desktop-host/lib/cli.js:57-78`）。

**环境变量面**：boot 只认 `$DSH_HOME`（`main.js:7591-7603`、`profile-boot.ts:67-75`）。工具会话里能看到 `DSH_PROFILE=desktop` 等变量，但它是运行时给工具/子进程的展示上下文；在 `dsh` 包内 grep `DSH_PROFILE` **零命中**，不是 boot 开关（证据：本次 grep 结果 `FILES 0`）。要换 profile，唯一受支持的显式开关是 CLI 的 `--profile`。

### 2.3 本机 profile 实况

- `~/.dsh/profiles/` 共 12 个目录：`acp / desktop / headless / rescue / rsitest1 / rsitest2 / rsitest_g1 / rsitest_g2 / rsitest_wr / sdk / sdk-minimal / web`；`profiles/README.md` 明确 **desktop 是唯一活跃 profile**，其余均为停用的测试/模板残留（该 README 记的"22 个插件条目"是 2026-11-28 的旧快照，当前 `package.json` 已 33 条）。
- desktop profile 的 `package.json` 声明 **33 条 bundle**，含本轮相关：`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`@local/dsh-personal-core`（link 到 `D:/Codes/DSH小插件/plugin-personal-core`）、`@orphiczhou/dsh-session-tree`（link 到 `D:/Codes/dsh-tree-harness/packages/dsh-session-tree`）、`dsh-orb-quota`、`dsh-quota-multi`、`tree-engine`、`orch-keeper`、`mroute`、`lan-status` 等。
- 同一 home 只允许一个 desktop profile：CLI 保留（`args.ts:83-87`）+ 单实例锁（`main.js:14459`）+ 路径硬编码（`main.js:7614`）三重约束。
- 推论：**桌面端 GUI 不支持按 profile 启动，也不能"整机多 profile 并存"**；换 profile = 换 `$DSH_HOME`（整套 home 换掉）后重启桌面，或改用 CLI/Web 起别的 profile。这是"整机一个 profile"的准确含义。

---

## 3. A2：专用 profile 与可见性开关

### 3.1 专用 profile 可行，但形态受限

可行路径（文档给出的标准做法）：

```text
dsh rescue --from-default-profile web --profile chief      # 用 web 模板初始化
# 编辑 $DSH_HOME/profiles/chief/package.json 的 dsh.profile.bundles：
#   只留 base + web-app + 需要的插件（personal-core / session-tree / orb?）
dsh --profile chief web --host 127.0.0.1 --port 3744
```

- `web` 模板本身只有 2 条 bundle：`@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app`（`~/.dsh/profiles/web/package.json`），适合作为最小底。
- 代价：**第二个宿主进程**。若沿用同一个 `$DSH_HOME`，两个宿主会共享同一 session 存储/凭据/配置（且 session 存储有单写者语义，见 `persistence.md`），**不可接受**；必须给第二个宿主独立的 `$DSH_HOME`，再把凭据、skills、需要的插件复制过去。
- 桌面端不能开这个 profile；只能用 `dsh web` 起浏览器前端，或者 `dsh --profile chief --no-open …` 让别的入口连。

### 3.2 有没有 per-session / per-workspace 的可见性开关

**没有 workspace 级插件/工具开关**。`dsh-workspace` 的职责只有"会话分组与成员校验"：Workspace 是 `{id, path, title, sessionIds}`，成员资格按 `SessionHeader.cwd` 校验，不承载任何插件配置（`...\docs\subsystems\workspace.md:120-126`）。`ctx.workspaceRegistry` 也不暴露工具/插件过滤。

可用的机制按"能否真正改变工具面"排序：

| 机制 | 粒度 | 能做什么 | 不能做什么 | 证据 |
|---|---|---|---|---|
| **agent preset**（`@deepseek-ai/dsh-agent-preset`） | **每会话**（写在 `SessionHeader.agentPreset`，会话内固定） | 决定该会话的 plugin 子组合 = 工具集 + 提示段 + skills；可新增/覆盖；GUI 新会话有选择器 | 不是安全沙箱；不能按 workspace 自动选；不改已启动会话的组成 | `...\dsh-agent-preset-registry\README.md:48,56,60,99`；`persistence.md:181-187`；`slots.md:205`（`conversation.hero.agentPreset`） |
| `ctx.tools.restrict(filter)` | **调用方 agent 作用域** | 让当前 agent 作用域内"全局工具"不可见/不可用；多次取交集；作用域内注册仍可见 | 作用域一过就失效；不能按 workspace 自动施加 | `...\docs\subsystems\tools.md:664-671` |
| `ctx.tools.guard(guard)` | 进程级、每次调用前 | 在工具体执行前**拒绝**（可读 `execution.agent`、参数、session header），失败即 deny | **只能减不能加，不能隐藏工具**；工具仍出现在模型工具表里 | `tools.md:326-339, 458, 469-479, 737-742`；`persistence.md:157-158`（cwd） |
| `ctx.systemPrompt.variable/section` | 每会话（按上下文条件） | 变量返回 `''` 时引用它的 section 变空被丢弃（personal-core 现在就是这么做到"只在参谋长会话注入人格"） | 只影响提示文本，不影响工具面 | `plugin-personal-core/index.js:107-150` |
| `permissionPresets` | 每会话 | 沙箱模式 + 审批策略（`workspace-write/ask`、`danger-full-access/never`） | **不是**插件/工具可见性开关 | `...\docs\subsystems\permission-presets.md`（本次已读；preset = sandbox + approval） |
| profile bundles | 整机/整 home | 决定整个宿主加载哪些插件 | 不能按会话/工作区分 | `architecture.md:15-27`；本机 33 bundles |

**preset 的声明方式**（新增自定义组合唯一受支持路径）：bundle 的 patch 里 `insert` 一条 `@deepseek-ai/dsh-agent-preset` 行，`config.id` 为 preset 标识，`config.plugins` 是该会话要加载的子插件列表。官方 `standard` preset 就是这种形状（`...\dsh-web-app\presets\standard.patch.yml:1-30`，注释原文："Edits saved from the Web editor override this row's `config.plugins` by id from the profile patch"）：

```yaml
- insert:
    - id: preset-standard
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: standard
        order: 1
        plugins:
          - id: persona
            name: '@deepseek-ai/dsh-persona'
            ...
```

补充事实（规划时要用）：
- `SessionHeader.agentPreset` 是持久的，原因写在注释里："the preset decides the session's tools and prompt: a resume that restored a different composition would replay history the model can no longer act on"（`persistence.md:181-187`）。
- GUI 新会话的 preset 选择器 slot 是 `conversation.hero.agentPreset`（`slots.md:200-206`）；会话列表侧栏不显示 preset。
- 子代理/派发工具有 `PresetSelectionConfig { agentPreset?, allowedAgentPresets? }`，可限制"子会话能选哪些 preset"（`config-catalog.md:4611-4617`；`m00230` 块内已核）。
- preset 定义"新增/覆盖 = bundle patch + plugin_manager 安装；Creator mode 可写这种 bundle"（`dsh-agent-preset-registry/README.md:48`）。**preset 不是安全边界**（同 README:99：用户 override 会整替 child list，不做合并）。

---

## 4. A3：三种落地方案（含代价与风险）

### 4.1 方案 A：专用 profile / 独立宿主实例

**做法**：`rescue --from-default-profile web` 建 `chief` profile，bundles 只留 `dsh-base` + `dsh-web-app` + `personal-core` + `session-tree`（orb 是否进另说），独立 `$DSH_HOME`（或共享但只读？——不可行，session 存储单写者），用 `dsh web --port 374x` 起，浏览器/其他入口连。

- 收益：**真正的物理隔离**——无关插件根本不加载，工具面天然干净；人格/工具在整机层面就只属于参谋长实例。
- 代价：第二个宿主进程 + 第二份 home（凭据、skills、插件、MCP 配置都要同步/维护）；两套 session 存储互不相通（参谋长会话不在主窗侧栏）；桌面 GUI 无法打开它（只能浏览器）；orb 浮球若也要接，等于第二个 orb helper（双球/双托盘风险，07 §5 已列）。
- 风险：home 分叉后的配置漂移、凭据复制面扩大、quota/mroute 等状态不同步；用户实际日常入口是桌面端，很可能"看不到参谋长"。
- 适用：用户明确要"参谋长是独立的一个 DSH"，且能接受另开浏览器/入口。

### 4.2 方案 B（推荐）：`chief` preset 收口 + 把工具挂进球现有 preset

**做法**（两个子动作，可分开做）：

1. **主窗/独立浮窗**：新增 `chief` preset（bundle patch 一条 `@deepseek-ai/dsh-agent-preset` 行，`config.id:'chief'`），`config.plugins` 里放 **personal-core 行 + 参谋长真正需要的工具行**（如 `tool-fs`、`tool-pwsh`、`tool-web`、`tool-todo`、`tool-subagent`/`personal-core` 的派发工具等，按最小够用裁剪）。personal-core 从 desktop bundle 的**根 insert 移到 preset 的 plugins 里**（同一 bundle 的 patch 可同时提供两条声明），这样它的 8 个工具与 3 个提示变量只在 `chief` 会话可见。
2. **orb 球**：**保留 `computer-use` preset id 不变**，只把 personal-core 行（及其依赖工具）追加进 `computer-use` preset 的 `config.plugins`。这样球的历史白名单（`history.ts:943-944`、`orb.ts:3111-3112`）不用改，`assistant_*` 工具直接进球的工具面。07 报告 Q1 的结论"融合=orb 壳 + personal-core 内核"正好落在这里。
3. **personal-core 的聊天/球建会话处改 preset id**：`plugin-personal-core/lib/chat/session.js:17` 的 `AGENT_PRESET='standard'` 改成 `chief`（或让调用方传入）；orb 的 `createSession` 不改（继续 `computer-use`）。
4. **cwd 白名单兜底**：在 personal-core（或独立小插件）里注册 `ctx.tools.guard`，当 `execution.agent.session.header.cwd` 不在参谋长项目册/注册项目路径集合内时拒绝 `assistant_run`/`assistant_continue` 等派发工具；`assistant_run` 本身强制 `cwd = project.path` 已是现状（`lib/tools/run.js:195-203`，07 Q2 已核）。
5. **GUI 普通会话不受影响**：desktop 默认 preset 仍是 `standard`；用户要参谋长功能时在新会话选择器里选「参谋长」；或由浮窗/球自动建。

- 收益：零第二进程；插件仍在但**工具面按会话收口**；球历史零改动（若走 4.2-2）；可以渐进（先挂球 preset，再收主窗）。
- 代价：需要一次 bundle patch + 一次重载/重启；personal-core 的注册位置要从根行挪到 preset 行（同一代码，不同声明）；要做 preset 组成的最小工具清单（漏一个工具就是"参谋长忽然不会用"的静默降级）；`assistant_ui` 的 Electron 窗口/浮窗逻辑与 preset 的关系要理清（UI 进程不是 agent 会话，注册在根或 preset 均可，但工具依赖的 service 需可用）。
- 风险：**preset 不是安全沙箱**——`chief` 之外的会话若被手工选成 chief，照样拿到全部工具；"按 workspace 自动选 preset"没有原生机制，靠创建方自觉；已存在的会话 header 里记的是旧 preset，不会追溯变更（恢复时按当前定义重挂，但 preset id 不变）。personal-core 的 `systemPrompt` 变量在 preset 作用域注册是否与本 build 的变量解析兼容，**本次只读侦察未实测**（风险项，需一次最小验证）。

### 4.3 方案 C：保持全局注册 + 条件 guard / 条件提示

**做法**：personal-core 仍在根 insert；加 `tools.guard`，按 `execution.agent.session.header.cwd`（或 `agentPreset`）决定是否放行 `assistant_*`；人格注入沿用现有 `systemPrompt` 条件变量。

- 收益：改动最小（一个 guard 插件段），不动 bundle 结构，不动 orb。
- 代价/缺陷：**工具仍出现在所有会话的工具表里**（模型看得到、调用被拒），达不到"隐藏无关插件/工具"的目标；对"隐藏**别的插件**的工具"完全无能为力（guard 只能拒自己或别人的调用，不能让工具消失）。
- 适用：只作 B 的**补强**（防绕过/防误用），不单独作为方案。

### 4.4 方案对比

| 维度 | A 专用 profile/独立实例 | B preset 收口（推荐） | C 全局 + guard |
|---|---|---|---|
| 是否真正隐藏无关插件 | ✅ 物理不加载 | ⚠️ 仅隐藏"该会话的插件子组合"；profile 根上仍加载（但会话工具面干净） | ❌ 只拒调用，不隐藏 |
| 桌面端可用 | ❌ 只能 CLI/Web | ✅ | ✅ |
| 改动量 | 大（新 home + 运维） | 中（patch + 迁移注册位置 + 工具清单） | 小 |
| 会话/数据连续性 | ❌ 两套存储 | ✅ 同一 home | ✅ |
| orb 融合冲突 | 双 helper 风险 | 低（复用 computer-use preset） | 低 |
| 主要风险 | 配置漂移、入口割裂 | preset 组成漏项、非沙箱、需实测变量作用域 | 目标不达成 |

---

## 5. B4：`@orphiczhou/dsh-session-tree` 1.9.0 暴露什么

**安装事实**：`~/.dsh/profiles/desktop/node_modules/@orphiczhou/dsh-session-tree` 是 link，真身 `D:\Codes\dsh-tree-harness\packages\dsh-session-tree`，`package.json` version **1.9.0**（MIT）；已列入 desktop profile 的 `dsh.profile.bundles`（33 条之一）。

**它提供的三样东西**：

1. **客户端侧栏 UI**：把左栏换成"会话 + 嵌套子代理后代"的树，可展开任意深度、点击打开、`↗` 在右栏开子代理聊天；提供排序（最近更新/标题）、工作区顺序（最近活动/Host 顺序）、隐藏工作区、归档过滤、pin/rename/fork/archive/unarchive 等（README:9, 147-181）。
2. **两个 Host 工具**：`tree_send`（只允许在调用者自己的会话树内投递，跨树拒绝，投递地址由 Host 解析）与 `session_handoff`（同层交接到新会话，继承 workspace、Agent preset、permission preset、模型与思考等级）（README:94-95；`index.js` 头注释）。
3. **一个只读 Inspect provider `SessionTree.snapshot`**：报告侧栏实际渲染的行序/层级/几何/样式，用于 agent 读屏（README:97, 337）。它属于 **client runner**，不是每个组合都有（`ctx.inject(['cordisInspect'], …)` optional）。

**关键否定**：**没有 Host 侧会话列表 service，也没有对外的 remote 方法**。插件 Host 半只注册两个工具（README:336；`index.js` 头注释："The Host side registers two tools"）；树的取数在客户端，用 `remote.session.list({})` 拿到 `res.value.items`（`client.js:4050-4060`），标题取 `it.projections.values.title`，工作区分组/顺序是客户端视图状态（localStorage `session-tree:workspaceOrder` / `hiddenWorkspaces`，README:169-177）。因此：

- ❌ 不能从 orb 的 Host 半 `ctx.get('sessionTree')` 之类的服务拿树（不存在）。
- ❌ 不能把它的 remote API 当公共契约（客户端内部实现）。
- ✅ 可以复用它的**数据取用路径**（`remote.session.list` + projections）与树构建逻辑（parent → children、workspace 分组、冷会话处理）作为 orb 浏览器的参考实现；它的侧栏组件是 web client 插件，orb helper 是独立 Electron 页面，组件不可直接跨进程复用，只能借鉴形状。

**它的取数细节（值得抄）**：`remote.session.list` 返回的行自带 `sessionId`、`updatedAt`、`formatStatus`、`running`、`blank`、`parent/cwd/origin`（若有）与 `projections.values.title`；冷会话只有在 `header.cwd` 存在时才出现在列表里（`dsh-api-session-controller/lib/types/list.js:105-173`，本次已核）。这解释了为什么 session-tree 能画出工作区分组与子代理层级：组来自 workspace 模型，层级来自 `parentSession`。

---

## 6. B5：宿主 API 与"按工作区列会话"的最稳数据源

### 6.1 候选面

| 数据源 | 内容 | 优点 | 限制 |
|---|---|---|---|
| `ctx.sessionController.list()`（`@Remote('list')`） | 浏览器形状的行：sessionId、updatedAt、running、blank、parent/cwd/origin、projections（含 title） | 一次拿全、与侧栏同源、含冷会话（需 cwd）与实时 running | 偏"视图"，不是完整血缘；archived/pinned 不在此 |
| `ctx.sessionQuery` | `listSessions()` → `SessionRecord{header, live, persisted, formatStatus}`；`filterSessions(filters)` 支持 `id/cwd/created-at/parent/availability`；`searchSessions`；**`traceSession(sessionId)` 返回祖先 + 递归后代树** | 全量逻辑语料、可过滤、可拿血缘、冷热统一 | 不含标题/运行态（标题要 projections，运行态要 agents） |
| `ctx.workspaceRegistry` | `list()` 有序、`get`、`resolveByPath`、`create`、`attachSession`、`detachSession`、`status()` | 分组的**权威**（成员是 `sessionIds`，不是 cwd 推导）；创建时校验目录存在 | 不含会话行数据；顺序含手动重排 |
| `ctx.sessionProjections` | `snapshot(session, keys)` / 缓存快照 → `values.title` | 标题的唯一正规来源 | 冷缓存可能缺失；无标题时为空 |
| `ctx.agents` | `list()` / `get(id)`、`status: 'idle'|'running'` | 唯一可信的运行态 | 只含 live 会话，重启后空 |
| session-tree | 侧栏 UI + 2 工具 + inspect | 交互参考 | 无 Host 数据 API |

源码/文档证据：
- `SessionRecord` / 过滤器 / 血缘：`...\docs\subsystems\session-query.md:20-29, 113-147, 226-249`。
- `SessionController.list/search/create/selectModel`：`...\docs\subsystems\session.md`（`@Remote('list') list(_request, signal): Promise<SessionListValue>` 等，m00230 块已核，行号 876-929）。
- 行结构：`...\@deepseek-ai\dsh-api-session-controller\lib\types\list.js:105-173, 283-305, 334-342`。
- workspace 成员与 attach 校验：`...\docs\subsystems\workspace.md:120-126`。
- `SessionHeader` 字段（cwd/parent/origin/delegationDepth/agentPreset）：`...\docs\subsystems\persistence.md:147-188`。

### 6.2 推荐取数顺序（orb Host 半可直接照抄）

```text
1) workspaces = ctx.workspaceRegistry.list()            // 有序、权威成员
2) 对每个 ws:
     records = ctx.sessionQuery.filterSessions([{kind:'id', values: ws.sessionIds}])
     // 或：rows = ctx.sessionController.list() 后按 cwd/workspace 过滤
3) 标题：对 live session 用 ctx.sessionProjections.snapshot(session, ['title'])
        （冷会话用 sessionProjectionCache / controller 行的 projections 兜底）
4) 运行态：ctx.agents.get(sessionId)?.status ?? 'not-live'
5) 层级：按 header.parentSession 建 children 索引（或直接 traceSession(根)）
6) workspace 行：status()、updatedAt = max(member.updatedAt)、计数
7) 不在任何 workspace 的会话 → "Ungrouped" 分桶（workspaces 未覆盖的 id）
```

### 6.3 "只允许在注册项目目录新建会话"的校验点

**原生只有一条腿**：

- `session.create({ workspaceId })` 分支：gateway 取 `workspace.path` 作为 cwd（`const cwd = workspace?.path ?? request.cwd ?? defaultCwd`），创建后 `workspace.attachSession(sessionId)`；attach 会**复验** `SessionHeader.cwd` 是否等于 workspace path，失败报 `session/workspace-attach-failed`。证据：`...\@deepseek-ai\dsh-api-session-controller\lib\types\commands.ts:120-159`（`workspaceId` 与 `cwd` 互斥；`workspaceRegistry.get` 无则 `workspace/not-found`）；`workspace.md:126`。
- `session.create({ cwd })` 分支：**没有注册表/白名单校验**，`request.cwd` 原样落到 header；`workspaceRegistry.create(path)` 只要求目录存在、是目录（`workspace.md:124`），不意味着"项目已注册"。
- 结论：原生能保证"从 Workspace 入口新建的会话，cwd 一定等于该 Workspace 的 path"；不能保证"任何调用方都只能用注册目录"。**参谋长场景的强制点必须放在自己的派发路径**：
  - `assistant_run`/`assistant_continue` 只接受项目册里的 `project.path`（现状已是 `subagents.startActivation({cwd: project.path})`，`lib/tools/run.js:195-203`）；
  - 若要拦住"任意工具带 cwd 新建会话"，用 `ctx.tools.guard` 检查 `execution.agent.session.header.cwd` 与工具参数里的 `cwd`，对照 `workspaceRegistry.list()`/项目册路径集合（opt-in，符合项目 advisory-only 红线）；
  - 自建聊天窗口建会话时优先走 `workspaceId`（personal-core 已如此：`lib/chat/session.js:146-149`），从机制上拿 attach 校验。

---

## 7. B6：orb 会话浏览器的建议数据契约

### 7.1 建议接口（host → orb 渲染层）

```ts
type SessionStatus = 'running' | 'idle' | 'not-live'   // not-live = 有持久化记录但当前无 Agent

interface WorkspaceRef {
  workspaceId: string        // Workspace.id（branded uuid，不是路径）
  path: string               // 规范化真实路径
  title: string
  status: 'ok' | 'missing-dir'
  updatedAt: number          // 成员 updatedAt 的最大值（派生，不是 Workspace 字段）
  sessionCount: number
  projectId?: string         // 参谋长项目册匹配项（按 path join），可缺
}

interface SessionNode {
  workspaceId: string | null // null = Ungrouped
  projectId?: string
  sessionId: string
  title?: string             // 可能缺：没有 title 折叠 / 冷缓存未命中
  status: SessionStatus
  availability: { live: boolean; persisted: boolean; formatStatus?: 'current' | 'migration-required' }
  createdAt: number
  updatedAt: number          // max(header.createdAt, lastPromptAt)
  cwd?: string
  parentSessionId?: string   // 普通 fork 可能没有；子代理会话有
  origin?: 'subagent'
  delegationDepth?: number
  agentPreset?: string
  blank: boolean
  archived?: boolean          // 需额外来源，见 7.2
  pinned?: boolean            // 需额外来源
  children: SessionNode[]     // 由 host 按 parentSessionId 组装，不来自单条查询
}
```

### 7.2 逐字段来源与缺口

| 字段 | 来源 | 稳定性 / 缺口 |
|---|---|---|
| `workspaceId/path/title/status` | `workspaceRegistry.list()` + `status()` | 稳；`status()` 会做目录探测（`missing-dir`） |
| `updatedAt`（工作区） | 成员 `updatedAt` 取 max | 派生字段，不是 Host 原生 |
| `sessionId` | `SessionHeader.id` / controller 行 | 稳 |
| `title` | `sessionProjections` 的 `title`；冷会话走缓存/`cachedPredecessorTitle` | **可缺**：从未 rename/无 title 折叠时为 undefined；冷缓存可能 miss |
| `status` | `agents.get(id)?.status`（live）+ `persisted` | 重启后 live 为空 → `not-live`，不代表"已结束" |
| `availability` | `SessionRecord{live,persisted,formatStatus}` | 稳（`session-query.md:20-29`） |
| `createdAt/updatedAt` | `header.createdAt`、`metadata.lastPromptAt`（list.js:334-336） | 稳；cold 行同规则 |
| `cwd` | `header.cwd` | 可缺（历史会话/未设置）；cold 会话**必须有 cwd 才进列表**（list.js:124-158） |
| `parentSessionId` | `header.parentSession` | **普通 fork 省略**；历史普通 fork 可能保留（`persistence.md:160-164`）；子代理必有 |
| `origin/delegationDepth` | `header.origin`/`header.delegationDepth` | `origin` 只标 `'subagent'`，且**不证明可续聊**（`persistence.md:170-174`） |
| `agentPreset` | `header.agentPreset` | 可能缺（老会话/未组合 preset 的部署） |
| `blank` | controller 行（`metadata.blank`） | 冷行取 metadata，可能是旧值 |
| `archived/pinned` | **不在 SessionHeader**；属于 workspace-controller 的归档/置顶 id 数组（`workspace.md:167, 404-411`；`web-client.md:52` 描述 ClientWorkspaceModel 持有 archived/pinned ids） | **拿不到统一字段**：orb 要自己接 workspace-controller 的视图态，或干脆不展示 |
| `children` | 按 `parentSessionId` 反推（`session-query.traceSession` 可直接给树） | 原生列表不返回 children；subagent 中"one-shot vs continuable"无法只从 header 判定（session-tree 对 finished one-shot 只读打开） |
| `projectId`（参谋长项目册） | personal-core 项目册（`projects.json`）按 `path` join | 与 DSH Workspace 是两套实体；同一路径可对应一个 Workspace + 一个项目 |

### 7.3 推荐给 orb 的取舍

- **做**：workspace 分组 + 每会话标题/时间/运行态/父子层级；"Ungrouped"分桶；空态显示"该工作区暂无会话"。
- **不做/降级**：archived/pinned（无统一 API，需另接 workspace-controller，P2 可不做）；subagent 可续聊徽标（需额外 subagents registry 判定）；跨工作区全文搜索（orb 不是搜索器，交给主窗）。
- **刷新**：`session/event` / `session/projection` 推送可增量；冷启动一次性拉取。注意 `list` 的 `updatedAt` 只在 prompt 时变，纯工具事件不推进时间。

---

## 8. 给 P2 的建议（按顺序）

1. **先验证 preset 路线的最小闭环（不改桌面 profile 配置，只在测试 bundle 中）**：写一条 `chief` preset（只含 personal-core + 3 个基础工具），用 `plugin_manager` 装到 desktop profile，开一个新会话选 `chief`，确认 `assistant_*` 8 工具可见、人格段出现、`standard` 会话看不到这些工具。**这是本报告唯一未实测的关键假设，建议作为 P2 第一个 spike**。
2. **球走 `computer-use` preset 增补**（不改 preset id）：把 personal-core 行加入球的 preset `config.plugins`，验证球内 `assistant_run` 可用、历史列表与打开不受影响（07 的 `history.ts:943-944` / `orb.ts:3111-3112` 白名单不动）。
3. **主窗浮窗**：`plugin-personal-core/lib/chat/session.js:17` 的 `AGENT_PRESET` 改 `chief`（或按调用方传），保持"浮窗=参谋长"的语义。
4. **cwd 白名单 guard（opt-in）**：personal-core 注册一个 `tools.guard`，对 `assistant_run`/`assistant_continue` 检查 `project.path ∈ 项目册` 且 `execution.agent.session.header.cwd` 属于参谋长工作区；默认按配置关闭（符合 advisory-only 红线；guard 只能拒、不能藏）。
5. **会话浏览器接口**：host 侧实现 §6.2 的 `chiefSessionsSnapshot()`（workspace 分组 + children），orb 渲染层只消费该契约；字段缺失按 §7.2 降级，不臆造。
6. **明确不做**：不要为参谋长另起 desktop 实例（单实例锁 + 硬编码 desktop profile 做不到）；不要在未隔离 home 的情况下跑第二宿主（会话存储单写者）；不要把 session-tree 当数据 API（它没有）。

**待用户决策（不可逆/有代价）**：
- 选 A 还是 B：A 是"独立实例、物理隔离"，B 是"同一桌面内按会话收口"。代价见 §4.4。
- 若选 B：球内是否接受"personal-core 工具进 computer-use preset"（不动历史白名单）？还是宁可改 orb 的历史白名单换新 preset（改动更大、风险更高）？
- guard 白名单默认开还是默认关（项目红线倾向默认关、opt-in）。

---

## 9. 证据索引（file:line）

| 主题 | 证据 |
|---|---|
| profile 定义/层序 | `...\@deepseek-ai\dsh\docs\architecture.md:15-27, 43, 51`；`...\dsh\src\profile-boot.ts:1-5, 67-75, 80-88` |
| 首次初始化/模板 | `profile-boot.ts:90-113`；`args.ts:92-99, 169` |
| CLI 选择/保留名 | `args.ts:9-14, 83-87, 146, 168-173, 187-202, 206-208` |
| 桌面硬编码 desktop | `...\app.asar\lib\main.js:7591-7603, 7612-7617, 11778-11802`；`dsh-desktop-host\lib\index.js:350-380` |
| 桌面单实例 | `main.js:14451-14465` |
| 桌面 CLI 特权 | `dsh-desktop-host\lib\cli.js:57-78` |
| 本机 profiles 实况 | `~/.dsh/profiles/README.md`；`~/.dsh/profiles/desktop/package.json`；`~/.dsh/profiles/web/package.json` |
| preset 声明形状 | `...\dsh-web-app\presets\standard.patch.yml:1-30` |
| preset 语义 | `...\dsh-agent-preset-registry\README.md:44-60, 99`；`...\docs\subsystems\persistence.md:181-187` |
| preset 选择器 slot | `...\docs\subsystems\slots.md:200-206` |
| tools.restrict / guard / ToolExecutionInput | `...\docs\subsystems\tools.md:326-339, 458, 469-479, 664-671, 737-742` |
| 会话/标题/血缘 | `...\docs\subsystems\session-query.md:20-29, 113-147, 226-249`；`...\docs\subsystems\session-projection.md:11-36` |
| 会话行结构 | `...\@deepseek-ai\dsh-api-session-controller\lib\types\list.js:105-173, 283-305, 334-342` |
| 创建会话/attach 校验 | `...\@deepseek-ai\dsh-api-session-controller\lib\types\commands.ts:120-159`；`...\docs\subsystems\workspace.md:120-126` |
| SessionHeader 字段 | `...\docs\subsystems\persistence.md:143-188` |
| workspace 归档/置顶 | `...\docs\subsystems\workspace.md:167, 404-411`；`...\docs\subsystems\web-client.md:52` |
| personal-core 现状 | `plugin-personal-core\index.js:77-97, 107-150, 157-194`；`lib\chat\session.js:17, 105-149`；`cordis.patch.yml` |
| session-tree 1.9.0 | `D:\Codes\dsh-tree-harness\packages\dsh-session-tree\{package.json, index.js, client.js:4050-4060, README.md:9, 94-97, 147-181, 336-337}` |
| orb preset 白名单 | `plugin-personal-core\docs\07-orb-fusion-recon.md:78-81`（引用 `history.ts:943-944`、`orb.ts:3111-3112`） |

---

## 10. 未解与风险

1. **preset 内注册 personal-core 的实测未做**（只读侦察限制）：`ctx.systemPrompt.variable` 与 `ctx.tools.register` 在 preset 子作用域下的行为、`workspaceRegistry` 等根服务是否可 inject，需要 P2 spike 验证。
2. **`tools.restrict` 的施加时机**：它作用于"calling agent scope"，需要在 agent 创建/setup 阶段由某个插件调用；本报告没有找到"按 workspace 自动施加 restrict"的原生钩子——若要，需自建插件监听 `session/created` 或在 preset 里只挂需要的工具（更简单）。
3. **archived/pinned 的正确 host 来源**未完全展开（本次只确认它属于 workspace-controller 视图态，不在 header）；orb 若需要，另做一次 workspace-controller 的 host API 侦察。
4. **冷会话标题**：`list` 的 cold 分支依赖 `sessionProjectionCache`；缓存 miss 时只有 predecessor title 兜底，可能长期无标题。
5. **桌面 profile 的"第二个实例"**：本轮只验证了单实例锁与硬编码路径；未测试"关闭主实例后用不同 `$DSH_HOME` 启动"的行为（不建议依赖，属未验证路径）。
6. 本报告所有行号以本机 `0.2.2-rc.5` 构建为准；升级 DSH 后需复核 `main.js`/`args.ts`/`commands.ts` 三处。
