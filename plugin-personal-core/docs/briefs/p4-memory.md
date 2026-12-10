# P4 · 三方记忆/人格体系对比 与 OpenClaw → personal-core 迁移预计划

> 只读分析，不修改产品代码。本文回答 5 个问题：Super-agent 论文记忆/人格设计、OpenClaw 记忆/人格体系、三方对比矩阵、迁移预计划、personal-core 需新增项。
> 证据口径：路径+行号 / 官方 URL / 工具输出摘录。密钥与 token 一律脱敏，不落本文。

---

## 0. 结论速览

1. **论文不是 arXiv**：任务书假设「DeepSeek 2025 年前后的 SuperAgent 论文」在时间与载体上均有误。正源是一篇 2026-10-31 发布的设计长文《Exploring Super-agent Design: Towards a More Autonomous Agent System》（DeepSeek Harness 团队，作者 Yujia Qiao），权威引用 = GitHub 仓库 <https://github.com/deepseek-ai/dsh-superagent-prototype>（MIT）。**无 arXiv 编号**。
2. **论文明确把「跨任务长程记忆」列为未来工作/开放问题**——原型只实现了上下文内的 Inline & Spill + Chain of Recall（关联检索），没有独立的记忆提取/更新/遗忘/检索。这反衬出我方 personal-core 的 JSONL 持久记忆是**实打实的优势**，不是短板。
3. **本机 OpenClaw 是「仅节点」最小安装**，无可迁移记忆/人格内容；真正的实例在 LAN 节点（dsh-c = 192.168.3.21，经 `openclaw acp --session agent:main:main` 作外部子代理）。故迁移计划分「本机残留」与「LAN 实例」两条来源，远端未取样处一律标注。
4. **我方最该补的 3 件事**：① 记忆检索升级（recall 的 token 余弦 → 引入向量/BM25 混合，OpenClaw 的 `memory-core` 是现成参照）；② 记忆生命周期（热/温/冷分层 + 每日日志归档，避免 JSONL 无限膨胀）；③ 人格文件的写保护与版本治理（OpenClaw 的 SOUL.md `chmod 444` + git 追踪，防身份漂移/注入）。
5. **迁移第一步**：先对 LAN 实例做只读盘点到 `vendors/` 外的一个盘点快照文件（不采样不导入），拿到 SOUL.md / MEMORY.md / memory/ 的真实结构后再谈字段映射。

---

## 1. 事实卡 A：DeepSeek Super-agent 设计探索

### 1.1 论文元数据

| 项 | 值 |
|---|---|
| 标题 | *Exploring Super-agent Design: Towards a More Autonomous Agent System*（《Super-agent 设计探索：迈向更自主的 Agent 系统》） |
| 发布方 | DeepSeek Harness 团队，DeepSeek 产品部 |
| 作者 | Yujia Qiao（实现者），十余位同事评审（sysnote 报道口径） |
| 发布日期 | 2026-10-31（微信公众号长文），11-01 起 X/媒体跟进 |
| 权威链接 | GitHub 仓库 <https://github.com/deepseek-ai/dsh-superagent-prototype>（README 标题「Towards a More Autonomous Agent System」） |
| 性质 | **架构思路设计文 + MIT 研究原型代码**；README 明示「research prototype, not an official DeepSeek product」「adapted for publication, not identical to internal version」 |
| 版本 | 无 arXiv 编号；学术引用形式见 AmphionLive 论文参考文献「DeepSeek-AI (2026a) … https://github.com/deepseek-ai/dsh-superagent-prototype」 |
| 开源协议 | MIT |

> 勘误：任务书「2025 年前后」应为 2026-10-31；「论文（arXiv）」应为「设计长文 + GitHub 仓库」。二者都已在本文修正。

### 1.2 记忆与人格设计要点（提炼自公开设计文 + 媒体报道）

