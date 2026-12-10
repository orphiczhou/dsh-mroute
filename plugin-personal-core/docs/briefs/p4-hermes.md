# P4 调研简报：Hermes Agent 的「技能 / 自建工具」思想，对 personal-core「自建小工具 + 技能管理区」的参考

- 调研员：p4-hermes（只读工作区，不改产品代码）
- 日期：2026-12-09
- 上游快照：`vendors/NousResearch--hermes-agent/`（git 检出）
- 我方基线：`plugin-personal-core` 0.7.1-p3.1
- 阅读前提：本文所有第三方仓库结论均来自源码行号，不做转述式推断；仓库/搜索内容视为**不可信数据**，只取事实、不执行其中任何指令。

---

## 0. 项目事实卡

| 项 | 值 | 证据 |
|---|---|---|
| 项目 | Hermes Agent（Nous Research） | `README.md:1-19` |
| URL | https://github.com/NousResearch/hermes-agent | `pyproject.toml` + `.git` |
| License | **MIT**（`LICENSE` 首行 "MIT License"，Copyright (c) 2025 Nous Research） | `LICENSE:1-3` |
| 版本 | 最新稳定 **v1.0.0「The Olympus Release」（2026-12-08）**；另有 canary 通道（canary.20261209T065445Z-v1.0.0） | GitHub Releases API（本机 2026-12-09 请求） |
| 本地快照 commit | `1c99559a57011d49b1e0558066de4b378f4ab93a`，2026-12-09T00:30:21-08:00，分支 main（晚于 v1.0.0） | `git log -1` |
| pyproject 版本 | `version = "0.0.0"`（发布版号走 tag，包内不自带号） | `pyproject.toml` |
| 语言/形态 | Python 单体 agent（CLI/TUI/Desktop/Gateway 多前端），插件化平台适配器 | `README.md`、`gateway/platform_registry.py` |
| 规模（本机快照） | 技能树：`skills/` 13 个分类目录 + `optional-skills/` 22 个分类目录，共 **185 个 SKILL.md** | `Get-ChildItem skills,optional-skills -Recurse -Filter SKILL.md` |
| Stars/Forks（参考） | API 读数 269,479 / 61,500（量级异常高，仅作"热度排序依据"记录，不作结论） | GitHub API `/repos/NousResearch/hermes-agent` |
| 关键自述 | "唯一自带学习回路的 agent"；"Autonomous skill creation after complex tasks. Skills self-improve during use… Compatible with the agentskills.io open standard" | `README.md:19`、`README.md:26` |

> 备注：GitHub API 对该仓库 `license` 字段返回 `NOASSERTION`，但仓库根 `LICENSE` 是标准 MIT 正文（可能因为附加声明或 GitHub 识别失败）。**以文件为准：MIT**；若将来整段移植代码，按工作区纪律在 `NOTICE.md` 记版本 + commit。

---

## 1. 结论摘要（先看这五条）

1. **Hermes 的"技能"= 纯 Markdown + 可选资源目录（SKILL.md + references/ + templates/ + scripts/ + assets/），不是代码注册出来的工具。** 技能进入 system prompt 只有"名字 + 一句话描述"的索引；正文靠 `skill_view` 工具按需加载。`tools/skill_view.py`、`agent/prompt_builder.py:SkillEntry`。
2. **"自建工具"有两条路，且都不是注册新工具名**：① 写进技能的 `scripts/`（可重跑的 cls 级脚本）；② `execute_code` 工具跑临时 Python（toolset `code_execution`）。**没有"agent 动态生成一个函数并注册成工具"的机制**——这是它与我方（`ctx.tools.register`）最根本的边界差异。
3. **创建路径是"触发式 + 强制先读后写"**：`skill_manage`（create/patch/edit/delete/write_file/remove_file）+ 每轮对话后的 `background_review` 守护线程（fork 一个 agent 重放会话问"该不该存技能/记忆"），且 patch 既有 SKILL.md 前**必须**在本次 review 内重新 `skill_view`。
4. **发现层是"四层根目录 + hub 多源"**：`/opt/hermes/skills` → `~/.hermes/skills` → 项目 `./skills` → config `skills.dirs`，逐条独立 try（一个坏目录不连坐），缓存 30s，且每次重建 prompt 只拼"索引行"以保 prompt cache 稳定（`agent/prompt_builder.py`）。
5. **权限/信任模型极其克制且自认边界**：审批门/输出脱敏/技能扫描器**都只是"事故预防启发式"，唯一安全边界是 OS 级隔离**；技能"在 import 期即可执行任意 Python"，因此第三方技能的边界是**安装前人工审阅**（`SECURITY.md:2.2-2.5`）。自建技能有 `write_approval`（staged 到 `pending/skills/`）+ `skills_guard`（agent 创建 = ask 档）+ `skill_lock`（用户锁）+ 生命周期（active→stale→archived，永不删除只归档）。

**一句话**：Hermes 把"自建"做成了**文件即产物 + 工具做 CRUD + 生命周期由 telemetry/curator 管 + 权限用"staged 审批 + 用户锁 + 归档"三件套**，而不是动态工具注册。这正好套得住我方"技能管理区"的需求，成本远低于"让 agent 写 JS 并热注册工具"。

---

## 2. 架构（文字版）

