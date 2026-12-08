/**
 * selfcheck/quota-gate.test.mjs — M4.13 交付：SOTA 渠道月套餐额度门。
 * 覆盖任务书 docs/briefs/m4.13-sota-quota-gate.md §3.2/§3.4/§4 自检 +
 * lead 2026-12-08 两次更正（窗口层级判定值选取 m00163 / 双渠道读数映射 m00211）：
 *  §1 判定纯函数（月优先 / 无月→最大窗口 / 无窗口→unknown / 边界 70 / floor 回落）；
 *  §2 sota_gate route 形状（gated/state/floor_pct 恒发，其余条件发；非法 state 归一 unknown）；
 *  §3 共享 store（双键写入 / closed 行 suggestion / 覆盖式重建 / 空 entries 清空）；
 *  §4 guard 放行矩阵（工具名 / enforce_gate / provider / 非受门 / 无判定 / 非 closed / 过期）
 *     + deny 形态（reason 含 suggestion 与读数原文、info 字段）+ 故障放行；
 *  §5 model_route_query 集成：月 100% + 5h 0% → closed 沉底（m00163 核心语义）；
 *     双受门渠道不同读数只关一条（m00211）；非受门渠道零耦合；门关闭（[]）identical 回归；
 *     读数缺失（金额型行）→ unknown 放行不沉底（数据缺失不判死红线）；
 *  §6 mroute_dispatch_plan 集成：sota_closed 行键 / ⛔ 渲染 / 脚注 / notes 受门统计；
 *  §7 工具 schema 声明（sota_gate / metrics.month_pct / 禁 type 数组回归）；
 *  §8 源码级断言：index.js guard 注册以 enforce_gate===true 为前提（false 不注册任何 hook），
 *     ranking.js 五键顺序零 SOTA 污染，tool-query.js 写回 store 调用存在。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { readRegistry } from '../lib/registry.js'
import { createRouteQueryTool, renderRouteResult } from '../lib/tool-query.js'
import { createDispatchPlanTool, renderDispatchPlan } from '../lib/tool-dispatch-plan.js'
import { normalizeQuotaSnapshot } from '../lib/quota-view.js'
import {
  DEFAULT_SOTA_GATE_CHANNELS,
  DEFAULT_SOTA_MONTHLY_FLOOR_PCT,
  GUARDED_DISPATCH_TOOLS,
  SOTA_GATE_FRESH_MS,
  monthlyUsedPctOf,
  gateReadingOf,
  windowsTextOf,
  sotaGateOf,
  sotaGateRouteOf,
  createSotaGateStore,
  updateSotaGateStore,
  makeSotaGuard,
} from '../lib/quota-gate.js'
import os from 'node:os'

const logger = { info() {}, warn() {}, error() {} }
const TMP = os.tmpdir() + '/mroute-m413-sota-gate-selfcheck'
const EXEC = {}

// ── fixture：真机生效口径（m00211：多账号平台行 id = `<平台id>#<keyRef>`）──────────

const CHANNEL_MODELS = {
  'zai-coding-cn': ['glm-5.3', 'glm-5.3-flash'],
  opencodegosota: ['glm-5.3', 'deepseek-v4-pro'],
  'opencode-go': ['qwen3.8-flash', 'deepseek-v4.1-flash', 'glm-5.3-flash', 'mimo-v2.6-flash'],
  'deepseek-official': ['deepseek-flash', 'deepseek-v4-pro'],
}

const CHANNEL_META = {
  'zai-coding-cn': { channel_type: 'monthly', tier: 'domestic_sota', priority: 90, quota_platform: 'zhipu', quota_account_verified: true },
  opencodegosota: { channel_type: 'monthly', tier: 'domestic_sota', priority: 85, quota_platform: 'opencode', quota_account_verified: true },
  'opencode-go': { channel_type: 'monthly', tier: 'domestic_sota', priority: 80, quota_platform: 'opencode', quota_account_verified: true },
  'deepseek-official': { channel_type: 'prepaid', tier: 'domestic_sota', priority: 70 },
}

function channelsOf() {
  return Object.entries(CHANNEL_MODELS).map(([id, models]) => ({
    id,
    routeProvider: id,
    models: [...models],
    ...CHANNEL_META[id],
  }))
}

function registryOf() {
  return readRegistry({ channels: channelsOf() }, logger)
}

const monthView = (used) => [
  { label: '5 小时窗口', display: `已用 ${used === 100 ? 0 : 31}%` },
  { label: '本周窗口', display: '已用 24%' },
  { label: '本月', display: `已用 ${used}%` },
]

/**
 * quota 快照（providerKeyRefs 逐渠道认领，复刻真机 m00211 取证）。
 * 缺省 = m00163 场景：opencode-go / opencodegosota 同账号同月额度（月 100% + 5h 0%）。
 */
