# P4 独立审计 · B 组（D 值守 / E 记忆人格 / G 文档一致性 + A/B/C 契约抽查）

verdict: **FAIL**（2 个 blocker；其余 major 9 / minor 8）
审计员：p4-audit-beh（异族模型，只读；未改任何源码、未 reload、未调用 plugin_manager）
审计对象：`plugin-personal-core` 0.9.1-p4.2（`package.json:version`），安装态 = 源码 junction（`%USERPROFILE%\.dsh\profiles\desktop\node_modules\@local\dsh-personal-core` → realpath = 本仓库根，`isSymbolicLink()=true`）
基线命令（本次实跑）：
- `npm.cmd run check` → **exit 0**（29 个 `node --check`，含 `lib/tools/lan.js`、`lib/skills/*`、`lib/watch/*`）
- `node --test selfcheck/*.test.mjs` → **tests 190 / pass 190 / fail 0 / duration 9138ms**
- `devtools/verify-parity.mjs` → `{"filesA":121,"filesB":121,"onlyA":[],"onlyB":[],"diff":[]}`；`pkg versions 0.9.1-p4.2 0.9.0-p4.1 dsh equal true`

## 结论摘要（≤10 行）

1. 190/190 与 check exit 0 为真，但**测试口径与生产接线脱节**：最典型的是 fs-guard 用例断言的是「未传 extraRoots」的旧配置，而生产 `index.js` 已把项目根注入 guard，测试名 `denies writing a project path` 与线上行为相反。
2. docs/17 §9「已交付」有两处**不实**：P4-F 的 `dailyLog/promoteDaily/verifyPersona/personaDiff` 全库零消费方（自研文档 docs/22 已自认）；P4-D 的验收项 `assistant_skill_run` 根本不存在，且「首次执行人工确认」无法强制。
3. 值守是本轮**行为风险最集中**的面：默认开启（文档三处写「默认全关/建议 opt-in」）、加载即写审计、命中后自动创建 `agentPreset:'chief'` 子会话且父会话可回落到任意 `all[0]`、inject 不受 wakes 预算约束、投递文本含攻击者可控文件名。
4. LAN 参数/错误码与 docs/19 基本一致（写门默认关、token 只进请求头），但 token 以**明文**进 Config schema，与 docs/17:42 的 `lan_token_ref` 凭据引用设计冲突（docs/19:130 自认）。
5. 分发物 `bundle-v2` 停在 0.9.0-p4.1，缺 `lib/skills/*`、`lib/tools/{dispatch,lan}.js`、`lib/watch/*` 共 11 个文件；`verify-parity` 只比 `dist`，所以「121/121 diff 0」不等于仓库同步。
6. 文档一致性：README 仍写「七个工具 / 61/61」、config-schema 只列三键；docs/19/20/21 多处「未接线」已过期。
7. 已确认正确的核心机制不少：watch 状态机（静默/去重/日上限/投递失败不消费指纹、失败 60→900s 退避、第 5 次禁用、本地日预算）、LAN 写门与 token 卫生、fs-guard 写路径闭集与 realpath、memory 路径不穿越 + 损坏备份、persona 不静默覆盖。
8. 宿主面（followup/inject 形状、idle chief 真唤醒、timeout 到点 dispose、A 侧 3093）本环境无法真机验证，逐条列在「未验证项」。

## findings

### blocker（宣称功能实际不可用；清零后才可收口）

