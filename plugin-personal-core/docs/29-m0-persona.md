# P7.6 · M0 人设与记忆移植（OpenClaw → 参谋长）

> 2026-12-11。用户指令：把 OpenClaw 主机（192.168.3.26，M1 环境）里 **M0 的全套设定文件和记忆**复制过来，作为参谋长的人设；先了解 OpenClaw 设定体系。

## 1. OpenClaw 设定体系（实测）

工作区 = `~/.openclaw/workspace-<agent>`（M0 为 `workspace-m0`）。会话启动时由 bootstrap 注入：

| 文件 | 作用 |
|---|---|
| `AGENTS.md` | 操作规则（开场、记忆、安全、群聊、心跳） |
| `SOUL.md` | 人格 / 语气 / 边界 |
| `USER.md` | 用户是谁 |
| `IDENTITY.md` | 名字 / vibe / emoji |
| `TOOLS.md` | 本地工具笔记 |
| `HEARTBEAT.md` | 主动巡检清单 |
| `MEMORY.md` | 精选长期记忆（仅主会话） |
| `memory/YYYY-MM-DD.md` | 当日 + 昨日原始日志 |

截断参数 `bootstrapMaxChars=12000` / `bootstrapTotalMaxChars=60000`；memory-core 另建 sqlite 块索引（M0：files 136 / chunks 611 / FTS5）；心跳由 HEARTBEAT 轮询驱动，cron 用于精确定时。

## 2. 映射到 DSH

| OpenClaw | DSH personal-core |
|---|---|
| SOUL.md | `persona/SOUL.md`（已注入 `## 立场与风格`） |
| IDENTITY.md | `persona/IDENTITY.md`（已注入 `## 身份`） |
| USER.md | `persona/RELATIONSHIP.md`（已注入 `## 与用户的关系`） |
| AGENTS + TOOLS + HEARTBEAT | `persona/OPERATING.md`（新增 `personal_core_operating`，order 8960，注入 `## 工作规则`） |
| MEMORY.md + memory/ | `assistant_remember` 记忆库（155 条：18 既有 + 137 条 M0，`source=m0-import:*`） |
| 原文存档 | `persona/m0/`（仓库 + `$DSH_HOME/personal-core/persona/m0/`，145 文件 / 约 634KB，sqlite 未入库） |
| HEARTBEAT 轮询 | `assistant_watch`（默认关闭，opt-in） |

## 3. 落地改动

