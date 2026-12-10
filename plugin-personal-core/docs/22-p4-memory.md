# 22 · P4-F 记忆与人格强化 + OpenClaw 迁移设计

> 版本：`0.8.0-p4.1`（P4-F 本地补强阶段）　依赖：`docs/17-p4-plan.md` §6 P4-F、`docs/briefs/p4-memory.md`
> 本阶段范围：**只做本机可做的三件补强 + 迁移设计**。真实 OpenClaw 实例在 LAN `192.168.3.21`（dsh-c），
> 本机 `C:\Users\sir_c\.openclaw\` 仅残留、无文件通道 → **本阶段不取样、不访问 LAN、不执行盘点脚本**，
> 远端取证按 D3 裁决在拿到授权后单独进行（Step 0）。

---

## 1. 交付物与状态

| # | 交付物 | 状态 | 证据 |
|---|---|---|---|
| 1 | `lib/memory.js` 检索升级 / 每日日志 / 容量治理 | 已实现 | `lib/memory.js`（`hashVector`、`dailyLog`、`promoteDaily`、`compact`） |
| 2 | `lib/persona.js` 只读保护 + hash/verify/diff | 已实现 | `lib/persona.js`（`setPersonaReadonly`、`personaHash`、`verifyPersona`、`personaDiff`） |
| 3 | `selfcheck/memory-v2.test.mjs` | 20 例全绿 | 本文件 §6 |
| 4 | Step 0 盘点脚本（只交付，不执行） | 已交付 | `devtools/inventory-openclaw.mjs` |
| 5 | 既有 `selfcheck/memory.test.mjs`、`persona.test.mjs` | 全绿（persona 加一行解锁，断言不变） | 97 → 117 例 |

本阶段**未做**：LAN 取样、真实 OpenClaw 内容导入、`index.js`/`config-schema.js`/`cordis.patch.yml`/`lib/tools/*` 改动
（按任务书禁止改；需要 lead 接线，见 §7）。

---

## 2. OpenClaw 体系回顾（迁移源）

OpenClaw 的记忆与人格是**文件驱动 + 一个检索索引**：

| 层 | 源文件/组件 | 运行期语义 |
|---|---|---|
| 人格 | `SOUL.md` | 人格/语气/价值观/硬边界；主/副会话都注入；建议 50–150 行；chmod 444 防漂移 |
| 人格 | `IDENTITY.md` | 名字/emoji/头像（用户可见身份）；chmod 444 |
| 用户画像 | `USER.md` | 用户称呼/时区/偏好/背景 |
| 长期记忆 | `MEMORY.md` | 精选长期记忆；**仅主会话**每会话注入（控制 token） |
| 每日记忆 | `memory/YYYY-MM-DD.md` | 追加式日记；会话开始读今天+昨天；实测约 120KB/天 |
| 冷存储 | `memory/archive/` | 30 天以上日记归档 |
| 检索 | `memory_search` | SQLite + sqlite-vec；**70% 向量 + 30% BM25**；chunk ~400 token / 80 overlap；minScore 0.3；maxResults 20；candidateMultiplier 3 |
| 配置 | `openclaw.json → agents.defaults.memorySearch` | 上述检索参数的持久化位置 |
| 会话文件 | `AGENTS.md`/`TOOLS.md`/`HEARTBEAT.md`/`BOOTSTRAP.md` | 运行指引/工具说明/心跳/引导；**不属于记忆** |

关键设计取舍（`docs/briefs/p4-memory.md` §3.2 结论）：
1. 向量检索不是可选项——关键词精确匹配在「同义改写/跨天复述」上召回不足；
2. 分层（精选 MEMORY.md + 日记 + 归档）解决「上下文预算 vs 记忆体积」；
3. 人格只读 + hash 基线解决「AI 自己重写人格/运行期漂移」。

---

## 3. 字段映射表（OpenClaw → personal-core）

迁移原则：**只迁内容语义，不迁文件布局**；每条落库记忆带 `source` 溯源；人格不整体覆盖，采用合并。

| OpenClaw 源 | 目标落点 | 目标字段/规则 | 说明 |
|---|---|---|---|
| `SOUL.md` | `~/.dsh/personal-core/persona/SOUL.md` | 参与 `personaHash`；只读 444 | **合并**：保留我方「不谄媚/不虚构/先结论」底线（见 §4.3），追加上游独有原则；不整段替换 |
| `IDENTITY.md` | `persona/IDENTITY.md` | 同上 | 上游若含 emoji/头像字段，只保留文本行（emoji 可留，头像路径丢弃） |
| `USER.md` | `persona/RELATIONSHIP.md` + `memory.jsonl` | 关系/协作约定 → RELATIONSHIP.md；离散画像 → `kind=preference`、`scope=user`、`confirm=true` | 去重按「scope+project_id+text 全等」 |
| `MEMORY.md` | `memory.jsonl` | 按 bullet/小节切分；`kind` 映射见 §4.2；`status=verified`（经人工抽检后）或 `candidate`；`source='openclaw:MEMORY.md:L<n>'` | 单条 ≤ 500 字符；超长拆条 |
| `memory/YYYY-MM-DD.md` | 不整体导入 | 仅提炼 durable 条目（复用规则：同一事实 ≥2 次出现）+ `source='openclaw:memory/<date>:L<n>'` | 日记本体由本插件 `dailyLog()` 继续写，历史不搬 |
| `memory/archive/*.md` | 不迁移 | 只人工抽 durable | 体积大、时效低 |
| `openclaw.json` | 本插件 Config（见 §7） | `memorySearch` 只取数值：threshold/maxResults；**不迁渠道配置** | 任何 key/token 一律不迁 |
| sqlite-vec 索引 | 不迁移 | 本插件用字符 3-gram 哈希向量（128 维、零依赖）重建 | 索引是派生数据，不搬 |
| `AGENTS.md`/`TOOLS.md`/`HEARTBEAT.md`/`BOOTSTRAP.md` | 不迁移 | — | 属运行指引，不是用户记忆/人格 |

`kind` 映射（源条目的语义 → 我方四值闭集）：

| 源语义线索 | kind |
|---|---|
| 事实陈述（「用户用 Windows」「项目在 D 盘」） | `fact` |
| 「用户偏好/喜欢/不要/习惯」 | `preference` |
| 「已决定/敲定/采用」 | `decision` |
| 「立场/原则/底线」 | `stance` |

`kind` 无法判断时统一 `fact` 并在 `source` 备注 `kind=unknown`，人工抽检时再修正（宁可保守，不臆断）。

### 3.1 数量预算

- 上游 `MEMORY.md` 按 ≤ 500 字符/条切分，目标首批 ≤ 300 条（避免一次把上下文预算吃满）；
- 本插件 `memory.jsonl` 超过 `maxEntries=500` 条触发归档淘汰（见 §5.2），迁移量控制在该水位以下；
- `memory_boot_chars`（默认 2000）是注入上限，迁移后先用 `boot()` 抽读确认不超。

---

## 4. 迁移流程（Step 0–4）

### 4.1 Step 0：只读盘点与取证（D3 授权后执行）

**前提（缺一不可）**：
1. 用户对 LAN `192.168.3.21`（dsh-c）的只读盘点明确授权（D3）；
2. 能连到目标机的文件通道——二选一：
   - 目标机可提供 **JSON 清单接口**（`--url` 模式，需 `--allow-network`）；
   - 或先把 `~/.openclaw/` 目录**拷贝到本机临时目录**（`--base` 模式，最稳，不依赖远端服务）；
3. 执行人知晓该脚本**只读**：不登录、不写远端、不导出正文。

脚本：`devtools/inventory-openclaw.mjs`（Node 原生，无依赖）

```powershell
# 模式 A：本机/已拷回的目录
node plugin-personal-core/devtools/inventory-openclaw.mjs `
  --base "C:\temp\openclaw-copy" --out "docs/briefs/p4-memory-inventory.json" --pretty

# 模式 B：远端只读清单接口（未带 --allow-network 会直接拒绝）
node plugin-personal-core/devtools/inventory-openclaw.mjs `
  --url "http://192.168.3.21:<port>" --allow-network --out "docs/briefs/p4-memory-inventory.json"
```

输出（脱敏 JSON，**不含正文**）：
`files[]` 每项 `{path, kind, size, mtime, first_line, lines, entries, headings, sha256, skipped}`；
`openclaw.json` 只给 `keys` 与 `memory_search` 的数值/布尔；
数据库只记大小/哈希不读内容；首行过 `sk-/ghp_/Bearer/api_key=…/长哈希` 脱敏。
`summary` 给 `file_count/total_bytes/daily_files/daily_bytes/by_kind/known_files_present`。

人工整理成 `docs/briefs/p4-memory-inventory.md`：逐文件「字符数/首末行/哈希/条目数」+ 与预期结构（8 文件 + `memory/`）核对 + 无 token 结论。
远端响应契约（供目标机侧准备）：`{ "files": [ { "path", "size", "first_line", "entries", "sha256"? } ] }`，其它形状报 `unsupported_response`，不猜测。

### 4.2 Step 1：清洗与去重（本机，可先空跑）

- 提取：`MEMORY.md` 的 bullet/小节；`USER.md` 的画像行；日记中 durable 条目。
- 清洗：去标题/空行/代码块；去含密钥/路径疑似凭据的行（命中 `key/token/secret/password/密码` 等直接丢弃并计数）；
- 归一：UTF-8、去零宽字符（U+200B–U+200D/U+FEFF）、折叠空白、单条 ≤ 500 字符；
- 去重：`scope + project_id + text` 全等；近似重复（归一后 token Jaccard ≥ 0.9）只留最新一条并记 `merged_from`；
- 产物：`tmp/p4-memory-clean.jsonl`，每行 `{text, kind, scope, project_id, source, confidence}`；
- **不写库**：此步只产出清洗件，人工抽检 10 条。

### 4.3 Step 2：分批导入

1. `dry-run`：逐条 `remember({..., confirm:false})` 到**临时 homeDir**（`os.tmpdir()`），统计条数/去重率/`boot()` 长度；
2. 小批：每批 ≤ 50 条，导入真实库（`status=candidate`；用户确认过的高价值条目再 `confirm:true`）；
3. 全量：重复至完；每批后跑一次 `MemoryStore.stats()` 记录 `total/verified/candidate/bad_lines`；
4. 人格：`SOUL.md`/`IDENTITY.md` **合并**（我方底线在前，上游独有内容逐条追加）→ 解锁写盘 → `writePersonaHash()` 留新基线 → 恢复只读；
5. 关系：`RELATIONSHIP.md` 合并用户画像，`USER.md` 的离散事实进 `memory.jsonl(kind=preference)`。

导入语义边界：
- 迁移条目的 `created_at` 用源文件日期（可追溯），`source` 记 `openclaw:<file>:L<n>`；
- 未经用户确认的条目不进 `boot()`（`boot` 只取 `verified`），避免上游旧结论直接影响每轮注入；
- 迁移完成前**不改** `persona/SOUL.md` 的基线，直到合并审定后一次性 `writePersonaHash()`。

### 4.4 Step 3：校验

- 结构：`memory.jsonl` 行数 = 导入条数 + 既有条数；`bad_lines=0`；
- 检索：抽 10 条迁移条目，用其原文/改写各跑一次 `recall()`，命中且 `why.mode` 合理；
- 注入：`boot(null, 2000)` 长度 ≤ 2000 且以中文可读；`buildIdentityBlock` 三段齐全；
- 人格：`verifyPersona()` → `ok=true`、`drift=false`；三文件只读位为真；
- 编码：无 U+FFFD、无零宽字符（脚本抽检）；
- 产物：`docs/briefs/p4-memory-verify.md`（逐项 PASS/FAIL + 证据路径）。

### 4.5 Step 4：回滚

导入前必须留三份备份（同目录、带时间戳）：
1. `~/.dsh/personal-core/memory.jsonl.bak-<ts>`；
2. `~/.dsh/personal-core/persona/*.bak-<ts>`（三文件逐份）；
3. `~/.dsh/personal-core/persona/hash.json.bak-<ts>`。

回滚操作：停用导入 → 还原上述文件 → `setPersonaReadonly(home,false)` 解锁 → 覆盖 → 恢复只读 → `verifyPersona()` 确认 `ok=true`。

### 4.6 冲突与裁决

| 冲突 | 处理 |
|---|---|
| 上游 SOUL 与我方「不谄媚/不虚构」冲突 | 我方底线优先（`persona.js` 内置默认与 §4.3 合并顺序），冲突条目单独列给用户裁决 |
| 上游 IDENTITY 名字与「参谋长」冲突 | 名字以用户裁决为准；默认保留「参谋长」作为角色名，上游名字写入 IDENTITY 首行 |
| 上游 USER 与现有 `RELATIONSHIP.md` 画像冲突 | 以时间较新且经用户确认者为准；不删除冲突项，标 `candidate` 待确认 |
| 同义重复 | 合并保留最新，`source` 记多条来源 |
| 上游含密钥/隐私 | 丢弃并计数（报告里只写「丢弃 N 行敏感内容」，不落原文） |

---

## 5. 本插件 v2 设计要点（已实现）

### 5.1 检索：0.7 向量 + 0.3 关键词

- 向量：`hashVector(text)` = 字符级 3-gram（中文/英文/数字统一归一）→ FNV-1a 带符号散列到 128 维 → L2 归一；
  余弦纯 JS；相同文本余弦 = 1；不同语种/撞桶由「至少共享 1 个字符」+ `VECTOR_MATCH_GATE=0.3` 双重门控。
- 关键词：ASCII 词 + 中文 bigram，`overlap / sqrt(|q|×|d|)`（沿用旧式）。
- 混合：`0.7×vector + 0.3×keyword`，再乘 `status` 权重（verified 1.0 / candidate 0.6）与 30 天半衰；
  返回 `{entry, score, why:{mode, vector, keyword, hybrid, status_weight, decay}}`。
- 兼容：`mode:'keyword'` 退回旧行为；旧调用方（`lib/tools/memory.js`）只读 `row.entry`，新增字段不影响。
- 与上游差异（记录在案）：上游用 sqlite-vec 真向量 + BM25；本插件是**近似**（哈希向量 + bigram），
  换来零依赖、零索引、可解释；语义能力弱于真 embedding，因此保留 0.3 关键词权重兜底。

### 5.2 生命周期：日记 → 候选

- `dailyLog(date, entry, {maxBytes})` → `memory/daily/YYYY-MM-DD.md`，append、单行化、单日默认 ≤64KB（超限不写并 `capped:true`，不截断旧内容）；
- `promoteDaily({days:7, minCount:2})`：近 7 天出现 ≥2 次的归一文本 → `remember(confirm:false, source:'daily-promote')`，
  即**候选**（不进 `boot()`，等用户确认）；已存在同文条目只报 `duplicate`，不重复写。

### 5.3 容量治理：只搬不删

- `memory.jsonl` 超过 `maxEntries`（默认 500）→ 保留分 = 状态权重 × 90 天半衰（`last_used_at` 优先）；
- 最低的溢出条目追加到 `memory-archive.jsonl`（保留原 id/正文/时间戳），再从主库原子重写移除；
- `touch(ids)` 更新 `last_used_at`（`recall({markUsed:true})` 可选调用）；`compact()` 可手动触发并返回 `evicted/archived/remaining`；
- 归档永不自动清理（后续若要按 `memory_archive_days` 清理，需用户确认，见 §7 配置项）。

### 5.4 人格只读 + 基线

- `ensurePersonaFiles(home, pluginDir, {readonly=true})`：缺则建 → `chmod 0o444`（Windows 下 Node 会映射为只读属性；仍可写再降级 `attrib +R`；失败只记录 `degraded:true`，不抛）→ 首次生成时 `writePersonaHash(note:'bootstrap')`；
- `personaHash(home)`：三文件 sha256 + 外层聚合 hash + 每文件 `present/hash/bytes/chars/first_line/first_body_line/readonly`；
- `verifyPersona(home)`：与 `persona/hash.json` 比对 → `{ok, drift, baseline_missing, changed_files, warnings}`；
  **既有安装升级后没有基线** → 报 `baseline_missing`，需用户显式确认一次（不自动把运行时改动静默成新基线）；
- `personaDiff(home)`：相对上次快照的 `added/removed/modified` 摘要（含 `delta_chars` 与首行对比），供提醒；
- 消费方（P4 修复已接线）：`assistant_remember` 成功后写当日 daily；插件启动 `promoteDaily({days:7,minCount:2})`；启动 `verifyPersona` 漂移向日志 warn；`assistant_brief` 输出「人设文件：正常 / 已改动（N 处）」一行（只读，不重写、不阻断）。`personaDiff` 仅用于启动告警的摘要，不单独出工具。

---

## 6. 测试覆盖（`selfcheck/memory-v2.test.mjs`，20 例）

| 组 | 覆盖 |
|---|---|
| 向量 | 维度/同文余弦=1/无关文本低分/标点归一等价 |
| 混合分 | 0.7/0.3 常量、clamp、keywordScore 边界 |
| 检索 | 纯关键词召回不到的同义句（hybrid 命中、排序）、`mode:'keyword'` 退回、项目过滤、`why` 形状、中文查询、零共享字符不误召回、`markUsed` |
| 日记 | append 格式/单行化/非法 kind 回落、单日上限不写不改、空内容报错 |
| 升级 | 7 天 ≥2 次→候选（不自动确认、`source`、幂等）、空库/单次不产候选、损坏行跳过 |
| 淘汰 | 超容量按权重淘汰到归档、归档不真删、重载守容量、`retentionScore`、`touch`、未超容量跳过 |
| 人格 | 默认只读/解锁、hash 稳定与内容变化、verify 通过/漂移/确认恢复、diff 形状（modified/removed）、hash.json 损坏降级 |
| 降级 | 空库全路径、memory.jsonl 坏行不阻断 |

命令：`node --test selfcheck/*.test.mjs`（117 例全绿）；`node --test selfcheck/memory-v2.test.mjs`（20 例）。

---

## 7. 接线状态与剩余项（P4 修复后）

| # | 接线点 | 建议 |
|---|---|---|
| 1 | `lib/tools/memory.js` | 可选：检索结果带 `score` 已就绪，工具返回可加 `why`；新增 `assistant_memory_daily`/`assistant_memory_promote` 工具入口（当前只有库能力） |
| 2 | 系统提示 / 工具 | 已接线：启动 `verifyPersona` 漂移 warn + `assistant_brief` 输出「人设文件」行（§5.4）；独立只读 `assistant_persona_status` 工具仍为可选 |
| 3 | Config 键 | `persona_readonly`（默认 true，锁死需人工解锁）；`memory_max_entries`（500）；`daily_log_max_bytes`（65536）；`memory_search_threshold`（0.3，注入 `MemoryStore` options）；`memory_search_max_results`（20） |
| 4 | `index.js` | `new MemoryStore(homeDir, ctx, {maxEntries: config.memory_max_entries})`（当前构造只传两个参，走默认 500） |
| 5 | 既有安装升级 | 需一次性确认人格基线（`writePersonaHash`），否则 `verifyPersona` 恒 `baseline_missing` |

---

## 8. 风险与未验证项

| 风险 | 等级 | 处置 |
|---|---|---|
| 身份漂移（AI 改写 SOUL/IDENTITY） | 中 | 只读 444 + hash 基线 + diff 提醒；**已接线**：启动 `verifyPersona` warn + `assistant_brief` 人设行（§7-2） |
| 隐私泄漏（迁移内容含密钥/客户信息） | 高 | Step 0 脚本脱敏、Step 1 敏感行丢弃、导入条目 `candidate` 不自动注入 |
| 体积膨胀（日记 120KB/天、MEMORY 无界） | 中 | 日记单日 64KB 上限、主库 500 条淘汰归档、`boot` 2000 字符上限 |
| 哈希向量语义弱于真 embedding | 中 | 保留 0.3 关键词权重、`mode:'keyword'` 对照、门控阈值；后续可换 embedding 后端（接口已留 `vectorGate`） |
| 远端不可达 / 无 JSON 清单接口 | 高 | Step 0 提供 `--base` 拷贝模式；远端契约在报告里写清，**未实测** |
| Windows chmod 语义与 POSIX 不完全一致 | 低 | `chmod`→`attrib +R` 降级 + `degraded` 标记；本机自测覆盖默认只读/解锁 |

**未验证（本阶段明确不做）**：
1. `devtools/inventory-openclaw.mjs` 未对真实/拷贝的 OpenClaw 目录执行（按任务书「只交付」），仅 `node --check`；输出 schema 待首次取证时校对；
2. `--url` 远端接口契约是设计稿，目标机侧实现未知；
3. 未在已装插件的真实 `~/.dsh` 上运行迁移/导入（不装插件不重启约束）；
4. 向量阈值 0.3 仅由自测与人工构造样本校准，未在真实记忆分布上评估；
5. `persona_readonly=false` 的配置化未接线（当前代码默认只读，需要时用 `setPersonaReadonly(home,false)` 或后续配置键）。
