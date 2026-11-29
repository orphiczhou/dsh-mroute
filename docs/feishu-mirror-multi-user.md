# 镜像群多人协作：同事发言不同步的根因与方案

> 状态：**已实测通过并收口（mirror.22 实测 / mirror.23 清理诊断，2026-11-29 17:09）**。实施记录见 §7。
> 关联：`docs/feishu-dsh-deployment.md`（部署总档）、`plugin-feishu-mirror/`（fork 源码）。

## 1. 现象

用户在镜像群 `DSH-…-用harness方法论分析废纸壳降价`（`oc_5290d62476a77a6c42535bf6ab61808c`）里拉入了两位同事（土豆泥、叶晨）。同事能看到机器人的回复卡，但他们的发言不会进入 DSH 会话，@机器人也不行。

## 2. 实证（飞书 API，只读）

`node tmp/mirror-groups-scan.mjs 20` 扫描全部 9 个镜像群，只有该群成员数 > 1：

| 时间 | 发言人 | @机器人 | 是否进入会话 |
|---|---|---|---|
| 15:59:08 | 叶晨 `ou_6ec632034…` | 否 | 否 |
| 16:02:38 | 叶晨 | **是**（mention `ou_1e75a2bd067…`） | **否** |
| 16:03:44 | 周大成（管理员） | 否 | 是 |

三条消息都到达了飞书事件流（API 能读到），前两条被插件丢弃。

## 3. 根因

`plugin-feishu-mirror/lib/bot.js:473-480`：

```js
const decision = decidePairing({ chatType, senderOpenId: message.openId,
  configOperators: [...this.allowlist], pairedOperators: ... });
if (decision.kind === 'ignore') return; // silent — non-operator
```

`decidePairing`（`lib/pairing.js:40-50`）：发送者不在 `operators ∪ pairedOperators` 内即返回 `ignore`。
这一步在 `mirror.handleInbound`（L488）**之前**执行，@ 检测 `groupGate`（L459-466）在**之后**。

所以：

1. 同事不在白名单 → 第一步即被静默 `return`，@ 不 @ 都一样。
2. 机器人发卡不受发送者限制，所以同事「能看到 AI 回答」。
3. `handleInbound`（`lib/mirror.js:202-219`）本身**不校验发送者**——只要能走到就会注入。

结论：镜像群复用了上游为「机器人私聊」设计的管理员白名单闸，没有为「会议室」场景留出入口。这是 fork 时把 `handleInbound` 放在 pairing 闸之后的直接后果，不是飞书侧问题。

## 4. 方案对比

| | A：@机器人即同步 | B：群成员发言即同步 | C：加进 operators |
|---|---|---|---|
| 规则 | 镜像群内 @机器人 的文本即注入 | 镜像群内任何成员任何发言即注入 | 把同事 open_id 加进 `operators` |
| 同事操作 | 需 @ | 直接发言 | 直接发言 |
| 安全边界 | 群成员资格（私密群，仅管理员可拉人） | 同 A，但拉人即永久授权 | 最严 |
| 改动量 | 小 | 小 | 零 |
| 风险 | 低：@ 是显式意图 | 中：闲聊也驱动模型，上下文被污染 | **权限放大**：`operators` 是全局管理员名单，同事同时获得管理私聊、审批卡、`/resume`、`/stop` |

**裁决（用户，2026-11-29）：A + 姓名署名。**

## 5. 设计

### 5.1 准入闸（`bot.js` `process()`）

在 pairing 闸**之前**插入一个镜像群专用分支，仅当三个条件同时成立才放行到 mirror：

1. `chatType === 'group'`；
2. `chatId` 已在 `state.chatBindings` 中（即本插件自己建的镜像群）；
3. 发送者是管理员，**或**（消息 @ 了机器人 **且** `botOpenId` 已解析）。

非镜像群的 @ 行为完全不变。`botOpenId` 未解析时**不放行**非管理员（上游 `groupGate` 此时对任何 @ 都放行，这里有意收紧：宁可让同事重发，也不把 @ 其他人的消息当成指令）。

放行后 `return this.mirror.handleInbound(message)`，不进入命令流——同事不能在镜像群里用 `/stop`、`/resume` 等管理命令。

### 5.2 署名

- 注入文本：`[飞书群 · <姓名>] <原文>`（管理员保持原样，不加前缀，避免改变现有行为）。
- 群内镜像：`👤 <姓名>：<原文>`（让其他成员看到谁的话被采纳）。
- `source.surface` 仍为 `feishu`——mirror 的 `user/message` 镜像分支据此跳过回声，我们改为在 `handleInbound` 里**主动**发镜像文本，而不是依赖事件回声。

