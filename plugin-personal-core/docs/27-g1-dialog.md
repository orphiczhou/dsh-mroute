# P7-G1：跨会话对话闭环（`assistant_session_read` / `assistant_session_send`）

- 版本：`0.9.14-p7.0`（2026-12-10）
- 触发：用户 m14485——参谋长会话与 lead 会话要能互相投递/读取，形成「我（用户）确认 → 迭代」闭环。
- 自检：`npm.cmd run check` exit 0；`selfcheck` **243/243 pass**（基线 225 + 新增 18）；parity 见 §9。
- 范围：只加「跨会话」两个工具 + 设置分组 + 配置键 + 测试 + 本文档；未动 LAN / 语音 / 派发链路。

## 1. 接口

### 1.1 `assistant_session_read`（只读）

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `session_id` | string | 否※ | 目标会话 id，**优先** |
| `title` | string | 否※ | 目标会话题名；无 `session_id` 时按标题唯一匹配（多解时先用工作区收窄） |
| `limit` | number | 否 | 最近多少条消息，默认 10，范围 1…30 |

※ `session_id` 与 `title` 至少给一个（都缺 `E_PARAM`）。

返回：`{ ok:true, read_only:true, target:{session_id,title,cwd}, source:'live'|'controller', count, limit, messages:[{role,time,text,clipped}] }`。

- `role` 仅有 `user` / `assistant`；`user/message` 中去掉通知类（`data.source.kind` 非 `user`）与空文本。
- `time` 统一 ISO 字符串（事件 `time` 为 epoch ms 或秒时自动换算）。
- 单条截断 2000 字（含 `…（已截断，原文 N 字）` 提示，按 Unicode 码点），`clipped=true` 表示被截断。
- **不输出**工具调用/结果、turn 事件、思考块、凭据；`tool/call`、`tool/result`、`turn/*`、`assistant/chunk` 一律丢弃。
- 读取来源优先级：活会话 `ctx.sessions.get(id).snapshotEvents()`（`source:'live'`）→ 冷会话回落 `ctx.sessionController.events({address:{kind:'session',sessionId}, maxMessages}, signal)`（`source:'controller'`，多取 `limit*2+4` 条再裁到 `limit`）。

### 1.2 `assistant_session_send`（三步：dry-run → 用户确认 → 真投递）

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `session_id` | string | **是** | 目标会话 id |
| `text` | string | **是** | 正文（非空，≤ 8000 字；标记行自动加，不要再手写） |
| `dry_run` | boolean | 否 | **默认 true**：不投递，只回确认说明 + 最近 2 条预览 |
| `confirmed_by_user` | boolean | 否 | 只有用户已在对话里明确同意后才置 `true`（配合 `dry_run=false`） |

dry-run 返回：

```json
{
  "ok": true, "dry_run": true, "confirmation_required": true,
  "target": { "session_id": "…", "title": "…", "cwd": "D:\\…" },
  "preview": [{ "role": "user", "time": "…", "text": "…（≤500 字）" }],
  "preview_error": "",
  "would_send": { "marker": "【来自参谋长会话 …，代用户转达，非用户本人输入】", "text_len": 42 },
  "note": "确认无误后，用户在对话里明确同意，再以 dry_run=false + confirmed_by_user=true 重新调用即可真投递……"
}
```

真投递返回：`{ ok:true, dry_run:false, delivered:true, target, request_id, marker, text_len, rate:{used,max,window_sec}, audit:{file,ok} }`。

**强制标记行**（`buildSendText`）：

```
【来自参谋长会话 <source_session_id>，代用户转达，非用户本人输入】
<用户确认的正文>
```

`source_session_id` 取自工具执行上下文 `agentSessionId(exec.agent ?? exec.session)`；取不到直接 `E_PARAM` 拒绝（不允许无来源代传）。

### 1.3 错误码

| code | 触发 |
|---|---|
| `E_SERVICE` | `sessionController` 缺席 / `list`、`events`、`prompt` 调用失败或返回形状不符 |
| `E_PARAM` | 参数缺失、`limit` 非 1…30 整数、`text` 空/超 8000 字、缺来源会话 id |
| `E_NOT_FOUND` | `session_id` 不在宿主会话表；标题无匹配 |
| `E_AMBIGUOUS` | 标题匹配多个且工作区收窄后仍不唯一（附最多 5 个候选） |
| `E_CWD` | 目标会话无 cwd（fail-closed）或 cwd 不在允许工作区 |
| `E_DISABLED` | 设置里关闭了「允许投递会话」 |
| `E_CONFIRM` | `dry_run=false` 但未带 `confirmed_by_user:true`（`session_send_confirm` 为 true 时） |
| `E_SEND` | 宿主 `prompt` 抛错或返回 `accepted:false` |
| `E_RATE` | 同一目标 60s 内第 4 条（附 `retry_after_sec`） |

错误统一抛 `DialogError`，消息格式 `<code>: <中文说明>（<hint>）`。

## 2. 安全门（`assistant_session_send` 门禁顺序）