| # | 级别 | 位置(文件:行) | 问题 | 证据（代码片段/命令输出） | 建议 |
|---|---|---|---|---|---|
| B-1 | blocker | `docs/17-p4-plan.md:103` vs `lib/memory.js:8-9,529,561` / `lib/persona.js:6-8,212,273` | docs/17 §9 写「P4-F 记忆 v2 + 人格只读 \| **已交付** \| …persona hash 校验」，但记忆 v2 的四个公共面（`dailyLog`、`promoteDaily`、`verifyPersona`、`personaDiff`）**全库零调用点**：没有工具入口、没有系统提示消费、没有心跳消费。用户被告知「已交付」，实际拿到的是「lib 里有函数，跑不到」。 | ① 全库调用点 grep（仅匹配到定义与注释）：`memory.js:8-9` 注释「`dailyLog(date, entry)` 写…`promoteDaily()` 把近 7 天…」、`memory.js:529 dailyLog(...)`、`:561 promoteDaily({`、`persona.js:273 export function verifyPersona(homeDir)`、`:212 export function personaDiff(homeDir)`；`index.js`/`lib/tools/*`/`lib/skills/*`/`lib/watch/*` **无命中**。② `lib/tools/memory.js:32 name:'assistant_remember'`、`:86 name:'assistant_recall'` 是仅有的记忆工具；`index.js:170-181` 8 个核心工具中无 daily/promote/persona。③ 自研文档自认：`docs/22-p4-memory.md:200`「现有缺口：目前**没有工具/系统提示消费** `verifyPersona`/`personaDiff`（需 lead 接线，见 §7）」、`:226`「当前无消费方」、`:237`「提醒消费方尚未接线」。 | 二选一：①接线（`assistant_persona_status` 只读工具 + 记忆 recall 时按 drift 加警告行 + 给 daily/promote 各一个 op）；②把 `docs/17:103` 改为「lib 已实现，**未接线**（见 docs/22 §7）」，并把 §9 验收口径补「记忆 v2 仅核心检索接线」。 |

| # | 级别 | 位置(文件:行) | 问题 | 证据（代码片段/命令输出） | 建议 |
|---|---|---|---|---|---|
| B-2 | blocker | `docs/17-p4-plan.md:58,62` vs `lib/skills/tools.js:23,100` | docs/17 承诺并**以之作为验收标准**的 `assistant_skill_run` 不存在；P4-D 却记「已交付（首次执行需人工确认）」。而「人工确认」只是元数据：没有执行入口，`pending` 脚本可被 chief 会话用 `pwsh/node` 直接运行，fs-guard 只拦写类工具、不拦进程执行。 | ① 承诺与验收：`docs/17:58`「`assistant_skill_run`（只跑 `scripts/*.mjs`，realpath 校验、60s、stdout 32KB、剥环境变量）」；`docs/17:62`「验收：…→**`assistant_skill_run` 跑通**→…」。② 代码：`lib/skills/tools.js:23 const OPS = ['list','create','update','read','confirm','reject','delete']`（无 run）；`:100`「**本工具不执行任何脚本，脚本由会话用 pwsh/node 手动运行。**」；`:7`「脚本一律不自动执行（P4-2 的 `assistant_skill_run` 才跑）」。③ 无进程门：`lib/fs-guard.js:11-24` 的 `WRITE_TOOL_NAMES` 只含写盘工具，`pwsh`/`node` 不在其中。④ 自研文档排队：`docs/20-p4-skills.md:240`「**P4-2**：`assistant_skill_run`…」。 | 二选一：①实现 `assistant_skill_run`（限 `scripts/*.mjs`、realpath、60s、截断输出、剥环境变量、必须 confirmed），补一条「pending 技能无法被 run」的自检；②把 `docs/17:62` 验收项与 `:101` 交付口径改为「无执行入口；脚本由人手动运行」，并在 docs/20 §12 标注为验收不满足项。 |

### major（契约不一致 / 边界未守但有条件 / 测试口径失真）