function quotaStateOf({ opencodeGo = 100, opencodegosota = 100, zai = 10 } = {}) {
  const snapshot = {
    refreshedAt: new Date().toISOString(),
    providers: [
      { id: `opencode#OPENCODE_GO_API_KEY`, status: 'ok', items: monthView(opencodeGo) },
      { id: `opencode#OPENCODEGOSOTA_API_KEY`, status: 'ok', items: monthView(opencodegosota) },
      { id: 'zhipu', status: 'ok', items: monthView(zai) },
    ],
    providerKeyRefs: { 'opencode-go': 'OPENCODE_GO_API_KEY', opencodegosota: 'OPENCODEGOSOTA_API_KEY' },
  }
  return { view: normalizeQuotaSnapshot(snapshot), degraded: false, breaker: 'closed' }
}

/** 金额型快照（无窗口项）：两 opencode 行 → SOTA 门 unknown（金额均 >¥10，不触发 M4.5 金额沉底——隔离变量）。 */
function amountQuotaStateOf() {
  const snapshot = {
    refreshedAt: new Date().toISOString(),
    providers: [
      { id: `opencode#OPENCODE_GO_API_KEY`, status: 'ok', items: [{ label: '余额', display: '¥35.12' }] },
      { id: `opencode#OPENCODEGOSOTA_API_KEY`, status: 'ok', items: [{ label: '余额', display: '¥28.83' }] },
      { id: 'zhipu', status: 'ok', items: monthView(10) },
    ],
    providerKeyRefs: { 'opencode-go': 'OPENCODE_GO_API_KEY', opencodegosota: 'OPENCODEGOSOTA_API_KEY' },
  }
  return { view: normalizeQuotaSnapshot(snapshot), degraded: false, breaker: 'closed' }
}

function queryTool({ quota = quotaStateOf(), readConfigValue = () => undefined, sotaGateState = null } = {}) {
  const livecheck = { async check() { return { status: 'ok', detail: '', availableModels: [] } } }
  return createRouteQueryTool({
    ctx: {},
    getRegistry: () => registryOf(),
    livecheck,
    logger,
    decisionsBaseDir: TMP,
    getQuota: async () => quota,
    readConfigValue,
    sotaGateState,
  })
}

// ── §1 判定纯函数 ────────────────────────────────────────────────────────

test('§1 判定值选取：本月窗口优先；无月标签退最大窗口；无窗口 → null', () => {
  const month100 = { windows: [{ label: '5 小时窗口', used_pct: 0 }, { label: '本周窗口', used_pct: 24 }, { label: '本月', used_pct: 100 }] }
  assert.equal(monthlyUsedPctOf(month100), 100, '月窗口优先')
  assert.deepEqual(gateReadingOf(month100), { kind: 'month', value: 100 })

  // m00163 核心：月 100% + 5h 0% 不是矛盾读数——按月判 100
  const noMonth = { windows: [{ label: '5 小时窗口', used_pct: 90 }, { label: '本周窗口', used_pct: 50 }] }
  assert.equal(monthlyUsedPctOf(noMonth), null)
  assert.deepEqual(gateReadingOf(noMonth), { kind: 'window_max', value: 90 }, '无月标签 → 最大窗口')

  for (const empty of [null, undefined, {}, { windows: [] }, { balance: 5, currency: 'CNY' }, { display: '¥35.12' }]) {
    assert.equal(gateReadingOf(empty), null, `无窗口读数 → null（不猜）：${JSON.stringify(empty)}`)
  }
})

test('§1 closed 边界：判定值 ≥ 100 - floor（floor 30 → 70 关 / 69.9 开）；floor 非法回落 30', () => {
  const at70 = sotaGateOf({ channelId: 'opencode-go', balance: { windows: [{ label: '本月', used_pct: 70 }] }, channels: ['opencode-go'], floorPct: 30 })
  assert.equal(at70.state, 'closed')
  assert.equal(at70.used_pct, 70)
  assert.equal(at70.remaining_pct, 30)

  const below = sotaGateOf({ channelId: 'opencode-go', balance: { windows: [{ label: '本月', used_pct: 69.9 }] }, channels: ['opencode-go'], floorPct: 30 })
  assert.equal(below.state, 'ok')

  for (const bogus of [undefined, null, 'bad', 0, 101, Number.NaN]) {
    const gate = sotaGateOf({ channelId: 'opencode-go', balance: { windows: [{ label: '本月', used_pct: 50 }] }, channels: ['opencode-go'], floorPct: bogus })
    assert.equal(gate.floor_pct, DEFAULT_SOTA_MONTHLY_FLOOR_PCT, `floor 非法 ${String(bogus)} 回落 30`)
  }

  const floor5 = sotaGateOf({ channelId: 'opencode-go', balance: { windows: [{ label: '本月', used_pct: 94 }] }, channels: ['opencode-go'], floorPct: 5 })
  assert.equal(floor5.state, 'ok', 'floor 5 → 剩 6% ≥ 5% 不关')
  assert.equal(floor5.remaining_pct, 6)
  const floor5Hit = sotaGateOf({ channelId: 'opencode-go', balance: { windows: [{ label: '本月', used_pct: 96 }] }, channels: ['opencode-go'], floorPct: 5 })
  assert.equal(floor5Hit.state, 'closed', 'floor 5 → 剩 4% < 5% 关')
})

