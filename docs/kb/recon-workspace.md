# 旧知识体系重扫 · 工作区知识文档盘点报告

> 盘点人：kb-inventory（lead 派遣只读侦察子会话）｜日期：2026-11-22｜任务书：`docs/briefs/kb-unify-pipeline-brief.md`
> 口径：行数=物理行（`[regex]::Matches(ReadAllText,"\n").Count+1`，含空行；注：pwsh `Measure-Object -Line` 不计空行不可用）。范围=工作区全量 `*.md`（排除 `.git/node_modules/dist/.venv`）+ `D:\codes\RSI\dsh-harness-rsi`。「自产」= 除 `vendors/`（第三方参考源码）与 `tmp/`（侦察快照）外的工作区文档。
> 纪律：全程只读，本文件是本次任务唯一写产物；未打印任何凭据内容。

---

## 1. 文档总量与分布

### 1.1 总量

| 范围 | 文件数 | 行数 |
|---|---|---|
| 工作区全部 `*.md` | **461** | **85,221** |
| └ 自产知识文档 | **140** | **25,077** |
| └ `vendors/`（第三方参考源码 README/NOTICE/文档） | 283 | 53,741 |
| └ `tmp/`（侦察快照/探针产物） | 38 | 6,403 |
| RSI 仓全部 `*.md` | **2,049** | **11,030** |
| └ 非 `runs/`（人写/自生成知识） | **63** | **3,936** |
| └ `runs/`（自动生成的 harness 副本与轨迹） | 1,986 | 7,094 |
| **知识盘点主体（工作区自产 + RSI 非 runs）** | **203** | **29,013** |

### 1.2 工作区按目录分布（文件数/行数）

| 目录 | 文件 | 行数 | 性质 |
|---|---|---|---|
| (root) | 4 | 518 | AGENTS.md、README.md、2 个 HANDOFF |
| `_template/` | 3 | 70 | 新插件脚手架模板 |
| `docs/`（含 briefs/35 份） | 56 | 8,723 | mroute 工程文档 + 任务书 + KB 基线 |
| `gemini-eyes/` | 7 | 1,122 | 5 自产 + 2 工具生成 |
| `mroute/` | 12 | 3,175 | 论证链 00–07d |
| `plugin-mroute/` | 3 | 196 | 实现 README/NOTICE/审计摘要 |
| `plugin-quota-multi/` | 7 | 542 | fork 构建/上游文档 |
| `plugin-orb-quota/` | 23 | 5,204 | fork 蓝图 + 上游需求文档 |
| `plugin-feishu-mirror/` | 4 | 884 | fork 说明 + 上游 skill 副本 |
| `plugin-lan-scheduler/` | 9 | 1,362 | 调度层（全自产） |
| `plugin-lan-status/` | 5 | 2,714 | 状态面板（全自产） |
| `plugin-lan-trust/` | 3 | 267 | 信任网关（全自产） |
| `plugin-lark-kb-mcp/` | 1 | 12 | MCP 包装插件说明 |
| `skills/mroute-dispatch/` | 3 | 288 | 使用细则 skill（已发布全局） |

### 1.3 RSI 仓分布（非 runs，文件数/行数）

| 目录 | 文件 | 行数 | 性质 |
|---|---|---|---|
| (root) | 3 | 481 | README、START-PROMPT、HANDOFF |
| `docs/` | 11 | 2,604 | runlog/接口契约/事实源/验收/审计 |
| `.dsh/harness-library/` | 22 | 169 | 经验库本体+快照 |
| `plugin/` | 1 | 241 | 插件 README（六工具契约） |
| `report/` | 2 | 171 | POC / A/B 报告 |
| `skills/` | 1 | 48 | rsi-harness skill |
| `spike/`、`tasks-real/` | 23 | 222 | 固定夹具 fixture |

---

## 2. 分类地图（自产 140 份 + RSI 63 份，逐文件）

类型词表：**结论**（可复用判断）｜**方法**（怎么做）｜**坑实录**（实测反例）｜**约定**（协作/工程规范）｜**状态**（速览/交接/验收）。
时效词表：**活**（持续维护）｜**半活**（基线未随实现演进）｜**存档**（历史正源，只读引用）｜**上游**（fork 继承文档）｜**第三方**｜**机械**（工具自生成）。

### 2.1 工作区根 · 协作约定层

| 文档 | 行 | 一句话主题 | 类型 | 时效 |
|---|---|---|---|---|
| AGENTS.md | 145 | 工作区方法与指挥官纪律正源：结构/指挥官模式/上报纪律/编号法/环境坑汇编（§4）/vendors 纪律/审计模式/各项目状态速览 | 约定+坑+状态 | **活**（最高频改写） |
| README.md | 259 | 工程索引正源：插件清单/目录地图/vendors/红线/环境坑/文档索引/评测口径 | 约定+状态 | 活（但已滞后，见 §5 缺口） |
| HANDOFF-519990b1-20261115-105631.md | 64 | session_handoff 机械产物（mroute M1 后任务快照） | 状态 | 机械 |
| HANDOFF-6c9d02db-20261120-190435.md | 50 | 飞书镜像集成测试的交接测试件（无实际工作内容） | 状态 | 机械 |

### 2.2 协作规范与模板

| 文档 | 行 | 一句话主题 | 类型 | 时效 |
|---|---|---|---|---|
| docs/plugin-standard.md | 65 | 插件工程规范：目录骨架/立项→收口流程/8 项验收 DoD（真机实测非推断）/NOTICE 落盘格式/交接纪律 | 约定 | **活** |
| _template/README.md | 22 | 新插件脚手架（占位符删净才算登记完成） | 约定 | 活 |
| _template/AGENTS.md | 19 | 插件级 AGENTS 模板（只写特有坑，勿复制通用规则） | 约定 | 活 |
| _template/docs/00-立项报告.md | 29 | 立项报告模板（动机/目标/非目标/验收） | 约定 | 活 |
| docs/feishu-knowledge-map.md | 78 | KB 项目基线：飞书两库侦察、3 表结构、升级方案阶段 0-3、治理约定（证据+置信度+最后验证+查重） | 结论+方法+状态 | **活**（本任务的上游） |

### 2.3 mroute 论证链（`mroute/`，编号法主样本）

