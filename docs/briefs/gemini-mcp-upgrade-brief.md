# W2 任务书：gemini-eyes MCP 阵容升级（Neon/Hydrogen 换芯落地）

## 背景（一句话）
谷歌网页端 2026-11 换芯：Pro 槽静默改服务 4 Neon、Flash 槽改服务 4 Hydrogen、argon 参数组交叉失配静默降档 Flash-Lite；本任务把 `gemini-eyes` 仓库 + ZCode `gemini-qa` 接线层的模型目录升级到新阵容，零破坏兼容旧别名，并完成 daemon 重启与真机验证。

## 必读文件（开工前按序读完）
1. `D:\Codes\DSH小插件\AGENTS.md` — 纪律（本任务书只补不覆盖）
2. `D:\Codes\DSH小插件\gemini-eyes\docs\model-lineup-20261124.md` — W1 勘测报告（**唯一事实源**：新目录表 + 证据 E1-E14）
3. `D:\Codes\DSH小插件\gemini-eyes\gemini_mcp\gemini_client.py` L136-260 — 现行 MODEL_CATALOG/ALIASES/DEFAULT/降级链
4. `D:\Codes\Zcodeplagin_expl\plugins\gemini-qa\docs\dsh-guide.md` — 使用指南（延迟/错误表要同步改）

## 环境事实与坑
- **cwd 约定**：仓库 = `D:\Codes\DSH小插件\gemini-eyes`（python 包 `gemini_mcp/`，tests/，git 仓）；ZCode 接线 = `D:\Codes\Zcodeplagin_expl\plugins\gemini-qa`。
- daemon 现役：pythonw 跑 `--transport http --port 8485`，cmdline 指向工作区 venv → **改代码后必须重启 daemon 才生效**。重启唯一正道：先 kill 现有 pythonw（按 cmdline 定位 pid），再 `node D:\Codes\Zcodeplagin_expl\plugins\gemini-qa\plugin\server.mjs --ensure`（自愈+预热）。W1 发现：只有重启才会重跑 prewarm 的 discover_models；此前 cookie 失效窗口 discovered 缓存为 null。
- **REST 验证口**：`http://127.0.0.1:8485/v1/chat/completions`（Bearer 任意值，OpenAI 兼容）；`/v1/status`、`/v1/models` 免费。回显看 `model`（请求档）与 `gemini.served_model`（上游实答）。
- **pwsh 中文 prompt 编码坑**：直接发中文 body 会变问号——用 `[Text.Encoding]::UTF8.GetBytes($body)` 传 `-Body`，或干脆英文 prompt。
- 生成类调用**全局串行**（cookie 单写者纪律）；超时别低于 120s（Neon 档实测 12-31s 量级）。
- pytest：`.venv\Scripts\python.exe -m pytest tests/ -x -q`（在 gemini-eyes 下）。既有基线 = **62 passed / 1 failed**，那 1 个 fail 是 Windows chmod 断言的**既有问题**（test 期望 POSIX 权限位）——不许新增 fail，也不许为消它改断言语义。
- 仓库惯例：改大件前先 `.pre-neon.bak` 快照（仓里已有 pre-model/pre-argon/pre-resilience 等先例）。

## 新目录事实（W1 实测，详见报告 §diff 建议）
| 新名 | (model_id, capacity, number) | 上游实答 | 说明 |
|---|---|---|---|
| neon | (e6fa609c3fa255c0, 4, 3) | 4 Neon (t2 → "4 Neon High") | 原 Pro 槽，顶档 |
| hydrogen | (56fdd199312815e2, 1, 1) | 4 Hydrogen「日常帮助」 | 原 Flash 槽 |
| flash-lite | （沿用现行 flash-lite 条目，若报告 §diff 给了新 id 8c46…cc/n6 以报告为准） | 3.5 Flash-Lite | 兜底档 |
| carbon | (95a4c0abcba24364, 2, 8) | model_unavailable | Ultra 专属，维持 UNAVAILABLE |

**别死守本表数字，一切以报告 §diff 建议为准；表只是导航。**

