# AGENTS.md — 工作区协作方法与指挥官纪律

> 本文件由指挥官（lead）维护，记录本项目多会话协作的习惯、方法与环境事实。任何被派发的子会话开工前应先读此文件。
> 工作区定位：**DSH 小插件孵化与迭代工作区**（一个插件一个子目录，代码与文档同库）。工程索引进门读 [README.md](README.md)；插件工程规范见 `docs/plugin-standard.md`；新插件脚手架在 `_template/`。

## 0. 工作区结构与导航（先读）

- **一个插件一个子目录**：论证文档、实现代码、插件级文档同库存放；目录骨架 / 命名 / 验收清单见 `docs/plugin-standard.md`，新插件从 `_template/` 复制起步（流程见 README.md §5）。
- **工程索引正源 = `README.md`**：插件清单（§2）、目录地图（§1）、vendors 清单（§4）、环境速览（§6）。目录结构变动、插件增删改名，必须同步 README.md。
- 现有插件：**mroute**（论证 `mroute/` + 实现 `plugin-mroute/`，状态见 §7）、**gemini-eyes**、**quota-multi**、**orb-quota**、**lan-scheduler**/**lan-status**/**lan-trust**（LAN 三件套）、**kb**（统一知识库，已结项）、**orch-keeper**（编排固化 + 工具层硬门）——一句话定位与副档节号见 **§8 项目指针**，历史全量状态与实测证据见 [docs/agents-archive.md](docs/agents-archive.md)。

## 1. 指挥官模式（lead 的工作方式）

- **lead 只当指挥官**：建树、写任务书、派发、验收、收口、对用户汇报；不亲自干重活（源码分析/写文档/写代码都派员）。lead 亲自做的只有：轻量侦察（读环境事实、查工具面）、装插件与实测验证、写本档案。
- **树组织**（tree-engine，深度 ≤3）：`root(lead) → commander → worker`。worker 不能有子节点。每个 leaf 是独立 DSH 会话，不共享上下文。
- **依赖显式化**：串行关系写进 `dependencies`，不靠记顺序；无依赖的节点并行派发。
- **派发必传自包含 prompt**：子会话看不到父会话历史。任务书 = 背景一句话 + 环境事实与坑 + 必读文件路径 + 要回答的问题清单（逐条编号）+ 产出文件的绝对路径 + 上报纪律 + 上下文交接纪律。
- **派遣必须显式带思考等级（2026-12-08 用户裁决定档 high）**：显式填 `provider`/`model` 会让子会话**丢掉父级 effort**（宿主 `@deepseek-ai/dsh-tool-subagent/lib/index.js:449`：`inheritParentReasoningEffort = providerRouteDefaults === void 0 && !hasDelegationModelRequest(request)`）——所以按 mroute 清单派遣时必须同时给 effort：`subagent`/`subagent_fork` 用顶层 `reasoning_effort`，`tree_dispatch` 用 `assignee.effort`（`dsh-tree-engine/index.js:152` 映射为 `reasoningEffort`）。机器默认档已由 `agent-default-model.reasoningEffort: max` 改为 **`high`**（`cordis.patch.yml:29-34`，备份 `*.bak-before-effort-high-2026-12-08T05-02-02-434Z`）；一般派遣 `high`，疑难推理才 `max`，可用值用 `list_subagent_models {provider,model}` 查（带 `(default)` 标记者即模型默认；GLM 系无默认）。
- **验收纪律**：`runtime.state=succeeded` + `tree_verify {action:"run"}` PASS 才算收口；doc 类产物 lead 要抽读关键章节核对判定-证据自洽；关键判定用定向复核（lead 亲测工具/抽查源码）替代对抗红队（见 §4 坑）。
- **失败处置**：worker 停工时读其停工简报（K1-K5），若有完整继续执行指针 → cancel + 同 leaf 重派（attempt+1），prompt 附指针；证据留痕缺失的部分明确授权新会话补查。
- **进度节奏**：派发后轮询（sleep 3-4 分钟 → `tree_status harvest` → `tree_log events`），不 busy-poll；worker 报 done 后立即 verify。

