# NOTICE

本包 `@local/dsh-feishu-mirror` 是 [`@aiwayds/dsh-feishu`](https://www.npmjs.com/package/@aiwayds/dsh-feishu) 0.18.0 的本地 fork，原作者 fan56，Apache-2.0。

- 上游仓库：<https://github.com/fan56/dsh-feishu>
- 上游版本：0.18.0（`lib/` 与 `skills/` 原样保留）
- 本 fork 修改：
  - 新增 `lib/mirror.js`：`SessionMirror` 监听宿主 `session/created`，为每个根会话创建飞书私密群并维护 `chatBindings` / `sessionToChat`；群内文本免 @ 注入对应会话，助手最终回复卡片回群。
  - `lib/config.js`：新增 `mirrorMode`、`mirrorGroupPrefix`、`mirrorGuestMode` 三个配置键。
  - `lib/state-store.js`：运行态增加 `chatBindings` 与 `sessionToChat`，并兼容字符串/对象两种映射值。
  - `lib/lark-client.js`：新增 `createChatGroup`、`updateChatName`、`listChatMembers`；**修复上游 bug** `fetchBotOpenId` 只读 `response.data.open_id`，而 `/open-apis/bot/v3/info` 实际返回 `response.bot.open_id`（无 data 信封），导致上游 `botOpenId` 恒为 undefined。
  - `lib/bot.js`：启动/停止镜像路由器；入站消息在 group @ gate 之前交给镜像路由器；**多人协作**——非白名单群成员 @机器人 的消息在管理员白名单闸（`decidePairing`）之前放行给镜像路由器，带发言人姓名注入，不进入管理命令流。
  - `lib/index.js`：构造 `SessionMirror` 并注入 `FeishuBot`；单实例锁按 DSH_HOME 取哈希后缀（同机多实例不互斥）。
  - `cordis.patch.yml`：bundle 名改为 `@local/dsh-feishu-mirror`，insert id `dsh-feishu-mirror`。
  - 新增 `test/`：`mirror-guest.test.mjs`（多人协作准入真值表与署名注入）、`bot-open-id.test.mjs`（`fetchBotOpenId` 两种响应形状回归）、`send-files.test.mjs`（附件路径边界、分流与上传/发送失败区分）。
  - 卡片改为 schema 1.0（`wide_screen_mode` + markdown），群内有用户消息时用 `reply` 锚定回复；回复按 3500 字符分段。
  - **附件发送**：新增 `lib/send-files.js`（路径解析/边界/大小校验/图片-文件分流/上传发送编排）、`lib/send-tool.js`（注册 agent 工具 `feishu_send`，按调用会话 `exec.agent.session.id` 找镜像群、按 `header.cwd` 解析路径）；`lib/lark-client.js` 新增 `uploadImage`/`uploadFile`/`sendImage`/`sendFile`；`lib/mirror.js` 新增 `chatIdOf`；`lib/index.js` 在 bot 启动后注册工具、teardown 与启动失败路径释放。
   - **入站附件**：新增 `lib/receive-files.js`（图片经宿主附件服务成图像块，无服务时落盘降级；文件落盘到会话 cwd 的 `feishu-inbound/` 并可选附文件块；大小上限与失败原因）；`lib/inbound.js` 解析 `file` 消息的 `file_key` / `file_name`，以及富文本 `post`（粘贴的截图：内嵌图逐张成图像块、说明文字作附言、纯文字按文本处理）；`lib/lark-client.js` 新增 `downloadResource`（`downloadImage` 改为其别名）；`lib/mirror.js` 的 `guestAllowed` 对图片/文件免 @ 放行（管理员不走此路），`handleInbound` 把附件交给 `receiveAttachment`（署名注入、群内回显、收到表情、失败提示），新增 `promptContent`；新增 `test/receive-files.test.mjs`、`test/rich-text.test.mjs`。
   - **上游缺陷修复（日志桥）**：`bridgeSdkLogger` 对非字符串日志参数用 `JSON.stringify`，而 SDK 在资源下载得到非 JSON 响应时会以 warn 级打出含 TLSSocket 的原始响应对象，`JSON.stringify` 抛 `Converting circular structure to JSON`，使**资源下载请求本身失败**（上游私聊收图路径同样受影响）。改为循环安全、截长的对象描述。
   - **上游缺陷修复（表情键）**：`EMOJI_SEEN` 原值 `EYES` 不是飞书合法的 `emoji_type`（接口回 `231001 reaction type is invalid`），「已收到」表情从未加上；改为合法的 `Get`。`EMOJI_DONE` 保持 `THUMBSUP`；错误分支的 `THUMBSDOWN` 改为表内的 `ThumbsDown`。
   - **回复卡去重竞态**：`sendAnswer` 原先等卡片发送完成才登记「已发」，而 `turn/end` 通常在卡片还在途时就到达，兜底分支因此把同一条回复再发一遍（短回答每轮出现两张相同的卡）。改为发送前先占位、失败再释放；新一轮 `user/message` 清除占位，同一会话后来给出完全相同的回答不会被吞掉。新增 `test/mirror-answer.test.mjs`（在修复前的代码上可复现「两张」）。
    - **普通群独立会话**：`lib/config.js` 新增 `groupChats`、`groupChatCwd`（随包 `cordis.patch.yml` 默认 `groupChats: on`）；`lib/mirror.js` 新增懒接入流程（`adoptGroupChat` / `createGroupSession` / `bindGroupChat` / `groupCommand`）——手工拉入的普通群以 `kind: 'group'` 的绑定复用镜像群的入站/出站逻辑，首条可受理消息触发 `SessionBinder.createNew`（带模型选择；取不到默认模型时拒绝接入并说明原因），接入期间产生的其他根会话照常走镜像建群，群会话自身不建镜像群、不改群名，群内只认 `/status` `/new` `/stop`；`lib/bot.js` 的 `process()` 在最前面调用 `adoptGroupChat`；新增 `test/mirror-group-chat.test.mjs`。
    - **管理员 @同事不进会话**：`lib/mirror.js` 的 `SessionMirror` 在 `start()` 时解析一次机器人自身 open_id（`botId`）；`handleInbound` 对管理员（非 guest）的文字先过 `addressedToColleague(message)`——消息里有 @ 且其中没有机器人 → 只留在群里，不注入、不回卡、不作回复锚点。机器人 id 未解析时不跳过任何消息；@ 了同事也 @ 了机器人的消息照常进会话。
    - **收到的文件改放独立区域**：`lib/config.js` 新增 `inboundDir`（默认空）；`lib/index.js` 以 `policy.inboundDir` 或 `<DSH home>/feishu-inbound` 作为 `SessionMirror` 的 `inboundRoot`；`lib/mirror.js` 按会话 id 前 8 位分子目录（`inboundDirFor`）并经 `message.inboundDir` 下传；`lib/receive-files.js` 的 `inboundDir` / `inboundPath` / `saveToDisk` 接受该目录，优先于 `<会话 cwd>/feishu-inbound`——群成员发来的文件不再落进会话的项目目录。测试：`test/mirror-guest.test.mjs`（@同事规则、`botId` 解析、独立区域路径）与 `test/receive-files.test.mjs`（`message.inboundDir` 优先）。
    - **漏建的镜像群在首条用户消息时补建**：桌面端「新建会话」时改了目的目录，宿主可能复用目标工作区里早已存在的空会话而不发 `session/created`，这类会话原先永远没有镜像群。`lib/mirror.js` 把建群主体抽成 `mirrorSession(session)`，除 `session/created` 外，未绑定的根会话收到首条用户消息（距今不超过 7 天）时也走它；群名优先取宿主已通告的 `session/title`（`loggedTitle`），建群期间到达的助手回答暂存到 `pendingAnswers`、绑定后补发一次。测试：`test/mirror-late.test.mjs`。

原包 LICENSE 保留在 `LICENSE`（Apache-2.0）。本 fork 的修改同样按 Apache-2.0 发布。
