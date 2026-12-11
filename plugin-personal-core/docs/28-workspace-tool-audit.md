# 28 · 工作区工具环境只读审计（P7.2 热修后复核）

- 日期：2026-12-11
- 审计者：ws-audit 子会话（cordis preset，cwd `D:\Codes\DSH小插件`，模型 zai-coding-cn/glm-5.3，全程只读）
- 任务：确认①各工作区会话的工具环境长什么样、有没有被 personal-core 误影响；②RSI 区域会话「没有 bash/shell 但有终端权限」是否正常。
- 纪律：只读审计；唯一写入 = 本报告。未派子会话、未改任何配置、未装插件。

---

## 0. 结论摘要

1. **preset 花名册**：本机在册 5 个 preset —— `standard`(order 1)、`ptc`(2)、`minimal`(3)、`cordis`(4)（宿主自带，asar 内 `dsh-web-app\presets\`）+ `chief`(3)（personal-core 声明）；注册表配置 `default: standard` / `selectedDefault: chief`（桌面 profile `cordis.patch.yml:1351-1355`）⇒ GUI 新开顶层会话默认进 chief。另发现 3 个 2026-10/11 旧会话带 `computer-use` preset，其声明来源未定位（未验证，§8）。
2. **会话归属**（4718 个会话全量枚举，方法见 §2）：`D:\DSH助理` = chief 34（21 顶层 + 13 子）；`D:\Codes\RSI` = standard 125 + cordis 27 + minimal 8 + 381 条无 preset 记录的旧会话；`D:\Codes\DSH小插件` = cordis 217（12 顶层 + 205 子）+ standard 5 + chief 1。**子会话 preset 继承父/根会话，不随 cwd 变**（4 组独立数据交叉验证，§2.3）。
3. **personal-core 限制作用域**：三道闸（fs guard / exec guard / `tools.restrict`）全部以 `isAssistantRegionAgent`（= 会话 cwd 与 `D:\DSH助理` 规范化相等）为开关 —— **非参谋长区域的会话（含 RSI、本工作区）不受本项目任何限制**。代码路径、单测断言、本会话实测三重一致（§3）。
4. **RSI 判定：正常**，与 personal-core 无关。三个独立原因：① Windows 上本来没有叫 `bash`/`shell` 的工具（命令执行工具叫 `pwsh`，bash 变体在 win32 一律 disabled）；② RSI 那批「只有终端」的会话是 `minimal` preset（envevo 树 8 个），其 preset 定义就是只挂 pty 终端；③ `terminal_*` 工具来自全局 experimental-terminal-bundle，所有会话无论 preset 都有（§4）。
5. **残留风险**（详见 §6）：fs-guard 的 `WRITE_TOOL_NAMES` 全是旧工具名，拦不到现行 `write`/`edit`（路径限制实际失效；**2026-12-11 P7.5.1 已修，补 write/edit/multi_edit + 回归测试**）；chief preset 无 compaction 组（长会话无自动压缩）；`tmp\chief-test` 声明与正式 chief 重复的 preset id（未加载，误装会顶掉）；桥接工具只对第一层会话开放（by design）。

---

## 1. Q1：桌面 profile 的 agent preset 花名册与工具组合

### 1.1 注册来源

| preset | order | 声明位置 | 说明 |
|---|---|---|---|
| standard | 1 | asar `dsh\node_modules\@deepseek-ai\dsh-web-app\presets\standard.patch.yml:5-9` | 宿主自带通用编码代理 |
| ptc | 2 | 同目录 `ptc.patch.yml:5-9` | 宿主自带，code-mode/PTC 执行器变体 |
| minimal | 3 | 同目录 `minimal.patch.yml:5-9` | 宿主自带极简面（pty 终端） |
| cordis | 4 | 同目录 `cordis.patch.yml:5-9` | 宿主自带「定制 DSH 本身」代理（本会话所用） |
| chief | 3 | `D:\Codes\DSH小插件\plugin-personal-core\cordis.patch.yml:13-19` | personal-core 声明「指挥官」，order 与 minimal 同为 3（order 仅影响排序展示，id 唯一性才关键） |
| computer-use | ？ | 来源未定位（未验证） | 仅 3 个旧会话引用（2026-10-30/11-02/11-11，cwd=`C:\Users\sir_c\.dsh\dsh_orb`）；profile patch、@local 包、asar `dsh-web-app\presets\` 均无声明 |

注册表配置（谁生效）：`C:\Users\sir_c\.dsh\profiles\desktop\cordis.patch.yml:1351-1355` —— `agent-preset-registry` 的 `default: standard`、`selectedDefault: chief`。⇒ **新开顶层会话默认 chief**；子会话不读注册表默认值，而是继承父会话（§2.3）。

### 1.2 preset 级工具组合对照

| 能力 | standard | ptc | minimal | cordis | chief |
|---|---|---|---|---|---|
| 一次性命令执行（pwsh） | ✓¹ | ✓¹ | ✗ | ✓¹ | ✗ |
| pty/持久终端（preset 级） | ✗² | ✗² | terminal-pwsh + persistent-pwsh³ | ✗² | ✗ |
| 文件读/写/编辑 | ✓ | ✓ | 仅 readImage | ✓ | ✓ |
| glob/grep 搜索 | ✓ | ✓ | ✗ | ✓ | ✓ |
| web 搜索/抓取 | ✓ | ✓ | ✗ | ✓ | ✓ |
| 派发（subagent/workflow） | ✓ | subagent ✓ / workflow ✗ | ✗ | ✓ | ✗⁴ |
| plan-mode | ✓ | ✓ | ✗ | ✓ | ✗ |
| compaction（自动压缩） | ✓ | ✓ | ✓（基础组） | ✓ | **✗（缺失，残留风险）** |
| ask_user / todo | ✓/✓ | ✓/✓ | ✗/✗ | ✓/✓ | ✓/✓ |
| jobs / schedule | ✓/✓ | ✓/✓ | ✗/✗ | ✓/✓ | ✗/✗ |
| present / office | ✓/✓ | ✓/✓ | ✗/✗ | ✓/✓ | ✗/✗ |
| plugin-manager / plugin-market | manager ✓ / market disabled⁵ | 双 disabled | ✗ | ✓/✓（profile-context 门控） | ✗ |
| 宿主 inspect（cordis_inspect_*） | ✗ | ✗ | ✗ | ✓ | ✗ |
| skill 文件系统 | ✓（带 customSkillDirs） | ✓（无 customSkillDirs） | ✗ | ✓ | ✓ |

¹ bash 行 win32 disabled、pwsh 行非 win32 disabled：`standard.patch.yml:21-26`、`cordis.patch.yml:24-29`、`ptc.patch.yml:21-26`。⇒ **Windows 上 `bash` 工具一律不存在，命令执行工具名叫 `pwsh`**。
² preset 本身不挂 pty；`terminal_*` 由全局 terminal bundle 补齐（§1.3），所以 standard/cordis 会话照样有终端工具。
³ `minimal.patch.yml:34-78`：persistent-shell 组——terminal-bash(L42-44)/persistent-bash(L47-49) win32 disabled；terminal-pwsh(L60-62, shellDialect: pwsh)/persistent-pwsh(L66-68) 非 win32 disabled ⇒ **Windows 上激活**。tool-fs 行 `read:false / readImage:true / write:false / edit:false`（L17-23）。
⁴ chief 的派发走全局 `assistant_*`（assistant_dispatch 等，personal-core 全局行注册）。
⁵ standard 的 plugin-market 行硬 disabled（`standard.patch.yml:135-137`）；cordis 的 market 行 profile-context 门控（`cordis.patch.yml:138-140`）。

### 1.3 全局 bundle 工具层（所有 preset 共有，与 preset 无关）

桌面 profile `package.json` 装了 33 个 bundle（L6-38，含 @local 11 个）。它们各自的 `cordis.patch.yml` 用**全局 insert**（不在 preset 的 plugins 列表内）注册工具，对所有会话可见。已核实的代表：

- **terminal_\***：asar `@deepseek-ai\dsh-experimental-terminal-bundle\cordis.patch.yml:1-15` —— 全局 insert `optional-persistent-terminals`（group + isolate: terminals），内含 dsh-terminal（注册表）、dsh-terminal-panel（`preferredShells: win32 → ['pwsh','powershell']`，L10-13）、dsh-tool-terminal。⇒ `terminal_open/send/read/signal/close/list` 与 `user_terminal_list/read` 对**任何 preset** 的会话都可用。**这就是「RSI 会话有终端权限」的直接来源**。
- 其余全局工具（来源 bundle → 工具族）：dsh-experimental-session-search → `session_search/session_event_*/session_trace/session_handoff`；@local/dsh-tree-engine → `tree_*`；@local/dsh-flow-engine + dsh-orch-keeper → `flow_*/keeper_*`；@local/dsh-meta-adapter → `ma_*`；@local/dsh-harness-rsi → `rsi_*`；@local/dsh-plugin-mroute → `model_route_*/mroute_*`；dsh-quota-multi → `quota_refresh`；billion-context → `compress/decompress/search_context/acp_status`；@local/dsh-feishu-mirror → `feishu_send`；@local/dsh-personal-core 全局行（`plugin-personal-core\cordis.patch.yml:7-12`）→ `assistant_*`（其中桥接子集另有第一层门控，§3.4）。

⇒ **实际会话工具面 = preset 级 ∪ 全局 bundle 级**。本会话（cordis）实测 185 个工具与该合成模型吻合（§5）；minimal/chief 会话的全局层为架构推导（未逐一实测，§8）。注意：personal-core 的 `disabled_tools`（68 个 `ma_*` + 6 个 `rsi_*`，桌面 profile `cordis.patch.yml:1088-1166`）经 `tools.restrict` 只对参谋长区域会话生效（§3.3）——所以 D:\DSH助理 的 chief 会话看不到 ma_*/rsi_*，而参谋长区域**之外**的会话（包括 chief preset 但 cwd 在别处的）都看得到。

---

## 2. Q2：各工作区会话实际用哪个 preset

### 2.1 方法

读 `C:\Users\sir_c\.dsh\storages\session_projcache\sessions\*.json`（**4718 个**会话投影，全量枚举）：每文件 `record.identity.cwd`（创建时 cwd）+ `record.rows.agentPreset.val`（preset）+ `record.rows.subagent.val`（子会话标记：`identity.mode='continuable'` + label）+ `identity.createdAt`。没有用任务书提议的 `session.v4.jsonl.zstd` 头部——zstd 在只读沙箱无法解压，projcache 字段等价且可批量聚合（这是本次枚举的取舍，结论不受影响）。

### 2.2 三目标工作区分布（共 794 个会话）

| 工作区 | preset | 顶层 | 子会话 | 时间与样本 |
|---|---|---|---|---|
| **D:\Codes\RSI**（535） | (no-row) 旧会话 | 375 | 0 | 2026-10-20..21 的 probe 会话（早于 agentPreset 投影行落盘，当时 preset 不可考） |
| | standard | 118 | 7 | 顶层 10-20..23；子会话 label `tree:rsipoc/rsipoc-Wrk1..5`（rsipoc 树 worker） |
| | cordis | 4 | 23 | 子会话 10-22..23，label「Round-1..9 A/B」「Implement …」（RSI 审计轮） |
| | minimal | 1 | 7 | 全部 2026-11-28，label `tree:envevo/envevo-Worker1..7-*`；树根=顶层 session-653e48f1-…；**8 个全部 danger-full-access / 审批 never** |
| **D:\DSH助理**（36） | chief | 21 | 13 | 2026-12-08..11（P7 之后）；子会话 label：`project:DSH小插件/元方法论/DSH动态流程引擎插件/无锡商业咖啡机MES/nanju-dsh`、`R2 只读子会话…`、`R4 子会话 bash 复验`、`R5 子会话 pwsh 探测`、`跨项目指挥探针 A/B`、`跨区子会话 web 能力探测` —— 即 assistant_dispatch 派发并继承 chief |
| | cordis / standard | 1+1 | 0 | P7 之前的两个旧顶层会话 |
| **D:\Codes\DSH小插件**（223） | cordis | 12 | 205 | 2026-11-13..12-11，树/子代理派发（含本会话 f6d74bf1） |
| | standard | 5 | 0 | |
| | chief | 1 | 0 | 2026-12-10（在参谋长区域之外开的 chief 会话——按 §3 的代码路径，它**不受** personal-core 限制） |

全局 4718 个会话的 preset 分布：cordis 2540 / standard 1737 / (no-row) 381 / chief 39 / minimal 8 / computer-use 3 / 其余 10 个未归类（值不属于上述六类，未逐一展开）。

### 2.3 子会话 preset 归属机制（实证）

**判定：子会话继承父/根会话的 preset，不随 cwd 改变。** 四组独立数据交叉验证：

1. 本会话：lead（根，cordis）→ 我（cordis，系统提示即 cordis 人设）。
2. D:\DSH助理：chief 顶层 → assistant_dispatch 子会话全部 chief（13/13）。
3. RSI envevo：树根顶层 minimal（session-653e48f1-…）→ 7 个 worker 全部 minimal。
4. RSI rsipoc：根 standard → Wrk1..5 全部 standard；而 D:\Codes\DSH小插件 根 cordis → 205 个子会话全部 cordis。

机制佐证：`subagent` 工具 schema 本身没有 preset 参数（本会话工具面自证）；`tree_dispatch` 的 `assignee.preset` 在工具文档中自述「accepted by the schema but is not applied to the child session」。精确到代码行的继承实现未逐行核验（asar 只读、`dsh-tool-subagent` 源码未展开，§8）。

限制说明：①381 个 (no-row) 旧会话的当时 preset 不可恢复（agentPreset 投影行晚于它们创建）；②projcache 的 agentPreset 行是「最后一次落盘的值」，若会话中途换 preset 以最新值为准（本次未观察到此类样本）；③本次枚举只覆盖 projcache 里有的会话。

---

## 3. Q3：personal-core 的限制到底作用在谁身上

### 3.1 判定核心：`isAssistantRegion`（cwd 判定）

`D:\Codes\DSH小插件\plugin-personal-core\lib\assistant-scope.js`：

- `isAssistantRegion(agent, config, workingDirectory)`（L77-82）：**`canonical(agent cwd) === canonical(config.assistant_workspace)`**；cwd 为 null 或配置为空 → false。路径规范化（大小写/分隔符）后精确相等——不是「前缀包含」，`D:\DSH助理子目录` 不算。
- `config.assistant_workspace` 实配 = `D:\DSH助理`（桌面 profile `cordis.patch.yml:1083`）。
- `isChiefPresetAgent`（L65-67，preset==='chief'）在 P7.2 后**不再**单独构成区域（L69-76 注释记录 2026-12-10 用户裁决 m15138：防跨区误伤）；现在只用于双向桥的门控（§3.4）。
- 入口包装 `index.js:155`：`const isAssistantRegionAgent = (agent) => isAssistantRegion(agent, config, workingDirectory)`。

### 3.2 fs 写 guard（`fs_guard_writes`，实配 true：profile `cordis.patch.yml:1329`）

`plugin-personal-core\index.js:400-424` 注册 `ctx.tools.guard`，回调关键行 **L417**：

```js
isAssistantRegionAgent(execution?.agent) ? fsWriteGuard(execution) : undefined,
```

⇒ 非参谋长区域会话返回 undefined（不限制）。`fsWriteGuard`（`lib\fs-guard.js:105-123`）只检查 `WRITE_TOOL_NAMES`（L11-24）：`write_file / write_files / edit_file / apply_patch / patch_file / delete_file / remove_file / move_file / rename_file / copy_file / create_directory / mkdir`——**全是旧代工具名，不含现行 `write`/`edit`**（现行工具面实测见 §5）。允许根 = extraRoots（dispatch allow_cwd_roots + 项目册 roots，L98-103）+ 参谋长工作区 + `%USERPROFILE%\personal-core`。**真实拒绝文案出处 = `lib\fs-guard.js:119`**：「只能修改参谋长工作区（…）、记忆目录（…）或已登记项目目录；拒绝写入：…」——但按上面的工具名集合，该文案对现行 `write`/`edit` 工具根本触发不到（残留缺口，§6.1）。

### 3.3 exec guard（`allow_exec`，实配 true：profile `cordis.patch.yml:1330`）与 tools.restrict（`disabled_tools`）

exec guard（`index.js:429-450`，作用于 `SESSION_TOOL_NAMES` L166-170 = read/write/edit/glob/grep/pwsh/working_directory/todo_write/ask_user_question/web_search/web_fetch/load_workspace_dependencies，及 `EXEC_TOOL_NAMES` L174-178 = pwsh/bash/terminal_*）：

- **L436**：`if (!isAssistantRegionAgent(execution?.agent)) return undefined` —— 非参谋长区域直接放行；
- L437-440：`allow_exec !== true` 且 EXEC 类工具 → 拒绝，文案 L439「[personal-core] 参谋长执行权未开启：设置页「允许参谋长执行命令」打开后才可调用「…」」；
- L442-443：工具在 `disabled_tools` → 拒绝「工具「…」已在设置页关闭（会话内置工具，执行级阻断）」。

`tools.restrict`（`index.js:503-526`，触发于 agent/created 与 settings 变更）：

- **L506**：`if (!agent || !isAssistantRegionAgent(agent) || typeof agent.ctx?.tools?.restrict !== 'function') return` —— 非参谋长区域不装 restrict；
- L519：deny = `disabled_tools`（68 个 `ma_*` + 6 个 `rsi_*`）∪（`allow_exec` 为 false 时再加 EXEC_TOOL_NAMES），与该会话可限制工具集求交；
- L526：`agent.ctx.tools.restrict({ deny })`。

### 3.4 双向桥门控（对照项）

`index.js:160-162`：`dialogWhen = (isChiefAgent || isRootAgent) && !isToolDisabled` —— 桥接工具（assistant_session_read/send）按**用户裁决**仍保留「chief preset 或第一层会话（isRootAgent，`assistant-scope.js:92-96`）」门控；`session_send_allow_workspaces`（profile L1333）在 P7.4 已**不再参与判权**（`lib/tools/dialog.js` 仅把它读给设置页展示，`resolveTarget` 不做工作区过滤）——属历史配置残留，写在这里防止误读。这是**有意设计**（P7.4 全局桥），不是越界。

### 3.5 单测与历史佐证

`selfcheck\bridge-scope.test.mjs:29-40`：preset=chief + cwd=`C:\other` → false（不受限）；cwd=`D:\DSH助理` → true；小写 `d:\dsh助理` → true（canonical 归一）；preset=chief 无 cwd → false；cwd=`D:\Codes\DSH小插件` → false。`docs\27-g1-dialog.md:266` 记录热修叙事：fs guard 原为「所有会话同一套规则」，属真实越界，P7.2 起包裹 `isAssistantRegionAgent`。

### 3.6 判定

**证明成立：非 `D:\DSH助理` 区域的会话不受本项目三道限制**（fs guard L417 / exec guard L436 / restrict L506 三处全部以 `isAssistantRegionAgent` 为前置开关）。旁证：本会话 cwd=`D:\Codes\DSH小插件`，pwsh 全程多次成功执行、185 工具无缺失、未见过任何 personal-core 拒绝文案（§5）；RSI 区域同理（`isAssistantRegion` 只认 `D:\DSH助理`，RSI 完全不在比较范围内）。残留问题见 §6.1/§6.2。

---

## 4. Q4：RSI 区域会话「没有 bash/shell 但有终端权限」是否正常

**判定：正常（DSH 配置组合的预期行为），与 personal-core 无关，配置可改。**

先分顶层与子会话：RSI 的会话绝大多数是 standard/cordis（有 pwsh、有文件读写、有 web——它们并没有「没有命令执行」）；用户观察到的「只有终端权限」的那批，是 **minimal preset** 的 envevo 树（1 个顶层树根 + 7 个 worker，2026-11-28，§2.2）。逐因拆解：

1. **「没有 bash/shell」是工具命名与平台门控，不是权限被剥夺**：Windows 上 DSH 的命令执行工具叫 `pwsh`（dsh-tool-pwsh）；bash 变体在所有 preset 里 win32 一律 disabled（`standard.patch.yml:21-26` 等）。不存在名为 `bash`/`shell` 的工具，所以任何 Windows 会话「找不到 bash」都是常态。
2. **minimal preset 本来就只挂终端**：`minimal.patch.yml:17-23`（tool-fs 读/写/编辑全关，仅 readImage）+ L34-78（persistent-shell：dsh-terminal pty + terminal-pwsh + persistent-pwsh，Windows 激活）。没有一次性 pwsh、没有 web、没有派发——这是宿主自带的极简执行面设计，envevo 树当年选它做探测 worker。
3. **「有终端权限」来自全局 terminal bundle**：`dsh-experimental-terminal-bundle\cordis.patch.yml:1-15` 全局挂载（profile `package.json:17`），与 preset 无关，所有会话（包括 minimal）都有 `terminal_*`。
4. **personal-core 越界可能性：排除**。三道闸只认 cwd≡`D:\DSH助理`（§3），RSI 区域完全不在范围内；且这些 minimal 会话的 sandbox/审批本来就是 danger-full-access/never（projcache 实测），说明连权限层都没被动过。

配置可改：若想让 RSI 树 worker 也有一次性 pwsh/文件读写，正确做法是让树根/父会话用 standard 或 cordis preset（子会话继承，§2.3），或在 profile patch 里按 id 覆盖 minimal preset 的 `config.plugins` 补行（§6.3）；**不要**指望改 cwd 或 personal-core 开关——它们与此无关。

---

## 5. Q5：最小实证（本会话自检，只读）

- `self_spec`：session f6d74bf1、模型 zai-coding-cn/glm-5.3、权限 danger-full-access / 审批 never、cwd `D:\Codes\DSH小插件`。
- `cordis_inspect_query → Tool.listTools`（宿主 Tool provider）：**185 个工具**在册，含 pwsh、terminal_*、read/write/edit/glob/grep、web_search/web_fetch、subagent/subagent_fork/workflow、present、session_search 族、tree_*/flow_*/keeper_*、ma_*、rsi_*、mroute_*、assistant_*、compress/decompress 等——与「cordis preset 级 ∪ 全局 bundle 级」的合成模型吻合。
- `pwsh` 实际执行：本审计全程几十次调用成功（含 projcache 聚合、profile/plugin 文件枚举）——非参谋长区域会话命令执行不受任何 personal-core 拦截的活体证据。
- 顶层 vs 子会话对比：本会话为子会话（cordis，继承 lead），其工具面与同为 cordis 的顶层会话无差异（工具面由 preset + 全局 bundle 决定，与层级无关；层级只影响桥接类工具的第一层门控，§3.4）。未打开 terminal_* 实例（保持只读纪律，且 listTools 已证明其在册）。

---

## 6. Q6：建议清单与残留风险

### 6.1 personal-core 侧（代码级，建议修）

1. **fs-guard 工具名过期**：`lib\fs-guard.js:11-24` 的 `WRITE_TOOL_NAMES` 全是旧名，现行 `write`/`edit` 不在其列 ⇒ `fs_guard_writes` 的「只能修改参谋长工作区」路径限制对当前工具面**实际失效**（对参谋长区域会话也是如此；本会话工具面是直接证据）。建议补 `write`/`edit`（及 PATH_KEYS 适配）。注意修的时候 exec guard L442-443 与 restrict 已经能按工具名开关，但**没有路径范围检查**——路径检查只有 fs-guard 这一处。→ **2026-12-11 已修（P7.5.1）**：补 `write`/`edit`/`multi_edit`，新增回归测试 `selfcheck/fs-guard.test.mjs`「denies the current write/edit tool names too」；`selfcheck 253/253`。
2. **注释漂移**（不改行为但误导维护者）：`index.js:400` 注释仍写「preset chief 或参谋长工作区会话」；`plugin-personal-core\cordis.patch.yml:5-6` 注释「Tools and the fs guard are scoped to `chief`」；`lib\config-schema.js:30`「tools.restrict({deny}) 对 chief 会话生效」。P7.2 后实际语义都是「参谋长区域（cwd）」，建议统一勘误。
3. **chief preset 缺 compaction 组**：对照 `standard.patch.yml:72-88`，chief 的 plugins 没有 compaction ⇒ 参谋长长会话无自动压缩/工具结果裁剪，上下文膨胀风险。建议补组。
4. **chief preset 的 tool-fs-search 必须显式 `sampleOverCapGlobResults: false`**（`plugin-personal-core\cordis.patch.yml:36-39` 注释：DSH 0.2.2-rc.5 起该开关无默认值，缺省会让**整个 preset 激活失败**）。维护时勿删此行。

### 6.2 环境侧（残留风险，建议清理）

1. **`tmp\chief-test` 重复 preset id**：`C:\Users\sir_c\.dsh\profiles\desktop\node_modules\@local\dsh-chief-test` → `D:\Codes\DSH小插件\tmp\chief-test`（P2.0 spike 残留）声明了与正式 chief **重复的 preset id=chief**（order 3）并全局 disable personal-core。它不在 profile bundles 列表内所以当前不加载、无影响；但一旦被误加进 bundles 会顶掉正式 chief。建议删除该 @local 链接或改 id。
2. **computer-use preset 来源未定位**（3 个旧会话引用）：低优先级遗留，若再见到可顺藤查历史 bundles 变更记录。
3. profile `dependencies` 里的 `@local/dsh-nanju-core`/`dsh-nanju-ui` 已停用但仍在依赖里（不在 bundles）——同属无害残留。

### 6.3 「想让某工作区会话拥有/去掉某类工具」的正确改法

| 想改什么 | 正确落点 | 说明 |
|---|---|---|
| 某个 preset 的工具组合 | preset 的 `plugins` 列表 | 三种途径：① Web 预设编辑器（保存即写 profile patch 按 id 覆盖 `config.plugins`，见 `standard.patch.yml:1-3` 头注释）；② 直接在桌面 profile `cordis.patch.yml` 写同 id 行覆盖；③ 自带 preset 不动、fork 一个新 preset。**不要**直接改 asar 内文件（只读且升级即失）。 |
| 新会话默认 preset | `agent-preset-registry` 的 `selectedDefault`（profile `cordis.patch.yml:1351-1355`） | 只影响**新开顶层**会话；已存在的会话与其子会话不变。 |
| 子会话工具面 | 父/根会话的 preset | 子会话继承父 preset（§2.3），`subagent` 无 preset 参数、`tree_dispatch` 的 `assignee.preset` 不生效——想让 worker 有 pwsh 就让根会话用 standard/cordis。 |
| 全局加/去某类工具（所有 preset） | 对应 bundle 的全局 insert 行（如 terminal bundle）或增删 profile bundles | 影响所有会话，慎用。 |
| 参谋长的限制范围/力度 | personal-core 配置：`assistant_workspace`（L1083）/`disabled_tools`（L1088）/`fs_guard_writes`（L1329）/`allow_exec`（L1330）/`session_send_allow_workspaces`（L1333） | P7.2 后这些只作用于 cwd≡`D:\DSH助理` 的会话；想让别的区域受限需移动 `assistant_workspace` 或改代码判定。 |

---

## 7. 证据清单

**桌面 profile**
- `C:\Users\sir_c\.dsh\profiles\desktop\package.json:6-38`（33 个 bundle；L17 terminal bundle；L52 @local/dsh-personal-core link）
- `C:\Users\sir_c\.dsh\profiles\desktop\cordis.patch.yml`：L29-34（agent-default-model：opencode/deepseek-v4.1-flash/reasoningEffort max）；L303-307（subagent maxDepth 5）；L328-345（harness-rsi workspaceRoot D:/codes/RSI/dsh-harness-rsi）；L1079-1350（personal-core 实配：L1083 assistant_workspace、L1088-1166 disabled_tools 68 ma_*+6 rsi_*、L1167-1327 tools_catalog 167 名、L1329 fs_guard_writes:true、L1330 allow_exec:true、L1333 session_send_allow_workspaces）；L1351-1355（agent-preset-registry default:standard / selectedDefault:chief）
- `C:\Users\sir_c\.dsh\profiles\desktop\node_modules\@local\dsh-chief-test` → `D:\Codes\DSH小插件\tmp\chief-test\cordis.patch.yml`（重复 preset id=chief）

**宿主 asar（read 工具直读）**
- `dsh\node_modules\@deepseek-ai\dsh-web-app\presets\standard.patch.yml`（L5-9 声明；L21-26 bash/pwsh 平台门控；L27-35 fs/搜索；L36-46 jobs/schedule/skill；L51-71 plan-mode；L72-88 compaction；L89-116 delegation；L117-127 ask/todo/web；L128-137 present/office/manager/market）
- `…\presets\ptc.patch.yml`（L5-9；L108-115 workflow 双 disabled；L127-128 tool-executor-ptc）
- `…\presets\minimal.patch.yml`（L5-9；L17-23 tool-fs 全关；L24-33 compaction；L34-78 persistent-shell：L42-44/47-49 bash 变体 win32 disabled、L60-68 pwsh 变体 win32 激活）
- `…\presets\cordis.patch.yml`（L5-9；L12-17 persona「customize DeepSeek Harness itself」；L24-29 bash/pwsh 门控；L124-125 tool-cordis；L135-140 manager/market）
- `dsh\node_modules\@deepseek-ai\dsh-experimental-terminal-bundle\cordis.patch.yml:1-15`（全局 terminal_* 挂载，preferredShells win32→pwsh）
- `dsh\node_modules\@deepseek-ai\dsh-web-app\cordis.patch.yml:115-194`（session/job/terminal-controller、schedule、mcp-manager、webserver 等全局行）

**personal-core（本项目）**
- `plugin-personal-core\cordis.patch.yml`：L7-12 全局行；L13-19 preset-chief（L18 描述「无 GUI/Shell/代码执行」）；L21-31 指挥官 persona（L29「没有 Shell…用 assistant_dispatch 派给具备完整工具的子会话」）；L32-56 工具行（L36-39 sampleOverCapGlobResults 注释）；L57-60 orb-host
- `plugin-personal-core\index.js`：L155 isAssistantRegionAgent 包装；L160-162 dialogWhen；L166-170 SESSION_TOOL_NAMES；L174-178 EXEC_TOOL_NAMES；L400-424 fs guard（L417 区域开关）；L429-450 exec guard（L436 区域开关、L437-440 allow_exec 拒绝、L439 文案、L442-443 disabled 拒绝）；L465 disabledToolsNow；L503-526 applyToolRestriction（L506 区域开关、L519 deny 交集、L526 restrict 调用）
- `plugin-personal-core\lib\assistant-scope.js`：L65-67 isChiefPresetAgent；L69-76 裁决注释（m15138）；L77-82 isAssistantRegion；L92-96 isRootAgent
- `plugin-personal-core\lib\fs-guard.js`：L11-24 WRITE_TOOL_NAMES（旧名）；L98-103 allowedRoots；L105-123 fsWriteGuard；**L119 拒绝文案原文**
- `plugin-personal-core\lib\config-schema.js`：L30 注释（漂移）；L34 disabled_tools 默认 []；L43 fs_guard_writes 默认 true；L49 allow_exec 默认 false
- `plugin-personal-core\selfcheck\bridge-scope.test.mjs:29-40`（preset/cwd 组合断言）
- `plugin-personal-core\docs\27-g1-dialog.md:266`（P7.2 热修叙事）

**会话数据**
- `C:\Users\sir_c\.dsh\storages\session_projcache\sessions\*.json`（4718 个，聚合方法 §2.1；本会话=f6d74bf1-0ec0-4c0f-8068-86611098f85a.json）
- 实际工具调用：`self_spec`（§5）、`cordis_inspect_query Tool.listTools`（185 工具）、pwsh 全程成功执行

---

## 8. 未验证边界（如实声明）

1. **computer-use preset 的声明来源**：profile patch、@local 包、asar `dsh-web-app\presets\` 均未找到（`presets\computer-use.patch.yml` not found）；只有 3 个旧会话记录引用它。来源未定位，可能是历史安装过又移除的实验 bundle。
2. **子会话 preset 继承的精确代码行**：`dsh-tool-subagent`/`dsh-subagent` 源码未逐行核验（asar 内大文件，本审计以工具 schema 自述 + 4 组会话数据交叉实证代替）。若需要代码级证据，后续可定向读 `@deepseek-ai\dsh-tool-subagent\lib\index.js`。
3. **minimal/chief 会话的全局工具层实测**：结论（全局 bundle 工具对它们可见）来自注册架构推导 + chief 的 disabled_tools 设计反证（restrict 专门为参谋长区域藏 ma_*/rsi_*，说明这些工具默认对所有会话可见）；未实际打开一个 minimal/chief 会话核对其完整工具清单（超出只读纪律）。
4. **`(no-row)` 381 个旧会话的当时 preset**：agentPreset 投影行晚于会话创建，历史值不可恢复。
5. **profile patch 中段（L400-1078）**：多为各 bundle 的 config 覆盖（feishu/archify/mroute 渠道等），与 preset/工具面审计无直接关系，未逐行展开。
6. zstd 会话日志正文未读（只读沙箱无解压通道），以 projcache 等价字段替代（§2.1）。

---

*本报告由只读审计会话生成；唯一写入 = 本文件。*