| # | 级别 | 位置(文件:行) | 问题 | 证据（代码片段/命令输出） | 建议 |
|---|---|---|---|---|---|
| M-1 | major | `lib/config-schema.js:100-101`、`index.js:227`、`lib/watch/runner.js:340` | 值守**默认开启**并每次插件加载写一条审计，与三处文档承诺相反：docs/17:70「配置项（默认全关）」，docs/21:344-348「`watch.enabled` 默认 `false`（建议 opt-in）」。 | `config-schema.js:101 enabled: z.boolean().default(true)`；`index.js:227 const watchEnabled = readConfigValue(config?.watch)?.enabled !== false`；`runner.js:340 state.event('watch.started', {…})`（只在 `startWatchLoop` 成功时写）。默认零 watcher 时空转，但只要用户加过 watcher，默认即自动巡检/投递。 | schema 默认改 `false`（或 index 用 `=== true`），docs/17:70 同步；`watch.started` 降为 debug 级或只在首次启动写。 |
| M-2 | major | `lib/watch/runner.js:167-178,199-208`、`index.js:105` | 命中后自动新建值守会话时，`parent` 在未配置 `parent_session_id` 时回落为「第一个 chief，否则 **`all[0]` 任意会话**」；新建的是 `agentPreset:'chief'` 会话（拥有 dispatch/lan/skill 全套工具，注册门只按 preset 判断）。用户不配置也会得到一个挂在随机会话下的 chief 子会话，且 `delivery:'parent'`。 | `runner.js:177 return all.find((a) => a?.session?.header?.agentPreset === 'chief') ?? all[0]`；`:199-208 startActivation({ provider:'spawn', agentPreset:'chief', label:'watch', name, prompt:[…], parent, delivery:'parent', cwd })`；`index.js:105 isChiefAgent = (agent) => agent?.session?.header?.agentPreset === 'chief'`；docs/21:59-60 自认「两者都依赖 lead 接线后一次真机握手」。 | 无显式 `parent_session_id` 且无 chief 会话时**拒绝新建**（记 `deliver_failed` 并告警），不要回落到任意会话；或把 `delivery` 改为不向父会话回传。 |
| M-3 | major | `docs/18-p4-dispatch.md:10,117-127,221`、`selfcheck/fs-guard.test.mjs:14,25-28`、`index.js:283-289` | **文档/自检与生产接线相反**：docs/18 称 fs-guard 只允许写工作区+记忆目录，因此「dispatch 子会话写项目目录会被拒」，并把该结论称为「确定性源码结论」；自检 `denies writing a project path` 之所以绿，是因为它构造 guard 时**没有传 `extraRoots`**；生产 `index.js` 已注入项目根，同一路径写会**放行**。190 绿不能证明「项目内写被拦」。 | 测试：`fs-guard.test.mjs:14 const guard = createFsGuard({ assistantWorkspace: assistant, homeDir: home })`（无 extraRoots）→ `:25-28` 断言 `edit_file` 项目路径被拒。生产：`index.js:283-289 const extraRoots = configuredRoots.length > 0 ? configuredRoots : projectRoots; createFsGuard({ assistantWorkspace, homeDir, extraRoots, isChief: isChiefAgent })`；实现 `fs-guard.js:87-92 allowedRoots = [...extraRoots, assistantWorkspace, homeDir/personal-core]`。docs/18:221「4. **fs-guard 冲突**（§4.4）是确定性源码结论」。 | 加两条用例：`extraRoots` 含项目 → 放行项目内写、不含 → 拒绝；docs/18 §4.4/§221 改为「P4-B 已通过 extraRoots 解冲突（index.js:283-289），写盘放行范围=allow_cwd_roots 或项目册路径」。 |
| M-4 | major | `lib/config-schema.js:69-73`（`token: z.string().default('')`）vs `docs/17-p4-plan.md:42,50`、`docs/19-p4-lan.md:130` | LAN token 以**明文**进入插件 Config / profile 配置文件，与规划里 `lan_token_ref`（凭据引用名，不存密钥）+ `ctx.credentials.get(...)` 的设计冲突；docs/19 §7-5 已自认。请求侧卫生是好的（只进 `x-lan-token`、不进 body/日志/错误），但**存储面**仍不满足规划。 | `config-schema.js:69-73 lan: z.object({ enabled:…, allow_write:…, token: z.string().default('') })`；`docs/17:42 lan_token_ref（凭据引用名，不存密钥）`、`:50 鉴权用 ctx.credentials.get(lan_token_ref)`；`docs/19:130`「本实现按任务书用 lan.token 字面值（…会在配置里留下明文）。**建议后续**：加 lan.token_ref 走 ctx.credentials」。另 `docs/19:68,129` 仍称「config-schema 没有 lan 分组/设置页未接线」，而 schema 已有（`:69-95`）。 | 增 `lan.token_ref` 并优先 `ctx.credentials.get`（token 字面值仅兼容旧配置）；docs/19:68/129 标已接线。 |
| M-5 | major | `bundle-v2/`、`devtools/verify-parity.mjs` | `bundle-v2` 是 **0.9.0-p4.1 陈旧产物**，缺 11 个 P4 文件（`lib/skills/*`、`lib/tools/dispatch.js`、`lib/tools/lan.js`、`lib/watch/*`），`index.js`/`config-schema.js`/`fs-guard.js`/`memory.js`/`persona.js`/`run.js` 均与正本 DIFF；而 `verify-parity` 只 walk `dist/`，所以「121/121 diff 0」不代表仓库同步。若用户按 docs/06-p2.3 安装 bundle-v2，会装到一个**没有 dispatch/lan/skills/watch 的插件**。 | node 只读比对（排除 node_modules/docs/selfcheck/devtools/bundle-v2/tmp）：root 178 文件 vs bundle 147；`dist/` 121/121 一致；bundle 缺 `lib/skills/*`、`lib/tools/{dispatch,lan}.js`、`lib/watch/{state,checks,runner,tools}.js`；DIFF 列表如上。`bundle-v2/package.json` 版本 `0.9.0-p4.1`。当前运行不受影响（装的是源码 junction）。 | 重发 bundle-v2 或直接删除并在 README 标注「分发以 npm pack 为准」；`verify-parity` 扩到 `index.js/lib/dist/client.js/cordis.patch.yml` 并 fail-fast。 |
| M-6 | major | `lib/lib/*`、`persona/persona/*`（随 `package.json` 的 `files:["lib/"]` 打包） | 仓库内存在**陈旧影子副本**：`lib/lib/{config-schema,fs-guard,memory,persona,paths,projects,format,config-value,assistant-scope}.js`、`lib/lib/tools/{brief,goal,memory,project,run}.js`、`lib/lib/voice/*` 与 `persona/persona/{IDENTITY,RELATIONSHIP,SOUL}.md`（node `fs.statSync` 确认真实目录；glob 工具对其无输出）。它们不被任何 import 使用，但会被 `files:["lib/"]` 打进 npm 包，双源易误读/误改。 | `package.json files:["index.js","lib/","persona/","dist/","client.js","cordis.patch.yml"]`；`lib/lib/memory.js` 等与正本并存（大小/内容不同）；测试 import 用 `../lib/memory.js`（正本），影子副本无引用。 | 删除 `lib/lib/` 与 `persona/persona/`；`files` 收敛为显式白名单。 |
| M-7 | major | `lib/watch/checks.js:119-126,165-166`、`lib/watch/state.js:214-224`、`lib/watch/runner.js:75-86,237` | 投递内容是**攻击者可控字符串**直接拼进 `role:'user'` 消息：`fs-changed` 的 `shown` 取 `e.name`（文件名）、`git-dirty` 的 evidence 取 `git status --porcelain` 行（文件名/路径）、summary 含绝对路径；`briefFor` 原样拼接后由 `makeWatchMessage` 以 `role:'user'` + `source.kind:'personal-core-watch'` 投递。watcher 目标若落在他方可写目录（共享盘/下载目录），文件名即可注入提示词。 | `checks.js:119 const shown = entries.slice(0, 8).map((e) => \`${e.name}${…}\`)`；`:126 evidence: […shown].join(' ')`；`:166 evidence: lines.slice(0,8).join(' \| ')`；`state.js:219-224 return [\`[值守] ${title} 命中 · ${summary}\`, \`证据：${evidence}\`, …]`；`runner.js:75-86 makeWatchMessage → { role:'user', content:[{type:'text',text}], source:{kind,form:'notice'} }`。 | evidence 只保留计数/指纹/长度，文件名做 basename 白名单 + 截断 + 转义（或仅在 `run_once` 的人读输出里出现）；`source.form` 已有 notice，建议渲染侧强制标注。 |
| M-8 | major | `lib/watch/runner.js:475-476,252-257`、`lib/config-schema.js:118-124` | 预算只约束 **wake**，不约束 **inject**：`state.budget().wakes < dailyBudget` 决定是否唤醒；预算耗尽后走 `existing.inject(...)`，只 `recordInject()`，而 `injects` 没有任何全局上限。配合 schema 允许 `cooldown_sec:0`、`max_per_day:100`、`interval_sec:60`，单个 watcher 可每日最多 100 次向会话注入消息（无 LLM 唤醒，但会占上下文）。 | `runner.js:475-476 const budget = state.budget(); const wake = budget.wakes < loop.dailyBudget`；`:252-257 if (!existing) return { ok:false … }; existing.inject(makeWatchMessage(brief, result)); state.recordInject()`；schema `:118-124 interval_sec 60..3600 / cooldown 0..86400 / max_per_day 1..100`。 | 增加 `budget.injects` 全局上限（如 = dailyBudget）并纳入状态摘要；docs/21:125 补「inject 也有全局上限」。 |
| M-9 | major | `lib/tools/dispatch.js:30,182,185-186,456`、`docs/18-p4-dispatch.md:29,226` | 子会话 name 规则**三处互斥**：代码正则允许数字开头；docs/18 §9-9 自称「比任务书更严（要求字母开头、禁 lead）」；docs/18 参数表只写「1-32 位小写字母/数字/连字符」；工具描述又写「字母开头」。自检 `9-scout` 用例证明数字开头被接受。 | `dispatch.js:30 const NAME_RE = /^[a-z0-9-]{1,32}$/`；`:185-186 if (name !== undefined && (!NAME_RE.test(name) \|\| name === 'lead')) fail('E_PARAM', …, '1-32 位小写字母/数字/连字符，且不能是 lead')`；`:456 description '…1-32 位小写字母/数字/连字符，字母开头'`；`docs/18:226`「name 规则比任务书字面 `[a-z0-9-]{1,32}` 更严（要求字母开头、禁 lead）」；`selfcheck/dispatch.test.mjs` 断言 `9-scout` 可接受。 | 统一为一种：若真要字母开头 → 正则改 `^[a-z][a-z0-9-]{0,31}$` 并改测试；否则改 docs/18:226 与 `:456` 描述。 |