1. `session_send_enabled`（缺省 true）→ `E_DISABLED`
2. `text` 非空、≤ 8000 字（按码点）
3. `session_id` 非空 → `resolveTarget`（复用 `sessionController.list`）
4. 目标 cwd 非空 → 空则 `E_CWD`（**fail-closed**：无法校验就不投）
5. cwd 必须落在 `assistant_workspace` 或 `session_send_allow_workspaces` 任一根下（canonical 化后 `withinRoot`，大小写/分隔符归一；子目录放行）
6. 来源会话 id 必须可得 → 否则 `E_PARAM`
7. `dry_run=true` → 返回预览，**不调用 prompt、不写审计、不占限流额度**
8. `session_send_confirm`（缺省 true）且 `confirmed_by_user !== true` → `E_CONFIRM`
9. 限流 `check` → `E_RATE`
10. 调 `prompt` → 失败 `E_SEND`
11. 成功后 `record` + 写审计

`assistant_session_read` 只做「会话可见性」校验（宿主 `list` 返回的可见会话），**不加工作区门**——任务书只要求投递侧限制工作区；标题多解时用工作区收窄是「消歧」而非「门禁」。

## 3. 投递机制与宿主 API 实测形状（证据）

### 3.1 `prompt`（真实调用形状，已按生产调用逐字段对齐）

`SessionController`（host Inspect `Service.listService {service:"sessionController"}` 原文声明）：

```
@Remote('prompt') async prompt(request: SessionPromptRequest, signal: AbortSignal): Promise<SessionPromptValue>
```

```ts
export interface SessionPromptRequest {
  readonly requestId: SessionRequestId
  readonly sessionId: SessionId
  readonly mode: 'queue' | 'steer'
  readonly content: readonly PromptContentPart[]
  readonly clientTimeZone?: string
}
export interface SessionPromptValue { readonly accepted: true }
```

本插件实发（`lib/tools/dialog.js` `createSendTool`）：

```js
const requestId = randomUUID()
await svc.prompt({
  requestId,
  sessionId: target.id,
  mode: 'queue',
  content: [{ type: 'text', text: finalText }],
  ...(clientTimeZone ? { clientTimeZone } : {}),
}, signalOf(exec))
```

证据：本仓 `dist/host/index.js:38901-38910` 的既有生产调用同形——`{requestId: randomUUID(), sessionId, mode:"queue", content:[{type:"text",text}], clientTimeZone: Intl…timeZone}` + `AbortController().signal`。`accepted` 只在返回对象上判 `=== false`（声明类型恒 `true`，防御未来形状变化）。

注意：`mode:'queue'` 表示**排队投递**——若目标会话正在跑一轮，消息进队列，在该轮结束后被消费，不会被当成 steer 打断当前轮。插件保留了这个选择（代用户转达不应强行插话）。

### 3.2 `list`

```
@Remote('list') async list(_request: SessionListRequest, signal: AbortSignal): Promise<SessionListValue>
SessionListValue = { items: readonly SessionSummary[] }   // 但运行时也见过直接数组，插件两者都收
SessionSummary = { sessionId, updatedAt, running, blank, agentAvailable,
                   parentSessionId?, origin?, cwd?, projections?: SessionProjectionHints, formatStatus? }
```

标题不在 `SessionSummary` 顶层，而在 `projections.values.title`：证据 `dist/host/index.js:2024` `title: tree.root.projections?.values?.title || tree.root.sessionId`。插件 `titleOf()` 只读这一处，读不到就当空标题（`E_NOT_FOUND` 时提示改用 `session_id`）。

### 3.3 `events`

```
@Remote events(request: SessionPageRequest, signal: AbortSignal): Promise<SessionEventsPage>
SessionPageRequest = { address, throughSeq?, beforeSeq?, maxMessages?, turnWindow?{minMessages,minTurns} }
SessionEventsPage = { records: readonly SessionHistoryRecord[], hasMore, cursor }
SessionHistoryRecord = { type:'event', event: SessionWireEvent }
SessionWireEvent = { type, seq, time, data, ignorable?, sourceEventSeqs?, surfaceOp? }
```

插件按 `records[].event` 取 `SessionWireEvent`；`data.content`（用户块）/ `data.message.content`（助手块）为 `[{type:'text',text}]`。**上限保护**：以 `maxMessages = limit*2+4` 请求一页，再本地裁到 `limit`，不追 `beforeSeq` 翻页（只读「最近」场景，避免多页拉取成本与限流）。

活会话优先 `ctx.sessions.get(sessionId).snapshotEvents()`（同样产出 `{type,seq,time,data}` 形状的事件数组）。

## 4. 审计

每次**真投递**追加一行到 `${DSH_HOME}/personal-core/audit/session-send.jsonl`（`personalCoreDir(homeDir)`，与插件其他运行态同根）：

```json
{"created_at":"2026-12-10T08:00:00.000Z","source_session":"…","target_session":"…",
 "target_cwd":"D:\\…","text_sha256":"<64 hex>","text_len":42}
```

- **不写正文**（用户隐私）：`text_sha256` 对「含标记行的最终文本」算，`text_len` 同口径（码点），便于事后核验与去重而不泄露内容。
- **审计失败不吞投递**：返回 `audit.ok=false` + `audit.error`，投递结果照常返回（投递已发生，不能谎报失败；但明确告知留痕缺失）。
- dry-run、被门禁拒绝、限流拒绝**都不写审计**（不是投递事实）。
- 审计目录自动 `mkdir -p`；追加写（`appendFileSync`），并发下每行独立（单进程内简单可靠）。

