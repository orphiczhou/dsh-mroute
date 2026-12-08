/**
 * mroute_dispatch_plan 工具（M4.11 派发预检 / 任务书 docs/briefs/m4.11-dispatch-preflight.md）。
 *
 * 定位：意图明确、输出**可直接粘贴进 assignee** 的预检清单——头部数据新鲜度 + 每行
 * provider/model 字面值 + 用法/降级脚注；完整诊断表仍是 model_route_query 的职责。
 *
 * 复用而非复制（任务书 §3.1 红线）：routes 装配走 tool-query.js 导出的 assembleRouteTable
 * （构建 routes + 余额 + 动态状态 + need 匹配的同一份实现），排序口径与 ranking.js 零漂移。
 *
 * 红线（§4）：advisory-only——不接 tools.guard、不阻断、不改写任何请求、不新增出站请求；
 * 输出 schema 全部单一 type 字符串（宿主禁 type 数组）；channels[] 为普通 JSON 输出 schema，
 * 不涉及 schemastery volatile。
 *
 * M4.12 增量（0.12.0-effort.1 / 任务书 m4.12-effort-hint.md）：每行新增 effort 建议
 * （lib/effort-policy.js 纯函数；策略经顶层配置 dispatch_effort_policy 读取归一，off 时
 * 结构化不发 effort 键、文本行尾不带 effort=）；文本头部加策略行，脚注加 effort 填法与
 * UNSUPPORTED_REASONING_EFFORT 排障指引。排序口径不变（ranking.js / assembleRouteTable 零改动）。
 *
 * M4.14 增量（0.14.0-m4.14 / 任务书 docs/briefs/m4.14-model-first-view.md）：模型优先视图——
 * 按统一模型名（canonicalOf 归并）把 pool 全渠道模型聚成 models[]（单渠道模型也列出，与
 * model_route_query models_index 的 ≥2 渠道降噪规则不同），新入参 view：both=缺省（先模型段
 * 后渠道表）/ channels=等价旧行为（文本逐行一致、结构化不发 models/meta 键）/ models=只渲染
 * 模型段。复用而非复制：分组/组内排序/组排序/组档位走 tool-query.js buildModelsIndex（传 pool
 * 重编 rank 的路由副本，渠道项 rank 与渠道表同源）；渠道项 provider/effort/warnings 取自与
 * 渠道表同一份 rowOf 产物（勿二次计算）；档位文本复用 ratingsDimsText。need 语义：只保留至少
 * 一个渠道满足 need 的模型，fit/min 只发在满足项上，被滤数量记 meta.need_filtered_models。
 * routes[]/pool 排序、余额口径、advisory-only 红线零改动。
 */
import { assembleRouteTable, balanceStateOf, buildModelsIndex, ratingsDimsText } from './tool-query.js'
import { normalizeNeed, needSummary, matchesNeed, fitScore, minMarginInNeed, ratingValueOf, RATING_RANK } from './capability-need.js'
import { canonicalOf, ratingsForModel } from './registry.js'
import { normalizeEffortPolicy, effortForRoute, EFFORT_POLICIES } from './effort-policy.js'

export const TOOL_NAME = 'mroute_dispatch_plan'

/** 快照新鲜度阈值（秒）——≤300s 记「新鲜」，超时提示重查（任务书 §3.1）。 */
export const FRESH_SECONDS = 300

const CHANNEL_TYPE_VALUES = ['monthly', 'voucher', 'prepaid']
const RANK_LABEL = { 0: 'none', 1: 'fair', 2: 'good', 3: 'excellent' }
/** M4.14 输出视图闭集：both=缺省（先模型段后渠道表）；channels=等价旧行为；models=只渲染模型段；
 * M4.16 tree=建议树（A+C 裁决 2026-12-08：单一数据源＝模型优先视图，含单渠道模型与 ⛔ 标记）。 */
const VIEW_VALUES = ['models', 'channels', 'both', 'tree']

/**
 * need 无匹配时的行尾诊断（任务书示例 `⚠ 无匹配（vision:无）`）：对每个 need 维度看该渠道
 * 全部模型的档位——有任一模型满足则不列；全部未登记 → `维度:未登记`；已知最佳为 none →
 * `维度:无`；已知但低于需求 → `维度:不足（最高 fair 等）`。纯计算，不臆测。
 */
function missingDimsText(channel, need, aliases, ratingTable) {
  const dims = Object.keys(need)
  const parts = []
  for (const dim of dims) {
    const required = RATING_RANK[need[dim]]
    let best = null // 已知最佳序值；null = 全部未登记
    let satisfied = false
    for (const model of Array.isArray(channel?.models) ? channel.models : []) {
      if (typeof model !== 'string' || model === '') continue
      const ratings = ratingsForModel(channel, canonicalOf(aliases, channel.id, model), model, ratingTable)
      const value = ratingValueOf(ratings, dim)
      if (value === null) continue
      if (value >= required) { satisfied = true; break }
      best = best === null ? value : Math.max(best, value)
    }
    if (satisfied) continue
    if (best === null) parts.push(`${dim}:未登记`)
    else if (best === 0) parts.push(`${dim}:无`)
    else parts.push(`${dim}:不足（最高 ${RANK_LABEL[best]}）`)
  }
  return parts.length > 0 ? parts.join(', ') : '本渠道没有满足该能力需求的模型'
}