### minor（文档/健壮性）

| # | 级别 | 位置(文件:行) | 问题 | 证据 | 建议 |
|---|---|---|---|---|---|
| m-1 | minor | `docs/19-p4-lan.md:68,129` | 文档仍写「`config-schema.js` 目前没有 `lan` 分组（禁改面）/设置页未接线」，实际 schema 已有完整 lan 组（含 allow_write/token/base_url/timeout/nodes）。 | `config-schema.js:69-95`；`docs/19:68` 原文「**未接线**：`lib/config-schema.js` 目前**没有 `lan` 分组**」。 | 标「已接线（0.9.1-p4.2）」。 |
| m-2 | minor | `docs/20-p4-skills.md:227-228` | 「全量 150/150」「`scripts.check` 不含 `lib/skills/*.js`」已过期：实测 190/190，check 清单已含 skills/watch/lan。 | `docs/20:227`「**150/150 通过**（原 136 + 新增 14）」、`:228`「`scripts.check` …**不含** `lib/skills/*.js`」；实跑 `npm run check` 输出含 `node --check lib/skills/store.js`；190 全绿。 | 更新为 190 与最新清单。 |
| m-3 | minor | `README.md:90,100,106` | README 工具/自检/配置三处过期：`:90 "# 61/61"`、`:100 "config-schema.js # Config（assistant_workspace / identity_scope / memory_boot_chars）"`、`:106 "tools/ # 七个 assistant_* 工具"`；实际 190、schema 含 dispatch/skills/lan/watch/ui、注册 12 个工具（8 核心 + `assistant_skill`/`assistant_skill_index` + `assistant_watch` + `assistant_lan`）。版本 `:5` 与 `:7`（0.9.1-p4.2 / P4 六项已交付）与 package.json 一致。 | `README.md:90`、`:100`、`:106`；index 注册：`lib/tools/{project,goal,run,continue,memory,brief,dispatch}.js` + `lib/skills/tools.js:94,194` + `lib/watch/tools.js:53` + `lib/tools/lan.js:26 TOOL_NAME='assistant_lan'`。 | README 增补 dispatch/lan/skills/watch 工具行，更新自检数（12 工具）。 |
| m-4 | minor | `docs/21-p4-watch.md:7` | 状态行仍写「**尚未接进 `index.js`、未装插件、未重启宿主**」，实际 `index.js:243-247` 已接且已安装（junction）。 | `docs/21:7`；`index.js:243-247`（`startWatchLoop(ctx, config)`）。 | 改「已接线，真机投递未验证（§13）」。 |
| m-5 | minor | `lib/tools/lan.js:499-500` vs `:655-659` | `op=nodes` 忽略 `node` 参数，但工具 schema 描述「nodes 时只影响展示顺序」；传了也不会生效。 | `:499 async function opNodes(cfg, deps) { const results = await Promise.all(cfg.nodes.map(…)) }`（无 args）；`:655-659 node: { … description: '…nodes 时只影响展示顺序' }`。 | opNodes 支持 node 排序/过滤，或删掉该描述。 |
| m-6 | minor | `lib/tools/lan.js:135-147` | 解析配置时对**全部** nodes 立即 `normalizeBaseUrl`（非法即抛 `E_URL`），导致 `status/tasks` 这类不用 nodes 的 op 也被坏节点配置拖死。 | `:135 const nodesRaw = pick('nodes','lan_nodes')`；`:137-146 nodesRaw.map((node,index) => ({ … baseUrl: normalizeBaseUrl(record.baseUrl ?? …, \`lan.nodes[${id}]\`) }))`（throw 在 map 内，先于 op 分派）。 | 惰性 normalize（仅在 op 用到时）或坏节点降级为 `offline` 标注。 |
| m-7 | minor | `docs/18-p4-dispatch.md:119` | 行号引用漂移：文档引 `lib/fs-guard.js:84` 的 `allowedRoots = [assistantWorkspace, $DSH_HOME/personal-core]` 与 `index.js:193-205`，实际为 `fs-guard.js:87-92`（且已含 extraRoots）与 `index.js:274-295`。 | `docs/18:119`；实际见 M-3 证据。 | 更新行号与语义。 |
| m-8 | minor | `lib/tools/memory.js:134`、`lib/memory.js:392`、`docs/22-p4-memory.md:5.1` | `assistant_recall` 不暴露 `mode`/`markUsed`，恒用 `mode:'hybrid'`、`markUsed:false`，于是「使用即保分」（`touch`/`markUsed`）无入口，衰减只能靠时间推进；返回行 `[:scope/kind/status] text`（`:141-145`）也不回传 `score/why/decay`，用户看不到为何命中。 | `lib/tools/memory.js:134 rows = memory.recall(query, { scope, projectId, limit })`；`lib/memory.js:392 recall(query, { …, mode='hybrid', markUsed=false })`；输出 `:144 [${scopeLabel}/${e.kind}/${e.status}] ${e.text}`。 | 可选加 `args.mode`/`args.mark_used` 与 `--why` 开关（默认关），或在 docs 明示「召回不刷新衰减」。 |