## 2. 上报与交接纪律（所有会话）

- worker 开工 `brief_echo` → 阶段 `progress`（meta 带证据）→ 每几步 `context` 自报水位 → 完成 `done`（summary + self_check，meta 精简防超长，完整 self_check 用补充 progress 携带）。
- 水位 ≥42% 自报 context 触发竹节接力（同一 leaf 换会话，owner 重绑）；≥50% `session_handoff` 同层交接并留 progress 痕。
- done 前把"一句话结论 + 关键发现"用 `send_message` 报给父会话（父会话可即时拿到摘要，不必等收割）。

## 3. 产品文档体系（文档编号法，各插件沿用）

| 编号 | 性质 |
|---|---|
| 00 | 综合可行性报告（决策入口） |
| 01-04 | 专项调研（DSH 机制 / 渠道 API / UI 面板 / 评测排名） |
| 05 | 增补论证（新需求并入，不改 00 原文，一致性核对必写） |
| 06 | 市场扫描（awesome-dsh-plugin 全目录，竞品地图+空白确认） |
| 07 | 工程开工方案（三分清单：直接复用/改造借鉴/自研核心，逐项带源码出处+LICENSE） |
| 07a-d | 源码级分析（vendors/ 下插件逐个 A-E 拆解） |
| 08+ | 需求说明书、PRD、审计报告、MVP 实测记录…… |

- 增补章纪律：不改上游原文；引用上游用章节号；新证据与旧结论冲突时写「一致性核对」专章辨析，不许静默改写。
- 所有结论必须带证据：文件路径+行号 / inspect 输出摘录 / 官方文档 URL。
- 编号法适用位置：mroute 放目录根部（历史布局不回改），**新插件统一放 `<plugin>/docs/`**；目录骨架、命名、立项流程、验收清单见 `docs/plugin-standard.md`。

## 4. 环境事实与坑（每代任务书必传）

