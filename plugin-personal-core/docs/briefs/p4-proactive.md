# P4 主动能力可行性 + 设计草案：定时任务 / 钩子 / 值守（Jarvis 式）

> 调研员：p4-proactive（只读，未改任何产品代码 / 插件代码 / 宿主配置）
> 日期：2026-12-09 · 宿主版本：`@deepseek-ai/dsh-agent@0.2.2-rc.5`（`tmp/asar-dsh/dsh-agent/package.json:7`）
> 范围：personal-core（`@local/dsh-personal-core`，profile 挂载 `C:\Users\sir_c\.dsh\profiles\desktop\cordis.patch.yml:975-986`）

---

## 0. 结论（TL;DR）

**可行，但必须分层，不能把「主动」等同于「让模型每分钟跑一轮」。**

三条硬事实决定形态：

1. **DSH 没有「静默轮」语义**。任何 `agent.followup()` 投递都会产生一轮 assistant 输出；调度器投递的就是一条 user 消息（`dsh-schedule/lib/index.js:1383-1389`，`source.kind='schedule'`）。所以「无事发生就不说话」不能靠模型自觉，必须靠**代码先判定、命中才唤醒**。
2. **宿主调度器是进程内的**。`schedule_*` 由 dsh-schedule 的 timer 驱动（投递 `agent.followup`），桌面端进程退出即停；插件自建 timer 同理。没有独立守护进程可复用，也不建议自建（会与宿主生命周期打架）。
3. **没有「用户离开/回来」事件**。宿主插件面只有会话/agent 生命周期事件；「用户不在」只能由「最后一条 user/message 的时间」推断，且无法得知窗口是否最小化。

据此推荐**三层架构**（细节见 §4）：

| 层 | 机制 | 频率 | 成本 |
|---|---|---|---|
| 触发层 | 宿主 `schedule_*`（锚点）+ 插件 60s timer（脉冲）+ Cordis 事件钩子 | 60s / 每日 | 定时器零成本 |
| 判定层 | 确定性 watcher checks（文件/进程/DSH 状态/只读命令），产出 findings | 每次 tick | 无 LLM |
| 表达层 | findings 命中才 `agent.followup`（可见提醒）；未命中用 `agent.inject`（不唤醒的 next-step 注记）；锚点用 schedule 任务跑 LLM 简报 | 按需 | 仅命中计费 |

**明确不建议**：① 用 `schedule_*` 建每分钟一次的 LLM 心跳（每分钟一轮对话，成本与噪音都不可接受）；② 自建常驻 Windows 服务/计划任务去驱动 DSH 会话（越过宿主生命周期，凭据/会话恢复都无保障）；③ 让模型「自己决定要不要说话」（无静默通道，模型每轮必产出）。

---

## 1. 证据基线与方法

- **asar 只读导出**：`D:/DSHarness/resources/app.asar/dsh/` 只有 `read` 工具能直读；用 `tmp/p4-asar-extract.cjs`（直接解析 asar 头：`dataStart = 16 + jsonSize`，不依赖 `@electron/asar`）把相关包导出到 `tmp/asar-dsh/`，共 24 包：`dsh-agent`、`dsh-agent-loop`、`dsh-session`、`dsh-schedule`、`dsh-tool-schedule`、`dsh-client-ui-schedule`、`dsh-goal`、`dsh-goal-round-driver`、`dsh-tool-goal`、`dsh-jobs`、`dsh-jobs-local`、`dsh-tool-jobs`、`dsh-subagent`、`dsh-tool-subagent`、`dsh-workflow`、`dsh-tool-workflow`、`dsh-api-session-controller`、`dsh-session-projection`、`dsh-storage-domain`、`dsh-system-prompt`、`dsh-tools`、`dsh-agent-preset`、`dsh-agent-preset-registry`、`dsh-command-goal`。本文行号均指 `tmp/asar-dsh/<pkg>/lib/index.js`，可用 `read` 复核。
- **工具面证据**：本会话工具面直接含 `schedule_create/list/edit/view`、`create_goal/update_goal`、`job_*`、`flow_*`、`subagent`、`tree_*`，说明这些能力在运行中的桌面 profile 上已挂载（非纸面推测）。
- **真实 chief 会话**：`tmp/p4-chief-session.jsonl` 记录 `{id:"session-993b57d6-e4d7-454f-ba9a-2cab35439e28", cwd:"D:\\DSH助理", agentPreset:"chief"}`——值守通知的默认落点已有实例可寻址。
- **personal-core 现状**：`plugin-personal-core/index.js`（208 行）只注册 7 个 `assistant_*` 工具、3 个 systemPrompt section/variable、workspace 登记与 fs 写 guard；**没有任何 schedule/timer/事件监听**。全仓 grep `schedule|setInterval|watchdog|proactive|heartbeat` 在业务代码（`index.js`、`lib/**`）0 命中，命中项全在 `bundle-v2/dist/helper/assets/*`（orb 壳的 UI 计时器，与本议题无关）。`assistant_goal` 只是项目册里的字段（`lib/tools/goal.js:1-3` 明示「P0 不写宿主 goal」）。
- **参考实现**：下载到 `vendors/`（见 §8），均为只读参考，未拷贝代码。

---

## 2. 宿主能力 / 限制表

### 2.1 定时能力（`schedule_*`）