- `lib/persona.js`：新增 `OPERATING_FILE`、`DEFAULT_OPERATING`、`buildOperatingBlock()`；OPERATING 独立于 `PERSONA_FILES`（不进 hash 基线、不由 ensurePersonaFiles 生成）。
- `index.js`：新增 `SECTION_ORDERS.operating=8960` + `personal_core_operating` variable/section；仅参谋长会话注入。
- `selfcheck/persona.test.mjs`：新增 OPERATING 块测试（非参谋长返回 ''，参谋长包含「工作规则」与正文）。
- `persona/{SOUL,IDENTITY,RELATIONSHIP,OPERATING}.md`：按 M0 原文改编（保留森木叶/小森/引路人/使命/协调者铁律，OpenClaw 专有通道换成 DSH 工具）。
- `tmp/import-m0.mjs`：一次性导入脚本（MEMORY.md 分节 + memory/*.md 全量 → memory.jsonl；去重；原文复制到 live）。
- live：`$DSH_HOME/personal-core/persona/` 四文件 + `m0/` 存档；`hash.json` 以 note `m0-persona-import 2026-12-11` 重建基线。

## 4. 实测证据（参谋长会话 session-44f00fa7…）

- 问「名字/小名/引路人/职务」→ 回答：森木叶（人类之子.M0）🌱 / 小森 / 大成（冬冬，周雨熹）+ @_user_1 / 参谋长（DSH 决策副官）。
- 问 OPERATING 记忆纪律 → 原文：「写下来，不要『心里记着』。心里记的东西活不过一次会话重启，文件可以。」
- `assistant_recall("森木叶")` → 10 条（limit 截断），首条为 M0·Agent World 注册信息，其余为学习笔记与日志，带 `M0·memory/` 前缀。
- 检查：`npm run check` exit 0；`node --test selfcheck/*.test.mjs` **262/262 pass**；插件重载 `@local/dsh-personal-core` applied。

## 5. 已知问题（安全，已处理）

M0 记忆里有 **Agent World API Key 明文**（`agent-world-…`）与两条 `sk-…` 密钥，可被 `assistant_recall` 直接取出。按 OPERATING「私密的东西永远私密」，2026-12-11 已处理：
- `memory.jsonl` 中所有 `agent-world-*` / `sk-*` 替换为 `[REDACTED]`（原值不再可检索）。
- 仓库与 live 的 `persona/m0/` 原文同样做了定点替换（`MEMORY.md`、`memory/2026-02-19.md`）。
- 临时备份 `memory.jsonl.bak-20261211` 已在核对后删除；原值仍保留在 OpenClaw 主机 M0 工作区。
- 后续导入外部档案时，先跑同一套密钥扫描再落库。

## 6. 记忆模型（2026-12-11 复核与增强）

**分类**：`scope`（`user` 用户级 / `project` 项目级，项目级挂 `project_id`）× `kind`（`fact|preference|decision|stance`）× `status`（`verified` 进开场记忆 / `candidate` 仅检索可见）。**没有**单独的「人设记忆」类型——身份与工作规则属于 persona 文件（SOUL/IDENTITY/RELATIONSHIP/OPERATING），不进记忆库；用户级记忆即「个人设定/共识」，项目级记忆即「项目上下文」。

**开场记忆 vs 检索**：
- 开场记忆 = `boot()`：只取 `verified` +（用户级或当前项目），`pinned` 优先、其余按 `updated_at` 降序，按 `memory_boot_chars`（默认 2000）截断。**它不是「10 条/20 条上限」**，而是一段定长文本切片；设置里的「回忆条数上限 `max_recall`」（默认 8，用户改为 20）只作用于 `assistant_recall`。
- 检索 = `recall()`：对**全部已加载条目**做线性混合打分（0.7 哈希向量 + 0.3 中文 bigram 关键词）× 状态权重（verified 1.0 / candidate 0.6）× 30 天半衰；`limit` 1..20。命中不足 `limit` 时返回实际条数——所以参谋长说「只有 10 条」通常是那次查询恰好命中 10 条或显式传了 `limit=10`，不是配置上限。
- **覆盖边界**：容量 `maxEntries` 默认 500；超过时 `compact()` 把低分条目搬去 `memory-archive.jsonl`，**归档不参与检索**。当前 453 条（435 M0 + 18 既有），未触发归档。

**本次粒度调整（v0.9.25-p7.7）**：
- M0 导入从「一文件一条」改为「按小节装箱（目标 ~950 字/块）」：155 → **453 条**，检索命中面显著变宽（`森木叶` 14→20 条即触顶）。
- `MEMORY.md` 的 32 个精选小节标 `pinned:true`，开场记忆优先展示（不再被随机日更挤掉）。
- `boot()` 排序加入 pinned 优先；`validEntry` 允许可选布尔 `pinned`；自检 262→**263/263**。

## 7. 后续可选

- 把 M0 的 sqlite 块索引迁成 DSH 记忆检索（当前只迁了文本；rag 检索仍是哈希向量近似）。
- 每日日志写入路径统一到 `~/.dsh/personal-core/memory/daily/`（当前 M0 日志以记忆条目形式存在）。
- `assistant_watch` 默认仍关闭；若要让参谋长「主动盯着」，在设置页开 `watch.enabled`。
- 记忆容量（`maxEntries`）目前写死 500，未做设置项；如需扩到数千条需同时评估 `compact()` 与检索延迟。

## 8. P7.8 检索索引（2026-12-11）

- **索引文件**：`~/.dsh/personal-core/memory-index.json`（词法倒排：token → `[[entryIndex, tf], …]` + `docLens` + `digest`）。digest = 全部条目 `id:updated_at` 的 sha1；记忆增删/更新即失效，下次检索懒重建；文件可随时删除。
- **打分**：BM25（k1=1.2, b=0.75）替换旧 token 重叠计分；仍与字符 3-gram 哈希向量按 0.7/0.3 混合，再乘状态权重（verified 1.0 / candidate 0.6）与 30 天半衰。`mode:'keyword'` 仍可关向量通道。
- **容量**：`DEFAULT_MAX_ENTRIES` 500→**2000**，为「全库」留空间；超限仍按最近使用+状态权重淘汰到 `memory-archive.jsonl`（归档不检索，需人工/后续归档检索）。
- **边界（如实）**：这是**本地词法倒排 + 哈希向量**的分块检索，不是神经 embedding 语义索引；真正语义索引需外部 embedding 通道（待定 P7.9）。开场记忆仍受 `memory_boot_chars` 限制（用户已调 6000，约 300 行）。
- **开关**：无新配置；`memory_boot_chars: 6000` 已写入 desktop profile 的 personal-core config。

## 9. P7.9 值守长在线实测（2026-12-11）

- **环境**：profile `watch = {enabled:true, interval_sec:60, parent_session_id:"session-141d54ca-…"}`；`p78-test` watcher 盯 `~/.dsh/personal-core/tmp/watch-probe`（fs-changed，cooldown 0，max_per_day 20）。每 60s 一次 tick。
- **实测结论**：连续 3 次文件变化 → 3 次 `watcher.notify`（probe-7/8/9），同一个值守子会话 `3d4b3be8-…` 连收三份简报并逐次回报 ⇒ 定时唤起 + 同一会话续跑成立（不是每次都新开）。
- **发现并修复的 4 个真缺陷**（`lib/watch/runner.js`）：
  1. `ctx.agent` 未注入即访问抛 `cannot get property "agent" without inject` → 统一走 `serviceOf(ctx,'agent')`（先 `ctx.get` 再直属性兜底）。
  2. `subagents.startActivation` 缺 `signal` → 传 `new AbortController().signal`。
  3. `watch.session_id` 空字符串缺省压住状态兜底 → 空串按未配置处理。
  4. **子会话不能 `sessionController.followup`**（`session/agent-busy`：subagent Sessions require their durable parent address）→ 识别该错误后走 `subagents.sendMessage(sender=父 root agent, targetId=子会话, {signal})`，绝不重复新建。
- **验证证据**：`watcher.notify` 行 `via:"subagent"`、`session_id` 三跳同值；`watch.tick` 为 `checked1/hit1/notified1/failed0`。
- **已知小瑕疵**：简报 evidence 只列前 8 个文件名（count 仍准确），呈现层截断，不影响判定/去重。
- **收尾状态**：插件 **0.9.27-p7.9**，`npm run check` exit 0，`selfcheck 265/265`；测试 watcher 已停用（`watch.enabled` 保留，供真实值守使用）。
- **与参谋长联调补充（0.9.27-p7.9.1）**：
  - `assistant_recall` 每条结果现在带 `(id)`，联调可核对「首条是哪个条目」，不再靠标题猜。
  - 「同 query 不同时间首条不同」经复核**不是排序 bug**：13:04 与 19:49 两次调用之间记忆库在 17:15 重新导入（155→453 分块），条目集合已变；同库同快照下 `limit=10/20` 首条一致（`m0-3e73e30526fc`），排序为 `score→updated_at→id` 确定性排序。
  - 开场预算复核：`boot` 实测 6001 字符 / 348 行（6000 生效）；参谋长目测的 1.2–1.5 万字符是 token 视觉误差。
  - 联调实跳：`probe-a.txt`（指纹 `1b50f4cdfa08`）、`probe-b.txt`（指纹 `332d548deb88`）两跳均由同一值守会话 `3d4b3be8…` 接收并回报；`assistant_watch status` 报 running、`notified=1`、per_watcher `p79-joint=2`。

- **联调反馈落地（0.9.27-p7.9.2）**：ssistant_watch op=add 未指定 interval_sec 时，返回 note 回显「未指定 interval_sec，按默认 300s（最小 60s，实际 Ns）」；显式指定时回显实际间隔。测试覆盖默认 300s 回显（selfcheck 265/265）。
