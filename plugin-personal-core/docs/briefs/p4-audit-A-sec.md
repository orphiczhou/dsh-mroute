# P4 独立审计 · A 组（派工治理/权限边界）+ B/C/F 分项（安全 · p4-audit-sec）

verdict: PASS_WITH_FINDINGS（0 blocker / 5 major / 6 minor）

- 审计员：p4-audit-sec（异族模型，只读审计；未修改任何被审文件、未 reload、未调 plugin_manager）。
- 范围：A 组（dispatch 派工治理/权限边界）、B 组（LAN 调度/写口/凭据）、C 组（专属技能/信任模型）、F 组（今日归档过滤）。
- 证据口径：全部结论带 `文件:行` + 代码片段或只读命令输出；宿主侧结论以 asar 内 `@deepseek-ai/dsh-subagent` / `dsh-subagent-spawn-in-process` 运行时 JS 为准。
- 语法卫生：`node --check` 9 个被审文件（dispatch/lan/skills×3/fs-guard/index×2/http-write-api）全部通过（`EXIT=0`）。

## 结论摘要（≤10 行）

1. 宿主「无 per-call 权限/sandbox/工具集参数」属实（宿主源码核对）；插件声明的四层约束中 cwd 白名单/模型白名单/effort 闭集/dispose 语义经源码级核验成立。
2. 但**fs-guard 实际写权限比 docs/18 §4.4 宣称的宽**：已扩到 allow_cwd_roots/全部项目册目录，文档仍说「子会话写项目目录会被拒」——用户会被文档误导低估写面（F-1 major）。
3. 模型可用 `assistant_project add`（无人工门）扩大未来写根集，重载后生效——有条件越权通道（F-2 major）。
4. 技能 D4 信任门两处未闭合：confirm 无人工强制 + confirmed 技能改 description 不回落 pending → 存在绕过人工确认的持久 prompt 注入面（F-3/F-4 major）。
5. `lan.token` 明文进 Config 并在设置页明文显示，违反工作区凭据纪律（ctx.credentials）；docs/19 已自认并列为后续项（F-5 major）。
6. B 组核心安全边界（默认只读、写门双条件、token 只进头、SSRF 收敛、A 侧 fail-closed、审计不含 token/prompt）**全部经代码+单测断言核验成立**。
7. F 组归档过滤：防御式读取退化为旧行为（非清空）、过滤位置正确、不误伤 origin 缺失行、dist/bundle-v2 121/121 哈希一致（本审计独立重算）。
8. 无 blocker：未发现会直接伤用户/泄密/数据丢失/功能不可用的缺陷；major 均为「有条件边界未守/契约不一致」。

## findings