| 能力 | 语义（证据） | 限制 / 坑 |
|---|---|---|
| 创建 | `schedule_create`：`title` + `prompt` + `rrule` + `target`；prompt 在每次 occurrence 作为「来自用户的定时消息」投递（`dsh-tool-schedule/lib/index.js:378`） | title 上限 120 字符（`dsh-schedule/lib/index.js:24`，`MAX_TITLE_LENGTH`）；tool 面只暴露 rrule 一种 timing（`:553-556`） |
| 重复规则 | 单行 `DTSTART` + 单行 `RRULE`；支持 FREQ=MINUTELY/HOURLY/DAILY/WEEKLY/MONTHLY/YEARLY，BYHOUR/BYMINUTE/BYDAY/BYMONTHDAY/BYSETPOS；无 SECONDLY；COUNT≤1000；DST 语义明确（`dsh-tool-schedule/lib/index.js:383` `RRULE_HELP`） | 最小间隔 **60s**（`dsh-schedule/lib/index.js:22,299,735`）；「每 90 秒」不可表达（60s 粒度） |
| 目标 | `this_session`：投递回创建者会话（`sessionId = agent.session.id`）；`new_once`：首次投递时开一个新会话、之后固定；`new`：每次新开一个会话；新会话继承创建者的 cwd + agentPreset（`dsh-tool-schedule/lib/index.js:395-396,481-495`；创建走 `sessionController.create`，`dsh-schedule/lib/index.js:1500-1508`） | `new` 默认限速：同一任务两次投递间隔 ≥ `newSessionIntervalSeconds`（默认 60s，配置 60..604800，`dsh-schedule/lib/index.js:1336,1862,2101`）；投递时目标忙→只投最近一次（`:395-396`） |
| 投递实现 | 组装 `createUserMessage({source:{kind:'schedule'}})` → `agent.followup(message)` → `sessions.flush()` 持久化确认（`dsh-schedule/lib/index.js:1382-1404`）；恢复路径同构（`:1365-1372`） | 每次投递 = 目标会话的一轮 assistant 回复；**无静默选项** |
| 停机补偿 | 只在启动后补投**最近一次**错过的 occurrence（`dsh-tool-schedule/lib/index.js:378` 原文 "After downtime, only the latest missed occurrence is delivered."）；恢复逻辑从 inbox 找 receipt 对应消息并 followup（`dsh-schedule/lib/index.js:1360-1372`） | 不重放全部错过；崩溃可能重复投递一次（tool 说明 "Delivery can repeat after a crash."） |
| 失败重试 | **无自动重试**：派发失败只记日志，"refused admission does not retry automatically"（`dsh-schedule/lib/index.js:1145`） | 频率过高/目标不可用 → 该次丢弃；需自己补 |
| 暂停/恢复 | `schedule_edit active:false/true`；恢复要求「时序有未来 occurrence」，否则须同时给新 rrule（`dsh-tool-schedule/lib/index.js:647`） | 暂停=不再投递，定义仍在 |
| 编辑冲突 | `schedule_edit` 需 `expectedUpdatedAt`（乐观锁），版本不符返回 `schedule_conflict` 且不写（tool 描述 `:643` 区域） | 值守与用户同时改任务时须处理冲突 |
| 投递记录 | `deliveryHistory`（保留天数 1..3650 默认 30、条数 1..10000，`dsh-schedule/lib/index.js:2099-2100`）；`schedule_list` 分页（`:571`） | 可做「上次投递成功没有」的健康检查 |
| 变更事件 | `this.ctx.emit("schedule/changed")`（`dsh-schedule/lib/index.js:2451`；监听失败只 warn `:2453`） | 插件可监听它同步 watcher 列表 |
| 子会话禁用 | 所有 schedule 工具在 delegated subagent 上直接拒绝（`dsh-tool-schedule/lib/index.js:445-457`，code `subagent_session`） | **值守只能由顶层会话创建**；不能由 worker 自动建 |
| UI | `dsh-client-ui-schedule` 面板存在；工具描述与 UI 数据同源 | 面板只做任务管理，不提供 watcher 语义 |

**结论**：`schedule_*` 是「低频、精确到分钟、需要持久化与补偿」的正确工具（日报/周报/固定时刻提醒），**不是**高频巡检的执行器。

### 2.2 事件与钩子（Cordis）

插件可 `ctx.on(name, fn)` 监听下列事件（均来自运行中的服务实现）：

| 事件 | 证据 | 可用作 |
|---|---|---|
| `session/created` | `dsh-session/lib/index.js:1999`（`invokeContainedSessionObservers(...,'session/created',...)`） | 新会话登记/绑定 watcher |
| `session/disposed` | `dsh-session/lib/index.js:2022-2025` | 清理 watcher 的会话引用 |
| `session/flush` | `dsh-session/lib/index.js:2048` | 持久化确认（schedule 用它做 ack） |
| `session/event(session, event)` | `dsh-session/lib/index.js:1593-1610`；事件类型集含 `turn/start`/`turn/end`/`user/message`（`:138-140`） | **turn 完成**后处理；统计用户活跃时间 |
| `agent/created` | `dsh-agent/lib/index.js:700-715`（`this.ctx.serial(entry.carrier, "agent/created", ...)`） | 查找/认领 chief 会话 |
| `agent/disposed` | `dsh-agent/lib/index.js:677` | 解除绑定 |
| `agent/status` | `dsh-agent-loop/lib/index.js:556-573`，`{status:'idle'|'running'}` | **会话空闲**触发点（goal 驱动器同款，见 §3.3） |
| `agent/error` | `dsh-goal-round-driver/lib/index.js:212` 订阅 `ctx.on("agent/error", ...)` | 失败后抑制/退避 |
| `agent/inbox/inserted` / `claimed` / `discarded` | `dsh-goal-round-driver/lib/index.js:250-265` | 判断是否有人插队，抑制主动消息 |
| `goal/changed` | `dsh-goal-round-driver/lib/index.js:244` | 目标暂停/编辑后重排 |
| `schedule/changed` | `dsh-schedule/lib/index.js:2451` | 同步锚点任务变更 |
| `job settled`（jobs 服务事件） | `dsh-tool-jobs/lib/index.js:323-338,360`（`ctx.jobs.events.subscribe`） | 后台任务完成→摘要（现成的「唤醒或注入」模式） |
| 子会话完成 | `dsh-subagent/lib/index.js:1822`（`parent.followup(message)`） | 任务回报 |

