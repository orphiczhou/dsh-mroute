# DSH × 飞书接入与知识库部署方案

> 状态：聊天桥插件已安装并 active（@aiwayds/dsh-feishu 0.18.0）；飞书应用已创建，5 项应用身份权限已开通，两个知识库已建并分享给用户。知识库层使用官方 `@larksuiteoapi/lark-mcp` + 飞书多维表格（Bitable），MCP 配置已写入，待 DSH 重启后工具生效。
> 日期：2026-11-20。本文件是部署记录与操作手册，不含任何 App Secret / Token。

## 1. 目标与边界

1. 在飞书里与 DSH 会话对话、接收审批/提问卡片、在手机上继续桌面会话。
2. 建立两个知识库：
   - **个人知识库（Personal KB）**：用户私有的笔记、文档、灵感、决策记录；只有用户本人与用户授权的 DSH 实例可访问。
   - **Agent 公用知识库（Public KB）**：多个 Agent/多台虚拟机共享的事实、约定、证据、踩坑记录；按“可引用、可追溯、可冲突标注”的方式维护。
3. 为未来局域网多台虚拟机上的 Agent 协作预留结构，不在本阶段实现跨机网关。

## 2. 选型结论

### 2.1 聊天桥：@aiwayds/dsh-feishu 0.18.0

- 单 insert，不覆盖宿主行；与 DSH 0.2.2-rc.3 兼容（peer 仅可选 `@deepseek-ai/dsh-skill`）。
- 驱动**已有** DSH 会话，支持 `/resume`、审批卡、ask_user 卡、`/model` `/think` `/permission`、群聊 @、图片、后台推送、配对模式。
- 已安装、已 active；插件内置 `dsh-feishu-config` 技能作为配置正源。

### 2.2 知识库：@larksuiteoapi/lark-mcp 0.5.1 + Bitable

- 官方 OpenAPI MCP，Bitable 可读写；Docx 只能导入/读取，不能直接编辑（官方限制）。
- 本地部署在 `C:\Users\sir_c\.dsh\mcp\lark-mcp`（`npm install --ignore-scripts`，196 包）。
- 用 stdio + 环境变量传凭据，避免 secret 进命令行；MCP 配置开 `expandTemplates` 解析 `${credential:...}`。
- 工具面按 KB 需要裁剪（Bitable app/table/field/record、docx import/raw、drive permission、wiki read），避免系统提示膨胀。

### 2.3 为什么不用本地知识库插件

`dsh-knowledge-base` / `dsh-knowledge-base-local` 绑定单机存储，无法满足“飞书内查看 + 多机 Agent 共享”。飞书 Bitable 天然多端、可分享、可 API 读写，适合作为共享事实层。

## 3. 部署阶段

### 阶段 A：飞书应用与聊天桥（已完成 2026-11-20）

实际结果：应用 `DSH-Laptop`（`cli_ab8ab34341789d07`），机器人 open_id `ou_1e75a2bd06743b8b1bda165d39cf643d`，操作者 open_id `ou_6cfded525e9b85bc9e944ea0cabe6900`；`/feishu-onboard` 已成功，状态文件 `pairedOperators` 已写入。

1. 在 Web GUI 输入 `/feishu-onboard`。
2. 选择「没有 — 扫码一键创建（推荐）」。
3. 打开 ask 卡 detail 中的链接（或终端二维码），用手机飞书扫码确认。
4. 回到卡片点「我已完成确认」。
5. 插件写入：
   - 凭据 refs：`DSH_FEISHU_APP_ID`、`DSH_FEISHU_APP_SECRET`（`~/.dsh/.credentials.yaml`，经 DSH credentials 服务）
   - 管理员：`C:\Users\sir_c\.dsh\dsh-feishu-state.json` 的 `pairedOperators`
   - 同进程热激活，日志出现 `dsh-feishu: armed (1 operator(s), feishu)`
6. 在飞书私聊机器人发一条消息验证；再发 `/resume` 绑定本会话。

### 阶段 B：补知识库权限（已完成 2026-11-20）

扫码创建的应用默认只有 IM 六项权限。需要补：

| 权限 | 用途 |
|---|---|
| `bitable:app` | 多维表格读写 |
| `docx:document` | 云文档读取 |
| `docx:document:create` | 导入创建云文档 |
| `drive:drive` | 上传导入文件、加协作者 |
| `wiki:wiki` | 知识库节点读取（可选，预留） |

操作（实际执行）：打开
`https://open.feishu.cn/app/<APP_ID>/auth?q=bitable:app,docx:document,docx:document:create,drive:drive,wiki:wiki&op_from=openapi&token_type=tenant`

**必须带 `token_type=tenant`**；否则弹窗默认停在“用户身份权限”tab，5 个复选框全部 disabled。带此参数后 5 个复选框可勾选，点“确认开通权限”后表格立即显示“应用身份 / 已开通”；版本页仍显示“当前修改均已发布”，无需另建版本。API 复核：`GET /open-apis/drive/v1/files` 200、`GET /open-apis/wiki/v2/spaces` 200、`GET /open-apis/bitable/v1/apps/<fake>` 返回 91402（仅假 token）——权限已生效。

### 阶段 C：接入 lark-mcp（已完成 2026-11-21，包装插件版）

实际：`@local/lark-kb-mcp` 已安装；profile patch 中由它 insert `lark-kb-wrapper`（`serverName: lark-kb`）。**不要**直接把 `@deepseek-ai/dsh-mcp-client` 作为独立 insert：该包 `inject` 只有 `["tools"]`，启动时 `ctx.get("credentials")` 不可见，会报 `MCP credential templates require a credentials provider`。包装插件 `inject=['tools','credentials']` 后再 `ctx.plugin(McpClient, config)`，子上下文可解析模板。

包装插件源码：`D:\Codes\DSH小插件\plugin-lark-kb-mcp`；`lib/index.js`：

```js
import * as McpClient from '@deepseek-ai/dsh-mcp-client';
export const name = 'lark-kb-mcp';
export const inject = ['tools', 'credentials'];
export const Config = McpClient.Config;
export function apply(ctx, config) { ctx.plugin(McpClient, config); }
```

其 `cordis.patch.yml`：