- **asar 归档**：DSH 检出在 `D:/DSHarness/resources/app.asar/dsh/`，只有 read 工具能读；pwsh/glob/grep/node 一律打不开。`.d.ts` 被剔除，证据取运行时 JS + JSDoc。
- **inspect exact-query 损坏**：本 build `cordis_inspect_query` 带 input 被拒（"input" must be an object），只能无参 catalog 模式。
- **adversarial 红队 cwd 错位坑**：`tree_verify adversarial` 的红队会话 cwd 不是本工作区，会攻无关文件（artifact 策略按字典序取首个 md）——本工作区不用 adversarial，用「执行者自查 + lead 定向复核」替代。
- **tree_report meta 超长**：会触发宿主 unknown-tool 瞬时异常——done 的 meta 保持精简，完整 self_check 用补充 progress 事件携带（失败重试即可）。
- **schemastery 嵌套（Day 1 实测结论，2026-11-13；精确化 2026-11-16 m3.5 探针，@deepseek-ai/schemastery@3.19.0 与宿主同版本）**：嵌套 z.object 在 channels[] 元素内逐键存活（roundtrip identical）→ 注册表用真嵌套对象；`z.record` 缺失、`z.dict` 存在；**数组元素内禁 `.volatile()`：构造期不抛、parse/调用期抛 `volatile fields require a fixed object path without an enclosing volatile field`（根因是 volatile 字段路径含数组通配符，channels 非 volatile 时同样抛；不是「包在 volatile 里」单一因素）；channels[] 数组整体 volatile 合法且 `.get()` 读回完整**。探针存档 `tmp/day1-schemastery-probe/`（probe.mjs / probe2.mjs / probe-m35.mjs）可复现。
- **宿主工具 schema 禁 type 数组（2026-11-20，m4.8 实录）**：`ctx.tools.register` 的 JSON schema 校验只接受**单一 type 字符串**——`suggested_model: { type: ['string','null'] }` 会让注册抛 `unsupported JSON schema: … must be a single type string (type arrays are not supported)`；插件的 `try/catch` 只 `logger.error`，于是**整套工具一个都没注册，fiber 仍是 active**（外部表现＝「插件活着但工具不存在」，`Tool.listTools` 零命中，子会话同样没有）。可空字段写法 = 声明单一 type（如 `'string'`）+ **无值时干脆不发该键**。诊断三件套：host Inspect `Tool.listTools`（看实时全局工具面）→ 临时 `writeFileSync` 落盘注册结果 → `ctx.tools.get(name)` 探针。
- **schemastery 依赖坑（安装期实录）**：第三方插件 import `@deepseek-ai/schemastery` 必须 ①package.json `dependencies` 显式声明（漏声明 → 激活失败 ERR_MODULE_NOT_FOUND）②**install_bundle 对本地 link: 目录不装 dependencies**（"added 0"）——须在 bundle 目录内自行 `npm.cmd install`（npm.ps1 被 ExecutionPolicy 挡）自带 node_modules，再 install_bundle。成功先例：vendors 全部 16+ 插件的 dependencies/peerDependencies 均有声明。
- **node 路径**：宿主捆绑 `resources/runtime/bin/node.exe` 本机不存在（勿引用）；PATH 全局 node v24.20.0 可用（`node --check`/npm 实测均走它）。
- **skill 文档路径已迁移**：asar 内插件开发文档现为 `skills/dsh-doc/references/*`（原 cordis-plugin-development 路径已变）。**任务书不要写死路径**：统一表述「read asar 内 dsh-doc skill 的 references/（现路径以当次 read 探测为准）」——2026-11-13 晚审计期间曾瞬时 not found，lead 复核 `skills/dsh-doc/references/host-plugin.md` 存在（75 行），疑似宿主 build 中途切换；遇 not found 用 read 逐级探测 skills/ 下的现名。
- **llm 服务调用面**：`LlmRuntime.stream/prepareCall` 公开（dsh-llm lib L2387/L2225），先例 dsh-agent-loop `static inject=['llm']`；宿主捆绑 Node v24.21.0。
- **llm/stream 改道红线**：七家路由插件零例外不碰；宿主 0.2.2 起 agent/request 改 route 被拒（step-fixed selection）——换档唯一持久落点 `agent.model.select()`（v2 才评估）。
- **mroute 方向红线：advisory-only（2026-11-13 用户澄清）**：mroute 是给会话的模型使用**建议（提醒）**，不是强制会话用哪个模型——不阻断、不改写、不代决策；查询结果、warning 标注、systemPrompt 提醒都只是参考，最终选择权永远在会话与用户；任何阻断类能力（tools.guard deny）必须 opt-in 且默认关闭；宿主原生策略门属用户自行配置非 mroute 行为。新功能设计先过这条红线。
- **marketplace**：目录 `https://awesome-dsh-plugin.com/plugins.json`（10k+ 插件）；立项前先扫市场确认空白（06 方法）。
- **tree_dispatch 端口故障处置（2026-11-13 实录）**：宿主重启后 `E_PORTS_PROTOCOL: ports.dispatch failed` 持续复现（tree_doctor 7/7 正常、仅起会话编排口坏）——重试无效时果断切换**原生 subagent 派员**（功能等价：独立会话/任务书落盘+短 prompt 指路/完成自动回报）；三层"孙会话"结构用 subagent 嵌套保留（审计 commander 内 spawn 专家）。长任务书落盘到 `docs/briefs/`，dispatch prompt 只指路（兼防超长触发协议错误）。

