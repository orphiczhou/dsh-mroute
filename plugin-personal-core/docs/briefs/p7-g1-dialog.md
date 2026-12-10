# 任务书：G1 跨会话对话闭环（personal-core）

## 背景
用户 m14485 要求：参谋长会话 ↔ lead 会话能互相投递/读取，形成「我（用户）确认 → 迭代」闭环。你负责实现，交付代码 + 测试 + 文档。不要动 LAN 部分（另派了子会话）。

## 环境事实
- 仓库：`D:\Codes\DSH小插件\plugin-personal-core`（dist/ 发布树 + bundle-v2/ 镜像，必须同步；`devtools/verify-parity.mjs` 校验）。
- 版本当前 `0.9.13-p6.10`，`selfcheck 225/225` 基线，`npm.cmd run check`（npm.ps1 被 ExecutionPolicy 挡）。
- 宿主 Service 已实证可用：`ctx.sessionController.list({})/create/selectModel`（见 `dist/host/index.js` 里 `sessionController.list` 调用）；服务目录（本 build inspect）含 `sessionController.prompt(SessionPromptRequest)`、`.search`、`.events`、`.wait`、`.resolveAgent`、`.state`。
- 工具注册范式：`lib/tools/lan.js`、`lib/tools/brief.js`；`ctx.tools.register` 的 schema **只接受单 type 字符串**，可空字段用「无值不发键」。
- 设置面板在 `client.js`（React h()，pc- 前缀）；Config 在 `lib/config-schema.js`（需 `.volatile()` 才会出现在设置页）；config 值用 `readConfigValue(config?.x)` 读。
- 安全红线：不打印凭据；消息必须可审计；不投递到任意工作区。

## 目标（按顺序实现）
1. `assistant_session_read`：只读拉取指定会话最近 N 轮（默认 10，上限 30）。
   - 参数：`session_id`（优先）或 `title`（在参谋长工作区里按标题找唯一会话）；`limit`。
   - 用 `ctx.sessionController.events` 或等价 API 读事件；只输出 role/时间/文本摘要（单条截断 2000 字），不输出 tool 细节/凭据。
2. `assistant_session_send`：向会话投递一条文本。
   - 参数：`session_id`、`text`、`dry_run`（默认 true）。
   - 安全门：目标会话 cwd 必须在参谋长工作区（`assistant_workspace` 配置）或 `session_send_allow_workspaces` 白名单；目标 session 必须存在；文本非空且 ≤ 8000 字。
   - `dry_run=true`：**不投递**，返回会话标题/cwd/last 2 轮预览 + 一个 `confirmation_required: true` 的说明。
   - `dry_run=false`：必须带 `confirmed_by_user: true`（模型代填 = 用户已在对话里确认）；投递文本首行强制加标记：
     `【来自参谋长会话 <source_session_id>，代用户转达，非用户本人输入】`
   - 投递方式：优先 `ctx.sessionController.prompt({ sessionId, content:[{type:'text',text}] })`；若该 API 形状不符，用 `ctx.get('sessionController').prompt` 实测并记录；失败回中文错误。
   - 审计：每次真实投递写 `$DSH_HOME/personal-core/audit/session-send.jsonl`（`created_at/source_session/target_session/target_cwd/text_sha256/text_len`，不写正文）。
   - 限流：同一目标 60s 内最多 3 条；超出拒绝。
3. Config 新增（`.volatile()`）：`session_send_enabled`（默认 true）、`session_send_confirm`（默认 true）、`session_send_allow_workspaces`（数组，默认 []）。
4. 面板：在「工具开关」上方加一个「跨会话」小分组，至少暴露 enabled/confirm 两个开关（不必做白名单编辑器，可用 JSON 文本框）。
5. 测试：`selfcheck/dialog.test.mjs`，用 fake sessionController 覆盖：dry-run 不投递、未确认拒绝、跨工作区拒绝、标记行、审计落盘、限流、read 截断。
6. 文档：`docs/27-g1-dialog.md`（接口/安全门/审计/限制/未验证）+ 在 docs/25 或 README 加一行版本说明；版本 bump `0.9.14-p7.0`，同步 bundle-v2，跑 check + selfcheck + parity。

## 约束
- 不改 `index.js` 之外的 LAN/语音逻辑；不动 `dist/host/index.js` 除非必要（有充分理由并说明）。
- 不引入新依赖。
- 交付前 `node --check` 全绿、selfcheck 全绿、parity diff []。
- 完成后回报：改动文件清单、测试数、关键 API 实测证据（prompt 的真实形状）、未决问题。

## 上报
开工先回一句计划；中途只报关键结论；完成给「一句话结论 + 文件清单 + 测试结果」。
