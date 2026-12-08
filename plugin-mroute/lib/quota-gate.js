/**
 * SOTA 渠道月套餐额度门（M4.13，任务书 docs/briefs/m4.13-sota-quota-gate.md §3.2/§3.4
 * + lead 更正 2026-12-08：窗口层级理解）。
 *
 * 背景：SOTA 渠道（opencodegosota）与既有渠道（opencode-go）**同账号共享同一份月套餐额度**
 * （两条 raw 读数均为 5h 0% / 本周 24% / 本月 100%）；用户裁决「月额度剩 30% 以下，就不能用了」。
 * 本模块把窗口用量读数折算成一档门状态：
 * - advisory 面（model_route_query / mroute_dispatch_plan）：closed → 沿 M4.5 dynamicTight
 *   沉底通道沉底 + ⛔ 标注（不剔除、不阻断、不新增排序键，ranking.js 五键顺序不动）；
 * - opt-in 硬门（enforce_gate=true 时 ctx.tools.guard）：拦截 subagent/subagent_fork/
 *   tree_dispatch 的 assignee.provider 指向 closed 渠道（用户显式 opt-in；缺省 false 时
 *   **不注册任何 hook**——advisory-only 红线，见 AGENTS.md §4）。
 *
 * 判定值选取（lead 2026-12-08 更正，用户 m04849 裁定——窗口层级理解，优先级高于早期口径）：
 * 1. **本月窗口优先**：windows[] 有 label 含「月」的项 → 用它的 used_pct 判；
 * 2. 无「月」标签但有其它窗口项 → 退到**所有窗口 used_pct 的最大值**判
 *    （大窗口满即不可用；小窗口（如 5h）没满不改变结论——「月 100% + 5h 0%」判 closed，
 *    不是矛盾读数，也不得因此放行或标 unknown）；
 * 3. 完全无窗口项（amount/status 模式、manual 回落、无 machine 数据）→ 不适用该门，
 *    按任务书原口径 unknown 放行（红线：不猜，不拿余额数值换算窗口用量）。
 *
 * 判定规则（任务书 §3.2 边界定死，不要自己加码）：
 * | 条件 | 状态 | 行为 |
 * |---|---|---|
 * | channelId ∉ sota_gate_channels | gated=false, ok | 不判 |
 * | gated 且 判定值 ≥ 100 - floor（缺省 30，即剩余 ≤ 30%） | closed | 沉底 + ⛔（enforce 时 deny） |
 * | gated 且 无窗口读数 | unknown | 放行不判死（红线：不猜） |
 * | gated 且 判定值 < 100 - floor | ok | 无噪音 |
 *
 * 纪律：
 * - reason 文案带原始读数原文（windows 全串），便于事后对账（lead m00071 要求 ①；格式照
 *   lead m00163 模板：`⛔ 月套餐额度已用 100%（剩余 0% ≤ 下限 30%）· windows: 5h 0% · 本周 24% · 本月 100%`）。
 * - guard 是同步函数（宿主契约 dsh-tools lib/index.js checkGuards 逐 guard 同步调用；
 *   dsh-doc practices.md:10,17）：不能 await quota，只消费装配处写入的缓存判定；
 *   缓存超 FRESH_MS（300s，与 dispatch_plan FRESH_SECONDS 同源）→ 视为数据过期放行
 *   （宁可放行不误杀——enforce 是 opt-in 增强，不是可用性门槛）。
 */

import { errorMessage } from './errors.js'

/** 月剩余额度下限缺省（用户裁决 30%）。 */
export const DEFAULT_SOTA_MONTHLY_FLOOR_PCT = 30
/**
 * 受门约束渠道缺省（lead 2026-12-08 更正）：opencode-go 与 opencodegosota **同账号共享
 * 同一份月套餐额度**（raw 读数均为 5h 0% / 本周 24% / 本月 100%），按同一规则处理。
 */