- **工作区文件权限坑（2026-11-13 实录）**：沙箱曾无法为本工作区根配置写权限（pwsh 一律报授权失败；read/glob 不受影响）——已用 `diagnose-windows-sandbox-acl` 技能脚本修复（根目录补当前用户完全控制项），恢复件与报告存 `.acl-recovery/`（**勿删**）。复发时：加载该技能 → 一次审批跑脚本 → 重试原操作验证。另：本机跑 .ps1 脚本前需 `Set-ExecutionPolicy -Scope Process Bypass -Force`（默认执行策略禁止）；npm 同理用 `npm.cmd`。
- **lark-cli 官方 CLI（2026-11-22 实录，飞书配置操作正源，浏览器 UIA 退役）**：`@larksuite/cli`（官方，装于 `C:\Users\sir_c\.dsh\mcp\lark-cli`，入口 `node_modules\@larksuite\cli\scripts\run.js`）。绑定 app=「周大成的飞书 CLI」`cli_aa948d1e65789bd7`（用户自建，secret 在系统 keychain，config `%USERPROFILE%\.lark-cli\config.json`）。**user_access_token 可直改任意自家 app 配置**：`node $LARK api PATCH /open-apis/application/v7/applications/<目标appId>/config --as user --data @scope.json`，body `{"scope":{"add_scopes":[{"scope_name":"bitable:app","token_type":"tenant"}]}}`——**即时生效**（实测：加 `space:document:retrieve` 后 tenant token 调 drive/files 由 99991672 变 200）。缺 scope 时报 99991679 并在 hint 里给出所需名。**授权流程（设备流）**：`auth login --scope "<scope>" --no-wait --json` → 把 verification_url+`auth qrcode` 生成的 PNG 发用户 → 用户确认后 `auth login --device-code <code>` 完成（token 2h，refresh 自动续）。读操作用 `--as bot`/`--as user` 皆可；`schema <svc.res.method>` 查参数。**坑**：pwsh 内联 JSON 必炸（parse error）→ body 一律 `--data @文件`；lark-cli 把 JSON 结果打到 **stderr**（pwsh 当 NativeCommandError 噪声显示），成功与否看 JSON 体，`2>$null` 会连结果吞掉，用 `2>&1 | Out-String`。

- **子会话模型白名单是「会话创建时的快照」（2026-12-08 实锤）**：`@deepseek-ai/dsh-tool-subagent/lib/model-selection-settings.js` 在 `agent/created` 时把 `allowedModels` 写成会话事件 `subagent/model-selection-policy`，**之后永不更新**（`apply` 里 `if (policy !== null) return`），且**子会话直接继承父会话那份**（`header.origin === 'subagent'` → `policy(parent)`），只有 `firstLiveSeq === 0` 的**新开顶层会话**才读当前配置。⇒ 新增 provider / 改 `allowedModels` 后，**当前会话及其所有子会话都拿不到**，必须新开顶层会话；报错原文 `child LLM route "<provider>/<model>" is not allowed for this Session` 即此因，**与 provider 是否注册无关**。诊断口径：`list_subagent_models` 无参列表 = 该会话快照；provider 是否真的注册看 `model_route_sync_models` 的「一致 / provider_known」或 `ctx.llm.listProviders()`。
- **opencode 渠道（2026-12-08 接入，用户新订阅）**：`providers.opencode` = `api: openai-completions` + `baseURL: https://opencode.ai/zen/go/v1` + **必需请求头 `x-opencode-session`（任意非空串；不带则 400 空体）** + `apiKeyEnv: OPENCODE_API_KEY`；该 key 额度独立于 `OPENCODE_GO_API_KEY`（用量：`GET /zen/go/v1/usage` → 5h / 本周 / 本月）。**组织区域策略是账号侧开关**：非 Global 时，托管在 EU/US 之外的模型返回 `400 invalid_request_error: This OpenCode Go model is hosted outside Europe and the United States…`（实测 `deepseek-v4.1-flash`、`longcat-2.5` 受影响；`qwen3.8-flash` / `glm-5.3-flash` / `mimo-v2.6-flash` 正常）；控制台 org → **Privacy → Regions 改 Global** 后上述模型全部 200（含流式 SSE）。`headers` 在 pi-ai provider schema 里合法，与注册无关。**Zen 免费档 ≠ Go 订阅（2026-12-09 实锤）**：`mimo-v2.6-flash-free` / `muse-spark-1.3-contributor-free` / `space-bunny-free` 在 Go 端点一律 `400 Model <id> isn't included in OpenCode Go`，只在 `/zen/v1` 被识别（`mimo…-free` 免费额度耗尽 429，另两条上游不可用）；已从 `providers.opencode.models` 与 mroute `channels[opencode].models` 双双撤下（证据 devlog §31）。