/** 余额/动态/静态告警 → 行级 warnings + 展示串（不伪造数值：manual/unknown 不编余额）。 */
function rowOf(route, index, need, registry, aliases, ratingTable, policy) {
  const warnings = []
  let model = null
  let fit = null
  let min = null
  // effort 建议（M4.12）：off → null（不发键）；uniform_high → 'high'；by_tier → 查表兜底 'high'。
  const effort = effortForRoute({ policy, tier: route.tier })
  const channel = (Array.isArray(registry?.channels) ? registry.channels : []).find((row) => row?.id === route.channel_id) ?? null
  if (need !== null) {
    if (typeof route.suggested_model === 'string' && route.suggested_model !== '') {
      model = route.suggested_model
      const ratings = ratingsForModel(channel, canonicalOf(aliases, route.channel_id, model), model, ratingTable)
      fit = fitScore(ratings, need)
      min = minMarginInNeed(ratings, need)
    } else {
      model = '—'
      warnings.push(`无匹配（${missingDimsText(channel, need, aliases, ratingTable)}）`)
    }
  } else {
    model = Array.isArray(route.models) && route.models.length > 0 ? route.models[0] : '（模型未登记）'
    if (!Array.isArray(route.models) || route.models.length === 0) {
      warnings.push('该渠道 models 为空，assignee 需人工补 model 或先跑 model_route_sync_models')
    }
  }

  let display = ''
  let icon = ''
  if (route.balance_source === 'machine' && route.balance) {
    if (route.balance.mode === 'amount') {
      const currency = route.balance.currency === 'USD' ? '$' : '¥'
      display = `${currency}${route.balance.remaining}`
      icon = '💰'
    } else {
      display = route.balance.display ?? ''
      icon = route.dynamic?.state === 'tight' || route.dynamic?.state === 'hint' ? '🌓' : '🌕'
    }
    if (route.balance.degraded === true) warnings.push('stale（quota 降级期最近一次成功快照）')
  } else if (route.balance_source === 'manual') {
    warnings.push('未核实/数据非机读（manual）')
  } else {
    warnings.push('无余额登记（unknown）')
  }
  if (route.dynamic?.state === 'tight') warnings.push(`动态沉底：${(route.dynamic.reasons ?? []).join('；') || '动态数据紧张'}`)
  else if (route.dynamic?.state === 'hint') warnings.push(`提示：${(route.dynamic.reasons ?? []).join('；') || '5h 窗口偏高'}`)
  if (route.warning) warnings.push(`warning=${route.warning.reason}`)
  if (route.livecheck === 'unknown') warnings.push('livecheck=unknown（provider 活校验失败，已沉底）')

  // M4.16 统一标记：⛔ = 当前不可派遣，两类同码不同因——
  // gate（SOTA 月套餐额度门 closed，enforce_gate 会硬拦）与 tight（动态沉底：周窗口打满/5h 用尽/
  // 低余额，派进去会中途失败）。⚠ 仍是「可派遣但有告警」（disabled/目录漂移/hint 提示）。
  const gateClosed = route.sota_gate?.state === 'closed'
  const tight = route.dynamic?.state === 'tight'
  return {
    rank: index + 1,
    provider: route.provider,
    model,
    channel_type: route.channel_type,
    tier: route.tier,
    priority: route.priority,
    display,
    state: balanceStateOf(route),
    ...(fit !== null && min !== null ? { fit, min } : {}),
    ...(effort !== null ? { effort } : {}),
    // M4.13 兼容键：closed 的完整 reason 原文在 dynamic 沉底 warnings 里（assembleRouteTable 已把
    // gate.reason 注入 dynamic.reasons）。
    ...(gateClosed ? { sota_closed: true } : {}),
    ...(tight ? { tight: true } : {}),
    dispatchable: !(gateClosed || tight),
    ...(gateClosed ? { unavailable_reason: 'gate' } : tight ? { unavailable_reason: 'tight' } : {}),
    warnings,
  }
}

/**
 * 模型优先视图（M4.14 / 任务书 §3.2）：把 pool（channel_type 过滤后、limit 切片前的全量）的
 * 「渠道 × 渠道模型」按 canonicalOf 归并到统一模型名——单渠道模型也列出（与 model_route_query
 * models_index 的 ≥2 渠道降噪规则不同：派发场景要的就是「这个模型还有哪些渠道可用」）。
 *
 * 复用而非复制：分组/组内排序/组排序/组档位解析全部走 tool-query.js 的 buildModelsIndex
 * （传 pool 重编 rank 的路由副本，使渠道项 rank 与渠道表同源——pool 位置 1-based，与 shown 行
 * 同键同值）；渠道项 provider/effort/warnings 取自与渠道表同一份 rowOf 产物（勿二次计算），
 * warnings 额外并入 route.review_alerts（目录不一致/复核超期——渠道级标注，渠道表行不带它）。
 *
 * need 语义（§3.2）：只保留「至少一个渠道满足 need」的模型（被滤数量计入 needFiltered，由
 * 调用方写 meta.need_filtered_models）；fit/min 只发在「该渠道此模型满足 need」的渠道项上
 * （与渠道表 suggested_model 的 fit/min 先例同口径；未满足/未登记不发键），行尾诊断取满足项中
 * fit 降序 → min 降序 → rank 升序的最佳渠道（与 model_route_query model_picks 语义一致）。
 *
 * @param {Array<object>} pool 已排序渠道行（assembly.routes 或 channel_type 过滤子集）
 * @param {Array<object>} poolRows pool.map(rowOf…) 的行产物（与渠道表 shown 行同源）
 * @param {object|null} need 归一化后的能力需求（null = 不过滤、渠道项无 fit/min）
 * @param {object} registry readRegistry() 结果
 * @param {object|null} ratingTable registry.model_ratings
 * @returns {{models: Array<object>, needFiltered: number}} models[] 与被 need 过滤掉的模型数
 */