test('§1 非受门渠道不判；缺省受门表 = [opencode-go, opencodegosota]；显式 [] 关门', () => {
  const notGated = sotaGateOf({ channelId: 'zai-coding-cn', balance: { windows: [{ label: '本月', used_pct: 100 }] }, channels: ['opencode-go', 'opencodegosota'], floorPct: 30 })
  assert.equal(notGated.gated, false)
  assert.equal(notGated.state, 'ok')
  assert.equal(notGated.used_pct, null, '非受门不取判定值')

  const defaultList = sotaGateOf({ channelId: 'opencodegosota', balance: { windows: [{ label: '本月', used_pct: 50 }] }, channels: undefined })
  assert.equal(defaultList.gated, true, 'channels 未配置（volatile 缺省）→ 缺省表')

  const gateOff = sotaGateOf({ channelId: 'opencode-go', balance: { windows: [{ label: '本月', used_pct: 100 }] }, channels: [], floorPct: 30 })
  assert.equal(gateOff.gated, false, '显式 [] → 门整体关闭')
  assert.deepEqual(DEFAULT_SOTA_GATE_CHANNELS, ['opencode-go', 'opencodegosota'])
})

test('§1 无窗口读数（金额型/manual/无 machine）→ unknown：不判死、不沉底、不拦截', () => {
  for (const balance of [null, undefined, { balance: 35.12, currency: 'CNY', display: '¥35.12' }, { display: '在线', mode: 'status' }]) {
    const gate = sotaGateOf({ channelId: 'opencode-go', balance, channels: ['opencode-go'], floorPct: 30 })
    assert.equal(gate.state, 'unknown', `unknown：${JSON.stringify(balance)}`)
    assert.equal(gate.used_pct, null)
    assert.ok(gate.reason.includes('unknown'), 'reason 说明 unknown 语义')
  }
})

test('§1 reason 文案（m00163 模板）与 windows 读数原文', () => {
  const balance = { windows: [{ label: '5 小时窗口', used_pct: 0 }, { label: '本周窗口', used_pct: 24 }, { label: '本月', used_pct: 100 }], display: '5h 0% · 本周 24% · 本月 100%' }
  const gate = sotaGateOf({ channelId: 'opencode-go', balance, channels: ['opencode-go'], floorPct: 30 })
  assert.equal(gate.reason, '⛔ 月套餐额度已用 100%（剩余 0% ≤ 下限 30%） · windows: 5h 0% · 本周 24% · 本月 100%')
  assert.equal(gate.windows, '5h 0% · 本周 24% · 本月 100%')
  assert.equal(windowsTextOf({ windows: [{ label: '本月', used_pct: 100 }] }), '本月 100%', 'display 缺失时按 windows 拼串')

  const windowMax = sotaGateOf({ channelId: 'opencode-go', balance: { windows: [{ label: '5h', used_pct: 90 }] }, channels: ['opencode-go'], floorPct: 30 })
  assert.ok(windowMax.reason.startsWith('⛔ 窗口用量 90%（无月标签，按最大窗口判；'), windowMax.reason)
})

// ── §2 sota_gate route 形状 ──────────────────────────────────────────────

test('§2 sotaGateRouteOf：gated/state/floor_pct 恒发；其余按值条件发；非法 state 归一 unknown', () => {
  const closed = sotaGateRouteOf(sotaGateOf({ channelId: 'opencode-go', balance: { windows: [{ label: '本月', used_pct: 100 }] }, channels: ['opencode-go'], floorPct: 30 }))
  assert.deepEqual(Object.keys(closed).sort(), ['basis', 'floor_pct', 'gated', 'reason', 'remaining_pct', 'state', 'used_pct', 'windows'].sort())
  assert.equal(closed.basis, 'month')

  const ok = sotaGateRouteOf({ gated: true, state: 'ok', floor_pct: 30, used_pct: 10, remaining_pct: 90, basis: 'month' })
  assert.ok(!('reason' in ok) && !('windows' in ok), 'ok 行无 reason/windows 噪音')

  const unknown = sotaGateRouteOf({ gated: true, state: 'unknown', floor_pct: 30, reason: '读数缺失' })
  assert.ok(!('basis' in unknown) && !('used_pct' in unknown), 'unknown 不发 basis/used_pct')
  assert.ok('reason' in unknown, 'unknown 保留 reason（对账）')

  assert.equal(sotaGateRouteOf({ gated: true, state: 'bogus' }).state, 'unknown')
  assert.equal(sotaGateRouteOf(null).gated, false)
  assert.equal(sotaGateRouteOf(null).floor_pct, DEFAULT_SOTA_MONTHLY_FLOOR_PCT)
})

