# 飞书卡片渲染取证报告：私聊正常、机器人自建私密群内"不是卡片形式"

> 取证人：子会话 `card-forensics`（父会话 lead）｜取证时间：2026-11-23 14:40–15:15（Asia/Shanghai）
> 性质：**只读取证**。全程未发送任何飞书消息、未改任何插件/配置文件、未读取或打印任何 app_secret（仅读了运行态文件 `dsh-feishu-state.json` 的键名与 chat_id 前缀）。
> 行号口径：均为 `read` 工具的 1 起始行号（与 `pwsh (Get-Content).Count` 的行数可能差几行，以 `read` 为准）。
> 证据强度标注：**【直接】**＝有源码行/官方文档原文支撑；**【推断】**＝由直接证据推出但未实测。

---

## 0. 一页结论

| # | 结论 | 强度 |
|---|---|---|
| C1 | **发送链路对私聊与群完全同一段代码**：`lark-client.js` `sendCard` → `im.message.create`（`receive_id_type:'chat_id'`，`msg_type:'interactive'`，`content: JSON.stringify(card)`）。SDK 对 `content` 零加工。SDK 源码/JSDoc 与官方文档均**没有**"群聊卡片需要 card_id / update_multi / uuid / 特殊字段"的要求。 | 【直接】§1、§3.1 |
| C2 | **带按钮的卡（Round 状态卡、ask 选项卡、回复卡）按代码根本不会发到镜像群**：它们全部取 `lastChatId`，而 `lastChatId` 的唯一写入点在镜像群分流 `return` 之后。运行态实测 `lastChatId`（`oc_be1…`）与 8 个镜像群绑定 **0/8 相等**。镜像群里由插件发出的只有 `welcomeCard`、`answerCard`（无按钮的 markdown 卡）和若干 `text` 消息。 | 【直接】§2.2、§2.3 |
| C3 | **用 `GET /im/v1/messages/:id` 读回的"请升级至最新版本客户端"形状没有判别力**：官方文档明示，不传 `card_msg_content_type=user_card_content` 时返回的是"接收消息内容中的卡片消息结构"，不返回发送时的原始卡片 JSON。现象 3 应从证据链中剔除。 | 【直接】§3.3 |
| C4 | 插件发送/镜像代码在"昨晚 → 今天"两个时点之间**字节未变**（`lark-client.js` mtime 2026-11-20，`mirror.js` mtime 2026-11-22 18:57，均早于昨晚创建的两个镜像群 19:06:27 / 19:13:59；用户所述"昨晚正常"是否正是这两次未确认）；桌面端二进制也未变（运行中的 8.7.0.23 自 2026-11-22 16:26 未重启）。 | 【直接（未变部分）】§2.4 |
| C5 | 镜像群 `answerCard` 是**单卡最多 10000 字符、不分段**（私聊路径按 3500 字符分段）；中文为主的长回答序列化后可逼近/超过官方 30 KB 上限，触发显式报错 `230025` 后 `sendCard` 返回 `undefined`，群内**静默无卡**（只有一条 `ctx.logger.warn`）。是否实际触发未验证。 | 【不对称：直接】/【触发：推断】§2.2 第 4 行、§5 R4 |
| C6 | 剩下无法由源码/文档解释的部分（同一张极简卡昨晚群内可渲染、今天不可渲染），差异不在发送侧可见的任何一层，只能在**飞书服务端对该会话的处理**或**客户端渲染状态**。需按 §5.2 的实验区分，本报告不执行发送。 | 【推断】§5 |

---

## 1. SDK 源码事实

SDK：`C:\Users\sir_c\.dsh\profiles\desktop\node_modules\@larksuiteoapi\node-sdk\`（v1.76.0；`lib\index.js` 未压缩，`read` 工具报告 107,447 行；`types\index.d.ts` 322,678 行）。

### 1.1 `im.message.create`（发送消息，卡片走这里）

`lib\index.js` L65923–L65947：

```js
/**
 * 发送消息
 * 调用该接口向指定用户或者群聊发送消息。支持发送的消息类型包括文本、富文本、卡片、群名片、个人名片、图片、视频、音频、文件以及表情包等。
 * ...
 */