| # | 级别 | 位置(文件:行) | 问题 | 证据（代码片段/命令输出） | 建议 |
|---|---|---|---|---|---|
| F-1 | major | plugin-personal-core/index.js:274-295；lib/fs-guard.js:82-92；docs/18-p4-dispatch.md:10,121 | docs/18 §4.4 称「P4-B 未改 fs-guard……dispatch/run 到项目目录的子会话可以读，但 write_file/edit_file 会被拒」，实现已把 guard 扩到派工目标目录——文档承诺比实际权限窄 | docs/18:121「dispatch/run 到项目目录的子会话**可以读**，但 `write_file/edit_file/...` 会被拒」；实际 index.js:276-289：`// P4-B：chief 子会话 cwd 落在项目目录时写盘必须放行（D5=workspace-write）` `const extraRoots = configuredRoots.length > 0 ? configuredRoots : projectRoots` `ctx.tools.guard(createFsGuard({ assistantWorkspace…, extraRoots, isChief: isChiefAgent }))`；fs-guard.js:88-92 `allowedRoots = [...extraRoots, assistantWorkspace, path.join(homeDir,'personal-core')]` | 更新 docs/18 §4.4/§1-3 为「fs-guard 已含派工目录（D5）」，并在设置页 dispatch 分组写明「子会话可在白名单目录写盘」；或恢复文档口径（guard 收窄） |
| F-2 | major | plugin-personal-core/lib/tools/project.js:96-122；index.js:282-283；lib/tools/dispatch.js:319-325 | 模型可自行扩大自己的写根集：`assistant_project add` 无人工确认门，新项目路径（a）当场进入 dispatch cwd 白名单（live `projects.list()`），（b）插件重载后进入 fs-guard 可写根（extraRoots 是 apply 时快照） | project.js:101-102 `mkdirSync(p, { recursive: true })` + `projects.add(...)`（op=add 工具直调，无 when 之外的门禁）；dispatch.js:319-325 `roots = allow_cwd_roots 非空 ? 配置根 : assistantWorkspace + projectPaths(projects)` 现算；index.js:282-283 `const projectRoots = projects ? projects.list().map(...) : []`（apply 时一次） | `assistant_project add` 增加人工确认（或至少把「新增项目=扩大写面」写进返回与文档）；fs-guard 的 extraRoots 改为 live getter 而非快照，使扩张立即一致地受控 |
| F-3 | major | plugin-personal-core/lib/skills/store.js:636-647；lib/skills/prompt.js:46 | confirmed 技能只改 description 不回落 pending，且 content_hash 同步重算——已确认技能的**注入描述**可被无再确认替换，构成绕过 D4 的持久 prompt 注入面 | store.js:636 `const trustBroken = bodyChanged \|\| scriptsChanged \|\| (previous.status === 'rejected' && (descriptionChanged \|\| tagsChanged))`——confirmed 状态下 descriptionChanged 不触发回落；:642 `content_hash: sha256(skillText)` 重算后新文件 hash 匹配；:645 `confirmed_at: status === 'confirmed' ? (previous.confirmed_at ?? timestamp) : null` 保留；prompt.js:46 `const lines = rows.map((row) => \`- ${row.name}：${row.description || '（无描述）'}\`)` 每回合注入 chief system prompt | description/tags 变更也应触发信任回落（或至少 re-confirm）；注入前对 description 做字符白名单/换行剥离 |
| F-4 | major | plugin-personal-core/lib/skills/tools.js:171-177；index.js:105；lib/tools/dispatch.js:385；docs/20-p4-skills.md:133 | confirm 无人工门禁的技术强制：`op=confirm` 是 chief 模型可直接调用的工具；且 dispatch 派出的子会话同为 chief preset（isChiefAgent 命中），被投毒的派工 prompt 可由子会话自建并自 confirm 技能 → 全局 prompt 持久注入 | tools.js:171-172 `if (op === 'confirm') { const record = skills().confirm(name)`；docs/20:133「confirm 的调用者是指挥官模型，但语义是『转述用户的人工确认』；P4-3 设置页会把确认做成显式按钮，届时 UI 确认是唯一入口」——当前无强制；dispatch.js:385 `agentPreset: 'chief'`，index.js:105 `const isChiefAgent = (agent) => agent?.session?.header?.agentPreset === 'chief'`（技能工具 when 即此判据，子会话同样可见） | P4-3 落地前，把 confirm 改为需要人工确认通道（如生成一次性确认码/设置页待办），或至少在 confirm 返回中强制要求用户提供口令级确认语 |
| F-5 | major | plugin-personal-core/config-schema.js:69-95(73)；lib/tools/lan.js:129,153；docs/19-p4-lan.md:130-131 | `lan.token` 字面值进 Config（profile 明文 + 设置页 volatile 明文显示），违反工作区凭据纪律（AGENTS.md §6「凭据必须 ctx.credentials，禁止进 Config/日志/工具返回」）；docs/19 已自认并建议 `lan.token_ref` | config-schema.js:73 `token: z.string().default('')`（volatile 分组内）；lan.js:129 `const tokenRaw = pick('token', 'lan_token')`、:153 `token: typeof tokenRaw === 'string' ? tokenRaw : ''`；docs/19:130-131「本实现按任务书用 `lan.token` 字面值（…会在配置里留下明文）。建议后续：加 `lan.token_ref` 走 `ctx.credentials`」 | 优先实现 `lan.token_ref` 走 ctx.credentials；过渡期至少把设置页 token 字段改为 write-only 掩码显示 |
| F-6 | minor | plugin-lan-scheduler/lib/http-write-api.js:305-320,322,330 | `GET /health` 免鉴权且**在限流与鉴权之前**短路：未鉴权方可无限轮询，泄漏 pid/uptime/任务计数（绑定私网、无 prompt/task 数据，docs/19:97 明示设计） | :305-320 health 分支先于 :322 `const gate = allowRequest(ip)` 与 :330 token 校验；:315-318 返回 `pid: process.pid, uptimeSec…, counts…, workers…` | health 也过限流（一行顺序调整）；或去掉 pid 字段 |
| F-7 | minor | plugin-personal-core/lib/tools/dispatch.js:214-218 | 继承父路由时不查 `allowed_models` 白名单：显式 provider/model 或 default 兜底才检查；「不填路由=继承父会话」绕过白名单。设计合理但 docs/18 §3 未明示 | :214-218 `if (provider === undefined && model === undefined) { …return null }`（null → spec 无 agentOptions → 子会话继承父路由）；白名单只在 :227-230 的显式路由路径上 | 文档/设置页 hint 明示「白名单只约束显式指定路由的派发」 |
| F-8 | minor | plugin-personal-core/lib/skills/store.js:28,578-586 | Windows 保留名（con/nul）可过技能名正则（`^[a-z0-9][a-z0-9-]{1,40}$` 允许 3 位全小写）；mkdirSync 失败 → create 回滚 fail-closed，无穿越无危害，仅健壮性 | :28 `export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,40}$/`；:578-586 catch 后 `fs.rmSync(created, { recursive: true, force: true })` 回滚 | 名称正则排除保留名集合（con/prn/aux/nul/com1-9/lpt1-9） |
| F-9 | minor | plugin-personal-core/index.js:211；lib/skills/tools.js:85-89 | `createSkillTools` 调用签名错位：index 传单对象 `{ctx,config,homeDir}`，函数签名是 `(ctx, config)` → 内部 `ctx?.logger` 恒 undefined，SkillStore 的警告（如「技能缺 SKILL.md 已跳过」store.js:367）静默丢失 | index.js:211 `const skillTools = createSkillTools({ ctx, config, homeDir })`；tools.js:85 `export function createSkillTools(ctx, config) {`、:89 `new SkillStore({ homeDir, logger: ctx?.logger })` | 改为解包调用 `createSkillTools(ctx, config)` 或在 tools.js 适配单对象形态 |
| F-10 | minor | plugin-personal-core/index.js:254-271 | `assistant_lan` 懒加载 import 失败**静默跳过**（`.catch(() => null)`），工具无声缺失且无日志（对比其他工具注册失败均有 warn/error） | :257 `const lanMod = await import('./lib/tools/lan.js').catch(() => null)`；:258-270 仅在导出存在但注册抛错时 warn | import 失败也 `logger.warn` 一行 |
| F-11 | minor | plugin-personal-core/docs/19-p4-lan.md:68,129；config-schema.js:69-95 | docs/19 §7「config-schema.js 无 lan 分组/设置页未接线」已过时：现已有 volatile lan 分组（含 allow_write/token/base_url 等），设置页可配。文档滞后于代码，非功能缺陷 | docs/19:68「`lib/config-schema.js` 目前**没有 `lan` 分组**」；实际 config-schema.js:69-95 `lan: z.object({ enabled…, allow_write…, token… }).default({...}).volatile()` | 勘误 docs/19 §3 注/§7-4 |