export const DEFAULT_SOTA_GATE_CHANNELS = ['opencode-go', 'opencodegosota']
/** 硬门缓存判定的新鲜度窗口（ms；300s，与 dispatch_plan FRESH_SECONDS 同源）。 */
export const SOTA_GATE_FRESH_MS = 300_000
/** 门状态闭集（sota_gate.state：ok=额度充足/未受门 | closed=月剩余不足 | unknown=读数缺失）。 */
export const SOTA_GATE_STATES = ['ok', 'closed', 'unknown']
/** 硬门拦截的派遣类工具（assignee.provider 指向 closed 渠道时 deny）。 */
export const GUARDED_DISPATCH_TOOLS = ['subagent', 'subagent_fork', 'tree_dispatch']

/** 月窗口 label 识别（含「月」，与 dynamic-state.js 周/5h 同款正则口径）。 */
const WINDOW_MONTH_RE = /月/

/** 百分比紧凑格式：整数原样，小数一位（98.5 → '98.5'，70 → '70'）。 */
export function fmtPct(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return '?'
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

/**
 * monthlyUsedPctOf（任务书 §3.2）：从 balance.windows[] 取首个 label 含「月」的窗口项，
 * 返回其 used_pct（有限数字）；无月项 / 无 windows / 数值非法 → null。
 * balance 形状两种通吃：quota-view 的 machine.view（{windows, display, ...}）与
 * tool-query routes[].balance（M4 扁平形状，同为 {windows: [{label, used_pct}], display}）。
 * @param {object|null} balance
 * @returns {number|null}
 */
export function monthlyUsedPctOf(balance) {
  const rows = balance && Array.isArray(balance.windows) ? balance.windows : []
  const month = rows.find((row) => row && typeof row.label === 'string' && WINDOW_MONTH_RE.test(row.label)) ?? null
  if (month && typeof month.used_pct === 'number' && Number.isFinite(month.used_pct)) {
    return month.used_pct
  }
  return null
}

/**
 * gateReadingOf（lead 2026-12-08 更正的判定值选取，用户 m04849 裁定的窗口层级理解）：
 * 1. 本月窗口优先：有 label 含「月」的项 → { kind:'month', value:月 used_pct }；
 * 2. 无「月」标签但有其它窗口项 → { kind:'window_max', value:全部窗口 used_pct 最大值 }
 *    （大窗口满即不可用；「月 100% + 5h 0%」按月判 closed——小窗口没满不改变结论）；
 * 3. 完全无窗口读数（amount/status/manual/无数据）→ null（不适用该门 → unknown 放行）。
 * @param {object|null} balance
 * @returns {{ kind:'month'|'window_max', value:number }|null}
 */
export function gateReadingOf(balance) {
  const month = monthlyUsedPctOf(balance)
  if (month !== null) return { kind: 'month', value: month }
  const rows = balance && Array.isArray(balance.windows) ? balance.windows : []
  let max = null
  for (const row of rows) {
    if (row && typeof row.used_pct === 'number' && Number.isFinite(row.used_pct)) {
      max = max === null ? row.used_pct : Math.max(max, row.used_pct)
    }
  }
  return max === null ? null : { kind: 'window_max', value: max }
}

/**
 * windowsTextOf：读数原文（事后对账用）。display 优先（quota-view compactWindowDisplay，
 * 形如 `5h 0% · 本周 24% · 本月 100%`）；display 缺失时按 windows[] 拼「label used_pct%」。
 * @param {object|null} balance
 * @returns {string}
 */
export function windowsTextOf(balance) {
  if (balance && typeof balance.display === 'string' && balance.display !== '') return balance.display
  const rows = balance && Array.isArray(balance.windows) ? balance.windows : []
  return rows
    .filter((row) => row && (typeof row.label === 'string' || typeof row.used_pct === 'number'))
    .map((row) => (
      (typeof row.label === 'string' ? row.label : '')
      + ' '
      + (typeof row.used_pct === 'number' ? `${fmtPct(row.used_pct)}%` : '')
    ).trim())
    .filter((text) => text !== '')
    .join(' · ')
}

function floorPctOf(value) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 1 && n <= 100 ? n : DEFAULT_SOTA_MONTHLY_FLOOR_PCT
}

