# 修复记录：会话抽屉空列表 + 侧栏两页分工（2026-12-09）

插件：`plugin-personal-core`（无 build，`dist/` 即活代码）｜版本：`0.5.1-p2.3`

## 0. 结论（一句话）

侧栏「项目/会话」抽屉里**会话列表恒为空**的根因是 orb-host 插件的 `inject` 漏了 `remoteAccess`——桌面宿主的 `sessionController.list()` 是 remote-backed，缺该服务时直接抛 `cannot get property "remoteAccess" without inject`，被 `listSessionRows` 的 catch 吞成 `[]`。补注入后 4611 行会话可读；再按「去掉 subagent 行 + 未分组桶截断 30 行」收敛噪音，并把侧栏两页拆成**「会话」= 各工作区会话树、「项目」= 项目册**。

## 1. 现象与定位

- 现象：抽屉能列出 14 个工作区，但每个工作区 `sessions` 都是空数组，末尾也没有「未分组」兜底桶；同页项目册 12 项正常。
- 定位手法：临时给 `dist/host/index.js` 的 `listSessionRows` / `collectStaffState` 加 `__diag`（脚本 `tmp/patch-staff-diag.mjs`，改完 `node --check` 再 `plugin_manager set_plugin include:orb-host` 重载），由 helper 侧 CDP 读回：
  ```json
  { "hasCtl": true, "listType": "function",
    "error": "cannot get property \"remoteAccess\" without inject",
    "rows": 0, "ws": 14 }
  ```
- 根因：`sessionController` 的方法在桌面宿主上经 `remoteAccess` 转发；插件的 fiber 没注入该服务，调用即抛。**不是** `list()` 参数、超时或返回形状问题（补注入后 `rawKeys="items"`、`itemCount=4611`、首行键 `sessionId,updatedAt,agentAvailable,…,cwd,projections` 全部符合 `SessionListValue` 契约）。

## 2. 改动

| 文件 | 改动 |
|---|---|
| `plugin-personal-core/dist/host/index.js` | `inject` 追加 `"remoteAccess"`（并注释原因）；`collectStaffState` 过滤 `origin === 'subagent'` 的行、未分组桶按 30 行截断并写 `hiddenCount`；移除临时 `__diag` |
| `plugin-orb-quota/packages/host/src/index.ts` | 同步 `inject` 追加 `'remoteAccess'`（源码正本，重建不丢） |
| `plugin-orb-quota/packages/host/src/staff.ts` | 同步 `UNGROUPED_LIMIT=30`、subagent 过滤、`hiddenCount` |
| `plugin-orb-quota/packages/host/src/staff-snapshot.ts` | `StaffWorkspaceGroup` 增可选 `hiddenCount` |
| `plugin-personal-core/dist/helper/assets/shell.js` | `renderStaffSessions()`（新）渲染工作区会话树到 `#history-list`；`renderStaff()` 改为只渲染项目册；`setSidebarTab` 两页都走同一份 staff 快照；新增 `staffMoreSessions` 中英文案 |
| `plugin-orb-quota/packages/helper/assets/shell.js` | 同步截断提示（上游 helper 源） |

**为什么截断**：未分组桶过滤 subagent 后仍有 513 行（历史会话 + 无工作区归属），全量渲染会把抽屉变成几千行滚动列表。截断只作用于 `workspaceId === null` 的桶，工作区内的会话不截断。

## 3. 验证证据

- `npm run check` exit 0；`npm run selfcheck` **61/61 pass**。
- 重载 `include:orb-host` 后 `fiberPhase: active`（`plugin_manager list_plugins`）。
- staff 快照（CDP 读回 `window.dshOrb.requestStaff()`）：15 组、组内会话数 3/3/15/2/1/19/5/5/21/…，末尾未分组桶截断提示 `另有 483 个较早会话未列出`。
- 抽屉渲染探针 `tmp/probe-sidebar-tabs.mjs`：
  - 「会话」`#history-list`：15 个分组标题、**178 行会话**，首行「验证指挥官模式」「统计DSH工作区项目数量」…；
  - 「项目」`#staff-drawer-body`：**12 行项目**，首行「DSH小插件」「personal-core（参谋长核心）」…。
- 截图：`tmp/sidebar-sessions.png`、`tmp/sidebar-projects.png`（436×728、2x）。

## 4. 临时验证钩子（必须记得回滚）

调试期在 `dist/helper/lib/main.js` 第 2 行加了 `app.commandLine.appendSwitch('remote-debugging-port', '9223')`，用于 CDP 截图/探针。**交付前删除**，否则等于常驻开放调试端口。删除后 `node --check` 并重载 `include:orb-host`。

## 5. 遗留

- 抽屉暂不做搜索/过滤；工作区内的历史会话全量列出（178 行），如仍嫌多，下一步加「每工作区最近 N 条 + 展开更多」。
- 侧栏两页共用一次快照请求（切页不重复拉取，但也没有刷新按钮）；后续可加手动刷新或 30s 自动刷新。
