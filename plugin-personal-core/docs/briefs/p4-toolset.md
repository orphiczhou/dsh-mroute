# P4 工具层改造分析：指挥官文件工具 / 派工 / 设置页 / 局域网调度

- 性质：只读分析 + 可落地设计（不含实现），供 lead 拍板后转 P4 施工任务书
- 分析对象：`plugin-personal-core`（工作区实际版本 **0.7.2-p3.2**，任务书写 0.7.1-p3.1，以 `package.json` 为准）
- 环境：Windows 10/11；DSH 检出 `D:/DSHarness/resources/app.asar/dsh/`（只读）；desktop profile `C:/Users/sir_c/.dsh/profiles/desktop/`
- 证据等级：`[实证]` = 命令输出/源码行号可复现；`[推断]` = 由结构推得、需实现期验证；`[设计]` = 本文提案
- 日期：2026-12-09

---

## 0. 四问结论速览

| # | 问题 | 结论（一句话） | 推荐 |
|---|---|---|---|
| 1 | chief 为什么没有文件搜索/匹配工具 | 不是 include 关闭，不是 agent 层隐藏；是 **chief preset 的 `plugins` 清单里没挂 `@deepseek-ai/dsh-tool-fs-search`**（挂的是 `tool-fs`，只有 read/write/edit） | preset 增挂官方 fs-search（零自研） |
| 2 | 派子会话能否按次指定模型/effort/权限/工具 | 宿主 `startActivation` **支持** provider/model/reasoningEffort/cwd/preset/outputSchema/maxDepth；**不支持** per-call 权限、sandbox、工具集。`assistant_run` 现在一个都没传 | 新增 `assistant_dispatch`，强制显式 effort，权限只做「不高于父」校验 + preset 约束 |
| 3 | 设置页如何人工配置工具集 | 已打通：全局挂载 → `describe()` 收录 volatile 字段 → 设置页表单 → `mutate` 写回，`applies:'live'` | 新增 9 个 volatile 字段；密钥只存**引用名** |
| 4 | 局域网 DSH 调度如何接入 | 桌面 chief **不能**直接挂 `sched_*`：桌面没装 lan-scheduler/interconnect，台账在 A 节点 | 首选 `assistant_lan` 只读；要派活须在 A 侧加 HTTP 写口（或把 chief 跑到 A） |

> 需要 lead/用户拍板的 5 项见 §6。

---

## 1. 第一问：chief 的文件搜索/匹配工具去哪了

### 1.1 现象（可复现）

- chief 会话能看到/能用 `read`、`write`、`edit`，但没有 `glob`、`grep`。
- 宿主插件列表里 `include:tool-fs-search` 是 `enabled:false / fiberPhase:null`；`include:tool-fs`、`include:tool-web`、`include:tool-todo`、`include:tool-skill`、`include:skill-filesystem` 同样 inactive。`[实证]`（lead 的 `plugin_manager list_plugins` 输出）
- 但普通 standard 会话**有** glob/grep，且它的工具不是来自这些全局 include 行。

### 1.2 链路逐层拆解

| 层 | 机制 | 证据 | 对 chief 的结论 |
|---|---|---|---|
| L1 全局 include 行 | profile 组合里每个插件一行，可启用/停用，全局注册工具 | `include:tool-fs-search` status=inactive；`dsh-base/cordis.patch.yml:303-306` 默认挂载并给 `sampleOverCapGlobResults:false` | **不是原因**。若全局层是唯一来源，standard 会话也不会有 glob/grep |
| L2 agent preset 注册表 | `@deepseek-ai/dsh-agent-preset` 按 `config.plugins[]` 在一个会话的 fiber 内挂子插件 | `tmp/p4-preset.js`（`dsh-agent-preset/lib/index.js`）Config 只有 `id/name/description/order/plugins`，**没有 tools 过滤字段** | preset 只能“加插件”，不能“从 agent 层隐藏工具” |
| L3 preset 组合 | chief preset 的 `plugins` 列表 | `plugin-personal-core/cordis.patch.yml:13-44`：persona、tool-fs(`:32-33`)、tool-web(`:34-38`)、tool-todo(`:39-42`)、tool-ask-user(`:43-44`)，**无 tool-fs-search** | **这就是原因**：没挂 fs-search，自然没有 glob/grep |
| L4 工具注册 | 每个工具插件在自己的 fiber 内 `ctx.tools.register` | `dsh-tool-fs` 注册 read/write/edit；`dsh-tool-fs-search` 注册 glob/grep（`tmp/p4-fs-search.js:766,1077`） | 只挂 tool-fs 时，只注册三个文件工具 |
| L5 agent 层隐藏 | 是否有“按 agent 过滤工具”的官方钩子 | 唯一相关是 `ToolRestriction`/`toolFilter`，只在**冷恢复历史 descriptor** 时重放（`dsh-subagent/src/child-agent.ts` `applyChildOverrides`）；preset Config 无此字段 | **不存在** agent 层隐藏；不是 404 类问题 |

### 1.3 为什么 standard 有而 chief 没有（对照实验）

