# P1 独立浮窗验收记录

日期：2026-12-07
插件：`@local/dsh-personal-core 0.2.0-p1.0`
宿主：DeepSeek Harness 0.2.2-rc.5（desktop profile，GUI 端口 31343）

## 1. 交付范围

P1.0 只做「参谋长独立浮窗 + 快速派活」，不复制 DSH 聊天界面：

- Host 半新增 `lib/ui/*`：`webServer` 前缀路由 `/.personal-core`、一次性 token、loopback HTTP。
- Electron 壳复用 orb 已缓存的 Electron 44，不新增运行时下载；`helper.cjs` 只开窗，不暴露 Node。
- 页面 `page.html`：参谋长官话、在线状态、当前聚焦、目标/下一步、项目册、记忆统计、快速派活、最近派发、打开主窗口。
- `assistant_ui` 工具：`show` / `hide` / `status`。
- 快速派活父会话 = 当前活着的参谋长会话；没有则浮窗明确提示先开参谋长会话，不创建隐式会话。
- 跨参谋长会话续聊：`assistant_continue` 同树走 `sendMessage`，跨树捕获授权错误后降级 `agents.resume` + `followup`。

## 2. 验收证据

### 2.1 代码与单测

```text
node --check index.js / lib/ui/service.js        通过
node --test selfcheck/*.test.mjs                 33 pass / 0 fail
```

新增测试：`selfcheck/ui.test.mjs`（状态/在线/聚焦/恢复路径）、`selfcheck/continue.test.mjs`（同树、跨树降级、失败文案）。

### 2.2 浮窗运行

`assistant_ui status` 实机输出：

```text
浮窗：运行中
参谋长会话：在线（session-b3dcab8b-3c61-4f8b-a9b2-9630420f7cc9）
聚焦项目：DSH小插件
参谋长工作区：D:\DSH助理
端口：31343
```

窗口标题：`参谋长 · Personal Core`；窗口尺寸 436×728。
页面渲染证据（PrintWindow 抓图）：`C:\Users\sir_c\AppData\Local\Temp\personal-core-online-final2.png`，可见「参谋长 / D:\DSH助理 / 在线 / 独立浮窗 · 只读状态 + 快速派活 / 当前聚焦 DSH小插件 / 快速派活」。`shot3`、`shot5` 为窗口刚出现时的中间态。

### 2.3 在线判定修复

首轮浮窗一直显示「离线」。两个真缺陷：

1. `createUi(ctx, { config, ... })` 没把 `ctx` 传进 `deps`，`buildState` 里 `findAssistantAgent(undefined, ...)` 永远取不到会话。
2. 插件 `inject` 未声明 `agents`，直接访问 `ctx.agents` 抛 `cannot get property "agents" without inject`。

修法：`deps` 补 `ctx`；`inject` 加 `agents`；`findAssistantAgent` 用 `ctx.get('agents')` 兜底。重载后 `assistant_ui status` 由「离线」变「在线」。

## 3. 仍未做（记录）

- 浮窗「派活」按钮的真机点击未做自动化验收；Host 侧 `runQuickTask` 已单测，实际点击需要用户在浮窗里点一次。
- 浮窗不显示实时额度/模型：P1.0 只给资源提示；mroute/quota 的 HTTP 快照留 P1.1。
- 跨参谋长会话续聊只在单测验证，真机 resume 回执落点需再验。
- 窗口偶发被其他全屏窗口遮挡；可用任务栏/`assistant_ui show` 重新置顶。