// ── §3 共享 store ────────────────────────────────────────────────────────

test('§3 updateSotaGateStore：双键写入 / closed suggestion / 覆盖式重建 / 空 entries 清空', () => {
  const store = createSotaGateStore()
  assert.equal(store.updatedAtMs, 0)

  const now = Date.now()
  const closedGate = { gated: true, state: 'closed', floor_pct: 30, used_pct: 100, remaining_pct: 0, basis: 'month', reason: '⛔ 月套餐额度已用 100%', windows: 'w' }
  const okGate = { gated: true, state: 'ok', floor_pct: 30, used_pct: 10, basis: 'month' }
  updateSotaGateStore(store, [
    { channel_id: 'opencode-go', provider: 'opencode-go', models: ['m-a'], sota_gate: closedGate },
    { channel_id: 'opencodegosota', provider: 'opencodegosota', models: ['m-b'], sota_gate: okGate },
  ], now)
  assert.equal(store.updatedAtMs, now)
  assert.equal(store.byProvider.get('opencode-go').state, 'closed')
  assert.equal(store.byProvider.get('opencodegosota').state, 'ok', 'ok 判定也入 store（供面板/诊断）')
  assert.ok(store.byProvider.get('opencode-go').suggestion.includes('建议改用 opencodegosota 的 m-b'), store.byProvider.get('opencode-go').suggestion)

  // channel_id ≠ provider 的渠道：双键都命中
  updateSotaGateStore(store, [
    { channel_id: 'alt-id', provider: 'prov-x', models: [], sota_gate: { gated: true, state: 'closed', floor_pct: 30 } },
  ], now)
  assert.equal(store.byProvider.get('alt-id').state, 'closed')
  assert.equal(store.byProvider.get('prov-x').state, 'closed')
  assert.ok(!store.byProvider.has('opencode-go'), '覆盖式重建：上一轮判定不残留')

  // 空 routes（受门渠道被移出注册表）→ 清空旧判定（旧 closed 不再 deny）
  updateSotaGateStore(store, [], now + 1000)
  assert.equal(store.byProvider.size, 0)
  assert.equal(store.updatedAtMs, 0)

  // 全 closed 且后面无行 → fallback suggestion
  updateSotaGateStore(store, [
    { channel_id: 'a', provider: 'a', models: [], sota_gate: closedGate },
    { channel_id: 'b', provider: 'b', models: [], sota_gate: closedGate },
  ], now)
  assert.ok(store.byProvider.get('a').suggestion.includes('建议先调用 mroute_dispatch_plan'), store.byProvider.get('a').suggestion)
})

// ── §4 guard 放行矩阵 + deny 形态 ────────────────────────────────────────

function guardedStore(state = 'closed', extra = {}) {
  const store = createSotaGateStore()
  const gate = { gated: true, state, floor_pct: 30, used_pct: 100, remaining_pct: 0, basis: 'month', reason: '⛔ 月套餐额度已用 100%（剩余 0% ≤ 下限 30%） · windows: 5h 0% · 本周 24% · 本月 100%', windows: 'w', ...extra }
  updateSotaGateStore(store, [{ channel_id: 'opencode-go', provider: 'opencode-go', models: ['m-a'], sota_gate: gate }], Date.now())
  return store
}

const CONFIG_ON = () => ({ enforce_gate: true, sota_gate_channels: ['opencode-go', 'opencodegosota'] })
const configOf = (map) => (key) => map[key]
const EXECUTION = (name, provider) => ({ name, arguments: { assignee: provider === undefined ? {} : { provider, model: 'm' } }, callId: 'c1' })