官方 `standard` preset（`dsh/node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml`）在同一份 `plugins` 清单里显式列了：

```yaml
- id: tool-fs-search
  name: '@deepseek-ai/dsh-tool-fs-search'
  config:
    sampleOverCapGlobResults: false
```

所以：**全局 include 全关是刻意为之**（避免与 preset 内挂载重复/扩大所有会话工具面），工具面的正源是 preset 组合。chief 是自定义 preset，抄了 `tool-fs` 却漏了 `tool-fs-search`——这是 P3 遗留的清单缺口，不是宿主缺陷。

补充：`plugin-orb-quota/packages/bundle/cordis.patch.yml:5-44` 的 preset-chief 同样只挂 `tool-fs`/`tool-web`/`tool-todo`/`tool-ask-user`（无 fs-search）。该 bundle **未安装**（desktop `package.json` dependencies 无 `@local/dsh-orb-quota`），真正生效的是 `plugin-personal-core/cordis.patch.yml`（desktop `node_modules/@local/dsh-personal-core` 是指向工作区的 Junction）`[实证]`。⇒ **P4 只改 personal-core 这一份即可，不要再去改 orb 仓的旧副本**（除非同步归档说明）。

### 1.4 三种方案对比

| 方案 | 做法 | 影响面 | 隔离性 | 维护成本 | 风险 |
|---|---|---|---|---|---|
| A. profile 全局启用 `include:tool-fs-search` | `plugin_manager set_plugin include:tool-fs-search enabled:true`（或改 profile 组合） | **所有会话**（desktop 上所有 preset、所有子会话）都多出 glob/grep | 差：与 standard preset 已挂的 fs-search 形成同层重复注册，工具名冲突行为未定义 | 最低（一行） | 中高：工具面/token 全面膨胀；重复注册可能报错或后者覆盖；与“preset 即工具面”的架构相悖 |
| B. preset 增挂官方 `@deepseek-ai/dsh-tool-fs-search` | 在 chief 的 `plugins` 里加 4 行（含 `config.sampleOverCapGlobResults:false`） | **仅 chief 会话** | 好：与 standard 完全同构 | 低：跟随宿主升级；升级只需核对 config 键 | 低：fs-search 依赖全局 `subprocess`，base 组合 `:235-236` 已挂；ripgrep 二进制已解包（见 §7） |
| C. personal-core 自研 `assistant_search`/`assistant_read` | 自己实现 glob/grep（或包一层 fs-search） | 仅 chief（工具 `when` 已按 chief 过滤） | 最好（可自定义白名单/审计） | **高**：glob 语义、ignore、编码、二进制跳过、超限截断、spill 文件、ripgrep 子进程、Windows 路径，全部要自测 | 中：与宿主能力重复；rg 打包/升级漂移；但可拿到“只允许项目目录”的强约束 |

**推荐：B（preset 增挂官方 fs-search）**。理由：
1. 与 standard 的官方组合逐字同构，行为/错误/上限都已被宿主验证过；
2. 隔离面正好是 chief，符合“指挥官的只读检索”定位；
3. 零新代码、零新依赖，P4 只改一个 YAML；
4. 若将来需要“只搜项目目录”的硬约束，可在 `assistant-scope` 侧用 `cwd`/`fs_guard_writes` 扩展，而不是重写搜索。

**A 只在一种情况下选**：用户明确要求“桌面所有会话都能 glob/grep”，且接受重复注册风险。**C 只在 B 无法落地时选**（例如宿主升级移除了 fs-search 插件，或其 `subprocess` 依赖被裁掉）。

### 1.5 接口草案

#### 1.5.1 推荐方案 B 的对外契约（无需新工具，沿用宿主）

| 工具 | 入参（JSON Schema，单 type 字符串） | 返回 | 错误 |
|---|---|---|---|
| `glob` | `pattern: string`（required，支持 `**/*.ts`；无 `/` 时按 basename 全树匹配）<br>`path?: string`（默认会话 workspace，相对路径相对 workspace） | `{ root: string, paths: string[] }`，按 mtime 排序，最多 `globMaxResults`（默认 100）；超出时报告完整清单落盘位置 | `SEARCH_INVALID_PATTERN`、`SEARCH_RAW_OUTPUT_OVERFLOW`、`SEARCH_FAILED` |
| `grep` | `pattern: string`（required，ripgrep 正则）<br>`path?: string`（文件或目录，默认 workspace）<br>`include?: string`（单个 glob 过滤，如 `*.ts`；**不支持数组/否定**） | `{ matches: [{ path, lineNumber, line }] }`，最多 `grepMaxMatches`（默认 250）；超出报告完整清单落盘位置 | 同上 |

YAML 改动（`plugin-personal-core/cordis.patch.yml`，插在 `tool-fs` 之后）：

```yaml
          - id: tool-fs-search
            name: '@deepseek-ai/dsh-tool-fs-search'
            config:
              sampleOverCapGlobResults: false
```