| 主题 | 设计 | 证据 |
|---|---|---|
| 架构 | 分层：Router（统筹，无 Bash、不亲自动手）+ Worker（独立执行会话，最多可配并发上限）。用户只与 Router 沟通 | <https://github.com/deepseek-ai/dsh-superagent-prototype>；sysnote「a Router with no Bash, and a single-session agent that never delegated」 |
| 上下文管理 | **Inline & Spill**：把上下文窗口当缓存——近期高概率用到的信息 inline 常驻，超预算的信息留在窗口外、只保留引用，模型按需读取 | 设计文「Inline & Spill」章节 |
| 历史关联召回 | **Chain of Recall**：Trigger/Thread/Worker 各编**稳定 ID**；上下文只存 ID + 简短摘要 + 邻近消息；沿 ID 链遍历召回过去事实 | 设计文「Chain of Recall」章节 |
| 任务持久化 | Ticket/Session 持久化；事件驱动；异步 ReAct；Thread 订阅 | 媒体报道（网易智能、今日头条转述） |
| 长期记忆 | **明确列为未来方向/开放问题**：跨任务长程记忆、独立的「记忆提取→更新→遗忘→检索」未在原型实现 | 设计文末尾「Future Directions / Open Problems」 |
| 角色设定 | 无独立人格文件概念（纯 coding agent），行为约束靠 system prompt / 规则（如「静默复现并修复」只在确认问题且修法简单时才交付） | 媒体报道「静默复现并修复」案例 |
| 工具使用 | 连接 GitHub 与飞书，在授权范围内接需求、建工单、派执行 Agent、回 PR | <https://github.com/deepseek-ai/dsh-superagent-prototype> |
| 量化 | 内部案例：同批任务 p95 完成 15.7 分钟 vs 单会话 29.5 分钟 | analyticsindiamag 转述 |

### 1.3 与我方逐项对照表

| Super-agent 设计 | personal-core 现状 | 有/无/半 |
|---|---|---|
| 短期记忆（会话内上下文） | DSH 会话本身提供（宿主能力，非插件）；personal-core 不做 | 有（宿主侧） |
| 长期记忆（跨会话持久） | `lib/memory.js` JSONL 持久 + `boot()` 注入 | **有**（比论文原型强） |
| 记忆写回时机 | `assistant_remember` 工具显式写入（confirm 可选）+ `assistant_recall` 检索 | 有（显式、非自动反思） |
| 反思/自动提取 | **无**——不自动从会话提炼记忆，需人工/模型显式调工具 | 无 |
| 检索方式 | `recall()` = token 重叠余弦 × 状态权重 × 30 天半衰 | 半（关键词级，无向量） |
| 关联召回（Chain of Recall） | 无稳定 ID 跨条目关联；memory 条目仅 id/scope/kind/text 四元组 | 无 |
| 角色设定 | `persona.js` 三文件 SOUL/IDENTITY/RELATIONSHIP + 默认常量 | 有（比论文更完整） |
| 工具使用 | memory/remember/recall + brief + projects 工具 | 有 |

**结论**：Super-agent 论文对我方的主要价值是**方向性参考**（记忆生命周期、关联召回、检索升级），而非迁移来源。我方在「持久记忆 + 人格三文件」上已领先其原型。

---

## 2. 事实卡 B：OpenClaw

### 2.1 本机 vs LAN 实例盘点（两条来源）