## 已确认正确（带证据）

### A 组（派工治理）

- **A1 宿主确无 per-call 权限/sandbox/工具集参数**（docs/18 §4.1 行号表属实）：
  - 宿主 `D:\DSHarness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-subagent\lib\index.js:3018-3036` `startActivation(spec)` 校验链只有：provider 存在(:3019)、`assertSubagentMaxDepth`(:3021)、`assertCapabilities`(:3022)、父 agent exact-live(:3024)、outputSchema 根 object(:3025)。spec 字段面（:376-389 插件构造处可见）为 provider/label/name/prompt/parent/signal/delivery/cwd/agentPreset/agentOptions/outputSchema/maxDepth——**无 permissionMode/sandbox/toolFilter**。
  - 同文件 :3269-3286 `assertCapabilities` 白名单仅 4 项：agentPreset/agentOptions/outputSchema/depthLimit。
  - 同文件 :355-362 `captureDelegatedPolicyOverrides`：permissionPreset 只继承 `auto`/`danger-full-access`，sandboxMode 继承父显式 override，approvalPolicy 恒 `never`——子会话权限上限=父，无法逐次降权（与插件 note 一致，dispatch.js:424）。
  - `@deepseek-ai/dsh-subagent-spawn-in-process\lib\index.js:19-34`：spawn provider `capabilities = { agentOptions, agentPreset, outputSchema, depthLimit }`，无权限能力项。