export function buildModelsView(pool, poolRows, need, registry, ratingTable) {
  const channelById = new Map()
  for (const channel of Array.isArray(registry?.channels) ? registry.channels : []) {
    if (channel !== null && typeof channel === 'object' && typeof channel.id === 'string') channelById.set(channel.id, channel)
  }
  const routeRowByChannel = new Map()
  pool.forEach((route, index) => {
    if (routeRowByChannel.has(route.channel_id)) return
    routeRowByChannel.set(route.channel_id, { route, row: poolRows[index] })
  })
  const groups = buildModelsIndex(registry, pool.map((route, index) => ({ ...route, rank: index + 1 })))
  const models = []
  let needFiltered = 0
  for (const group of groups) {
    const entries = []
    let satisfied = false
    for (const entry of group.channels) {
      const found = routeRowByChannel.get(entry.channel_id)
      if (found === undefined || found.row === undefined) continue
      const unusable = found.row.dispatchable === false || found.row.sota_closed === true || found.row.tight === true
      const reason = found.row.unavailable_reason === 'gate' || found.row.sota_closed === true
        ? 'gate'
        : found.row.unavailable_reason === 'tight' || found.row.tight === true ? 'tight' : undefined
      const item = {
        channel_id: entry.channel_id,
        provider: found.route.provider,
        model: entry.channel_model,
        rank: entry.rank,
        // 状态标记（M4.14 增量 / M4.16 统一）：与渠道表同一行（rowOf 产物）同源推导，禁二次计算——
        // closed=该渠道被 SOTA 额度门关闭（渠道表 ⛔ 类，row.sota_closed）；warn=该行有 warnings
        // （disabled/动态沉底/提示等）；其余 ok。dispatchable 与 unavailable_reason 直接沿用行级
        // 判定（M4.16：tight 也是不可派遣，与 gate 同码 ⛔、不同因）。
        state: unusable ? 'closed' : found.row.warnings.length > 0 ? 'warn' : 'ok',
        dispatchable: !unusable,
        ...(reason === 'gate' ? { unavailable_reason: 'gate' } : reason === 'tight' ? { unavailable_reason: 'tight' } : {}),
      }
      if (typeof found.row.effort === 'string') item.effort = found.row.effort
      if (need !== null) {
        const ratings = ratingsForModel(channelById.get(entry.channel_id) ?? null, group.canonical, entry.channel_model, ratingTable)
        if (matchesNeed(ratings, need)) {
          const fit = fitScore(ratings, need)
          const min = minMarginInNeed(ratings, need)
          if (fit !== null && min !== null) {
            item.fit = fit
            item.min = min
            satisfied = true
          }
        }
      }
      const warnings = [...found.row.warnings, ...(Array.isArray(found.route.review_alerts) ? found.route.review_alerts : [])]
      if (warnings.length > 0) item.warnings = warnings
      entries.push(item)
    }
    if (need !== null && !satisfied) {
      needFiltered += 1
      continue
    }
    const hasRatings = group.ratings !== null && typeof group.ratings === 'object' && Object.keys(group.ratings).length > 0
    models.push({
      canonical: group.canonical,
      ...(hasRatings ? { ratings: group.ratings } : {}),
      // 组级可派性（M4.14 增量 / M4.16 统一）：全部渠道 dispatchable===false（gate 或 tight）→
      // false；有任一可派遣渠道 → true。
      dispatchable: entries.some((entry) => entry.dispatchable !== false),
      channels: entries,
    })
  }
  return { models, needFiltered }
}

/** 渲染专用图标：按 state/display 重算（结构化 channels[] 不含图标键）。 */
function iconForRow(row) {
  if (row.state === 'manual' || row.state === 'unknown') return ''
  if (/^[¥$]/.test(row.display)) return '💰'
  if (row.state === 'machine_tight' || row.state === 'machine_hint') return '🌓'
  return '🌕'
}

/** need 行尾（M4.14 §3.3）：满足项中 fit 降序→min 降序→rank 升序的最佳渠道读数；无满足项不发。 */
function needTailOf(group) {
  const entries = (Array.isArray(group?.channels) ? group.channels : [])
    .filter((entry) => typeof entry?.fit === 'number' && typeof entry?.min === 'number')
  if (entries.length === 0) return ''
  const best = entries.reduce((a, b) => (b.fit - a.fit || b.min - a.min || a.rank - b.rank) > 0 ? b : a)
  return `｜匹配 fit=${best.fit} min=${best.min}`
}

/**
 * 文本渲染（M4.14 带 view）：4 行头（标题/数据/需求(可选)/策略）+ 模型段(可选) + 渠道表(可选) +
 * 脚注（完整诊断表归 model_route_query）。view=channels 时与 M4.13 文本逐行一致（无模型段、
 * 无「渠道表」标题、无模型视图脚注行）；view=models 时只渲染模型段与通用脚注。
 */
