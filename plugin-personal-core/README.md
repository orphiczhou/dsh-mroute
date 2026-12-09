# personal-core — 冷静参谋长（P2.1 纯 host 内核）

DSH 里的「有记忆、有立场、有目标取向」的个人助手内核。它不替代模型，也不接管宿主；它把**项目册**、**目标/下一步**、**跨项目派发**和**长期记忆**拼成可日用的最小闭环。P2.1 起浮窗/聊天/`assistant_ui` 已删除（orb 融合计划，见 `docs/09-orb-fusion-plan.md` §4 P2.1）——本插件现在是**纯 host 内核**，Electron 壳与聊天界面由 orb 融合版承载；`lib/voice/` 注入器保留供 orb 复用。

- 版本：`0.6.2-p2.6`（P2.1 去 UI + P2.4 写 guard；P2.2 球融合；P2.3 工作区/会话面板；P2.4 搜索/折叠/时间；P2.5 按工作区新建会话 + 快照缓存；P2.6 会话行两行元信息 + 折叠 CSS 真缺陷 + 快照预热）
- 宿主：DeepSeek Harness 0.2.2-rc.5+
- 状态：**P0 已验收**；P1.0/P1.2 浮窗已交付并随后在 P2.1 下线（历史验收文档保留）；**P2.1 去 UI 化完成**；**P2.4 写 guard 已实现**（默认开，可用 `fs_guard_writes: false` 关）——`selfcheck 61/61` 全绿
- 设计：`docs/00-design.md`；验收：`docs/01-p0-acceptance.md`、`docs/02-p1-ui-acceptance.md`；P1.2 计划：`docs/05-p1.2-plan.md`；orb 融合：`docs/09-orb-fusion-plan.md`；会话面板与「+」新建：`docs/12-p2.4-session-pane.md`
- 设置页命名空间修复：`docs/fix-2026-12-07-settings-namespace.md`

## 它是什么

一个 **在 `D:\DSH助理` 工作区生效** 的参谋长人格 + 七个工具：

| 工具 | 用途 |
|---|---|
| `assistant_project` | 项目册：list / add / focus / update / remove，合并展示 DSH 工作区 |
| `assistant_goal` | 给项目设目标与下一步（set / show / clear） |
| `assistant_run` | 在项目目录派一个执行子会话（spawn，cwd=项目路径） |
| `assistant_continue` | 给该项目上一个执行子会话续聊 |
| `assistant_remember` | 记事实/偏好/决定/立场（默认 candidate，`confirm=true` 才进「已确认记忆」） |
| `assistant_recall` | 关键词 + 时间衰减检索记忆 |
| `assistant_brief` | 一屏看：当前聚焦、项目清单、记忆统计、资源提示 |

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
node --test selfcheck/*.test.mjs   # 61/61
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
    tools/                 # 七个 assistant_* 工具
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

## 许可

MIT。插件自研；调研参考 DeepSeek 官方 superagent prototype、droy、dsh-world、dsh-living 等公开项目，仅借鉴设计，不复制实现。