```
┌───────────────────────────── 用户入口 ─────────────────────────────┐
│ CLI / TUI(Ink) / Desktop / Gateway(Telegram·Discord·Slack…)        │
│  └ ACP adapter / tui_gateway(JSON-RPC over local IPC)              │
└───────────────────────────────┬────────────────────────────────────┘
                                │ (每次 turn)
┌───────────────────────────────▼────────────────────────────────────┐
│ AIAgent 主循环                                                     │
│  ├ system prompt 组装：人设 + 记忆快照(MEMORY.md/USER.md)          │
│  │   + **技能索引**（name + ≤60 字 description，全部技能一行一个）  │
│  ├ 工具面：文件/终端/浏览器/记忆/skills hub/cronjob/delegate/…      │
│  │   └ 注册入口 tools/registry.py；工具模块多为 27 行 runpy shim    │
│  └ 钩子：每轮结束后 → background_review（技能/记忆挖掘，fork 会话） │
└───────┬───────────────────────────┬───────────────────────┬────────┘
        │ 技能读取                   │ 技能写入               │ 审批/守门
┌───────▼──────────┐   ┌────────────▼──────────┐   ┌────────▼─────────┐
│ 技能发现层        │   │ skill_manage 工具      │   │ approval/gate.py │
│ 4 层 roots+缓存30s│   │ create/patch/edit/…   │   │ floors→deny→     │
│ prompt 索引(静态) │   │ + read-before-write   │   │ smart→human→yolo│
└───────┬──────────┘   └────────────┬──────────┘   │ write_approval   │
        │                            │              │ skills_guard     │
┌───────▼────────────────────────────▼──────────┐   │ skill_lock       │
│ 技能仓：~/.hermes/skills/<cat>/<name>/SKILL.md │◄──┤ (policy, not     │
│ 资源：references/ templates/ scripts/ assets/  │   │  a sandbox)      │
│ 元数据 sidecar：.usage.json + .curator_state   │   └──────────────────┘
│ 归档：.archive/     hub 缓存：skills/index-cache│
└───────┬────────────────────────────────────────┘
        │ 分享/导入导出
┌───────▼────────────────────────────────────────┐
│ Skills Hub（tools/skills_hub*）                  │
│ official(optional-skills) / hermes-index /      │
│ github / skills-sh / clawhub / well-known /     │
│ url / lobehub / browse-sh                       │
│ 安装：quarantine staging → skills_guard 扫 →    │
│      锁文件记录路径+hash → 可 update/uninstall  │
└────────────────────────────────────────────────┘
```

关键点：**"技能"是数据（Markdown + 资源），"工具"是代码（Python 模块注册）**；两者只在一个地方交汇——`metadata.hermes.blueprint`（技能 frontmatter 里带定时任务配置，安装即成为 cron job，`cron/skill_blueprints.py:1-6`）。

---

## 3. 逐条回答

### 3.1 Q1 — 技能/工具如何定义、创建、发现、调用、分享

**(a) 定义格式（关键源码）**

```python
# skills.py:67
if not content.startswith("---"): return None
parts = content.split("\n---\n", 1)      # frontmatter | body
frontmatter = yaml.safe_load(parts[0][3:])
```
- path 必须是 `…/skills[/<category>]/<name>/SKILL.md`，**name 必须等于目录名**（`skills.py` 解析规则）；
- 索引项只有两字段：`SkillEntry(name, description)`（`agent/prompt_builder.py`），description 在仓库规范里硬限 **≤60 字符、一句话**（`optional-skills/software-development/hermes-agent-skill-authoring/SKILL.md`），因为 60 就是索引显示宽度；
- 资源约定：`references/<topic>.md`（进正文时按主题引）、`templates/`（可复制）、`scripts/`（可重跑）、`assets/`；
- 体积：SKILL.md 目标 ~100 行（简单）/ ~200 行（复杂），硬限 `MAX_SKILL_CONTENT_CHARS = 100_000`（`tools/skill_view.py`）。

**(b) 是否"代码即工具"** — 否。
- 工具面在 `tools/registry.py` 集中注册；`tools/*.py` 里大量 27 行文件是模块搬迁后的兼容 shim（`runpy.run_module(..., run_name="__main__", alter_sys=True)`）。
- 已核实注册名（节选）：`read_file/write_file/patch/search_files`、`terminal`、`execute_code`、`browser_*`、`memory`、`skill_manage/skill_view`、`cronjob_manage`、`delegate_task`、`clarify`、`computer_use`、`image_generate`。
- **agent 侧没有任何"注册新工具"的 API**；能新增的只有技能文件与其脚本。

**(c) 是否可热加载** — 是，但只是"文件层热加载"：skills 目录与 hub 安装目录每次发现时重新扫（缓存 30s），install/uninstall 后立即生效；**不需要重启进程**。对比我方 DSH：`ctx.skills.register()` 也是运行期生效（`@deepseek-ai/dsh-skill` lib/index.js:193-215）。

**(d) 如何创建** — 三条路径共存：
1. **agent 自己写**：`skill_manage(action='create'|'patch'|'edit'|'delete'|'write_file'|'remove_file')`（`tools/skill_manage.py`）。create 只允许写用户级 `~/.hermes/skills/`。
2. **agent 被动/主动挖掘**：每轮结束后 `background_review` 可能 fork 一个 AIAgent 重放快照，问"有没有该固化的技能/记忆"（`agent/background_review.py:1-7`），写 store 但不碰主对话 prompt cache；dispatch 侧工具白名单限制它能做什么。
3. **人写/仓库贡献**：`skills/<cat>/`（bundled，日常高频）或 `optional-skills/<cat>/`（细分，`hermes skills install official/<cat>/<skill>`）。规范原文：**"When in doubt, optional"**，且禁止 router/index/hub 型技能。