## 5. 限流

- 规则：**同一目标会话 60 秒内最多 3 条**（`RATE_MAX=3`、`RATE_WINDOW_MS=60000`）。
- 实现：进程内滑动窗口 `Map<sessionId, number[]>`（`createRateLimiter`，每插件实例一份，所有会话共享）。`check` 只读（dry-run 也用它预告，但**不 record**），`record` 在真投递成功后调用。
- 超限返回 `E_RATE`，hint 给出 `retry_after_sec`（按窗口最老一条时间算，向上取整，≥1s）。
- 局限：重启插件/宿主即清零；多插件实例不共享（当前单实例）；只按目标计，不按来源或用户计。

## 6. Config 与设置面板

`lib/config-schema.js` 新增三键（均 `.volatile()`，否则设置页不可见）：

| 键 | 类型 | 默认 | 作用 |
|---|---|---|---|
| `session_send_enabled` | boolean | `true` | 关闭后 `assistant_session_send` 直接 `E_DISABLED`（`assistant_session_read` 不受影响） |
| `session_send_confirm` | boolean | `true` | 关闭后 `dry_run=false` 可不带 `confirmed_by_user`（不推荐；dry-run 机制仍在） |
| `session_send_allow_workspaces` | string[] | `[]` | 额外允许的工作区绝对路径；`assistant_workspace` 始终允许 |

面板（`client.js`，React `h()`，`pc-` 前缀）：在「工具开关」**上方**新增 `section`「跨会话」（`aria-label="跨会话"`）：

- 两个开关：`允许投递会话`（`session_send_enabled`）、`真投递需用户确认`（`session_send_confirm`）；
- 一个 JSON/多行文本框：`允许的工作区白名单`（`textarea.pc-input.pc-textarea`，`data-pc-field="session_send_allow_workspaces"`，**每行一条**或用逗号分隔；保存时按 `/[\r\n,]+/` 切分、`trim`、去空去重）；
- 表单校验：白名单每项必须是绝对路径（`C:\…`、`C:/…` 或 `/…`），否则阻止保存并给中文错误；
- `DEFAULTS`/`formFromView`/`buildSaveOps`/`validateForm` 四处同步（面板草稿态与 Config 往返一致）。

## 7. 测试（`selfcheck/dialog.test.mjs`，18 个用例）

fake `sessionController`（`list`/`events`/`prompt`）+ fake `ctx.sessions.get`（仅冷/热两例），覆盖：

1. read 按 `session_id` 读，过滤 `tool/call`、`tool/result`、通知类 `user/message`，`time` 转 ISO；
2. `limit` 生效（取尾部）、越界/非整数 `E_PARAM`；
3. 单条 2000 字截断（`clipped=true`、含截断提示、总长 ≤ max）；
4. 冷会话回落 `controller.events`，断言请求形状 `{address:{kind:'session',sessionId}, maxMessages: limit*2+4}`；
5. 标题唯一命中 / 多解按工作区收窄 / 仍多解 `E_AMBIGUOUS` / 无匹配 `E_NOT_FOUND`；
6. **dry-run 不投递**（`prompt` 调用数 0）且不写审计；
7. 未确认 `E_CONFIRM`（`session_send_confirm=true`）；
8. 确认后真投递：断言 `prompt` 请求 `{sessionId, mode:'queue', content:[{type:'text',text: buildSendText(src, text)}], requestId}`、`marker` 正确、`text_len` 含标记；
9. 跨工作区 `E_CWD`；白名单目录放行；目标无 cwd → `E_CWD`（fail-closed）；
10. 审计落盘：文件存在、行内 `text_sha256` = sha256(最终文本)、`text_len` 正确、**不含正文**；
11. 限流：第 4 条 `E_RATE`；dry-run 不占额度；滑动窗口后（fake `now`）恢复；
12. `E_DISABLED`；`session_send_confirm=false` 时不带确认也放行；
13. 参数校验（空 text / 超 8000 / 缺 session_id / 不存在会话）；
14. `prompt` 返回 `accepted:false` → `E_SEND`，且不写审计、不占额度；
15. `readDialogConfig` 缺省与去重；`messagesFromEvents` 只取尾部 `limit` 条。

## 8. 限制与未验证

- **未真机投递**：本会话未安装 `0.9.14-p7.0`（插件需重新 install/重启宿主），因此 `prompt`/`events` 的真实往返只做到「形状与生产调用对齐 + fake 断言」，**未做端到端投递实测**。复验命令见 §9。
- 真投递**未验证**目标会话正在运行时 `mode:'queue'` 的实际消费时机（预期：当前轮结束后消费；宿主侧语义见 §3.1）。
- 标题匹配依赖 `projections.values.title`；宿主若改投影键名，标题通道会退化为 `E_NOT_FOUND`（`session_id` 通道不受影响）。
- `snapshotEvents()` 的返回未经真机核对（插件按 `{type,seq,time,data}` 处理，形状不符时会静默少消息而不是报错）。
- 限流是**进程内**状态：重启清零，且不跨插件实例；无持久化。
- 审计只留 hash/长度，**无法从审计反推出正文**（有意为之）；需要正文级追溯只能回目标会话读事件。
- 每次投递都会在目标会话**产生一条真实用户消息**（带标记行）；这是能力本身，不是可撤销操作，dry-run 是唯一的事前闸门。
- 未做：跨插件（非参谋长会话）调用限制——工具本身由 `chiefWhen()` 门控为参谋长专用，但 guard 未按会话来源硬拒（与其他 `assistant_*` 同口径）。