> 注意：`sampleOverCapGlobResults` 在 fs-search 的 Config 里是 `required()` 无默认（`tmp/p4-fs-search.js` Config 段），**必须显式给值**，否则激活期 schema 校验失败，表现为“插件 fiber active 但工具不存在”。

#### 1.5.2 备选方案 C 的 `assistant_search` 草案（仅 B 失败时启用）

```jsonc
{
  "name": "assistant_search",
  "description": "在指挥官工作区内做文件名匹配或内容检索（只读，限项目目录）。",
  "parameters": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "mode": { "type": "string", "enum": ["glob", "grep"] },
      "pattern": { "type": "string", "description": "glob 模式或 ripgrep 正则" },
      "path": { "type": "string", "description": "项目内相对路径；缺省为当前项目根" },
      "include": { "type": "string", "description": "mode=grep 时的单 glob 过滤" },
      "max_results": { "type": "integer", "description": "1..500，缺省 100/250" }
    },
    "required": ["mode", "pattern"]
  }
}
```

- 返回：`{ ok:true, mode, root, results:[{path,line?,lineNumber?}], truncated, spill_path? }`
- 错误码：`E_SCOPE_DENIED`（路径逃出项目根/工作区）、`E_INVALID_PATTERN`、`E_TIMEOUT`、`E_IO`
- 实现纪律：不自己 spawn rg，优先通过 `ctx.subprocess` 调用宿主已解包的 rg；设定 15s 超时与输出上限；不返回文件全文。

---

## 2. 第二问：派子会话的权限 / 模型 / 思考深度

### 2.1 宿主启动 API 的真实能力

来源：`dsh-subagent` 服务 `SubagentRuntime.startActivation(spec)`（`dsh-subagent/lib/types/index.js` 实现段），spec 类型见 `dsh-subagent/src/types.ts:146-200`。

| 能力 | 是否支持 | 证据 |
|---|---|---|
| `cwd` | ✅ | `types.ts:148`：`readonly cwd?: string`，相对路径按父会话当前目录解析 |
| `agentPreset` | ✅（provider 需 `capabilities.agentPreset`） | `types.ts:154`；spawn provider 四项能力全 true |
| `agentOptions`（provider/model/reasoningEffort/maxTokens） | ✅（需 `capabilities.agentOptions`） | `types.ts:179`；`dsh-subagent-spawn-in-process/src/index.ts` capabilities 全 true |
| `outputSchema` | ✅ | `types.ts`（`outputSchema?: ObjectJsonSchema`）；spawn 支持 |
| `maxDepth` | ✅ | `types.ts`（`maxDepth?: number`） |
| `permission preset` / `sandbox` / `approval` | ❌ | spec 无字段；见 2.2 的继承规则 |
| `tools` 允许清单 | ❌ | spec 无字段；只有冷恢复 descriptor 的 `toolFilter`（`child-agent.ts` `applyChildOverrides`） |

**权限继承规则（源码级）**——`dsh-subagent/src/child-agent.ts`：

- `captureDelegatedPolicyOverrides(parent)`（`:251`）在**启动同步段**捕获：
  - `permissionPreset`: 仅当父会话当前 preset 是 `auto` 或 `danger-full-access` 才继承，否则 `undefined`（`:253-255`）；
  - `sandboxMode`: 仅父会话的**显式 override**（`sandboxPolicy.overrideOf`），不继承部署默认（`:256`）；
  - `approvalPolicy`: 只要组合了 approval 能力就钉死 `'never'`（`:256-258`）。
- `appendDelegatedPolicyOverrides(childSession, overrides)`（`:269`）把三者作为 `source:'delegation'` 事件写进子会话日志；之后的子会话自行切换仍可覆盖。
- `resolveChildAgentOptions(parent, requested, depth)`（`:100-119`）：子会话默认继承父的 provider/model/effort/maxTokens；**一旦路由改变且请求没显式给 effort，就 `delete resolved.reasoningEffort`**（`:119`），让新模型用自己的默认档。

**模型白名单的执行位置很关键**：`assertAllowedModelSelection` 在 **tool 层**（`dsh-tool-subagent/src/model-selection.ts:102,138`），只被 `subagent` 工具调用。`startActivation` 服务本身**不校验** Session 的 `subagent/model-selection-policy`。⇒ personal-core 直接调服务时，**会绕过用户配置的模型白名单**（`[实证]` 源码路径；`[推断]` 运行时无第二道门）。

### 2.2 现状：`assistant_run` 传了什么、缺什么

`plugin-personal-core/lib/tools/run.js:190-214`：

```js
subagents.startActivation({
  provider: 'spawn',
  label: `project:${title}`,
  name,
  prompt: [{ type: 'text', text: prompt }],
  parent: agent,
  signal: exec?.signal,
  delivery: 'parent',
  cwd: project.path,
})
```

