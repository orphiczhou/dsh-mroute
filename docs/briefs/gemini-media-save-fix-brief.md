# 任务书：gemini-eyes 生图本地落盘修复（Media download 403）

## 背景（一句话）
`gemini_generate_image` 上游生成成功（回显 Nano Banana 2.1、返回图片 URL），但**本地保存到 media/ 失败**：`Media download failed: HTTP 403`；media/ 目录最后成功落盘是 10-12（历史 99 张证明链路曾可用）。本任务定位并修复本地下载落盘。

## 必读文件（开工前按序读完）
1. `D:\Codes\DSH小插件\AGENTS.md` — 纪律（本任务书只补不覆盖），§8 有项目全史
2. `D:\Codes\Zcodeplagin_expl\plugins\gemini-qa\docs\dsh-guide.md` — 运行拓扑/错误表/自愈命令
3. `D:\Codes\DSH小插件\gemini-eyes\gemini_mcp\` 下定位媒体下载代码路径（generate_image 的落盘逻辑 + download_media 工具；grep `download|media|403|save` 找准）
4. `D:\Codes\DSH小插件\gemini-eyes\docs\upgrade-20261124-verify.md` — 昨轮升级验证记录（内有 403 观察的原话与 media/ 最后成功时间）

## 环境事实与坑
- 仓库 = `D:\Codes\DSH小插件\gemini-eyes`（python 包 `gemini_mcp/`，tests/，git 仓）；daemon 8485 是**唯一 cookie 写者**（healthy 态）。
- REST/MCP 探测口：`http://127.0.0.1:8485/v1`（Bearer 任意值）与 MCP `/mcp`（12 工具）；`/v1/status` 免费。
- **改代码必须重启 daemon 生效**：按 cmdline 定位 pythonw pid → kill → `node D:\Codes\Zcodeplagin_expl\plugins\gemini-qa\plugin\server.mjs --ensure`。
- pwsh 中文 body 编码坑：`[Text.Encoding]::UTF8.GetBytes($body)` 传 `-Body`，或用英文 prompt。
- 生图是**重调用**（429 风险高）：全程串行、**生图总预算 ≤3 次**；文本调用 ≤2 次（仅诊断用）。免费端点不限。
- pytest：`.venv\Scripts\python.exe -m pytest tests/ -q`，基线 **236 passed / 0 failed**，不许新增 fail。
- 大改前 `.pre-mediafix.bak` 快照（仓内惯例）。
- 代理：本机 `127.0.0.1:7877`（若下载路径需走代理注意现有代码怎么配的）。

## 诊断假设（按优先级排查，不限于）
1. **下载请求缺认证头**：上游 URL（googleusercontent 系）开始要求 cookie/Referer/UA，现有下载器裸 requests 被 403 → 修法=下载时带 daemon 会话的 cookie + 合理 UA/Referer。
2. **URL 签名/时效**：生成响应里的 URL 需要立即下载或带特定头 → 若无法修复则保底=响应里始终返回可用 URL + 明确错误指引（不静默失败）。
3. **域名/路径变更**：上游换了媒体域，现有代码钉了旧域。
4. 其它（代理、TLS、尺寸限制等）——以实抓的失败请求为准，不臆测。

## 要做的事（编号逐项）
1. 定位并精读媒体下载代码路径（含 generate_image 落盘 + download_media 工具）。
2. 复现 1 次生图（预算内）：抓失败 URL 形态（**域名/路径模式可以记，签名参数只记前 8 字符+长度**，整串凭证类参数禁入文）、响应头、状态码。
3. 依诊断假设定位根因；实施最小修复。
4. 单测：为下载路径补/改测试（mock 上游 403/200 两态），全量 pytest 达基线。
5. 重启 daemon（正道），复测生图 1 次（预算内）：确认 media/ 落盘成功（文件非零、可读为图片）。
6. 若预算用尽仍未绿：如实记录到哪一步、失败形态，**不许为凑结果刷生图**。
7. git 提交（消息例：`fix(media): authenticated download for local save`）；验证记录写 `gemini-eyes/docs/media-save-fix-20261124.md`（复现→根因→修法→验证四段，脱敏）。

## 红线（违反即任务失败）
- 不读 `cookies.json` 文件内容（daemon 内存会话的 cookie 用于请求构造属正常代码路径，但**任何 cookie 值禁入日志/报告/工具返回/提交 diff**）；
- 生图 ≤3 次、文本 ≤2 次、全局串行；
- 不 delete_conversation；不动 cookies 持久化路径；不重装 venv；
- 历史文档（review-20261102/ADR-001）与 references/ 禁改；
- 失败如实报，不静默跳过。

## 上报纪律
开工 brief_echo 一次（send_message 给父会话即可）；阶段性 progress 带证据；done 前一句话结论+关键数字 send_message 给父会话。

## 产出物清单（DoD）
- [ ] 根因定位（带失败请求实证）+ 最小修复
- [ ] pytest 236+ 全绿（0 新增 fail）
- [ ] daemon 重启后生图落盘实测成功（media/ 新文件）**或** 修不动时给出保底方案+完整证据链
- [ ] git 提交 hash + docs/media-save-fix-20261124.md 验证记录