## 已确认正确（带证据）

- **watch 失败/抑制不消费指纹，可重试**：静默 `runner.js:444-450`、去重 `:452-465`、日上限 `:467-472`、投递失败 `:477-483,501-505` 全部只写 `basePatch`（`last_run/fail_count/next_retry_at`），不写 `last_fingerprint/last_notified_at`；仅成功路径 `:484-488` 消费。与 docs/21:198 一致。
- **预算按本地日重置**：`state.js:63-69 localDayKey` 用 `getFullYear/getMonth/getDate`（非 UTC）；`:414-420 ensureBudgetDay` 跨日清零并落盘；`wakes`/`injects` 分列（`:431-441`）。
- **退避与禁用**：`runner.js:88-92` 60/120/300/900 秒封顶；`:403-422` 连续 5 次失败写 `watcher.fail` 并 `enabled:false` + `watcher.disabled` 事件；测试覆盖（不可绕过的 `last_notified_at` 直写会停在下一拍成功才写）。
- **空 tick 零成本**：`runner.js:295-315` 无 due watcher 不调 `runCheck`、不写 `watchers.json`/`budget.json`，`watch.tick` 仅在 notify/inject/fail 时写；`setInterval(...).unref()`（`:334-337`）不阻止宿主退出。唯一固定写盘是启动的 `watch.started`（见 M-1）。
- **LAN 默认只读 + 写门双条件**：`config-schema.js:70-73`（`allow_write` 默认 false、token 默认空）；`lib/tools/lan.js:469-482 writeGate` 缺一即拒（`E_WRITE_DISABLED`/`E_TOKEN_MISSING`）；只读 op（status/tasks/nodes）不经过 `writeGate` 且不带 token。
- **LAN token 卫生**：仅 `authHeaders()`（`lan.js:484-486`）写入 `x-lan-token`；`opSubmit` body 由 `normalizeTask` 生成不含 token（`:527`）；`httpError`（`:204-241`）不回显请求头；自检 lan 24 例含「token 不进 body/输出」「401 时不泄漏 token」。
- **LAN URL 收敛**：`lan.js:73-103 normalizeBaseUrl` 仅允许 `http:`、禁 userinfo/query/hash/非空 path、限私网地址；`requestJson`（`:247-307`）禁重定向、响应 ≤256KB、非 JSON 降级原文。
- **dispatch 白名单先于启动**：`dispatch.js:363-364` 先 `resolveRoute`（含 `allowed_models` → `E_ROUTE_DENIED :228-230`、`provider/model` 成对 `:220-222`、effort 闭集 `:224-226`），再 `resolveChildCwd`，最后 `:376 startActivation`；失败路径 `E_PARAM/E_CWD/E_START` 与 docs/18 §6 表一致。
- **fs-guard 写路径**：`fs-guard.js:94-113` 只拦 `WRITE_TOOL_NAMES`（`:11-24`，含 delete/move）；相对路径按会话 `header.cwd` 解析、`canonical` realpath 后 `within` 判定（Windows 大小写不敏感），`..`/符号链接逃逸用例通过（`fs-guard.test.mjs:30-38`）。
- **skills 状态机与写入安全**：`store.js` 中 pending 不可执行、只有 `confirm` 置 `executable`（含内容 hash），`update` 回落 pending 并清空 hash；name 正则、路径穿越、Windows 保留名、扩展名白名单、200 条上限、原子写、delete→trash 均有 14 例覆盖；prompt 只注入 confirmed 且索引 ≤20 条（`prompt.js:18 order 8990`、`:31-54`）。
- **memory 路径与损坏恢复**：写路径恒为 `personalCoreDir(homeDir)/memory/...`（`memory.js:42,47,52`），daily 文件名由 `dateKeyOf(date)` 生成、`projectId` 只作过滤不拼路径；损坏 JSON 走 `paths.js:77-97` 备份 `file.corrupt-<ts>` 后返回 fallback（不丢数据）。
- **persona 不静默覆盖**：`ensurePersonaFiles` 对已存在文件 `:317 if (fs.existsSync(target)) continue`（只补缺、只在首建写基线 `:328-315`）；`verifyPersona`（`:273-303`）永不抛、漂移只返回 warning 不改写 —— **但无消费方，见 B-1**。
- **0.7/0.3 与半衰真实可复现**：`memory.js:27-30` 权重常量、`:134 hybridScore`、`:431 score = base * statusWeight * decay`、`:457 decayOf`；memory-v2 测试对混合分有精确数值断言、对 `why` 六键有存在断言（`memory-v2.test.mjs:93-116`）。

