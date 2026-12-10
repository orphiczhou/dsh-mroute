# 修复记录：浮动窗口会话列表隐藏「已归档」会话（2026-12-09）

需求（用户原话）：「会话列表，已经归档的不要显示，即在 DSH 主界会话树不显示的会话，浮动窗口会话列表也不显示。」

## 根因

`dsh-orb` 的参谋会话列表来自 host 半的 `collectStaffState(ctx)`：
`ctx.sessionController.list()` → 过滤 `origin === "subagent"` → `summarizeSessionRow` → 按工作区分组。

`SessionSummary` **没有 archived 字段**；归档是 workspace 域的全局集合
（`workspaceRegistry.archivedSessionIds`，asar 源码
`D:\DSHarness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-workspace\lib\index.js:500-508`，
注释原文「registry-global archive set: sessions hidden from every grouping surface」）。
参谋会话列表没读这个集合，所以主界面已归档的会话仍出现在浮窗里。

存储佐证：`C:\Users\sir_c\.dsh\storages\workspace.json` 的 `global.archivedSessionIds`
（修复时为 53 条）即主界面会话树用来隐藏的同一份数据。

## 修法

在 `collectStaffState` 的过滤链里加一层（在 `origin !== "subagent"` 之后、`summarizeSessionRow` 之前）：

```js
const archived = archivedSessionIdSet(ctx);
rows
  .filter((row) => row !== null && typeof row === "object" && row.origin !== "subagent")
  .filter((row) => !archived.has(row.sessionId))
  .map((row) => summarizeSessionRow(row))
```

`archivedSessionIdSet` 是只读防御式读取：`ctx.get?.("workspaceRegistry")` 缺失或抛错时返回空集合，
即**读不到归档集合时退化为旧行为**，不会让整个会话页变空。

## 落点（三处，同一逻辑）

1. `dist/host/index.js`（运行态，junction 目标 = `plugin-personal-core/`）
2. `bundle-v2/dist/host/index.js`（安装镜像）
3. `plugin-orb-quota/packages/host/src/staff.ts`（上游源，同步加注释与过滤）

`dist` 与 `bundle-v2/dist` 修复后全树 121 文件 SHA256 逐一一致。

## 验证（真机，CDP 直连 helper 渲染进程）

装置：临时在 `dist/helper/lib/main.js` 第 2 行加 `remote-debugging-port=9223`
（验证后已删除，见下「卫生」），重载插件后调用页面桥 `window.dshOrb.requestStaff()`。

结果（2026-12-09 19:00）：

| 指标 | 值 |
|---|---|
| `workspace.json` 归档 id | 53 |
| 返回分组 / 行数 | 15 / 141 |
| 命中归档集合的行 | **0** |
| 53 条归档 id 在列表中出现 | **0 / 53** |
| `sessionsError` | 空 |

旁证：修复前同类快照为 190 行；修复后 141 行，差值 49 与归档集合规模吻合。

## 卫生

- 临时 CDP 钩子已从 `dist/helper/lib/main.js` 删除（`node --check` 通过），重载后
  `Get-NetTCPConnection -LocalPort 9223` 为空、helper 9 进程正常、窗口「桌面 agent」在。
- `dist` 与 `bundle-v2` 全树再次核对：121 vs 121，diff / onlyA / onlyB 全空。
- `npm run check` exit 0；`npm run selfcheck` **190/190 pass**。
- 版本：`0.9.0-p4.1` → `0.9.1-p4.2`。

## 未覆盖

- 未加自动化单测：过滤逻辑在 host 单文件 dist 内，现有 selfcheck 无 host 装配夹具；
  本次以真机 CDP 快照为证据。后续若把 `collectStaffState` 抽成可注入模块，可补一条
  「归档 id 不出现在 groups」的纯函数测试。
- 归档集合变更后的即时刷新仍受 `STAFF_CACHE_MS = 1500` 与抽屉打开时机影响（≤1.5s + 一次采集），
  与既有快照语义一致，未改动。