test('§4 guard：三派遣工具之外 / enforce_gate 关 / provider 缺席或非受门 / 无判定 / 非 closed → 放行', () => {
  const store = guardedStore()
  const guard = makeSotaGuard({ store, readConfigValue: configOf(CONFIG_ON()), logger })
  assert.deepEqual(GUARDED_DISPATCH_TOOLS, ['subagent', 'subagent_fork', 'tree_dispatch'])

  assert.equal(guard(EXECUTION('pwsh', 'opencode-go')), undefined, '非派遣工具不管')
  assert.equal(guard(EXECUTION('subagent', undefined)), undefined, 'assignee.provider 未提供 → 继承父路由语义，放行')
  assert.equal(guard(EXECUTION('subagent', 'zai-coding-cn')), undefined, '非受门 provider 放行')

  assert.equal(makeSotaGuard({ store, readConfigValue: configOf({}), logger })(EXECUTION('subagent', 'opencode-go')), undefined, 'enforce_gate 缺省 false → 放行（advisory-only）')
  assert.equal(makeSotaGuard({ store, readConfigValue: () => undefined, logger })(EXECUTION('subagent', 'opencode-go')), undefined)

  const emptyStore = createSotaGateStore()
  assert.equal(makeSotaGuard({ store: emptyStore, readConfigValue: configOf(CONFIG_ON()), logger })(EXECUTION('subagent', 'opencode-go')), undefined, 'store 无判定 → 放行')

  const okStore = guardedStore('ok', { used_pct: 10, remaining_pct: 90 })
  assert.equal(makeSotaGuard({ store: okStore, readConfigValue: configOf(CONFIG_ON()), logger })(EXECUTION('subagent', 'opencode-go')), undefined, '判定 ok → 放行')

  const unknownStore = guardedStore('unknown', { used_pct: null, remaining_pct: null, basis: null, reason: '读数缺失' })
  assert.equal(makeSotaGuard({ store: unknownStore, readConfigValue: configOf(CONFIG_ON()), logger })(EXECUTION('subagent', 'opencode-go')), undefined, 'unknown → 放行（数据缺失不判死）')

  // 配置热更即时：sota_gate_channels 改空后 deny 不再生效
  assert.equal(guard(EXECUTION('subagent', 'opencode-go')) !== undefined, true, '基线：正常 closed + enforce → deny')
  const channelOff = makeSotaGuard({ store, readConfigValue: configOf({ enforce_gate: true, sota_gate_channels: [] }), logger })
  assert.equal(channelOff(EXECUTION('subagent', 'opencode-go')), undefined, 'sota_gate_channels=[] 热更 → 放行')
})

test('§4 guard：判定过期（> FRESH_MS）→ 放行', () => {
  const store = createSotaGateStore()
  const staleAt = Date.now() - SOTA_GATE_FRESH_MS - 1000
  updateSotaGateStore(store, [{ channel_id: 'opencode-go', provider: 'opencode-go', models: [], sota_gate: { gated: true, state: 'closed', floor_pct: 30, used_pct: 100, remaining_pct: 0 } }], staleAt)
  const guard = makeSotaGuard({ store, readConfigValue: configOf(CONFIG_ON()), logger })
  assert.equal(guard(EXECUTION('subagent', 'opencode-go')), undefined, '陈旧判定宁可放行不误杀')
})

test('§4 guard deny 形态：{reason, info}，reason 含 suggestion 与读数原文（对账）', () => {
  const store = guardedStore()
  const gate = { gated: true, state: 'closed', floor_pct: 30, used_pct: 100, remaining_pct: 0, basis: 'month', reason: '⛔ 月套餐额度已用 100%（剩余 0% ≤ 下限 30%） · windows: 5h 0% · 本周 24% · 本月 100%' }
  updateSotaGateStore(store, [
    { channel_id: 'opencode-go', provider: 'opencode-go', models: ['m-a'], sota_gate: gate },
    { channel_id: 'zai-coding-cn', provider: 'zai-coding-cn', models: ['glm-5.3'] },
  ], Date.now())
  const guard = makeSotaGuard({ store, readConfigValue: configOf(CONFIG_ON()), logger })
  const denial = guard(EXECUTION('tree_dispatch', 'opencode-go'))
  assert.ok(denial && typeof denial === 'object')
  assert.ok(denial.reason.startsWith('[mroute] SOTA 月套餐额度门（enforce_gate）：opencode-go 本月已用 100%'), denial.reason)
  assert.ok(denial.reason.includes('剩余 0% ≤ 下限 30%'), denial.reason)
  assert.ok(denial.reason.includes('建议改用 zai-coding-cn 的 glm-5.3'), denial.reason)
  assert.ok(denial.reason.includes('读数原文：⛔ 月套餐额度已用 100%'), denial.reason)
  assert.deepEqual(Object.keys(denial.info).sort(), ['basis', 'floor_pct', 'gate', 'plugin', 'provider', 'remaining_pct', 'used_pct'].sort())
  assert.equal(denial.info.plugin, 'mroute')
  assert.equal(denial.info.gate, 'sota_monthly')
  assert.equal(denial.info.provider, 'opencode-go')
})