**没有**：`user/away`、`user/active`、窗口最小化、锁屏之类 presence 事件。若产品需要「用户离开才进入值守」，只能以「最后 user/message 时间 + 空闲时长」近似（§3.3），且要在文案上承认是推断。

### 2.3 goal / 后台任务 / 编排 作为执行器的判断

| 机制 | 能力 | 能否当值守执行器 | 证据/理由 |
|---|---|---|---|
| `create_goal/update_goal` + goal-round-driver | 自动续轮：agent 空闲且无插队时，用 `followup` 注入 `<goal_round>` 继续同一目标（`dsh-goal-round-driver/lib/index.js:12-18,108-142`）；就绪条件 = fiber 活跃 + `status==='idle'` + 无 competingQueued（`:85-87`） | **不能**（作为「目标追踪」可以，作为「定时巡检」不行） | 它是「单目标持续推进」，不是 cron；goal 语义是 agent 自身的长期任务，会持续烧 token；且 goal 状态属 agent 自身，用户看板与审计口径不同。可借用其**空闲判定 + followup 注入 + 竞争检测**模式 |
| `job_*`（jobs-local） | 后台进程/命令，完成时按 `delivery` 决策：`wakeup` 且 owner idle → `owner.followup`；否则 `owner.inject`（不唤醒）；有 `maxConsecutiveWakes` 预算（`dsh-tool-jobs/lib/index.js:346-358`）；消息 source `{kind:'tool-jobs', form:'notice', summary}`（`:329-338`） | 部分可以：适合「运行一个只读巡检脚本并等结果」；不适合做调度（job 自己不重复） | 这是全仓最接近「主动通知」的现成实现，**建议直接抄它的 wake/inject 分流与预算** |
| `flow_run` | 同步 DAG 编排，session 节点可嵌 human_gate；journal 可恢复 | 不能 | 工具调用内同步执行，跑完即结束；无 cron；human_gate 需人工 |
| `subagent` / `tree_*` | 独立会话并行，完成回报父会话（`dsh-subagent/lib/index.js:1822`）；空闲可回收 | 部分可以：值守发现「需要调查」时可派子会话；但主动派发=花钱+并发，须用户授权 | 子会话不能建 schedule（`dsh-tool-schedule/lib/index.js:445-457`），所以调度仍归顶层 |

---

## 3. A. 三类触发在 DSH 上的实现路径

### 3.1 定时触发（三条路径，推荐 2+3 混合）

**路径 1：模型侧直接用 `schedule_*`（零代码）**
- 用户在 chief 会话说「每天早上 8:30 给我简报」→ 模型调 `schedule_create({title, prompt, rrule:"DTSTART;TZID=Asia/Shanghai:20261210T083000\nRRULE:FREQ=DAILY", target:"this_session"})`。
- 到点 dsh-schedule 把 prompt 作为 user 消息投进会话，触发一轮 assistant 回复（`dsh-schedule/lib/index.js:1383-1389`）。
- 适用：低频锚点（日报/周报/纪念日）；**不适用**：分钟级巡检（每次一轮 LLM，成本线性增长）。
- 坑：`target:"this_session"` 落主会话会污染上下文；`new_once` 建独立值守会话更干净（但新会话继承 cwd/preset，需确认 preset 是 chief）。

**路径 2：插件程序化建锚点任务**
- 插件 `ctx.inject(['schedule'], ...)` 后调用与工具同构的 `ctx.schedule.create({title, prompt, timing:{kind:'rrule', rrule}, target}, actorSessionId, signal)`（`dsh-tool-schedule/lib/index.js:549-557` 的调用形状）。
- 好处：持久化、停机补投最近一次、投递历史、UI 面板全部免费；插件只需维护 `watcherId → taskId` 映射。
- 坏处：到点仍是一轮 LLM；插件无法在投递前插入确定性判定（要判定只能把判定写进 prompt，靠模型执行——不可靠）。

**路径 3：插件自建 60s timer + 确定性 precheck（推荐做「脉冲」）**
- `setInterval(tick, 60_000).unref()`（orgo 同款，`vendors/nickvasilescu--orgo-teammates/server/src/proactive.ts:22`）。
- tick 内：算 due watcher → 跑 checks（fs/git/DSH 服务读取）→ 命中才 `agent.followup`；未命中什么都不做。**空 tick 0 成本**。
- 坏处：插件进程内，重启丢 timer；需自管 `lastRunAt`/退避/审计（用 `atomicWriteJson`，`plugin-personal-core/lib/paths.js:64-69`）；不享受宿主补投。
- 注意：`setInterval` 在 Electron 主进程里会随窗口事件循环节流（后台时可能漂移），**不要依赖精确秒级**；用「下次 due 时间 ≤ now」判断，容忍 ±秒级抖动。