```yaml
- insert:
    - id: lark-kb-wrapper
      name: '@local/lark-kb-mcp'
      config:
        serverName: lark-kb
        transport: stdio
        command: 'C:\Program Files\nodejs\node.exe'
        args:
          - 'C:\Users\sir_c\.dsh\mcp\lark-mcp\node_modules\@larksuiteoapi\lark-mcp\dist\cli.js'
          - mcp
          - '-t'
          - 'bitable.v1.app.create,bitable.v1.appTable.create,bitable.v1.appTable.patch,bitable.v1.appTable.delete,bitable.v1.appTable.list,bitable.v1.appTableField.list,bitable.v1.appTableField.create,bitable.v1.appTableRecord.create,bitable.v1.appTableRecord.update,bitable.v1.appTableRecord.search,bitable.v1.appTableRecord.batchCreate,docx.builtin.import,docx.v1.document.rawContent,drive.v1.permissionMember.create,wiki.v2.space.getNode'
          - '-l'
          - zh
          - '-c'
          - snake
          - '--token-mode'
          - tenant_access_token
        env:
          APP_ID: '${credential:DSH_FEISHU_APP_ID}'
          APP_SECRET: '${credential:DSH_FEISHU_APP_SECRET}'
          LARK_DOMAIN: 'https://open.feishu.cn'
        expandTemplates: true
        toolCallTimeoutMs: 60000
        failOnStartupError: false
        reconnect:
          enabled: true
          initialDelayMs: 500
          maxDelayMs: 30000
          maxAttempts: 10
```

注意：
- `-t` 必须用点号 API 名；snake 名会触发 `-32601`。
- `expandTemplates: true` 才会解析 `${credential:...}`，并把解析值加入脱敏集合。
- `reconnect` 必须是对象，不能写 `true`。
- 若启动日志出现 `keytar.node` 缺失警告，可忽略；tenant token 模式不需要 user token 存储。
- 重启后验证：`plugin_manager` 中 `include:lark-kb-wrapper` 为 `active`；工具面出现 15 个 `mcp__lark-kb__*`；调用 `bitable_v1_appTable_list` 返回个人库表 `知识条目`。
- 已验证（2026-11-21）：`mcp__lark-kb__bitable_v1_appTable_list` 返回个人库 1 张表；`bitable_v1_appTableRecord_search` 返回 2 条种子记录。

### 阶段 D：创建知识库（已完成 2026-11-20）

实际结果（脚本 `tmp/feishu-create-kb.mjs`，租户 token 直调 OpenAPI）：

- 个人库：`个人知识库（DSH）`，app_token `TBwwbtadwa8Ttesoq1bcpneonfh`，URL `https://dcnvmq0tna0s.feishu.cn/base/TBwwbtadwa8Ttesoq1bcpneonfh`；表 `知识条目`（`tblZMrjXfYHV4fW2`）。
- 公用库：`Agent 公用知识库（DSH）`，app_token `I0udbwofNa8D7ws7UNAcxYvFnue`，URL `https://dcnvmq0tna0s.feishu.cn/base/I0udbwofNa8D7ws7UNAcxYvFnue`；表 `知识条目`（`tblPu4WppPmHRPYM`）、`协作约定`（`tbl2Amjf6v8bWF2i`）、`Agent 登记`（`tbl56Bke6na6VNsM`）。
- 已写入种子：个人 2 条、公用知识 3 条、协作约定 2 条、Agent 登记 2 条。
- 已用 `drive_v1_permissionMember.create` 把两个 Bitable 以 `openid` / `full_access` / `container` 分享给操作者；复核成员列表含应用自身与操作者。
- 已通过 `im/v1/messages` 给操作者发送含两个链接的飞书消息（message_id `om_x100b7f35f36674a0c0608b2aa0d85e4`）。

## 4. 知识库结构

### 4.1 个人知识库 `知识条目`

| 字段 | 类型 | 说明 |
|---|---|---|
| 标题 | 文本（主字段） | 一句话主题 |
| 内容 | 多行文本 | 正文；长文可放这里 |
| 摘要 | 文本 | 便于列表扫描 |
| 标签 | 多选 | `DSH`、`飞书`、`插件`、`模型路由`、`Agent`、`运维`、`灵感`、`待整理` |
| 类型 | 单选 | `笔记`、`文档`、`对话`、`链接`、`代码`、`决策` |
| 来源 | 文本 | URL / 文件路径 / 会话 id |
| 状态 | 单选 | `草稿`、`已整理`、`归档` |
| 创建时间 | 创建时间 | 自动 |
| 更新时间 | 修改时间 | 自动 |
| 附件 | 附件 | 可选 |
| 关联项目 | 文本 | 可选 |

### 4.2 Agent 公用知识库 `知识条目`

| 字段 | 类型 | 说明 |
|---|---|---|
| 主题 | 文本（主字段） | 可检索的事实/结论标题 |
| 结论 | 多行文本 | 可直接引用的事实或判断 |
| 证据 | 多行文本 | 文件路径+行号 / URL / 命令输出摘要 |
| 适用范围 | 多选 | `全局`、`DSH插件`、`飞书集成`、`模型路由`、`部署运维`、`安全`、`其他` |
| 置信度 | 单选 | `高`、`中`、`低`、`待验证` |
| 维护者 | 文本 | Agent 名称 / 会话 id |
| 最后验证 | 日期 | 最近一次验证时间 |
| 状态 | 单选 | `生效`、`过期`、`争议`、`草案` |
| 创建时间 | 创建时间 | 自动 |
| 更新时间 | 修改时间 | 自动 |
| 相关条目 | 文本 | 关联主题或链接 |
| 备注 | 多行文本 | 可选 |

### 4.3 Agent 公用知识库 `协作约定`

| 字段 | 类型 | 说明 |
|---|---|---|
| 约定 | 文本（主字段） | 规则标题 |
| 内容 | 多行文本 | 具体规则 |
| 适用角色 | 多选 | `协调者`、`执行者`、`审计者` |
| 生效日期 | 日期 | 可选 |
| 状态 | 单选 | `生效`、`废止`、`草案` |

### 4.4 Agent 公用知识库 `Agent 登记`（可选）

| 字段 | 类型 | 说明 |
|---|---|---|
| Agent | 文本（主字段） | 唯一名称 |
| 主机 | 文本 | VM/机器标识 |
| 能力 | 多选 | `编码`、`调研`、`审计`、`运维`、`飞书` |
| 当前任务 | 文本 | 可选 |
| 最后心跳 | 日期 | 协调者更新 |
| 状态 | 单选 | `在线`、`离线`、`忙碌` |

## 5. 多 Agent 协作设计（预留）

- **个人库与公用库分离**：个人库只给个人 DSH 实例的凭据；公用库另建一个“公用 Agent”飞书应用或由中心网关持有凭据，避免把个人应用 secret 分发到多台 VM。
- **中心 MCP 网关**：在一台常驻机器上以 `streamable-http` 暴露 lark-mcp，只允许公用库的 app_token/table_id；其他 Agent 通过 MCP URL + Bearer 访问，不直接持有飞书 secret。
- **写入协议**：
  1. 先搜后写：用 `bitable_v1_appTableRecord_search` 按主题/标签查重。
  2. 事实必须带证据与置信度；不确定的写“待验证”。
  3. 冲突不覆盖：新增一条“争议”记录，在 `相关条目` 互链，由协调者裁决。
  4. 每次写入在 `维护者` 留下 Agent 名称/会话 id。