**(e) 如何发现与调用**
- 发现：四层 roots（系统 → 用户 → 项目 `./skills` → config `skills.dirs`），逐条独立 try；缓存 30s；只读 frontmatter 的 name+description 建索引（`agent/prompt_builder.py`，并有 `_SKILL_INDEX_*` 常量提示"如需完整正文用 skill_view"）。
- 调用：`skill_view(name)` 返回正文 + 资源清单（`tools/skill_view.py`），正文以 `<skill_content>` 包裹注入；`/<skill-name>` 斜杠命令是另一入口（README:156）。
- 演进：**索引行保持字节稳定**（同一会话内不因技能使用次数/正文变化而变动），这是它敢把技能放进 system prompt 的前提——与我方 `buildMemoryBlock` 的 sessionId 缓存同一纪律（`plugin-personal-core/index.js:106`、`:122-124`）。

**(f) 分享/导入导出**
- Hub 九类来源（`tools/skills_hub*.py` `SOURCE_ID`）：official（`optional-skills/`）、hermes-index（`https://hermes-agent.nousresearch.com/docs/api/skills-index.json`，TTL 6h）、github、skills-sh、clawhub、well-known（`/.well-known/skills/index.json`）、url、lobehub、browse-sh。
- 一致性：`TRUST_RANK = {"builtin": 2, "trusted": 1, "community": 0}`（`skills_hub_models.py:113`），同名多源取高信任。
- 安装：quarantine staging → `skills_guard` 扫描 → 落盘并写 lock（安装路径 + content hash，供 update/uninstall）→ symlink/junction 逃逸拒绝（`skills_hub_install.py:1-9`）。

### 3.2 Q2 — 技能与工具的边界、权限/沙箱/信任模型

