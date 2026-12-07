# 任务书：Google 网页端新模型阵容勘测（Pro 下线 / Neon 上线 / 氢=Hydrogen 生图）

> 派发人：lead ｜ 执行人：gemini-lineup-survey（W1） ｜ 日期：2026-11-24
> 产出：`D:\Codes\DSH小插件\gemini-eyes\docs\model-lineup-20261124.md`
> 本任务是「重新勘测」——**授权对 gemini.google.com 做真实调用**（用户直接指令），但须遵守下方探测定律。

## 背景（一句话）
Google 网页端套餐大改：**Pro 已下线，Neon 上线作为替代（知识能力强）**；**生图等功能继续用「氢」（Hydrogen）模型**。我方 MCP 服务（gemini-eyes，daemon 8485）的模型目录与默认档还钉在旧阵容上，需要勘清新阵容的机读参数，供下一棒升级代码。

## 现状代码事实（勘测前先读，别重复发现）
- 服役代码 = `D:\Codes\DSH小插件\gemini-eyes\gemini_mcp\`（daemon 从该仓 `.venv` 起 `-m gemini_mcp`，streamable-http 127.0.0.1:8485，REST 面 `/v1`，Bearer 任意值）
- 模型常量集中处：`gemini_client.py` 约 L136-230 —— `MODEL_CATALOG`（name→(model_id, capacity, model_number)：argon=`e6fa609c3fa255c0`/4/8、carbon=`95a4c0abcba24364`/2/8【Ultra 专属拒用】、pro-basic=`9d8ca3786ebdfbea`/1/3）、`MODEL_ALIASES`、`UNAVAILABLE_MODELS`、`DEFAULT_MODEL="argon"`、fallback 链注释「Argon → 3.1 Pro → Flash-Basic → legacy」
- 代码注释 L141 已写官方阵容「Flash-Lite/Hydrogen/Pro/Argon」——**Hydrogen 早已在名单里**（本轮要确认它的 id/number 与生图角色）
- daemon 默认档是 **pro**：由 `D:\Codes\Zcodeplagin_expl\plugins\gemini-qa\plugin\server.mjs` L63 注入 `GEMINI_MODEL`（`qaEnv("MODEL") || process.env.GEMINI_MODEL || "pro"`）
- `server.py` 的 `gemini_generate_image` **没有 model 参数**（prompt/reference_image/save_dir/conversation_id）——先读它的实现与 gemini_client 的图片生成路径，搞清现在生图请求带不带模型头
- `gemini_client.py` 约 L1850-1895 有一段**动态模型列表解析**（raw_number 等）——先读明白：如果客户端本来就能拉账号的活模型列表，优先用它作证据源，别瞎暴力
- 每请求模型机制已存在：`gemini_send_message(model=...)` / REST `POST /v1/chat/completions {"model":...}`；响应里会回实际服务模型（来自响应帧 inner[42]，如 "4 Argon High"/"3.5 Flash-Lite"）
- 历史教训（README 档位实测节）：改请求体 inner[79] 的模型槽**不生效**，模型选择走侧信道请求头 `x-goog-ext-525001261-jspb`；model_number 语义：1=Flash、3=Pro、6=Flash-Lite、8=Argon、4/5/7 会被静默按默认档应答

## 勘测问题（逐条回答，结论必须带证据）
1. **存活盘点**：旧目录各项（pro/pro-basic、argon、flash、flash-lite、carbon）现在还服务吗？逐项探测，记录 实际服务模型回显 / HTTP 状态 / 错误码（1052 模型不可用？400？静默降档到谁？）。**Pro 是彻底 1052 还是静默降档**——这决定升级时 pro 别名是删除还是重映射。
2. **Neon 参数**：model_id、model_number、capacity、可用的 thinking 档位（1/2 是否都行，3 是否异步）、别名面（"neon"？"3.x Neon"？中文名？）。它在套餐里的位置是否就是原 Pro 槽（知识强档、非 Ultra 专属）。
3. **Hydrogen（氢）参数**：model_id、model_number、capacity。**它是生图引擎吗**——读码 + 实测一次生图看回显模型名；生图请求是否需要显式钉 hydrogen 还是目前就自动走它。
4. **Argon 存亡**：顶档还在吗？回显还是 "4 Argon (High)" 吗？（若也已改名/下线，如实记录）
5. **动态列表源**：`gemini_client.py` 的动态模型解析段到底从哪个上游响应来的、`gemini_models` 工具（若存在）能否直接吐活阵容——若能，把它作为主证据源并记录原始 JSON（**脱敏后**：不含 cookie/token）。
6. **套餐门禁**：carbon 还是 Ultra 专属吗？Neon/氢 有没有门禁信号（错误码 1052/1037 文案）。

## 探测手段（按优先序）
a) **REST 直打 daemon**：`Invoke-RestMethod -Method Post http://127.0.0.1:8485/v1/chat/completions -Headers @{Authorization="Bearer x"} -Body '{"model":"pro","messages":[{"role":"user","content":"只回复两个字：在线"}]}' -ContentType "application/json"`——逐个模型名试；读响应的 served model 回显/错误体。daemon 若 idle 自停，先 `node D:\Codes\Zcodeplagin_expl\plugins\gemini-qa\plugin\server.mjs --ensure`。
b) **仓库 venv 直跑探针脚本**（探测目录外的新模型名/新 number 时用）：`.venv\Scripts\python.exe` 写临时脚本 import `gemini_mcp.gemini_client`，构造请求时用自定义 model_id/number 组合（参考 L445-486 的 resolve 流程与请求头拼装），把回显打出来。探针脚本放 `tmp/`，别进 gemini_mcp/。
c) **CDP 页面态 dump（权威源，可选）**：专用 Edge profile 在 `D:\Codes\DSH小插件\gemini-eyes\.cache\edge-mcp-profile`；仓库 `tools/mcp-browser-profile.ps1` 与 `tools/cdp_eval.mjs` 可在页面里执行 JS——尝试从页面全局（如 WIZ_global_data / 前端模型注册表）直接读模型清单。**只提取模型注册数据，禁止输出任何 cookie 值**。
d) upstream 错误码参考：1013 瞬态 / 1037 限量 / 1050 会话模型不一致 / 1052 模型不可用 / 1060 IP 限制（`gemini_client.py` ERROR_CODES）。