## 5. 源码借鉴纪律（vendors/）

- 参考源码统一下载到 `vendors/<owner>--<name>/`（npm tgz 优先，GitHub codeload zip 兜底；重名 fork 取 stars/下载最高）。
- 借鉴三分法：**直接复用**（整文件/函数移植，连测试一起搬，NOTICE 记版本）/ **改造借鉴**（抄设计改实现）/ **仅参考**。逐项标 LICENSE；无 LICENSE 文件的仓库默认只借鉴形状不抄实现。
- 移植即冻结：移植代码不再跟上游升级，端点/宿主 API/finish 词表三类漂移写进维护兜底。

## 6. 专家团审计模式（孙会话论证）

- 结构：lead → 审计 commander → 3 个专家 worker（孙会话），多视角分兵：
  - **架构与许可审计**：实现 vs 方案 vs 宿主 API，红线核查（llm/stream、agent/request、策略门）、复用代码出处与 LICENSE 合规；
  - **安全审计**：凭据处理（必须 `ctx.credentials`，禁止进 Config/日志/工具返回/浏览器）、出站请求面、错误信息泄漏；
  - **产品/PRD 审计**：需求→FR 映射完整性、验收标准可测性、范围裁剪合理性、风险遗漏。
- findings 分级：blocker（阻断收口）/ major（须修）/ minor（记录）。审计 commander 出汇总裁决书，blocker 清零才算通过。
- 审计是论证不是走过场：确认可行的地方也要明说（带证据），不许只挑刺。

## 7. 当前状态速览（2026-12-08）

- **主项目**：`plugin-mroute` **0.17.0-m4.17**，`npm run check` exit 0、`selfcheck 209/209`；M4.17（2026-12-09）：设置面板动态 chip 与工具面统一——tight `⛔`（不可派遣，warn 色）/ hint `⚠`（可派遣但有告警，idle 色）/ unknown `?`，渠道卡 chip、快照卡行、摘要沉底段、四态图例 zh/en 全对齐 M4.16 §30.2 语义表（devlog §32）。M4.16（2026-12-08 用户裁决「A+C」）：**统一「不可派遣」标记**——月套餐额度门（`sota_closed`）与动态沉底（`tight`）都打 `⛔`，结构化 `dispatchable=false` + `unavailable_reason=gate|tight`（`⚠` 仅剩「可派遣但有告警」）；新增 `mroute_dispatch_plan view="tree"` 建议树（可派遣/不可派遣模型两段 + 渠道序列 + 起步建议，数据源＝模型视图同一份，含单渠道 SOTA 模型；证据 devlog §30）。M4.15（2026-12-08 用户反馈）：5h 窗口用尽改为**沉底**——新增可配阈值 `window_5h_tight_pct`（缺省 100），95% 档仍是「只提示」，真机复核 zai-coding-cn 5h 100% 已降到 #5（devlog §29）；`mroute_dispatch_plan` 增模型优先视图（`view=both|models|channels`，deepseek-flash 多渠道归并、单渠道模型也列出；M4.14 证据 devlog §28/§28.5）。状态标记已真机复核通过（重启后 `view=models` 出现 `(#N⛔)`/`(#N⚠)`/行首 `⛔ `，M4.14）；能力档位按统一模型名手工维护（`model_ratings` 六维 + `none`），评测体系 `formal/2` 冻结存档（七模型 52/52 级证据见 `docs/13-model-eval-report-formal2.md`）。
- **当前动态推荐序列**（`mroute_dispatch_plan` 真机快照 2026-12-08T10:19Z，7/7 渠道机读可用、策略 `by_tier`；随额度实时变化，以工具输出为准）：

  | # | 渠道 / 建议模型 | 类型·档位·优先级 | 机读额度 |
  |---|---|---|---|
  | 1 | `opencode` / `qwen3.8-flash` | monthly · domestic_sota · 78 | 🌕 5h 2% · 本周 0% · 本月 0% |
  | 2 | `deepseek-official` / `deepseek-flash` | prepaid · domestic_sota · 70 | 💰 ¥91.4 |
  | 3 | `deepseek-account` / `deepseek-flash` | prepaid · domestic_sota · 65 | 💰 ¥91.4（⚠ disabled） |
  | 4 | `xiaomi` / `mimo-v2.6-flash` | prepaid · bulk · 50 | 💰 ¥23.13 |
  | 5 | ⚠ `zai-coding-cn` / `glm-5.3` | monthly · domestic_sota · 90 | 🌕 5h 100%（≥100% 沉底，M4.15） · 本周 20% |
  | 6 | ⛔ `opencodegosota` / `deepseek-v4-pro` | monthly · domestic_sota · 85 | 5h 0% · 本周 24% · 本月 100%（额度门沉底） |
  | 7 | ⛔ `opencode-go` / `qwen3.8-flash` | monthly · domestic_sota · 80 | 本月 100%（rate-limited，12-15 重置） |