## 190/190 覆盖了什么、没覆盖什么（G 组第 2 问）

覆盖（按文件）：watch 18（简报/静默/指纹/四服务 check+降级/超时/空 tick/基线/冷却/预算→inject/日上限/退避+禁用/D2 新建参数/轮转/损坏重建/工具增删+run_once/消息 source/stop 幂等）；skills 14（状态机/路径/保留名/上限/原子写/trash/prompt 注入）；lan 24（URL/写门/token 卫生/错误码映射/节点部分离线/扁平 fallback）；dispatch 17（参数/白名单/cwd/E_START/preset/parent 继承）；memory-v2 20 + memory 8；fs-guard 8；persona 9；projects 7；schema 2；p4-shell 18；voice 20 + voice-gesture 18；continue 5；tool-schema-required 2。

未覆盖（关键）：
1. **工具注册门**：没有任何用例断言「非 chief 会话看不到 12 个工具」（`when:isChiefAgent` 只在 `index.js:196-198,209-224,230-241,262` 传参，测试用 fake ctx 直调工厂）。
2. **LAN 写口真实契约**：24 例全部 mock `fetch`；`E_OFFLINE` 只在客户端映射，未测 A 侧 `/tasks` 的 body/限流/绑定地址（A 未部署 3093，见未验证）。
3. **watch 真机投递**：`followup`/`inject` 用 fake agent 收集参数；未验证 idle chief 被唤醒/渲染层能否区分 `source.kind`（docs/21:392 自认）。
4. **技能执行**：无执行器，因此没有「pending 脚本不会被自动执行」「非 chief 不能 run」的断言（无 run 入口，见 B-2）。
5. **记忆衰减有效性**：只断言 `why` 含 `decay` 键（`memory-v2.test.mjs:115-116`），**没有**「旧条目排序更低 / 半衰 30 天影响分数」的数值或时间推进断言。
6. **fs-guard 与 dispatch 的组合**：`fs-guard.test.mjs` 不传 `extraRoots`，无「dispatch 到项目目录后写盘放行」用例（见 M-3）。
7. **配置默认值的语义**：schema 2 例只测 parse/volatile 形状，未断言 `watch.enabled` 默认值、`lan` 组字段默认值是否与文档一致（M-1/M-4 因此漏网）。
8. **index.js 集成**：无「插件加载后 12 工具在活树」的自动化断言（docs/17:108 的口径靠一次真机重载人工核对）。