function gatedChannelList(channels) {
  if (Array.isArray(channels)) return channels.filter((entry) => typeof entry === 'string')
  return DEFAULT_SOTA_GATE_CHANNELS
}

/**
 * sotaGateOf（任务书 §3.2 判定核心 + lead 2026-12-08 窗口层级更正，纯函数）。
 * @param {object} p
 * @param {string} p.channelId 渠道 id
 * @param {object|null} [p.balance] machine.view 或 routes[].balance 形状（windows[]/display）；
 *   null/undefined（无 machine 数据、manual 回落）→ 无窗口读数 → unknown
 * @param {string[]|null} [p.channels] 受门渠道列表（Config sota_gate_channels；非数组 → 缺省表）
 * @param {number|null} [p.floorPct] 剩余下限（缺省 30；非法值回落缺省）
 * @returns {{ gated:boolean, state:'ok'|'closed'|'unknown', floor_pct:number, used_pct:number|null,
 *            remaining_pct:number|null, basis:'month'|'window_max'|null, reason:string, windows:string }}
 *   used_pct/remaining_pct = 判定值口径（月优先，无月标签按最大窗口；basis 标明来源）。
 */
export function sotaGateOf({ channelId, balance, channels, floorPct }) {
  const list = gatedChannelList(channels)
  const gated = typeof channelId === 'string' && list.includes(channelId)
  const floor = floorPctOf(floorPct)
  const windows = windowsTextOf(balance)
  const base = { gated, floor_pct: floor, used_pct: null, remaining_pct: null, basis: null, reason: '', windows }
  if (!gated) return { ...base, state: 'ok' }
  const reading = gateReadingOf(balance)
  if (reading === null) {
    // 数据缺失不判死（红线）：无窗口读数（amount/status/manual/无数据）→ unknown，放行、不沉底、不拦截。
    return {
      ...base,
      state: 'unknown',
      reason: `SOTA 月套餐窗口读数缺失（unknown，不沉底不拦截；读数原文：${windows || '无'}）`,
    }
  }
  const usedPct = reading.value
  const remainingPct = 100 - usedPct
  if (usedPct >= 100 - floor) {
    // closed 文案（lead m00163 模板）：⛔ 月套餐额度已用 100%（剩余 0% ≤ 下限 30%）· windows: 原文。
    // 措辞「≤ 下限」（remaining ≤ floor ⇔ usedPct ≥ 100-floor，与任务书 §3.2 边界判定一致；
    // 模板中的「<」在边界值（70%/剩余 30% = 下限 30%）上为假而判定是 closed，≤ 才与判定自洽）。
    const head = reading.kind === 'month'
      ? `⛔ 月套餐额度已用 ${fmtPct(usedPct)}%（剩余 ${fmtPct(remainingPct)}% ≤ 下限 ${fmtPct(floor)}%）`
      : `⛔ 窗口用量 ${fmtPct(usedPct)}%（无月标签，按最大窗口判；剩余 ${fmtPct(remainingPct)}% ≤ 下限 ${fmtPct(floor)}%）`
    return {
      ...base,
      state: 'closed',
      used_pct: usedPct,
      remaining_pct: remainingPct,
      basis: reading.kind,
      reason: windows !== '' ? `${head} · windows: ${windows}` : head,
    }
  }
  return {
    ...base,
    state: 'ok',
    used_pct: usedPct,
    remaining_pct: remainingPct,
    basis: reading.kind,
  }
}