- **待办**：①M5.2 五项**已裁决：全部不动、留档参考**（2026-12-09；记录 [docs/17-m5.2-decisions-deferred.md](docs/17-m5.2-decisions-deferred.md)，三处已发现勘误只登记不改写；当前模型能力配置不动）；②orb-quota 缺陷 D1（用户已裁定「浮球不改，记录计划待后续启动」）；③`opencode` 真机派遣需**新开顶层会话**（白名单快照坑，见 §4），本会话与全部子会话均受旧快照限制；④可选 `model_route_sync_models {apply:true}` 修 `opencode-go` 的 `longcat-2.5` 目录漂移。
- **里程碑历史**（M1 2026-11-13 → M4.13 2026-12-08，逐轮真机证据、devlog 节号、实测输出原文）→ **[docs/agents-archive.md](docs/agents-archive.md) §7**。

## 8. 项目指针（全量状态与证据在副档）

| 项目 | 一句话 | 副档节 |
|---|---|---|
| **mroute** | 多子会话模型选择优先参考（本仓主项目，状态见 §7） | 存档 §7 |
| **gemini-eyes** | Gemini 网页端桥接 MCP；现由 ZCode `gemini-qa` daemon（8485）托管，DSH 零 spawn；阵容换芯 neon/hydrogen/flash-lite/carbon、生图落盘已修 | 存档 §8 |
| **quota-multi** | `dsh-quota` fork + 小米 MiMo 适配器（`dsh-quota-multi` v0.14.10-multi.1，227 测试全绿，与上游互斥安装） | 存档 §9 |
| **orb-quota** | 大肥鱼浮球 fork + quota-feeder 多渠道额度（`dsh-orb-quota` v0.2.1-quota.1；M2 验收 `docs/11-orb-quota-verify.md`，D1 归档计划项） | 存档 §10 |
| **LAN 多机** | 四实例 dsh-a..d + `dsh-interconnect@0.17.0`（systemd 用户服务 / 计划任务 + watchdog） | 存档 §11 |
| **KB 统一知识库** | goal-55d6c548 已结项 | 存档 §12 |
| **orch-keeper** | 会话编排固化 + 工具层硬门（`plugin-orch-keeper/`） | 存档 §13 |
| **personal-core** | 参谋长 + orb 融合（单球/会话树/项目册/派发/记忆/技能/值守/局域网；`0.9.32-p7.13.1`，P4 六项见 `docs/17-p4-plan.md`，会话页见 `docs/12`，归档过滤见 `docs/fix-2026-12-09-archived-sessions.md`，P4 审计修复见 `docs/23-p4-audit-fixes.md`，浮窗会话列表/上下文百分比见 `docs/24-p5-session-list.md`，P6 界面整改+语音修复见 `docs/25-p6-ui-voice.md`，P6.3–P6.8 界面/语音/工具开关见 `docs/26-p6.3-ui-voice-fixes.md`，P7 跨会话对话桥（read/send，双向、dry-run、审计+限流、等待人工回答透出）见 `docs/27-g1-dialog.md`（P7.2 跨区限制热修、P7.4 全局桥接：所有第一层会话可用、去工作区白名单、四轮双向实测、P7.5a 即时唤醒 idle=queue/忙时=steer、P7.5.2 G2 会话枚举 assistant_session_list（含 output 声明注册坑）、P7.5.3 G12 子会话正文读取（durable parent address）同章）；各工作区工具环境审计与 preset 归属见 `docs/28-workspace-tool-audit.md`（P7.5.1 修 fs-guard 工具名过期，补 write/edit/multi_edit）；P7.6 M0 人设与记忆移植（记忆分块 453 条、pinned 开场优先、检索=全量线性混合评分）见 `docs/29-m0-persona.md`（OpenClaw 森木叶全套设定 + 453 条记忆（435 分块 + 18 既有，pinned 开场优先）、OPERATING 工作规则段；§8 P7.8 本地 BM25 倒排 + 哈希向量检索索引、memory_boot_chars 6000；§9 P7.9 值守长在线实测：ctx.agent 注入/signal/session_id 兜底/子会话 subagents.sendMessage 复用四处修复；§10 P7.10 浮窗新建会话卡顿/回复不同步：空白检查走 live snapshot、new-session 广播带 sessionId、openSession 去 known 门、helper 乐观行按 id 收敛；P7.11 浮窗思考与运行中进程组默认收起/本地附件可点击/派员软约束见 docs/30；P7.12 值守 home 改为参谋长工作区顶层会话、历史 subagent home 自动迁移归档，见 `docs/21-p4-watch.md`；P7.13 DSH 0.3.0-rc.2 兼容（AgentToolRegistry 注册适配、peer 上限放宽）+ 默认 preset 回退 standard，见 `docs/31-p7.13-dsh-0.3.0-compat.md`；P7.13.1 修复 DSH 0.3.0 鉴权层导致 helper→host 全部 401（语音/会话/用量/头像），见 `docs/32-p7.13.1-helper-auth-401.md`）；自检 271/271，`assistant_*` 活树 12 个（watch 开启 13）） | 新增，正文 §12 待建 |