| 能力 | 现状 | 缺口后果 |
|---|---|---|
| provider/model | 未传 → 继承父 | 无法按任务难度选模型 |
| reasoningEffort | 未传 → 继承父 | 显式换模型时会丢父 effort，退到模型默认，不可控 |
| permission/sandbox | 未传（由宿主继承规则决定） | 无法按任务降权；父若是 full access，子也 full access |
| tools | 未传（preset 继承） | 子会话工具面与 chief 相同，不能给“只要读”的 worker |
| cwd | 传了 `project.path` | ✅ 已满足 |
| outputSchema | 未传 | 子会话只能回自由文本，台账难以结构化 |
| maxDepth | 未传 | 子会话可继续派孙会话（受全局 maxDepth 配置约束） |

### 2.3 设计：`assistant_dispatch`（新工具，替代/增强 `assistant_run`）

**定位**：保留 `assistant_run` 的“项目台账 + 自动命名 + 会话记录”语义，把启动参数升级为一等公民；`assistant_run` 保留为兼容别名（内部转调，参数默认值不变）。

```jsonc
{
  "name": "assistant_dispatch",
  "parameters": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "project":   { "type": "string", "description": "项目 id 或标题（必填之一）" },
      "task":      { "type": "string", "description": "自包含任务书：做什么/验收标准/产出路径" },
      "name":      { "type": "string", "description": "子会话名，1-32 小写字母数字连字符" },
      "provider":  { "type": "string", "description": "可选；与 model 必须成对出现" },
      "model":     { "type": "string", "description": "可选；与 provider 必须成对出现" },
      "effort":    { "type": "string", "enum": ["off", "low", "high", "max"],
                     "description": "思考等级；显式给 provider/model 时必填" },
      "permission":{ "type": "string", "enum": ["read-only", "workspace-write", "danger-full-access"],
                     "description": "期望权限上限；只能 <= 指挥官当前权限" },
      "max_depth": { "type": "integer", "description": "子会话可再派的层数上限（0=不许再派）" },
      "output_schema": { "type": "object", "description": "可选的结构化返回 schema（object-rooted）" }
    },
    "required": ["task"]
  }
}
```

**校验与权限上限规则（实现期逐条执行）**：

1. `provider`/`model` 必须成对；`effort` 在显式路由时**必填**（防丢档）。
2. 允许路由 = `dispatch_allow_models`（配置）∪ 父会话 `subagent/model-selection-policy`；两者都空时**只允许父当前路由**（复刻宿主默认）。不在集合 → `E_MODEL_NOT_ALLOWED`。
3. `permission` 只做**上限校验**，不做提权：请求值在 `[read-only < workspace-write < danger-full-access]` 序上 **不得高于**指挥官当前 sandbox；高于 → `E_PERMISSION_ESCALATION`（不静默降级，避免“以为降了其实没降”）。
   - 宿主无 per-child 权限入参，真正落地方式：`permission` 只用于选择**预置 worker preset**（见 §2.4），或校验后忽略并返回 `applied:false` + `note`。
4. `max_depth: 0` 映射为 `maxDepth = 父 depth + 1`（宿主 `maxDepth` 是绝对深度）。
5. 调 `startActivation` 后沿用现有台账写入（last_session_id / last_child_name / last_run_at）。
6. 返回 `{ session_id, name, provider, model, effort, cwd, permission_requested, policy_source }`，不返回子会话正文。

**错误码**：`E_MODEL_PAIR`、`E_EFFORT_REQUIRED`、`E_MODEL_NOT_ALLOWED`、`E_PERMISSION_ESCALATION`、`E_PRESET_UNAVAILABLE`、`E_ACTIVATION_LIMIT`（宿主 `subagent limit reached` 原样透传）、`E_CWD_DENIED`。

### 2.4 宿主不支持 / 需要绕行的点（明确列出）

| 需求 | 宿主现状 | 绕行 |
|---|---|---|
| 给子会话单独设 sandbox/approval | 无入参；只继承父的显式 override，approval 恒 `never` | 预置一个 worker preset（工具面更窄），或接受“子=父” |
| 给子会话工具白名单 | 无入参（仅冷恢复 descriptor 的 toolFilter） | 新建 `chief-worker` preset，只挂 read/glob/grep/todo；用 `agentPreset` 指定 |
| 子会话权限高于父 | 宿主天然禁止（继承+approval never） | 无需实现，但要在文档写明“不可提权” |
| 模型白名单 | 服务层无校验，仅 tool 层有 | personal-core 自己复刻 `assertAllowedModelSelection` 语义（§2.3 第 2 条） |
| 子会话 effort 继承 | 显式换路由会清空父 effort | 强制显式 effort（§2.3 第 1 条） |
| 子会话首轮前再改权限 | prompt 在启动时即投递，无法在首轮前 append | 放弃“首轮前降权”，用 preset 解决 |

---

## 3. 第三问：设置页人工配置工具集

### 3.1 机制（已实证，不需要再探）

