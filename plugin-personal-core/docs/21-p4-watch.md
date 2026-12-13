# P4-E 主动工作与值守（M0 spike + M1 实现）

> 版本：`0.8.0-p4.0` · 2026-12-09
> 上游：`docs/17-p4-plan.md` §5（P4-E）、`docs/briefs/p4-proactive.md`（256 行）
> 裁决：**D2 = 专用值守会话 + 60s 心跳**（不占主指挥官会话；仅命中才唤醒）
> 实现：`lib/watch/{checks,state,runner,tools}.js` + `selfcheck/watch.test.mjs`
> 状态：M0 静态结论已定；M1 代码与 22 例自检完成；已接进 `index.js` / `config-schema.js`（`watch.enabled` 默认 false，opt-in），**未装插件、未重启宿主、未做真机唤醒**。

---

## 1. 交付物与边界

| 文件 | 作用 | 是否注册/启动 |
|---|---|---|
| `lib/watch/checks.js` | 六个只读 check + 5s 超时 + 稳定指纹 | 不自动注册 |
| `lib/watch/state.js` | `watchers.json` / `events.jsonl` / `budget.json` 原子写、轮转、损坏备份、简报 | 不自动启动 |
| `lib/watch/runner.js` | `startWatchLoop(ctx, config)` / `stopWatchLoop()`，60s 心跳、判定、投递、退避 | **由 `index.js` 调** |
| `lib/watch/tools.js` | `createWatchTools(ctx, config)` → `[assistant_watch]` | **由 `index.js` 注册** |
| `selfcheck/watch.test.mjs` | 22 例（全部 node:test，无外部依赖） | `npm run selfcheck` |
| `tmp/watch-spike/spike.mjs` | M0 一次性静态断言 + `liveProbe()` 热探针 | 不进包 |

本节点最初**未修改** `index.js` / `config-schema.js`；p4-fix-2 已按 §11 完成接线（`watch.enabled` 默认 false，关闭时仅注册工具、不启动 loop）。