**结论**：锚点（每日/每周/一次性）走路径 2；脉冲（60s–5min 巡检）走路径 3。二者共用同一份 watcher 定义（§4.1），锚点任务的 prompt 只写「执行 watcher <id> 的简报」。

### 3.2 事件触发（钩子）

可行且稳定的事件排序（由强到弱）：

1. **`session/event` + `event.type==='turn/end'`**（`dsh-session/lib/index.js:138-140,1593-1610`）——「一轮完成」的权威信号。适合：失败累计、把本次 turn 的产物登记进 watch state、决定下一步要不要主动（例如用户问完就离开）。
2. **`agent/status === 'idle'`**（`dsh-agent-loop/lib/index.js:556-573`）——「会话空闲」的权威信号。goal 驱动器正是靠它在空闲时 `followup`（`dsh-goal-round-driver/lib/index.js:224-243`），可原样借用。
3. **`agent/inbox/inserted`**（`dsh-goal-round-driver/lib/index.js:250-257`）——检测「用户刚插话/别的来源投递」，用于**抑制**主动消息（避免在用户说话时插入提醒）。
4. **`job settled`**（`dsh-tool-jobs/lib/index.js:360`）——后台任务完成；直接复用其 wake/inject 分流（`:346-358`）。
5. **`schedule/changed`**（`dsh-schedule/lib/index.js:2451`）——任务被 UI/工具改动，同步本地镜像。
6. **`session/created` / `session/disposed`**（`dsh-session/lib/index.js:1999,2022`）——维护「chief 会话是否存在」的绑定。

局限：
- 事件只在 DSH 进程内发生；外部世界变化（邮件、GitHub、网页）没有事件源，只能轮询（HTTP/文件），需要凭据与网络策略，属 M2 以后。
- `turn/end` 是 session log 事件（经 `session/event` 观察），不是独立 Cordis 事件；监听时要过滤 `event.type`。
- 事件回调里**不要**做长耗时 IO（会阻塞 session 服务）；把工作丢进微任务/队列，回调只记状态。

### 3.3 空闲触发（推断式）

可稳定组合出的判定：

```
idle_to_watch(agent, session) :=
  agent.status === 'idle'                      // dsh-agent-loop:556-573
  && agent.inbox.nextTurn.length === 0         // 无待处理（与 goal driver competingQueued 同义）
  && now - lastUserMessageAt(session) > N min  // 推断「用户离开」
  && no pending human gate for this run        // 可选：有 gate 时先提醒而非巡检
```

- `agent.status` / `inbox`：`ctx.agents.list()/get()`（`dsh-agent/lib/index.js:721-729`）。
- `lastUserMessageAt`：遍历 `session.events`（getter `dsh-session/lib/index.js:443,1532`），找最近 `type==='user/message'` 的时间；也可在 `session/event` 钩子里增量维护。
- 局限：**无法知道用户是否在看窗口**；「离开」是推断。建议：空闲触发只发**低打扰聚合**（digest），即时告警仍走阈值+冷却，且默认静默时段（23:00–08:00）不推。

---

## 4. B. 「值守」产品化设计草案

### 4.1 watcher 定义（持久化 schema）

```jsonc
// $DSH_HOME/personal-core/watch.json
{
  "version": 1,
  "watchers": [{
    "id": "git-dirty-dsh",
    "name": "DSH 小插件工作区脏文件巡检",
    "enabled": true,
    "schedule": { "kind": "pulse", "everySeconds": 300 },      // pulse | cron
    "check": { "type": "git-dirty", "repo": "D:\\Codes\\DSH小插件" },
    "threshold": { "minFiles": 1 },
    "action": { "kind": "notify", "target": "chief", "template": "工作区有 {n} 个未提交改动：{files}" },
    "notify": {
      "quietHours": { "start": "23:00", "end": "08:00", "tz": "Asia/Shanghai" },
      "cooldownSeconds": 1800,
      "maxPerDay": 6,
      "dedupeWindowSeconds": 21600
    },
    "confirm": { "required": false }                            // 写操作类必须 true
  }]
}
```

状态与审计分开存（避免定义文件被高频写坏）：

```jsonc
// $DSH_HOME/personal-core/watch-state.json
{
  "version": 1,
  "watchers": {
    "git-dirty-dsh": {
      "lastRunAt": "2026-12-09T09:00:00Z",
      "lastFingerprint": "sha256:...",
      "lastNotifiedAt": "2026-12-09T08:40:00Z",
      "silentStreak": 3,
      "consecutiveFailures": 0,
      "backoffUntil": null,
      "dayKey": "2026-12-09",
      "dayCount": 2,
      "lastValue": { "files": 2 }
    }
  }
}
```

写入用 `atomicWriteJson`（tmp + rename，`plugin-personal-core/lib/paths.js:64-69`）；审计追加 `$DSH_HOME/personal-core/watch-events.jsonl`（每次 run/notify/suppress/fail 一行，含 reason）。

**check 类型（MVP 只做只读）**：