## 探测定律（违反即失败）
1. **禁止读取/打印 `C:\Users\sir_c\.config\gemini-web-mcp\cookies.json` 内容**；一切探针经 daemon 或专用浏览器 profile，凭证不落报告。
2. 串行：一次一请求，等回包再下一个；429/1060 出现即停手，等 10 分钟或直接如实记入报告。
3. 提示词极小（「只回复两个字：在线」），控制配额消耗；**总探测调用预算 ≤ 25 次**（生图 ≤ 2 次，生视频 0 次）。
4. 禁止 delete_conversation；不动任何代码（探针脚本只进 tmp/）；唯一写入产出 = 本任务书指定报告。
5. 报告不得出现 cookie 片段/token/账号标识；上游原始 JSON 引用须脱敏。

## 产出要求
- 报告 `D:\Codes\DSH小插件\gemini-eyes\docs\model-lineup-20261124.md`（中文，≤300 行）：开头「一页结论」→ 六问逐条（每结论附证据：REST 回显摘录/探针输出/代码行号）→ 末尾「建议 MODEL_CATALOG diff」（新目录表：name→(model_id, capacity, number) + 别名 + 默认档建议 + fallback 链建议 + 生图钉氢的改法建议）+「证据索引表」。
- 完成前 `send_message` 给 lead：一句话结论 + 3 条关键发现。
- 最终回复：报告路径、一页结论、探测调用次数统计（如实）。

## 上下文纪律
大文件分段读（gemini_client.py 1821 行——先 grep 定位）；接近 50% 先 `session_handoff` 同层交接。