持久面：`$DSH_HOME/personal-core/watch/`（默认 `C:\Users\<user>\.dsh\personal-core\watch\`）
- `watchers.json`：定义 + 每 watcher 运行态 + `meta.watch_session_id`（D2 绑定）。
- `events.jsonl`：append-only 审计；>2MB 轮转为 `events.jsonl.1`（保留一代）。
- `budget.json`：`{day, wakes, injects, per_watcher}`，本地日重置。

---

## 2. M0 spike（先证伪）

### 2.1 方法

宿主进程未开 `--inspect`，且本任务禁止安装临时插件，因此不能从会话内热调 `ctx.schedule.create` / `agent.followup`。采用**静态源码级取证 + 可执行断言**：

1. 用 `tmp/p4-asar-extract.cjs` 从 `D:/DSHarness/resources/app.asar` 提取宿主运行时 JS（内部前缀 `dsh/node_modules/@deepseek-ai/<pkg>/lib/index.js`）。
2. `node tmp/watch-spike/spike.mjs` 对提取文件做 15 条断言，全部 PASS（exit 0）。
3. `spike.mjs` 另导出 `liveProbe(ctx, exec, opts)`：lead 接线后可临时 import 一次，补「idle 会话真被唤醒」与「自定义 source 渲染」的热证据（本任务未执行）。

> 提取文件目录 `tmp/asar-dsh/` 是只读取证副本，不属于产品包。

### 2.2 三问结论（各一句）

| # | 问题 | 结论 | 证据 |
|---|---|---|---|
| ① | 插件内 `ctx.schedule.create` 是否可用 | **可用**：`schedule` 是公开 Cordis Service，`create(request, actorSessionId, signal)` 可从插件调；需自传 actorSessionId 并自守「不自动建写任务」红线 | `dsh-schedule/lib/index.js:2117` `super(ctx,"schedule")`；`:2234` `async create(request, actorSessionId, signal)`；`dsh-tool-schedule/lib/index.js:505` `ctx.inject(["schedule"], …)`；`:552-553` `timing:{kind:"rrule"}` |
| ② | `agent.followup` 对 idle chief 是否唤醒 | **可用**：`followup = send(input,"next-turn",true)`；`send` 入 inbox 并 `wakeDriver`，idle 会话会被唤醒，running 会话排到下一轮不打断 | `dsh-agent-loop/lib/index.js:580-582`（followup）、`:574-579`（send+splice+wakeDriver）、`:583-588`（steer/inject 对照） |
| ③ | 自定义 `source.kind` 是否被渲染 | **运行时接受**：`createMessage` 只 `structuredClone`+freeze，不校验 source；宿主自家 `dsh-tool-jobs` 就用 `source.kind="tool-jobs"`。**渲染面未热验**；简报自带 `[值守]` 前缀，不依赖渲染区分 | `dsh-llm/lib/index.js:39`；`dsh-tool-jobs/lib/index.js:335` |
| ②b | `startActivation` 建 D2 会话的形状 | `prompt` 必须是 content block 数组（`withResultDeliveryGuidance` 直接展开）；`agentPreset` 进 composition；parent 必须是**精确 live agent**；返回含 `childId` | `dsh-subagent/lib/index.js:420-424`、`:1551`、`:3025`、`:1570-1574` |

### 2.3 降级路径（按任务书预留，当前不需要）

- 若 ①不可用 → 纯插件 timer（本实现本来就是 timer，不依赖 schedule）。
- 若 ②不可用 → `agent.inject`（不唤醒）降级；本实现预算耗尽时已用 inject 作为不唤醒通道。
- 若 ③渲染异常 → 未知 kind 退化为普通 user 气泡，`[值守]` 前缀仍可辨识；不改消息形状。

### 2.4 未热验清单（M0 遗留）

见 §13；其中最关键两条：**idle chief 真被 `followup` 唤醒**、**`agentPreset:'chief'` 在真机 `startActivation` 可用**。两者都依赖 lead 接线后一次真机握手。

---

## 3. 架构与调用链

```
setInterval 60s (unref)
  └─ loop.tick()
       ├─ state.reload()                    # 60s 读一次定义，工具新增/删除下一拍生效
       ├─ for watcher:
       │    ├─ enabled? 退避窗口? 到期?     # 否 → 零成本跳过（不调 LLM、不写文件）
       │    ├─ runCheck(kind, watcher, ctxAdapter)   # 5s 超时；只读
       │    ├─ fs-changed 首次 → 建基线（不提醒）
       │    ├─ hit? → 静默 → 去重 → 单 watcher 日上限 → 每日预算
       │    └─ deliver()
       │         ├─ 已有 D2 会话 → agent.followup(消息)   # 唤醒
       │         ├─ 无 → subagents.startActivation(...)    # 新建 chief 子会话
       │         └─ 预算耗尽 → agent.inject(消息)          # 不唤醒
       └─ 失败 → fail_count+1，退避；第 5 次禁用