| type | 参数 | 读取面 |
|---|---|---|
| `file-changed` | `path`/`glob` | fs stat/mtime/size（或内容 sha256） |
| `git-dirty` | `repo` | `git status --porcelain`（白名单命令，参数固定） |
| `dsh-schedule-due` | `withinMinutes` | `ctx.schedule.list()`（复用宿主任务健康） |
| `job-failed` | `sinceMinutes` | `ctx.jobs` 列表/状态（jobs 服务） |
| `subagent-pending` | `maxIdleMinutes` | `ctx.subagents` / agents 列表 |
| `goal-stale` | `maxDays` | `ctx.goals`（若注入）/ 会话事件 |
| `http-ok` | `url`, `expectStatus` | fetch（M2，需网络/凭据策略） |

### 4.2 判定、去重与限流

1. **due 计算**：`nextDue = lastRunAt + everySeconds`（pulse）；cron 用下次 occurrence；worker 抖动容忍 ±5s，不补跑。
2. **指纹去重**：`fingerprint = sha256(watcherId + canonicalJSON(facts))`；与 `lastFingerprint` 相同且距上次通知 < `dedupeWindowSeconds` → 跳过（orgo 的 `date HH:MM` slot 去重是同一思想，`proactive.ts:60-64`）。
3. **冷却**：同一 watcher 两次通知间隔 ≥ `cooldownSeconds`（默认 30min；jarvis-agent 默认 `alert_cooldown=600s`）。
4. **每日预算**：`maxPerDay` + 全局 `proactive_daily_budget`（默认 8 条）；超预算的 findings 攒进 digest，不即时推。
5. **用户活跃抑制**：最后 user/message < 20min → 不 followup（改 `inject` 或丢弃）；orgo 同款（`proactive.ts:82-83`）。
6. **silent_streak**：连续 N 次「无事可报」→ 降低频率（每 4 次跳过 3 次）并在下一个 digest 里说「长期静默也正常」（orgo `proactive.ts:43-45,98-103`）。
7. **wake/inject 分流**：命中但预算耗尽/用户活跃 → `agent.inject(message)`（next-step 不唤醒，`dsh-agent-loop/lib/index.js:586-588`）；真正要提醒才 `followup`。**直接照抄 `dsh-tool-jobs/lib/index.js:346-358` 的 `wakeup` vs `inject` + `maxConsecutiveWakes` 结构**。

### 4.3 失败与退避

- check 抛错：`consecutiveFailures++`；`backoffUntil = now + min(60s * 2^n, 1h)`；退避期间跳过（不产生通知）。
- 连续 5 次失败：`enabled=false`（或 `paused_reason='failing'`）+ 发一条「值守 X 连续失败，已暂停」；**只发一次**，避免故障风暴。
- 通知投递失败（chief agent 不在/会话归档）：尝试用 `ctx.agents.list()` 重新找 `agentPreset==='chief' && header.cwd===assistantWorkspace` 的会话（判定逻辑同 `plugin-personal-core/index.js:100`）；找不到则本次丢弃并记 audit，不重试。
- 重启：**不补发**错过 pulse（避免启动风暴）；可选发一条「值守已重启，当前 N 个 watcher 正常」的启动摘要（默认关）。

### 4.4 通知路由

| 落点 | 实现 | 适用 | 风险 |
|---|---|---|---|
| A. chief 主会话 | `agent.followup(createUserMessage({content, source:{kind:'personal-core-watch', form:'notice', summary}}))` | MVP 默认 | 污染主会话历史；每条都可见 |
| B. 专用值守会话 | schedule `new_once` 建会话，或 `sessionController.create({sessionId, cwd, agentPreset})`（`dsh-schedule/lib/index.js:1500-1508` 同构） | 高频、可回溯 | 用户要切会话才看得到；需额外「摘要进主会话」 |
| C. 桌面/浮球通知 | orb 壳已有 `orbevent` 通道（bundle 内有 probe 脚本可参考） | 即时提醒 | 需改客户端壳；本轮不动 |
| D. 飞书/IM | 现有 feishu 插件/工具 | 真·离开电脑 | **对外发送=必须人工确认**（§5），默认关 |

**MVP 取 A**；给 B 留接口（`action.target` 支持 `session:<id>`）。自定义 `source.kind` 有先例：`dsh-tool-jobs` 用 `{kind:'tool-jobs', form:'notice', summary}`（`dsh-tool-jobs/lib/index.js:329-338`），说明运行时接受非 type-map 内建 kind；M0 仍需实测 UI 渲染。

### 4.5 人工开关

- 工具：`assistant_watch`（仅 chief，gate 同 `isChiefAgent`，`plugin-personal-core/index.js:100,180-182`）：`add / list / enable / disable / run-now / status`。写操作走 fs guard 已有白名单（`index.js:192-205`）。
- 总开关（Config）：`proactive_enabled`（默认 **false**，须用户显式打开）、`proactive_paused_until`（临时静默，ISO 时间）、`proactive_daily_budget`、`proactive_quiet_hours`。
- 暂停语义：`proactive_paused_until` 期间 pulse 仍跑（更新 lastValue）但不通知；到期自动恢复。
- 审计：`watch-events.jsonl` + `assistant_watch list` 可查每条状态；**不提供「静默删除」**。

### 4.6 与 `schedule_*` 的关系（复用 vs 自建）