| 文档 | 行 | 一句话主题 | 类型 | 时效 |
|---|---|---|---|---|
| 00-feasibility-report.md | 269 | 综合可行性：「参考工具型」结论；派遣参数自动改写不可行（宿主 assertAllowedModelSelection+tools.guard）；余额四级来源分级；registry schema 初型 | 结论+方法 | 存档（决策入口；§3.3 A 类直读方案已被 M2 变更搁置） |
| 01-dsh-feasibility.md | 181 | 宿主机制调研：注册入口二选一（apply+inject / service class）；tool 注册 API；inspect exact-query 损坏注记 | 方法+结论 | 存档 |
| 02-provider-apis.md | 143 | 10 渠道余额机读 API 对比表（证据分级；DeepSeek 官方 Bearer 等） | 结论 | 半活（端点会漂移，引用时标注验证日期） |
| 03-ui-panel-feasibility.md | 234 | 设置面板=slot 体系可行性；client 侧 inspect 超时→结论全由源码证据承载 | 方法+结论 | 存档 |
| 04-eval-feasibility.md | 333 | 评测通道调研：LlmRuntime 即 llm 服务类、registerAdapter 全有全无、catalog 只是投影 | 方法+结论 | 存档 |
| 05-report-extension.md | 284 | 00 的增补章（需求 5→7 条）；「不改上游原文」纪律的示范文本 | 结论+约定 | 存档 |
| 06-market-scan.md | 90 | awesome-dsh-plugin 10,778 插件全量扫描：单点能力皆有先例、全家桶组合空白 | 结论 | 存档（时点快照） |
| 07-assembly-plan.md | 456 | 工程开工方案：三分清单（复用/借鉴/自研）逐项带 LICENSE；五条关键裁决（红线/契约骨架/排序引擎/换档落点/effort 钉死）；R1-R16 复用清单 | 方法+结论 | **半活**（MVP 已实现，方法仍高复用） |
| 07a-balance-adapters.md | 430 | 六包余额适配源码分析：内联 script 注入坑（`__DSH_BOOT_READY__` reject 整个应用起不来）；凭据 ref 规范与永不回显 | 方法+坑 | 半活 |
| 07b-routing-engines.md | 168 | 五路由引擎源码分析：llm/stream waterfall 作用面=所有调用→高风险；agent/request 0.2.2 被拒；唯一持久落点 agent.model.select() | 方法+结论 | 半活 |
| 07c-subagent-dispatch.md | 346 | 五派遣插件源码分析：路由只读 spec.request.agentOptions→包装 provider 拦不住；唯一注入点=猴补；QUOTA_EXCEEDED 机读信号 | 方法+结论 | 半活 |
| 07d-eval-monitoring.md | 240 | 评测监测三通道社区先例；「确定性结论与 LLM 评审分离存储、评审漂移永不计入回归」趋同演化铁律 | 方法+结论 | 半活 |

### 2.4 mroute 工程文档（`docs/` 主体）

| 文档 | 行 | 一句话主题 | 类型 | 时效 |
|---|---|---|---|---|
| docs/01-requirements-spec.md | 497 | 需求说明书 v1.2（advisory-only 校准；第 0 章内联背景供未读上游者） | 约定+结论 | 存档（MVP 基线） |
| docs/02-prd.md | 327 | PRD v1.2（FR/NFR；FR-A6 阻断降级 warning） | 约定 | 存档 |
| docs/03-audit-report.md | 163 | 三视角专家审计裁决书（blocker=0 放行 M1；三层孙会话结构先例） | 结论+方法 | 存档（审计先例样本） |
| docs/04-mvp-notes.md | 143 | MVP 实测记录 | 状态 | 存档 |
| docs/04-mvp-selfcheck.md | 169 | MVP selfcheck 清单 | 方法+状态 | 存档 |
| docs/05-m1-devlog.md | 101 | M1 开发日志 | 状态 | 存档 |
| docs/05-m2-devlog.md | 343 | M2 开发日志（quota 快照接线；§7 含验收微调+「restart-required 但 HMR 实际生效」环境事实） | 状态+坑 | 存档 |
| docs/05-m3-devlog.md | 1,169 | M3 面板开发日志（最大单文档）：`{ok,value}` 信封根因、dsh-app://app 相对 fetch 不可用、面板三轮迭代、重启闸 | 状态+坑 | 存档 |
| docs/06-recommendation-algorithm.md | 396 | 推荐算法定稿：advisory 三不、三条红线（账户语义/币种/不承诺可派遣）、五类数据源矩阵 | 结论+方法 | **半活**（核对对象 0.4.1；动态层/能力匹配增量在 AGENTS+briefs） |
| docs/07-model-aliases.md | 75 | model_aliases 设计草案（用户裁决原文；sync_models 无同一性问题） | 方法+结论 | 半活（M4.6 已实施） |
| docs/08-m4-test-guide.md | 116 | 真机验收卡（强刷坑：面板按 artifactRevision 编译分发，弱刷不换代码） | 方法 | 活（验收手册） |
| docs/09-multi-model-session-audit.md | 314 | 多模型会话审计报告：响应率 70%/85%；slug 解码规则；zstd 多帧解法；事件结构 | 结论+方法+坑 | 半活（可复跑工具在 devtools） |
| docs/10-m5-eval-plan.md | 190 | 评测设计正源：prepareCall 一次性句柄/effort 钉死/finish 词表/写回唯一入口/Wilson provisional 边界 | 方法+结论 | 半活（设计定稿） |
| docs/11-orb-quota-verify.md | 118 | orb-quota M2 验收报告：Q5 FAIL→缺陷 D1（stale-ready 卡死）；Windows 截图取证坑 | 状态+坑 | 存档（D1 已归档为计划项） |
| docs/12-model-eval-report.md | 154 | formal/1 评测报告（含已勘误的 mimo-flash lb 笔误） | 结论+状态 | 存档（部分数字被 docs/13 勘误） |
| docs/13-model-eval-report-formal2.md | 340 | formal/2 评测报告：216 次真跑、0 截断、Wilson 13/13=0.7719 首达单维 excellent、§9 冻结归档声明 | 结论+状态 | **活**（归档卷，新模型复用） |
| docs/feishu-dsh-deployment.md | 289 | 飞书接入部署手册：权限坑（token_type=tenant）、docx 只读、lark-kb-mcp 包装必要性、四注意事项 | 方法+坑 | **活**（部署手册） |
| docs/HANDOFF-A-audit.md | 20 | 审计指挥官交接留痕 | 状态 | 存档 |
| docs/HANDOFF-M-mvpdev.md | 31 | MVP 开发交接留痕（Day1 schemastery 探针结论） | 状态+坑 | 存档 |

### 2.5 docs/briefs（35 份任务书/审计书/评估）