## 9. 工作区文档索引

- **工程索引正源**：[README.md](README.md)（插件清单 §2 / 目录地图 §1 / vendors §4 / 环境速览 §6）。
- **规范**：[docs/plugin-standard.md](docs/plugin-standard.md)（目录骨架 / 命名 / 立项流程 / 验收清单）；新插件脚手架 `_template/`。
- **任务书**：`docs/briefs/`（派发唯一正源，子会话只读这里 + 本档案）。
- **mroute 论证**：`mroute/`（00-06）+ `docs/07-*`（工程方案与源码级分析）。
- **mroute 开发档**：`docs/05-m3-devlog.md`（M3 起全程 devlog，节号即证据锚点）、`docs/09-multi-model-session-audit.md`（多模型会话审计）、`docs/10-m5-eval-plan.md`（评测设计）、`docs/11-orb-quota-verify.md`（浮球验收）、`docs/12`/`docs/13`（formal/1、formal/2 评测报告）、`docs/14-effort-ab.md`（high/max A/B）。
- **已发布 skill**：`skills/mroute-dispatch/`（已复制到全局 `~/.dsh/skills/mroute-dispatch`）。
- **工具**：`plugin-mroute/devtools/`（`audit-sessions.mjs` 会话审计、`selftest-snippet.js` 渲染内自测片段）。

## 10. 本档案维护纪律

- **正文只放四类**：协作方法、环境事实与坑、当前状态、索引指针。**单条超过约 800 字的历史证据一律进副档**，正文留「一行结论 + 副档节号」。
- **新里程碑写法**：§7 只加「版本 + 自检数 + 一行结论 + 副档节号」，详细证据写进 `docs/05-m3-devlog.md`（或对应副档）。
- **体积红线**：本文件 **≤ 40KB**（宿主指令预算 65536B，当前正文约 26KB 留余量）；超线即把最长节往 `docs/agents-archive.md` 搬，并在正文补指针。
- **副档只增不改**：`docs/agents-archive.md` 是历史逐字存档，修正历史结论时在正文或 devlog 写勘误，不改存档原文。