/**
 * M4.16 建议树（A+C 裁决 2026-12-08）：单一数据源＝模型优先视图（含单渠道模型），再挂渠道序列。
 * 纯读 value（execute 已按 view!=='channels' 构建 models），不重算排序、不二次判定可派性。
 */
function renderTreeBody(value) {
  const lines = []
  lines.push('建议树（模型 → 渠道；⛔=不可派遣，⚠=可派遣但有告警）')
  const groups = Array.isArray(value.models) ? value.models : []
  const usable = groups.filter((group) => group?.dispatchable !== false)
  const unusable = groups.filter((group) => group?.dispatchable === false)
  const groupLine = (group) => {
    const dims = ratingsDimsText(group?.ratings ?? null)
    const head = `${group?.dispatchable === false ? '⛔ ' : ''}${group.canonical}${dims ? ` [${dims}]` : ''}`
    const kids = (Array.isArray(group?.channels) ? group.channels : []).map((entry) => {
      const bad = entry?.dispatchable === false || entry?.state === 'closed'
      const mark = bad ? '⛔' : entry?.state === 'warn' ? '⚠' : ''
      return `${entry.channel_id}(#${entry.rank}${mark})→${entry.model}`
    })
    return `${head} : ${kids.join(', ')}${needTailOf(group)}`
  }
  if (groups.length === 0) {
    lines.push('└─ （无模型：渠道池为空或 need 过滤后无满足项）')
  } else {
    if (usable.length > 0) {
      lines.push(`├─ 可派遣模型（${usable.length}）`)
      usable.forEach((group, index) => {
        lines.push(`${index === usable.length - 1 ? '│   └─' : '│   ├─'} ${groupLine(group)}`)
      })
    }
    if (unusable.length > 0) {
      lines.push(`└─ 不可派遣模型（${unusable.length}，全部渠道 ⛔）`)
      unusable.forEach((group, index) => {
        lines.push(`${index === unusable.length - 1 ? '    └─' : '    ├─'} ${groupLine(group)}`)
      })
    }
  }
  const rows = Array.isArray(value.channels) ? value.channels : []
  const isUsable = (row) => row.dispatchable !== false && row.sota_closed !== true
  if (rows.length > 0) {
    lines.push('渠道序列（可直接粘贴 assignee）')
    rows.forEach((row, index) => {
      const prefix = index === rows.length - 1 ? '    └─' : '    ├─'
      const mark = isUsable(row) ? (row.warnings.length > 0 ? '⚠' : '') : '⛔'
      const icon = iconForRow(row)
      const effortText = row.effort !== undefined ? ` effort=${row.effort}` : ''
      lines.push(`${prefix} #${row.rank} ${mark}${mark === '' ? '' : ' '}${row.provider} / ${row.model} · ${row.channel_type}/${row.tier}/${row.priority} · ${icon} ${row.display}${effortText}`.replace(/ {2,}/g, ' '))
    })
  }
  const firstUsable = rows.find(isUsable)
  if (firstUsable !== undefined) {
    const effortText = firstUsable.effort !== undefined ? `，effort=${firstUsable.effort}` : ''
    const blocked = rows.length - rows.filter(isUsable).length
    lines.push(`建议：起步 #${firstUsable.rank} ${firstUsable.provider}/${firstUsable.model}${effortText}；不可派遣 ${blocked} 条（⛔ 行逐条见理由）。`)
  } else {
    lines.push('建议：本清单内无可用渠道——省略 assignee 继承父路由，或先处理额度/窗口。')
  }
  return lines
}