| 文档 | 行 | 一句话主题 | 类型 | 时效 |
|---|---|---|---|---|
| kb-unify-pipeline-brief.md | 46 | 本任务总任务书（KB 统一管道 P1） | 状态 | 活 |
| audit-E1-arch.md / E2-sec / E3-prod | 41/35/35 | 三视角审计任务书模板（环境坑汇编+六问清单+findings 结构化上报） | 方法（模板价值） | 半活 |
| mvp1-D.md / mvp1-M.md | 40/51 | MVP 阶段任务书 | 状态 | 存档（已交付） |
| m1-dev.md / m2-dev.md / m3-dev.md / m3.5-dev.md | 52/91/84/93 | M1–M3.5 开发任务书（环境坑+验收标准） | 状态 | 存档（已交付） |
| m4.5/m4.6/m4.8/m4.9/m4.10/m4.11-*-*.md | 75–132 | M4.x 系列开发任务书（动态沉底/模型归并/能力匹配/面板动态层/可见性修复/派发预检） | 状态 | 存档（已交付） |
| m5-eval-plan-brief.md / m5-mvp-dev.md / m5.1-formal-eval.md / m5.2-expand-eval.md | 80/72/125/87 | M5 系列任务书 | 状态 | 存档（已交付） |
| m5-plan-channel.md | 199 | E1 通道可行性专家输入（prepareCall 契约实证；真正卡点三件事） | 结论+方法 | 半活 |
| m5-plan-design.md | 189 | E2 评测设计专家输入（六维只有三维可确定性判分；finish 真实词表） | 结论+方法 | 半活 |
| m5-plan-product.md | 198 | E3 产品落地专家输入（工具只产报告永不写注册表；MVP=摸地图；零耦合验收） | 结论+方法 | 半活 |
| brief-orb-quota-integration.md | 87 | orb-quota 集成计划书 v2 | 状态 | 存档（实施以 01/02/03 规格为准） |
| brief-orb-quota-integration-review.md | 141 | 异种子模型审核裁决书（修正后放行；事实错误被纠实例） | 方法+结论 | 存档（审核流程先例） |
| orb-quota-verify.md | 58 | orb 验收任务书（Q1-Q6） | 状态 | 存档 |
| brief-quota-xiaomi-adapter.md | 70 | 小米适配器开发任务书 | 状态 | 存档 |
| brief-quota-xiaomi-adapter-findings.md | 144 | 小米 API 调研（三端点/CLIENT_ID 门禁/金额字符串） | 结论+方法 | 半活 |
| gemini-api-feasibility-brief.md | 55 | gemini API 可行性研究任务书（四路线对比框架；禁碰 cookies.json） | 方法 | 半活 |
| dsh-mesh-capability-assessment.md | 301 | dsh-mesh 能力评估：文件传输有零件无成品；interconnect/mesh 互补；ACL 管不住 delegate 会话 | 结论+坑 | 半活 |
| lan-dsh-interconnect-test.md | 283 | LAN 组网部署记录（拓扑/安装位置/peers 配置样例） | 方法+状态 | 半活 |
| lan-collaboration-followup-20261120.md | 99 | LAN 跟进结论（含自我勘误：pty 实测推翻旧判断；ACP 配置样例） | 结论+方法 | 半活 |
| openclaw-dsh-integration-assessment.md | 169 | OpenClaw 接入评估： scopes 阻塞 HTTP 面；ACP 本地桥打通（异步语义） | 结论+方法 | 半活 |
| w-audit-sessions.md / w-skill-mroute-dispatch.md | 40/41 | 发布期 worker 任务书 | 状态 | 存档 |

### 2.6 mroute 实现·发布层

| 文档 | 行 | 一句话主题 | 类型 | 时效 |
|---|---|---|---|---|
| plugin-mroute/README.md | 99 | 机读余额采信前提/缓存+熔断状态机/warning 非阻断/DecisionRecord/channels[] volatile 整替热更 | 方法+约定 | **活** |
| plugin-mroute/NOTICE.md | 25 | 借鉴出处与 LICENSE 记录 | 约定 | 活 |
| plugin-mroute/devtools/out/audit-summary.md | 72 | 审计工具输出产物 | 状态 | 机械 |
| skills/mroute-dispatch/SKILL.md | 85 | 派遣预检三步法（先查→照抄→降级）；返回格式与标记；常见坑 6 条（已发布全局 skill） | 方法+约定 | **活** |
| skills/mroute-dispatch/references/tools.md | 102 | 四工具行号参考（绑定 v0.8.2-m4.11 版本） | 方法 | 半活（行号随版本漂移） |
| skills/mroute-dispatch/references/troubleshooting.md | 101 | 症状→原因→处置排障表（unknown tool 首因=schema 注册失败被吞） | 方法+坑 | 活 |

### 2.7 gemini-eyes

| 文档 | 行 | 一句话主题 | 类型 | 时效 |
|---|---|---|---|---|
| README.md | 161 | 网页端桥接定位、10+2 工具、封号风险提示（用小号勿商用） | 结论+约定 | 活 |
| INSTALL-FOR-AGENTS.md | 166 | 跨机 Agent 安装接线手册（Cookie 前置；已知边界） | 方法 | 半活 |
| docs/api-service-feasibility.md | 319 | API 服务化可行性：streamable-http+Bearer 零代码接线；双层架构；单 Cookie 单写者=最大约束；timeout 语义缺口 | 结论+方法 | 存档（结论部分已实现） |
| docs/review-20261102.md | 422 | 外部模型出具+本地核对编排的全面评审（评审来源声明先例） | 结论 | 存档 |
| tools/prompts/external-diagnosis.md | 43 | 外部诊断提问模板（只依据提供文件作答） | 方法 | 活 |
| .pytest_cache/README.md；.cache/.../wallet/README.md | 9/2 | 工具生成垃圾 | — | 第三方/机械 |

### 2.8 quota-multi（dsh-quota fork）

| 文档 | 行 | 一句话主题 | 类型 | 时效 |
|---|---|---|---|---|
| README.md | 140 | fork 说明：小米 MiMo 适配器、tp- key 自动隐藏、与上游互斥安装 | 结论+约定 | 活 |
| BUILD.md | 97 | 构建实录：宿主包由宿主注入写 devDependencies、仅 schemastery 自带、tsdown external、POSIX 路径分隔符用例修复、勿启用上游 publish.yml | 方法+坑 | **活**（跨项目构建方法高复用） |
| NOTICE.md | 31 | 借鉴出处 | 约定 | 活 |
| docs/extending.md | 119 | 上游文档：扩展新平台三路线（内置/自定义 HTTP/MCP） | 方法 | 上游 |
| docs/plan-ux-insights.zh.md | 93 | 上游 UX 设计洞察 | 结论 | 上游 |
| docs/releasing.md | 16 | 上游发版流程 | 方法 | 上游 |
| vendor/dsh-client-store/README.md | 46 | 第三方 vendored 库说明 | — | 第三方 |

