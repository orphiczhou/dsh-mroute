# personal-core — 冷静参谋长（P2.1 纯 host 内核）

DSH 里的「有记忆、有立场、有目标取向」的个人助手内核。它不替代模型，也不接管宿主；它把**项目册**、**目标/下一步**、**跨项目派发**和**长期记忆**拼成可日用的最小闭环。P2.1 起浮窗/聊天/`assistant_ui` 已删除（orb 融合计划，见 `docs/09-orb-fusion-plan.md` §4 P2.1）——本插件现在是**纯 host 内核**，Electron 壳与聊天界面由 orb 融合版承载；`lib/voice/` 注入器保留供 orb 复用。

- 版本：`0.9.32-p7.13.1`（P2.1 去 UI + P2.4 写 guard；P2.2 球融合；P2.3 工作区/会话面板；P2.4 搜索/折叠/时间；P2.5 按工作区新建会话 + 快照缓存；P2.6 会话行两行元信息 + 折叠 CSS 真缺陷 + 快照预热；P3.2 思考块 3 行折叠预览，见 `docs/16-p4-think-fold.md`；P4 六项见 `docs/17-p4-plan.md`；0.9.2-p4.3 = 会话列表隐藏已归档会话，见 `docs/fix-2026-12-09-archived-sessions.md`；0.9.3-p4.4 = 浮窗只列参谋长工作区会话、行点击切换（watermark 重放修复）、上下文百分比、移除额度入口，见 `docs/24-p5-session-list.md`；0.9.4-p6.1（P6）= 语音五项修复 + 界面九项整改（停止按钮入 composer、上下文圆环、钉住黏性、模型下拉外点收起、按钮圆角统一、关闭圈选手柄），见 `docs/25-p6-ui-voice.md`；0.9.5-p6.2 = 设置页「工具开关」（初版，13 个 `assistant_*`）+ 修复「指挥官」预设因 `tool-fs-search` 缺 `sampleOverCapGlobResults` 导致的加载失败，见 `docs/25` §5；0.9.6-p6.3 = P6.3 五项界面/语音修复（上下文百分比回到顶栏第一行、字体药丸贴合、思考中保留语音+停止按钮、手钉不再被宿主空闲解除、右 Alt 不再激活原生菜单/劫持键盘），见 `docs/26-p6.3-ui-voice-fixes.md`；0.9.9-p6.6 = 工具开关覆盖真实工具面（168 项 11 组 + 搜索，host 扫描 `tools_catalog`、chief 会话 `tools.restrict` 生效；修 HMR 事务内定时写配置失败），见 `docs/26` §6；0.9.32-p7.13.1 = 修复 DSH 0.3.0 鉴权层导致 helper→host 全部 401（语音/会话/用量/头像），见 `docs/32-p7.13.1-helper-auth-401.md`）
- 0.9.32-p7.13.1 = 修复 DSH 0.3.0 鉴权层导致 helper→host 全部 401（语音、会话/项目抽屉、上下文用量、头像/附件均受影响）：路由级 auth 对 helper token 放行，见 `docs/32-p7.13.1-helper-auth-401.md`
- 宿主：DeepSeek Harness 0.2.2-rc.5+
- 状态：**P0 已验收**；P1.0/P1.2 浮窗已交付并随后在 P2.1 下线（历史验收文档保留）；**P2.1 去 UI 化完成**；**P2.4 写 guard 已实现**（默认开，可用 `fs_guard_writes: false` 关）；**P4 六项已交付**；**P7.1（0.9.15-p7.1）**：跨会话对话桥（read/send，双向、dry-run 默认、审计+限流+来源标记，作用域仅参谋长/对端根会话，见他处会受限的执行开关不再跨区）——`npm run check` exit 0、`selfcheck 247/247` 全绿（P4 审计修复见 `docs/17-p4-plan.md` §9.1；浮窗会话列表改造见 `docs/24-p5-session-list.md`；跨会话桥见 `docs/27-g1-dialog.md`）
- 设计：`docs/00-design.md`；验收：`docs/01-p0-acceptance.md`、`docs/02-p1-ui-acceptance.md`；P1.2 计划：`docs/05-p1.2-plan.md`；orb 融合：`docs/09-orb-fusion-plan.md`；会话面板与「+」新建：`docs/12-p2.4-session-pane.md`；P4 思考块折叠：`docs/16-p4-think-fold.md`；浮窗会话列表/上下文百分比：`docs/24-p5-session-list.md`；P6 界面与语音：`docs/25-p6-ui-voice.md`
- 设置页命名空间修复：`docs/fix-2026-12-07-settings-namespace.md`；会话列表隐藏已归档会话：`docs/fix-2026-12-09-archived-sessions.md`