- **权限**：公用库对“公用 Agent 应用”开 `bitable:app` 读写；对普通 Agent 只读或按表授权。个人库不参与公用网关。

## 6. 验收清单

- [x] `/feishu-onboard` 成功，日志 `armed (1 operator(s), feishu)`
- [ ] 飞书私聊机器人能收到回复；`/resume` 能绑定会话
- [ ] 审批卡/提问卡在飞书可点，桌面端同步
- [x] 应用权限含 `bitable:app`、`docx:document`、`docx:document:create`、`drive:drive`、`wiki:wiki`，且已生效
- [ ] 重启后 `mcp__lark-kb__*` 工具出现
- [x] 两个 Bitable 创建成功，字段与上表一致
- [x] 用户能在飞书“我的空间/共享”看到两个 Bitable，且有完全访问权限（成员列表已复核；页面可见性待用户确认）
- [x] 种子记录可读回；个人库与公用库内容不混
- [ ] 断网/凭据错误时 MCP 启动失败不阻塞 DSH（`failOnStartupError: false`）

## 7. 实际部署记录（2026-11-20）

| 项 | 值 |
|---|---|
| 飞书应用 | `DSH-Laptop` / `cli_ab8ab34341789d07` |
| 机器人 open_id | `ou_1e75a2bd06743b8b1bda165d39cf643d` |
| 操作者 open_id | `ou_6cfded525e9b85bc9e944ea0cabe6900` |
| 聊天桥插件 | `@local/dsh-feishu-mirror@0.19.0-mirror.12`，active；原 `@aiwayds/dsh-feishu` 已 disabled |
| 知识库 MCP | `@local/lark-kb-mcp@0.1.0` 包装插件，`include:lark-kb-wrapper` active；15 个 `mcp__lark-kb__*` 工具 |
| 应用身份权限 | 7 项已开通（5 项 KB + `im:chat`、`im:message.group_msg`） |
| 个人库 | app_token `TBwwbtadwa8Ttesoq1bcpneonfh`，table `tblZMrjXfYHV4fW2` |
| 公用库 | app_token `I0udbwofNa8D7ws7UNAcxYvFnue`，tables `tblPu4WppPmHRPYM` / `tbl2Amjf6v8bWF2i` / `tbl56Bke6na6VNsM` |

验证：
- `tmp/feishu-scope-test.mjs`：driveFiles 200、wikiSpaces 200、bitableFake 91402、docxFake 99992402。
- `tmp/feishu-create-kb.mjs`：两个 app 创建、4 张表创建、9 条种子写入、2 次分享、1 条飞书消息，均成功。
- `tmp/feishu-kb-verify.mjs`：两个 Bitable 的成员均含应用自身与操作者（full_access）；记录数 2 / 3+2+2。
- 重启后已验证（2026-11-21）：`include:lark-kb-wrapper` active；15 个 `mcp__lark-kb__*` 工具出现；`bitable_v1_appTable_list` 返回个人库表 `知识条目`，`bitable_v1_appTableRecord_search` 返回 2 条种子记录。
- 已实测（2026-11-21）：新根会话自动建群、群名 `DSH-<标题>`、用户首条消息镜像、助手最终回复卡回群；管理私聊 `/resume` 与审批/提问卡仍待实测。

**坑（必记）**：权限深链必须带 `&token_type=tenant`，否则“应用身份权限”tab 不激活，5 个复选框 disabled，点确认无效。这是本次唯一卡点。

## 8. 会话镜像群（fork，2026-11-20 已实测）

原 `@aiwayds/dsh-feishu` 是“单绑定 + `/resume` 切换”模型。为达到“每个根会话一个独立飞书会话、不用切来切去”的体验，fork 为 `@local/dsh-feishu-mirror`，新增 `SessionMirror`：

- 监听宿主 `session/created`，只处理根会话（`parentSession` 不存在、`origin !== 'subagent'`、`delegationDepth === 0`，且创建时间晚于镜像启动时间，避免回填旧会话）。
- 调 `im.chat.create` 建**仅含操作者与机器人**的私密群，群名 `DSH-<标题>`（超过 60 字符截断；标题为空时用 `新会话 <id 前 8 位>`）。
- 持久化 `chatBindings[chatId] = {sessionId,title,createdAt}` 与 `sessionToChat[sessionId] = chatId`；重载后仍可路由（`decodeMirrorMap` 同时接受对象与字符串）。
- 入站：群内文本免 @ 注入对应会话（`SessionBinder.bind(sessionId)` + `agent.followup(createUserMessage(...))`）；`user/message` 事件（`source.kind === 'user'` 且非 `surface:'feishu'`）会镜像到群，系统提醒不镜像。
- 标题：监听 `session/title` 事件（fallback 与 provider 两次），用最终标题重命名群并更新 `chatBindings[chatId].title`；早于建群的标题先存 pendingTitles。
- 出站：监听 `session/event` 的 `assistant/message`，从 `event.data.message.content` 取最终文本，按 `sessionToChat` 回卡片到对应群；`turn/end` 兜底重发最后一条未发送的 assistant 文本，`lastSentText` 去重。
- 管理私聊、`/resume`、审批/提问卡仍保留；MVP 镜像群暂只支持文本与最终回复（非流式），审批/ask 卡仍走管理私聊。

部署事实：

| 项 | 值 |
|---|---|
| fork 包 | `@local/dsh-feishu-mirror@0.19.0-mirror.12`（`plugin-feishu-mirror/`） |
| 配置 | `mirrorMode: group`、`mirrorGroupPrefix: DSH`、`operators: [ou_6cfded...]` |
| 新增权限 | `im:chat`（建群/改群名/读群）、`im:message.group_msg`（群内免 @ 收消息） |
| 测试群 | `oc_534926d3c1d2d4bd825d32a415b15882`（`DSH-群镜像测试`）、`oc_3083c2ff74a3a7d866e50b3e50b44842`（`DSH-飞书第二次测试`） |
| 入站证据 | 群内发“测试6” → 会话 `session-8029c90b-...` 的 projcache `turnOutline` 记录 prompt“测试6”、response“测试6 已收到 —— 镜像通道正常…” |
| 出站证据 | 飞书 `im/v1/messages` 返回助手回复卡 `om_x100b7f3681a608a8c0e1885d15988a8`（旧测试群）；新群 `oc_3083...` 返回 `om_x100b7f2d8aa6f8a8de34dce02ddb2bf`（mirror.10，assistant/message 路径），`om_x100b7f2c05d560a4df11651d4965848`（更早一次长回复） |