## 未验证项（写明为什么无法在此环境验证）

1. **宿主是否接受 `{role:'user', content:[…], source:{kind,form,summary}}` 并区分渲染**：需真机 idle chief + followup/inject；本环境只读、不能 reload 插件，docs/21:392-403 亦自认未点火。
2. **timeout_sec 到点 `dispose()` 的真实语义**（是否留僵尸子会话/重复完成通知）：`dispatch.js:399-417` 只 `void activation.result?.then?.(clearTimer, clearTimer)`，真实 dispose 行为在宿主侧，未实测。
3. **宿主没有 per-call 权限/工具集参数**：本次未逐文件核对宿主 asar 的 `startActivation` 签名；仅从插件调用面确认未传任何工具集/权限字段（`dispatch.js:376-389`、`runner.js:199-208`）、`agentPreset:'chief'` 硬编码 → 能力上与文档说法兼容。
4. **dispatch 完成通知的 source 形状**：插件用 `delivery:'parent'`，通知由宿主生成；`source.kind` 是否可区分「派工结果 vs 用户消息」未验证（watch 路径有自定义 source，dispatch/run 没有）。
5. **A 侧 3093 写口**：`docs/19:128` 记录 A 未部署（ECONNREFUSED → `E_OFFLINE`），A 侧 `plugin-lan-scheduler/lib/http-write-api.js` 的鉴权/限流/绑定不在本次可验证面。
6. **设置页渲染**：lan 分组已进 schema，但设置页是否真的渲染出「局域网调度」页签未经 UI 实机抽验（docs/17:110 亦列为未覆盖）。
7. **bundle-v2 安装路径**：未按 `docs/06-p2.3-install-note.md` 实际安装 bundle（会改 profile，超出只读范围）；安装态为源码 junction 已核实。
8. **事件轮转并发**：单进程串行 `appendFileSync`；多实例并发未验证（docs/21:402 自认）。

## 纪律声明

- 本次仅执行只读命令：`npm run check`（29×`node --check`，不写盘）、`node --test selfcheck/*.test.mjs`（测试全部用 `os.tmpdir()`，skills 测试临时改 `DSH_HOME` 后还原）、`node -e` 只读比对（文件哈希/计数）、`Select-String`/`Get-Content`/`read` 读源码与文档；报告为本审计员唯一写盘产物。
- 每条结论均带 `文件:行` 与代码/命令片段；文档与代码冲突时以代码为准并同时给出文档原文。