### 2.9 orb-quota（dsh-orb fork）

| 文档 | 行 | 一句话主题 | 类型 | 时效 |
|---|---|---|---|---|
| README.md / README.zh-CN.md | 164/162 | fork banner（quota 三级展示+静默降级）+上游 README | 结论 | 活 banner+上游正文 |
| BUILD.md | 59 | 构建实录：pnpm 204 包、koffi prebuild allowBuilds、tgz 59,867,615B/1330 entries | 方法+坑 | 活 |
| NOTICE.md / THIRD-PARTY-NOTICES.md | 29/141 | 许可记录 | 约定 | 活 |
| docs/00-blueprint.md | 111 | M0 侦察蓝图：构建链实录、凭据面 keyStatus() 无 value、helper 渲染链、UPDATE_REPO 升级探针风险（fork 被上游覆盖→占位 repo）、EXDEV/中文路径策略 | 方法+坑 | 半活 |
| docs/01-analysis.md / 01-visual-acceptance.md / 03-plan.md | 89/134/114 | 上游分析/视觉验收/计划 | 方法 | 上游 |
| docs/02-architecture.md | 229 | orb 架构蓝图：进程树（Electron 壳→ELECTRON_RUN_AS_NODE spawn Host→插件→host） | 方法+结论 | 半活 |
| docs/04-addenda.md | 717 | 上游修订记录：实施勿以旧结论为准；ELECTRON_RUN_AS_NODE 无 electron 模块；vendor ui-overlay-chat 不可行（同 root 双注册炸整个 Web UI） | 结论+坑 | 存档（自带「勿当规格」声明） |
| docs/05-voice.md / 06-voice-plan.md / 07-voice-listen.md / 08-voice-listen-plan.md / 09-voice-tts.md | 209/444/159/949/173 | 语音系列需求与方案（上游继承+自增；分节验收纪律） | 方法 | 存档（未实施） |
| docs/10-android.md | 428 | 手机版可行性讨论稿（明示未实施） | 结论 | 存档 |
| docs/11-selection.md / 12-lasso.md | 132/142 | 划词/圈选交互约定（曾因缺陷下线后重约定） | 约定 | 存档 |
| packages/computer-use/README*.md；models/kws/{README,NOTICE}.md | 261×2/64/33 | 第三方上游文档/模型卡 | — | 第三方 |

### 2.10 LAN 三插件（全自产）

| 文档 | 行 | 一句话主题 | 类型 | 时效 |
|---|---|---|---|---|
| plugin-lan-scheduler/README.md | 162 | 薄任务层定位（消息→可追踪可重试可审计任务；不做 DAG/抢占/搬文件） | 结论+约定 | 活 |
| plugin-lan-scheduler/AGENTS.md | 40 | 插件特有坑：self 固定 loopback、TEMP workspace 外、长 prompt 截断、worker standing rule、journal=source of truth、单写者、B 203/EXEC、D 显式 DSH_HOME | 方法+坑 | **活** |
| plugin-lan-scheduler/docs/00-立项报告.md | 127 | 「能发消息≠有任务」动机与边界 | 结论+方法 | 半活 |
| plugin-lan-scheduler/docs/01-correctness.md | 261 | 失败模型与不变量设计（九缺口清单→逐项闭合） | 方法 | 半活 |
| plugin-lan-scheduler/docs/02-fault-injection.md | 69 | 故障注入证据（只记实际跑过的，未跑的列为限制不冒充） | 方法+状态 | 半活 |
| plugin-lan-scheduler/docs/03-independent-audit.md | 306 | P6 独立审计原文（PASS-WITH-FINDINGS，0 blocker/8 major/15 minor） | 结论 | 存档 |
| plugin-lan-scheduler/docs/04-audit-recheck.md | 99 | 独立复审 PASS：journal 坏行处置/tick 队头饿死/send 超时的代码级复核 | 方法+结论 | 半活 |
| plugin-lan-scheduler/skills/lan-scheduler/SKILL.md | 258 | 使用说明 skill（协议/工具/worker standing rule/四节点实测） | 方法 | 活 |
| plugin-lan-scheduler/tests/fault/README.md | 40 | 故障注入套件说明 | 方法 | 活 |
| plugin-lan-status/README.md | 202 | 只读面板说明（部署坐标/安全模型） | 结论+方法 | 活 |
| plugin-lan-status/AGENTS.md | 39 | 特有坑：无 client 半是刻意选择、协调者不递归 /status、端口冲突静默降级须 curl /health、ui.html 改后须重启 DSH、CSP 收紧 | 方法+坑 | **活** |
| plugin-lan-status/docs/00-立项报告.md | 151 | 数据契约与只读定位（四节点 4/4 真机验证） | 结论+方法 | 半活 |
| plugin-lan-status/docs/01-redesign-ux.md | 1,436 | 值班台 UX 设计稿 v1.0 | 方法 | 存档（v2 已实现） |
| plugin-lan-status/docs/02-observability-security.md | 886 | 安全评审：未认证面板+/enter=整 LAN 登录代发口→P0 只显示 base URL；printUrl 进 journal 风险 | 结论+坑 | **活**（安全正源） |
| plugin-lan-trust/README.md | 146 | 信任网关：不改认证、token→cookie 服务端交换、trustedHosts 只放宽 fence、改 HostConnectionService 不可靠 | 结论+方法 | **活** |
| plugin-lan-trust/AGENTS.md | 28 | 特有坑：token 捕获时机（stdout tee 早于 URL 打印）、origin 必填每节点不同、allowlist 内=owner、DSH 启动日志仍可能带 token 须 600/ACL | 方法+坑 | **活** |
| plugin-lan-trust/docs/00-立项报告.md | 93 | 源码核验（admit 顺序/替换类原型无效实测）与方案 | 方法+结论 | 半活 |

### 2.11 飞书侧插件