## 9. 交付与复验

改动文件：

| 文件 | 改动 |
|---|---|
| `lib/tools/dialog.js` | **新增**：两个工具、错误码、限流、审计、事件→消息纯函数 |
| `lib/tools/dispatch.js` | 导出 `assistantWorkspace/canonicalPath/withinRoot`（原私有，行为不变） |
| `lib/config-schema.js` | 新增三个 `.volatile()` 键（`session_send_*`） |
| `index.js` | 注册两个工具（`chiefWhen` 门控 + effect 释放）；顶注 inject 工具数 13→15 |
| `client.js` | 「跨会话」section（2 开关 + 白名单文本框 + 校验 + `.pc-textarea` 样式） |
| `selfcheck/dialog.test.mjs` | **新增** 18 用例 |
| `package.json` | `version` → `0.9.14-p7.0`；`check` 串入 `node --check lib/tools/dialog.js` |
| `bundle-v2/**` | 同步上述 6 个文件（根与镜像一致） |

复验：

```powershell
cd D:\Codes\DSH小插件\plugin-personal-core
npm.cmd run check          # exit 0
npm.cmd run selfcheck      # 243 pass / 0 fail
node devtools\verify-parity.mjs   # diff []，两 package.json 版本一致
```

真机复验（需先安装新版本并重启宿主）：

1. 参谋长会话调 `assistant_session_read { session_id: "<lead 会话 id>", limit: 3 }` → 看是否只回 user/assistant 文本、时间 ISO、无工具细节；
2. 调 `assistant_session_send { session_id: "<lead 会话 id>", text: "ping" }`（默认 dry-run）→ 应回 `confirmation_required:true` 且目标会话**无新消息**；
3. 用户确认后调 `{ …, dry_run:false, confirmed_by_user:true }` → 目标会话出现首行带「【来自参谋长会话 …】」的消息；
4. 检查 `${DSH_HOME}/personal-core/audit/session-send.jsonl` 新增一行（无正文）；
5. 40 秒内连发 4 条 → 第 4 条 `E_RATE`。

## P7.1：作用域收敛 + 双向桥（0.9.15-p7.1，2026-12-10）

### 触发

用户指出：权限/开关必须明确作用域——参谋长的执行开关不应限制其他工作区的会话，否则等于「跨区管辖」。

### 作用域审计与修正

- `applyToolRestriction` 与执行级 guard 本就只在 `isChiefAgent` 时生效，无跨区。
- 发现 fs 写 guard 原为「所有会话同一套规则」（`index.js` 原注释），属真实越界 → 注册时包裹 `isAssistantRegionAgent(execution?.agent)`：只有参谋长/参谋长工作区会话受 `fs_guard_writes` 约束；`execution.agent` 缺失时不限制（与 P4 缺省行为一致）。`createFsGuard` 内部语义不变。
- 新增 `lib/assistant-scope.js`：`isChiefPresetAgent` / `isAssistantRegion(agent, config, workingDirectory)` / `isBridgePeerRoot(agent, config, workingDirectory)`；`index.js` 统一改调用并删除本地重复实现。

### 双向桥

- 工具门 `chiefWhen` → `dialogWhen`（`isChiefAgent || isBridgePeerRoot`）。
- 新增配置 `session_bridge_peers`：允许把两个 dialog 工具暴露给「对端根会话」的工作区白名单（cwd 精确匹配，仅 `!header.parentSession` 的根会话）。
- 单向 → 双向：对端根会话也拿到 `assistant_session_read` / `assistant_session_send`；目标仍受 `session_send_allow_workspaces` 限制，审计 / 限流 / 首行来源标记不变。
- 红线：peer 只开「对话」，不扩执行权——`disabled_tools`、`allow_exec`、fs 写 guard 仍按各自作用域独立判定；作用域外会话不受影响。

### 本机配置（profile `cordis.patch.yml` 已落）

```yaml
assistant_workspace: D:\DSH助理
session_send_allow_workspaces:
  - D:\Codes\DSH小插件
  - D:\DSH助理
session_bridge_peers:
  - D:\Codes\DSH小插件
  - D:\DSH助理
```

改配置后需重载插件（`plugin_manager set_bundle`）生效。

### 真机验证（2026-12-10 17:26–17:30）

- lead 会话（cwd `D:\Codes\DSH小插件`）工具面出现 `assistant_session_read` / `assistant_session_send`。
- `assistant_session_read` 读参谋长会话 `session-44f00fa7-ebfa-489e-b519-31a50d45e82d`（title「询问是否为新会话」，cwd `D:\DSH助理`）→ `source:"live"`、返回 2 条 user/assistant 文本。
- `assistant_session_send` dry-run 回显 marker「【来自指挥官会话 session-141d54ca…】」；真投递 `request_id 66a842c2-6387-40dd-b521-b22cf4924ec6`，审计落 `~/.dsh/personal-core/audit/session-send.jsonl`；参谋长会话 25 秒内回复「收到，桥接正常」；18:00 参谋长再经 `assistant_session_send` 主动回传「收到」，lead 侧读到——**反向链路亦通**（双向闭环验证完成，测试已收束）。
- 目标解析事实：`sessionController.list({})` 只列当前工作区 ⇒ 跨区 id 依赖 `ctx.agents.list()` 活会话合并；已补 inject `'sessions'`，活会话读走 `snapshotEvents()`。