- 宿主设置服务只把**同时满足**“fiber active + schema 含 volatile 字段”的命名空间收进设置页：`dsh-settings/lib/index.js` `describe()` `:414-464`（过滤在 `:416-420`）。
- 表单提交走 `mutate(ns, ops, expectedRevision)` `:489-501` → `write()` `:502-538`；非 volatile 字段直接报错（`:507,521`），revision 冲突报 `SettingsConflictError`（`:512`）。
- `volatileForm` `:123-131`：根节点没有 `.volatile()` 时只递归普通对象；一个 volatile 都没有 → 命名空间不出现。
- personal-core 现有 8 个 volatile 字段：`lib/config-schema.js:14-34`；设置页已能显示 30 个命名空间（`docs/fix-2026-12-07-settings-namespace.md`）。
- 纪律（m3.5 探针）：**数组元素内禁止 `.volatile()`**（`volatile fields require a fixed object path...`）；不用 `z.union`；可空字段用单 type + 不发键。

### 3.2 新增 Config 字段（schemastery 形状）

```js
// lib/config-schema.js —— 追加到现有 z.object({...}) 内
assistant_tools_enabled: z.boolean().default(true).volatile()
  .description('总开关：关闭后 assistant_* 工具不再注册（不影响项目台账数据）'),
dispatch_default_model: z.string().default('').volatile()
  .description('默认派工模型，格式 provider/model；留空=继承当前会话路由'),
dispatch_default_effort: z.string().default('high').volatile()
  .description('默认思考等级：off|low|high|max；显式指定模型时必填'),
dispatch_permission_ceiling: z.string().default('workspace-write').volatile()
  .description('派工权限上限：read-only|workspace-write|danger-full-access'),
dispatch_allow_models: z.string().default('').volatile()
  .description('允许派工的模型白名单，逗号/换行分隔 provider/model；留空=仅父路由'),
lan_enabled: z.boolean().default(false).volatile()
  .description('启用局域网调度接入（assistant_lan 工具）'),
lan_coordinator_url: z.string().default('http://192.168.3.23:3091').volatile()
  .description('协调者 HTTP 地址；仅允许 http(s)://host:port'),
lan_token_ref: z.string().default('lan-scheduler.token').volatile()
  .description('协调者令牌的凭据引用名（不存密钥本体）'),
lan_timeout_ms: z.number().default(8000).volatile()
  .description('单次 LAN 请求超时（毫秒，1000..60000）'),
```

> 字段命名沿用现有 snake_case；`dispatch_default_model` 用**单字符串**而不是 provider/model 两字段，避免“只填一半”的非法态（成对校验在运行时做）。

### 3.3 敏感字段与生效时机

| 字段 | 敏感性 | 处理 |
|---|---|---|
| `lan_token_ref` | 中（只是引用名） | 真值存 `ctx.credentials`（键名即 ref），工具调用时读取；**不写入** Config、日志、工具返回、错误消息 |
| `lan_coordinator_url` | 低 | 允许用户填内网地址；运行时校验 scheme/host，拒绝 `file:`/`gopher:` 等 |
| `dispatch_default_model` / `dispatch_allow_models` | 低 | 只存模型 id，不存 key |
| 其余 | 低 | 普通配置 |

**生效时机**：
- 上述字段都是 volatile，设置服务声明 `applies:'live'` `[实证]`（`describe()` 返回体）。
- personal-core 侧必须**在每次工具调用时读 `ctx.config` 的当前值**（或通过 `ctx.effect` 监听配置变更重建注册），否则写入成功但行为不更新。
- **工具开关**：建议 `assistant_tools_enabled` 在 `when: ({agent}) => isChiefAgent(agent) && config.assistant_tools_enabled` 里读取 → 下一轮生效，无需重启。
- **preset 级工具增挂（§1 的 tool-fs-search）不属于 personal-core 配置**：它在会话创建时解析；改 YAML 后需重启 DSH，并**新开 chief 会话**（已打开的 chief 会话保持旧工具组合）。
- 模型名单变化还需注意宿主快照坑：`subagent/model-selection-policy` 只在 `agent/created` 写入一次，之后不更新；新增 provider/改白名单后，**本会话及子会话拿不到**，必须新开顶层会话（根 AGENTS §4 已记录）。

---

## 4. 第四问：局域网 DSH 调度接入

### 4.1 现有接口（只读事实）

`plugin-lan-scheduler`（`@local/dsh-lan-scheduler` 0.1.1，`lib/index.js`）：

- `inject=['tools','interconnect']`；9 个工具：`sched_worker_register`、`sched_worker_list`、`sched_submit`、`sched_status`、`sched_list`、`sched_ingest`、`sched_tick`、`sched_cancel`、`sched_stats`。
- `sched_submit` 参数（`lib/index.js:99-112`）：`prompt`(required)、`title`、`priority`、`targetWorkerId`、`targetInstanceId`、`dedupeKey`、`maxAttempts`；返回 `{ok, duplicate, task, dispatch}`。
- 台账 `~/.dsh-lan-scheduler/state.json` + `.journal.jsonl`；lease 30min、dispatch 15s、maxAttempts 3；`sched_ingest` 必须带 `attempt` + `lease_token`，否则 `attempt-required`/`lease-token-required`/`attempt-mismatch`/`stale-lease`。
- 单写者：**只有 dsh-a 是 active coordinator**（根 AGENTS §8 + 插件 AGENTS）。

`plugin-lan-status`（0.3.0）：