test('§4 guard 自身故障 → 放行并留痕（宁可放行不误杀）', () => {
  const boom = new Proxy({}, { get() { throw new Error('store broken') } })
  const guard = makeSotaGuard({ store: boom, readConfigValue: configOf(CONFIG_ON()), logger })
  assert.equal(guard(EXECUTION('subagent', 'opencode-go')), undefined)
})

// ── §5 model_route_query 集成 ────────────────────────────────────────────

test('§5 月 100% + 5h 0% → closed 沉底（m00163 核心语义）：⛔ 前缀 / dynamic tight / month_pct / store 写回', async () => {
  const sotaGateState = createSotaGateStore()
  const tool = queryTool({ sotaGateState })
  const value = await tool.execute({}, EXEC)
  const byId = new Map(value.routes.map((route) => [route.channel_id, route]))

  const go = byId.get('opencode-go')
  assert.equal(go.sota_gate.gated, true)
  assert.equal(go.sota_gate.state, 'closed', '月 100% + 5h 0% → closed（不是矛盾读数）')
  assert.equal(go.sota_gate.used_pct, 100)
  assert.equal(go.sota_gate.remaining_pct, 0)
  assert.equal(go.sota_gate.basis, 'month')
  assert.equal(go.dynamic.state, 'tight', 'closed 注入 M4.5 dynamicTight 沉底通道')
  assert.equal(go.dynamic.metrics.month_pct, 100)
  assert.ok(go.dynamic.reasons[0].startsWith('⛔ 月套餐额度已用 100%'), go.dynamic.reasons.join('；'))

  const gosota = byId.get('opencodegosota')
  assert.equal(gosota.sota_gate.state, 'closed', '同账号同月额度 → 同判')

  // 沉底后排序：monthly ok（zai）→ prepaid（deepseek-official）→ 两条 closed 沉底（gosota 85 > go 80）
  assert.deepEqual(value.routes.map((route) => route.channel_id), ['zai-coding-cn', 'deepseek-official', 'opencodegosota', 'opencode-go'])

  const text = renderRouteResult(value)
  assert.ok(text.includes('⛔ '), 'closed 渠道行 ⛔ 前缀')
  assert.ok(text.includes('⚠ 动态沉底: ⛔ 月套餐额度已用 100%（剩余 0% ≤ 下限 30%） · windows: 5h 0% · 本周 24% · 本月 100%'), text)

  // 共享 store 写回（enforce 硬门数据源；双渠道 closed）
  assert.equal(sotaGateState.byProvider.get('opencode-go').state, 'closed')
  assert.equal(sotaGateState.byProvider.get('opencodegosota').state, 'closed')
  assert.ok(sotaGateState.updatedAtMs > 0)
})

test('§5 双受门渠道不同读数（m00211）：gosota 月 10% 开 / opencode-go 月 100% 关，只沉后者', async () => {
  const tool = queryTool({ quota: quotaStateOf({ opencodegosota: 10 }) })
  const value = await tool.execute({}, EXEC)
  const byId = new Map(value.routes.map((route) => [route.channel_id, route]))
  assert.equal(byId.get('opencodegosota').sota_gate.state, 'ok')
  assert.equal(byId.get('opencodegosota').sota_gate.used_pct, 10)
  assert.equal(byId.get('opencodegosota').dynamic.state, 'ok', 'ok 不注入 tight')
  assert.equal(byId.get('opencode-go').sota_gate.state, 'closed')
  assert.deepEqual(value.routes.map((route) => route.channel_id), ['zai-coding-cn', 'opencodegosota', 'deepseek-official', 'opencode-go'])
})

test('§5 非受门渠道零耦合：zai 月 100% 不判门、不沉底、无 sota_gate 键（M4.12 行为不变）', async () => {
  const tool = queryTool({ quota: quotaStateOf({ zai: 100 }) })
  const value = await tool.execute({}, EXEC)
  const zai = value.routes.find((route) => route.channel_id === 'zai-coding-cn')
  assert.equal(zai.dynamic.state, 'ok', '月窗口不触发 M4.5（只认 5h/周）——M4.12 行为回归锚')
  assert.equal('sota_gate' in zai, false, '非受门渠道不出现 sota_gate 键')
  const text = renderRouteResult(value)
  assert.ok(!text.includes('⛔ zai'), text)
})