## 它是什么

一个 **在 `D:\DSH助理` 工作区生效** 的参谋长人格 + 十三个工具（值守默认关闭时活树 12 个，开启 watch 后 13 个）：

| 工具 | 用途 |
|---|---|
| `assistant_project` | 项目册：list / add / focus / update / remove，合并展示 DSH 工作区 |
| `assistant_goal` | 给项目设目标与下一步（set / show / clear） |
| `assistant_dispatch` | 跨项目派发子会话（模型/权限/隔离由配置约束） |
| `assistant_run` | 在项目目录派一个执行子会话（spawn，cwd=项目路径） |
| `assistant_continue` | 给该项目上一个执行子会话续聊 |
| `assistant_remember` | 记事实/偏好/决定/立场（默认 candidate，`confirm=true` 才进「已确认记忆」；同时写当日 daily） |
| `assistant_recall` | 关键词 + 时间衰减检索记忆 |
| `assistant_brief` | 一屏看：当前聚焦、项目清单、记忆统计、人设文件状态、资源提示 |
| `assistant_skill` | 技能管理：list / create / update / read / confirm / reject / delete（内容变更回落 pending） |
| `assistant_skill_index` | 返回技能索引（name + 描述 + status） |
| `assistant_skill_run` | 运行已确认技能目录内的脚本（`confirm:true` + `confirmed` + realpath 目录内 + 超时 5–120s + 审计行） |
| `assistant_watch` | 值守 watcher：文件变化 / 任务失败 / 子会话 / goal / 计划巡检 |
| `assistant_lan` | 局域网调度只读转发（health / status / workers / tasks） |

（P2.1 前 `assistant_ui` 曾提供独立浮窗 show/hide/status，已删除。）

身份注入是**条件式**的：只有有效 cwd 等于 `assistant_workspace`（缺省 `D:\DSH助理`）的会话才注入；普通项目会话只共享工具，不会被参谋长的立场/记忆污染。

## 安装

插件已以 `@local/dsh-personal-core` link 方式装入 desktop profile：

```powershell
# 源码目录
D:\Codes\DSH小插件\plugin-personal-core

# profile 安装形态（bundle + junction）
C:\Users\sir_c\.dsh\profiles\desktop\node_modules\@local\dsh-personal-core
```

首次启动会自动创建：

```
C:\Users\sir_c\.dsh\personal-core\
  persona\SOUL.md          # 立场与风格
  persona\IDENTITY.md      # 身份
  persona\RELATIONSHIP.md  # 与用户的关系
  projects.json            # 项目册
  memory.jsonl             # 记忆（append-only）
```

人设文件可直接改；插件只在缺失时写默认，不覆盖用户改动。

## 浮窗已下线（P2.1）

P1.0/P1.2 的独立 Electron 浮窗、浮球、托盘与 `assistant_ui` 工具已按 orb 融合计划（`docs/09-orb-fusion-plan.md` §4 P2.1）删除：不再启动任何 Electron，全机单球由 orb helper 承载。历史设计与验收记录见 `docs/02-p1-ui-acceptance.md`、`docs/05-p1.2-plan.md`。`lib/voice/`（injector.js / injector.ps1 / voice-gesture.js）保留，供 orb 融合版做语音输入。

