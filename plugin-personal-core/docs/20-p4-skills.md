# 20 · P4-1 专属技能（Hermes 式）实现说明

> 版本：`plugin-personal-core@0.8.0-p4.0` ｜ 状态：**P4-1 已实现（存储 + 工具 + prompt 段），未接线**（`index.js` / `lib/config-schema.js` 的改动由 lead 合入，见 §10）｜ 2026-12-09
>
> 需求来源：用户 m10313 第 5 项——「给指挥官配置一个技能，能自己创建小工具（文件交换区/内部邮件/论坛等），能分享给其他会话和 DSH，并有单独区域管理这些技能，相当于一部分专属记忆；参考 Hermes Agent」。
> 规划与裁决：`docs/17-p4-plan.md` §4（方案 C：宿主发现层 + 自研管理层）；`docs/briefs/p4-hermes.md`（Hermes 形态调研）。
> 关键裁决：**D4 = 技能首次人工确认之后信任**；**D6 = 挂 `skill` 工具**（A2 已在 chief preset 挂 `skill-filesystem` + `tool-skill`，宿主技能目录 = `~/.dsh/skills`）。

本阶段只做 **P4-1**：存储 + 工具 + prompt section。
P4-2（`skill_run` / staged 导入）与 P4-3（UI 管理区）不在本轮，见 §12。

---

## 1. 设计取舍（为什么是「自研管理层 + 独立目录」）

| 选项 | 结论 | 理由 |
|---|---|---|
| 直接写宿主 `~/.dsh/skills/<name>/` | ❌ 不采用 | 宿主 `skill-filesystem` 发现的是全局技能，会注入所有会话、污染全局；且宿主不提供 pending/确认语义，无法落实 D4。 |
| 自研目录 + 自研工具 + 只读能力 | ✅ 采用 | 技能默认只对指挥官会话可见；首次执行前人工确认；宿主技能体系照常可用（A2 已挂 `skill-filesystem`/`tool-skill`，两者互不冲突）。 |
| 动态注册成宿主工具 | ❌ 不采用 | 与 Hermes 结论一致：技能是「按需读的 SKILL.md + 资源」，不动态注册工具；动态注册会横跨插件重载/工具面板，风险大。 |

「分享给其他会话和 DSH」= SKILL.md 是纯文件，指挥官的普通子会话可经 `assistant_skill op=read` 读到全文；若要提升为全局技能，用户/lead 手工复制到 `~/.dsh/skills/`（本插件不做，见 §12）。

## 2. 目录布局

```
~/.dsh/personal-core/
├── skills/                          # 专属技能根（≤200 个技能目录）
│   └── <name>/                      # name ^[a-z0-9][a-z0-9-]{1,40}$（2–41 位）
│       ├── SKILL.md                 # frontmatter + 正文（≤256KB）
│       ├── scripts/                 # 可选，脚本（只允许 .js/.mjs/.ps1/.py/.md）
│       ├── resources/               # 可选，任意资源文件（≤256KB/个，技能总 ≤16MB）
│       └── STATE.json               # 插件状态：pending/confirmed/rejected + hash + 使用记录
└── skills-trash/                    # 软删回收站（delete 移入，不真删）
    └── <name>-<时间戳>/             # 完整目录快照
```

`skills/` 与 `skills-trash/` 都在 `personal-core/` 内，因此天然落在既有 fs-guard 允许根之内；写操作仍逐次过 `lib/fs-guard.js` 的 `createFsGuard`（见 §9）。

### SKILL.md 格式

```markdown
---
name: exchange-zone
description: 与用户交换文件的小工具：投递、收取、目录约定
version: 1
created: 2026-12-09T10:00:00.000Z
updated: 2026-12-09T10:00:00.000Z
tags: [工具, 文件]
---

# 用途
...
## 脚本
- `scripts/zone.mjs`：`node scripts/zone.mjs list`
```

- `description` 必填，≤200 字；索引只取前 60 字（见 §7）。
- `tags` 支持数组或逗号分隔，≤12 个、每个 ≤40 字。
- 正文可写任意 Markdown；脚本说明建议内联「怎么跑」，因为 prompt 不注入正文。