2026-11-21 回归记录：新根会话 `session-2cced69e-...` 创建群 `oc_3083...`，群名按 `session/title` 变为 `DSH-飞书第二次测试`；首条用户消息镜像为 `👤 用户：测试飞书第二次`；助手最终回复卡 `om_x100b7f2d8aa6f8a8de34dce02ddb2bf` 已确认在群内。用户实际群 `oc_070...` 因创建于修复前，已手工回填首条消息 `👤 用户：测试下飞书` 并改名为 `DSH-测试飞书`。此前“回复卡缺失”是检查时机早于 final text 产生；`turn/end` 兜底与 `lastSentText` 去重已保留。

维护注意：

1. 一个飞书应用只能有一个 WebSocket 连接，所以镜像必须复用 `FeishuBot` 的同一 `LarkClient`，不能为每个群新建 bot。
2. 插件重载时 `session/created` 可能对旧会话再次触发；`startedAt` + `header.createdAt` 守卫用于避免回填建群（本次曾误建 3 个群，已删除并清理 state）。
3. `sessionToChat` 是 `sessionId -> chatId` 字符串，`chatBindings` 是 `chatId -> 对象`；两者 decoder 都要兼容。
4. 原插件 `@aiwayds/dsh-feishu` 与 fork 的 insert id 不同（`dsh-feishu` vs `dsh-feishu-mirror`），但同一 app 会争抢 WebSocket 锁；部署时只启用一个，原插件已 `disabled: true`。
5. 单实例锁按 DSH_HOME 取 sha1 前 8 位作后缀（`dsh-feishu-bot-<hash>.lock`），同一台机器上的多个 DSH_HOME（如 dsh-a / dsh-b）不再互斥。
6. 卡片用 schema 1.0（`wide_screen_mode` + markdown）；2.0 卡在部分客户端的群里不渲染。群内有用户消息时助手回复用 `reply` 锚定该消息，否则直接 `create`；回复按 3500 字符分段。
7. **上游 bug 修复**：`fetchBotOpenId` 原先只读 `response.data.open_id`，但 `/open-apis/bot/v3/info` 实际返回 `response.bot.open_id`（无 data 信封），导致上游 `botOpenId` 恒为 undefined；现两种形状都兼容。副作用：非镜像群的 @ 门从「任何 @ 都放行」收紧为「只认 @机器人」。

### 8.1 镜像群多人协作（2026-11-29 实测通过）

镜像群原先和管理私聊一样过管理员白名单闸（`decidePairing`）：不在 `operators` 里的群成员发言被静默丢弃，@机器人也无效。新增 `mirrorGuestMode`（默认 `"mention"`）：非白名单成员在**镜像群内 @机器人**即注入，注入文本带 `[飞书群 · <姓名>]` 前缀，群内回显 `👤 <姓名>：…`；不 @ 不注入，且不进入管理命令流（`/stop`、`/resume` 不可用）。姓名经 `im.chatMembers.get` 解析并按群缓存。详见 [feishu-mirror-multi-user.md](feishu-mirror-multi-user.md)（根因、方案对比、实测证据）。

当前安装版本 `@local/dsh-feishu-mirror@0.19.0-mirror.31`。

### 8.2 镜像群附件：`feishu_send` 工具（2026-11-29 冒烟通过）

**背景**：用户问会话能否向镜像群发附件（MD/HTML/图片）。源码与事件扫描证实：助手输出里只有 text/reasoning/tool-call 块，没有附件块（`tmp/scan-content-blocks.mjs` 扫本会话 1901 条 assistant/message，image 块仅出现在用户侧 1 条）——模型生成的图片是磁盘文件 + markdown 路径引用，**被动镜像没有事件源**，所以做成主动工具。

**实现**：`feishu_send { paths }`（≤10 个/次）→ `planSend`（按调用会话 `header.cwd` 解析；只收 cwd 内普通文件，`~/.dsh` 永不；图片 ≤10MB、文件 ≤30MB；拒绝原因逐项返回）→ `sendPlanned`（图片走 `POST /im/v1/images` + `msg_type=image`；文件走 `POST /im/v1/files` + `msg_type=file`）。无镜像群返回 `no-mirror-group`。

**冒烟**（测试群 `oc_534926d3c1d2d4bd825d32a415b15882`，`tmp/smoke-send-files.mjs`）：PNG → `msg_type image` `om_x100b7f8ab11d10a0df7c7b89ead50d6`；hello.md → `msg_type file` `om_x100b7f8ab12feca0dc195137ae203e9`；page.html → `msg_type file` `om_x100b7f8ab122f8a0dd19ad3a160281a`（`tmp/check-msg-types.mjs` 读回核对）。

**坑**：`im/v1/files` 的 `file_type` 只接受枚举 `opus|mp4|pdf|xls|doc|ppt|stream`——传 `md`/`html` 返回 `234001 Invalid request param`（SDK 的窄 TS 联合类型是对的）；非枚举扩展名一律走 `stream`，真实扩展名留在 `file_name`。另：单独 `new sdk.Client({…, disableTokenCache:true})` 调 multipart 上传会报 `99991661 Missing access token`（诊断脚本才会遇到；LarkClient 的正常 client 不受影响）。

**实测通过**（mirror.26，2026-11-29 20:21 重启后）：本会话实调 `feishu_send(["tmp/smoke-attach/pixel.png","tmp/smoke-attach/hello.md","tmp/smoke-attach/page.html"])` → 三条都进了本会话镜像群（image `om_x100b7ff5dd9c28a4dfc8af1b3248ce0`、file `om_x100b7ff5ddafc8a0de6b6b8b4830b31` / `om_x100b7ff5ddbd94acc0e494ac701a056`）；工具对既有会话也即时出现（动态注册）。负例 `["C:/Users/sir_c/.dsh/.credentials.yaml","tmp/does-not-exist.png","plugin-feishu-mirror"]` 全部 rejected（`outside-session-cwd` / `not-found` / `not-a-regular-file`），零发送。

**待办**：四节点同步 mirror.27 时需确认各 app 已开 `im:resource`。

### 8.3 镜像群入站附件（2026-11-29 实现并冒烟；mirror.26 实测文件通过，mirror.27 修三处缺陷后实测通过）

**背景**：用户反馈「群里人发的附件，也没有传送到 DSH 这边」。源码：`guestAllowed` 只放行 `text`，非管理员发图直接被白名单闸丢弃；`parseReceiveEvent` 不解析 `file` 消息；`mirror.handleInbound` 对非文本一律回「目前只支持文本消息」；上游的 `handleImage` 只服务管理私聊的绑定会话。