## 要做的事（编号逐项，做完勾掉）
1. **[gemini-eyes 代码]** 按报告 §diff 更新 `gemini_mcp/gemini_client.py`：
   - MODEL_CATALOG 四档如上（argon 条目删除或并入 carbon 的注释说明）；
   - MODEL_ALIASES **零破坏**：`pro`/`pro-basic`/`argon`/`highest`/`max`/`4-argon` 等**全部保留并指向 neon**；`flash`/`flash-basic` → hydrogen（若报告另有建议从报告）；补中文 UI 名别名（日常帮助→hydrogen、更深入的分析→neon、代码和复杂工作→carbon、自动→flash-lite）；
   - DEFAULT_MODEL = "neon"；
   - 默认降级链从 pro 系改成 neon→hydrogen→flash-lite（找到现行 fallback 常量/参数改，注意 /v1/status 的 fallbacks 字段要能反映）；
   - L141 阵容注释与其它 argon/pro 注释同步；
   - baked 思考档（pro-high/argon-high，见 BAKED_THINKING 相关）→ 补 neon-high/hydrogen-high，旧名保留为别名；
   - 改前 `.pre-neon.bak` 快照。
2. **[api.py]** 错误提示文案里的 `gemini-pro`/`gemini-argon` 建议改为 `gemini-neon`/`gemini-hydrogen`（约 L129/L451/L526 一带，以 grep 为准）；/v1/models 列表若是从 CATALOG 派生则自动跟上，确认即可。
3. **[server.py / usage.py]** 工具 docstring 与注释中模型名同步（2+1 处）。
4. **[测试]** 更新受目录影响的断言（test_gemini_client.py 25 处、test_sessions.py 21、test_api.py 10、test_eventlog.py 2、test_account_rpcs.py 1、test_hot_reload.py 1 一带，以 grep 'argon|pro-basic|MODEL_CATALOG|model_number' 为准）；跑全量 pytest，达到基线（除既有 chmod fail 全绿）。
5. **[ZCode 接线]** `D:\Codes\Zcodeplagin_expl\plugins\gemini-qa\plugin\server.mjs`：L18-21 注释、**L63 默认档 `"pro"`→`"neon"`**（共 4 处 pro 引用，grep 为准）；skills：`gemini-qa-code-review\SKILL.md`（3 处）、`gemini-qa-github\SKILL.md`（1 处）；`plugin\README.md`（1 处）；`docs\dsh-guide.md`（默认档说明+错误表「换 pro」→「换 neon」+工具速查）。**禁改**：`docs\source\review-20261102.md`、`docs\ADR-001-architecture.md`（历史文档）、`references\gemini-loop\**`（vendored 参考）。
6. **[daemon 重启]** 按环境事实一节的正道重启；等 prewarm 完成（/v1/status 看 discovered/credential_state=healthy）。
7. **[真机验证]**（串行，生成调用总预算 **≤10**，生图 ≤1）：
   - 默认档（不带 model）→ served 4 Neon（验证 DEFAULT_MODEL+server.mjs 默认）；
   - `model=pro` → 4 Neon（零破坏别名证明）；`model=argon` → 4 Neon；
   - `model=hydrogen` → 4 Hydrogen；
   - `/v1/models` 列表含新四档+旧别名；
   - `gemini_generate_image` 默认档 1 次 → Nano Banana 2.1（生图独立路由，无需钉模型——这是 W1 结论，升级**不给 generate_image 加 model 参数**）；
   - carbon 不用真调（UNAVAILABLE 有单测覆盖）。
8. **[git]** gemini-eyes 内提交（消息例：`model catalog: neon/hydrogen re-core, zero-break aliases`）；ZCode 目录若有 .git 也提交，没有就只改文件。产出验证记录 `gemini-eyes/docs/upgrade-20261124-verify.md`（pytest 尾部 + 各探针回显 + daemon 重启时间线，脱敏）。

## 红线（违反即任务失败）
- 不读 `cookies.json` 内容、任何凭证不进代码/日志/报告/工具返回；
- 生成类调用全局串行、总预算 ≤10（第 7 项）；
- 不 delete_conversation；不动 `references\`；不改写历史文档；
- 不重装 venv、不动 daemon 的 cookie 轮换/持久化路径；
- 失败要如实报（哪一步、什么错、怎么试的），不许静默跳过。

## 上报纪律
开工 brief_echo；每完成编号项发 progress（带证据摘录）；上下文 ≥42% 自报触发接力；收尾 done（summary+self_check 精简，完整 self_check 用补充 progress 携带）；done 前把一句话结论+关键数字 send_message 给父会话。

## 产出物清单（DoD）
- [ ] gemini-eyes 代码+测试全绿（除既有 1 fail）+ git 提交 hash
- [ ] ZCode 接线层 6 文件更新
- [ ] daemon 已按正道重启且 /v1/status healthy
- [ ] 真机验证 ≥4 档回显正确（默认/neon/pro 别名/hydrogen）+ 生图 1 次回显
- [ ] docs/upgrade-20261124-verify.md 验证记录落盘