- `GET /health`、`GET /self`、`GET /status`（coordinator 聚合，2s 缓存，`?refresh=1`）、`GET /` 值班台。
- **无鉴权、无写路由**；默认 `0.0.0.0:3091`。

### 4.2 关键前提核对（与任务书推荐相反）

`[实证]` desktop profile `node_modules/@local` 有 `dsh-lan-status`，**没有 `dsh-lan-scheduler`，也没有 `dsh-interconnect`**；desktop profile 的 `cordis.patch.yml` 无 lan-* 行。

⇒ 桌面 chief 即使把 `sched_*` 挂进 preset，也只会得到一个**本地空台账**（且因缺 `interconnect` 注入，插件可能直接不激活）。它无法看到/驱动 A 节点上的 worker。**“直接把 sched 工具暴露给 chief”在“chief 与协调者同机”时才成立。**

### 4.3 三种接入方式

| 方式 | 做法 | 可行性 | 影响面/风险 |
|---|---|---|---|
| D1 直接暴露 `sched_*` | chief preset 增挂 `@local/dsh-lan-scheduler` | **当前不可行**（桌面无插件/无台账）；若把 chief 跑到 A 则零代码 | 低；但要求同机且单写者 |
| D2 只读包装 `assistant_lan` | personal-core 新工具，转发 `GET /status`、`/health` | **今天可做**（桌面已有 lan-status 依赖，只需 HTTP） | 低：只读、无副作用；能看节点/任务但不能派活 |
| D3 包装 + A 侧 HTTP 写口 | 在 lan-scheduler 加 `POST /task`、`GET /task/:id`、`POST /task/:id/cancel`，`assistant_lan` 转发 | 需要改 A 节点插件并重启 A；单写者边界清晰 | 中：新写路由 + 鉴权 + 幂等；但这是唯一“从桌面派活到 LAN”的干净路径 |

**推荐**：
1. **近期（P4 内）做 D2**：`assistant_lan` 只读，先把“谁在线、有哪些任务、卡在哪”接进指挥官；
2. **派活目标态选 D3**，而不是在桌面硬装 scheduler 造第二套台账；
3. D1 保留为“personal-core 部署到 A”时的简化路径（同一段工具代码不用改）。

### 4.4 `assistant_lan` 接口草案

```jsonc
{
  "name": "assistant_lan",
  "parameters": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "op": { "type": "string", "enum": ["health", "status", "workers", "tasks", "submit", "task", "cancel"] },
      "node": { "type": "string", "description": "status 时只看某节点 instanceId" },
      "task_id": { "type": "string" },
      "title": { "type": "string" },
      "prompt": { "type": "string", "description": "submit 时的自包含任务书" },
      "target": { "type": "string", "description": "可选目标 workerId 或 instanceId" },
      "dedupe_key": { "type": "string" },
      "wait_ms": { "type": "integer", "description": "submit 后等待回执的上限，缺省 0=异步" }
    },
    "required": ["op"]
  }
}
```

- `status` → 透传协调者 `/status` 的 `nodes[]`（裁剪掉系统指标，只留 `instanceId/online/sessions/tasks`）。
- `submit` → D3 的 `POST /task`，body `{title,prompt,target,dedupeKey,idempotencyKey}`，返回 `{taskId, state, worker, attempt}`。
- 鉴权：`Authorization: Bearer <ctx.credentials.get(lan_token_ref)>`；无 token 时拒绝 `E_LAN_AUTH`，**不降级匿名调用**。
- 安全：URL 必须匹配 `^https?://[^/]+:\d+$`；只允许配置中的 host；响应体上限 256KB；不把 prompt 写日志。

### 4.5 失败降级矩阵

| 场景 | 表现 | `assistant_lan` 行为 |
|---|---|---|
| 节点离线（`/status` 缺该节点） | `online:false` 或 502 | `status` 正常返回其余节点；`submit` 若定向该节点 → `E_LAN_NODE_OFFLINE`（retryable=false） |
| 协调者不可达 | ECONNREFUSED / 超时 | `E_LAN_UNREACHABLE`（retryable=true），提示“检查 A 节点与 3091 端口” |
| 无空闲 worker | `sched_submit` 返回 queued，dispatch=null | 不阻塞等待；返回 `{state:'queued'}` + 建议轮询 `task` |
| 租约冲突/过期 | `stale-lease` / `lease-token-required` | 透传为 `E_LAN_LEASE`，提示“重新 `task` 读最新 attempt 后再 ingest” |
| 重复提交 | `dedupeKey` 命中 | 返回 `{duplicate:true, task}`，不新建 |
| 回执超时 | `wait_ms` 到期仍未完成 | 返回 `{state:'running', taskId}`；**不取消**任务 |
| 非 JSON 回执 | `invalid-status` | 返回 `E_LAN_BAD_RECEIPT`，保留 taskId 供人工处理 |
| 协调者 5xx | — | `E_LAN_UPSTREAM`（retryable=true），最多重试 1 次 |

### 4.6 A 侧最小写口规格（D3 的实现前提，需 lead 拍板）