### 测试 / 版本

- 新增 `selfcheck/bridge-scope.test.mjs`（3 组作用域 + `buildSendText` 标签）。
- `npm.cmd run check` exit 0；`node --test selfcheck/*.test.mjs` → **247 pass / 0 fail**；`verify-parity` diff []、版本一致。
- 根与 `bundle-v2` 版本：`0.9.15-p7.1`。

---

## P7.2 跨区限制热修（2026-12-10 18:29–18:34）

### 用户反馈（m15138）

> 参谋场插件的限制已经扩散到其他工作区域：其他工作群里的会话执行不起命令，也干不起活。

### 根因

`isAssistantRegion()` 原来把 `preset === 'chief'` 直接当成「参谋长区域」，而 `agent-preset-registry.selectedDefault` 是 `chief` ⇒ 在**任何工作区**新开的会话都命中区域判定，于是：

- `fs_guard_writes` 的写路径 guard 对它们生效：只允许参谋长工作区 / 记忆目录 / 已登记项目，其他目录的 write/edit/删除一律拒绝；
- 会话内置工具（pwsh/read/write…）的 `allow_exec / disabled_tools` 执行级 guard 与 `tools.restrict` 工具隐藏同样套到它们身上。

### 修法（0.9.16-p7.2）

- `lib/assistant-scope.js`：`isAssistantRegion()` **只按 cwd 判定**（`cwd === assistant_workspace`）；cwd 不可解析按「非参谋长区域」处理。preset 只影响工具可见性，不再放大权限范围。
- `index.js`：fs 写 guard 之外的「会话内置工具执行级 guard」与 `applyToolRestriction()` 从 `isChiefAgent` 改为 `isAssistantRegionAgent`；双向桥的 `dialogWhen` 保持不变（chief 或 peer root）。
- `selfcheck/bridge-scope.test.mjs`：断言「chief preset + 其它 cwd」为 false（含缺 cwd 场景）。

### 验证

- `npm.cmd run check` exit 0；`node --test selfcheck/*.test.mjs` → **247 pass / 0 fail**；`verify-parity` diff []、版本一致。
- 插件已重载；探针：在 `C:\Users\sir_c\AppData\Local\Temp`（非参谋长工作区、非项目根）新开子会话，写入 + 读回 + `node --version` 均应成功。
- 参谋长工作区自身的 guard/工具开关不变。

---

## P7.3 assistant_lan 工具层实调 + watch 限流热修（2026-12-10 18:43–19:05）

### 实测（A 侧 3093 部署后第一次真调工具层）

用户要求「所有交代给你的都要实际测试过再交付」，因此对 `assistant_lan` 做了三层实调：

| 动作 | 结果 |
|---|---|
| `op=status`（参谋长会话内） | 4/4 在线，协调者 `192.168.3.23:3091`，任务 38，延迟 0/29/29/49ms |
| `op=nodes`（参谋长会话内） | 4/4 在线，逐节点 pid/uptime 正常 |
| `op=submit`（工具层，node=b） | 201 → taskId `pc-mxhfpdgt-41024f7f`，dispatch=delivered |
| `op=cancel`（工具层） | 200 → `pc-mxhfyand-57ea38b6 status=cancelled` |
| `op=watch`（工具层） | 终态渲染正常（failed / cancelled 两种） |

发现并记录两点：

1. **A 侧全局限流 10 次/分**（`http-write-api.js:27 DEFAULT_RATE_LIMIT_PER_MIN`，按 token 统计所有写口请求）。原 `watch` 每 3s 轮询 = 20 次/分，必然触发 429：实测 `E_RATE_LIMIT: 读取任务 … 被 A 侧限流（HTTP 429，上限 10 次/分）`。
2. 首条测试任务 `pc-mxhfpdgt-41024f7f` 在 worker `w-1`（dsh-b）上 3 次尝试后 `lease-expired` 失败——说明调度链路的 submit/cancel/watch 是通的，但**该 worker 会话没有在租约内执行/回执**（属 LAN worker 运行态问题，非本插件 bug；worker standing rule 需另行排查）。

### 修法（0.9.17-p7.3）

- `lib/tools/lan.js`：`POLL_MS` 3000 → **8000**（10 次/分留余量）；
- `httpError(429)` 把 A 侧 `retryAfterSec` 写进 error.meta；
- `opWatch` 捕获 `E_RATE_LIMIT`：按 `retryAfterSec`（缺省 10s，clamp 2–30s）退避续等，deadline 用尽才抛错，不再一次 429 就中断；
- `selfcheck/lan.test.mjs`：轮询断言 8000ms，新增「429 退避续等」用例。

### 验证

- `node --test selfcheck/lan.test.mjs` → 29/29；全量 **248/248**；`npm run check` exit 0；parity `diff: []`，双树 `0.9.17-p7.3`。
- 插件重载后，参谋长会话内 `op=status`/`op=nodes`/`op=watch` 均正常返回；`assistant_session_read` 桥接仍可用。