| 文档 | 行 | 一句话主题 | 类型 | 时效 |
|---|---|---|---|---|
| plugin-feishu-mirror/README.md | 351 | fork 说明：session mirror group（每个 root session 建私有群）；功能清单（onboard 扫码/审批卡/ask_user 卡/backgroundPush…） | 结论+方法 | **活** |
| plugin-feishu-mirror/README.zh.md | 299 | 上游 README 中文镜像 | 结论 | 上游 |
| plugin-feishu-mirror/NOTICE.md | 17 | 许可记录 | 约定 | 活 |
| plugin-feishu-mirror/skills/dsh-feishu-config/SKILL.md | 217 | 飞书配置指南 skill 副本（全局已有同名 skill） | 方法 | 上游副本 |
| plugin-lark-kb-mcp/NOTICE.md | 12 | MCP 包装插件说明（inject=['tools','credentials'] 的存在理由） | 约定+坑 | 活 |

### 2.12 RSI 仓（63 份非 runs）

| 文档 | 行 | 一句话主题 | 类型 | 时效 |
|---|---|---|---|---|
| README.md | 51 | R11 状态与修正史：沙箱读集 ERR_ACCESS_DENIED 根因与修法；经验库语义（入库=采纳唯一入口） | 结论+方法 | **活** |
| START-PROMPT.md | 58 | 新会话启动提示词模板（铁律 7 条；实现者与审计者不同家族） | 约定 | 活 |
| HANDOFF.md | 372 | 交接存档（§6 进度表为权威=文档内自我勘误先例） | 状态 | 存档 |
| docs/00-runlog.md | 1,026 | 事实流水正源（架构以 decisions 为准、API 以 20-api-facts 为准） | 状态+坑 | 活 |
| docs/10-install-notes.md | 115 | 最小装载路径（dsh.cmd 直接用；rsitest 测试 profile 不碰 desktop） | 方法 | 半活 |
| docs/20-api-facts.md | 58 | **POC 唯一 API 事实源**：外置 bundle 禁 import @deepseek-ai/*、ctx.agents.create 契约、systemPrompt.section 单对象、一候选一 session、application.applied 语义、BOM/未声明 inject 坑 | 方法+坑 | **活**（对工作区插件开发同样关键） |
| docs/21-substrate-facts.md | 46 | substrate 会话操作契约：UserMessage 手拼、cancel 必须传 cause、mock provider 0 真实调用、ok 判定=[OBSERVATION] | 方法 | 活 |
| docs/30-interface.md | 284 | 模块接口契约（让 4 worker 并行不踩写域） | 约定 | 半活 |
| docs/31-desktop-install-verify.md | 185 | G0 安装验证（workspaceRoot 配置修复） | 方法+状态 | 存档 |
| docs/32-rsi-skill.md | 54 | rsi-harness skill 设计 | 方法 | 半活 |
| docs/33-mvp-hardening-acceptance.md | 482 | MVP 加固验收+实践定义（真模环被阻断「编辑器超时→0 候选」） | 结论+状态 | 半活 |
| docs/40-g1-scenario.md | 115 | G1 确定性闭环场景（真实会话+本地 mock=零 token 可复现） | 方法 | 半活 |
| docs/audit/2026-10-22-rsi-harness-evidence-audit.md | 209 | 独立证据审计（CONTRADICTED 条目催生 D15） | 结论 | 存档 |
| docs/decisions.md | 30 | ADR 15 条（D10 不改 asar 不 fork；D15 采纳唯一入口取代 D14） | 约定+结论 | **活** |
| plugin/README.md | 241 | 六工具契约（improve 不入库/accept 人工唯一入口/ab 一臂一会话；错误结构化不抛未捕获） | 约定+方法 | 活 |
| report/POC-REPORT.md | 110 | POC 结论 G0-G4 PASS | 结论 | 存档 |
| report/AB-REPORT.md | 61 | G4 A/B 可行性 GO（期望值以整数分计避浮点误差） | 结论+方法 | 存档 |
| skills/rsi-harness/SKILL.md | 48 | skill 路由说明 | 方法 | 活 |
| .dsh/harness-library/（INDEX+EXPERIENCE+快照） | ~169 | 经验库实例（INDEX 自动生成勿手改；EXPERIENCE 显式 adopted 字段） | 方法+状态 | 活 |
| spike/tmp、tasks-real/ | 23 | 固定夹具 fixture | — | 机械 |

---

## 3. 高价值知识 Top20（跨项目可复用优先）

每条：知识 + 证据路径:行号 + 建议置信度。

| # | 知识条目 | 证据 | 置信度 |
|---|---|---|---|
| 1 | **宿主工具注册的 JSON schema 禁 type 数组**：`type:['string','null']` 会在注册时抛 `unsupported JSON schema … single type string`，且被插件 try/catch 吞成 logger.error →「插件活着但整套工具静默消失」。可空字段=声明单一 type+无值时不发该键 | AGENTS.md:51；skills/mroute-dispatch/references/troubleshooting.md:9-12；docs/05-m3-devlog.md（M4.8 §16.7） | 高 |
| 2 | **schemastery@3.19.0 三定律**：嵌套 z.object 在数组元素内逐键存活；`z.record` 缺失、`z.dict` 存在；**数组元素内禁 `.volatile()`**（构造期不抛、parse/调用期抛 `volatile fields require a fixed object path…`），数组整体 volatile 合法且 `.get()` 读回完整 | AGENTS.md:50；docs/HANDOFF-M-mvpdev.md:8-10；plugin-mroute/lib/config-schema.js（`lib/config-schema.js:244`） | 高 |
| 3 | **插件安装依赖三态**：install_bundle 对 link:/本地目录不装 dependencies（"added 0"）→ 须自带 node_modules（npm.cmd）；实体安装（tgz）时宿主包 `@deepseek-ai/*` 由宿主注入应写 devDependencies，仅 schemastery 须自带；tsdown 对 @deepseek-ai/* 一律 external | AGENTS.md:52；plugin-quota-multi/BUILD.md:24-32 | 高 |
| 4 | **安装路径与介质纪律**：中文路径以 file:/tgz 被包管理器消费会 URL 编码损坏且曾清空源目录 → 安装介质一律纯 ASCII（`$env:TEMP`）+ `npm pack --ignore-scripts`；宿主进程缓存首次 link 安装的 source dir，换装后须重启 DSH | AGENTS.md:122；plugin-orb-quota/docs/00-blueprint.md:22 | 高 |
| 5 | **client↔host 通信面**：桌面端 origin 是 `dsh-app://app`，相对路径 `fetch('/plugins/…')` 打不到宿主 HTTP，只能走 `ctx.remote.*`；remote 响应是 `{ok,value}` 信封，必须 unwrap（`'ok' in response` 判定），直接读 result 顶层得到 undefined | README.md:247-251；AGENTS.md:88；docs/06-recommendation-algorithm.md:49 | 高 |
| 6 | **Web 端真机自测四法**：改 client.js 后 `plugin_manager set_bundle` 关→开即热重载（免刷新）；DOM 取证用 `cordis_inspect_query {platform:'client',…,method:'snapshot'}` 按类名读回（自动点菜单不稳，别纠缠）；改 `ui.html` 这类单文件模板**必须重启 DSH 进程**；面板按 artifactRevision 编译分发，弱刷不换代码 | AGENTS.md:94/99；docs/08-m4-test-guide.md:11；plugin-lan-status/AGENTS.md §2 | 高 |
| 7 | **模型路由红线**：llm/stream waterfall 作用面=全部模型调用（含辅助调用）→ 七家路由插件零例外不碰；0.2.2 起 agent/request 改 route 被拒（step-fixed selection），持久换档唯一落点 `agent.model.select()`；派遣参数无官方改写通道（宿主 assertAllowedModelSelection+preflightChildLlmRoute） | AGENTS.md:56；mroute/07b-routing-engines.md:12-14/69-72/115-126 | 高 |
| 8 | **advisory-only 三不与写回闸门**：mroute 不阻断、不改写、不代决策；机器评测 `suggest` 永不覆盖人工（覆盖链 manual>渠道 tier/priority>model_ratings>suggest）；写回唯一入口=人点「确认采纳」 | AGENTS.md:57；docs/10-m5-eval-plan.md:44；docs/briefs/m5-plan-product.md:8 | 高 |
| 9 | **机读余额采信三前提与账户语义红线**：采信需 quota_platform 非空+`quota_account_verified=true`+status ok+可解析数值；**映射命中≠账户体系一致**（包月窗口 % 与卡余额是两套账户语义）；404=确定性缺席，不进退避熔断、无 stale | plugin-mroute/README.md:11-20；docs/06-recommendation-algorithm.md:27-33 | 高 |
| 10 | **渠道排序全序与用户裁决**：unknown→dynamicTight→channel_type(monthly>voucher>prepaid)→tier→priority→id；动态额度必须影响排序（将尽沉底）；未核实渠道默认隐藏数值；低余额默认 ¥10（仅 CNY）；能力档位按**统一模型名**登记且 vision 有「无」 | README.md:62-69；AGENTS.md:92/102；skills/mroute-dispatch/SKILL.md:47 | 高 |
| 11 | **LLM 评测通道契约三坑**：prepareCall 返回冻结的一次性句柄（stream 只能派发一次，重试须重新 prepareCall 否则 INVALID_PREPARED_CALL）；effort 必须显式钉死（否则被 defaultEffort 静默填充）；finish 词表按 chunk 层 `{stop,tool-calls,max-tokens,error,aborted}`，工具题主路径=tool-calls 不得判失败 | docs/10-m5-eval-plan.md:21-23；docs/briefs/m5-plan-design.md:10；mroute/07d-eval-monitoring.md:13 | 高 |
| 12 | **小样本评测统计边界**：Wilson 95% 下界 13/13=0.7719 才首达单维 excellent 门槛 0.75（12/13=0.6669 只 good，「一题之差跨一档」）；n≤10 时单维最高 0.72；max_tokens 上限过小制造假阴性（截断≠答错）；横向比较以总体 composite+wilson_lb 为准 | docs/13-model-eval-report-formal2.md:8/12-13；docs/12-model-eval-report.md:8/16 | 高 |
| 13 | **会话史数据挖掘两坑**：`session.v4.jsonl.zstd` 是多帧拼接（一行一帧），`zstdDecompressSync` 只解第一帧，须按 RFC 8878 帧头（magic 28 B5 2F FD）逐帧切分；会话目录 slug 转义规则（`/`→`-`、非 ASCII→`~XXXX~` 且相邻转义共用一个 `~`） | docs/09-multi-model-session-audit.md:33-48 | 高 |
| 14 | **飞书（Lark）接入四坑**：MCP 应用授权 URL 必须带 `&token_type=tenant` 否则弹窗停在用户身份页复选框全 disabled；docx 只能导入/读取不能直接编辑；直插 `@deepseek-ai/dsh-mcp-client` 的 inject 只有 ['tools']，`${credential:}` 模板会炸，须包装插件 inject ['tools','credentials']；`-t` 用点号 API 名（下划线→-32601）、`expandTemplates:true` 必开 | docs/feishu-dsh-deployment.md:61-68/24/115-119 | 高 |
| 15 | **LAN Web 安全模型**：未认证面板+登录入口=整 LAN DSH 登录代发口（CORS `*`、服务端 302 直给都不可做）→ 面板只显示 base URL；正确做法=lan-trust 同进程 stdout tee 捕获 token + 服务端换 HttpOnly cookie + CIDR 直连 socket 源（不读 XFF）；`trustedHosts` 只放宽 Host/Origin fence 不放宽认证，运行时改 HostConnectionService 不可靠（app-boot 打包副本）；`dsh web` printUrl 默认 true，token 可能已进 journal | plugin-lan-status/docs/02-observability-security.md:13-18；plugin-lan-trust/README.md:11-19/36-38 | 高 |
| 16 | **LAN 任务台账正确性设计**：journal append-only（fsync+sha256 链；mid-file 坏行拒绝 load 并 `.corrupt-*` 备份，只允许截断无换行 tail）；attempt+lease_token fencing（旧回执必拒）；tick 单飞；dispatch 崩溃重入队；`state.json` 只是派生缓存；单写者铁律 | plugin-lan-scheduler/AGENTS.md §2；plugin-lan-scheduler/docs/04-audit-recheck.md:27/38/42；docs/01-correctness.md:19-29 | 高 |
| 17 | **interconnect/mesh 分工与 delegate 隐患**：interconnect=消息面、mesh=文件/工具面互补；mesh 文件传输「有零件无成品」（无断点元数据/原子落盘）；最大隐患=mesh ACL 管不住 delegate 起的对端会话（完整工具集，护栏只是提示词） | docs/briefs/dsh-mesh-capability-assessment.md:13-20/41-47 | 中 |
| 18 | **Windows GUI 截图取证**：`CopyFromScreen` 拍不到 layered/DWM 分层窗口；`PrintWindow+PW_RENDERFULLCONTENT(2)` 能拍但透明区渲染纯黑 → 像素级读字不可行的场景必须人眼确认，自动证据链只到「进程/接口一致性」层 | docs/11-orb-quota-verify.md:40-44 | 中 |
| 19 | **外置 bundle 硬约束**（RSI 实证，对一切插件开发有效）：禁 `import @deepseek-ai/*`（loader 不从 asar 解析→ERR_MODULE_NOT_FOUND），只能用 ctx 服务+node 内置；`application` 结果 applied=HMR 热生效 / restart-required=需重启（不要凭 applied 就当生效）；无 Config 时 patch config 原样传入 apply 第二参 | RSI docs/20-api-facts.md:21/12/23 | 高 |
| 20 | **自改进经验库治理三律**：候选不入库，`rsi_accept` 是唯一采纳入口（防自动写库污染经验库，源自独立审计 CONTRADICTED 条目）；一候选一 session（单写句柄 writer-held）；fail-loud（0 候选/超时/ENOENT 不得记 status=done） | RSI README.md:12/29-40；RSI docs/decisions.md（D15/D3/D5）；RSI plugin/README.md:9-18 | 高 |

次级候选（20 条之外，值得摘录入库）：文档编号法与增补章纪律（AGENTS.md:30-42，约定类）；quota 快照熔断状态机 ok→degraded→cooling→half-open（plugin-mroute/README.md:21-25）；`QUOTA_EXCEEDED`+`agent/request-error failure.code` 作额度机读信号（mroute/07c-subagent-dispatch.md:22-24）；小米余额三端点与 CLIENT_ID 门禁（docs/briefs/brief-quota-xiaomi-adapter-findings.md:8-11）；`ELECTRON_RUN_AS_NODE=1` 下插件进程无 electron 模块（plugin-orb-quota/docs/04-addenda.md:11-20）；token/启动日志必须 600/ACL（plugin-lan-trust/AGENTS.md §2）。

---

## 4. 入库映射建议（→ 飞书公用库三表）

### 4.1 → 「知识条目」表

- **§3 Top20 全部**（含次级候选 6 条），每条带证据路径:行号 + 置信度 + 最后验证日期。
- 补充摘录类（原文不入库、结论入库）：
  - 余额机读 API 对比表精华（mroute/02-provider-apis.md:11-15）——标注「验证日期 2026-11-13，端点会漂移」。
  - gemini 网页端桥接结论：streamable-http+Bearer 零代码接线、单 Cookie 单写者约束（gemini-eyes/docs/api-service-feasibility.md:11-19）。
  - orb 构建链数据点：pnpm 204 包→57-60MB tgz/1330 entries、pack.mjs EXDEV 兜底（plugin-orb-quota/docs/00-blueprint.md:13/21）。
  - 小米适配器端点与凭据引用顺序（brief-quota-xiaomi-adapter-findings.md:8-11/27-29）。
  - OpenClaw ACP 接入：异步语义（先返回 started、结果下一轮）、不需 operator scopes（docs/briefs/openclaw-dsh-integration-assessment.md:10；lan-collaboration-followup-20261120.md:36-50）。
  - G1 确定性评测法：真实 DSH 会话+本地 mock provider=零 token 可复现（RSI docs/40-g1-scenario.md:4；21-substrate-facts.md C1-C4）。

### 4.2 → 「协作约定」表

- **指挥官模式与派发纪律**：lead 只指挥；自包含任务书=背景+环境事实+必读+问题清单+产出路径+纪律（AGENTS.md:12-20）。
- **上报与交接纪律**：brief_echo→progress（带证据）→context 自报水位→done（meta 精简防超长）；≥42% 竹节接力、≥50% session_handoff（AGENTS.md:22-26）。
- **文档编号法与增补章纪律**：00 综合可行性/01-04 专项/05 增补不改原文/06 市场扫描/07 三分清单/07a-d 源码分析；冲突写「一致性核对」专章；结论必须带路径:行号证据（AGENTS.md:30-42）。
- **源码借鉴纪律**：vendors 三分法（直接复用/改造借鉴/仅参考）+ NOTICE 格式 + 无 LICENSE 只借鉴形状 + 移植即冻结（AGENTS.md:63-67；docs/plugin-standard.md:54-59）。
- **专家团审计模式**：lead→审计 commander→3 专家孙会话；findings 分级 blocker/major/minor；确认可行也要明说（AGENTS.md:69-76；docs/03-audit-report.md:11）。
- **插件立项→收口流程与 DoD**：市场扫描→00→07→实现→真机实测→审计→收口；8 项验收清单（docs/plugin-standard.md:34-52）；目录骨架与 `_template`（L7-22）。
- **KB 治理约定**：公用库条目必须有证据+置信度+最后验证；写入前查重；状态选项集（草稿/有效/待验证/废弃）先登记（docs/feishu-knowledge-map.md:60-63/70）。
- **安全红线（横切）**：凭据只走 `ctx.credentials`，禁进 Config/日志/工具返回/仓库；token/启动日志 600/ACL；LAN 明文仅可信网段；cookies.json 单写者；禁打印密钥（AGENTS.md:144；plugin-lan-trust/AGENTS.md §2；gemini-eyes/README.md:18-22）。
- **RSI 协作铁律**：不改 asar 不 fork；autoAdopt=false；预算上限；实现者与审计者不同模型家族（RSI START-PROMPT.md:19-24/50）。
- **advisory-only 红线**：任何「建议」类能力不阻断不改写不代决策，强制层必须 opt-in 默认关（AGENTS.md:57）。

### 4.3 → 过时应标「废弃/已被取代」

| 项 | 处置 | 依据 |
|---|---|---|
| docs/12-model-eval-report.md 的 mimo-flash lb=.7762/good | 标「数字已勘误」，指向 docs/13 §5.6（实为 33/35→.8139/excellent） | docs/13-model-eval-report-formal2.md:8 |
| mroute/00 §余额四级中的 A 类 Key 直读方案 | 标「搁置为 backlog」（M2 改为复用 quota 插件快照） | AGENTS.md:83 |
| docs/briefs/brief-orb-quota-integration.md（v1 结论） | 标「已被 review 修正，实施以 01/02/03 规格为准」 | plugin-orb-quota/docs/04-addenda.md:3；brief-…-review.md:10 |
| gemini-eyes 旧 junction 部署记录（个人库/AGENTS §8 内） | 标「已被 2026-11-15 实测推翻」（junction 目标以 package.json 现值为准） | AGENTS.md:115 |
| docs/briefs/lan-collaboration-followup L15 旧判断（.24 原生依赖未编译） | 文中已自带推翻声明，入库时直接采后验结论 | docs/briefs/lan-collaboration-followup-20261120.md:15 |
| RSI HANDOFF.md 头部状态表 | 标「以 §6 进度表为权威」 | RSI HANDOFF.md:3 |
| mroute/06-market-scan.md 插件总数 10,778 | 入库时标「2026-11-13 时点快照，引用需重扫」 | mroute/06-market-scan.md:4-6 |
| skills/mroute-dispatch/references/tools.md 行号参考 | 标「绑定 v0.8.2-m4.11，升级后行号失效」 | skills/mroute-dispatch/references/tools.md:4 |
| plugin-orb-quota/docs/04-addenda.md 旧结论 | 文件自带「实施勿以本文旧结论为准」，入库只摘「保留」段 | plugin-orb-quota/docs/04-addenda.md:3 |

### 4.4 → 不入库（太细碎/第三方/机械；列路径）

- 第三方整域：`vendors/**`（283 md，由 `mroute/vendors-manifest.json`+README §4 覆盖索引）、`tmp/**`（38 md 侦察快照）。
- 工具生成/垃圾：`gemini-eyes/.pytest_cache/README.md`、`gemini-eyes/.cache/edge-mcp-profile/…/wallet/README.md`、`plugin-mroute/devtools/out/audit-summary.md`、根目录两个 `HANDOFF-*.md`（session_handoff 机械产物）、RSI `runs/**`（1,986 md）、RSI `spike/tmp/**`。
- 许可记录类（约定入库「须有 NOTICE」，内容不入）：全部 `NOTICE.md`、`plugin-orb-quota/THIRD-PARTY-NOTICES.md`、`plugin-orb-quota/models/kws/{README,NOTICE}.md`、`plugin-orb-quota/packages/computer-use/README*.md`、`plugin-quota-multi/vendor/dsh-client-store/README.md`。
- 上游镜像/上游文档（fork 保留原文，方法已摘录入库）：`plugin-feishu-mirror/README.zh.md`、`plugin-feishu-mirror/skills/dsh-feishu-config/SKILL.md`、`plugin-quota-multi/docs/{extending,releasing,plan-ux-insights.zh}.md`、`plugin-orb-quota/README.zh-CN.md` 与 `docs/{01-analysis,01-visual-acceptance,03-plan,05-voice,07-voice-listen,08-voice-listen-plan,09-voice-tts}.md`。
- 已交付里程碑任务书（方法论已沉淀进 AGENTS/plugin-standard，原件归档）：`docs/briefs/{mvp1-D,mvp1-M,m1-dev,m2-dev,m3-dev,m3.5-dev,m4.5…,m5-mvp-dev,m5.1,m5.2,orb-quota-verify,w-audit-sessions,w-skill-mroute-dispatch}.md`。
- 模板占位文字本身：`_template/` 三件的占位内容（「脚手架约定」作为一条约定入库，占位文不入）。

---

## 5. 缺口：未文档化 / 只存在会话记忆与代码中的重要事项

1. **README.md 工程索引滞后（实锤）**：仍写 mroute 0.8.2-m4.11/selfcheck 136（README.md:62-69 一带），实际已到 0.11.0-m5.2/selfcheck 165；文档索引（README.md:216-227）未列 docs/10-13、feishu-knowledge-map、LAN 三插件 docs。plugin-standard 要求同步 README，但无自动核对机制。
2. **统一 backlog 文件缺失**：C 组 4 项、A 类直读适配器、zai 窗口语义归一化、orb D1（用户裁决「记录计划等待后续启动」）、M5.2 后五项待拍板、LAN 的 DAG/抢占/文件传输——全部散落在 AGENTS.md 各段与 devlog，无一处汇总。
3. **cordis.patch.yml 手工编辑规程无专文**：「纯行级、勿重排 YAML、PS5.1 UTF8 写 BOM 炸 set_bundle 改用 node 重写」散在 AGENTS.md:91/103/106，无操作手册。
4. **渠道-账户核实操作手册缺失**：`quota_account_verified=true` 的开闸路径（面板卡账户与渠道 key 同源即开）只存在于 AGENTS.md:85 与用户裁决对话，无独立文档。
5. **策略门放行面无时效性声明**：哪些 provider/model 可作 assignee 的实录散在 4 处（AGENTS.md:83/129、docs/06:33、docs/09:11-15）且相互口径不一致（v4-pro 放行 vs deepseek-chat 被拒），随宿主版本漂移，无「最后验证」锚。
6. **GLM 套餐归属语义**（zai-coding-cn=套餐通道、模型调用只烧窗口 % 不动 ¥ 余额）只在 AGENTS.md:106；docs/06:76-90 的旧快照表与之有时间差，无交叉引用勘误。
7. **插件级 AGENTS.md 覆盖不齐**：plugin-mroute、plugin-quota-multi、plugin-orb-quota、gemini-eyes、plugin-feishu-mirror、plugin-lark-kb-mcp 六处无插件级 AGENTS.md，特有坑只散在根 AGENTS/README/BUILD。
8. **docs/06 算法文档未随 M4.5+ 演进**：动态沉底、模型归并、能力匹配、评测建议四层增量只存在于 briefs 与 AGENTS，算法「正源」与实现已出现版本差。
9. **复跑手册缺口**：`plugin-mroute/devtools/audit-sessions.mjs`（997 行）与模型评测（formal/2 冻结卷）的复跑参数只在报告段落中，无统一「如何复现」章节（docs/13 §9 有归档声明，部分覆盖）。
10. **tmp/ 无索引**：38 个侦察快照 md（含 day1-schemastery-probe、mesh-src、oc-proto 等可复现探针）无任何清单文档，找证据只能靠目录名猜。
11. **工作区与 RSI 仓互不引用**：RSI 的 20-api-facts（外置 bundle 坑、agents.create 契约）对工作区插件开发同样关键，但工作区 AGENTS 未链接它，反之亦然。
12. **飞书公用库选项集未登记**：状态字段 4 选项（草稿/有效/待验证/废弃）只有方案草稿（feishu-knowledge-map.md:48-63），SingleSelect 未登记选项集会碎片化（L70 风险未消除）。

---

## 附：方法与可复现性

- 文件枚举：`glob **/*.md`（两仓）；行数统计 pwsh 单轮（物理行口径），分组与逐文件清单见任务过程记录。
- 抽读策略：文档 140+63 份中，头部精读约 60 份（每项目论证主链全读：mroute 00-07d、docs 06/09/10/13、LAN 三插件 docs、RSI 事实源），其余按标题+AGENTS 上下文+briefs 交叉确认主题。
- 本报告若需更新：重跑 §1 两行统计 + §2 表格即为新版；Top20 证据行号绑定当日文件状态（AGENTS.md 等活文档行号会漂移，建议入库时把行号随「最后验证」字段落飞书）。