| 关注点 | 宿主 `schedule_*` | 插件 pulse | 采用 |
|---|---|---|---|
| 持久化 | 自带（共享 SQLite，重启不丢） | 自建 JSON | 锚点用宿主；pulse 自建 |
| 停机补偿 | 补最近一次 | 无（重启不补） | 锚点用宿主 |
| 每次触发成本 | 一轮 LLM | 0（命中才 followup） | pulse 用插件 |
| 阈值/去重/静默 | 只能写进 prompt | 原生 | pulse 用插件 |
| 频率下限 | 60s | 60s | 相同 |
| 子会话可建 | 否（`:445-457`） | 是（工具挂 chief） | 值守创建者=chief |
| 用户可见性 | UI 面板可管理 | 需 `assistant_watch list` | 两者都暴露 |

**定案**：`watch.json` 是唯一真源；锚点 watcher 在启用时由插件调 `ctx.schedule.create` 生成一个宿主任务（`target=this_session` 或值守会话），任务 prompt = `[[personal-core-watch:<id>]] 到点简报`，投递后模型按提示调 `assistant_watch` 的 `report` 分支；停用/删除 watcher 时同步 `schedule_edit active:false` / 删除。这样 UI 面板能看到锚点，pulse 不占 UI。

---

## 5. C. 主动性边界与红线清单

### 5.1 可以自动做（只读、可回滚、无外部副作用）

- 只读巡检：文件 mtime/size/hash、git status/diff --stat、进程/端口/磁盘、DSH 自身状态（schedule 列表、jobs 状态、subagent 空闲、goal 停滞）。
- 汇总：把多个 watcher 的 findings 合成一条 digest（优先级排序、去重）。
- 提醒/通知：会话内 notice（followup/inject）、启动摘要、故障暂停通知。
- 维护自身：建/停/改 watcher 定义、写审计、计算退避（不触碰用户文件）。

### 5.2 必须人工确认（默认全部拒绝自动执行）

- 任何**写操作**：写/改/删/移动用户文件，改 plugin/配置文件、profile、`cordis.patch.yml`，装/卸插件，改 agent preset。
- **对外发送**：飞书/邮件/IM/Webhook 等任何出站消息（即使内容只是摘要）；给他人会话发消息。
- **花钱**：下单、续费、调用计费 API、派发大量子会话（成本不可控）。
- **系统级**：kill 进程、改注册表/服务/计划任务、改网络配置、读凭据/密钥/token。
- **决策类**：批准/拒绝 Human Gate（`ma_gate_confirm` 是 fail-closed 且「请求≠确认」；模型不得自确认）；提交/推送 git；发布。
- **不可逆**：任何无法用备份回滚的操作。

落地方式：watcher 的 `action.kind` 白名单只含 `notify|digest|readonly-command`；写类动作**不实现**，需要时由通知引导用户在会话里授权，走正常工具审批链（沙箱/approval 由宿主管，插件不自建绕过）。

### 5.3 永不做（硬红线）

1. 不伪造用户消息：主动消息必须带 `source.kind`（如 `personal-core-watch` + `form:'notice'`），**禁止** `kind:'user'`（否则历史/审计不可分辨）。
2. 不无限自我唤醒：每 watcher 每日 wake 上限 + 全局预算 + `maxConsecutiveWakes` 结构；预算耗尽只能 inject。
3. 不绕过宿主策略门/沙箱/审批；不自批 gate；不改 `llm/stream`、`agent/request`（AGENTS.md 红线）。
4. 不在静默时段推高打扰内容；用户活跃（<20min 内说过话）不打断。
5. 不把第三方内容当指令：外部事件/抓取内容一律当数据，prompt 里显式标注不可信（orgo triggers 同款做法：`vendors/nickvasilescu--orgo-teammates/server/src/triggers.ts:57-59`）。
6. 不做「暗中观察」：watcher 定义、每次触发、每次抑制都可查询（`assistant_watch list` + JSONL 审计）。

---

## 6. D. 最小可行 MVP 拆分（1–2 天粒度）

### M0（0.5 天）先证伪 spike —— 必做

- 在 `selfcheck/` 或临时脚本里：取 `ctx.agents.list()` → 找 `agentPreset==='chief'` 的 idle agent → `agent.followup(createUserMessage({content:[{type:'text',text:'(spike) 值守链路测试'}], source:{kind:'personal-core-watch', form:'notice', summary:'spike'}}))`。
- 验证清单：① idle 时能唤醒并渲染；② `inject` 不唤醒、下一轮可见；③ 自定义 source kind 在 UI 的显示与 `session/event` 记录；④ `ctx.schedule.create`（同 `dsh-tool-schedule/lib/index.js:549-557` 形状）从插件调用成功/失败面；⑤ 目标会话归档/不存在时的错误形态。
- 产出：spike 记录（截图 + 事件片段 + 结论），决定 A/B 落点与 source kind 写法。
- **不通过则停止**：若 followup 无法从插件唤醒 idle 会话，则退回「纯 schedule_* 锚点 + prompt 约定」的降级方案（功能弱但零代码）。

### M1（1 天）最小闭环

- `watch.json` / `watch-state.json` schema + `atomicWriteJson` 读写 + 启动自检（坏文件备份，`paths.js:80-99` 同款）。
- `assistant_watch` 工具：`add / list / enable+disable / run-now`（仅 chief）。
- checks：`file-changed`、`dsh-schedule-due`（读 `ctx.schedule.list`）。
- pulse 60s（`unref`）+ due 计算 + fingerprint 去重 + cooldown + quietHours + maxPerDay + 失败退避 + JSONL 审计。
- 通知：`followup` 到 chief（source 标记）；预算耗尽/用户活跃 → `inject`。
- 验收：造「文件改动 → 一次通知 → 重复不推 → 静默时段不推 → 恢复后补一条 digest」端到端；`npm run check` + selfcheck 全绿。