/**
 * sotaGateRouteOf：gate → routes[].sota_gate 输出形状（结构化面）。
 * gated/state/floor_pct 恒发（机器可判）；used_pct/remaining_pct/basis/reason/windows 按值
 * 条件发（宿主 JSON schema 无可选标记、拒绝 type 数组——可空字段一律「无值不发键」，M4.8 教训）。
 */
export function sotaGateRouteOf(gate) {
  const g = gate && typeof gate === 'object' ? gate : {}
  return {
    gated: g.gated === true,
    state: SOTA_GATE_STATES.includes(g.state) ? g.state : 'unknown',
    floor_pct: typeof g.floor_pct === 'number' ? g.floor_pct : DEFAULT_SOTA_MONTHLY_FLOOR_PCT,
    ...(typeof g.used_pct === 'number' ? { used_pct: g.used_pct } : {}),
    ...(typeof g.remaining_pct === 'number' ? { remaining_pct: g.remaining_pct } : {}),
    ...(g.basis === 'month' || g.basis === 'window_max' ? { basis: g.basis } : {}),
    ...(typeof g.reason === 'string' && g.reason !== '' ? { reason: g.reason } : {}),
    ...(typeof g.windows === 'string' && g.windows !== '' ? { windows: g.windows } : {}),
  }
}

/**
 * createSotaGateStore：装配面 → 硬门 的共享缓存（apply 时创建一次）。
 * guard 同步不能 await quota，所以每次 assembleRouteTable 把当次判定写入这里，
 * guard 只消费 FRESH_MS 内的 closed 判定；过期/缺数据/门关闭 → 一律放行。
 */
export function createSotaGateStore() {
  return { byProvider: new Map(), updatedAtMs: 0 }
}

/**
 * updateSotaGateStore：用当次 routes 重建缓存（覆盖式；entries 为空时清空旧判定——
 * registry/配置把受门渠道移除后，旧 closed 判定不该继续 deny）。
 * 双键写入（channel_id 与 provider 同名时幂等）：guard 按 assignee.provider 查，
 * channel.id ≠ routeProvider 的渠道两个键都可命中。
 * suggestion（deny 文案用）：closed 行在 routes 顺序（=rank 序）之后的首个非 closed 行的
 * provider + 首个模型；找不到 → 提示先跑 mroute_dispatch_plan / 省略 assignee。
 * @param {object} store createSotaGateStore 产物
 * @param {Array<object>} routes assembleRouteTable 产物（routes[].sota_gate 已含判定）
 * @param {number} [nowMs=Date.now()]
 */
export function updateSotaGateStore(store, routes, nowMs = Date.now()) {
  if (!store || typeof store !== 'object' || !store.byProvider || typeof store.byProvider.set !== 'function') {
    return
  }
  const list = Array.isArray(routes) ? routes : []
  const entries = []
  for (const route of list) {
    const gate = route && typeof route === 'object' ? route.sota_gate : null
    if (!gate || gate.gated !== true) continue
    entries.push({
      channel_id: typeof route.channel_id === 'string' ? route.channel_id : '',
      provider: typeof route.provider === 'string' ? route.provider : '',
      state: SOTA_GATE_STATES.includes(gate.state) ? gate.state : 'unknown',
      used_pct: typeof gate.used_pct === 'number' ? gate.used_pct : null,
      remaining_pct: typeof gate.remaining_pct === 'number' ? gate.remaining_pct : null,
      floor_pct: typeof gate.floor_pct === 'number' ? gate.floor_pct : DEFAULT_SOTA_MONTHLY_FLOOR_PCT,
      basis: gate.basis === 'month' || gate.basis === 'window_max' ? gate.basis : null,
      reason: typeof gate.reason === 'string' ? gate.reason : '',
      windows: typeof gate.windows === 'string' ? gate.windows : '',
      suggestion: '',
    })
  }
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    if (entry.state !== 'closed') continue
    const alt = list.slice(i + 1).find((route) => route?.sota_gate?.state !== 'closed')
    if (alt && typeof alt.provider === 'string') {
      const model = Array.isArray(alt.models) && alt.models.length > 0 ? alt.models[0] : ''
      entry.suggestion = `建议改用 ${alt.provider}${model ? ` 的 ${model}` : ''}，或省略 assignee 继承父路由`
    } else {
      entry.suggestion = '建议先调用 mroute_dispatch_plan 取当前推荐，或省略 assignee 继承父路由'
    }
  }
  const byProvider = new Map()
  for (const entry of entries) {
    const value = { ...entry }
    if (entry.channel_id !== '') byProvider.set(entry.channel_id, value)
    if (entry.provider !== '' && entry.provider !== entry.channel_id) byProvider.set(entry.provider, value)
  }
  store.byProvider = byProvider
  store.updatedAtMs = entries.length > 0 ? nowMs : 0
}