```

入口（lead 接）：
```js
const { startWatchLoop, stopWatchLoop } = await import('./lib/watch/runner.js')
startWatchLoop(ctx, config)      // 插件 activation 时
stopWatchLoop()                  // dispose 时（幂等）
```

> 注意：`ctx` 是插件上下文（`ctx.get('agents')` / `ctx.get('subagents')` 可用）；`config` 是插件 Config。若 Config 没有 `watch` 块，runner 全部走默认值（不会启动写操作），但**建议按 §11 加 schema 后再启用**。

---

## 4. check 集（全部只读、5s 超时）

| kind | target | hit 语义 | 数据源 / 命令 | 缺失时 |
|---|---|---|---|---|
| `fs-changed` | 目录或文件绝对路径 | 指纹 ≠ `last_fingerprint`；首次视为变化（runner 建基线不提醒） | `fs.statSync` + `readdirSync`（非递归，≤2000 项，文件名+类型+size+mtime） | 目标不可读 → hit=false + 摘要 |
| `git-dirty` | git 仓库绝对路径（缺省 `config.watch.cwd`） | `git status --porcelain` 有输出 | `git -C <cwd> status --porcelain`，`execFile` 只读 | 非仓库/git 缺失 → hit=false + 摘要 |
| `job-failed` | 无 | `ctx.jobs.list()` 中 status ∈ failed/error/errored/rejected | 宿主 jobs 服务（`ctx.get('jobs')`） | 服务缺失 → hit=false「未接线」 |
| `subagent-pending` | 无 | `ctx.subagents.list()` 中 status ∈ running/pending/queued/waiting/starting/active | 宿主 subagents 服务 | 服务缺失 → hit=false |
| `goal-stale` | `{stale_hours?:24}` | active goal 的 `updated_at/last_progress_at/created_at` 超过阈值 | `ctx.goals.list()` | 服务缺失 → hit=false |
| `schedule-due` | `{within_sec?:300}` | active 定时任务 `scheduledAt/next_at` 落在 [now, now+window] | `ctx.schedule.list()`（返回 `{items}` 或数组） | 服务缺失 → hit=false |

约定：
- 返回 `{hit, fingerprint, summary, evidence}`；`fingerprint` = 稳定序列化（键排序）后 sha256。
- **业务缺口不算失败**（服务未接线 / 非 git 仓库 → hit=false）；只有异常/超时才算失败并进入退避。
- `evidence` 恒为单行/短串，最多列 8 条，避免简报膨胀。
- `run_once` 与心跳共用同一套 check；`run_once` 只读执行一次，不改 `last_run/last_fingerprint/预算`。

---

## 5. 判定、预算与退避

### 5.1 每 watcher 状态字段

`id / kind / title / enabled / target / interval_sec / min_interval_sec / quiet_hours / cooldown_sec / max_per_day / hint / last_run / last_fingerprint / last_notified_at / fail_count / next_retry_at / created_at / updated_at`

有效间隔 `effectiveIntervalSec = max(60, interval_sec, min_interval_sec)`；默认 300s。

### 5.2 判定顺序（命中后）

1. **静默时段**：watcher 自己的 `quiet_hours` 优先，否则 `config.watch.quiet_hours`。支持跨夜 `"23:00-08:00"`；不消费指纹（静默结束后仍会提醒）。
2. **fingerprint 去重**：同指纹 + `now - last_notified_at < cooldown_sec` → 跳过；不同指纹立即放行。
3. **单 watcher 日上限**：`notifiedToday(id) >= max_per_day`（默认 6，1..100）→ 跳过。
4. **每日预算**：`budget.wakes >= config.watch.daily_budget`（默认 20）→ 不唤醒，降级 `inject` 到已有值守会话；无会话则记 `deliver_failed`。
5. 通过 → `followup`（已有会话）或 `startActivation`（无会话），计 `wakes`、`per_watcher`、写 `watcher.notify`。

静默/去重/上限只写 `watcher.suppress` + `last_run`，**不写 `last_notified_at`**。

### 5.3 退避与禁用

| 连续失败 | 下次重试 | 事件 |
|---|---|---|
| 1 | +60s | `watcher.fail{backoff_sec:60}` |
| 2 | +120s | `watcher.fail{backoff_sec:120}` |
| 3 | +300s | `watcher.fail{backoff_sec:300}` |
| 4 | +900s | `watcher.fail{backoff_sec:900}` |
| 5 | +900s 且 `enabled=false` | `watcher.fail` + `watcher.disabled` |

成功一拍清 `fail_count/next_retry_at`。退避期间该 watcher 跳过（不重试、不写状态）。`enable` 会清零失败态。

### 5.4 空 tick 零成本

无到期 watcher 时：不调 check、不调 LLM、不写 `watchers.json`、不写 `budget.json`；`watch.tick` 事件也只在有 notify/inject/fail 时写。**唯一固定成本是每 60s 一次内存遍历**。

---

## 6. D2 专用值守会话

### 6.1 绑定顺序

1. `config.watch.session_id`（显式指定）→ `agents.get(id)` 必须 live。
2. `watchers.json.meta.watch_session_id`（上次创建/绑定的会话）→ live 则用。
3. 按标题 `config.watch.title`（默认 `值守`）在 `agents.list()` 里找。
4. 仍没有：
   - 配置了 `config.watch.parent_session_id` → 只在**该 id 精确存在**时 `subagents.startActivation` 新建（见下）；查不到就 `watch.skipped`（`reason=parent_unavailable`），**绝不回落列表首个 agent**。
   - 未配置 parent → 投递到**自身会话**（`ctx.agent` / `agents.current()`）；自身取不到则 `watch.skipped`（`reason=self_unavailable`）。

### 6.2 新建参数（源码级形状已验证）

```js
subagents.startActivation({
  provider: 'spawn',
  // config.watch.target_preset：缺省 'chief'；显式空字符串则**不下发**该键（继承父预设）
  ...(targetPreset ? { agentPreset: targetPreset } : {}),
  label: 'watch',
  name: 'watch',                       // 冲突时重试 watch-<4hex>
  prompt: [{ type: 'text', text: brief }],  // 必须是 content block 数组
  parent,                              // 精确 live agent（config.watch.parent_session_id 必须命中）
  delivery: 'parent',
  cwd: config.watch.cwd || process.cwd(),
})
// 返回 receipt.childId → 写入 meta.watch_session_id
```

### 6.3 已存在会话的投递

```js
agent.followup({
  id: randomUUID(),
  role: 'user',
  content: [{ type: 'text', text: brief }],
  source: { kind: 'personal-core-watch', form: 'notice', summary: result.summary },
})
```
- `role:'user'` 是宿主消息 API 的必填角色，**不是伪造用户发言**：`source.kind` 恒为 `personal-core-watch`，渲染/审计可区分。
- running 会话不会被中断（next-turn 队列），idle 会话会被唤醒。
- 预算耗尽时改 `agent.inject(...)`（同形状，不唤醒）；`inject` 只在已有会话时可用，不新建。

### 6.4 简报格式（固定四行）

```
[值守] <title> 命中 · <summary>
证据：<evidence 或 （无）>
处置建议：<watcher.hint 或按 kind 默认句>
（自动巡检，未执行任何写操作）
```

### 6.5 失败

任何一步（找会话/新建/followup/inject）失败：只写 `watcher.deliver_failed` + warn，**绝不把异常抛给宿主**；不消费指纹/预算，下一拍可重试。
目标解析失败（parent 配置失效 / 自身会话不可得）单独记 `watch.skipped`（`reason=parent_unavailable|self_unavailable`），同样**不派发、不消费指纹**，并计入 tick 摘要的 `skipped`。

---

## 7. 数据文件与审计

### 7.1 `watchers.json`

```json
{
  "version": 1,
  "watchers": [ { "id": "docs", "kind": "fs-changed", "title": "docs", "enabled": true,
    "target": "D:\\repo\\docs", "interval_sec": 300, "min_interval_sec": 60,
    "quiet_hours": {"start":"23:00","end":"08:00"}, "cooldown_sec": 1800,
    "max_per_day": 6, "last_run": "...", "last_fingerprint": "...",
    "last_notified_at": "...", "fail_count": 0, "next_retry_at": null,
    "created_at": "...", "updated_at": "..." } ],
  "meta": { "watch_session_id": "..." }
}
```

原子写：`watchers.json.tmp-<pid>` → rename（复用 `lib/paths.js:atomicWriteJson`）。
损坏：`readJson` 自动备份 `watchers.json.corrupt-<ts>`，重建空定义并 warn；budget 同理。

### 7.2 事件表（`events.jsonl`，append-only）

| type | 关键字段 | 何时 |
|---|---|---|
| `watch.started` | interval_ms, daily_budget, home_dir | startWatchLoop |
| `watch.stopped` | reason | stop |
| `watch.tick` | checked/hit/notified/injected/suppressed/failed/baseline, tickAt | 有 notify/inject/fail 的 tick |
| `watcher.add` | id, kind, updated | 工具 add |
| `watcher.remove` | id | 工具 remove |
| `watcher.enable` / `watcher.disable` | id | 工具启停 |
| `watcher.baseline` | id, fingerprint, summary | fs-changed 首次建基线 |
| `watcher.notify` | id, session_id, via(followup/spawn), fingerprint, summary | 成功唤醒 |
| `watcher.inject` | id, fingerprint, summary | 预算耗尽降级 |
| `watcher.suppress` | id, reason ∈ quiet_hours/dedupe/max_per_day, fingerprint | 命中但拦下 |
| `watcher.fail` | id, fail_count, backoff_sec, error | check 异常/超时 |
| `watcher.disabled` | id, fail_count, reason | 连续 5 次失败 |
| `watcher.deliver_failed` | id, error, wake | 投递失败 |

每行 `{ts, type, ...}`；轮转上限 `config.watch.max_events_bytes`（默认 2MB），只保留 `events.jsonl.1` 一代。

### 7.3 `budget.json`

```json
{"day":"2026-12-09","wakes":3,"injects":1,"per_watcher":{"docs":{"day":"2026-12-09","count":2}}}
```
本地日切换自动清零（`ensureBudgetDay`）；`wakes` 是唤醒预算，`injects` 单列（不占用 wakes）。

---

## 8. `assistant_watch` 工具

`createWatchTools({ctx, config})` 返回 `[tool]`，**不自行注册**。

| op | 必填 | 行为 |
|---|---|---|
| `list` | — | 列 watcher（含有效间隔/今日已提醒次数/失败态） |
| `add` | id, kind | 新增或覆盖（同 id 覆盖定义，保留运行态）；`fs-changed`/`git-dirty` 必须给 target；`interval_sec>=60`；`quiet_hours` 严格校验 |
| `remove` | id | 删除 |
| `enable` / `disable` | id | 启停；enable 清失败态 |
| `run_once` | id | 立即执行一次 check 并返回 `{hit,fingerprint,summary,evidence,text}`；**不唤醒、不改状态/预算** |
| `events` | — | 最近 N 条审计（默认 20） |
| `status` | — | loop 运行态 + 预算 + 定义数 |

示例：
```
assistant_watch op=add id=docs kind=fs-changed target=D:\Codes\DSH小插件\docs interval_sec=300 \
  quiet_hours="23:00-08:00" cooldown_sec=1800 max_per_day=6