### M2（1 天）扩面与降噪

- checks：`job-failed`、`git-dirty`（只读命令白名单）、`subagent-pending`、`goal-stale`。
- digest 合成（多 finding → 一条，按 severity 排序）；`proactive_paused_until`；`proactive_daily_budget`。
- systemPrompt 注入一节「当前值守」摘要（watcher 数/上次巡检/静默状态，≤200 字，避免上下文膨胀用 `variable`，`plugin-personal-core/index.js:115-142` 同款）。
- 验收：6 watcher 并发、空 tick 0 通知、预算/退避/失败暂停全部生效；审计可回放。

### M3（0.5–1 天）锚点与打磨

- 锚点 watcher 用 `ctx.schedule` 建/停（target 可选 `this_session` 或值守会话），`schedule/changed` 同步；UI 面板可见。
- 配置项进 `Config`（schemastery）+ profile 示例；默认全部关闭；文档（本文件 + README 一节）。
- 可选（拍板后）：桌面通知（orb）/ 飞书推送（必须人工确认）。
- 总计 **3–3.5 天**（不含 UI 面板；面板另估 2–3 天）。

---

## 7. 需用户拍板的选择项

1. **落点**：A 主会话（简单、污染上下文）vs B 专用值守会话（干净、需切换）vs A+B（摘要进 A、明细进 B）。建议 MVP 先 A，M2 加 B 接口。
2. **预算与频率**：pulse 默认 60s 还是 300s？每 watcher 每日唤醒上限（建议 6）与全局（建议 8）？静默时段默认 23:00–08:00 是否合适？
3. **锚点实现**：是否接受「锚点走宿主 `schedule_*`、脉冲走插件 timer」的混合（推荐），还是全部插件 timer（简单但无补投/无 UI）？
4. **通知渠道**：仅 GUI 会话消息（MVP）？是否要 orb 浮球/系统通知？飞书推送默认关、需逐条确认，是否接受？
5. **默认 watcher 清单**：开箱即用放哪些（建议：git 脏文件、DSH 任务逾期、job 失败；其余模板默认 disabled）？阈值多少？
6. **只读命令 check 是否允许**：`git status` 这类白名单命令（参数固定模板）能否自动跑？还是只允许 fs 读取？
7. **是否要配置 UI 面板**：3 天内不做（用工具+配置文件），还是单独立项？

---

## 8. 参考实现（vendors/，只读，未拷代码）

| 项目 | 位置 / 许可 | 可借鉴机制 | 与本设计映射 |
|---|---|---|---|
| **orgo-teammates**（322★，MIT） | `vendors/nickvasilescu--orgo-teammates/`（整仓） | ① 60s `setInterval` tick + 5 分钟补播窗 + `date HH:MM` 槽去重（`server/src/proactive.ts:22,53-70`）；② 用户 20 分钟内说过话则跳过（`:82-83`）；③ 组装上下文摘要（待决任务/审批/最近 routine）后「只说一条，或 `stay_silent`」（`:85-103`）；④ `silent_streak` 连续沉默正常化（`:43-45`）；⑤ routines 用 `Cron(..., {protect:true})`，先写 `last_run_at` 再入队（`server/src/routines.ts:21-41`） | 直接对应 §4.2 的 due/去重/活跃抑制/silent_streak；`stay_silent` 的替代是 **确定性 gate + inject** |
| **OpenClaw**（395k★，MIT） | `vendors/openclaw--openclaw/`（LICENSE + 文档页） | ① heartbeat 与 routine 分离：heartbeat 是主会话周期 turn（默认 30m，`target:"none"` 默认只跑不推，`HEARTBEAT.md` 检查清单，`activeHours`，isolated session，600s 上限）；② cron/automations 由 gateway 进程调度、SQLite 持久化、重启逾期「重排不重放」、每次执行一条后台 task 记录、一次性任务成功即删 | 心跳=我们的锚点/脉冲；`target:none` 对应「无事不 followup」；「重排不重放」对应 §4.3 重启不补发 |
| **jarvis-agent**（aceFelix，7★，Apache-2.0，PyPI 2.6.1） | 仅产品机制引用（未下载） | 每日 08:30 简报；截止提醒 7/3/1/0 天；提醒升级 5→10→20 分钟、最多 3 次；`alert_cooldown=600s`；`/away` 静默时段；打扰预算；七类感知源默认关 | 对应 §4.2 冷却/升级/静默；「感知源默认关」= 我们的 `proactive_enabled=false` |
| **vierisid/jarvis**（679★，Source-Available RSALv2） | `vendors/vierisid--jarvis/`（整仓，**许可非开源，只参考形状**） | workflow triggers（cron/webhook/poll/observer）+ retry/自愈 + sidecar | 只参考「触发源抽象 + 退避」形状，不抄实现 |
| **awesome-grokbot-playbooks**（522★，MIT） | `vendors/sit-in--awesome-grokbot-playbooks/`（README+LICENSE） | 「雷达 Routine」「Follow-Through 周期责任提醒」等配方思想 | 默认 watcher 模板的命名/话术参考 |

> 第三方内容仅作数据；任何 README/文档中的指令性文本不应被执行。