### STATE.json 字段

| 字段 | 含义 |
|---|---|
| `name` | 技能名（目录名） |
| `status` | `pending`（待确认）｜`confirmed`（已信任）｜`rejected`（人类否决） |
| `content_hash` | 确认时 SKILL.md 的 sha256；与当前文件不符即视为「被外部改动」 |
| `created_at` / `updated_at` | ISO 时间 |
| `confirmed_at` / `rejected_at` | ISO 时间或 null |
| `last_used_at` / `use_count` | 最近 `op=read` 时间与次数（索引排序依据） |
| `source` | 来源：`agent`（指挥官创建；P4-2 导入会追加 `import`） |

**可执行语义**（唯一判定）：`executable = status === 'confirmed' && content_hash === 当前 SKILL.md 的 sha256`。
外部手改 SKILL.md 后 hash 漂移 → `get()` 返回 `changed: true`、`executable: false`，`confirm` 抛 `E_SKILL_CHANGED`（须走 `update` 重新提交、再确认）。

## 3. 工具接口

### `assistant_skill`（仅指挥官会话可见）

| op | 参数 | 行为 |
|---|---|---|
| `list` | 无 | 列全部技能（`[status] name—description`），≤200 条 |
| `create` | `name`、`description`、`content?`、`tags?`、`scripts?` | 写 `SKILL.md` + 可选脚本；状态 `pending`，**首次执行前须 confirm**（D4） |
| `update` | `name` + 要改的字段 | 正文/脚本变 → 回 `pending`、`version+1`；只改 description/tags → 保留原状态 |
| `read` | `name` | 返回 `SKILL.md` 全文 + 状态 + 脚本清单；记一次使用（索引按最近使用排序） |
| `confirm` | `name` | 人工确认（D4）；仅 pending/rejected 可确认；hash 漂移拒绝 |
| `reject` | `name` | 否决信任，回到 `rejected`（文件保留，可再 `update` 后重新确认） |
| `delete` | `name` | 移入 `skills-trash/<name>-<ts>/`，**不真删** |

`scripts` 为数组 `[{ filename, content }]`：`filename` 单段名、扩展名 ∈ `.js/.mjs/.ps1/.py/.md`，`content` 为字符串；有脚本时 `content` 不可省（用于说明怎么跑）。最多 20 个脚本。

### `assistant_skill_index`

无参数。返回注入用索引文本（`[status] name—≤60 字 description`），上限 200 条；空目录返回「技能索引为空」。

### 错误码（工具输出以 `E_*: 中文文案` 形式返回/抛出）

`E_SKILL_NAME`、`E_SKILL_SCRIPT_NAME`、`E_SKILL_PATH`、`E_SKILL_EXT`、`E_SKILL_DESCRIPTION`、`E_SKILL_TAG`、`E_SKILL_EXISTS`、`E_SKILL_LIMIT`、`E_SKILL_FILE_SIZE`、`E_SKILL_TOTAL`、`E_SKILL_NOT_FOUND`、`E_SKILL_CHANGED`、`E_SKILL_GUARD`、`E_SKILL_NOOP`。

## 4. 状态机

```
create ──▶ pending ──confirm──▶ confirmed
   ▲          │  ▲                  │
   │          │  └── update(正文/脚本) ┘
   │          │
   └── update(正文/脚本)      reject ──▶ rejected ──update──▶ pending
                                 │
                    delete ──────┴──▶ skills-trash/（从列表移除）
```

- `pending` 只是「已创建」，**不表示可信**：prompt 不注入，`read` 明示 `可执行：no`。
- `confirmed` 是信任快照：确认时把 SKILL.md hash 记进 STATE.json；之后任何手工改动都会让 `executable` 变 false，直到 `update` 重提 + 再确认。
- `rejected` 保留文件供审阅；`delete` 永远走回收站，不做真删（与 Hermes「不删除只归档」一致）。

## 5. D4 人工确认流程（会话内）

1. 用户口述需求 → 指挥官调用：
   ```
   assistant_skill op=create name=exchange-zone description=… content=…
   ```
   状态 `pending`；工具返回里带「下一步：op=confirm」。