- **A2 cwd 白名单无实际绕过**：dispatch.js:260-267 `canonicalPath` = `path.resolve` + `fs.realpathSync.native`（失败回退 resolved，不放宽）；:269-273 Windows 小写归一比较；:275-281 `withinRoot` 要求相等或 `startsWith(root + path.sep)`（防兄弟目录前缀绕过）；:300-308 先 `statSync` 存在性与目录校验。symlink/junction/8.3 短名/`..` 均被 realpath 归一后比较——fail-closed。
- **A3 模型白名单先于 IO/启动**：dispatch.js:362 `resolveRoute`（纯参数，无 IO）先于 :364 `resolveChildCwd`（statSync IO）；白名单 :227-230 `if (cfg.allowed_models.length > 0 && !cfg.allowed_models.includes(key)) fail('E_ROUTE_DENIED'…)`——**空数组=不限**与文档一致；成对校验 :220-221 `if (!provider \|\| !model) fail('E_PARAM', 'provider 与 model 必须成对提供'…)`，空串经 :50-55 `emptyToUndefined` 归一后走同一成对逻辑，严密。已知边界：继承路由不查白名单（见 F-7）。
- **A4 effort 闭集与单给 effort 的 E_PARAM**：dispatch.js:21 `const EFFORTS = ['off','low','high','max']`；:223-226 `if (!EFFORTS.includes(effort)) fail('E_PARAM'…)`；:214-218 无路由且给了 effort → `fail('E_PARAM', '只给 reasoning_effort 无法确定路由'…)`。与文档一致。
- **A5 timeout dispose 语义（源码级补上文档未验证项）**：dispatch.js:399-410 到点 `activation.dispose?.()` best-effort + `timer.unref?.()`；:411-417 `activation.result?.then?.(clearTimer, clearTimer)` 绝不 await、先返回 ok；:418-421 无 timer 也挂 catch 防未处理拒绝。宿主侧：`dsh-subagent/lib/index.js:1878-1884` `close` memoized（`if (activation.closing !== void 0) return activation.closing`）→ 重复 dispose 与自然结算共享同一事务，**不会双重通知**；:2120-2180 `finishDisposal(activation, stop=true)`：local 路径 `activation.handle.agent.cancel({kind:'parent'})`(:2142) → `handle.dispose()`(:2153) → `resident.delete(childId)`(:2165) + `releaseSlot`(:2166) → **单次** `notifySettlement`(:2171) + `subagent/end` 事件 + result.resolve——**无僵尸子会话**。
- **A6 完成通知可与非用户消息区分**：宿主 :485-491 `source = { kind: 'subagent-settled', form: 'notice', summary, stopReason, senderSessionId: childId }`；settlementSummary 文案前缀「Background subagent <name> finished / was stopped before it finished / failed…」(:433-446)；:419-424 注入「Your final answer is delivered automatically… the parent does not receive your full transcript」。模型可凭 source.kind 区分审计/派工通知与用户消息。
- 附：宿主 :3024 父 agent exact-live 检查与 :3025 outputSchema 根 object 校验，插件 spec 均满足（dispatch.js:376-387 构造面）。

### B 组（局域网调度/写口/凭据）

- **B1 工具默认只读、写门双条件**：lan.js:152 `allowWrite: allowWriteRaw === true`（默认 false）；:469-482 `writeGate`：`!cfg.allowWrite` → `E_WRITE_DISABLED`；`cfg.token === ''` → `E_TOKEN_MISSING`。submit/watch/cancel 三个写 op 全部先过 writeGate（:525/:562/:590）。只读 op（status/tasks/nodes）不带 token。
- **B2 token 全泄漏面枚举（结论：只进请求头）**：
  - 来源：仅配置 `lan.token`/扁平 `lan_token`（lan.js:129），A 侧仅 `LAN_SCHED_TOKEN` env（plugin-lan-scheduler/lib/index.js:241，fallback `config.httpApi.token`）。
  - 去向：`authHeaders` :484-486 `{ 'content-type': 'application/json', 'x-lan-token': cfg.token }`——唯一去向。
  - 错误路径：`requestJson` 超时/离线错误只含 `method ${url}` 与 meta.url（:255,:275,:280-282,:292,:295）——URL 由 normalizeBaseUrl 构造、不可能含 token；`httpError`(:204-241) 的 detail 来自 A 侧 payload 的 error/status/message 截断（A 侧 401 响应体仅 `{ok:false,error:'unauthorized'}` http-write-api.js:333）；E_AUTH 文案只提配置键名（:207-212）。
  - 日志/事件：lan.js 全文无 logger 调用、无 ctx.events 发射（:635 `void ctx`）。
  - A 侧审计日志：http-write-api.js:387-398 只记 `at/ip/method/path(仅 pathname,:392)/status/ms/taskId/reason`——不含 token/prompt/query。单测断言：`http-write-api.test.mjs:127`「缺 token/错 token 一律 401，且不回显 token」、:341「审计…不含 prompt 正文与 token」。