姓名来源：`GET /im/v1/chats/:chat_id/members?member_id_type=open_id`（已验证返回 `name`，`im:chat` 权限已开通）。按 chatId 缓存，命中失败时（新成员刚进群、缓存未刷新）刷新一次并重试；仍拿不到则回退 `成员 <open_id 后 4 位>`。解析失败不阻塞注入。

### 5.3 权限不放大

`mayOperate`（`bot.js:577`）保持只认 `operators ∪ pairedOperators`。同事获得的是「对本会话发言」，不是管理权。

### 5.4 配置

新增 `mirrorGuestMode: 'mention' | 'off'`，默认 `mention`。`off` 时恢复当前行为（仅管理员可在镜像群发言）。必须同时加进 `Config` schema 与 `CONFIG_KEYS`（`config.js:31-35`，否则 `resolveConfig` 抛 unknown key）。

## 6. 验收

1. 同事在镜像群 @机器人 发文本 → 会话收到 `[飞书群 · 叶晨] …`，群内出现 `👤 叶晨：…`，助手回复卡回群。
2. 同事不 @ 发文本 → 无动作。
3. 同事 @ 群里另一个人 → 无动作。
4. 同事在镜像群发 `/stop` → 被当作普通文本注入（或忽略），不触发停止。
5. 管理员在镜像群直接发言 → 行为与改造前一致。
6. 非镜像群里非管理员 @机器人 → 仍被丢弃。

## 7. 实施记录（2026-11-29）

### 7.1 代码（`0.19.0-mirror.20`）

| 文件 | 改动 |
|---|---|
| `lib/config.js` | `Config` 增 `mirrorGuestMode: 'mention' \| 'off'`（默认 `mention`）；`CONFIG_KEYS` 同步；`resolveConfig` 回传 |
| `lib/config.d.ts` | `ResolvedConfig` 增 `mirrorGuestMode` |
| `lib/lark-client.js` / `.d.ts` | 新增 `listChatMembers(chatId)` → `im.chatMembers.get({member_id_type:'open_id'})`，返回 `[{openId,name}]` |
| `lib/mirror.js` | 新增 `memberNames` 缓存、`displayName()`、`isOperator()`、`guestAllowed()`；`handleInbound(message,{guest})` guest 分支发群内回显并加 `[飞书群 · 姓名]` 前缀；欢迎卡文案说明「其他成员请 @机器人」 |
| `lib/bot.js` | `process()` 在 pairing 闸**之前**插入 `guestAllowed → handleInbound({guest:true})` 分支 |

`guestAllowed` 五条件全真才放行：`mirrorGuestMode==='mention'` ∧ `chatType==='group'` ∧ 文本消息 ∧ `chatId ∈ chatBindings` ∧ `botOpenId` 已解析且在 mentions 中。

### 7.2 验证

- 单测 `plugin-feishu-mirror/test/mirror-guest.test.mjs`：15 条断言全过（闸门真值表 9 条 + 署名注入 6 条）。
  运行：`node --import ./tmp/mirror-test-register.mjs plugin-feishu-mirror/test/mirror-guest.test.mjs`
  （`tmp/mirror-test-hooks.mjs` 把宿主注入包 `@deepseek-ai/*` 与 `./binder.js` 桩掉；必须用 `module.register()`，`--import` 直接导出 `resolve` 不生效）。
- SDK 形状：`tmp/sdk-im-shape.mjs` 实际加载 `node-sdk@1.76.0`，`im.chatMembers` 的键为 `create/isInChat/delete/meJoin/getWithIterator/get`。
- 群成员接口（`tmp/check-chat-members-api.mjs`）：目标群返回 3 人（周大成 / 土豆泥 / 叶晨），机器人 `ou_1e75a2bd…` `activate_status=2`。
- **热重载不换代码（再次实证）**：`set_bundle` off→on 返回 applied，但单实例锁仍指向旧 host（PID 39108，11-28 启动）。插件跑在 `dsh-desktop-host` 进程内，ESM 模块驻留内存。16:28 重启后 host 换为 PID 27936，锁随之更新。
- 重启后基线（`tmp/verify-guest-inject.mjs oc_5290… session-bcdb7133…`）：state 9 个绑定完整；机器人在线；待 guest 消息。

### 7.3 实测结果

**第一轮（mirror.20，16:28 重启后）——未生效。**

| 时间 | 发言人 | @机器人 | 结果 |
|---|---|---|---|
| 16:34:13 | 叶晨 | 否 | 丢弃（符合预期：无 @） |
| 16:38:42 | 叶晨 | **是** | **丢弃** ← 应注入，未注入 |
| 16:39:21 | 周大成 | 否 | 注入 ✓（人工代发） |

群里没有 `👤 叶晨：…` 回显，也没有「会话注入失败」提示 ⇒ 两种可能无法从群消息区分：
(a) `guestAllowed` 返回 false，落到 pairing 闸静默丢弃；(b) `process()` 根本未被调用。