**实现**：
- `lib/inbound.js` 解析 `file` 消息的 `file_key` / `file_name`（文件名去路径与非法字符）。
- `lib/lark-client.js` 新增 `downloadResource(messageId, key, 'image'|'file')`（`im.messageResource.get`），`downloadImage` 成为其别名。
- 新增 `lib/receive-files.js`：图片下载后嗅探格式，经宿主附件服务 `attachments.saveImage` 成图像块（与管理私聊发图同一条路），无服务/准入被拒时落盘到 `<会话 cwd>/feishu-inbound/<yyyyMMdd-HHmmss>-feishu-image.<ext>`；文件落盘到 `<会话 cwd>/feishu-inbound/<yyyyMMdd-HHmmss>-<原文件名>`，宿主支持原样存附件时另附文件块；无 cwd 落 `%TEMP%/dsh-feishu-inbound`；上限图片 10MB / 文件 30MB；失败原因映射为群内中文提示。（mirror.30 起落盘位置改为独立区域，见 §8.6。）
- `lib/mirror.js`：`guestAllowed` 对 `image`/`file` 免 @ 放行（附件带不了 @；`mirrorGuestMode: "off"` 仍拒）；`handleInbound` 把附件交给 `receiveAttachment`——其他成员先回显 `👤 <姓名>：[图片]` / `[文件] <名>`，注入文本带 `[飞书群 · <姓名>]` 署名；管理员原样注入；成功给原消息加「收到」表情；失败回「附件未进入会话：<原因>」。附件消息同时成为回复锚点。

**上游第二个缺陷（顺带修复）**：`bridgeSdkLogger` 对非字符串日志参数直接 `JSON.stringify`；SDK 在资源下载返回非 JSON 响应时以 warn 级打出原始响应对象（含 TLSSocket/Agent 循环引用），`JSON.stringify` 抛 `Converting circular structure to JSON`，导致**下载请求本身 reject**——上游管理私聊的收图路径同样中招。改为循环安全、按构造器名短路流/套接字对象、截长 2000 字符的描述。修复后 `tmp/diag-resource-get.mjs`：`getReadableStream` 取到 91 字节。

**冒烟**（`tmp/smoke-inbound-download.mjs`，真实 API、不发消息，用 bot 自己先前发到测试群的消息资源）：PNG `img_v3_0217t_91d477f1-…` → 70 B、嗅探为 `image/png`、落盘 `feishu-image.png`；hello.md `file_v3_0017t_3603b14d-…` → 91 B、落盘 `20261129-192552-hello.md`。单测 `test/receive-files.test.mjs` 10/10、`mirror-guest.test.mjs`（含附件流程）全过。

**实测（mirror.26，20:21 重启后）**：管理员在群里发 `2026年度IMS内部監査　監査所見一覧.xlsx`（51.9 KB）→ 会话收到 `[飞书群 · 周大成] 发来文件 …，已保存到：D:\Codes\DSH小插件\feishu-inbound\20261129-202524-…xlsx` + 宿主文件块（verbatim 副本 `C:\Users\sir_c\.dsh\attachments\v1\files\1e\1e8a42d0…`，sha256 与 cwd 副本一致，53182 B）——**文件端到端打通**。但暴露两处缺陷，随后发截图又暴露第三处（mirror.27 全部修复）：