**来源① 本机残留**（`C:\Users\sir_c\.openclaw\`，已只读枚举）：

| 项 | 类型 | 内容（脱敏） |
|---|---|---|
| `browser\` | 目录 | Chromium/Edge user-data 配置（大量 SQLite/leveldb 噪声，与记忆/人格无关） |
| `exec-approvals.json` | 文件 | 含 socket path 与 token（**密钥，不落本文**） |
| `node.json` | 文件 | nodeId `cb36091a-…`、displayName `"Laptop-Zhou"`、gateway `ai.todesk.com:443` |

**结论：本机残留是「仅节点」最小安装——无 `workspace/`、`memory/`、`skills/`、`sessions/`、`openclaw.json`，无可迁移的记忆/人格内容。**

**来源② LAN 实例**（未取样，按上游结构推演）：

- 真实 OpenClaw 实例在局域网节点 **dsh-c = 192.168.3.21**，以 `openclaw acp --session agent:main:main` 作为外部子代理接入（lead 侦察，2026-12-09）。
- 本机 `C:\Users\sir_c\.dsh\profiles\desktop\cordis.patch.yml` 与 `C:\Users\sir_c\.dsh\*.yml` 中**均无 openclaw/acp provider 配置**（grep `openclaw|"acp"|agent:main` 零命中；`dsh-c` 命中的是 `dsh-client-*` 插件名的假阳性）。⇒ 远端地址与会话标识只在 LAN 节点侧，本机无缓存。
- 会话标识 `agent:main:main` 与上游 `src/acp/session-mapper.ts`、`session-new-ordering.ts` 对应（ACP 协议，agent/workspace/session 三段寻址）。
- 因本机不可达远端（也不应登录/改远端），**LAN 实例的记忆/人格内容未取样**，本文 2.2–2.6 按上游仓库 + 工程参考文档推演。

**上游仓库确认**（GitHub API 只读，2026-12-09）：`openclaw/openclaw`（MIT，395,892 stars，default_branch=main，desc「The AI that really does things. Any OS. Any Platform. The lobster way. 🦞」）。关键目录：`src/memory/root-memory-files.ts`（根记忆文件逻辑）、`src/acp/`（ACP 客户端/服务端/会话映射）、`src/bootstrap/`、`extensions/memory-core`（默认记忆插件）、`extensions/active-memory`、`extensions/memory-lancedb`、`extensions/memory-wiki`、`extensions/migrate-claude`、`extensions/migrate-hermes`、`skills/`（50+ 内置 skill）。

### 2.2 记忆体系（文件布局 / 写入时机 / 检索 / 配置）

**核心哲学**：「files are the source of truth; the model only remembers what gets written to disk.」（参考文档 §10）。

**文件布局**（工作区 `~/.openclaw/workspace/`）：

| 文件 | 作用 | 加载时机 |
|---|---|---|
| `MEMORY.md` | 精选长期记忆（决策/偏好/项目摘要/教训） | 仅主会话，每会话注入 |
| `memory/YYYY-MM-DD.md` | 每日追加日志（当日+昨日自动加载） | 会话开始读今天+昨天 |
| `memory/archive/` | 30 天以上的旧日志归档 | 按需 `memory_search` |

**8 个自动加载文件**（约束：只有这 8 个文件名会被注入上下文，其他文件模型看不见）：`SOUL.md`、`AGENTS.md`、`USER.md`、`TOOLS.md`、`IDENTITY.md`、`HEARTBEAT.md`、`BOOTSTRAP.md`、`MEMORY.md`。

**记忆写入时机**：
- 显式：「remember this」→ 立即写（AGENTS.md 记忆规则）。
- 半自动：**memory flush**——compaction 前静默跑一轮 agent 让模型把「durable memories」落盘到 `memory/YYYY-MM-DD.md`（`memoryFlush.enabled` 默认 true，`softThresholdTokens: 4000`）。
- 生命周期：热（≤7 天 in-context）→ 温（7–90 天摘要化+索引）→ 冷（90+ 天压缩+PII 掩码，`src/evolve/memory/lifecycle.ts`）。

**检索方式**：
- 工具 `memory_search`（混合 70% 向量 / 30% BM25）+ `memory_get`（按文件+行区间读）。
- 索引：SQLite + `sqlite-vec`；chunk ~400 token / 80 token overlap；provider 自动检测（voyage 推荐，另有 openai/gemini/mistral/ollama/本地 GGUF）；文件监听 1.5s debounce 自动重建。
- 会话转录也可入库检索（delta 阈值触发后台 sync）。

**配置项**（`openclaw.json` → `agents.defaults.memorySearch`）：`enabled / provider / model / sources:["memory","sessions"] / indexMode:"hot" / minScore:0.3 / maxResults:20 / candidateMultiplier:3 / extraPaths / fallback / remote`；`compaction` 段：`reserveTokensFloor / mode(archive|summary) / memoryFlush.*`；截断：`bootstrapMaxChars:20000`（单文件）、`bootstrapTotalMaxChars:150000`（聚合，≈50K tokens）。

### 2.3 人格体系

| 文件 | 职责 | 关键约束 |
|---|---|---|
| `SOUL.md` | **人格/语气/价值观/硬边界**（「who you are」） | 推荐 50–150 行；`chmod 444` 防自我改写（ClawHavoc 攻击曾用 base64+零宽字符注入）；git 版本追踪 |
| `IDENTITY.md` | 名字/emoji/头像/氛围（元数据） | 与 SOUL 同设只读 |
| `USER.md` | 用户画像/称呼/时区/偏好（「who you're helping」） | 仅主会话，非群聊；无大小限制、每会话可靠加载 |
| `AGENTS.md` | 操作规程/记忆规则/安全门/工作流（「what you do and how」） | 放稳定规则，不放临时任务 |
| `TOOLS.md` | 环境特定工具说明（SSH 主机、TTS 音色等） | 只建议不授权 |

**SOUL vs IDENTITY 区分**：「Soul is what the model embodies. Identity is what users see.」——内部行为与外部呈现可分离（正式精确的 soul + 俏皮昵称）。

**人格与 skills 关系**：skills 是「能力层」（教 agent 何时/如何用工具），人格是「身份层」（教 agent 是谁/怎么说话）——二者解耦。skill 注入系统提示词的位置在 Identity 段与 Tools 段之间；skill 不授予工具权限（权限在 `tools.allow/deny`）。

**身份漂移治理**：OpenClaw 把身份文件当不透明 markdown 读，永不改它们；漂移四型=膨胀（超 20K 静默截断）/陈旧/矛盾/范围蔓延，治理交给外部（ClawHQ/版本管理）。

### 2.4 多会话共享方式

- 单 Gateway 进程 + 多 agent（`agents.list[]`），每个 agent 独立 workspace（独立 SOUL/USER/MEMORY），可共享 AGENTS.md。
- 会话寻址三段式（`agent:main:main`，ACP `session-mapper.ts`）；会话转录 `~/.openclaw/sessions/*.jsonl`。
- 跨会话记忆共享 = 通过 `memory_search` 检索共享的 `MEMORY.md`/`memory/`/`extraPaths`（如 `/srv/shared-notes/`）。
- `session.dmScope`（main/per-peer/per-channel-peer）控制会话粒度；`reset` 模式（daily/idle/manual）。

### 2.5 我方差距清单（OpenClaw 有、personal-core 无/弱）

| 能力 | OpenClaw | personal-core | 差距 |
|---|---|---|---|
| 语义检索 | 向量 70% + BM25 30% | token 重叠余弦 | **弱**（缺向量/BM25，无语义近似） |
| 每日日志分层 | memory/YYYY-MM-DD.md + archive | 单一 memory.jsonl | **无**（无时间分层） |
| 记忆生命周期 | 热/温/冷 + PII 掩码 | 无归档/摘要 | **无** |
| 自动写回 | memory flush（compaction 前） | 仅显式工具 | **半**（缺自动反思） |
| 检索阈值/去重 | minScore 0.3 / candidateMultiplier | recall 无阈值、remember 全等去重 | 半 |
| 会话转录检索 | 可入库检索 | 无 | **无** |
| 人格写保护 | chmod 444 + git | ensurePersonaFiles 仅缺省写一次，无防改写 | **半**（会被覆盖/无只读） |
| 用户画像独立文件 | USER.md | 混入 RELATIONSHIP.md | 半 |

---

## 3. 三方对比矩阵

### 3.1 矩阵表

| 维度 | DeepSeek Super-agent | OpenClaw | personal-core（我方） |
|---|---|---|---|
| 存储形态 | 上下文 + Ticket/Session（原型无独立记忆库） | 文件（8 文件 + memory/*.md）+ SQLite sqlite-vec 索引 | 文件（3 人格 md + projects.json + memory.jsonl） |
| 写入策略 | 显式 + 静默复现规则 | 显式 + memory flush（半自动）+ 生命周期 | 显式工具（remember），confirm 可选 |
| 检索/注入 | Inline & Spill + Chain of Recall（ID 遍历） | boot 注入今日+昨日日志 + memory_search 向量/BM25 | boot 注入 verified 条目 + recall token 余弦 |
| 人格与记忆耦合 | 无独立人格文件 | **解耦**：SOUL/IDENTITY（人格）∥ MEMORY/memory/（记忆） | 半耦合：SOUL/IDENTITY/RELATIONSHIP + boot 记忆块 |
| 跨会话共享 | 线程订阅 | 多 agent 独立 workspace + 共享 AGENTS/memory_search | 单插件全局 personalCoreDir + scope(user/project) |
| 可迁移性 | 低（无标准格式） | 高（纯 markdown + JSON，自述型） | 高（JSONL + markdown，结构化） |
| 安全边界 | system prompt 约束 | chmod 444 人格只读 + 群聊不注入 MEMORY/USER + 密钥不入 workspace | identity_scope(assistant/all) + fs_guard_writes；**缺人格只读** |

### 3.2 结论：我方最该补的 3–5 件事

1. **检索升级（最高优先）**：recall 从「token 重叠余弦」升级为「向量 + 关键词混合」，可选本地嵌入（避免外网密钥）；参照 OpenClaw `extensions/memory-core` 的 SQLite + sqlite-vec 与 minScore/候选放大参数。
2. **记忆生命周期/分层**：memory.jsonl 增加每日日志（或 `memory/YYYY-MM-DD` 分层）+ 归档 + 摘要压缩，防单文件无限膨胀（OpenClaw 实测 ~120KB/天，3 天 360KB）。
3. **人格写保护 + 版本治理**：SOUL/IDENTITY/RELATIONSHIP 三文件设只读（或 ensure 后 hash 校验防漂移），并建议 git 追踪，防身份漂移/注入（ClawHavoc 教训）。
4. **记忆自动反思（可选，半自动）**：在会话收尾/compaction 前触达一次「值得记住的写入 memory」的提示（对齐 OpenClaw memory flush），把显式工具变半自动。
5. **会话转录检索（可选，低优先）**：把 DSH 会话转录纳入可检索范围（对齐 OpenClaw `sources:["memory","sessions"]`）。

---

## 4. 迁移预计划（OpenClaw → personal-core）

> 前提：本机残留无内容可迁；**LAN 实例未取样**。以下步骤默认面向「拿到 LAN 实例工作区快照后」执行；第 0 步是把快照合法取得。

### 4.0 Step 0 — 盘点与取证（先决）

- **产物**：`plugin-personal-core/docs/briefs/p4-memory-inventory.md`（盘点快照：文件树 + 每个 SOUL/MEMORY/memory 文件的字符数/首末行/哈希，**脱敏**）。
- **验收**：文件树与「8 文件 + memory/」结构对得上；不含 token/密钥；标注「未取样」项清单。
- **不做**：不登录/不写远端；只读快照。

### 4.1 字段映射表（核心产物）

| OpenClaw 源 | 内容 | personal-core 目标 | 处理规则 |
|---|---|---|---|
| `SOUL.md` | 人格/语气/价值观/硬边界 | `persona/SOUL.md` | 合并到现有默认 SOUL（冲突处保留我方「不谄媚/不虚构」底线，见风险 R4） |
| `IDENTITY.md` | 名字/emoji/头像 | `persona/IDENTITY.md` | 覆盖性合并（我方无头像字段→暂存或入 RELATIONSHIP） |
| `USER.md` | 用户画像/称呼/偏好 | `persona/RELATIONSHIP.md`（称呼/关系）+ `memory.jsonl`（kind=preference, scope=user） | 拆两条：关系性→RELATIONSHIP，偏好→JSONL |
| `MEMORY.md` | 精选长期记忆（自由文本） | `memory.jsonl` 多条 | **需切分**：按句/段切为 fact/preference/decision/stance，scope=user（或绑定 project） |
| `memory/YYYY-MM-DD.md` | 每日日志 | 暂不导入（见 4.5 不做） | 仅提炼其中「durable」条目进 JSONL，日志本体不进 |
| `AGENTS.md` | 操作规程 | 不迁移（DSH 工作区已有 AGENTS.md） | 仅抽「记忆规则/称呼偏好」可提炼项 |
| `openclaw.json` 的 `memorySearch` 参数 | minScore/maxResults 等 | 映射为 personal-core 配置（见 §5） | 仅取数值，不取密钥/provider token |

### 4.2 Step 1 — 清洗与去重

- **产物**：`p4-memory-clean.jsonl`（切分+去重后的候选条目，带 source 溯源字段 `source="openclaw:MEMORY.md:L12"`）。
- **清洗**：删除空行/纯标题/敏感行（token、手机号、密钥）；URL/路径原样保留。
- **去重**：按「scope + text 全等」去重（对齐我方 `remember()` 的 dedup 语义）；近似重复（改标点/空格）用归一化后比对。
- **验收**：无密钥、无空条目、去重后条目数 ≤ 源条目数；每条有 source 溯源。

### 4.3 Step 2 — 分批导入

- **产物**：`p4-memory-import.log`（逐条 import 结果：id / kind / scope / status）。
- **方式**：先 dry-run（写日志不落 JSONL）→ 小批（≤50 条/批）→ 全量；每条走 `remember()` 或直接 append JSONL（保持字段契约：id/scope/kind/status/source/created_at）。
- **验收**：`memory.jsonl` 行数增量 = 预期；`assistant_recall` 抽 3 个关键词能召回对应条目；`stats()` 计数一致。

### 4.4 Step 3 — 校验

- **产物**：`p4-memory-verify.md`（校验报告：抽查表 + 差异）。
- **口径**：抽 10 条源文本 → 在 personal-core 用 `assistant_recall` 召回 → 比对语义一致性；boot 注入后 `buildMemoryBlock()` 不超 `memory_boot_chars`（默认 2000）。
- **验收**：召回命中率 ≥ 约定阈值；无编码乱码（UTF-8）；boot 块长度合规。

### 4.5 Step 4 — 回滚

- **产物**：导入前备份 `memory.jsonl.bak-<ts>`、`persona/*.bak-<ts>`。
- **口径**：`atomicWriteJson` 已保证写不坏；回滚 = 用 .bak 覆盖 + 重启插件重新 ensurePersonaFiles。
- **验收**：回滚后 `stats()` 回到导入前基线。

### 4.6 风险表

| # | 风险 | 等级 | 缓解 |
|---|---|---|---|
| R1 | **密钥泄漏**（openclaw.json / .env / exec-approvals.json 含 token） | 高 | 盘点与导入全程脱敏；源文件里的密钥行直接剔除，不进任何产物 |
| R2 | 路径差异（`~/.openclaw` vs `DSH_HOME/personal-core`；Win 反斜杠 vs 正斜杠） | 中 | 统一 `path.join`/`canonical()`；Windows 大小写用 `canonical()` 小写 |
| R3 | 编码（OpenClaw 文件可能非 UTF-8 / 含零宽字符） | 中 | 导入前统一转 UTF-8 + 剔除零宽/不可见字符（防 ClawHavoc 式隐藏注入） |
| R4 | **人格冲突**（OpenClaw SOUL 与我方「不谄媚/不虚构/用户是决策者」底线冲突） | 中 | 合并时我方底线为硬约束，OpenClaw 表述仅作「参考语气」；冲突段进审查清单，不静默覆盖 |
| R5 | **身份漂移**（迁移后 commander 言行偏离既有设定） | 中 | 三文件只读/哈希校验（见 §5）；导入后抽 3 轮对话对比人设稳定性 |
| R6 | 记忆语义损失（自由文本 MEMORY.md → 结构化 JSONL 切分不当） | 中 | 切分保原文，kind 标注保守（默认 fact）；不强行聚合 |
| R7 | 远端不可达导致「未取样」盲区 | 高 | 报告明确标注「未取样」，计划对 LAN 实例留待后续取证，不臆测 |

### 4.7 不做的事

- **不迁移**：`memory/YYYY-MM-DD.md` 每日日志本体（个人-core 无时间分层，见 §5 先补能力再谈）；`TOOLS.md`（环境特定，与本机无关）；`openclaw.json` 的渠道/沙箱/模型配置（不属于记忆/人格域）；skills 目录（能力层非身份层）。
- **不登录/不改远端** LAN 实例。
- **不自动覆盖** 现有 personal-core 人格三文件——仅合并，且我方底线为硬约束。

---

## 5. personal-core 需新增项（只设计，不实现）

> 仅在「迁移需改动 personal-core」前提下列出，均为设计建议。

### 5.1 新增字段（memory 条目契约扩展）

- `memory.jsonl` 条目新增：`source`（溯源，如 `"openclaw:MEMORY.md:L12"`）、`content_hash`（去重/漂移校验）、`tags[]`（可选，对齐检索升级）、`expires_at`（可选，生命周期）。
- `config-schema.js` 新增：`memory_search_threshold`（默认 0.3，对齐 OpenClaw minScore）、`memory_search_max_results`（默认 20）、`memory_archive_days`（默认 30，对齐 OpenClaw archive 阈值）、`persona_readonly`（默认 false）。

### 5.2 新增工具（design only）

- `assistant_memory_search`：把现有 `assistant_recall` 升级为「向量 + 关键词混合」，返回带 score 的结果（对齐 OpenClaw `memory_search` 的 70/30 混合与 minScore/maxResults）。
- `assistant_memory_archive`：每日日志 → 归档 → 摘要的生命周期工具（对齐 OpenClaw hot/warm/cold）。
- `assistant_persona_status`：返回三文件 hash + 是否被外部改写的只读诊断（对齐 `/context list` 的「truncated/missing」提示）。

### 5.3 新增配置

- `identity_scope` 已存在，可补 `memory_boot_scope`（控制 boot 注入是否含 project 条目，防跨项目泄漏）。
- 人格文件只读开关 `persona_readonly`（true 时 ensurePersonaFiles 只读不写、写回前校验 hash）。

---

## 6. 证据索引

- 我方实现：`plugin-personal-core/lib/memory.js`、`lib/persona.js`、`lib/projects.js`、`lib/paths.js`、`lib/config-schema.js`、`lib/tools/memory.js`、`lib/tools/brief.js`（路径+行号见各文件，本会话已全文读）。
- Super-agent：<https://github.com/deepseek-ai/dsh-superagent-prototype>；sysnote <https://sysnote.net/news/deepseek-harness-super-agent-design-router-workers>；analyticsindiamag <https://analyticsindiamag.com/ai-news/deepseek-proposes-super-agent-architecture-to-automate-ai-coding-workflows>；AmphionLive 参考文献（arXiv 2612.13684v1 §References）。
- OpenClaw 参考文档：`OPENCLAW-REFERENCE.md`（Simon Plant/ClawHQ 仓库 `docs/OPENCLAW-REFERENCE.md`，2026-04-14，min v2026.4.12；已抓取至 `%TEMP%\openclaw-reference.md`，114KB）。
- OpenClaw 上游：<https://github.com/openclaw/openclaw>（MIT，default_branch=main）；目录 `src/memory/`、`src/acp/`、`src/bootstrap/`、`extensions/memory-core|active-memory|memory-lancedb|memory-wiki|migrate-claude|migrate-hermes`、`skills/`（GitHub API 只读枚举，2026-12-09）。
- 本机实例：`C:\Users\sir_c\.openclaw\`（browser/ + exec-approvals.json + node.json）；LAN 实例 dsh-c = 192.168.3.21（lead 侦察，`openclaw acp --session agent:main:main`）。