/**
 * makeSotaGuard：enforce_gate=true 时的宿主 guard 函数（同步；undefined=放行）。
 * 拦截面：subagent / subagent_fork / tree_dispatch 的 arguments.assignee.provider。
 * 放行矩阵（任一不满足即放行——门是 opt-in 增强，任何疑义偏向放行）：
 *   工具名不在 GUARDED_DISPATCH_TOOLS / readConfigValue('enforce_gate') !== true /
 *   assignee.provider 非字符串 / provider 不在 sota_gate_channels（配置热更即时生效）/
 *   store 无该渠道判定 / 判定非 closed / 判定已过期（> FRESH_MS）。
 * deny 形态（orch-keeper guard.js 同款）：{ reason, info }。
 * @param {object} p
 * @param {object} p.store createSotaGateStore 产物（装配面持续更新）
 * @param {Function} p.readConfigValue Config volatile 双面读（enforce_gate / sota_gate_channels）
 * @param {object} [p.logger] ctx.logger（故障放行时 warn）
 */
export function makeSotaGuard({ store, readConfigValue, logger }) {
  return function sotaGuard(execution) {
    try {
      const name = execution?.name
      if (typeof name !== 'string' || !GUARDED_DISPATCH_TOOLS.includes(name)) return undefined
      if (typeof readConfigValue !== 'function' || readConfigValue('enforce_gate') !== true) return undefined
      const provider = execution?.arguments?.assignee?.provider
      if (typeof provider !== 'string' || provider === '') return undefined
      const channels = typeof readConfigValue === 'function' ? readConfigValue('sota_gate_channels') : undefined
      if (!gatedChannelList(channels).includes(provider)) return undefined
      const entry = store?.byProvider?.get(provider)
      if (!entry || entry.state !== 'closed') return undefined
      if (typeof store.updatedAtMs !== 'number' || Date.now() - store.updatedAtMs > SOTA_GATE_FRESH_MS) {
        return undefined
      }
      return {
        reason: `[mroute] SOTA 月套餐额度门（enforce_gate）：${provider} `
          + (entry.basis === 'month'
            ? `本月已用 ${fmtPct(entry.used_pct)}%`
            : `窗口用量 ${fmtPct(entry.used_pct)}%（无月标签，按最大窗口判）`)
          + `（剩余 ${fmtPct(entry.remaining_pct)}% ≤ 下限 ${fmtPct(entry.floor_pct)}）——本次派遣被拒。`
          + `${entry.suggestion}。读数原文：${entry.reason}`,
        info: {
          plugin: 'mroute',
          gate: 'sota_monthly',
          provider,
          used_pct: entry.used_pct,
          remaining_pct: entry.remaining_pct,
          floor_pct: entry.floor_pct,
          ...(entry.basis !== null ? { basis: entry.basis } : {}),
        },
      }
    } catch (error) {
      // 门自身故障 → 放行并留痕（宁可放行不误杀；enforce 是增强不是可用性门槛）
      logger?.warn?.(`[mroute] SOTA 额度门 guard 故障放行: ${errorMessage(error)}`)
      return undefined
    }
  }
}
