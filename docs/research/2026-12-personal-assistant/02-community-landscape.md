# 02 · 社区个人助手全景横评（市场横评）

> 调研日期 2026-12-07 · 数据源：市场全目录 `%TEMP%\awesome-dsh-plugins.json`（14,730 条快照，stars/downloads 为目录快照值）+ 各候选 README/package.json/npm registry 原文（抓取脚本 `%TEMP%\pa-fetch.mjs`，元数据存 `%TEMP%\pa-meta\`）。
> 方法：只读研究（未安装、未改 profile、未写凭据）。GitHub raw README 经 node fetch 抓取（dsh-world 走 GitHub API、dsh-living 走 npm registry readme）。凡未进源码逐行核验的结论标【推断】。
> 本文承接 01（官方 dsh-superagent-prototype 源码深读——其结论「无个人记忆/人格机制」是本文评社区的对照基线）。

## 0. 市场全景一句话

14,730 条目录中，「个人主控/常驻助手」赛道（agi/session/workflow 类）已高度拥挤：直接对标的"superagent 系"衍生至少 **30+ 个**（dsh-superagent-fleet / -ptc / -desktop / -adapt / -dingtalk / -wechat-source / -trace / -local…），但**真正覆盖「自有记忆 + 独立人格 + 管理 DSH/算力/任务」全三要素的成品只有 4 个**（dsh-super-agent-droy、dsh-world、dsh-living、dsh-jingshen），其余多为单要素工具或仓库值守特化。

## 1. 候选清单（按能力贴合度排序）

### 1.1 全要素常驻型（记忆+人格+任务/主控三合一）

| # | 插件 | 作者/来源 | 版本 | 许可 | stars / npm 下载 | 安装形态 |
|---|---|---|---|---|---|---|
| A1 | **dsh-super-agent-droy**（SuperAgentDroy） | moonoops，**不在市场目录**，npm 404（README 明言 private 不发 npm） | — | MIT | — | git clone + pnpm build + link 进 profile（README「快速开始」节） |
| A2 | **dsh-world** | chenkezhen480 | 0.8.8 | MIT | 606★ / 18,912 dl | `pnpm add dsh-world@latest`（官方 pnpm 装进 profile） |
| A3 | **dsh-living** | AlexisVon（packages/core），不在目录 | 0.3.17 | MIT | — | `dsh plugin add dsh-living`（npm） |
| A4 | **dsh-jingshen**（精神） | fenglin233o | 0.4.6 | MIT | 0★ / — | GitHub tgz 或 link:（无 npm） |

### 1.2 记忆/陪伴型（长于"记得与生活"，弱于工程主控）

| # | 插件 | 版本 | 许可 | 安装 | stars/dl |
|---|---|---|---|---|---|
| B1 | **Orivii**（dsh-orivii，ZekaiShi） | 1.2.0 | MIT | GitHub tgz | 1★ / 1,524 dl |
| B2 | deepseek-servant（Tests4gptplay） | 0.6.0 | **AGPL-3.0-only**（package.json 实测） | GitHub tgz / npm | 3★ / 2,097 dl |

### 1.3 主控/派发型（长于任务编排，无人格/记忆）

| # | 插件 | 版本 | 许可 | 安装 | stars/dl |
|---|---|---|---|---|---|
| C1 | dsh-session-superagent（MYCF711「主理鱼」） | 2.0.117 | MIT | npm `dsh plugin add` | 56★ / 36,416 dl |
| C2 | teamlead（LittleChenLiya，目录名 dsh-superagent） | 0.28.0（@xiangyixie/teamlead） | MIT | npm | 68★ |
| C3 | dsh-windows-superagent（HiSeax） | 0.2.6 | MIT | clone + link | 142★ |
| C4 | dsh-superagent-local（mengzhongjie，官方原型本地化 fork） | 0.2.2 | MIT | github: / tgz | 11★ |
| C5 | dsh-mini-superagent（wychmod） | 0.10.4 | MIT | npm | 4★ / 1,594 dl |
| C6 | milancat-bot（alexbu512，「AI 组织」） | 0.11.0（@local/dsh-bot） | MIT | 拷目录 install_bundle | 7★ |
| C7 | dsh-assistant（StarsHarryZhu） | 0.3.2 | MIT | npm @starsharryzhu/dsh-assistant | 1★ / 2,516 dl |

### 1.4 任务台型（人驱动工作台，非自主助手）

- **dsh-personal-workbench**（Dely0，@dely0/dsh-personal-workbench 1.17.2，MIT，48★/2,573 dl）：日历+树状任务+AI 执行+验收闭环+专家人格角色库；**进度显式值、AI 不能自标完成**（ADR 0003/0004）——是「任务管理面板」不是常驻助手。
- @vicfei/dsh-super-agent（2.0.1，MIT，375 测试）：**executor-agnostic 准入控制编排器，不绑 DSH**（任何 CLI agent 当 Worker）；核心是准入表+observe→auto 信任阶梯+哈希链账本。对「DSH 个人助手」这一目标属于错位竞品（管"谁被允许开工"，不管"记得你"）。

### 1.5 相关但更外围

- dsh-living-memory（dearbld 0.2.10）：自整理 SQLite 记忆插件，dsh-living 明言「不与第二个记忆插件共存」；03 号报告详评。
- 官方 deepseek-ai/dsh-superagent-prototype：基线，见 01 报告（无个人记忆/人格，README 自认"长不成私人助理"）。

## 2. 四强能力矩阵（对比矩阵）

评分：✅ 完整实现 / 🟡 部分/可选 / ❌ 无。依据=各 README 原文（%TEMP%\pa-meta\RD-*.txt 可复核）。

| 能力 | A1 droy | A2 dsh-world | A3 dsh-living | A4 jingshen |
|---|---|---|---|---|
| **独立人格/身份** | ✅ Core4 四文件（identity/principles/relationship/focus.md，仅主控可读，写前 SHA-256 备份+双重确认审阅） | ✅ 人设 + 自述「我.md」（她自己改写）+ 认识/ wiki | ✅ charter（只读）+ self（睡前自由重写，life.db 版本化）+ journal | ✅ 设计取自《精神现象学》；主会话每条发言经"精神"中介交付 |
| **长期记忆** | 🟡 Hindsight 双层记忆库（**外部服务，默认关闭**：私有库 droy-core 主控专用+共享库 droy-shared Worker 可写，工具层硬拦截）；不部署=无长期记忆 | ✅ 纯文件方案：note.md 笔记（80 条上限+archive.sqlite 归档）+ 日记 + 认识 wiki + memory_find 按原话检索（**刻意不用向量库**，引 CAG/Grep 论文） | ✅ 三层 SQLite（raw→episodes/facts+facets→关系图）+ 夜睡模型整理 + 降维遗忘 + S/A/B 热区笔记 | ✅ personal.sqlite 记忆（可接纳/拒绝/纠正/遗忘） |
| **目标任务/工单执行** | ✅ 双空间：主控 Droy + 后台 Droy's table/<ticket>，orchestrator_dispatch 毫秒派发、Next-Step Auto-Steer 步间注入、急停 | 🟡 「把事情交给后台」（用 DSH Agent 执行委托），生活线强于工程线 | 🟡 有预算与审计，任务执行非其重心（"不接管你的 coding 会话"） | ✅ 可发起/暂停/停止事务；jingshen_change 源码级改动（候选→检查点→验证→应用→回退） |
| **主动唤醒** | ❌（roadmap 未做：「轻量化日常个人 Trigger」为待办） | ✅ 自定闹钟/日程 + 每晚 23:00 回顾 + 想你了主动来找你 + 微信私聊插话 | ✅ 10–60min 唤醒网格 + 30/60s 逐点抽奖 + rest/夜睡 + 日程表 | ✅ 空闲开放活动机会（openIntervalMinutes 默认 15min，完全访问模式）+ 自选再考虑时点 |
| **多角色/多 Agent** | ✅ architect/engineer/writer + 自定义角色，各绑 provider/model/effort，3 普通+1 紧急算力槽 | ❌ 单一"她"（多世界=多实例） | ❌ 单 agent | ✅ 原生 subagent/subagent_fork + 官方智能体团队（任务板共享） |
| **DSH 资源/算力管理** | 🟡 算力槽位（3+1）+ 面板吞吐统计；无多渠道余额调度 | 🟡 世界控制台有额度/今日花费（记花费，不调度渠道） | ✅ 日预算 + 上下文保险 + 外发审计 | ❌（沿用宿主配置，无渠道管理） |
| **IM 通道** | ❌（已剥离 GitHub/飞书） | 🟡 微信/QQ 可选，默认关 | 🟡 宝石扩展（B站/微信/小佩喂食器） | 🟡 Breeze 语音通话（+连续视觉） |
| **安装/维护成本** | 高：clone+pnpm 11.7.0 build+link+并 cordis.patch 合并；**engines 锁 DSH 0.2.1-alpha.2**（README 明言其他版本须实测核对宿主契约）——**与当前 0.2.2-rc.5 宿主存在版本鸿沟** | 中：npm 包 + profile 登记重启；要求 DSH ≥0.2.1 / Node ≥22.16；更新有专用 update-world.mjs（备份+失败恢复） | 中：npm + 宝石库；要求 DSH 0.2.2 / Node ≥24.9 | 高：tgz/link + 独立启动器（run.mjs 监督进程）；**engines.dsh=0.2.2-rc.5 精确锁定**（README：0.4.6 适配 rc.5） |
| **数据主权/隐私** | ✅ Core4 三级权限隔离（不注入 Worker）+ 隐私库硬拦截 | ✅ 全本地 + 默认全关开关哲学 | ✅ 本地 life.db + 外发审计 + 公网发声强制过限制层 | 🟡 权限两档（敏感询问/完全访问）；完全访问含改自身与宿主源码——**应用层控制不是防篡改隔离边界**（README 自认） |
| **测试/成熟度** | 🟡 中英双语+面板完整；无独立 stars 背书（私有仓） | ✅ 606★/1.9 万下载=赛道第一；CI + 版本纪律严格 | 🟡 v0.3.x，文档体系完整（ARCHITECTURE/DEPLOY/DECISIONS） | 🟡 0★，验收记录逐版留档（verification.json）；单人维护 |
| **与既有记忆插件共存** | Hindsight 独立服务（bank 隔离） | 自有记忆栈，明确「插件从不替她写」 | ❌ 明言不与第二个记忆插件共存 | 自有 SQLite |

### 关键差异速记（一句话定位）

- **droy** = 官方 superagent 原型的"个人化深度改造"：工程派发最强（全双工+多角色+算力槽），**但长期记忆押注在默认关闭的 Hindsight 外部服务上**，且宿主版本锁 0.2.1-alpha.2。
- **dsh-world** = 「陪伴优先」路线：文件式记忆设计最完整、市场验证最强（606★），工具面（浏览器/电脑操作/小屋）全可选全默认关；**工程任务编排弱**。
- **dsh-living** = 「运行时化生存」路线：唤醒网格/夜睡整理/预算审计的**机制设计最深**（三层记忆+降维遗忘），但明确不管 coding 会话、宝石生态尚小。
- **jingshen** = 「现象学人格」+ 自我改造路线：唯一能**回滚式修改自身与宿主源码**的（jingshen_change 带恢复脚本），语音/视觉交互独有；单人维护、社区为零。

## 3. 三条路线

### 路线 A：直接安装成品

**首选 dsh-world（A2）**。理由：① 唯一同时具备"市场强验证（606★/18,912 dl）+ npm 正规分发 + 版本纪律（CHANGELOG/NOTES/升级脚本带备份恢复）"的全要素候选；② 记忆为纯本地文件+SQLite，无外部服务依赖（对比 droy 的 Hindsight）；③ 开关哲学与本工作区"advisory-only/默认关"文化一致（微信/QQ/浏览器/电脑操作全默认关）；④ 兼容面宽（DSH ≥0.2.1，当前 0.2.2-rc.5 在范围内）。
**次选（工程派发为主时）dsh-super-agent-droy（A1）**：准全双工+多角色 Worker 池最贴合"主控助手替我管 DSH 会话"的工程面；但须接受 ① 自行 build+link 安装 ② engines 锁 0.2.1-alpha.2 须在 0.2.2-rc.5 宿主实测契约（工作区有 asar 只读检源的能力兜底）③ Hindsight 需另部署才有长期记忆。
**适配注意（通用）**：jingshen 精确锁 rc.5 但无 npm；dsh-living 要求 Node ≥24.9（本机 PATH node 24.20.0 满足）；droy 要求 pnpm 11.7.0。

### 路线 B：组合装配

以 **dsh-personal-workbench（任务台+验收闭环）或 dsh-session-superagent（值守派发）为骨架**，叠加：
- 记忆层：**dsh-living-memory**（自整理 SQLite，dearbld 0.2.10）或 dsh-living 的记忆机制【推断：两者互斥性未实测，dsh-living 明言不与第二记忆插件共存——组合时只选一家记忆层】；
- 派发层：**dsh-mini-superagent**（10 工具/678 单测/零依赖，任务派发最干净、无状态侵入）；
- 渠道/算力：本工作区已有 **mroute**（渠道推荐/余额/评测）补足四强全缺的"多渠道算力调度"——这是社区全赛道的共同空白，也是 B 路线相对四强的真正优势。
风险：组合=多家状态目录+多家面板；dsh-world/jingshen 的"单一 agent 会话中介"架构与外挂记忆插件可能冲突【推断：未见兼容性声明，须试点】。

### 路线 C：自研

四强都缺的本项目核心诉求：**把 mroute 式多渠道财务优先级调度（monthly>voucher>prepaid、动态沉底）接入主控助手的算力决策**——droy 有"3+1 算力槽"但无渠道语义；dsh-living 有日预算但无渠道分层。若 C 路线立项，最值得抄的源码出处（均 MIT，符合工作区借鉴纪律）：
- 派发/工单骨架：官方 dsh-superagent-prototype（01 报告已深读）+ droy 的 Core4 身份文件与步间注入设计（RD-dsh-super-agent-droy.txt L46-54/L60-73）；
- 记忆：dsh-world 的文件式三层（笔记/日记/认识 wiki，RD-dsh-world.txt L108-130，含"为什么不用向量库"的论证与论文引用）或 dsh-living 的三层 SQLite+夜睡整理（RD-dsh-living-npm.txt L12-13）；
- 主动唤醒：dsh-living 的唤醒网格+热冷时域（L11）+ dsh-assistant 的心跳计划（"给第 n 次心跳留便条"，RD-dsh-assistant.txt L43）；
- 准入/信任：@vicfei/dsh-super-agent 的 off→observe→auto 阶梯+host-enforced 准入（RD-vicfei-dsh-super-agent.txt L42-50）。

### 明确不推荐清单（及理由）

| 项 | 理由（证据） |
|---|---|
| **deepseek-servant** | **AGPL-3.0-only**（package.json 实测，%TEMP%\pa-meta\PJ-deepseek-servant.txt）——与本工作区 MIT 借鉴纪律冲突，商用/混布风险；且 maid 角色营销痕迹重 |
| **dsh-jingshen（作为生产选择）** | 0 社区（0★）单人维护；「完全访问=可改宿主与自身源码」且 README 自认"应用层控制不是防篡改的隔离边界"（RD L87）；语音依赖 Breeze 云 TTS（凭据外发面）。作为路线 C 的**设计参考**仍优秀（源码级自改造+恢复脚本是独有资产） |
| **dsh-superagent-* 仓库名衍生系**（-fleet/-ptc/-desktop/-adapt/-dingtalk/-wechat-source/-trace 等 30+） | 名字撞车严重（目录里叫 dsh-superagent 的就有 6 个不同项目）；均为单场景特化（钉钉值守/微信源/追踪面板），无一是"个人助手"；选型时极易误装【推断：未逐一深读，按目录分类与 README 标题判定】 |
| **milancat-bot** | 「AI 组织/部门群」玩法与单人主控助手目标错位；引擎热加载+改 lib 即生效的形态对 profile 稳定性不友好（RD L57） |
| **Orivii（作为主选）** | 轻量陪伴向（表情/私信/提醒），后台工作"取决于宿主已配置的工具"=执行层薄；1★/1,524 dl 社区弱。作为"聊天体验/UI 参考"可取 |
| **@vicfei/dsh-super-agent（作为 DSH 方案）** | 优秀项目但**不绑 DSH**（executor-agnostic，Worker 是 claude/codex CLI）；对"DSH 个人助手"是错位选型——其准入控制思想值得路线 C 借鉴 |
| **dsh-superagent-local** | 官方原型的最小本地化 fork（11★），官方已迭代，droy 即其深度改造版——选 droy 即覆盖它 |

## 4. 市场空白确认（供立项决策）

1. **多渠道算力调度 × 常驻人格 = 全空白**：四强无一接入"渠道财务优先级/余额/评测"决策（dsh-world 只记账不调度）。mroute 已有此能力 → B 路线的组合价值或 C 路线的自研空间。
2. **记忆方案三家分裂**（文件派 dsh-world / SQLite 派 dsh-living / 外部服务派 droy-Hindsight）无事实标准，互不兼容。
3. **宿主版本碎片化**：engines.dsh 从 0.2.1-alpha.2（droy）到 0.2.2-rc.5（jingshen 精确锁）到 ≥0.2.2-rc.1（session-superagent/teamlead），跨版本兼容是普遍痛点。
4. stars 与"个人主控"需求弱相关：142★ 的 dsh-windows-superagent 是团队工单值守，606★ 的 dsh-world 才是真陪伴——**热度排序 ≠ 需求贴合排序**，本横评按能力贴合度重排。

## 5. 证据索引

- 市场目录：`%TEMP%\awesome-dsh-plugins.json`（node 解析，PS 5.1 ConvertFrom-Json 会炸）。
- 各候选 README 全文：`%TEMP%\pa-meta\RD-<label>.txt`（droy / vicfei / world / jingshen / living-npm / deepseek-servant / superagent(=teamlead) / superagent-local / session-superagent / mini-superagent / windows-superagent / personal-workbench / assistant / Orivii / milancat-bot）；package.json 摘要：同目录 `PJ-*.txt`。
- dsh-world README 经 GitHub API（raw 404）；dsh-living README 经 npm registry（无独立 README 文件）。
- 兄弟报告：`01-official-prototype.md`（官方原型源码深读）、`03-memory-persona-proactive.md`（记忆/人格/主动机制专项）、`04-dsh-capability-map.md`（宿主能力面）。
