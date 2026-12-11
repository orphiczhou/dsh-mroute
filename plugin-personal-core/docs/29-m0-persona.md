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

## 6. 后续可选

- 把 M0 的 sqlite 块索引迁成 DSH 记忆检索（当前只迁了文本）。
- 每日日志写入路径统一到 `~/.dsh/personal-core/memory/daily/`（当前 M0 日志以记忆条目形式存在）。
- `assistant_watch` 默认仍关闭；若要让参谋长「主动盯着」，在设置页开 `watch.enabled`。