- **B3 A 侧写口 fail-closed 核验**：
  - 空 token 拒绝启动：http-write-api.js:404-409 `throw … 'LAN_SCHED_TOKEN is not set: refusing to start write API (fail-closed)'`；非私网 host 拒绝绑定 :410-414（`isPrivateBindHost` 只认 127.0.0.1/::1/10./172.16-31./192.168.，:39-48）。
  - 默认关闭：plugin-lan-scheduler/lib/index.js:236 `writeApiEnabled = writeApiConfig.enabled === true \|\| process.env.LAN_SCHED_HTTP === '1'`；启动失败仅 logger.error 不静默降级监听（:256-259）。
  - 鉴权：:330-334 `x-lan-token` 常量时间比较（:51-57 sha256 定长 + `crypto.timingSafeEqual`）；限流 10/min/IP 在鉴权**之前**（:322 先于 :330，抗 token 爆破）；body 64KB（:26 + :72-101，超限 413 且 connection:close）；prompt ≤20000 字符（:28 + :197-199）；JSON 对象体（:184-190）；`requestTimeout 20s/headersTimeout 5s`(:426-428)；响应 `no-store`+`nosniff`(:166-170)。
  - `GET /tasks/<id>` 不回 prompt/leaseToken：:104-112 `publicTask` 剥离 `const { prompt, leaseToken, ...rest }`（单测 :258-273 断言）；即 lan.js:203 注释「A 侧本来就不返回 prompt」属实。
  - 失败路径无堆栈/内部细节泄漏：:372-386 非 httpError 一律 `{status:500,error:'internal-error'}`。
- **B4 出站面收敛（SSRF）**：lan.js:73-103 `normalizeBaseUrl`——仅 `http:`、拒绝 userinfo/query/hash/路径、`isPrivateHost`(:58-70) 只认 IPv4 字面量私网段+127.0.0.1（不解析 DNS、不接受 localhost；IPv6/十六进制/整数形式经 URL 构造器归一为点分十进制后再判）；:268 `redirect: 'error'`；:294 响应体 256KB 上限；:428-434 prompt 20000 字符上限；`watch/cancel` 的 taskId 经 `encodeURIComponent`(:548,:594) 且 submit 时已过 `TASK_ID_PATTERN`(:40,:436-439)。所有出站 URL（baseUrl/writeBaseUrl/nodes[].baseUrl）全部过 normalizeBaseUrl（:143,:149,:156-158）。
- **B5 docs/19 §7 逐条核对**：①「A 未部署→E_OFFLINE」与代码一致（lan.js:277-282 catch→E_OFFLINE；真机快照 2026-12-09 18:12Z 已记录，本审计未复测网络）✓；②「写口未实测」指真机，但**单测覆盖完整**（http-write-api.test.mjs：鉴权/幂等 409/校验 400·413/限流 429/审计内容/publicTask 剥离/fail-closed 启动/常量时间比较/真实 LanScheduler 集成，:111-428）——文档说法准确但未提单测覆盖；③「设置页未接线」**已过时**（见 F-11）；④「token 明文」属实（F-5）；⑤「写口基址推导」代码核实：lan.js:166-169 `deriveWriteBase` 取 hostname+3093（读基址自定义端口会被替换为 3093，需 `write_base_url` 显式覆盖——与文档一致）；⑥ worker 前置条件（B/C/D 活 agent + standing rule）为调度侧既有约定（plugin-lan-scheduler/AGENTS.md §2），本轮未改。

### C 组（专属技能）