export function renderDispatchPlan(value, view = 'both') {
  // M4.14 视图闭集（execute 已校验；render 读侧宽容：缺省/越界值按 both 处理，不抛）。
  const mode = VIEW_VALUES.includes(view) ? view : 'both'
  const showModels = mode !== 'channels'
  const showTable = mode !== 'models'
  const lines = []
  lines.push(`派发预检 · dispatch preflight（${value.queried_at}）`)
  if (value.snapshot_at) {
    const fresh = typeof value.freshness_seconds === 'number' && value.freshness_seconds <= FRESH_SECONDS
    lines.push(
      `数据：quota 快照 ${value.snapshot_at} · ${fresh ? '新鲜（≤5 分钟）' : `偏旧（>5 分钟，建议重查；距今 ${typeof value.freshness_seconds === 'number' ? value.freshness_seconds : '?'}s）`}` +
      ` · ${value.machine_count}/${value.pool_count} 渠道机读可用`,
    )
  } else {
    lines.push(`数据：无 quota 快照（quota 插件未装/未启用或尚无成功快照）· ${value.machine_count}/${value.pool_count} 渠道机读可用`)
  }
  if (value.need) lines.push(`需求：${needSummary(value.need)}`)
  // 策略行（M4.12）：恒出现——off 也明示当前策略与改法，机器可按行 effort 直接消费结构化字段。
  const policy = EFFORT_POLICIES.includes(value.effort_policy) ? value.effort_policy : 'uniform_high'
  const policyDesc = policy === 'by_tier' ? 'overseas_sota→max，其余→high' : policy === 'off' ? '行尾不带 effort' : '每行 effort=high'
  lines.push(`策略：思考等级 ${policy}——${policyDesc}（改顶层 dispatch_effort_policy：uniform_high / by_tier / off）`)
  // M4.16：view=tree 走建议树（单一数据源＝模型优先视图，含单渠道模型；再挂渠道序列与起步建议）。
  if (mode === 'tree') {
    for (const line of renderTreeBody(value)) lines.push(line)
    lines.push('用法：按顺序把 provider/model 填进 subagent/tree_dispatch 的 assignee；被宿主策略门拒绝就换下一项；全被拒则省略 assignee 继承父路由。')
    lines.push('标记：⛔=当前不可派遣（额度门关闭或动态沉底，见行尾理由）；⚠=可派遣但有告警；🌕/🌓/💰 同渠道表图例。')
    return lines.join('\n')
  }
  // M4.14 模型优先段：同一模型多渠道时按推荐序列出全部可用渠道（含归并前渠道原始模型 id），
  // 单渠道模型也列出；无档位组省略方括号；need 时行尾带最佳渠道 fit/min（needTailOf）。
  // M4.14 增量（状态标记）/ M4.16 统一：渠道引用后缀不可派遣（gate 或 tight）→⛔ / 有告警→⚠ /
  // 其余无标记（读侧宽容：非法/缺失按无标记）；组级 dispatchable===false（全部渠道不可派遣）→ 模型行首 ⛔。
  if (showModels) {
    lines.push('按统一模型名（模型 → 可用渠道，按推荐序）')
    const groups = Array.isArray(value.models) ? value.models : []
    if (groups.length === 0) {
      lines.push('（无模型：渠道池为空或 need 过滤后无满足项）')
    }
    for (const group of groups) {
      const dims = ratingsDimsText(group?.ratings ?? null)
      const list = (Array.isArray(group?.channels) ? group.channels : [])
        .map((entry) => {
          const unusable = entry?.dispatchable === false || entry?.state === 'closed'
          const mark = unusable ? '⛔' : entry?.state === 'warn' ? '⚠' : ''
          return `${entry.channel_id}(#${entry.rank}${mark})→${entry.model}`
        })
        .join(', ')
      const prefix = group?.dispatchable === false ? '⛔ ' : ''
      lines.push(`- ${prefix}${group.canonical}${dims ? ` [${dims}]` : ''} : ${list}${needTailOf(group)}`)
    }
  }
  if (showTable) {
    if (showModels) lines.push('渠道表（provider/model 对，可直接粘贴 assignee）')
    if (value.channels.length === 0) {
      lines.push('无匹配渠道（检查 channel_type 过滤或注册表 channels）。')
    } else {
      for (const row of value.channels) {
        const badge = `[${row.channel_type} · ${row.tier} · priority ${row.priority}]`
        const icon = iconForRow(row)
        const reading = [row.display ? `${icon} ${row.display}`.trim() : icon, row.fit !== undefined ? `fit=${row.fit} min=${row.min}` : '']
          .filter((part) => part !== '').join('  ')
        const effortText = row.effort !== undefined ? `  effort=${row.effort}` : ''
        const tail = row.warnings.length > 0 ? `  ⚠ ${row.warnings.join('；')}` : ''
        // M4.13 起行首 ⛔；M4.16 统一：不可派遣（gate 或 tight）同码 ⛔，原因见行尾理由
        // （gate 含「⛔ 月套餐额度已用…」、tight 含「动态沉底：5h/本周…」）。
        const unusableMark = row.dispatchable === false || row.sota_closed === true ? '⛔ ' : ''
        lines.push(`${row.rank}. ${unusableMark}${row.provider} / ${row.model}  ${badge}${reading ? `  ${reading}` : ''}${effortText}${tail}`)
      }
    }
  }
  lines.push('用法：按顺序把 provider/model 填进 subagent/tree_dispatch 的 assignee；被宿主策略门拒绝就换下一项；全被拒则省略 assignee 继承父路由。')
  lines.push('标记：🌕=运行态正常　🌓=有窗口告警（沉底/提示见理由）　💰=金额型　⚠=可派遣但有告警（无匹配/未核实/数据非机读/hint 提示）　⛔=当前不可派遣（SOTA 月套餐额度门关闭，或动态沉底：周窗口打满/5h 用尽/低余额——两种都别派，见行尾理由）')
  lines.push('思考等级：把行尾 effort 填进 subagent 顶层 reasoning_effort 或 tree_dispatch 的 assignee.effort；被 UNSUPPORTED_REASONING_EFFORT 拒绝时先用 list_subagent_models {provider,model} 查该模型可用档位。')
  // M4.14：模型视图脚注（模型段渲染时才出现——view=channels 与改动前文本逐行一致）。
  if (showModels) {
    lines.push('模型视图：同一模型在多个渠道可用时按渠道推荐序排列；单渠道模型也会列出。⛔=该模型/渠道当前不可派遣（额度门关闭或动态沉底），⚠=有告警但可派遣。')
  }
  // M4.13/M4.16：不可派遣说明行（仅当渠道表渲染且本清单内出现不可派遣行时——零噪音纪律；
  // view=models 时 ⛔ 信号已在模型段渠道项内联，不再单独出脚注）。
  if (showTable && value.channels.some((row) => row.dispatchable === false || row.sota_closed === true)) {
    const hasGate = value.channels.some((row) => row.sota_closed === true)
    const hasTight = value.channels.some((row) => row.tight === true)
    const why = [hasGate ? '月套餐额度门关闭（enforce_gate=true 时会被硬拦）' : '', hasTight ? '动态沉底（周窗口≥98%/5h≥阈值/余额低于下限——派进去会中途失败）' : ''].filter(Boolean).join('、')
    lines.push(`⛔ 说明：不可派遣行 = ${why}；已沉底，按顺序用下一项。`)
  }
  return lines.join('\n')
}