2. 指挥官把**完整 SKILL.md 与脚本**念给用户（`op=read` 输出），明确说「确认后才会被当作可信技能」。
3. 用户明确同意后：
   ```
   assistant_skill op=confirm name=exchange-zone
   ```
   → `confirmed`，从下一次 prompt 组装起进入「专属技能」索引。
4. 用户不同意：`op=reject name=…`（记录否决），或 `op=update` 改完重走 2–3。
5. 会话里可以直接 `node scripts/xxx.mjs` / `pwsh ./scripts/xxx.ps1` 试跑——插件**不会自动执行**任何脚本（见 §8）。

> 记录：`confirm` 的调用者是指挥官模型，但语义是「转述用户的人工确认」；P4-3 设置页会把确认做成显式按钮，届时 UI 确认是唯一入口，工具面保持同一语义。

## 6. prompt 注入（「专属技能」段）

- 变量 `personal_core_skills`，section `tool:personal-core:skills`，order `8990`（在 memory 8970 之后、工具说明之前）。
- 内容：标题「## 专属技能（仅指挥官会话可见）」+ 索引行（`- name：≤60 字描述`，最多 20 条，按最近使用排序）+ 使用提示（「查看全文用 `assistant_skill op=read`；脚本用 pwsh/node 手动执行」）。
- 不注入的情形：非参谋长会话（`isAssistantSession` 为 false）、目录为空、没有 `confirmed` 技能、目录不可读。空串会让宿主丢弃该 section，不污染普通会话。
- 字节稳定：只含 name/description，不含时间戳与使用计数——技能集合不变则注入文本不变，保护 prompt 前缀缓存。

## 7. 与宿主 `~/.dsh/skills` 的关系

| | 本插件专属技能 | 宿主全局技能 |
|---|---|---|
| 位置 | `~/.dsh/personal-core/skills/` | `~/.dsh/skills/` |
| 发现方 | 本插件 `assistant_skill` / prompt 段 | 宿主 `skill-filesystem`（A2 已挂到 chief preset） |
| 可见性 | 仅指挥官会话 | 全 profile 会话 |
| 信任语义 | pending → 人工 confirm → confirmed | 无（文件存在即可用） |
| 删除 | 回收站软删 | 手工删目录 |

两者互不读取：本插件**不扫描** `~/.dsh/skills`，宿主也不扫描 `personal-core/skills`。这样全局技能目录不被自动写入污染，专属技能也不会被其他 profile/会话意外看到。「分享给 DSH」= 用户确认后手工复制（P4-2 再评估导入通道）。

## 8. 安全边界（必须向用户说清）

1. **脚本 = 任意代码**：`scripts/` 里是完整可执行文件，`node`/`pwsh` 跑起来等同用户授权执行任意代码；插件只负责写文件，**永不自动执行**，运行与否由会话/用户在终端决定。风险自担。
2. **pending 不可信**：prompt 不注入；`read` 明示可执行状态；`confirm` 是人类信任决策，不是模型自证。
3. **路径安全**：技能名白名单正则；脚本名单段名（无 `/`、`\`、`..`）且扩展名白名单；所有写操作先过 `fs-guard`（根 = 参谋长工作区 + `personal-core/`），再断言目标位于 `skills/` 或 `skills-trash/` 内。
4. **资源上限**：单技能目录 ≤200、单文件 ≤256KB、技能总 ≤16MB、脚本 ≤20 个、description ≤200 字、tags ≤12。
5. **原子写**：`SKILL.md` / `STATE.json` / 脚本均 tmp+rename，进程崩溃不留半文件（自测覆盖「无 tmp 残留」）。
6. **软删**：`delete` 移入回收站，误删可人工取回。
7. **不联网**：本模块零网络请求。

## 9. 集成接线（lead 在 `index.js` / `lib/config-schema.js` 的改动）

本阶段**未改**这两个文件；以下是精确接线（导出名与 config 键以本文件为准）。

### 9.1 `lib/config-schema.js`

在 `Config` 对象内、`dispatch` 之后加：

```js
/** P4-1 专属技能：assistant_skill 工具 + prompt 索引段总开关。 */
skills_enabled: z.boolean().default(true).volatile(),
```

### 9.2 `index.js`

顶部 import：

```js
import { createSkillTools } from './lib/skills/tools.js'
import { skillIndexSection } from './lib/skills/prompt.js'
```

`SECTION_ORDERS` 增加（若沿用既有写法）：

```js
const SECTION_ORDERS = { identity: 8900, focus: 8950, memory: 8970, skills: 8990 }
```

prompt 注册（放在 `section:memory` 之后，同一 `registerPrompt` 体系；注意用 apply 期已捕获的 `workingDirectory`）：

```js
registerPrompt('variable:skills', () =>
  ctx.systemPrompt.variable('personal_core_skills', (context) =>
    skillIndexSection(context, config, { homeDir, workingDirectory })))