test('§5 门关闭（sota_gate_channels=[]）→ 输出与改动前 identical：月 100% 也不沉底', async () => {
  const tool = queryTool({ readConfigValue: (key) => (key === 'sota_gate_channels' ? [] : undefined) })
  const value = await tool.execute({}, EXEC)
  for (const route of value.routes) {
    assert.equal('sota_gate' in route, false, `${route.channel_id} 无 sota_gate 键`)
    assert.equal(route.dynamic.state, 'ok', '月 100% 不再触发 SOTA 沉底（M4.12 行为）')
    assert.ok(!('month_pct' in route.dynamic.metrics), '无 month_pct 注入（week/h5 等 M4.12 指标照常）')
  }
  assert.deepEqual(value.routes.map((route) => route.channel_id), ['zai-coding-cn', 'opencodegosota', 'opencode-go', 'deepseek-official'], '全 monthly 在前、priority 降序（无沉底）')
  const text = renderRouteResult(value)
  assert.ok(!text.includes('⛔'), '渲染零 SOTA 噪音')
})

test('§5 读数缺失（金额型行）→ unknown：放行不沉底不拦截；routes 键仍带判定（对账）', async () => {
  const tool = queryTool({ quota: amountQuotaStateOf() })
  const value = await tool.execute({}, EXEC)
  for (const id of ['opencode-go', 'opencodegosota']) {
    const route = value.routes.find((entry) => entry.channel_id === id)
    assert.equal(route.sota_gate.state, 'unknown', `${id} 金额型读数 → unknown（不猜）`)
    assert.equal(route.dynamic.state, 'ok', 'unknown 不注入 tight（金额均 >¥10，不触发 M4.5 金额沉底——隔离变量）')
    assert.ok(route.sota_gate.reason.includes('unknown'))
  }
  assert.ok(value.routes.every((route) => route.channel_type === 'monthly' ? ['zai-coding-cn', 'opencodegosota', 'opencode-go'].includes(route.channel_id) : true))
  const text = renderRouteResult(value)
  assert.ok(!text.includes('⛔'), 'unknown 渲染零噪音')
})

// ── §6 mroute_dispatch_plan 集成 ─────────────────────────────────────────

function dispatchTool({ quota = quotaStateOf(), readConfigValue = () => undefined } = {}) {
  const livecheck = { async check() { return { status: 'ok', detail: '', availableModels: [] } } }
  return createDispatchPlanTool({
    ctx: {},
    getRegistry: () => registryOf(),
    livecheck,
    logger,
    getQuota: async () => quota,
    readConfigValue,
  })
}

test('§6 dispatch_plan：closed 行 sota_closed=true / ⛔ 前缀 / 门脚注 / notes 受门统计', async () => {
  const plan = await dispatchTool().execute({}, EXEC)
  const closedRows = plan.channels.filter((row) => row.sota_closed === true)
  assert.deepEqual(closedRows.map((row) => row.provider).sort(), ['opencode-go', 'opencodegosota'])
  assert.ok(plan.channels.every((row) => row.provider !== 'opencode-go' || row.sota_closed === true))
  assert.ok(plan.channels.find((row) => row.provider === 'zai-coding-cn') && !('sota_closed' in plan.channels.find((row) => row.provider === 'zai-coding-cn')), 'ok 行不发 sota_closed 键')

  const text = renderDispatchPlan(plan)
  const closedLine = text.split('\n').find((line) => /^4\. ⛔/.test(line))
  assert.ok(closedLine && closedLine.includes('opencode-go'), text)
  assert.ok(text.split('\n').some((line) => line.startsWith('3. ⛔') && line.includes('opencodegosota')), text)
  assert.ok(text.includes('⛔=SOTA 月套餐额度已停用（closed）'), '标记图例（恒在，属图例非行级噪音）')
  assert.ok(text.includes('SOTA 额度门：⛔ 行的月套餐额度已停用（closed，已沉底，不要派遣到该 provider）；enforce_gate=true 时派遣会被硬拦——按顺序用下一项。'), text)
  assert.ok(plan.notes.some((note) => note.includes('SOTA 月套餐额度门：月剩余 ≤30% 时受门渠道停用')), JSON.stringify(plan.notes))
  assert.ok(plan.notes.some((note) => note.includes('本池受门 2 条，closed 2 条')), JSON.stringify(plan.notes))
  assert.ok(plan.notes.some((note) => note.includes('enforce_gate=false：仅 advisory 沉底标注')), JSON.stringify(plan.notes))
})