```
POST /task            → 202 {taskId, state, worker, attempt}
GET  /task/:id        → 200 {taskId, state, attempts[], worker, result}
POST /task/:id/cancel → 200 {taskId, state}
GET  /workers         → 200 {workers:[{workerId,instanceId,online,lastSeen}]}
```

- 全部要求 `Authorization: Bearer <token>`；token 存 A 节点 credentials，不入 HTML/日志。
- `POST /task` 必须支持 `Idempotency-Key`（映射到现有 `dedupeKey`），避免桌面重试造成双派。
- 写路由只允许 coordinator 实例监听（`role==='coordinator'` 时才注册），保持单写者。
- 该改动属于 **lan-scheduler P7**，不是 personal-core 仓库的改动。

---

## 5. P4 工具层改造清单

### 5.1 personal-core 仓库

| 文件/模块 | 改动 | 类型 | 阻塞/依赖 | 需拍板 |
|---|---|---|---|---|
| `cordis.patch.yml:32-33` 后 | 增挂 `@deepseek-ai/dsh-tool-fs-search`（含 config） | 配置 | 需重启 + 新开 chief 会话 | 否（推荐 B） |
| 同文件 `:27-31`（chief 内 personal-core 行） | 与全局 personal-core 行的 config 对齐（避免两处默认值漂移） | 配置 | 无 | 否 |
| `lib/config-schema.js:14-34` | 追加 §3.2 的 9 个 volatile 字段 | 代码 | schemastery 纪律：不用 union、数组内不 volatile | 否 |
| `index.js:166-187` | 工具注册改为读 `config.assistant_tools_enabled`；新增 dispatch/lan 工具注册 | 代码 | `when` 需每轮求值 | 否 |
| `lib/tools/run.js` | 抽出 `resolveDispatchOptions()`；`assistant_run` 兼容转调 | 代码 | §2.3 校验规则 | 是（是否保留旧名） |
| `lib/tools/dispatch.js`（新） | `assistant_dispatch` 实现：成对校验、effort 必填、白名单、权限上限、maxDepth | 代码 | 需读 Session policy（projection 未注册时退化为父路由） | 是（默认策略） |
| `lib/tools/lan.js`（新） | `assistant_lan`：D2 只读 + D3 写口客户端、超时/错误映射 | 代码 | 依赖 A 侧写口（D3） | 是（D2 先行？） |
| `lib/transport/lan-client.js`（新） | `fetch` 封装：URL 校验、Bearer、256KB 上限、重试 1 次 | 代码 | 无 | 否 |
| `lib/tools/project.js` / 台账 | 记录 last_provider/last_model/last_effort（可选） | 代码 | 数据迁移可空 | 否 |
| `package.json` | 版本 `0.7.2-p3.3`（或 p4.0） | 元数据 | 发布时 | 是（版本号） |
| `docs/15-*` / README | 工具面、设置项、LAN 接入说明同步 | 文档 | 实现后 | 否 |

### 5.2 跨仓库（非 personal-core）

| 仓库 | 改动 | 阻塞 |
|---|---|---|
| `plugin-lan-scheduler` | A 侧 HTTP 写口（`POST /task` 等）+ token 鉴权 + 只 coordinator 注册 | 需 A 节点部署/重启；单写者纪律 |
| `plugin-lan-status` | 可选：`/status` 增加 `schema_version`，供 `assistant_lan` 稳定解析 | 低 |
| `plugin-orb-quota/packages/bundle/cordis.patch.yml` | 仅归档同步（该 bundle 未安装），避免下次误改旧副本 | 无 |

### 5.3 阻塞项汇总

1. **B1（硬）**：preset 增挂后必须重启 DSH 且**新开 chief 会话**；已开会话不变。验收时不能用旧会话证明“没生效”。
2. **B2（硬）**：`tool-fs-search` 的 `Config.sampleOverCapGlobResults` 无默认，漏写即“fiber active 但工具不存在”。
3. **B3（中）**：桌面无 lan-scheduler/interconnect，D1 直接暴露不可行；D3 需 A 侧改动 + 部署。
4. **B4（中）**：`startActivation` 绕过 tool 层模型白名单，personal-core 必须自建校验，否则等于开了后门。
5. **B5（低）**：模型白名单是会话创建快照，新增路由需新开顶层会话（根 AGENTS §4）。

### 5.4 需用户拍板项

| # | 决策 | 选项 | 建议 |
|---|---|---|---|
| 1 | 是否允许指挥官显式选模型/effort | 允许（受白名单）/ 只继承父 | 允许，但默认 `dispatch_default_model` 留空=继承；effort 强制显式 |
| 2 | 派工权限默认上限 | workspace-write / read-only | `workspace-write`，危险操作要人确认 |
| 3 | 是否做 LAN 写口（D3） | 做 / 只做 D2 只读 | 先 D2，D3 单独立项（跨仓库） |
| 4 | 是否给 chief 挂 `skill`/`skill-filesystem` | 挂 / 不挂 | 挂：否则“第 5 条技能体系”在 chief 内不可用（见 §5.5） |
| 5 | 版本号 | 0.7.2-p3.3 / 0.8.0-p4 | 视是否含 LAN 写口而定 |

