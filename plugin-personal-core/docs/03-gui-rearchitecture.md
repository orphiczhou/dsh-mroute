# 参谋长 GUI 重构（P1.1 决策）

日期：2026-12-07
状态：方向已由用户裁决，待实施

## 1. 用户裁决（原文要点）

- 参谋长设置页面**不要独立悬浮窗口**，做到 DSH 设置里。
- 和用户沟通的 GUI **用悬浮球插件项目来改造**：把悬浮球项目拆了，作为参谋长项目对用户的 GUI。
- 派活要作为一个**工具**，在参谋长 GUI 的沟通会话里提炼和调用，而不是让人在专用界面建立任务。

## 2. 结论

P1.0 的「独立仪表盘浮窗 + 快速派活表单」作废。目标架构改为：

```
DSH 主窗口
├─ 设置 → 参谋长        ← personal-core 的 settings.section（项目册/目标/记忆/人设/GUI）
├─ 参谋长对话 GUI        ← 悬浮球（球 + 展开面板 + 会话/流式/工具卡/提问卡）
│     └─ 用户只说目标；参谋长在会话里调用 assistant_run / assistant_continue 派活
└─ 普通 DSH 会话

Host（personal-core）
├─ persona / memory / projects / goals
├─ 7 个工具（含 assistant_run / assistant_continue）
└─ GUI host（收编自 orb：helper 生命周期、会话、路由、权限/模型）
```

职责边界：

- **personal-core 是本体**：人设、记忆、项目册、目标、派活工具、会话上下文。
- **GUI 是壳**：只负责聊天呈现（球、面板、流式、工具卡、提问卡、附件），不承载项目/任务表单。
- **设置只进 DSH 设置**：不再有 `assistant_ui` 的 dashboard 页面，也不在球里做参谋长设置页。
- **派活唯一入口是工具**：用户在对话里说「把这个派给 DSH小插件」；参谋长判断后调用 `assistant_run`。GUI 不出现「新建任务」表单。

## 3. 为什么不能直接复用 orb 现状

orb 的聊天会话硬编码 `agentPreset: 'computer-use'`：

- `plugin-orb-quota/packages/host/src/orb.ts:1118`（首次创建会话）
- `plugin-orb-quota/packages/host/src/orb.ts:2628`（另一条会话创建路径）

`computer-use` 预设的系统提示会把会话定义成 Computer Use 操作员；personal-core 再叠加「冷静参谋长」身份会冲突。接管前必须把预设切成参谋长专用预设（或 `standard` + personal-core 身份段），并把 orb 的 workspace 指到 `D:\DSH助理`。

orb 的 settings 本身已经是 DSH `settings.section`（order 25，`plugin-orb-quota/packages/client-settings/client.js:3236`），所以「设置进 DSH」有现成形态；personal-core 需要新增自己的 section，而不是复用独立窗口。

## 4. 迁移步骤

### A. 接管现装 orb（先验证交互）

1. 停用 personal-core 浮窗（`ui_enabled` 默认改 false；删除自动启动）；保留 `assistant_ui` 的 `status` 作为只读诊断，去掉 show/hide 的必要性。
2. orb 配置 workspace 指向 `D:\DSH助理`；把 `agentPreset` 从 `computer-use` 改为参谋长预设（先 `standard`，验证身份段是否生效）。
3. 确认参谋长身份/记忆注入在 orb 会话出现；确认 `assistant_run` 在 orb 会话工具面可见。
4. 隐藏/停用 orb 的配额与 Computer Use 专属 UI（配额卡、GUI 工具入口），保留聊天壳。
5. 真机验收：在球里说「把 P0 文档整理任务派给 DSH小插件」，参谋长调用 `assistant_run`，球里出现工具卡与完成回执。

### B. 物理收编（终态）

1. 把 orb 的 `packages/host`（orb.ts/routes.ts/history.ts/preferences.ts 等）与 `packages/helper`（Electron 主进程 + assets）收进 `plugin-personal-core/gui/`。
2. 删除 quota-feeder、Computer Use 专属工具/浮层/语音等不需要的部分；保留会话、流式、工具卡、提问卡、附件、权限 chip、模型选择。
3. 将宿主插件名/insert id 改为 `personal-core-gui`；与 personal-core 同一 bundle 安装。
4. 卸载 `dsh-orb-quota`，确保 `dsh-quota-multi` 不受影响（quota 面板仍独立）。
5. 回归 P0/P1 的 33 项 selfcheck 与真机对话。

## 5. 风险与未决

- **orb 代码体量大**：`orb.ts` 138KB、`routes.ts` 32KB、`history.ts` 39KB、`shell.js` 124KB；物理收编要分阶段，不能一次改完。
- **预设耦合**：`computer-use` 预设还影响权限、模型、后台 `code_agent`；切 `standard` 后要验证 orb 的会话创建/权限 chip/模型选择仍工作。
- **回执路由**：跨参谋长会话 resume 后，子会话完成回执可能仍回原会话；P1.1 先接受，P1.2 再做回执重路由。
- **GUI 与 DSH 主窗口的关系**：球是独立 Electron 进程，但会话数据来自 DSH Host；不要复制一套会话存储。

## 6. 验收口径（P1.1）

1. DSH 设置里出现「参谋长」分区，可改工作区/身份范围/记忆上限/GUI 开关。
2. personal-core 不再自动弹出独立仪表盘。
3. 悬浮球面板能与参谋长对话，系统提示含「## 你是谁 / ## 立场与风格 / ## 与用户的关系」。
4. 对话中派活由参谋长调用 `assistant_run`，无专用派活表单。
5. 项目册/目标/记忆仍可在设置页查看，且与工具读写同一份文件。