assistant_watch op=run_once id=docs
assistant_watch op=status
```

`add` 只做参数校验与持久化；**不会启动/停止 loop**（loop 由插件生命周期管）。

---

## 9. 红线清单（逐条落到实现）

| 红线 | 本实现 |
|---|---|
| 自动只读巡检/汇总/提醒 | 六个 check 全只读；无写业务文件/改配置/对外发送/花钱/批 gate 代码路径 |
| 写文件/改配置/对外发送/花钱/批 gate 必须人工 | 值守定义写入只限 `watch/` 目录；投递只是提醒，不含任何自动动作 |
| 永不伪造 user 消息 | 恒带 `source.kind='personal-core-watch'` + `form:'notice'`；`role:'user'` 仅为宿主 API 角色 |
| 不无限自唤醒 | 60s 最小间隔 + 每日 `wakes` 预算（默认 20）+ 单 watcher `max_per_day` + 连续失败 5 次禁用 + 静默时段 + 冷却 |
| 不改产品既有文件 | 未改 `index.js`/`config-schema.js`/`cordis.patch.yml`/既有 `lib/tools/*.js` |
| 不装插件不重启 | 本节点未执行安装/重启；只跑 node 自检 |

---

## 10. 自检与证据

```powershell
cd plugin-personal-core
node --test selfcheck/watch.test.mjs     # 22/22 pass
node --test selfcheck/*.test.mjs         # 209/209 pass
npm.cmd run check                        # exit 0
node ..\tmp\watch-spike\spike.mjs        # 15 条静态断言 PASS
```

22 例覆盖：
1. 简报格式；2. 静默时段跨夜/非跨夜/非法；3. fs-changed 指纹变化/不变；4. 四个服务型 check 命中+缺失降级；5. check 超时；6. 空 tick 零成本；7. fs-changed 首次基线+变更唤醒+无变化不唤醒；8. 冷却后再次提醒；9. 静默 suppress；10. 每日预算降级 inject；11. 单 watcher 日上限；12. 退避 60/120/300/900 + 第 5 次禁用；13. D2 startActivation 参数（显式 parent + preset）；14. 事件轮转；15. 损坏 JSON 备份；16. 工具增删启停 + run_once 无唤醒；17. 消息 source 形状；18. stop 幂等；19. parent_session_id 失效→skipped（parent_unavailable，不回落首个 agent）；20. 未配置 parent→投递自身会话；21. 自身会话不可得→skipped（self_unavailable）；22. target_preset 空值→startActivation 不下发 agentPreset。

`npm run check` 当前脚本未包含 `lib/watch/*`（本任务不改 `package.json`），因此另外跑了 `node --check lib/watch/{checks,state,runner,tools}.js`（exit 0）。

---

## 11. 接线清单（lead 接）

### 11.1 导出契约

| 从 | 导出 | 用途 |
|---|---|---|
| `lib/watch/runner.js` | `startWatchLoop(ctx, config) → loop` | 启动 60s 心跳 |
| | `stopWatchLoop() → boolean` | dispose 时停（幂等） |
| | `runOneWatcher(loop, watcher, nowMs)` | 单拍（测试/调试） |
| | `getWatchLoopStatus()` | `assistant_watch op=status` |
| | `buildCheckContext(ctx, config)` | check 适配层 |
| | `makeWatchMessage(text, result)` | 消息形状 |
| | `backoffSeconds(n)` / `BACKOFF_SECONDS` | 退避 |
| `lib/watch/tools.js` | `createWatchTools({ctx, config}) → [tool]` | 注册 `assistant_watch` |
| `lib/watch/state.js` | `WatchState` / `briefFor` / `isQuietHours` / `normalizeWatcher` / `watchersFile` / `eventsFile` | 工具/测试 |
| `lib/watch/checks.js` | `CHECK_KINDS` / `runCheck` / `withTimeout` / `fingerprintOf` | 工具/测试 |

### 11.2 建议的 `index.js` 接线（本节点未执行）

```js
import { startWatchLoop, stopWatchLoop } from './lib/watch/runner.js'
import { createWatchTools } from './lib/watch/tools.js'

// activation 内：
ctx.effect(() => {
  const enabled = readConfigValue(config?.watch)?.enabled === true   // 默认 false：opt-in
  if (!enabled) {
    logger.debug?.('[personal-core] 值守已关闭（opt-in）')
    return () => {}
  }
  const tools = createWatchTools({ ctx, config })
  for (const tool of tools) ctx.tools.register(tool)     // 与现有 registerTools 同风格
  startWatchLoop(ctx, config)
  return () => stopWatchLoop()
})
```

> 以上为示意；实际 `index.js` 已按此接线（关闭时不注册 watch 工具、不启动 loop，只记 debug）。

### 11.3 Config 键（`config-schema.js`，已接线）

`watch` 块（全部可选；默认值即安全默认，**enabled 默认 false = opt-in**）：

| key | 类型 | 默认 | 说明 |
|---|---|---|---|
| `watch.enabled` | boolean | `false` | 是否挂 `assistant_watch` 并启动 60s loop（审计 M-1：默认关闭） |
| `watch.interval_sec` | number | 60 | 心跳（clamp ≥60；测试可用 options.intervalMs 覆盖） |
| `watch.daily_budget` | number | 20 | 每日唤醒上限（inject 不计） |
| `watch.quiet_hours` | string | `""` | 全局静默，如 `"23:00-08:00"` |
| `watch.session_id` | string | `""` | 显式 D2 会话 id |
| `watch.title` | string | `"值守"` | 按标题找回 D2 会话 |
| `watch.parent_session_id` | string | `""` | 新建 D2 会话的 parent；**空=投递到自身会话，绝不回落首个 agent** |
| `watch.target_preset` | string | `"chief"` | 新建 D2 会话的 agentPreset；空字符串=不下发（继承父预设） |
| `watch.cwd` | string | `""` | 新建会话 cwd / git-dirty 缺省仓库 |
| `watch.name` | string | `"watch"` | 子会话名 |
| `watch.max_events_bytes` | number | `2097152` | 审计轮转上限 |

Schemastery 注意（AGENTS.md §4）：数组元素内禁 `.volatile()`；`watch` 对象整体可 volatile。若设置页要热更，`startWatchLoop` 需在 Config 变更时重启 loop（本实现只读启动时值；`watchers.json` 每 tick 重读，定义热更无需重启）。

### 11.4 真机握手（一次性）

1. 装插件/重启后，在新顶层会话调 `assistant_watch op=add ...`。
2. 跑 `assistant_watch op=run_once id=...` 确认 check 读得到真实数据。
3. 用 `ctx` 临时探针或 `spike.mjs` 的 `liveProbe` 确认：idle 值守会话收到 `followup` 并开始一轮；若新建路径失败，看 `watcher.deliver_failed` 的 error。
4. 确认消息在 UI 中带 `[值守]` 前缀且不冒充用户输入。

---

## 12. 状态机（单 watcher）

```
DISABLED ──enable──> IDLE
IDLE ──tick 到期──> CHECKING
CHECKING ──非命中──> IDLE (写 last_run/fingerprint)
CHECKING ──首次 fs──> BASELINE ──> IDLE
CHECKING ──命中──> GATING
GATING ──静默/去重/日上限/预算──> SUPPRESSED ──> IDLE
GATING ──通过──> DELIVERING
DELIVERING ──成功──> NOTIFIED/INJECTED ──> IDLE
DELIVERING ──失败──> DELIVER_FAILED ──> IDLE
CHECKING/DELIVERING ──异常──> BACKOFF(n) ──n>=5──> DISABLED
BACKOFF ──退避到期──> IDLE
```

- `SUPPRESSED` 不消费指纹（静默/预算）或只消费 `last_run`（去重/日上限），下一拍可重试。
- `NOTIFIED/INJECTED` 写 `last_fingerprint + last_notified_at`，冷却内同指纹不再提醒。
- `BASELINE` 只写 `last_fingerprint`，不提醒。

---

## 13. 未验证项（M0/M1 遗留）

1. **idle chief 真被 `followup` 唤醒**：源码证据充分（`:580-582`），但未在真机点火。
2. **`agentPreset:'chief'` 真机可用**：`startActivation` 需要 live parent + preset 服务；本节点只有静态证据。
3. **自定义 `source.kind` 的 UI 渲染**：运行时接受，渲染未热验（`[值守]` 前缀兜底）。
4. **`ctx.schedule.create` 从插件上下文调用**（非工具层）：服务公开，但未真机调；本实现不依赖它，M2 才做锚点同步。
5. **`schedule-due` 的真实返回形状**：静态看 `list()` 返回 `{items}` 或数组（已兼容），未对真实服务跑过。
6. **D2 会话标题**：`startActivation` 未设置会话标题，标题找回依赖用户/会话自行命名；目前靠 `meta.watch_session_id` 兜底，M2 应补「设置标题」或只认 meta。
7. **Windows 下 `git` 路径/编码**：用 `git -C` + `execFile`，未在非 UTF8 仓库实测。
8. **多进程/多实例同 DSH_HOME**：`watchers.json` 原子写但无跨进程锁；同 home 多实例可能互相覆盖，M2 再加 pid 锁/单例标记。
9. **事件轮转并发**：单进程内串行 append；多实例并发未验证。
10. **安静时段/预算的 UI 配置**：仅 Config/工具，未接设置页。

---

## 14. M2 待办

- **digest**：多个 watcher 命中合并为一条简报（按会话/日聚合），降低唤醒次数；需要 `watcher.notify` 的 pending 队列与合并窗口。
- **schedule 锚点**：把「每日摘要」注册为 `ctx.schedule` 任务（需要 actorSessionId 与红线自守），与 60s timer 互补。
- **事件钩子**：会话/工具事件触发即时 check（仍只读），不等 60s。
- **活跃抑制**：用户正在值守会话对话/正在主会话操作时，降级为 inject 或延后。
- **D2 会话标题/元信息**：创建后设置标题，或只认 meta，去掉标题模糊匹配。
- **多 check/digest 配置**：一个 watcher 支持多个 check 组合（AND/OR），以及「连续 N 次命中才提醒」。
- **UI**：浮窗「值守」页（列表/最近事件/暂停），与设置页 `watch` 块。
- **持久化并发**：跨进程锁、事件 fsync 策略。

## P7.12 值守 home 改为顶层会话（2026-12-13）

**现象**：值守会话不可见，且被建成启用它的会话（lead）下面的子会话（origin=subagent）。

**根因**：
1. `cordis.patch.yml` 的 `watch.parent_session_id` 是 12-11 联调的遗留值（指向 lead 会话 `session-141d54ca-...`）；
2. runner 在显式 parent 下走 `subagents.startActivation`（provider=spawn、delivery=parent），生成的子会话不进 DSH 侧栏，也被浮窗 staff 的 `origin=subagent` 过滤排除，因此「哪都看不到」。

**语义**：watch 是 60s 条件轮询（不是墙钟定时任务）；它需要的是一个稳定的执行 home 会话，而不是每次命中都新建。

**改动**（`lib/watch/runner.js` / `index.js`）：
- 无 `parent_session_id` 时默认在参谋长工作区建**顶层会话**：`sessionController.create({ workspaceId })` → `rename('值守')` → 绑定 state；投递用 `resolveAgent → followup`；
- 历史 subagent home 一次性迁移：建 root → `workspaceRegistry.archiveSession(旧 child)` → 绑定新 id（`watcher.notify` 事件带 `migrated`）；
- `parent_session_id` 仅在显式配置时保留旧「子会话 home」语义（调试用，不推荐）；
- `startWatchLoop(ctx, config, { homeCwd })`；cwd 解析顺序 = `options.homeCwd` → `watch.home_cwd` → `assistant_workspace` → `watch.cwd`，保证 home 落在 `D:\DSH助理`（侧栏与 staff 都能看到）。

**验证**：watch 单测 26/26（新增「默认建 root」「遗留迁移 + archive」「watchHomeCwd」三组）；全量 selfcheck 271/271；真机重载后 `events.jsonl` 出现 `watcher.notify via=spawn-root`，`watch_session_id` 指向新的 `session-...`，其 header `origin` 为空、`cwd=D:\DSH助理`。

**真机验证（2026-12-13 19:11）**：临时加 fs-changed watcher 触发一次命中，事件流出现 `watcher.notify {via:"spawn-root", session_id:"session-f1fc7f6c-cbad-49a7-b47b-e2e545008c20", migrated:"3d4b3be8-6519-4d4c-9e89-3678a1eeed41"}`；新 home 会话 title=值守、cwd=D:\DSH助理、parent=null、origin=null、live=true；旧 hidden 子会话已从会话表消失（归档生效）；新会话 15s 内收到简报并自查回报；`watchers.json.meta.watch_session_id` 已重绑到新会话。