### 5.5 附带核对：`tool-skill` 未挂对“技能体系”的影响

- `dsh-tool-skill` 提供模型面 `skill` 工具（`list/get/render`），`dsh-skill-filesystem` 负责扫描目录（项目 `.dsh/skills`、`.agents/skills`、`DSH_HOME/skills`、agentsHome/skills）`[实证]`。
- chief preset 两者都没挂 ⇒ chief 会话**没有 `skill` 工具**。技能仍可能通过 system prompt 的技能目录“被看见”，但**无法按需加载技能正文**（`skill(name)` 不存在）。
- 影响：指挥官的“技能体系”目前只能靠 persona/记忆文本承载；若 P4 要让 chief 使用 `mroute-dispatch`/`tree-commander` 等技能，必须挂 `skill-filesystem` + `tool-skill`。
- 建议：与 fs-search 同一批增挂；两者都是官方插件、无额外配置（skill-filesystem 的 `customSkillDirs` 在 standard preset 里是可选路径，chief 可省）。

---

## 6. 证据附录

### 6.1 命令与输出（本会话实测）

1. `plugin_manager list_plugins`（lead）：
   - `include:tool-fs`、`include:tool-fs-search`、`include:tool-web`、`include:tool-todo`、`include:tool-subagent`、`include:tool-subagent-fork`、`include:skill-filesystem`、`include:tool-skill`：`enabled:false / fiberPhase:null`
   - `include:tool-agent-team`：true
2. `node -e` 读 asar：
   - base 组合含 `tool-fs-search`（`dsh-base/cordis.patch.yml:303-306`，config `sampleOverCapGlobResults:false`）与 `subprocess`（`:235-236`）。
   - `@deepseek-ai/dsh-tool-fs-search` Config：`sampleOverCapGlobResults` 为 `required()` 无默认；`glob` 定义在 `tmp/p4-fs-search.js:766-810`，`grep` 在 `:1077-1128`。
   - `@vscode/ripgrep` 路径改写：`dsh-util-ripgrep/lib/index.js:13-22`（`.asar` → `.asar.unpacked`）；`D:/DSHarness/resources/app.asar.unpacked/dsh/node_modules/@vscode/ripgrep-win32-x64/bin/rg.exe` 存在。
3. profile/安装态：
   - `C:/Users/sir_c/.dsh/profiles/desktop/cordis.patch.yml:975-976` 全局 `personal-core` 行。
   - `node_modules/@local/dsh-personal-core` 为 Junction → `D:\Codes\DSH小插件\plugin-personal-core`；`package.json` version `0.7.2-p3.2`。
   - profile dependencies **无** `@local/dsh-lan-scheduler`、`@local/dsh-interconnect`、`@local/dsh-orb-quota`。
4. 宿主 API 行号（asar 内）：
   - `dsh-subagent/src/types.ts:146` `SubagentStartRequest`；`:148` cwd；`:154` agentPreset；`:179` agentOptions；`:200` 附近 maxDepth。
   - `dsh-subagent/src/child-agent.ts:100` `resolveChildAgentOptions`；`:119` 路由变化清 effort；`:251` `captureDelegatedPolicyOverrides`；`:256` approval 钉 `never`；`:269` `appendDelegatedPolicyOverrides`。
   - `dsh-tool-subagent/src/model-selection.ts:102` `requestedAgentOptions`；`:138` `assertAllowedModelSelection`；`:157` 报错文案。
   - `dsh-settings/lib/index.js:123-131` `volatileForm`；`:414-464` `describe`；`:489-538` `mutate/write`。
5. LAN 插件：
   - `plugin-lan-scheduler/lib/index.js:13-14` name/inject；`:95-121` `sched_submit`；`:99-112` 参数表。
   - `plugin-lan-scheduler/lib/scheduler.js`：lease/dispatch/maxAttempts 常量与 `sched_ingest` 校验分支（见根 AGENTS 与插件 AGENTS）。
   - `plugin-lan-status/lib/server.js`：`/health`、`/self`、`/status`、`/`；无鉴权/无写路由。

### 6.2 复现注意

- asar 只能 `read`；本文件所有 asar 引用均为运行期 JS/TS 源，`.d.ts` 已被剔除。
- `cordis_inspect_query` 带 input 在本 build 被拒（`"input" must be an object`），只能无参 catalog。
- 设置页改字段后需关闭再打开设置页（旧页面不自动重取），见 `docs/fix-2026-12-07-settings-namespace.md`。

---

## 7. 附：本文未做的事

- 未改任何产品代码、未改 profile、未动 `~/.dsh-lan-scheduler/state.json`。
- 未在 A 节点实测 HTTP 写口（该接口尚不存在）。
- 未对 chief 会话做工具探针（`Tool.listTools` 为全局面；preset 级工具面以配置清单为准）；建议 P4 验收时在 chief 会话内实测 `glob`/`grep` 一次并留输出。
