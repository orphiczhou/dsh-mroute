# 24 · P5 浮窗会话列表改造（0.9.3-p4.4）

2026-12-09。需求来自用户（m11171）：

1. 浮动球窗口的会话列表**只列参谋长工作区**（`D:\DSH助理`）的会话；
2. 点击会话行，**浮窗切换到该会话**；
3. 窗体上显示**会话上下文使用百分比**（与 DSH 会话界面一致的口径）；
4. **去掉浮动球的多渠道额度入口**。

## 1. 改动

### 1.1 host（`dist/host/index.js`）

| 改动 | 位置 | 说明 |
|---|---|---|
| staff 快照限定参谋长工作区 | `collectStaffState(deps)` / `staffScopeDirectory(deps)` | 取 `store.workspaceDirectory()`（即 `orb-workspace.json` 的 `path`）作为作用域，按 `sameDirectoryPath(item.cwd, scope)` 过滤；无 cwd 的行不再进入列表 |
| 新增用量路由 | `GET /.dsh-orb/usage?session=<id>` | 只接受 `session-` 前缀、≤120 字符；读 `sessionController.list({}, 15s)` 找行 → `resolveAgent` → `snapshotEvents()` 里**最后一条** `assistant/message` 的 `usage`；上下文窗口取 `requestContext().contextWindow`，缺失时回退 `llm.resolveModelInfo(provider, model).context.contextWindow`；用量口径 = `inputTokens + cacheWriteTokens`（占窗口的全部输入），百分比保留 1 位小数 |
| helper 白名单 | `helperRouted` 集合 | 新增 `GET /.dsh-orb/usage`，否则 helper 请求被 403 |
| 切换会话重放 | `adopt(sessionId)` | **根因修复**：切换会话时 `this.watermark = 0`。原实现 `drain()` 只消费 `seq > watermark`，换会话后新会话事件全被跳过，transcript 为空 |
| 行点击快路径 | `openSession(sessionId)` | `known/running` 先查 staff 快照缓存（`collectStaffStateCached`），查不到才回退全量 `listHistoryRows()`——全量列举在本机（4600+ 会话）要 9 秒以上，点击看起来「没反应」 |

### 1.2 helper（`dist/helper/`）

| 文件 | 改动 |
|---|---|
| `assets/floating.html` | topbar 加 `<span id="ctx-usage" hidden></span>`（row1 col5，模型条内联时隐藏） |
| `assets/floating.css` | `#topbar > #ctx-usage` 定位与 `-webkit-app-region: no-drag`；`body.model-inline #topbar > #ctx-usage { display: none }` |
| `preload.cjs` | 暴露 `requestUsage(sessionId)` → `ipcRenderer.invoke('orb:usage', sessionId)` |
| `lib/main.js` | 新增 `fetchSessionUsage()` 与 `ipcMain.handle('orb:usage')`；`session` 消息记录 `currentSessionId`；`lasso-balance` 恒发 `{text: null}`、`lasso-quota` 恒发空视图（**额度入口失效**） |
| `assets/shell.js` | 新增 `renderCtxUsage/refreshCtxUsage/startCtxUsage/stopCtxUsage`；展开时轮询（5s）、收起时停；`onSession` 立即刷新；`#lasso-balance` 无文本时不显示 |

## 2. 验证（CDP + 真机 helper）

- 快照：staff 只有「参谋长工作区」一组，15 条，`cwd` 全为 `D:\DSH助理`。
- 点击 `P3QA2 语音插入调试`：当前会话切到该行，transcript 回放 15907 字符，`#ctx-usage` 显示「上下文 0.2%」，title「上下文 1792 / 1000000 tokens」。
- 点击空白会话：切到 `未命名对话`，transcript 为空、百分比隐藏（无 usage）。
- 额度入口：`#lasso-balance` 无文本、`#quota-popover` hidden、`#quota-card` 不存在。
- `npm run check` exit 0；`selfcheck 209/209 pass`；`verify-parity` 121/121、版本 `0.9.3-p4.4`、`hooks []`、`baks []`。
- 清理：临时 CDP 端口（9223）钩子已删除，helper 重启后端口无监听（`Get-NetTCPConnection -LocalPort 9223` = 0），helper 9 进程正常运行。

## 3. 已知边界

- 上下文百分比依赖该会话最后一条 `assistant/message` 的 usage；从未产生过助手消息的会话显示空（不显示 `0%` 假值）。
- `cacheReadTokens` 不计入分母：DSH 的「上下文使用」以输入（含缓存写入）为准；若宿主口径变化需同步调整 `readSessionUsage` 的 `used` 计算。
- staff 作用域取 `store.workspaceDirectory()`；更换 orb 工作区（`orb-workspace.json`）后列表随之切换，无需改代码。
- 额度数据仍由 host 侧 `lasso-quota` 事件推送，但 helper 已忽略；如需恢复，回退 `lib/main.js` 两处常量即可。