const { headers, params, data, path } = yield this.formatPayload(payload, options);
return this.httpInstance.request({
    url: fillApiPath(`${this.domain}/open-apis/im/v1/messages`, path),
    method: "POST", data, params, headers,
    paramsSerializer: (params) => qs.stringify(params, { arrayFormat: "repeat" })
});
```

- `data`（含 `content`）原样进入 HTTP body，**没有任何按 `msg_type` 或 `receive_id_type` 的分支**。【直接】

### 1.2 `formatPayload` 与 HTTP 拦截器（确认 content 不被改写）

- `lib\index.js` L100742–L100785 `formatPayload`：合并 `payload.{params,headers,data,path}`，注入 `Authorization: Bearer <tenant_access_token>`，请求体为 `data: Object.assign(Object.assign({}, (payload?.data) || {}), targetOptions.data)` —— 只做浅合并。【直接】
- `lib\index.js` L185 `const defaultHttpInstance = axios__default["default"].create();`；L190–L194 请求拦截器仅补 User-Agent（`if (req.headers && !req.headers['User-Agent']) req.headers['User-Agent'] = FALLBACK_UA;`）；L196–L200 响应拦截器 `if (resp.config['$return_headers']) return {data: resp.data, headers: resp.headers}; return resp.data;` —— **不触碰请求体**。【直接】

### 1.3 `im.message.patch` / `update` / `reply`

- `lib\index.js` L65669–L65687 `im.message.patch`：JSDoc "更新已发送的消息卡片 / 通过消息 ID（message_id）更新已发送的消息卡片的内容。"；`url: fillApiPath(\`${this.domain}/open-apis/im/v1/messages/:message_id\`, path), method: "PATCH", data`。【直接】
- `lib\index.js` L65973–L65997 `im.message.update`：JSDoc "调用该接口编辑已发送的消息内容，支持编辑文本、富文本消息。如需编辑卡片消息，请使用[更新应用发送的消息卡片](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/patch)接口"。【直接】
- `lib\index.js` L66026–L66057 `replyByCard` / L66060–L66088 `createByCard`：**模板卡片**专用，SDK 自组 `msg_type: "interactive", content: JSON.stringify({ type: "template", data: { template_id, template_variable } })`；JSDoc "向同一用户发送消息的限频为 ==5 QPS==、向同一群组发送消息的限频为群内机器人共享 ==5 QPS=="。【直接】

### 1.4 类型声明（`types\index.d.ts`）

- L264214–L264229 `im.message.create`：
  ```ts
  create: (payload?: {
      data: { receive_id: string; msg_type: string; content: string; uuid?: string; };
      params: { receive_id_type: "open_id" | "user_id" | "union_id" | "email" | "chat_id"; };
  }, options?: IRequestOptions$1) => Promise<{ code?: number; msg?: string; data?: {...} }>
  ```
  （L267121–L267139 另有一处同形声明。）`uuid` 仅为可选字段；`msg_type` 是宽泛的 `string`。【直接】
- L266697–L266717 `im.message.patch`：`patch: (payload?: { data: { content: string; }; path: { message_id: string; }; })`。【直接】
- L263904–L263913 `im.message.reply`：`data: { content: string; msg_type: string; reply_in_thread?: boolean; uuid?: string; }`。【直接】
- L263958–L263969 `im.message.list` 入参含 `container_id_type / container_id / sort_type / page_size / card_msg_content_type?`；L263972–L264005 列表项字段含 `message_id / msg_type? / create_time? / update_time? / deleted? / updated? / chat_id? / sender{open_bot_id?…} / body{content}` —— **列表接口能直接看到每条消息的 `msg_type`**（§5.2 E0 的依据）。【直接】

### 1.5 `im.chat.create`（建群）

`lib\index.js` L66609–L66626，JSDoc 原文（节选）：

> 创建群 / 创建群聊，创建时支持设置群头像、群名称、群主以及群类型等配置，同时支持邀请群成员、群机器人入群。
> ## 注意事项
> - 如果你需要在已创建的群聊内邀请用户或机器人入群，可调用[将用户或机器人拉入群聊]接口。
> - 调用 API 只能创建普通消息群，消息形式可以选择对话消息或者话题消息。如果你需要直接创建话题群，请通过飞书客户端创建群组…

`method: "POST"`，`${this.domain}/open-apis/im/v1/chats`。JSDoc 无任何卡片渲染相关说明。【直接】

### 1.6 cardkit（插件未使用，仅供对照）

- `lib\index.js` L22446–L22456 `cardkit.v1.card.create` JSDoc："创建卡片实体 / 基于卡片 JSON 代码或卡片搭建工具搭建的卡片，创建卡片实体。用于后续通过卡片实体 ID（card_id）发送卡片、更新卡片等。 ## 使用限制;;- 本接口仅支持[卡片 JSON 2.0 结构]…;- 调用该接口时，不支持将卡片设置为独享卡片模式。即不支持将卡片 JSON 数据中的 `update_multi` 属性设置为 `false`。;- 一个卡片实体，仅支持发送一次。;- 卡片实体的有效期为 14 天。"
- L22478–L22483 `settings`："不支持将 update_multi 设为 false;- 调用该接口的应用身份（tenant_access_token）需与创建目标卡片实体的应用身份一致。"
- L22505–L22510 `update`："全量更新卡片实体…## 使用限制;- 本接口仅支持卡片 JSON 2.0 结构;- 不支持 update_multi=false;- 应用身份需一致"

**§1 小结**：SDK 是薄封装，`interactive` 的 `content` 是调用方给的字符串原样透传；SDK 源码与 JSDoc 中**不存在**任何"群聊卡片需 `card_id`/`update_multi`/`uuid`"的说法。【直接】

---

## 2. 插件：私聊 vs 群发路径差异

插件安装态：`C:\Users\sir_c\.dsh\profiles\desktop\node_modules\@local\dsh-feishu-mirror\`（v0.19.0-mirror.18，实体目录，与 `D:\Codes\DSH小插件\plugin-feishu-mirror\` 同名文件 SHA256 逐一相同）。

### 2.1 唯一出站面 `lib\lark-client.js`

L289–L305：

```js
async sendCard(chatId, card) {
    try {
        const response = await requestFeishu(() => this.client.im.message.create({
            params: { receive_id_type: 'chat_id' },
            data: {
                receive_id: chatId,
                msg_type: 'interactive',
                content: JSON.stringify(card),
            },
        }), { sleep: this.sleep });
        return response?.data?.message_id;
    }
    catch (error) {
        this.onError('send-card', error);
        return undefined;
    }
}
```

- L306–L318 `patchCard`：`this.client.im.message.patch({ path: { message_id: messageId }, data: { content: JSON.stringify(card) } })`，失败同样 `onError('patch-card', error)` 返回 `false`。
- L234–L250 `sendText`：同形，`msg_type: 'text'`。
- L255–L272 `createChatGroup`：`this.client.im.chat.create({ params: { user_id_type: 'open_id' }, data: { name, chat_mode: 'group', chat_type: 'private', user_id_list: openIds } })`。
- L101–L125 `requestFeishu`：响应 `code !== 0` 抛 `FeishuApiError`（L112–L114）；仅 429 / 飞书码 230020 / 11232 指数退避重试（MAX_RETRIES=2）。即**任何非限频错误都不会重试，直接进 `onError`**。
- `lib\index.js` L357：`onError: (what, error) => ctx.logger.warn('dsh-feishu: %s failed: %o', what, error)` —— 失败只留一条 warn 日志，**不会告知群里用户**。

### 2.2 差异表

| 项 | 私聊（p2p）路径 | 镜像群路径 | 同/不同 | 证据 |
|---|---|---|---|---|
| 1. HTTP 调用 | `im.message.create`，`receive_id_type:'chat_id'`，`msg_type:'interactive'`，`content=JSON.stringify(card)` | **完全相同** | **相同** | `lark-client.js` L289–L305（同一函数） |
| 2. `receive_id` 来源 | `lastChatId` | `sessionToChat[sessionId]` 或建群返回的 `chat_id` | 不同（但只是 chat_id 值不同） | `bot.js` L432–L437、L492–L494；`mirror.js` L203、L284 |
| 3. 卡片 schema/config | 所有构造器一律 `schema:'2.0'` + `config:{ width_mode:'fill' }` | `welcomeCard`/`answerCard` 同样 `schema:'2.0'` + `width_mode:'fill'` | **相同** | `card.js` L388–L389/456–L457/481–L482/607–L608/641/693；`ask-card.js` L164–L165/182–L183/198–L199；`new-card.js` L95–L96/116–L117/134–L135/147–L148/160–L161；`selector-card.js` L102–L103/129–L130/142–L143/155–L156/173–L174；`model-card.js` L105–L106/145–L146/184–L185/198–L199；`pairing.js` L62–L63/91–L92/109–L110；`btw-card.js` L67–L68；`bot.js` L1962–L1963；`mirror.js` L40–L41/71–L72 |
| 4. `update_multi` / `wide_screen_mode` / `streaming_mode` / `card_id` / `uuid` | 均未设置（全 `lib` grep 零命中） | 均未设置 | **相同** | grep `update_multi\|wide_screen_mode\|streaming_mode\|card_id\|uuid` 于 `lib\*.js` 零命中 |
| 5. 串行链 `this.chain(...)` | 走（`bot.js` L406–L411、L145–L152、L186–L187） | **不走**（`mirror.js` 直接 `this.lark.sendCard`） | 不同 | `mirror.js` L219、L275 |
| 6. create 后是否 patch | 是：`openCard` 建 → `beat` 变更才 `patchCard`（`bot.js` L1786–L1808、L1827–L1841）→ `settleRound`/`finalizeTurn` 收口（L1871–L1917、L1919–L1953） | **否**：只 create，从不 patch | 不同 | 同左 |
| 7. 长正文处理 | `replyLong` 按 `bodySegmentChars` 分段，默认 **3500** 字符/卡（`bot.js` L439–L446；`config.js` L19 `.default(3500)`） | `answerCard` 单卡 `truncateBody(text, MAX_CARD_CHARS)`，`MAX_CARD_CHARS = 10000`（`mirror.js` L20、L47），**不分段** | **不同** | 同左 |
| 8. 会出现在该会话里的卡 | Round 状态卡、ask 选项卡、回复卡、resume 列表卡… | **只有 `welcomeCard`（L219）与 `answerCard`（L275）**，均为"标题 + 单个 markdown 元素"、无按钮 | 不同 | `mirror.js` L69–L84、L38–L50 |
| 9. 会出现在该会话里的 `text` 消息 | 少量提示 | `👤 用户：…`（`mirror.js` L257、L315）、`本群是 DSH 会话镜像，目前只支持文本消息。`（L163）、`会话注入失败：…`（L168） | 不同 | 同左 |
| 10. 入站分流 | `process()` 走群 @ 门 → 更新 `lastChatId` | `handleInbound` 消费后 `return`，**不更新 `lastChatId`** | **不同（关键）** | `bot.js` L488–L494 |

### 2.3 关键发现：带按钮的卡按代码进不了镜像群（对应差异表第 10 行）

`lib\bot.js` L467–L494：

```js
async process(message) {
    ...
    if (decision.kind === 'offer-pairing') { await this.offerPairing(message.chatId); return; }
    // Mirror groups are session-scoped and intentionally exempt from the group @ gate ...
    if (this.mirror?.handleInbound(message) === true)
        return;                                                    // L488–L489
    if (message.chatType === 'group' && !this.groupGate(message))
        return;
    if (this.store.get().lastChatId !== message.chatId) {           // L492
        await this.store.update({ lastChatId: message.chatId });    // L493 —— 全仓唯一写入点
    }
```

读取 `lastChatId` 的发卡点：`bot.js` L432–L437（`reply`）、L439–L446（`replyLong`）、L1786–L1808（`openCard`）、L1871–L1917（`settleRound`）、L1919–L1953（`finalizeTurn`）、L2295–L2338（`askViaCard`：`this.lark.sendCard(chatId, buildAskCard(entry.questions, questionId))`）、L663–L707（`handleResumeList`）；另 `interactive.js` L39/100/140/260、`state-store.js` L31、L167–L168、L235、L250、L266–L267、L301、L424。【直接】

**运行态印证**（只读 `C:\Users\sir_c\.dsh\dsh-feishu-state.json`，mtime 2026-11-23T14:35:53，仅取键名与 chat_id 前 6 位）：

- `lastChatId = oc_be1…`；`chatBindings` 共 8 个镜像群（`oc_534…`/`oc_070…`/`oc_308…`/`oc_b18…`/`oc_529…`/`oc_7ac…`/`oc_a9a…`/`oc_4cc…`，建于 2026-11-20 19:04 ～ 2026-11-23 14:35）；`sessionToChat` 8 个值。
- **`lastChatId` 与 8 个镜像群 chat_id 相等数 = 0/8；`sessionToChat` 的值中等于 `lastChatId` 的 = 0/8。**

⇒ 在镜像群里发消息，永远不会把 `lastChatId` 切到该群；此后 agent 产生的 Round 状态卡 / ask 选项卡 / 回复卡都发往 `oc_be1…`（即管理私聊，或此前 @ 过机器人的会话）。**这是代码的确定行为，不是渲染故障。**【直接】

`welcomeCard`（`mirror.js` L69–L84）与 `answerCard`（L38–L50）的结构：

```js
{ schema: '2.0', config: { width_mode: 'fill' },
  header: { template: 'blue'|'green', title: { tag: 'plain_text', content: … } },
  body: { elements: [{ tag: 'markdown', content: … }] } }
```

### 2.4 "昨晚行、今天不行"区间内，本机哪些东西没变

| 对象 | 事实 | 证据 |
|---|---|---|
| 发送代码 | `lib\lark-client.js` mtime 2026-11-20 19:05（SHA256 前缀 `D8BACA2D9F98`），安装态 = 工作区源 | `Get-FileHash`/`Get-Item` |
| 镜像路由 | `lib\mirror.js` mtime 2026-11-22 18:57（`C45AB52D70EB`），**早于**昨晚创建的两个镜像群（19:06:27、19:13:59 建群；用户所述"昨晚正常"是否对应这两次未确认）；`package.json` mtime 2026-11-22 18:58（`0EA685B7423D`） | 同上；`dsh-feishu-state.json` 的 `chatBindings[].createdAt` |
| git | `plugin-feishu-mirror` 仅 1 个提交（`fff65e6` 2026-11-20 22:16），11-22 的 `mirror.js` 改动未提交，拿不到逐日 diff | `git log -- lib/mirror.js lib/lark-client.js lib/bot.js package.json` |
| 桌面客户端 | 运行中的 12 个 `Feishu.exe` 均为 `C:\Users\sir_c\AppData\Local\Feishu\app\Feishu.exe`，FileVersion **8.7.0.23**（该目录文件创建于 2026-11-22 09:24），进程 StartTime 全 = **2026-11-22 16:26** ⇒ 自昨晚起未重启、未换二进制 | `Get-Process`/`(Get-Item).VersionInfo` |
| 待接管版本 | `C:\Users\sir_c\AppData\Local\Feishu\8.8.3\` 创建于 **2026-11-23 11:19**（`lark.ini` 仍为 `app`，即尚未生效）；`%APPDATA%\LarkShell\update\` 活动 11-23 11:14–11:20 | `Get-ChildItem` |

⇒ 从昨晚建群（2026-11-22 19:06:27、19:13:59）到今天建群（2026-11-23 14:33:42、14:35:35），**插件发送/镜像代码与桌面端二进制都没有变化**（"昨晚正常"具体对应哪次建群未确认）。手机端版本、服务端灰度、客户端热更新资源、DSH 进程是否重启及其配置无本机证据。【直接（未变部分）/ 未知（其余）】

---

## 3. 官方文档摘录

### 3.1 发送消息
URL：https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/create （HTTP 200，最后更新于 2026-04-10）。注：任务书给的旧路径 `…/ukzMukzMukzM/im-v1/message/create` 现返回"文档不存在"。

> 应用需要开启机器人能力。 开启能力后需要发布版本才能生效。
> 给用户发送消息时，用户需要在机器人的可用范围内。
> 给群组发送消息时，机器人需要在该群组中，且在群组内拥有发言权限。

> 向同一用户发送消息的限频为 5 QPS、向同一群组发送消息的限频为群内机器人共享 5 QPS。
> 该接口仅支持在开发者后台创建的应用机器人调用，群自定义机器人无法调用该接口。

> content：消息内容，JSON 结构序列化后的字符串。
> 卡片消息、富文本消息请求体最大不能超过 30 KB

> uuid（选填）：自定义设置的唯一字符串序列，用于在发送消息时请求去重。持有相同 uuid 的请求，在 1 小时内至多成功发送一条消息。

- 文档"发送卡片请求示例"即 1.0 写法直发：`{"receive_id":"ou_…","msg_type":"interactive","content":"{\"elements\":[{\"tag\":\"markdown\",\"content\":\"…\"}]}"}`。
- 与本题相关的错误码（均为**显式** 400 报错）：230002 机器人不在群；230006 未启用机器人能力；230013 不在可用范围；230018 "当前操作被群设置禁止，例如群聊设置了仅指定成员可以在此群发言"；230020 频率限制；230025 消息体超长；230027 缺权限；230028 防泄漏审查；230034 receive_id 无效；230035 "没有发送消息的权限。请排查群聊是否已开启禁言、机器人是否被接收者屏蔽或受到租户维度的沟通权限管控"；230054 "This type of message is unavailable in the connection group. 私有互通群不支持发送特定的消息类型。如卡片消息。"；230075 密聊/密盾聊；230099 "Failed to create card content"（子码 100290 / 11310 "element exceeds the limit" / 200621 "parse card json err" / 200861 "cards of schema V2 no longer support this capability…unsupported tag" / 200570）。
- **全文没有"群聊发卡片需 card_id / update_multi / 特殊字段"的要求，也没有"群内卡片被降级为文本/占位"的条目。**【直接】

### 3.2 卡片 JSON 2.0 结构 / 1.0 结构 / 2.0 更新说明

https://open.feishu.cn/document/feishu-cards/card-json-v2-structure （HTTP 200，最后更新于 2025-06-23）：

> 卡片 JSON 2.0 结构支持飞书客户端 7.20 及之后版本。当使用 JSON 2.0 结构的卡片发送至低于 7.20 版本的客户端时，卡片标题可正常显示，但内容将展示兜底的升级提示文案。
> 卡片 JSON 2.0 结构暂时仅支持共享卡片，不支持独享卡片配置。即 update_multi 参数仅支持设为 true.
> 卡片 JSON 2.0 结构中，一张卡片最多支持 200 个元素（如 tag 为 plain_text 的文本元素）或组件。

- `schema`："默认为 1.0 版本。要使用 JSON 2.0 结构，必须显示声明 2.0"；`config` 表：`streaming_mode` 默认 false、`update_multi` 默认 true、`width_mode` default/compact/fill。**全文无任何单聊/群聊差异说明。**

https://open.feishu.cn/document/feishu-cards/card-json-structure （HTTP 200，最后更新于 2024-12-18）：

> fallback 用于为卡片添加全局降级规则。触发降级时，卡片将全局展示"请升级客户端至最新版本后查看"占位图。注意：该字段要求飞书客户端的版本为 V7.7 及以上。
> 在构建卡片时，若使用仅在较新版本客户端中支持的组件，那么在低版本的飞书客户端上，该组件将显示"请升级至飞书最新版本以查看内容"的提示。

- `fallback.trigger_conditions.type` = `min_client_version` / `element_tags`。⇒ 官方把"升级提示"定义为**客户端版本门控的渲染降级**，属客户端渲染期行为。【直接】

卡片 JSON 2.0 版本更新说明（canonical https://open.feishu.cn/document/feishu-cards/card-json-v2-breaking-changes-release-notes ；正文抓取自镜像 https://open.xfchat.iflytek.com/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/card-json-v2-breaking-changes-release-notes ，最后更新于 2025-03-07）：

> 卡片 JSON 2.0 结构支持飞书客户端 7.20 及之后版本。当使用 JSON 2.0 结构的卡片发送至低于 7.20 版本的客户端时，卡片标题可正常显示，但内容将展示兜底的升级提示文案。
> 卡片 JSON 2.0 结构暂时仅支持共享卡片，不支持独享卡片配置。即 update_multi 参数仅支持设为 true。
> 属性校验变更：1.0 传入不支持的属性作忽略处理｜2.0 传入不支持的属性将报错
> 废弃备注组件 & 交互模块：2.0 结构不再支持备注（note）组件和交互模块（"tag" 为 "action"）

- 文档只列不兼容差异，**没有"1.0 结构已下线/被服务端降级"的语句**。【直接】

### 3.3 读取卡片：为什么读回是"请升级"（解释背景现象 3）

https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/get 与 https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/list （均 HTTP 200，最后更新于 2026-04-10），两处同一原文：

> card_msg_content_type 参数仅控制卡片消息的返回格式，不会影响其他类型消息的返回格式。
> - 不传该参数（默认）：返回的卡片结构参考接收消息内容中的卡片消息结构，不支持返回发送时的原始卡片 JSON。
> - 传入 user_card_content：返回发送时的原始卡片 JSON。1.0 卡片请参考卡片 JSON 1.0 结构；2.0 卡片请参考卡片 JSON 2.0 结构。
> - 版本区分：当返回的消息体为卡片时，可通过 schema 字段来区分该卡片是 1.0 还是 2.0 版本

⇒ 读回的 `{"title":…,"elements":[[{"tag":"img",…},{"tag":"text","text":"请升级至最新版本客户端，以查看内容"},…]]}` 是**文档规定的默认返回格式**，对"客户端是否渲染"无判别力。【直接】独立旁证：https://github.com/openclaw/openclaw/issues/27717 （"When a user replies to a message containing rich content (images, cards, etc.) in Feishu, the replied_message context shows: 请升级至最新版本客户端，以查看内容"，示例 body 形状与本题完全一致，而该 issue 里用户侧卡片本身可见）。

另：`message/list` 文档"前提条件"——"获取消息时，机器人必须在被查询的群组中"；权限上支持应用身份（需 `im:message.group_msg`）与用户身份（需 `im:message.group_msg:get_as_user`）。

### 3.4 创建卡片实体 / 创建群

https://open.feishu.cn/document/cardkit-v1/card/create （HTTP 200，最后更新于 2025-07-03）：

> 本接口仅支持卡片 JSON 2.0 结构或卡片搭建工具搭建的新版卡片。
> 调用该接口时，不支持将卡片设置为独享卡片模式。即不支持将卡片 JSON 数据中的 update_multi 属性设置为 false.
> 一个卡片实体，仅支持发送一次.
> 卡片实体的有效期为 14 天。

- 错误码 300302 "update_multi property is false"、300303 "Only schema 2.0 is supported"、200860 "卡片体积超限。建议卡片大小控制在 30KB 以内."。**没有任何"发到群聊必须用 card_id"的表述。**

https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat/create （HTTP 200，最后更新于 2024-11-25）：

> 调用 API 只能创建普通消息群，消息形式可以选择对话消息或者话题消息。如果你需要直接创建话题群，请通过飞书客户端创建群组，创建时群模式选择 话题。

- `group_message_type` 默认 `chat`；`chat_mode` 可选值**仅** "group：群组"（默认 group）；`chat_type` private/public（默认 private）；`owner_id` "不填时指定建群的机器人为群主"；`bot_id_list` "操作此接口的机器人会自动入群"。⇒ 插件建的就是"普通消息群·私有群"，全是默认值，无特殊群类型。【直接】

### 3.5 未搜到的
- 未搜到官方"群聊 卡片 不显示/显示为文本"FAQ。
- 未搜到 `larksuite/node-sdk` issues 中"群聊卡片不显示"条目。
- 第三方相关记录（非官方，仅供参照）：openclaw PR https://github.com/openclaw/openclaw/pull/54902 （"the interactive card msg_type is not rendered by older Feishu clients, showing '请升级至最新版本客户端'" —— 针对**回复/引用上下文**里的旧客户端）；hs3180/disclaude issue #1711（bot 读不到被引用卡片内容，与 §3.3 同类）。

---

## 4. 开源实现对照

| 维度 | 本插件 `dsh-feishu-mirror` 0.19.0-mirror.18 | `proma-ai/Proma`（本机 `vendors\proma-ai--Proma\apps\electron\src\main\lib\`） |
|---|---|---|
| 建群 | `im.chat.create`，`chat_mode:'group'`，`chat_type:'private'`，`user_id_list:[operator]`（`lark-client.js` L255–L272） | **逐字段相同**：`im.chat.create({ data: { name, chat_mode: 'group', chat_type: 'private', user_id_list: [userOpenId] }, params: { user_id_type: 'open_id' } })`（`feishu-bridge.ts` L1156–L1168） |
| 发卡 | `im.message.create`（`msg_type:'interactive'`，`content: JSON.stringify(card)`）（`lark-client.js` L289–L305） | 同形（`feishu-bridge.ts` L2466–L2484）；**群聊有上一条用户消息时改走 `im.message.reply`**（L2493–L2529、L2552–L2563；注释 L2534 "群聊时使用 reply（线程回复），单聊时使用 create。"） |
| 卡片结构 | 一律 schema **2.0** + `width_mode:'fill'` | schema **1.0**（无 `schema` 字段）：`config: { wide_screen_mode: true }` + `elements: [{tag:'markdown'},{tag:'hr'},{tag:'note',…}]`（`feishu-message.ts` L26–L48、L53–L64） |
| cardkit / `update_multi` / `streaming_mode` / `uuid` | 均未用 | 均未用（`feishu*.ts` grep 零命中） |
| patch 流式 | p2p 的 Round 卡 create→patch | 无 |
| 群内是否正常渲染 | 用户报告：昨晚可、今天不可 | **无运行态证据**（源码无法证明） |

⇒ 两个实现发送形态同构；Proma 没有任何"群里发卡的额外秘诀"。【直接】

---

## 5. 结论

### 5.1 候选根因（按证据强度排序）

**R1｜【直接证据】在镜像群里找不到"带按钮的卡"是路由使然，不是渲染问题。**
Round 状态卡、ask 选项卡、回复卡全部发往 `lastChatId`（`bot.js` L432–L437/L1786–L1808/L2295–L2338），而镜像群入站在 `lastChatId` 写入点之前就 `return`（L488–L489 对 L492–L493）；运行态 `lastChatId` 与 8 个镜像群 0/8 相等。镜像群只会有 `welcomeCard` / `answerCard`（无按钮 markdown 卡）和 `text` 消息。

**R2｜【直接证据】"读回是请升级占位"不构成任何降级证据。** 见 §3.3；要看真实卡片须加 `card_msg_content_type=user_card_content`。

**R3｜【直接证据（排除性）】发送侧无私聊/群差异。** 同一 `sendCard`、SDK 零加工、无 `update_multi`/`uuid`/`card_id` 差异、建群参数全为默认值、官方文档无群聊卡片特殊要求，且列出的失败全是显式报错。⇒ "SDK/插件对群聊 content 做了特殊处理""必须用 cardkit""群类型特殊"三项**排除**。

**R4｜【不对称：直接证据；是否触发：推断】镜像群回答卡可能因超 30 KB 被服务端拒绝，表现为"群里没有卡"。**
`answerCard` 单卡最多 10000 字符（`mirror.js` L20、L47；`text.js` L41–L49 按字符截断）不分段；私聊按 3500 字符分段（`config.js` L19、`bot.js` L439–L446）。中文为主时 10000 字符 ≈ 30,000 字节 UTF-8，加 JSON 转义与信封即可越过官方上限（§3.1 "卡片消息…最大不能超过 30 KB"）→ `230025` → `FeishuApiError` → `sendCard` 返回 `undefined` → 仅 `ctx.logger.warn`，群内静默。

**R5｜【推断】用户在群里指认为"不是卡片"的那条消息，可能本就是 `text` 消息。** 镜像群混排 `👤 用户：…`（`mirror.js` L257、L315）等 text 消息与少量卡片，且失败时无任何提示（§2.1）。

**R6｜【推断】剩余差异在飞书服务端/客户端侧。** 插件代码与桌面端二进制在"昨晚行→今天不行"区间未变（§2.4），故变化只能来自：飞书服务端对该会话的处理（灰度/租户策略/群状态）、客户端热更新资源、手机端自动升级、或两次所发内容本身不同。本机无证据可再细分。

**已排除（有文档/源码证据）**：实验身份不是群成员时会显式 `230002` 而非静默；`230054`（"私有互通群不支持…卡片"）只针对跨企业私有互通群，与 API 建的普通私有群无关，且同样显式报错。

### 5.2 最小验证实验（本会话不执行；E0–E3、E7 只读）

| # | 做什么 | 看什么 | 判定 |
|---|---|---|---|
| **E0（只读，首选）** | 用**机器人应用**（DSH-Laptop `cli_ab8ab34341789d07`）的 tenant token，或具备 `im:message.group_msg:get_as_user` 的用户身份，调 `GET /open-apis/im/v1/messages?container_id_type=chat&container_id=<镜像群 oc_…>&sort_type=ByCreateTimeDesc&page_size=50`（`card_msg_content_type=user_card_content`） | 每条的 `msg_type`、`sender.open_bot_id`、`create_time`、`body.content`、`deleted`/`updated` | 用户所指消息 `msg_type=text` ⇒ R1/R5 成立，卡片根本没发进群；`msg_type=interactive` 且 `body.content` 是完整卡片 JSON ⇒ 卡已在群里，是客户端没渲染 ⇒ 做 E5/E6；列表里根本没有对应时间的机器人消息 ⇒ 发送失败，做 E3/E7 |
| **E1（只读）** | 对 E0 中的卡片 message_id 调 `GET /im/v1/messages/:id?card_msg_content_type=user_card_content` | 原始卡片 JSON 的 `schema`、`config`、`body.elements[0].tag` | 与发送内容逐字一致 ⇒ 服务端存的是正确卡片 |
| **E2（只读）** | `GET /open-apis/im/v1/chats/<镜像群 chat_id>` | `chat_mode`、`chat_type`、`group_message_type`、外部群/保密等标记 | 若为 `thread`/话题群或有异常设置 ⇒ 解释"样式不同"；若全为默认 ⇒ 排除群类型因素 |
| **E3（只读）** | 在 DSH 运行日志里查 `dsh-feishu: send-card failed`、`dsh-feishu: mirrored session`、`mirror answer card failed` | `FeishuApiError` 的 code/msg、出现时间与群的对应 | 出现 `230025`/`230099`/`200621` 等 ⇒ R4/R-发送失败成立；只有 `mirrored session … → chat …` 而无失败 ⇒ 群内 create 成功，转向客户端侧 |
| **E7（只读，本地）** | 对一条失败回答离线计算 `Buffer.byteLength(JSON.stringify(answerCard(title, text)), 'utf8')` | 字节数 | > 30,000（或 30,720）⇒ 必 `230025` |
| **E4（发送 2 条，需用户授权）** | 同一 app、同一 token、相邻时间，把**同一张**官方示例最小卡（2.0：`schema`+`body.elements[0]=markdown`）分别发 p2p 与镜像群 | 两次 HTTP 响应 `code/msg/message_id`；两处客户端渲染 | 群内 `code=0` 得 `message_id` 但不渲染而 p2p 渲染 ⇒ 问题在服务端对该 chat 或客户端；群内报错 ⇒ 按 §3.1 错误码对表 |
| **E5（客户端）** | 完全退出飞书桌面端（8.8.3 已于 11-23 11:19 下载待接管）后重开，回看 E0 里确认过的同批 `interactive` 消息 | 历史卡片是否变为正常渲染 | 重启后正常 ⇒ 客户端态问题（缓存/热更新/版本接管），非发送侧 |
| **E6（对照）** | 同一 app 另建一个群或用用户自建群（机器人被拉入）重发 E4 的卡 | 渲染结果 | 新群正常而镜像群不正常 ⇒ 会话级状态（服务端对该 chat），可对飞书提工单并附 E0/E1 的 `message_id` |

---

## 6. 证据不足之处

1. **"群内不渲染"本身无机器可读证据**：本会话未看到群内消息的 `msg_type`/`content`（E0 未执行——只读，但需机器人身份 token，本会话不触碰凭据）。R5（看错成 text 消息）因此无法排除。
2. **实验发送身份不明**：任务书所述"schema 1.0 / 2.0 / cardkit 三种都试过""极简卡昨晚行今天不行"的发起来源（哪个 app、哪个 token、哪个 chat_id、HTTP 响应码）未取证；`session_search("send-card", since 2026-11-21)` 超时未得结果。`lark-cli` 绑定的是另一个 app（`cli_aa948d1e65789bd7`，见 AGENTS.md §4），它不在镜像群内，按文档会显式 `230002`。
3. **插件运行日志未定位**：`C:\Users\sir_c\.dsh\**\*.log` 下只有 pnpm/turbo 日志，没有找到承载 `ctx.logger.warn('dsh-feishu: send-card failed…')` 的文件 ⇒ 群内 `sendCard` 是否成功返回 `message_id` 无日志证据，R4 是否实际触发未知。
4. **手机端版本无本机证据**；桌面端热更新资源是否变化无法从文件时间判断；8.8.3 尚未生效，其行为未测。
5. **Proma 群内卡片是否正常渲染**：只有源码，没有运行态证据。
6. **未读到飞书服务端行为**：官方文档只覆盖 API 契约；"同一卡片在同一客户端、不同会话渲染不同"没有任何官方说明可引，R6 只能停留在推断。
7. **未抓取**：官方消息卡片总览（https://open.feishu.cn/document/common-capabilities/message-card/message-card.md ）、`im.chat.get` 文档（E2 的字段名以 SDK/常识为准，未逐字核对）。
8. `dsh-feishu-state.json` 的第 4 个绑定 createdAt 为 ISO 字符串（其余为毫秒数），首次脚本在该行报错后已重跑确认 8/8 均不等于 `lastChatId`；此不一致本身与本问题无关，仅记录。

---

## 附：取证命令与对象清单（可回查）

- SDK：`read` `lib\index.js` L185–L204、L65669–L65687、L65923–L65947、L65973–L65997、L66026–L66088、L66609–L66626、L100742–L100809、L22446–L22510；`read` `types\index.d.ts` L263904–L264233、L266697–L266717、L267121–L267139。
- 插件：`read` `lib\lark-client.js` L228–L319；`lib\mirror.js` L12–L85、L150–L346；`lib\bot.js` L400–L509 及上文所引各段；`lib\inbound.js` L33–L100（`chatType: message?.chat_type ?? ''`，L93）；`lib\text.js` L41–L49；`grep` `onError|update_multi|wide_screen_mode|streaming_mode|card_id|uuid|width_mode|schema:`。
- 运行态：`pwsh` 只读 `C:\Users\sir_c\.dsh\dsh-feishu-state.json`（`Get-Content -Raw | ConvertFrom-Json`，只输出键名、chat_id 前 6 位、title、相等判定）；`Get-FileHash`/`Get-Item` 比对安装态与工作区；`Get-Process Feishu.exe`；`Get-ChildItem C:\Users\sir_c\AppData\Local\Feishu`。
- Proma：`read` `feishu-bridge.ts` L1140–L1179、L2531–L2582；`feishu-message.ts` L1–L80；`grep sendCardToChat|sendCardMessage\(|buildAgentReplyCard\(`。