test('§6 dispatch_plan：enforce_gate=true 时 notes 明示硬拦；门关闭时零 SOTA 噪音；unknown 计数', async () => {
  const enforcing = await dispatchTool({ readConfigValue: (key) => (key === 'enforce_gate' ? true : undefined) }).execute({}, EXEC)
  assert.ok(enforcing.notes.some((note) => note.includes('enforce_gate=true：subagent/tree_dispatch 的 assignee.provider 指向 closed 渠道会被硬拦')), JSON.stringify(enforcing.notes))

  const gateOff = await dispatchTool({ readConfigValue: (key) => (key === 'sota_gate_channels' ? [] : undefined) }).execute({}, EXEC)
  assert.ok(!gateOff.notes.some((note) => note.includes('SOTA')), JSON.stringify(gateOff.notes))
  const text = renderDispatchPlan(gateOff)
  assert.ok(!text.split('\n').some((line) => /^\d+\. ⛔/.test(line)), '无 ⛔ 行前缀（标记图例恒在不算）')
  assert.ok(!text.includes('SOTA 额度门：'), '无 closed 行 → 不渲染门说明行')

  const unknownPlan = await dispatchTool({ quota: amountQuotaStateOf() }).execute({}, EXEC)
  assert.ok(unknownPlan.notes.some((note) => note.includes('读数缺失 2 条（unknown 放行）')), JSON.stringify(unknownPlan.notes))
  assert.ok(unknownPlan.channels.every((row) => !row.sota_closed), 'unknown 不标记 closed')
})

// ── §7 工具 schema 声明 ──────────────────────────────────────────────────

test('§7 schema：routes[].sota_gate（required 三键 + 条件键单一 type）与 metrics.month_pct；禁 type 数组', () => {
  const tool = queryTool()
  const item = tool.output.schema.properties.routes.items
  const sota = item.properties.sota_gate
  assert.ok(sota, 'sota_gate 声明在 routes items properties（additionalProperties:false 之下必须显式声明）')
  assert.ok(!item.required.includes('sota_gate'), 'sota_gate 可选键（非受门渠道不发）')
  assert.deepEqual([...sota.required].sort(), ['floor_pct', 'gated', 'state'])
  assert.deepEqual(sota.properties.basis.enum, ['month', 'window_max'])
  for (const key of ['used_pct', 'remaining_pct', 'floor_pct']) {
    assert.equal(sota.properties[key].type, 'number', `${key} 单一 type number`)
  }
  for (const key of ['state', 'reason', 'windows']) {
    assert.equal(sota.properties[key].type, 'string', `${key} 单一 type string`)
  }
  assert.deepEqual(sota.properties.state.enum, ['ok', 'closed', 'unknown'])
  const metrics = item.properties.dynamic.properties.metrics
  assert.equal(metrics.properties.month_pct.type, 'number', 'dynamic.metrics.month_pct（closed 注入的判定值口径）')
  const metricsRequired = Array.isArray(metrics.required) ? metrics.required : []
  assert.ok(!metricsRequired.includes('month_pct'), 'month_pct 条件注入（仅 closed）')

  const planTool = dispatchTool()
  const planRow = planTool.output.schema.properties.channels.items
  assert.equal(planRow.properties.sota_closed.type, 'boolean')
  assert.ok(!planRow.required.includes('sota_closed'), '行级 sota_closed 可选')

  for (const schema of [tool.output.schema, planTool.output.schema]) {
    assert.equal(/"type":\s*\[/.test(JSON.stringify(schema)), false, '禁 type 数组（宿主 schema 校验红线，M4.8 实录）')
  }
})

// ── §8 源码级红线断言 ────────────────────────────────────────────────────

const readSrc = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')

test('§8 index.js：guard 注册以 enforce_gate===true 为前提（false 不注册任何 hook）', () => {
  const src = readSrc('../index.js')
  const body = src.slice(src.indexOf('export function apply'))
  assert.ok(body.includes("readConfigValue('enforce_gate') === true"), '注册条件：enforce_gate 显式 true')
  assert.ok(body.includes('ctx.tools.guard(makeSotaGuard('), 'guard 安装调用')
  assert.ok(body.includes("typeof ctx.tools?.guard === 'function'"), '宿主 API 存在性防御')
  assert.ok(body.includes('ctx.effect(() => guardDispose'), 'dispose 挂 ctx.effect（插件停用即卸载）')
  // advisory-only 红线：不注册任何 hook 的缺省路径——enforce_gate 缺省 false（schema 断言）+ 条件短路
  assert.ok(body.indexOf("readConfigValue('enforce_gate') === true") < body.indexOf('makeSotaGuard({'), '条件先于安装')
})

test('§8 ranking.js 五键顺序零 SOTA 污染；tool-query.js 写回 store 调用存在', () => {
  const ranking = readSrc('../lib/ranking.js')
  assert.ok(!/sota_?gate|monthly_?floor|month_?pct|月套餐/i.test(ranking), 'ranking.js 无 SOTA 门逻辑（不新增排序键红线；overseas_sota 属既有 tier 枚举不在此列）')
  const toolQuery = readSrc('../lib/tool-query.js')
  assert.ok(toolQuery.includes('updateSotaGateStore(sotaGateState, routes)'), '装配面写回共享 store')
})