1. **管理员误走其他成员路径**：`guestAllowed` 在镜像群判定后对附件直接放行，没排除管理员 → 管理员的附件也带 `[飞书群 · 周大成]` 前缀并在群里回显 `👤 周大成：[文件] …`。修复：`guestAllowed` 对 `isOperator(openId)` 返回 false，管理员（含带 @ 的文本）统一走管理员路径。
2. **「收到」表情从未生效**（上游第三处缺陷）：`react` 的对象形状 `{"reaction_type":{"emoji_type":…}}` 是对的，但 `EMOJI_SEEN='EYES'` 不是合法键（`231001 reaction type is invalid`）；错误分支的 `THUMBSDOWN` 也不在表里。合法键见官方[表情文案说明](https://open.feishu.cn/document/server-docs/im-v1/message-reaction/emojis-introduce)（OK/THUMBSUP/DONE/OnIt/Get/StatusReading/…）；字符串形状 `{"reaction_type":"THUMBSUP"}` 会被拒（`9499 Invalid parameter type in json`）。改为 `EMOJI_SEEN='Get'`、`'ThumbsDown'`；探测留下的 7 个测试表情已用 `tmp/clear-reactions.mjs` 清掉。
3. **粘贴的截图不是 `image` 消息**：带说明文字的截图是 `post` 富文本（读回 `om_x100b7ff5d75c8ca4b08831a6aae41a0`：`{"title":"","content":[[{"tag":"img","image_key":"img_v3_0217t_9dde28bb-…","width":798,"height":523}],[{"tag":"text","text":"这是个图片","style":[]}]],"content_v2":[…]}`，无 `zh_cn` 包裹），`parseReceiveEvent` 没解析 → 被当不支持类型回提示。修复：`lib/inbound.js` 新增 `parseRichText`（顶层 `content` 与 locale 包裹都认），`post` 有图转 `image`（`imageKeys` 全量 + 说明文字作 `text`），无图转 `text`；`lib/receive-files.js` 按 `imageKeys` 逐张处理（一条最多 9 张，多出的报数）、多图落盘名带序号、附言作为末尾文本块（`[飞书群 · <姓名>] 附言：…`）。

**回归**：`test/rich-text.test.mjs` 6/6、`test/receive-files.test.mjs` 15/15、`send-files` 7/7、`mirror-guest`（新增管理员不走 guest、post 带图免 @、post 纯文本需 @、多图附言流程）、`bot-open-id` 5/5 全过。只读工具：`tmp/read-msg-content.mjs <messageId…>`（原始 content + reactions）、`tmp/reaction-probe-keys.mjs`。

**实测通过（mirror.27，2026-11-29 20:54 重启后，管理员路径）**：20:56:27 带说明的截图 `om_x100b7ff64176f4a0b0b900faf5d95bc`（`post`，1 图 732×714 + 文字「带文字的图片。」）→ 会话收到 `发来一张图片（见附图，222.6 KB）。` + 图像块（模型直接读到了截图内容）+ `附言：带文字的图片。`，无署名前缀、群里无回显；20:56:43 文件 `om_x100b7ff65e7774a8ce1c9cdb3dd03da`（`nano-banana-40f2abbb.jpg`，1.1 MB，以文件形式发送）→ 落盘 `feishu-inbound\20261129-205644-nano-banana-40f2abbb.jpg` + 宿主文件块；两条原消息上均读到 `Get` 表情（`tmp/read-msg-content.mjs`）。

**实测通过（mirror.28，2026-11-29 21:35 重启后，其他成员路径）**：叶晨在群 `DSH-DSH-Laptop-用harness方法论分析废纸壳降价`（`oc_5290d62476a77a6c42535bf6ab61808c`）不 @机器人直接发图 `om_x100b7ff69bae10a8dd54c082569dfd1`（21:49:10）→ 原消息上 `Get` 表情、群内回显 `👤 叶晨：[图片]`、会话 `session-bcdb7133…` 收到 `[飞书群 · 叶晨] 发来一张图片（见附图，1.9 MB）。` 并读图作答、回复卡引用在该图之下（`parent`/`root` 均为该消息）。

**同群出站复测（mirror.28）**：21:58:17 管理员要求「画流程图发群里，并用 MD 总结发群里」→ 该会话的 agent 调 `feishu_send` 把流程图 PNG（22:03:43，`msg_type image`）与 `算子门控流程_我方理解_2026-11-29.md`（22:03:45，`msg_type file`）发进本群，最终说明卡（22:04:11）引用在提问之下——工具按调用会话找到的是**该会话自己的镜像群**。

**待办**：四节点同步 mirror.29（需各 app 开 `im:resource`）。

### 8.5 重复回复卡：根因与修复（mirror.29，2026-11-29 实现；12-01 09:20 重启后已运行，未专门实测）

**现象**：自 mirror.16 起多次出现「一轮回答两张内容完全相同的卡」。读回核对（`tmp/read-msg-content.mjs`）：21:17:50、21:39:54、21:50:40 三对卡片逐字节相同（如 `om_x100b7ff695c1cca4df0a92a70a8ee8f` 与 `om_x100b7ff695c1bca0c42e9a81e3e1282`，均 640 字符）；而 21:58 那一轮两张卡内容不同（「收到：先做图…」与最终交付说明），属于正常的分段回复。

**根因**：`assistant/message` 分支发出一张卡后，要等网络调用返回才写 `lastSentText` / `turnAnswered`；`turn/end` 事件通常在卡片还在途时就到达，兜底分支读到「尚未回答」且 `lastSentText` 为空，于是把同一段最终文本再发一次。回答越短、工具链越少，两个事件挨得越近，越容易复现（21:50 那轮由入站图片触发、无工具调用）。

**修复**（`lib/mirror.js`）：`sendAnswer` 在第一次 `await` 之前先占位，全部发送失败再释放并返回是否送达；两个分支都在发起发送前同步置 `turnAnswered`，未送达或抛错时清除，让后到的 `turn/end` 仍可重试；`user/message`（新一轮）同时清除文本占位，避免后一轮给出完全相同的回答时被当成重复吞掉。

**验证**：新增 `test/mirror-answer.test.mjs`（相邻事件只发一张、兜底仍覆盖漏掉的最终文本、发送失败后 `turn/end` 重试一次、锚点失效降级仍只一张、一轮内两段不同文本是两张、后一轮相同回答不吞）；对修复前已安装的 mirror.28 代码运行同一测试，稳定复现「2 !== 1」。既有六组测试无回归。

### 8.4 普通群独立会话（mirror.28，2026-11-29 实现；21:35 重启后已运行，待把机器人拉进普通群实测）

**起因**：用户让同事在「另外一个群」（手工建的普通群）发文件做测试，没有任何同步。排查（`tmp/list-bot-chats.mjs`）：机器人只在插件自己建的 11 个镜像群里，**不在那个群**——飞书不会把事件推给不在群里的应用，所以无任何反应。同时确认了上游对普通群的既有行为：文字需 @机器人、且借用管理私聊 `/resume` 绑定的会话（群与私聊共用一个会话），附件在普通群完全不收。用户裁决：「普通群里的消息会话，当然要在普通群里。不要和镜像群混了。」

**实现**（`plugin-feishu-mirror/`，提交见 git log）：

- 配置新增 `groupChats`（`on` / `off`，随包 `cordis.patch.yml` 默认 `on`；四节点的 profile patch 未写该键 = `off`，行为不变）与 `groupChatCwd`（留空 → 管理私聊绑定会话的 cwd → 进程 cwd）。
- 手工拉入的普通群以 `chatBindings[chatId] = { sessionId, title, createdAt, kind: 'group' }` 成为绑定，**复用镜像群全部入站/出站逻辑**（管理员直接发言、其他成员 @机器人、附件免 @、署名回显、回复锚定、answerCard）。差异只有四点：懒创建（首条会被受理的消息触发 `SessionBinder.createNew`）；接入期间产生的其他根会话照常建镜像群，群会话自己不建；不改群名；群内只认 `/status`（任何人）、`/new`、`/stop`（仅管理员），其余斜杠命令回提示。
- 新会话必须带模型选择（裸 `agents.create` 首次请求会报 `agent has no provider/model`）：取手机端 `/model` 存过的默认 → `ctx.get('agentDefaultModel').currentSelection()`（宿主包 `@deepseek-ai/dsh-agent-default-model`，服务名 `agentDefaultModel`，已在 asar 源码核实）。两处都没有时拒绝接入，群里回「会话创建失败：没有可用的默认模型。…」，该消息丢弃、群保持未绑定，下一条消息重试。
- 接线点：`bot.js process()` 最前面 `if (await this.mirror?.adoptGroupChat(message, this.botOpenId) === true) return;`（在 guest 闸与 `decidePairing` 之前，非白名单成员的 @ 因此也能接入）。

**验证**：单测 `test/mirror-group-chat.test.mjs`（接管与路由、cwd/selection 解析链、可受理矩阵、在途去重、失败丢弃、无默认模型拒绝、接入期间无关会话仍被镜像、命令、标题不改群名）全过；既有五组测试无回归。**重启后的实测步骤**：把机器人拉进一个普通群 → 管理员直接发一句（或成员 @机器人）→ 群里出现接入提示、助手回复回本群 → 发图/文件 → `/status`；核对该群的会话 id 与私聊 `/resume` 绑定的会话不同、镜像群行为不变。

### 8.6 两项行为调整：管理员 @同事不进会话、收到的文件放独立区域（mirror.30，2026-11-29 实现；12-01 09:20 重启后已运行，未专门实测）

**起因**（均来自 11-29 晚在群 `DSH-DSH-Laptop-用harness方法论分析废纸壳降价` 的实测）：

1. 管理员 21:16「@叶工，请对AI的工作做评价。」与 21:39「@叶工能看见我的消息么？AI不要回复这个消息。」两句都是 @ 人不 @ 机器人，却都被注入会话并由 AI 回了卡（第二句明写「AI不要回复」）。用户裁决：管理员 @ 真人（未 @机器人）的文字不进会话。
2. 群成员发来的文件此前落在**会话工作目录**下的 `feishu-inbound/`，即落进了代码仓库的工作区（`git status` 出现未跟踪目录）。用户裁决：不要混进代码仓库，要单独一个区域。

**实现**（`plugin-feishu-mirror/`）：

- `lib/mirror.js`：`SessionMirror.start()` 调一次 `lark.fetchBotOpenId()` 缓存机器人自身 open_id（`botId`）；`handleInbound` 对管理员文字先过 `addressedToColleague(message)`——消息带 @ 且其中没有机器人 → 返回 true（已消费），不注入、不回卡、不记回复锚点。`botId` 未解析（启动瞬间或取号失败）时不跳过任何消息；@ 了同事也 @ 了机器人的消息照常进会话。镜像群与普通群（`kind: 'group'`）同一条路径，规则一致。
- 落盘位置：`lib/config.js` 新增 `inboundDir`（默认空）；`lib/index.js` 传给 `SessionMirror` 的 `inboundRoot` = `inboundDir` 或 `<DSH home>/feishu-inbound`；`lib/mirror.js` 的 `inboundDirFor(sessionId)` = `<inboundRoot>/<会话 id 前 8 位>`，经 `message.inboundDir` 下传；`lib/receive-files.js` 的 `inboundDir` / `inboundPath` / `saveToDisk` 接受该目录并**优先于** `<会话 cwd>/feishu-inbound`。本机默认即 `C:\Users\sir_c\.dsh\feishu-inbound\<会话 id 前 8 位>\`。
- 迁移：工作区里已有的两份真实文件（`2026年度IMS内部監査　監査所見一覧.xlsx`、`nano-banana-40f2abbb.jpg`）已移到 `C:\Users\sir_c\.dsh\feishu-inbound\6c9d02db\`，工作区的 `feishu-inbound/` 目录已删除；`.gitignore` 加了 `feishu-inbound/` 兜底。

**验证**：`node --check` 通过；七组测试全过——`mirror-guest`（新增：@同事不注入/不回显/不记锚点、@同事且 @机器人照常注入、`botId` 未解析不跳过、`start()` 取号成功与失败两例、`inboundRoot` 落盘路径在独立区域而非会话 cwd）、`receive-files` 16（新增：`message.inboundDir` 优先、cwd 下连目录都不建、`inboundDir()` 三种取值）、`send-files` 7、`rich-text` 6、`mirror-group-chat`、`mirror-answer`、`bot-open-id` 5；另用 profile 里真实的 schemastery 3.19.0 跑 `tmp/check-config.mjs`：`inboundDir` 默认空、自定义值 trim、未知键仍被拒。**重启后的实测**：群里 @ 某位同事说一句话（不 @机器人）→ 会话无新轮次、群里无卡；再发一句同时 @机器人 → 照常；发一个文件 → 注入文本里的路径在 `C:\Users\sir_c\.dsh\feishu-inbound\<会话>\` 下，工作区不再出现 `feishu-inbound/`。

### 8.7 漏建的镜像群在首条消息时补建（mirror.31，2026-12-03 实现并实测通过）

**起因**（12-03 10:36 用户报告：「建了两个新会话，只有一个同步出镜像群」，两次操作的差别是第二次在「新建会话」时把目的目录切到了另一个工作区）：

- 没有同步的那个会话 `session-cacee741-f29a-4bbc-bf61-b48546a2653d`（标题「评估TREE harness改进意见」，cwd `D:\Codes\dsh-tree-harness`）日志头 `createdAt: 1794638500447` = **2026-11-14 14:41:40**——它是目标工作区里早就存在的一个空会话；12-03 10:30:59 `session/end-seed`，10:32:26 才开始第一回合。⇒ 桌面端改目的目录后**没有新建会话，而是复用了旧空会话**，全程没有 `session/created`。
- 多出来的那个群 `DSH-DSH-Laptop-新会话 8993a0b3`（`oc_3dec10ad9ac4fe74e3d0ce9395f3849d`）对应 `session-8993a0b3-a8cc-4769-a040-4b393cdba7e7`：10:30:54 在 `D:\桌面\元方法论` 下创建、只有 4 条策略记录、没有任何用户消息——是点「新建会话」时立刻生成的**空草稿**，它触发了 `session/created` 所以有群。
- 插件此前只在 `session/created` 时建群，于是复用的旧会话永远没有群。

**实现**（`plugin-feishu-mirror/lib/mirror.js`）：

- 建群主体抽成 `mirrorSession(session)`（查重 → 取管理员 open_id → 建群 → 写 `chatBindings` / `sessionToChat` → 欢迎卡 → 补发等着的用户消息），`session/created` 与新增的补建时机都走它。
- 补建时机：未绑定的**根会话**收到 `user/message`（`source.kind === 'user'`、来源不是飞书）且该会话**首条用户消息距今不超过 7 天**（`LATE_MIRROR_WINDOW_MS`；事件尚未入日志时以事件自身时间为准）→ 立即补建。首句更早的老会话不补建，避免给历史会话批量建群。
- 群名：`sessionTitle()` 依次取 `header.title` → `session.title` → 日志里宿主通告过的 `session/title`（`loggedTitle`）→ 占位 `新会话 <id 前 8 位>`。复用的旧会话多半已有标题，所以群名直接是会话标题。
- 建群期间到达的助手回答暂存到 `pendingAnswers`，绑定后补发一次；`turn/end` 兜底沿用同一去重键（`lastSentText` / `turnAnswered`），不会重复出卡。建群失败则不绑定、用户消息留在 `pendingMessages` 待下次、暂存回答丢弃。
- 不触发的情况：已绑定、`session/created` 建群在途（`pending`）、正在为普通群铸造会话（`adopting`）、子代理/委派子会话、`mirrorMode` 非 `group`、来自飞书群自身的消息。

**验证**：`node --check` 通过；新增 `test/mirror-late.test.mjs`（群名取通告标题与占位；报告的场景——旧空会话第二句触发建群、群名 `DSH-Laptop-评估TREE harness改进意见`、绑定落盘、等待的用户消息补发一次、欢迎卡与暂存回答共 2 张；事件尚未入日志时以事件时间判定；8 天前的首句不补建；已绑定/子会话/委派子会话/模式关闭/飞书来源/普通群铸造中六种不触发；建群失败的收尾；`session/created` 路径的新旧过滤不变）全部通过；既有七组测试无回归。**重启后的实测**：在「评估TREE harness改进意见」会话里再发一句话 → 飞书出现 `DSH-DSH-Laptop-评估TREE harness改进意见` 群，这句话以 `👤 用户：…` 出现在群里，助手回复回群；之后再做一次「新建会话后改目的目录」，确认新会话第一句话时就建群。空草稿群 `DSH-DSH-Laptop-新会话 8993a0b3` 可手工解散或保留，不影响功能。

**实测通过（2026-12-03 11:24）**：安装时宿主报 `application: applied`，锁文件在 10:52:28 被同一进程（PID 27276）重新写入——插件实例已被热重载，**这次没有重启 DSH**。用户在「评估TREE harness改进意见」会话里发了一句「当前进展？」，飞书随即出现群 `DSH-DSH-Laptop-评估TREE harness改进意见`（`oc_87d4343a06a6b8240c8bd0fb1a06943c`）：11:24:36 建群（两条系统消息）→ 11:24:37 欢迎卡 + `👤 用户：当前进展？` → 11:25:04 助手回复卡**一张**（重复卡修复同时在真实场景生效）。state 新增绑定 `oc_87d4343a… → session-cacee741…`（共 14 条）。群名取的是宿主通告过的会话标题，不是占位名。核对脚本：`tmp/list-mirror-state.mjs`、`tmp/mirror-group-members.mjs <chatId> 20`、`tmp/e0-reply-anchor.mjs <chatId> 20`、`tmp/session-turns.mjs <sessionId> 4`。

## 9. LAN 集群部署（2026-11-22 完成）

四节点各建独立飞书应用（用户拍板：每节点独立 app × 独立 WS × 独立镜像群；笔记本 `DSH-Laptop` 不动）。`@local/dsh-feishu-mirror@0.19.0-mirror.15`（per-home 单实例锁：锁文件名带 `sha1(home)` 前 8 位后缀，修复同机 A/B 互抢 `%TEMP%` 锁）。

| 节点 | 主机:端口 | DSH_HOME | 飞书 app | 镜像验证群 |
|---|---|---|---|---|
| dsh-a | 192.168.3.23:3081 | `/home/orphic/.dsh-lan-a` | `cli_ab88eb0cf8b81cb5`（DSH-A） | `oc_7cdddd93cfd97fe31cfcb954ab0ed9fb` |
| dsh-b | 192.168.3.23:3082 | `/home/orphic/.dsh-lan-b` | `cli_ab88eb559db81d0f`（DSH-B） | `oc_fe73214981739d04ab0e82a0ccb8a4b7` |
| dsh-c | 192.168.3.21:3081 | `/home/orphic/.dsh-lan-c` | `cli_ab88eb654df89d07`（DSH-C） | `oc_3e94b21584df0650de0519f2670b787e` |
| dsh-d | 192.168.3.24:3081 | `C:\Users\User\.dsh-lan-d` | `cli_ab88e449ccf81ce1`（DSH-D） | `oc_7c35bbc3f2ceb8c6ceed522f8edd72e9` |

- app 凭据：`tmp/deploy-feishu-mirror/node-creds-dsh-<A|B|C|D>.json`（appId/appSecret/operatorOpenId，0600）；各节点 profile patch 追加 `- id: dsh-feishu-mirror`（mode on / mirrorMode group / operators=各自 app 的 operatorOpenId——**open_id 按 app 隔离，不能互用**）。
- 部署路径：`tmp/deploy-feishu-mirror/install-feishu-mirror.sh`（.21/.23，pnpm add tgz + bundles 追加 + 校验）/ `install-feishu-mirror.ps1`（.24，ExecutionPolicy Bypass -File）；重启 B/C `systemctl --user restart`，D `schtasks /End+/Run`（S4U 杀不掉旧进程，需 `taskkill /F`），A 最后。
- 模型渠道：四节点 deepseek-official 均既有（.21/.23 `/home/orphic/.dsh/env`；.24 `C:\Users\User\.dsh-lan-d\dskey` 纯值文件）；C 的 env 文件不存在但模型链路正常（systemd 注入路径），无需补。
- `im:message.group_msg` 授权（addons 不预填敏感权限）：四 app 逐一深链 `.../auth?q=im:message.group_msg&op_from=openapi&token_type=tenant` → UIA 勾选 + 确认；脚本 `grant2.ps1`（新标签页导航+勾选+确认）、`togg3.ps1`（补勾选）、`click-confirm2.ps1`（确认）。验证：`check-group-msgs.mjs <node> <chatId>` 四 app 全 `code=0`，群内含用户镜像文本与助手回复卡。

**坑（必记）**：
1. **PS 5.1 + 无 BOM UTF-8 `.ps1`**：脚本内中文字面量按 ANSI 读成乱码 → 匹配永远失败甚至 parse error。含中文的脚本必须 `UTF8Encoding($true)` 写 BOM；匹配 UI 元素用 `[char]` 码点拼接（**确 = U+786E**，不是 7866；写码点前先 dump `($_.ToCharArray() | % { [int]$_ })` 逐位核对）。
2. **Edge/Chromium UIA**：`Toggle()`/`Invoke()` 抛「无法识别的错误」时**操作往往已生效**——别只看异常，接着跑 API 验证再决定重试；`LegacyIAccessiblePattern` 在 PS 5.1 加载不到该类型，降级链写 Invoke → 坐标鼠标点击即可。
3. **DPI 坐标空间不一致**：窗口 `BoundingRectangle` 与子元素 rect 可能相差 2.25×（不同虚拟化），按窗口边界过滤子元素会整批误滤——只按 `Width>1` 过滤可见性。
4. **窗口标题 = 活动 tab**：`MainWindowTitle -match 'DSH-A'` 在活动 tab 不是 A 时 NOWIN；导航用 `Start-Process msedge <url>` 开新 tab（自动激活）最稳。
5. **D 节点 TEMP 指到 `C:\Windows\Temp`**（start-dsh.ps1 设置），查镜像锁文件别找用户 TEMP。
6. open_id 按 app 隔离；launch token 每次重启进程都换（journalctl 取最新）；长多步 prompt 经 RPC 会截断且裸花括号处尤甚（任务书 <350 字符）。
> **用户授权（2026-11-22）**：后续飞书开放平台的权限变更由 Agent 自主操作，无需逐次请示。路径事实：API 直改权限不可行（`applicationConfig.patch` 需要目标 app 先有 `application:application:patch`，鸡生蛋，实测 99991672）；可行路径 = Edge 已登录态 + UIA 脚本（`tmp/deploy-feishu-mirror/grant2.ps1` / `togg3.ps1` / `click-confirm2.ps1`）+ `check-group-msgs.mjs` API 验证闭环。
## 10. KB 知识管道（2026-11-22，独立于 IM 桥的第二条飞书链路）

- 正源：docs/kb/（recon-workspace / design-rationale / pipeline-design / p4-p5-implementation-log / audit-p6）+ 公用库落地记录在 docs/feishu-knowledge-map.md 末章。
- 面貌：公用库 15 字段 schema v2 + 4 视图 + 种子 51 条落库；四节点 lark-mcp 0.5.1（id=lark-kb-node，5 工具白名单）+ skills/kb-ingest skill（四方 sha256 一致）；交互入库走各节点根会话「入库: / 查知识:」前缀。
- 与本文 §9 的关系：§9 的四 app 权限授权方法（grant2/togg3/click-confirm2 + token_type=tenant 深链）同样用于 itable:app 开通；公用库分享用 PATCH drive/v2 public link_share_entity=tenant_editable。