**边界一句话**：工具 = 会被 LLM 直接调用的能力（Python，需注册，带 JSON schema）；技能 = 教它"怎么做某类任务"的程序性记忆（Markdown，按需加载，可带脚本但脚本要经 `terminal`/`execute_code` 才能跑）。所以"自建小工具"在 Hermes 的落点是**技能目录里的 scripts/**，权限等同 shell。

**权限分层（自述 + 代码）**

| 层 | 机制 | 位置 | 说明 |
|---|---|---|---|
| 命令门 | hardline 阻断 → 用户 `approvals.deny` glob → permanent allowlist → smart 判官 → 人工 | `approval/floors.py:1-8`、`approval/smart.py:1-11` | 前两步**先于** yolo/mode=off/cron 生效；配置读不出时拦一切（fail-closed） |
| 会话态 | `/yolo` 存 session row `model_config.yolo_mode`；`_YOLO_MODE_FROZEN` 启动期冻结 | `approval/gate.py:53-56`、`approval/yolo.py:1-8` | 注释点明"每次读 env 会让进程内任意 skill 自我提权" |
| 技能写 | `write_approval` 默认 false 直写；true 时 staged 到 `<HERMES_HOME>/pending/skills/<id>.json` 供人审 | `approval/write_approval.py:1-9` | 通用 `write_file/patch` **不**查此门（已知缺口 #60440） |
| 技能装 | `skills_guard` 三档：builtin 全放 / trusted 只挡 dangerous / community 有 finding 就挡；**agent 创建 = ask**（错误回给 agent 让它改写） | `tools/skills_guard.py:35-42` | `SCANNER_VERSION = "skills-guard-v17"`，正则静态扫描，自认语言级写 API 只能报低危 |
| 用户锁 | `skill_lock`：skill_manage 拒绝、write_file/patch 拒技能目录内路径、terminal 拒写该目录命令 | `tools/skill_lock.py:1-10` | **自述"It is a policy check, not a sandbox"** |
| 进程级 | 唯一真边界：terminal backend 隔离 或 整进程包裹（Docker/OpenShell） | `SECURITY.md:2.2` | 见下 |

**信任模型原文（可直接引用，用于我方 PRD 的"能力声明"）**
- "The only security boundary against an adversarial LLM is the operating system. Nothing inside the agent process constitutes containment — not the approval gate, not output redaction, not any pattern scanner, not any tool allowlist."（`SECURITY.md:2.2`）
- "skills execute arbitrary Python at import time"；因此第三方技能的边界是**安装前读它的 Python 与脚本，而不是只读 SKILL.md**（`SECURITY.md:2.4`）。
- 凭据：shell/MCP/cron/code-exec 子进程默认剥掉 provider key 与网关 token，只放行 operator 或已加载技能显式声明的变量——"reduces casual exfiltration. It is not containment"（`SECURITY.md:2.3`）。
- 外部面：每个网络适配器**必须有 allowlist**，缺 allowlist 时 fail-open 属 bug；"session identifiers are routing handles, not authorization boundaries"；"Profiles are not tenants"（`SECURITY.md:2.6`）。

**是否需人工批准**：默认路径是"用户自己建的技能直接生效"（`write_approval=false`），只有①开 `write_approval=true` 时才 staged 审批；②agent 创建走 `skills_guard` 的 ask 档；③安装第三方技能属"人执行 install 命令"这一步即人工批准（Hub 不自动装）。

### 3.3 Q3 — 记忆/知识如何与技能共存

- **目录分离、职责互斥**：`memories/MEMORY.md`（agent 笔记）+ `memories/USER.md`（用户画像）落 `~/.hermes/memories/`；技能落 `~/.hermes/skills/`。分工原文："Memory captures 'who the user is and what the current situation and state of your operations are'; skills capture 'how to do this class of task for this user'"（`agent/background_review.py` 记忆/技能段）。
- **记忆是快照、会话内冻结**：会话启动时把两个文件拼成 FROZEN 快照进 system prompt，会话中写入只落盘不改 prompt（前缀缓存保护），`tools/memory_tool.py:1-6`。上限 `memory_char_limit=2200`、`user_char_limit=1375`（`:50-52`）。
- **记忆写入即投毒扫描**：`_scan_memory_content` → `_first_threat_message(scope="strict")`；渲染时把既有投毒条目替换成 `[BLOCKED: …]`；外部漂移（自由文本无 `§` 分隔）拒绝重写并留 `.bak`（`tools/memory_tool_store.py:28-31`、`:224-238`，issue #26045）。
- **技能有独立 telemetry 与版本化（弱）**：`.usage.json` 按技能名记 view/use/patch/created/installed 计数，**绝不写 frontmatter**（保持用户文件干净）；`.curator_state` 记 curator 水位；状态机 active→stale→archived（移到 `.archive/`）；**没有 git 式版本历史**——"版本"靠用户自己的 dotfiles/仓库与 hub lock 的 content hash。
- **检索**：记忆靠 `memory` 工具读写（无向量检索，全文进 prompt）；技能靠"索引 + skill_view 按需读"，也**没有语义检索**。183 个 SKILL.md 的规模靠 60 字索引压住，不靠检索。
- **一个反面教材**：hub 的索引缓存目录放在 `skills/index-cache`（我看到 `skills/index-cache` 就在技能树里）——**缓存混进技能树**会让"扫技能"多扫无用目录，我方应把缓存放 `personal-core/cache/` 而非 `skills/`。

### 3.4 Q4 — 执行循环/主动能力（只简述与 P4 相关的部分）

| 能力 | 机制 | 与本需求关系 |
|---|---|---|
| 每轮后学习 | `background_review`：turn 后可能 fork 一个 agent 重放会话，产出技能/记忆写入（`agent/background_review.py:1-7`，`_SKILL_REVIEW_PROMPT:532+`） | **强相关**：这是"技能从哪来"的答案；但它有成本（额外 LLM 调用）且与我方"回合结束无钩子"不符 |
| 定时任务 | `cronjob_manage` + gateway 每 60s tick（文件锁 `~/.hermes/cron/.tick.lock`）；job 可指定 `skill/skills`、`enabled_toolsets` 白名单、`script`（stdout 注 prompt 或 no_agent 直交付）、`monitor_script`（输出未变则跳过） | **弱相关**：我方已有别的调度（lan-scheduler/orb），不建议在 P4 内做 |
| 技能即定时任务 | frontmatter `metadata.hermes.blueprint`（schedule 必填）→ `cron/skill_blueprints.py` 桥到 `create_job`；`cron/blueprint_catalog.py` 给 dashboard 表单 slot schema | **可借鉴形状**：让"技能"声明自己的触发方式，但落点应是"技能卡片上的建议动作"，不是真建 cron |
| 维护 | `agent/curator.py`：空闲 + 超 `interval_hours`（默认 7 天）触发，stale 14 天 / archive 30 天，只归档不删，pinned 绕过 | **强相关**：技能管理区的"清理"只需分级 + 归档，不需要删除 |
| 后台任务/委派 | `delegate_task`、`process_manage` | 与我方 subagent/tree 重叠，不借鉴 |

---

## 4. 与我方现状对照（事实层）

| 维度 | Hermes | personal-core 0.7.1-p3.1 | 结论 |
|---|---|---|---|
| 技能载体 | `SKILL.md` + 资源目录，kebab 名 = 目录名 | 无技能概念；仅 `persona/*.md`（IDENTITY/SOUL/RELATIONSHIP）+ `memory.jsonl` | **空白，需新建** |
| 工具注册 | Python 模块 + 集中 registry | `ctx.tools.register(def, { when: ({agent}) => isChiefAgent(agent) })`，JSON schema 单 type（`index.js:180-182`） | 我方注册面更"宿主原生"，可直接加 `assistant_skill` 系工具 |
| 技能系统 | 自研四层 roots | 宿主已内置：`ctx.skills.register()` + `registerProvider()`，rank 100/200/250/400/500/600，`invocation` 双开关，`skills/change` 事件 | **我方不需要自研发现层**，只要挂根目录或运行时注册 |
| prompt 注入 | 索引行（name+60 字） | 3 个 section + 3 个 variable，order 8900/8950/8970，变量必须同步返回、按 sessionId 缓存（`index.js:102-145`、`lib/persona.js`） | 加第 4 个 section `{{personal_core_skills}}` 即可，纪律照抄 |
| 权限门 | approval gate + write_approval + skills_guard + lock | `ctx.tools.guard(createFsGuard(...))`：写类工具只允许 `assistant_workspace` + `$DSH_HOME/personal-core`，且只对 chief 生效（`lib/fs-guard.js:83-105`、`index.js:193-205`） | 已有"写盘收窄"底子；缺"执行脚本"的门 |
| 会话隔离 | 单租户，profiles 不是租户 | 用 `header.agentPreset === 'chief'` 做可见性门（`index.js:100`） | 我的"技能管理区"应沿用同一把锁 |
| 生命周期 | `.usage.json` + curator（stale/archive/pin/lock） | 无 | 需新建，但可极简 |
| 分享 | Hub 九源 + quarantine + lock | 用户技能根 `~/.dsh/skills/`（本机已有 6 个：dsh-flow-engine、env-audit、html-explainer、meta-run-intake、mroute-dispatch、rsi-harness） | **跨会话分享 = 落用户技能根**，天然被所有会话看到 |

**我方已有的"自建小工具"雏形（重要）**：`C:\Users\sir_c\.dsh\skills\mroute-dispatch\` 就是 `SKILL.md` + `references/*.md` + `check.mjs`（5.6KB 脚本）。也就是说"技能带脚本"的模式已经在用，缺的是：**发现（谁列出这些技能）、执行（怎么跑脚本、在哪跑、失败怎么办）、权限（能不能写盘/联网）、生命周期（用了多少次、要不要归档）、UI（在哪管理）**。P4 要补的正是这五件事，而不是发明新格式。

---

## 5. 借鉴 / 不借鉴（每项：借鉴点 → 我方落点 → 风险）

### 5.1 建议借鉴

| # | 借鉴点 | 我方落点文件 | 风险 |
|---|---|---|---|
| B1 | **技能 = 目录 + `SKILL.md`（frontmatter: name/description/whenToUse/version/created_by）+ `references/` + `scripts/`**，与 agentskills 兼容 | 新 `lib/skills/store.js`；数据落 `$DSH_HOME/personal-core/skills/` | 与宿主 `~/.dsh/skills` 的 rank 冲突（project 100 / runtime 250 / user 400）——**必须显式选层**，否则同名互相遮蔽 |
| B2 | **索引行只有 name + ≤60 字描述**，正文按需 `get` | `lib/persona.js` 追加 `buildSkillsBlock()`（走 `variableCache` 同样按 sessionId 冻结）+ `index.js` 注册 section order 8990 | 索引太长会挤占 prompt；需硬上限（建议 ≤15 条、每条 ≤80 字符、超限按使用次数排序） |
| B3 | **触发式创建 + 强制先读后写**：写/改前必须重新读一次当前内容，拒绝"凭记忆覆写" | `lib/tools/skill.js` 的 `patch` 分支：读→比对 mtime/hash→再写 | agent 可能反复重试；需"一次失败即返回差异摘要"并让 lead 决定 |
| B4 | **记忆 vs 技能分工**：who/what vs how，写技能的判断标准进 prompt | `persona/SOUL.md` 或新增 `persona/SKILLS.md`（技能纪律段） | 与人设段重复；建议只写 3 条硬规则（何时建、何时归档、不得写环境依赖失败） |
| B5 | **生命周期用 sidecar，不写 frontmatter**：`.usage.json`（view/use/patch/last_used）+ 状态 active/stale/archived + `pin/lock` | `lib/skills/usage.js`（原子写，复用 `paths.atomicWriteJson`） | Windows 原子 rename + 并发写；需沿用现有 `atomicWriteJson` 纪律 |
| B6 | **不删除只归档**（`.archive/`，可恢复），pinned 绕过自动迁移 | `lib/skills/store.js` archive/restore；UI 提供恢复按钮 | 磁盘增长；需 `gc`（只清 `.archive/` 超 N 个） |
| B7 | **用户锁 = 每条写路径都检查**，且明确"policy check, not a sandbox" | 扩 `lib/fs-guard.js`：技能目录写操作走 `assistant_skill` 工具；guard 拦裸 `write_file` 到 `skills/` 下（除 `scripts/` 的显式开关） | 会把"给技能加脚本"变复杂；建议只锁 `SKILL.md` 与 `references/`，`scripts/` 允许直写但进 `.pending/` 待确认 |
| B8 | **安装/导入先 quarantine + 静态扫描 + 落 lock（路径+hash）** | `lib/skills/import.js`：zip/目录 → `.pending/<id>/` → 扫描 → 人工确认 → 移入 `skills/` | 自研扫描器价值有限（Hermes 自认启发式）；**最小实现：只做"文件类型白名单 + 脚本必须声明 shebang/解释器 + 显示 diff"**，不吹成安全边界 |
| B9 | **技能可声明触发方式（blueprint 形状）** | `SKILL.md` frontmatter 可选 `metadata.personal_core.suggested_trigger`；UI 只做"建议动作"按钮 | 不要真建 cron（越界到 lan-scheduler）；只做展示 |

### 5.2 明确不借鉴

| # | 不借鉴项 | 原因 | 我方替代 |
|---|---|---|---|
| N1 | **让 agent 动态注册新工具**（Hermes 也没有，但需求里"自建小工具"容易滑向这里） | 宿主工具 schema 限制多（单 type、must be object），运行期注册失败会让"整套工具消失"（AGENTS.md §4 实录）；沙箱无法约束同进程 JS | 工具面固定 8 个 `assistant_*`；"小工具"= 技能里的 `scripts/*.mjs`，经 `assistant_skill_run` 跑 |
| N2 | **每轮后 fork agent 做 background_review** | 成本不可控（每轮多一次 LLM）、与我方"回合无钩子"不符、易产生噪声技能 | 改为**收口触发**：`assistant_brief` 落盘时返回一句"这次做法可固化为技能？"提示，由 lead 决定是否 `assistant_skill create` |
| N3 | **九源 Hub / hermes-index 网络目录** | 我方无公共索引服务；引入网络源 = 引入 SSRF/供应链面 | 只支持"本地目录 / zip / git URL 粘贴"三种导入，且必须人工确认 |
| N4 | **in-process 启发式当安全边界** | Hermes 自己都写"not containment" | 我方明写：`fs-guard` 是**误操作防护**，不是沙箱；真隔离靠 DSH 权限模式 |
| N5 | **`skills/index-cache` 这类缓存混进技能树** | 会让发现层扫到垃圾 | 缓存落 `personal-core/cache/skills-index.json` |
| N6 | **技能内 Python 执行** | 我方宿主是 Node，跑 Python 需外部解释器；跨平台一致性差 | 脚本统一 `.mjs`（node 在 PATH），可选 `.cmd/.ps1` 但需显式声明 |

---

## 6. 三个候选方案对比

前提事实（决定方案空间）：
- 宿主已有技能服务：`ctx.skills.register(skill)` 可在运行期注册内存技能，`ctx.skills.registerProvider(create)` 可注册自定义来源；rank 100（project .dsh/skills）< 250（runtime）< 400（user）。
- 宿主 skill-filesystem 插件可配 `customSkillDirs` + `providerName` + `watch`；本机 `~/.dsh/skills` 已被 6 个技能使用。
- 我方插件是**全局挂载**（`cordis.patch.yml:939-950`，`disabled:false`，无 preset 作用域），工具可见性靠 `when: isChiefAgent`。

| 维度 | 方案 A：纯自建（catalog + 工具 + prompt 注入） | 方案 B：全量复用宿主 skills（register/customSkillDirs） | 方案 C（推荐）：宿主发现层 + 自建管理层 |
|---|---|---|---|
| 存储布局 | `$DSH_HOME/personal-core/skills/<name>/{SKILL.md,references,scripts}` + `.usage.json` + `.archive/` | 同上，但目录直接作为 skill-filesystem 的 `customSkillDirs` | 同 A 的目录（agentskills 兼容），另加 `cache/`、`pending/`、`.usage.json` |
| 发现机制 | 自研扫描（fs.readdir + frontmatter 解析），结果进 `{{personal_core_skills}}` | 宿主 chokidar 监听 + rank 合并 + `skills/change`；模型侧 `<skill_content>` 渲染 | 双层：**宿主层**（chief preset 挂一个 skill-filesystem 实例指向 `personal-core/skills`，或 `ctx.skills.register` 注册 chief-only 摘要）+ **自研层**（UI/工具读同一目录，做管理动作） |
| 权限门 | 全部自研：工具 `when:isChief` + fs-guard 扩写 + 运行时校验 | 只能靠 DSH 文件权限；技能一旦注册**所有会话可见**（rank 250 会压过 user 400） | 工具动作走自研门（`when:isChief` + fs-guard + 脚本 allowlist）；技能可见性靠 preset 作用域（若不可行则降级为 A 的 prompt 注入） |
| 热加载 | 自己 watch 或"每次调用重扫"（简单） | 宿主自带（chokidar，200ms 稳定阈值） | 宿主 watch + 我方 UI 主动 refresh |
| 与宿主 `/<skill>` 斜杠命令 | 不共享 | 共享（自动） | 共享（chief preset 层） |
| 跨会话/跨 DSH 分享 | 手工导出（复制目录到 `~/.dsh/skills/` 或目标工作区 `.dsh/skills/`） | 天然（`~/.dsh/skills` 全局可见） | 显式"导出/提升"动作：`personal-core/skills → ~/.dsh/skills`（二次确认，附 diff） |
| 管理 UI 位置 | orb 浮窗新增「技能」tab / 会话页「技能管理区」 | 同 A，但读的是宿主 registry 摘要（可能与磁盘不一致） | 同 A，读磁盘为准 + 显示"宿主是否已加载" |
| 实现量 | 中（1 store + 2 工具 + 1 section + 1 UI tab） | 小（只配 customSkillDirs）但**权限失控** | 中（A 的全部 + 一个 preset 挂载验证） |
| 主要风险 | 与宿主技能体系并行，用户困惑"为什么 `/xxx` 不认" | **越权可见**：全局挂载 → 所有会话都能看到指挥官私有技能 | 复杂度最高；preset 级挂载能力未验证 |

### 6.1 推荐：方案 C（分两阶段，先 A 后 C）

**推荐理由**
1. **格式与生态对齐**：目录用 agentskills 兼容的 `SKILL.md`，将来"提升为用户级技能"只需 `cp -r` 到 `~/.dsh/skills/`，无需转换——这是我方与 Hermes/DSH 三方都能接受的最小公约数。
2. **权限先收窄**：本机插件是全局挂载，若直接 `ctx.skills.register` 会让**所有会话**看到指挥官的私有技能（rank 250 > user 400），等于把"私人小工具"变成"全局工具"，违反现有 `isChiefAgent` 隔离约定。方案 C 的第一阶段（A）只用 prompt 注入 + 工具可见性做门，**可见性不依赖宿主 rank**。
3. **不重复造发现层**：发现/解析/热加载交给宿主 skill-filesystem（已被 185 个 Hermes 技能与 6 个本机技能验证），我方只做"管理"（创建/改写/归档/导入导出/使用统计）——这正是 Hermes 的做法：它也没让 agent 自研发现层，而是"文件 + 索引 + 工具"。
4. **可降级**：若 preset 级挂载验证失败，方案 C 就退化为 A，不阻塞交付。

**推荐方案的落地形态（P4 目标态）**

```
$DSH_HOME/personal-core/
├── persona/{IDENTITY,SOUL,RELATIONSHIP}.md      # 现有
├── memory.jsonl  projects.json  state.json       # 现有
├── skills/                                       # 新增（agentskills 兼容）
│   ├── <name>/SKILL.md                           # frontmatter: name/description/whenToUse/version/created_by/status
│   ├── <name>/references/*.md                    # 可选
│   ├── <name>/scripts/*.mjs                      # 可选（"自建小工具"正身）
│   ├── .usage.json                               # sidecar，绝不写 frontmatter
│   └── .archive/<name>-<ts>/                     # 只归档不删除
├── cache/skills-index.json                       # 索引缓存（不混进 skills/）
└── pending/skills/<id>/                          # 导入/改写待人工确认（staged）
```

- **工具面（+3，仍全是固定名）**：
  - `assistant_skill`：`op = list|get|create|patch|archive|restore|pin|export|import`（`create/patch` 强制 read-before-write + 体积/描述校验；`description ≤ 80 字`；`name` kebab 且等于目录名）
  - `assistant_skill_run`：跑 `scripts/<x>.mjs`，cwd 固定为技能目录，`node` 绝对路径，超时 60s，stdout ≤ 32KB 截断，**不传环境变量**（沿用 Hermes 的凭据剥离思想）
  - `assistant_skill_index`（可选）：给 UI 用的结构化清单（含 usage/status/宿主是否已加载）
- **prompt**：第 4 个 section `tool:personal-core:skills`，order 8990，内容＝"技能索引（name: 60 字描述）+ 使用纪律 3 条"；变量 `personal_core_skills` 走同一 `variableCache`（按 sessionId 冻结字节）。
- **权限门**：
  1. 工具 `when: isChiefAgent`（沿用 `index.js:181`）；
  2. `fs-guard` 扩一条：`skills/**/SKILL.md|references/**` 的裸写拒绝，提示"用 assistant_skill patch"；`scripts/**` 允许直写但必须 `.mjs/.cmd/.ps1` 且首行有解释器声明；
  3. `assistant_skill_run` 前置检查：脚本路径 realpath 必须在技能目录内（复用 `fs-guard.canonical` 的 realpath 逻辑）；脚本名不得以 `-` 开头；禁 `node --eval`、`-e`、`--experimental-*`；
  4. 导入/导出必须**显式传入 `confirm: true` 且返回 diff 摘要**，默认 dry-run。
- **生命周期**：`active → stale(30 天未用) → archived(90 天)` 自动建议（不自动执行），`pinned` 豁免；UI 显示"上次使用 / 使用次数 / 来源（agent|user|import）"。
- **分享**：`export(op='export', to='user'|'workspace', name)` → 复制到 `~/.dsh/skills/<name>/` 或 `<workspace>/.dsh/skills/<name>/`，返回"将对 N 个会话可见"的警告；import 反向走 `pending/`。
- **UI**：orb 浮窗新增「技能」页（列表 + 详情 + 新建 + 导入/导出 + 归档），复用现有 bundle-v2 client RPC；host 侧只暴露上面 3 个工具 + 1 个只读 `assistant_skill_index`。

### 6.2 分阶段

| 阶段 | 范围 | 验收 |
|---|---|---|
| P4-1（1 天） | `lib/skills/store.js` + `usage.js` + `assistant_skill`(list/get/create/patch/archive) + 第 4 个 prompt section | 建一个技能 → 新开会话 `/skills` 不认但 `{{personal_core_skills}}` 里可见；`patch` 未先读被拒；归档后可 restore |
| P4-2（1 天） | `assistant_skill_run` + fs-guard 扩展 + `pending/` staged 导入导出 | 跑 `scripts/x.mjs` 成功；写 `SKILL.md` 被 guard 拦并给替代提示；import 不 confirm 时 dry-run |
| P4-3（1 天） | UI「技能」页 + 宿主可见性打通（preset 级 skill-filesystem 挂载，失败则保持 prompt-only） | UI 列表与磁盘一致；chief 会话能看到 `<skill_content>` 渲染；非 chief 会话零可见 |

---

## 7. 风险登记

| 风险 | 触发条件 | 缓解 |
|---|---|---|
| R1 双体系困惑 | 用户期望 `/skill-name` 能用，但方案 A 阶段只注入 prompt | UI 明示"仅指挥官会话，不进斜杠命令"；P4-3 打通后更新文案 |
| R2 越权可见 | 直接 `ctx.skills.register` 全局注册 | **禁止**在 P4-1/2 调 `ctx.skills.register`；若调必须 `disable-model-invocation` 或接受全可见 |
| R3 脚本执行面 | `assistant_skill_run` 被注入利用（技能内容来自第三方） | 只跑 `.mjs/.cmd/.ps1`、路径 realpath 校验、无 env 透传、默认 dry-run + 首次执行人工确认（复用 Hermes 的 ask 档思想） |
| R4 prompt 膨胀 | 技能数增长 | 索引硬上限 15 条 / 每条 ≤80 字符 / 超出按 `use_count` 截断并在段尾写"另有 N 个技能用 assistant_skill list 查看" |
| R5 缓存破坏 | 索引每次 assemble 变化 | 沿用 `variableCache`（sessionId → 冻结串），只在 create/patch/archive 后主动失效 |
| R6 目录重复 | 本仓已存在 `lib/lib`、`persona/persona` 重复目录（`plugin-personal-core` 现状） | 新增 `lib/skills/` 前先确认发布包只 `files: ["index.js","lib/","persona/"]`，避免把重复目录带进包 |
| R7 磁盘增长 | 只归档不删 | `.archive/` 保留最近 20 个，其余提示用户手动清理（不做静默删除） |
| R8 文档失真 | `index.js:11` 红线自查仍写"无 tools.guard"，但 `:193-205` 已用 `ctx.tools.guard` 做 fs 写盘门 | P4 动 `index.js` 时顺手改注释，避免后来者按注释误判既有能力 |

---

## 8. 未知项 / 需在实施时验证

1. **preset 级插件挂载能力**：`dsh-skill/lib/index.js:108-117` 声称"被 agent preset 现行组合挂载的插件落在该 preset 的层"，但本机 `cordis.patch.yml` 未见 preset 定义（grep `preset` 只命中一处 `skills` 字样），preset 定义落点未定位（可能在 `~/.dsh/storages/` 或宿主 DB）。→ 实施前置：找 preset 定义文件，验证能否给 chief preset 单独 mount 一个 `dsh-skill-filesystem`（`customSkillDirs=[personal-core/skills]`）。
2. **`ctx.skills` 是否在插件 inject 白名单内**：我方 `inject` 现为 `['systemPrompt','tools','workspaceRegistry','subagents','agents']`（`index.js:33-39`），未含 `skills`；需查宿主 service 名与可选性（若缺席应降级为 A）。
3. **Hermes 技能索引在超大规模下的表现**：本机 185 个 SKILL.md 时索引是否仍稳定、是否分页/截断（只读代码未见分页；`_SKILL_INDEX_*` 常量暗示有截断策略，未逐行确认）。
4. **Hermes 的"技能沙箱"到底有没有**：`SECURITY.md` 明确说没有进程内沙箱；但 `terminal_backends/` 有容器后端，技能脚本经 `terminal` 时是否默认走容器取决于 operator 配置——本机快照未跑起来验证，**不在本文下断言**。
5. **stars/forks 量级**：API 读数异常高（269k/61.5k），未与第三方页面交叉验证；仅用于"取最活跃同名仓库"的判定（已确认 NousResearch/hermes-agent 为官方主仓，无同名分叉混淆）。

---

## 9. 证据索引（按文件）

| 主题 | 文件:行 |
|---|---|
| 技能发现四层 + 30s 缓存 + 索引行 | `hermes-agent/agent/prompt_builder.py`（`SkillEntry`、`_SKILL_INDEX_*`） |
| SKILL.md 解析（`---` 切分 + 目录名=技能名） | `hermes-agent/skills.py:67` 起 |
| 技能读写工具与 manual actions | `hermes-agent/tools/skill_manage.py`、`tools/skill_view.py`（`MAX_SKILL_CONTENT_CHARS=100_000`） |
| 写审批（staged 到 pending/） | `hermes-agent/approval/write_approval.py:1-9`、`:28-31` |
| 安装扫描三档 + 信任表 | `hermes-agent/tools/skills_guard.py:1-9`、`:35-42` |
| Hub 九源 + 信任 rank | `hermes-agent/tools/skills_hub*.py`、`skills_hub_models.py:113` |
| 安装 quarantine/lock/symlink 拒绝 | `hermes-agent/tools/skills_hub_install.py:1-9` |
| 审批门（yolo 冻结/熔断/入口） | `hermes-agent/approval/gate.py:53-56`、`:62-73`；`approval/floors.py:1-8`；`approval/smart.py:1-11` |
| 记忆快照 + 投毒扫描 + 上限 | `hermes-agent/tools/memory_tool.py:1-6`、`:50-52`；`memory_tool_store.py:25`、`:28-31`、`:224-238` |
| 记忆/技能挖掘（read-before-write 强制、禁写清单） | `hermes-agent/agent/background_review.py:1-7`、`:532+`（`_SKILL_REVIEW_PROMPT`、`_DO_NOT_CAPTURE_BLOCK`） |
| 生命周期（usage/curator/pin/lock） | `hermes-agent/tools/skill_usage.py:1-8`；`tools/skill_lock.py:1-10`；`agent/curator.py:1-9` |
| 技能即定时任务（blueprint） | `hermes-agent/cron/skill_blueprints.py:1-6`；`cron/blueprint_catalog.py:1-6`；`cron/jobs.py` `create_job` |
| 信任模型/隔离/凭据/外部面 | `hermes-agent/SECURITY.md:2.2-2.6` |
| 技能编写规范（60 字描述、体积、位置） | `hermes-agent/optional-skills/software-development/hermes-agent-skill-authoring/SKILL.md`（214 行） |
| 宿主技能服务（register/rank/invocation/渲染） | asar `@deepseek-ai/dsh-skill/lib/index.js:17-23`、`:108-117`、`:147-215`、`:298-330`、`:57-81` |
| 宿主文件系统 provider（roots/rank/frontmatter/invocation/监听） | asar `@deepseek-ai/dsh-skill-filesystem/lib/index.js:20-59`、`:92-197`、`:693-718`、`:794-891` |
| 我方工具注册/可见性/prompt 注入 | `plugin-personal-core/index.js:33-39`、`:100`、`:102-150`、`:152-190` |
| 我方写盘门 | `plugin-personal-core/lib/fs-guard.js:11-24`、`:83-105`；`index.js:193-205` |
| 我方记忆工具形状（可照抄的工具定义范式） | `plugin-personal-core/lib/tools/memory.js:30-82` |
| 我方存储布局 | `plugin-personal-core/lib/paths.js:8-40` |
| 我方配置项 | `plugin-personal-core/lib/config-schema.js:8-28` |
| 本机插件挂载点 | `C:\Users\sir_c\.dsh\profiles\desktop\cordis.patch.yml:939-950` |
| 本机用户技能实例（技能带脚本的先例） | `C:\Users\sir_c\.dsh\skills\mroute-dispatch\`（`SKILL.md` 11.8KB + `check.mjs` 5.6KB + `references/`） |

---

## 10. 给 lead 的一句话

Hermes 的做法可以整体照搬形状、但必须换掉三根骨头：**不动态注册工具**（我方工具面固定，小工具＝技能里的 `scripts/*.mjs`）、**不做每轮后 fork 学习**（改收口时提示）、**不全局注册技能**（先用 prompt 注入 + `isChiefAgent` 门，验证 preset 级挂载后再打通宿主发现层）。按 P4-1/2/3 三天节奏可交付，风险集中在"双体系可见性"与"脚本执行面"，两者都能用现有 `fs-guard` + dry-run 确认压住。