### P7.3 已知观察（2026-12-10 19:10）

- 实调 `assistant_lan` 发现并修复：A 侧写口限流 10 次/分，`op=watch` 原 3s 轮询必撞 429 → `POLL_MS=8000` + `retryAfterSec` 自适应退避。
- 跨会话 `assistant_session_send` 在目标会话**空闲（无订阅者）**时：`delivered=true`（`sessionController.prompt` 接受，mode=`queue`），但目标会话 7 分钟后仍未出现该条 user 消息、也未起回合；同一目标在 18:44 处于活跃回合附近时投递可正常处理。⇒ 疑点：`mode:'queue'` 只入队，需活跃 subscriber 才 flush；待查 `sessionController.follow/resume` 或 prompt 其它 mode（下一轮修复）。
- 验收消息两条（`request_id 3c0c7aef-…`、`5b857a62-…`）已记审计 `~/.dsh/personal-core/audit/session-send.jsonl`。

### P7.3 补充观察 · 五轮双向验收（2026-12-10 21:50）

- **读方向双向可用**：参谋长用 `assistant_session_read` 能读到指挥官会话最新 user 消息（13:27「你和参谋长多轮对话…」），指挥官读参谋长同样正常。
- **写方向不对称**：参谋长 → 指挥官 的三条回执（`request_id 2603c041`、`db7e3d1e`、`a26e0741`、`a3da3903`）均返回 `delivered=true` 且审计落盘（同文件），但指挥官侧消息列表里始终没有出现（20+ 分钟，跨多个回合）；反之指挥官 → 参谋长 的投递会延迟数分钟才进入对方回合。⇒ `mode:'queue'` 的 flush 依赖目标会话的活跃订阅，读/写语义不一致，需在下一轮修复并补双向验收。
- **工具面依 preset 不同**：参谋长的 chief preset 工具面约 79 个，**没有 `pwsh`**（顶层执行仅 `terminal_*`，PTY；子会话被设计性拒绝）；指挥官会话及其子会话有 `pwsh`（实测子会话 `echo R2-PWSH-OK`、node v24.20.0）。宿主对子会话的拒绝文案引用不存在的 `bash`，已记为文案缺陷。

### P7.3 更正（2026-12-10 21:52）

- 上条「参谋长 → 指挥官消息始终未出现」**不成立**：R2 回执（`request_id 2603c041`，13:34:56Z 发出）已于 **13:51Z 出现**在指挥官会话消息列表——投递最终可达，但延迟约 **17 分钟**；R1→R5 期间指挥官一直在持续回合中。⇒ 结论修正为：`mode:'queue'` 的写方向会 flush，但时机取决于目标会话的订阅/回合边界，延迟不可预期（分钟级到十几分钟），不能作为实时对话通道；需在下一轮改为可唤醒/可确认已读的投递语义。
- 工具面核对：profile 的 `tools_catalog`（1357 行处）包含 `pwsh` 与 `terminal_*`；参谋长的 chief preset 只在顶层拿到 `terminal_*`（无 `pwsh`），其子会话两者都无 ⇒ 差异来自 preset 组合，不是全局工具注册。


## P7.4 全局桥接（2026-12-11）

用户裁决（2026-12-10）：桥接就是跨区第一层会话之间的沟通，权限应全局，不该用「工作区白名单/目录表」限制；参谋长天生应能看到所有区域的会话与文件，才好指挥。仅保留结构约束（只跟第一层会话对话，不越级到子会话）。

改动：

- 删除 `isBridgePeerRoot`，新增 `isRootAgent(agent)`（无 `header.parentSession` 即第一层）；`dialogWhen = (chief || root) && !disabled`，桥接工具对**所有第一层会话**开放，不再要求工作区命中白名单。
- `assistant_session_read/send` 去掉 `withinAllowedWorkspace` 与 cwd 门；目标会话全局可见，标题同名直接 E_AMBIGUOUS（不再按工作区收窄）。
- `session_send_allow_workspaces` / `session_bridge_peers` 两个配置字段保留定义但标记 deprecated，代码不读、设置页不再渲染；旧配置值不影响行为。
- 测试：跨工作区投递直接放行、无 cwd 也可投递、同名标题 E_AMBIGUOUS；`selfcheck` **248/248**，`check` exit 0，parity `diff: []`，双树 `0.9.18-p7.4`。

未完成（下一步）：跨区结构规则（落点必须是目标工作区第一层会话；可复用现有根或新建根；禁止在任何现有根下建子会话；未登记工作区拒绝）与桥接即时唤醒（`mode:'queue'` 延迟不可预期）。

> 2026-12-11 用户更正：**区域不绑定 preset**。preset 由「任务性质」决定，区域只决定落点；复用现有根的前提是该根的 preset 与任务匹配，不匹配就新建根。不再做「工作区→默认 preset」兜底映射（原 A→B→C 作废）。

## P7.4 实测：双向多轮验收（2026-12-11 07:40–07:43，0.9.18-p7.4）

四轮全部通过：