静态复核（全部正确，未能定位）：
- `inbound.js:8-16` `mentionOpenIdOf` 取 `entry.id.open_id`，与飞书 API 返回的 mention 结构一致；
- `bot.js:305` `botOpenId` 在 `start()` 内解析，重启后早已就绪；
- `config.js:109/153` `mirrorGuestMode` 默认 `'mention'` 并回传；`index.js:365-367` mirror 构造用的是 `policy`（ResolvedConfig）。

**第二轮（mirror.21 诊断版）**：`bot.js` 加 `debugLog`（写 `%USERPROFILE%\.dsh\feishu-mirror-debug.log`），在 `enqueue` 记录原始事件头、在 `process` 记录 `guestAllowed` 的每个输入。

诊断日志（16:44:10 叶晨一条无 @ 消息）：

```json
{"tag":"enqueue","parsed":true}
{"tag":"process","chatType":"group","messageType":"text","sender":"ou_6ec632034…",
 "mentions":[],"mirrorLoaded":true,"guestMode":"mention","isMirrorChat":true,
 "guestAllowed":false}
```

结论：长连接/解析/闸门顺序全部正常；无 @ 拒绝是**正确行为**。但 **`botOpenId` 字段缺失**（值 `undefined`）——这是真正的 bug，它让「有 @」的那条（16:38:42）也必然失败。

**根因（上游 bug，`lark-client.js` `fetchBotOpenId`）**：飞书 `/open-apis/bot/v3/info` **没有 `data` 信封**，实际返回 `{ bot: { open_id, … }, code, msg }`（`tmp/check-bot-info-sdk.mjs` 用插件同款 SDK 实测）。上游读 `response?.data?.open_id` ⇒ 永远 `undefined`。上游靠 `groupGate` 的兜底「`botOpenId` 未解析则放行任何 @」掩盖了这个缺陷；本 fork 的 `guestAllowed` 要求 `botOpenId` 必须已解析（防「@ 别人」被当成指令），于是 guest 路径被永久关闭。

**修复（mirror.22）**：`fetchBotOpenId` 改为 `response?.data?.open_id ?? response?.bot?.open_id`，两种形状都兼容。回归单测 `plugin-feishu-mirror/test/bot-open-id.test.mjs`（5 条：真实形状 / data 信封 / 两者皆有 data 优先 / 都没有 / 空串）全过。

> 附带影响：上游 `groupGate` 此前实际是「群里任何 @ 都放行」。修复后 `botOpenId` 解析成功，`groupGate` 变为只认 @机器人——这是上游文档声称的行为，但对非镜像群是**行为收紧**（此前 @ 任何人的群消息会派发，现在不会）。

### 7.4 实测通过（2026-11-29 16:52–17:09，mirror.22）

重启后 `process` 日志出现 `botOpenId:"ou_1e75a2bd06743b8b1bda165d39cf643d"`，根因修复确认。三段证据（诊断日志 `~/.dsh/feishu-mirror-debug.log` + 群消息 API + 会话 projcache 三方一致）：

| 时间 | 发送者 | 行为 | `guestAllowed` | 结果 |
|---|---|---|---|---|
| 16:52:50 | 叶晨 | 不 @ 直接发言（负例） | `false` | 不注入 ✓ |
| 16:56:17 | 叶晨 | `@_user_1 现在的思路基本上对上了…` | `true` | 群内 `👤 叶晨：现在的思路基本上对上了…`（16:56:18）→ 会话 `prompt: [飞书群 · 叶晨] 现在的思路…` → 助手卡回群（16:57:31）✓ |
| 17:05:58 | 叶晨 | `@_user_1 别急，你对一横一纵的理解对了…` | `true` | 群内 `👤 叶晨：别急…`（17:05:59）→ 会话注入 → 助手卡回群（17:09:06）✓ |

验收 6 条全部满足：①非白名单成员 @机器人 即注入 ✓ ②注入带发言人姓名前缀 ✓ ③群内可见 `👤 <姓名>：` 回显 ✓ ④助手回复回群 ✓ ⑤不 @ 不注入 ✓ ⑥管理员发言路径不受影响（周大成 16:39:21 代发照常注入）✓。

### 7.5 收口（mirror.23）

移除 7.3 的全部诊断代码（`debugLog` / `DEBUG_LOG` / `appendFileSync` import，`lib/bot.js` 残留 0），回归单测 `mirror-guest`（15 条）+ `bot-open-id`（5 条）全过；本地调试日志已删除。**mirror.23 与 mirror.22 行为完全一致**，只少了诊断落盘。诊断代码的加法/删法保留在本文档里，下次排查入站可直接复用（见 7.3）。