> 设置页可见性依赖 Config 至少一个 `.volatile()` 字段；新增设置字段时不要全用普通字段，否则 `dsh-settings.describe()` 不会收录该命名空间。

## 用法

1. 在 DSH 里打开 `D:\DSH助理`（参谋长工作区）新建会话。
2. 系统提示会自动带：身份、立场、关系、当前聚焦、已确认记忆。
3. 常用流程：

```text
assistant_project add path=D:\Codes\某项目 title=某项目
assistant_goal set project=某项目 goal="..." next="..."
assistant_run project=某项目 task="只读检查 X，回报结论与证据"
assistant_brief
assistant_remember text="用户偏好：先结论后依据" confirm=false
assistant_recall query="偏好"
```

4. 子会话完成会自动回到参谋长会话；同一参谋长会话内可用 `assistant_continue` 续聊。

## 设计边界（P0）

- **不做**宿主 goal 注入：`ctx.goals` 是会话级，项目目标存在项目册。
- **不做**额度 HTTP：`assistant_brief` 只给资源提示句；实时余额用 `quota_refresh` / `mroute_dispatch_plan`。
- **不做**向量检索：召回是关键词 + 时间衰减，宁缺勿滥。
- **跨参谋长会话续聊有限制**：`ctx.subagents.sendMessage` 只允许同一棵 subagent 树；换一个参谋长会话后，对旧会话创建的子会话续聊会报「不是当前参谋长会话创建的」。P1 用 `ctx.agents.resume` 兜底。
- 普通项目会话不注入参谋长人格，只共享项目册/记忆工具。

## 自检

```powershell
cd D:\Codes\DSH小插件\plugin-personal-core
npm.cmd run check            # node --check 全部保留文件
node --test selfcheck/*.test.mjs   # 247/247
```

## 目录

```
plugin-personal-core/
  index.js                 # 插件入口：inject / Config / apply
  cordis.patch.yml         # bundle 声明
  lib/
    config-schema.js       # Config（assistant_workspace / identity_scope / memory_boot_chars）
    paths.js               # $DSH_HOME/personal-core 路径 + 原子写
    projects.js            # 项目册存储
    memory.js              # 记忆存储 + boot 块 + 召回评分
    persona.js             # 人设读取 / 身份块 / 聚焦块 / 记忆块
    assistant-scope.js     # 有效 cwd 判定（workingDirectory 投影优先）
    tools/                 # assistant_* 工具（核心 8 + 技能 3 + 值守 1 + LAN 1）
    voice/                 # 语音注入器（injector.js / injector.ps1 / voice-gesture.js，供 orb 复用）
  persona/                 # 默认人设（首次复制到 $DSH_HOME）
  selfcheck/               # node:test
  docs/
    00-design.md
    01-p0-acceptance.md
    02-p1-ui-acceptance.md
    05-p1.2-plan.md
    fix-2026-12-07-settings-namespace.md
    briefs/
  files 清单只含运行面（tmp/ 与测试不发布）
```

## 原生依赖与源码安装注意

本插件的语音面（`lib/voice/`，供 orb 融合版复用）涉及原生模块：`koffi`（FFI）、`node-cpal`（音频采集）、`sherpa-onnx-node`（本地 ASR）。从源码安装（`dsh plugin add github:...`）在 pnpm 11 下可能遇到两个已知点：

- 需要构建脚本的原生依赖会触发 `ERR_PNPM_IGNORED_BUILDS`，并且会卡住**该 profile 后续所有** `dsh plugin add`（不限于本包）。解法是在 profile 的 `pnpm-workspace.yaml` 加 `allowBuilds: { koffi: true, node-cpal: true, sherpa-onnx-node: true }`（pnpm 11 已弃用 `onlyBuiltDependencies`）。
- 不装语音依赖不影响核心功能：项目册 / 记忆 / 值守 / 跨会话桥等纯 JS 路径照常工作，语音入口会降级提示。

## 许可

MIT。插件自研；调研参考 DeepSeek 官方 superagent prototype、droy、dsh-world、dsh-living 等公开项目，仅借鉴设计，不复制实现。