| 轮 | 方向 / 动作 | 证据 |
|---|---|---|
| R1 | lead → 参谋长：读第三方冷会话 | 回执 `P74-READ-OK`；`source=controller`、标题「推进 dsh-harness-rsi POC 验证」、`cwd=D:\Codes\RSI`、首行原文一致 |
| R2 | 参谋长 → RSI 冷会话：真写 | 回执 `P74-WRITE-OK`、`request_id 26fccfc1…`；**独立复核**目标会话日志：`user/message` 2026-12-10T23:39:33Z 原文「【P74-WRITE-TEST】…」，且该会话 agent 于 23:39:44Z 起床回复 |
| R3 | lead → 参谋长：只读连续验证（nonce `P74-R3-7Q2N`） | 回执核对最后一条 assistant 前 20 字、总消息数 17，与本地读取一致 |
| R4 | lead → 参谋长：连续性校验（nonce `P74-R4-K9X4`） | 正确复述 R3 标记与计数（17），并重读同一会话首 10 字一致 |

**卡点复盘**：R2 曾停在参谋长的 `ask_user_question`（跨项目写入要人工确认），会话日志可见 `inbox/spliced` 已入队、但回合挂起；用户在参谋长窗口点「允许」后立即执行并回执。⇒ **`delivered=true` 只代表消息入队，不代表目标已处理**。

## P7.4.1：投递状态如实透出（0.9.19-p7.4.1，2026-12-11）

- `lib/tools/dialog.js` 新增纯函数 `pendingAskOf(events)`：扫描最近事件，找**未回答**的 `ask_user_question`（`tool/call` 有、无对应 `tool/result`）。
- `assistant_session_send` 在真投递后检查目标会话；命中时返回追加字段：

  ```json
  { "target_waiting_input": true,
    "note": "目标会话正在等待人工回答（ask_user_question）；本消息已排队，需对方回答后才会处理，不代表已执行" }
  ```

  未命中时不发这些键（不改变原有返回形状）。
- 测试：`selfcheck/dialog.test.mjs` 新增纯函数用例（未回答→callId；已回答/普通工具→null）；`dialog` 19/19，全量 **249/249**；`check` exit 0；parity `diff: []`、双树 `0.9.19-p7.4.1`。
- 边界：只识别 `ask_user_question`；不改变入队/唤醒语义（即时唤醒仍待下一轮）。
- **队列延迟实测（2026-12-11 07:55，参谋长回报）**：第2轮写侧指令 `request_id 56ab96b3` 于 01:30:33 投递入队，对方直到 **07:39:33** 才处理并写入目标（约 6 小时）。这是 `mode:'queue'` 的典型行为：**入队消息要等目标会话的下一个回合边界才被 flush**，不能当作实时对话通道；即时唤醒作为下一轮修复项。

## P7.5a：即时唤醒（0.9.20-p7.5，2026-12-11）

宿主机制（源码证据）：
- `dsh-api-session-controller/lib/index.js:889` 的 `prompt()`：L932-933 `if (request.mode === 'steer') agent.steer(message); else agent.followup(message);`
- `dsh-agent-loop/lib/index.js:579-584`：`followup = send(...,'next-turn',true)`、`steer = send(...,'next-step',true)`，二者都带 `wakeup=true → wakeDriver`。⇒ **idle 时 queue 本身就会即时唤醒**；R2 的 6 小时延迟是目标卡在 `ask_user_question`，不是 queue 不唤醒。忙时 queue 才要等回合边界。

改法：
- 真投递前 `sessionController.state({sessionId})` 读被动状态；`running===true` 或 `pendingInput.length>0` → `mode:'steer'`（插下一步），否则 `mode:'queue'`（followup）；state 读取失败回落 queue，不阻断投递。
- 返回与审计新增：`delivery:{mode,target_running,target_pending_input,note}`，审计行含 `delivery_mode/target_running/target_pending_input`。
- 防误读：`delivered=true` 仍只代表宿主接收；等待人工输入时另给 `target_waiting_input:true`。

测试：
- `selfcheck/dialog.test.mjs` 新增 3 例（running→steer；pendingInput→steer + waiting_input；state 失败回落 queue），`dialog 22/22`、全量 **252/252**、`check` exit 0、parity `diff: []`、双树 `0.9.20-p7.5`。

真机（2026-12-11 08:17–08:22，目标 `session-44f00fa7` 参谋长，空闲/忙碌两种状态）：

| 场景 | 证据 |
|---|---|
| idle 唤醒 | 08:17:43 投递 `queue` → 08:17:52 回复 `P75-A-081749`（≈9s）；返回 `delivery.target_running=false` |
| 忙时插话 | 08:20:30 投递 8 次读取长任务 → 08:21:1x `state.running=true` → 08:21:16 投递 `steer` → 回合内 08:21:55 回复 `P75-STEER2-OK` 并继续收尾；对方自述「本轮共读 4 次（3 个上下文干扰弹出，说明我的回合内消息确实能插进来）」 |

边界：目标卡在 `ask_user_question` 时，`steer` 已插到下一步但仍要人工回答后才继续（消息不丢，不重复）；跨区派活结构规则（P7.5b）仍待做。


## P7.5.2：G2 会话枚举（assistant_session_list，0.9.22-p7.5.2，2026-12-11）

动机：参谋长长程任务反馈「未给会话 id 就没法找别的会话」——缺 G2 会话枚举；此前桥接只有 read（需 id/title）与 send。需求单 `D:\DSH助理\briefings\2026-12-10-参谋长能力缺口需求单-v1.md` G2 验收：列出指定工作区全部会话（id/标题/最后活动/父子/是否运行中）。