- **C1 路径穿越不可行**：store.js:28 `SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,40}$/`——禁点/斜杠/反斜杠/下划线，`..`、`_../`、绝对路径、超长名全部在 `assertSkillName`(:98-103) 拒绝；脚本名 :109-124 `assertScriptFilename` 单段+扩展白名单+显式 `..`/分隔符拒绝；:322-328 `_assertInside` 双根（skills/skills-trash）严格前缀包含；:315-320 每次写先过 `_guard`（fs-guard 实例，:302-306）。
- **C2 pending 绝不进 prompt、脚本绝不自动执行**：prompt.js:34-44 `indexConfirmed` 只取 `row.executable`（store.js:393 `status === 'confirmed' && contentHash === hash`）；:46 注入行仅 `name + ≤60 字 description`，正文不进 prompt（:21-23 USAGE_HINT「正文不进 prompt」）；store.js/tools.js/prompt.js **全文无 child_process/exec/spawn import**——无执行入口（执行属 P4-2 assistant_skill_run，本轮不存在，docs/20:240）。tools.js:100 工具描述亦声明「本工具不执行任何脚本」。
- **C3 hash 漂移防护**：store.js:392-393 `changed`/`executable` 每次现算；:656-658 confirm 时 `record.content_hash !== hash` → `E_SKILL_CHANGED`——外部手改后不能确认（与 docs/20:75 一致）。create 后默认 pending（:568），read 记使用数（:454-461）。
- **C4 工具可见性**：index.js:215 `ctx.tools.register(tool, { when: ({ agent }) => isChiefAgent(agent) })`（:105 `agentPreset === 'chief'`）——非 chief 会话不可见。旁路=chief preset 的派工子会话同样命中（见 F-4 放大面）。
- **C5 原子写与软删**：:234-248 tmp(pid+随机)+rename、失败清理 tmp；:691-713 delete→`skills-trash/<name>-<ts>`（EXDEV 兜底 cp+rm）；限额（:29-38 目录 200/单文件 256KB/总量 16MB/脚本 20/标签 12）在 :528-550/:545-551 强制。

### F 组（今日归档过滤）

- **F1 防御式读取退化为旧行为而非清空**：dist/host/index.js:3126-3135 `archivedSessionIdSet`：`registry` 缺失/`ctx.get` 抛错/ids 非数组 → 返回**空 Set** → 后续 `.filter((row) => !archived.has(row.sessionId))` 不删任何行 = 旧行为（归档照常显示），**不是清空列表**。✓
- **F2 过滤位置与 origin 缺失行**：dist/host/index.js:3206-3210 `.filter((row) => row.origin !== 'subagent').filter((row) => !archived.has(row.sessionId)).map((row) => summarizeSessionRow(row))`，分组在 :3211 之后——**subagent 过滤后、分组前**✓；`origin === undefined` 的行通过首过滤（`undefined !== 'subagent'` 为真）不被误伤，仅当在归档集才隐藏 ✓。
- **F3 dist/bundle-v2 一致（独立重算）**：本审计 node 纯计算脚本输出 `{"filesA":121,"filesB":121,"onlyACount":0,"onlyBCount":0,"diffCount":0,"diff":[]}`——121/121 哈希一致，无孤儿文件。orb-quota 侧同构修复：`plugin-orb-quota/packages/host/src/staff.ts:86-95`（`archivedSessionIds` 同款防御式读取）+ :143-148（同款过滤链）。

## 未验证项（写明为什么无法在此环境验证）

1. **真机派发闭环**（chief 子会话的工具面实际渲染、子会话 sandbox 根是否随 cwd 移动、完成通知真机到达形态）：需 spawn 真实子会话并交互，只读审计无法执行；docs/17 §9 亦列为未覆盖。本审计以宿主源码级证据替代（A1/A5/A6）。
2. **A 节点写口 3093 部署状态**：本审计禁网络探测（允许命令清单不含网络）；docs/19 已留 2026-12-09 18:12Z ECONNREFUSED 快照，E_OFFLINE 代码路径已核（B5-①）。
3. **设置页 UI 渲染**（lan/dispatch/skills/watch 分组的实际显示、token 掩码与否）：需 GUI 交互；config-schema volatile 字段面已核（config-schema.js:33-125）。
4. **A 侧调度器 worker 前置条件运行时行为**（B/C/D standing rule 生效）：属 plugin-lan-scheduler 既有逻辑非 P4 新增面；本轮只审新增 http-write-api 与工具侧。
5. `node --test` 未跑（lead 派发口径收紧为 node --check/Get-FileHash/纯计算，任务书虽允许跑现有测试）；selfcheck 190/190、lan.test 24 例以文档记录与单测断言面引用为准，未独立复跑。

—— 完 ——