export function createDispatchPlanTool({ ctx, getRegistry, livecheck, logger, getQuota, readConfigValue, sotaGateState }) {
  return {
    name: TOOL_NAME,
    description:
      '派发预检：返回可直接粘贴进 assignee 的 provider/model/effort 优先清单（含余额读数与新鲜度），' +
      '派遣子会话前先调本工具；需要完整诊断表（routes/模型归并视图/告警明细）用 model_route_query。' +
      'M4.14 模型优先视图：按统一模型名归并出 models[]（单渠道模型也列出），deepseek-flash 这类多渠道' +
      '模型会列出全部可用渠道，渠道项带 state 状态标记（closed=⛔ 额度门关闭/warn=⚠ 有告警/ok），' +
      '全 closed 组 dispatchable=false（行首 ⛔ 不可派遣）；view 缺省 both（先模型段后渠道表），channels=等价旧行为（无模型段），' +
      'models=只渲染模型段。排序与 model_route_query 同源（monthly > voucher > prepaid → tier → priority）；行尾 effort 建议' +
      '按顶层 dispatch_effort_policy（uniform_high/by_tier/off，缺省 uniform_high）生成，填进 subagent 顶层' +
      ' reasoning_effort 或 tree_dispatch 的 assignee.effort；advisory-only：只建议不阻断，被宿主策略门拒绝时' +
      '按列表顺序换下一项，全被拒则省略 assignee 继承父路由。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        need: {
          type: 'object',
          additionalProperties: false,
          description: '能力需求（多键 AND）：每维给最低评级；省略或空对象 = 不做匹配（每行取渠道首个模型）。',
          properties: {
            coding: { type: 'string', enum: ['excellent', 'good', 'fair'], description: '最低编码评级' },
            tools: { type: 'string', enum: ['excellent', 'good', 'fair'], description: '最低工具调用评级' },
            long_context: { type: 'string', enum: ['excellent', 'good', 'fair'], description: '最低长上下文评级' },
            vision: { type: 'string', enum: ['excellent', 'good', 'fair'], description: '最低视觉评级' },
            world_knowledge: { type: 'string', enum: ['excellent', 'good', 'fair'], description: '最低世界知识评级' },
            orchestration: { type: 'string', enum: ['excellent', 'good', 'fair'], description: '最低策划调度评级' },
          },
        },
        limit: {
          type: 'integer',
          description: '返回行数，1..10（缺省 5）；超出范围按边界收敛。',
        },
        channel_type: {
          type: 'string',
          enum: CHANNEL_TYPE_VALUES,
          description: '只看该付费类型的渠道（monthly|voucher|prepaid）；缺省全给。',
        },
        view: {
          type: 'string',
          enum: VIEW_VALUES,
          description: '输出视图（M4.14）：both=缺省（先模型段后渠道表）；channels=等价旧行为（无模型段）；models=只渲染模型段（结构化 channels[] 不受影响）。',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          queried_at: { type: 'string' },
          snapshot_at: { type: 'string' },
          freshness_seconds: { type: 'integer' },
          machine_count: { type: 'integer' },
          pool_count: { type: 'integer' },
          effort_policy: { type: 'string', enum: [...EFFORT_POLICIES] },
          need: {
            type: 'object',
            additionalProperties: false,
            properties: {
              coding: { type: 'string', enum: ['excellent', 'good', 'fair'] },
              tools: { type: 'string', enum: ['excellent', 'good', 'fair'] },
              long_context: { type: 'string', enum: ['excellent', 'good', 'fair'] },
              vision: { type: 'string', enum: ['excellent', 'good', 'fair'] },
              world_knowledge: { type: 'string', enum: ['excellent', 'good', 'fair'] },
              orchestration: { type: 'string', enum: ['excellent', 'good', 'fair'] },
            },
          },
          // M4.14 模型优先视图（§3.2）：view≠channels 时出现；单渠道模型也列出（含未评级组——
          // 无档位键省略）。组排序=可用渠道最小 rank 升序→canonical 字典序；渠道项 rank/effort/
          // warnings 与 channels[] 同源；fit/min 仅该渠道此模型满足 need 时出现。
          // M4.14 增量（状态标记）：渠道项 state 与渠道表同一行同源（closed=额度门关闭/warn=有
          // warnings/ok=正常，恒发）；组级 dispatchable=false 表示全部渠道 closed（不可派遣）。
          models: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                canonical: { type: 'string' },
                dispatchable: { type: 'boolean', description: 'false=全部渠道不可派遣（额度门关闭或动态沉底）；true=有任一可派遣渠道。' },
                ratings: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    coding: { type: 'string', enum: ['excellent', 'good', 'fair', 'none'] },
                    tools: { type: 'string', enum: ['excellent', 'good', 'fair', 'none'] },
                    long_context: { type: 'string', enum: ['excellent', 'good', 'fair', 'none'] },
                    vision: { type: 'string', enum: ['excellent', 'good', 'fair', 'none'] },
                    world_knowledge: { type: 'string', enum: ['excellent', 'good', 'fair', 'none'] },
                    orchestration: { type: 'string', enum: ['excellent', 'good', 'fair', 'none'] },
                  },
                },
                channels: {
                  type: 'array',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      channel_id: { type: 'string' },
                      provider: { type: 'string' },
                      model: { type: 'string' },
                      rank: { type: 'integer' },
                      state: { type: 'string', enum: ['ok', 'warn', 'closed'], description: '与渠道表同一行同源：closed=当前不可派遣（额度门关闭或动态沉底，⛔）；warn=该行有 warnings（⚠，仍可派遣）；ok=正常。' },
                      dispatchable: { type: 'boolean', description: 'false=该渠道当前不可派遣（unavailable_reason 说明原因）；true=可派遣。' },
                      unavailable_reason: { type: 'string', enum: ['gate', 'tight'], description: '不可派遣原因：gate=SOTA 月套餐额度门关闭；tight=动态沉底（周窗口打满/5h 用尽/低余额）。' },
                      effort: { type: 'string', enum: ['high', 'max'] },
                      fit: { type: 'integer' },
                      min: { type: 'integer' },
                      warnings: { type: 'array', items: { type: 'string' } },
                    },
                    required: ['channel_id', 'provider', 'model', 'rank', 'state'],
                  },
                },
              },
              required: ['canonical', 'dispatchable', 'channels'],
            },
          },
          // M4.14：need 过滤统计（仅 need≠null 且 view≠channels 时出现；被滤模型数量）。
          meta: {
            type: 'object',
            additionalProperties: false,
            properties: {
              need_filtered_models: { type: 'integer' },
            },
            required: ['need_filtered_models'],
          },
          channels: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                rank: { type: 'integer' },
                provider: { type: 'string' },
                model: { type: 'string' },
                channel_type: { type: 'string', enum: ['monthly', 'voucher', 'prepaid'] },
                tier: { type: 'string', enum: ['overseas_sota', 'domestic_sota', 'bulk'] },
                priority: { type: 'integer' },
                display: { type: 'string' },
                state: { type: 'string', enum: ['machine', 'machine_tight', 'machine_hint', 'manual', 'unknown'] },
                reason: { type: 'string' },
                fit: { type: 'integer' },
                min: { type: 'integer' },
                effort: { type: 'string', enum: ['high', 'max'] },
                sota_closed: { type: 'boolean' },
                tight: { type: 'boolean', description: 'true=该渠道动态沉底（周窗口打满/5h 用尽/低余额）。' },
                dispatchable: { type: 'boolean', description: 'false=当前不可派遣（额度门关闭或动态沉底），与行首 ⛔ 同源。' },
                unavailable_reason: { type: 'string', enum: ['gate', 'tight'] },
                warnings: { type: 'array', items: { type: 'string' } },
              },
              required: ['rank', 'provider', 'model', 'channel_type', 'tier', 'priority', 'display', 'state', 'warnings'],
            },
          },
          notes: { type: 'array', items: { type: 'string' } },
        },
        required: ['queried_at', 'snapshot_at', 'machine_count', 'pool_count', 'effort_policy', 'channels', 'notes'],
      },
      render: (args, value) => [{ type: 'text', text: renderDispatchPlan(value, args?.view) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (args !== undefined && (typeof args !== 'object' || Array.isArray(args))) {
        throw new Error(`${TOOL_NAME}: arguments must be an object`)
      }
      // 入参校验全部先于任何 IO（任务书 §3.1：非法入参必须在 IO 之前报错）。
      const needResult = normalizeNeed(args?.need)
      if (needResult.invalid) {
        throw new Error(`${TOOL_NAME}: need 参数非法：${needResult.invalid.message}`)
      }
      const need = needResult.need !== null && Object.keys(needResult.need).length > 0 ? needResult.need : null
      const rawLimit = args?.limit
      if (rawLimit !== undefined && (typeof rawLimit !== 'number' || !Number.isFinite(rawLimit))) {
        throw new Error(`${TOOL_NAME}: limit 参数非法：必须是 1..10 的整数`)
      }
      const limit = rawLimit === undefined ? 5 : Math.min(10, Math.max(1, Math.floor(rawLimit)))
      const channelType = args?.channel_type
      if (channelType !== undefined && !CHANNEL_TYPE_VALUES.includes(channelType)) {
        throw new Error(`${TOOL_NAME}: channel_type 参数非法：${JSON.stringify(channelType ?? null)}（允许 ${CHANNEL_TYPE_VALUES.join('|')}，大小写敏感）`)
      }
      const rawView = args?.view
      if (rawView !== undefined && !VIEW_VALUES.includes(rawView)) {
        throw new Error(`${TOOL_NAME}: view 参数非法：${JSON.stringify(rawView ?? null)}（允许 ${VIEW_VALUES.join('|')}，大小写敏感）`)
      }
      const view = rawView === undefined ? 'both' : rawView

      // 共享装配（M4.11 复用红线）：与 model_route_query 同一份 routes 构建/排序/余额/动态实现。
      // M4.13：sotaGateState = apply 侧共享 store（enforce_gate 硬门数据源；缺省 null 跳过写回）。
      const assembly = await assembleRouteTable({ getRegistry, livecheck, logger, getQuota, readConfigValue, need, sotaGateState })
      const pool = channelType === undefined
        ? assembly.routes
        : assembly.routes.filter((route) => route.channel_type === channelType)
      const machineCount = pool.filter((route) => route.balance_source === 'machine').length

      // effort 策略（M4.12）：readConfigValue 读入 → normalizeEffortPolicy 归一；闭集外坏值
      // 不抛（读侧宽容），但发 advisory note 提示实际生效值。
      const rawPolicy = readConfigValue('dispatch_effort_policy')
      const policy = normalizeEffortPolicy(rawPolicy)

      const queriedMs = Date.now()
      const queriedAt = new Date(queriedMs).toISOString()
      const snapshotAt = assembly.quotaAvailable ? String(assembly.quotaView.as_of ?? '') : ''
      const snapshotMs = snapshotAt !== '' ? Date.parse(snapshotAt) : NaN
      const freshnessSeconds = Number.isFinite(snapshotMs) ? Math.max(0, Math.round((queriedMs - snapshotMs) / 1000)) : null

      // M4.14：rowOf 对全 pool 计算一次（渠道表 shown 行与模型视图渠道项共用同一份产物——勿
      // 二次计算）；rows = poolRows.slice(0, limit) 与旧 shown.map((route, index) => rowOf) 逐键
      // 同值（shown[i] = pool[i]，index 映射一致）。
      const poolRows = pool.map((route, index) => {
        const row = rowOf(route, index, need, assembly.registry, assembly.aliases, assembly.ratingTable, policy)
        const reasonText = [
          route.dynamic?.state === 'tight' ? `动态沉底：${(route.dynamic.reasons ?? []).join('；')}` : '',
          route.warning ? `warning=${route.warning.reason}` : '',
        ].filter((part) => part !== '').join('；')
        return {
          ...row,
          ...(reasonText !== '' ? { reason: reasonText } : {}),
        }
      })
      const rows = poolRows.slice(0, limit)
      // M4.14 模型优先视图（view=channels 不构建——结构化与文本均等价旧行为）。
      const modelsView = view !== 'channels'
        ? buildModelsView(pool, poolRows, need, assembly.registry, assembly.ratingTable)
        : null

      const notes = []
      if (rawPolicy !== undefined && rawPolicy !== policy) {
        notes.push(`dispatch_effort_policy 值非法（${JSON.stringify(rawPolicy)}），已按 uniform_high 处理`)
      }
      if (snapshotAt === '') notes.push('无 quota 快照：余额为人工登记/无登记，数值仅供参考')
      else if (freshnessSeconds > FRESH_SECONDS) notes.push(`quota 快照偏旧（距今 ${freshnessSeconds}s > ${FRESH_SECONDS}s），建议重查`)
      if (assembly.quotaDegraded) notes.push('quota 处于降级期：展示的是最近一次成功快照（stale）')
      if (need !== null) notes.push('need 匹配为 advisory：无匹配渠道仍在列（标 ⚠），最终选择权在会话与用户')
      // M4.13：SOTA 月套餐额度门脚注（仅当本池存在受门渠道时出现——零噪音纪律；
      // 无受门渠道/门关闭时 notes 与改动前 identical）。closed 渠道已沉底（dynamicTight），
      // 沉出 limit 窗口也在此交代数量；enforce 状态由 enforce_gate 决定（缺省 false 仅 advisory）。
      const sotaGatedRows = pool.filter((route) => route.sota_gate?.gated === true)
      if (sotaGatedRows.length > 0) {
        const closedCount = sotaGatedRows.filter((route) => route.sota_gate?.state === 'closed').length
        const unknownCount = sotaGatedRows.filter((route) => route.sota_gate?.state === 'unknown').length
        const rawSotaFloor = readConfigValue('sota_monthly_floor_pct')
        const floorPct = typeof rawSotaFloor === 'number' && Number.isFinite(rawSotaFloor) && rawSotaFloor >= 1 && rawSotaFloor <= 100 ? rawSotaFloor : 30
        const enforceGate = readConfigValue('enforce_gate') === true
        notes.push(
          `SOTA 月套餐额度门：月剩余 ≤${floorPct}% 时受门渠道停用（sota_monthly_floor_pct 可调）；`
          + `本池受门 ${sotaGatedRows.length} 条，closed ${closedCount} 条${unknownCount > 0 ? `、读数缺失 ${unknownCount} 条（unknown 放行）` : ''}`
          + (enforceGate
            ? '（enforce_gate=true：subagent/tree_dispatch 的 assignee.provider 指向 closed 渠道会被硬拦）'
            : '（enforce_gate=false：仅 advisory 沉底标注）'),
        )
      }

      return {
        queried_at: queriedAt,
        snapshot_at: snapshotAt,
        ...(freshnessSeconds !== null ? { freshness_seconds: freshnessSeconds } : {}),
        machine_count: machineCount,
        pool_count: pool.length,
        effort_policy: policy,
        ...(need !== null ? { need: { ...need } } : {}),
        ...(modelsView !== null ? { models: modelsView.models } : {}),
        ...(modelsView !== null && need !== null ? { meta: { need_filtered_models: modelsView.needFiltered } } : {}),
        channels: rows,
        notes,
      }
      // 文本图标（🌕🌓💰）在 render 阶段按 state/display 重算，不进结构化输出（iconForRow）。
    },
  }
}