实现（`lib/tools/dialog.js`）：
- 新工具 `assistant_session_list`，参数 `workspace`（绝对路径或已登记工作区名，省略=全部可见）、`pattern`（标题/session id 子串）、`limit`（1..200，默认 50）。
- 数据源 `sessionController.list()` + `liveAgentRows(ctx)` 合并（跨工作区活会话）；按 `workspaceRegistry.archivedSessionIds` 过滤归档；`workspace` 用 `withinRoot(cwd, canonical)`，非路径走注册表 `list()` 匹配 id/name/title/cwd/path，失败回退 cwd 子串。
- 行字段：`session_id/title/cwd/created_at/updated_at/parent_session_id/origin/running/live/blank`；按 `updated_at` 降序；返回 `{ok, read_only, workspace, count, returned, truncated, sessions}`。
- 只读、不解析正文；读消息仍需 `assistant_session_read`。

宿主注册要求（本次实测踩坑）：
- `ctx.tools.register` 要求工具声明 `output: { schema, render, presentationMeta? }`；缺省时注册抛
  `tool "assistant_session_list" must declare output { schema, render, presentationMeta? }`，且该异常被外层 catch 记 `logger.error`，表现为「工具静默不在工具面」。
- 修法：与 read/send 一致补 `output.schema = { type:'object', additionalProperties:true }` + `render`（JSON 文本）。新增回归单测「每个工具都声明 output」。

测试与产物：
- `selfcheck/dialog.test.mjs` 新增 5 例（列表/归档/排序、路径过滤、注册表名解析、pattern+limit、output 声明），dialog **27/27**；全量 **258/258**；`check` exit 0；parity `diff: []`；双树 `0.9.22-p7.5.2`。
- 真机（2026-12-11 10:12，参谋长会话 `session-44f00fa7…`）：首轮 10:11 回复「工具不存在」是他按旧记忆未核对；重发验证指令后他确认**三个工具都在**，并实调 `assistant_session_list(workspace="D:\Codes\DSH小插件", limit=5)` → `count=214`、`returned=5`、`truncated=true`，前两行 `session-141d54ca…（调研DSH人格记忆助手插件，live/running）`、`f6d74bf1…（live=false，parent=…）`，回执 `P752-LIST-OK`。观察：枚举含 subagent 派生会话（`origin=subagent`，parent 指向 lead）与空标题会话（`blank=true`）——符合「全量可见」设计，调用方按需要过滤。

边界：`sessionController.list()` 按 remoteAccess 过滤，活会话用 agents 表补；非 live 的跨工作区历史会话若 controller 不返回则列不出（后续如需可用磁盘索引补）。

## P7.5.3：子会话正文读取（G12，0.9.23-p7.5.3，2026-12-11）

动机：参谋长 G12 反馈——`assistant_session_read` 读 subagent 子会话被宿主拒绝：
`E_SERVICE: 读取会话事件失败：session/agent-busy: subagent Sessions require their durable parent address`。
枚举看得到（`parent_session_id` 齐全）、状态看得到，但正文读不到，跨项目督办只能看心跳。

根因（宿主 `dsh-api-session-controller` `validateAddress`）：地址是 `kind:"session"` 且目标 header `origin==="subagent"` 时直接拒绝；子会话必须用 durable parent 地址
`{ kind:"subagent", parentSessionId, childSessionId, mode:"unknown" }`。我们的读路径只会构造 session 地址。

实现（`lib/tools/dialog.js`）：
- `assistant_session_read` 新增可选参数 `parent_session_id`；缺省时从会话表行（`parentSessionId`）自动解析。
- `readEventsFor(ctx, sessionId, { limit, parentSessionId })`：有父 id 直接走 subagent 地址；没有则先试 session 地址，命中 `durable parent address` / `owned by subagent routing` 时自动查父并重读。
- 结构化失败：解析不到父 → `E_NO_PARENT_ADDRESS`（提示传 `parent_session_id`）；重读仍失败 → `E_SUBAGENT_READ`（带已解析父 id），不再透传宿主内部字符串。
- 返回新增 `durable_parent`（实际使用的父会话 id）；`target.parent_session_id` 同步暴露。

测试与产物：
- `selfcheck/dialog.test.mjs` 新增 3 例（自动解析父地址/显式 parent_session_id/缺父结构化错误），dialog **30/30**；全量 **261/261**。
- `check` exit 0；parity `diff: []`；双树 `0.9.23-p7.5.3`。
- 真机（2026-12-11 10:59）：`assistant_session_read {session_id:"8c2a0353-eaf4-48ad-8854-5f8fb2a7cab6", limit:2}` → `ok:true`、`source:"controller-subagent"`、`durable_parent:"session-8519176c-9734-4e6a-b976-e1b24801875e"`、`count:1`（截断前 2417 字），不再返回 E_SERVICE。

边界：子会话事件含继承段（`firstLiveSeq` 前缀）；工具只按消息事件过滤展示，不改变宿主分页语义。`parent_session_id` 与目标 header 的 `parentSession` 不一致时，宿主会报 `subagent/unauthorized`，工具侧不吞。