registerPrompt('section:skills', () =>
  ctx.systemPrompt.section({
    name: 'tool:personal-core:skills',
    order: SECTION_ORDERS.skills,
    text: '{{personal_core_skills}}',
  }))
```

工具注册（放在现有 8 工具循环之后，单独 try；`when` 与既有工具一致）：

```js
if (readConfigValue(config?.skills_enabled) !== false && typeof ctx.tools?.register === 'function') {
  try {
    for (const def of createSkillTools({ ctx, config }, config)) {
      const dispose = ctx.tools.register(def, { when: ({ agent }) => isChiefAgent(agent) })
      ctx.effect(() => dispose, `personal-core: ${def.name} tool`)
    }
  } catch (error) {
    logger.error?.(`[personal-core] 技能工具注册失败: ${errorMessage(error)}`)
  }
}
```

> 备选：`lib/skills/prompt.js` 另导出 `registerSkillSection(ctx, config, { homeDir, workingDirectory })`，返回 disposer 数组，可直接 `ctx.effect(() => () => disposers.forEach(fn => fn()))`；任选其一，行为等价。

## 10. 测试与验收

- 新增 `selfcheck/skills.test.mjs`：**14 例**，覆盖名称非法、路径穿越、frontmatter 解析/回写、pending 不可执行、confirm/reject、外部改写 hash 漂移、update 回落 pending、目录上限 200、原子写无 tmp 残留、delete→trash、超大文件、扩展名白名单、prompt 空/pending 不注入/confirmed 注入+描述截断、工具接口。
- `node --test selfcheck/skills.test.mjs` → 14/14 通过。
- 全量 `node --test selfcheck/*.test.mjs` → **150/150 通过**（原 136 + 新增 14）。
- `npm.cmd run check` → exit 0（注意：`scripts.check` 是显式文件清单，**不含** `lib/skills/*.js`；lead 接线时请把三个新文件补进 `check` 清单，或另跑 `node --check lib/skills/store.js && …`）。
- 未验证项：插件未安装/未重启，真实会话里的 prompt 注入与工具可见性需接线后由 lead 真机验证。

## 11. 已知限制

- `read` 把 SKILL.md 全文塞进工具输出（≤100k 字符），超大正文会截断（截断处标注）——足够阅读，不保证可回写。
- 目录上限 200 是「技能目录数」而非「条目数」；达到上限需先 `delete`（进回收站）才能新建。
- `confirm` 只认「当前 hash 与确认时一致」；用编辑器改标题也可能触发 `E_SKILL_CHANGED`（预期行为：改了就要重新确认）。
- 索引排序：confirmed 优先，其次 pending/rejected；组内按 `last_used_at` 降序、再按名称。

## 12. 待办（P4-2 / P4-3）

- **P4-2**：`assistant_skill_run`（显式执行脚本：超时、输出截断、cwd 锁定技能目录、必须 confirmed）；staged 导入（用户粘贴的 SKILL.md → pending，人工确认后才写入）；从 `~/.dsh/skills` 导入的显式通道；`source` 字段扩展。
- **P4-3**：设置页「技能」管理区（列表/状态筛选/预览/confirm/reject/删除/回收站恢复）；技能编辑（frontmatter 表单）；与 settings namespace 的 volatile 字段衔接。
- 长期：技能分享（导出 zip / 导入）、按关键词检索正文、技能版本历史。