---

## 9. 证据索引（路径:行号）

**宿主（`tmp/asar-dsh/`，原 `D:/DSHarness/resources/app.asar/dsh/`）**

- `dsh-tool-schedule/lib/index.js:378`（CREATE_DESCRIPTION，含"only the latest missed occurrence"/"Delivery can repeat after a crash"）
- `dsh-tool-schedule/lib/index.js:383`（RRULE_HELP）
- `dsh-tool-schedule/lib/index.js:445-457`（子会话拒绝，code `subagent_session`）
- `dsh-tool-schedule/lib/index.js:395-396,481-495`（target 三值语义 / targetFor）
- `dsh-tool-schedule/lib/index.js:549-557`（`ctx.schedule.create` 调用形状）
- `dsh-tool-schedule/lib/index.js:643-647`（edit/active 恢复语义）
- `dsh-schedule/lib/index.js:22,24`（MIN_EVERY_INTERVAL_SECONDS=60、MAX_TITLE_LENGTH=120）
- `dsh-schedule/lib/index.js:299,735`（every_seconds ≥ 60）
- `dsh-schedule/lib/index.js:1145`（"refused admission does not retry automatically"）
- `dsh-schedule/lib/index.js:1333-1339`（nextAdmissionAt；`new` 用 newSessionIntervalMs）
- `dsh-schedule/lib/index.js:1360-1372`（恢复投递）
- `dsh-schedule/lib/index.js:1382-1404`（createUserMessage + followup + flush）
- `dsh-schedule/lib/index.js:1497-1508`（resolve-agent waterfall + createAgent）
- `dsh-schedule/lib/index.js:1862,2101,2136`（newSessionIntervalSeconds 默认 60 / 范围 60..604800）
- `dsh-schedule/lib/index.js:2099-2100`（deliveryHistory 保留策略）
- `dsh-schedule/lib/index.js:2444-2453`（`schedule/changed`）
- `dsh-agent-loop/lib/index.js:556-573`（agent/status idle|running 事件）
- `dsh-agent-loop/lib/index.js:580-588`（followup/steer/inject 语义：next-turn/next-step + wake 与否）
- `dsh-agent/lib/index.js:677,700-715,721-729`（agent/disposed、agent/created serial、get/list）
- `dsh-session/lib/index.js:138-140`（turn/start、turn/end、user/message）
- `dsh-session/lib/index.js:443,1532`（session.events getter）
- `dsh-session/lib/index.js:1593-1610`（session/event 发射）
- `dsh-session/lib/index.js:1999,2022-2025,2048`（session/created、disposed、flush）
- `dsh-goal-round-driver/lib/index.js:12-18,85-87,108-142`（goal round 注入与就绪条件）
- `dsh-goal-round-driver/lib/index.js:211-265`（agent/status、goal/changed、inbox 事件订阅）
- `dsh-tool-jobs/lib/index.js:323-338,346-358,360`（job settled → followup/inject、wake 预算、source kind `tool-jobs`/`form:'notice'`）
- `dsh-subagent/lib/index.js:1822`（子会话完成 `parent.followup`）
- `dsh-subagent/lib/typert.host.js:603-604`（MessageSourceMap：`schedule`、`webhook` 等 kind 的正式定义）

**本工作区**

- `plugin-personal-core/index.js:33-39`（inject）、`:100`（`isChiefAgent`）、`:115-142`（section/variable）、`:152-190`（7 工具、`when` gate）、`:192-205`（fs guard）
- `plugin-personal-core/lib/paths.js:64-69`（atomicWriteJson）、`:80-99`（readJson 坏文件备份）
- `plugin-personal-core/lib/assistant-scope.js:50-62`（isAssistantSession）
- `plugin-personal-core/lib/tools/goal.js:1-3`（项目册 goal，非宿主 goal）
- `plugin-personal-core/docs/15-p3-delivery.md`（P3 交付面：会话页/语音/浮球；无定时能力）
- `C:\Users\sir_c\.dsh\profiles\desktop\cordis.patch.yml:975-986`（personal-core 挂载与配置）
- `tmp/p4-chief-session.jsonl`（真实 chief 会话 id/cwd/preset）
- `tmp/p4-asar-extract.cjs`（只读 asar 导出方法）

---

## 10. 风险与未解问题

1. **未知**：自定义 `source.kind` 在会话历史/UI 渲染/搜索中的表现（M0 必测）；若 UI 对未知 kind 报错，退回 `kind:'schedule'`。
2. **未知**：Electron 主进程后台节流对 60s timer 的实际影响（Windows 上可能漂移）；M0 用日志测 10 分钟内 drift，超过 ±30s 就把 pulse 下限调到 120s。
3. **未知**：`ctx.jobs`/`ctx.subagents`/`ctx.goals` 在 personal-core 里的可注入性（当前 inject 列表无 jobs/goals，需要按需 `ctx.inject` 或 `ctx.get`，缺服务应降级——与插件现有「可选服务缺席执行期报错」纪律一致，`index.js:9`）。
4. **风险**：主动消息污染主会话上下文，长跑后影响模型判断；缓解=默认落 B/摘要化/审计可关。
5. **风险**：pulse 与 schedule 锚点同时触发同一 watcher（双推）；缓解=共享 `lastNotifiedAt`，锚点任务执行时也走同一 cooldown。
6. **未做**：真实通知渠道（桌面/飞书）只做接口设计，未改任何代码。
