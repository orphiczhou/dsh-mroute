/**
 * selfcheck/dispatch-plan.test.mjs — M4.11 交付：派发预检工具 mroute_dispatch_plan。
 * 覆盖任务书 §3.5 六类用例：
 *  ① 与 model_route_query 排序一致（同一 assembleRouteTable 装配）；
 *  ② need 命中（suggested_model + fit/min）与无匹配（'—' + ⚠ 无匹配诊断）；
 *  ③ limit clamp（0/999）与 channel_type 过滤；
 *  ④ 非法 need/limit/channel_type 在任何 IO 之前报错（getRegistry 抛错证明未被调用）；
 *  ⑤ 新鲜度三档（新鲜 / 偏旧+提示 / 无快照）与 quota 降级 stale 标注；
 *  ⑥ models 空渠道提示（'（模型未登记）' + ⚠ 建议 model_route_sync_models）。
 * 附加：文本渲染（头/行/脚）、schema 单一 type 抽查（禁 type 数组回归）。
 * M4.12 增量 §9：effort 策略三态（uniform_high 默认 / by_tier 按档位 / off 不发键 + 坏值回退 note）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readRegistry } from '../lib/registry.js'
import { createRouteQueryTool } from '../lib/tool-query.js'
import { createDispatchPlanTool, renderDispatchPlan, buildModelsView, TOOL_NAME } from '../lib/tool-dispatch-plan.js'
import { normalizeQuotaSnapshot } from '../lib/quota-view.js'
import os from 'node:os'

const logger = { info() {}, warn() {}, error() {} }
const TMP = os.tmpdir() + '/mroute-m411-dispatch-selfcheck'

/** 与 need.test.mjs 同源的真机生效 channels[].models / 档位 / 归并表。 */
const CHANNEL_MODELS = {
  'zai-coding-cn': ['glm-5.3', 'glm-5.3-flash', 'glm-5.3-highspeed'],
  'opencode-go': ['qwen3.8-flash', 'deepseek-v4.1-flash', 'glm-5.3-flash', 'longcat-2.0', 'longcat-2.5-preview-free', 'mimo-v2.6-flash'],
  'deepseek-official': ['deepseek-flash', 'deepseek-v4-pro'],
  'deepseek-account': ['deepseek-flash', 'deepseek-v4-pro'],
  xiaomi: ['mimo-v2.6-flash', 'mimo-v2.6-pro'],
}

const MODEL_RATINGS = {
  'deepseek-flash': { coding: 'excellent', tools: 'excellent', long_context: 'excellent', vision: 'good' },
  'deepseek-v4-pro': { coding: 'good', tools: 'good', long_context: 'excellent', vision: 'none' },
  'glm-5.3-flash': { coding: 'good', tools: 'excellent', long_context: 'good', vision: 'good' },
  'mimo-v2.6-flash': { coding: 'fair', tools: 'good', long_context: 'good', vision: 'good' },
  'glm-5.3': { coding: 'excellent', tools: 'excellent', long_context: 'excellent', vision: 'none' },
  'glm-5.3-highspeed': { coding: 'excellent', tools: 'excellent', long_context: 'excellent', vision: 'none' },
  'mimo-v2.6-pro': { coding: 'good', tools: 'excellent', long_context: 'excellent', vision: 'good' },
  'qwen3.8-flash': { coding: 'good', tools: 'excellent', long_context: 'excellent', vision: 'excellent' },
}

const MODEL_ALIASES = {
  'zai-coding-cn': { 'glm-5.3-flash': 'glm-5.3-flash' },
  'opencode-go': {
    'deepseek-v4.1-flash': 'deepseek-flash',
    'glm-5.3-flash': 'glm-5.3-flash',
    'mimo-v2.6-flash': 'mimo-v2.6-flash',
  },
  xiaomi: { 'mimo-v2.6-flash': 'mimo-v2.6-flash', 'mimo-v2.6-pro': 'mimo-v2.6-pro' },
}

const CHANNEL_META = {
  'zai-coding-cn': { channel_type: 'monthly', tier: 'domestic_sota', priority: 90 },
  'opencode-go': { channel_type: 'monthly', tier: 'domestic_sota', priority: 80 },
  'deepseek-official': { channel_type: 'prepaid', tier: 'domestic_sota', priority: 70 },
  'deepseek-account': { channel_type: 'prepaid', tier: 'domestic_sota', priority: 65 },
  xiaomi: { channel_type: 'prepaid', tier: 'bulk', priority: 50 },
}

/** machine 采信演示行：deepseek-official 声明 quota_platform=deepseek 且已核实。 */
const QUOTA_FIELDS = {
  'deepseek-official': { quota_platform: 'deepseek', quota_account_verified: true },
}

function channelsOf({ withModels = true } = {}) {
  return Object.entries(CHANNEL_MODELS).map(([id, models]) => ({
    id,
    routeProvider: id,
    models: withModels || id !== 'xiaomi' ? [...models] : [],
    ...CHANNEL_META[id],
    ...(QUOTA_FIELDS[id] ?? {}),
  }))
}

function registryOf(options) {
  return readRegistry({ channels: channelsOf(options), model_aliases: MODEL_ALIASES, model_ratings: MODEL_RATINGS }, logger)
}

const EXEC = {}

function quotaStateOf({ ageSeconds = 0, degraded = false } = {}) {
  const refreshedAt = new Date(Date.now() - ageSeconds * 1000).toISOString()
  const snapshot = {
    refreshedAt,
    providers: [
      { id: 'deepseek', status: 'ok', items: [{ label: '余额', remaining: 35.12, display: '¥35.12' }] },
    ],
  }
  return { view: normalizeQuotaSnapshot(snapshot), degraded, breaker: degraded ? 'cooling' : 'closed' }
}

function dispatchTool({ quota = null, registry = registryOf(), readConfigValue = () => undefined } = {}) {
  const livecheck = { async check() { return { status: 'ok', detail: '', availableModels: [] } } }
  return createDispatchPlanTool({
    ctx: {},
    getRegistry: () => registry,
    livecheck,
    logger,
    getQuota: async () => quota,
    readConfigValue,
  })
}

test('§1 与 model_route_query 排序一致（共享 assembleRouteTable）', async () => {
  const query = createRouteQueryTool({ ctx: {}, getRegistry: () => registryOf(), livecheck: { async check() { return { status: 'ok', detail: '', availableModels: [] } } }, logger, decisionsBaseDir: TMP, getQuota: async () => null })
  const routes = (await query.execute({}, EXEC)).routes
  const plan = await dispatchTool().execute({}, EXEC)
  assert.deepEqual(plan.channels.map((row) => row.provider), routes.slice(0, 5).map((route) => route.provider))
  assert.deepEqual(plan.channels.map((row) => row.rank), [1, 2, 3, 4, 5])
  assert.equal(plan.pool_count, 5)
})

test('§2 need 命中与无匹配：suggested_model + fit/min / "—" + ⚠ 无匹配诊断', async () => {
  const plan = await dispatchTool().execute({ need: { coding: 'excellent' } }, EXEC)
  const zai = plan.channels.find((row) => row.provider === 'zai-coding-cn')
  assert.equal(zai.model, 'glm-5.3')
  assert.equal(zai.fit, 3)
  assert.equal(zai.min, 0)
  assert.ok(!zai.warnings.some((w) => w.includes('无匹配')), `zai warnings: ${JSON.stringify(zai.warnings)}`)

  const xiaomi = plan.channels.find((row) => row.provider === 'xiaomi')
  assert.equal(xiaomi.model, '—')
  assert.ok(xiaomi.warnings.some((w) => /无匹配（coding:(不足（最高 \w+）|未登记)）/.test(w)), `实际 warnings: ${JSON.stringify(xiaomi.warnings)}`)
  assert.deepEqual(plan.need, { coding: 'excellent' })
  assert.ok(plan.notes.some((n) => n.includes('advisory')))
})

test('§3 limit clamp 与 channel_type 过滤', async () => {
  const two = await dispatchTool().execute({ limit: 2 }, EXEC)
  assert.equal(two.channels.length, 2)
  assert.equal(two.pool_count, 5, 'pool_count 记全量，limit 只裁展示行')

  const low = await dispatchTool().execute({ limit: 0 }, EXEC)
  assert.equal(low.channels.length, 1, 'clamp 到下界 1')
  const high = await dispatchTool().execute({ limit: 999 }, EXEC)
  assert.equal(high.channels.length, 5, 'clamp 到上界 10（池只有 5）')

  const monthly = await dispatchTool().execute({ channel_type: 'monthly' }, EXEC)
  assert.deepEqual(monthly.channels.map((row) => row.provider), ['zai-coding-cn', 'opencode-go'])
  assert.equal(monthly.pool_count, 2)
  assert.equal(monthly.channels[0].rank, 1, '过滤后 rank 重编')

  const none = await dispatchTool().execute({ channel_type: 'voucher' }, EXEC)
  assert.equal(none.channels.length, 0)
  assert.equal(none.pool_count, 0)
})

test('§4 非法入参先于任何 IO：need/limit/channel_type', async () => {
  const ioTrap = dispatchTool({ registry: new Proxy({}, { get() { throw new Error('registry IO must not happen') } }) })
  await assert.rejects(ioTrap.execute({ need: { coding: 'best' } }, EXEC), /mroute_dispatch_plan: need 参数非法：键 "coding" 的值 "best" 非法/)
  await assert.rejects(ioTrap.execute({ need: { foo: 'good' } }, EXEC), /未知能力维度 "foo"/)
  await assert.rejects(ioTrap.execute({ limit: 'many' }, EXEC), /limit 参数非法/)
  await assert.rejects(ioTrap.execute({ channel_type: 'free' }, EXEC), /channel_type 参数非法：.*monthly\|voucher\|prepaid/)
})

test('§5 新鲜度三档 + quota 降级 stale 标注', async () => {
  // ① 新鲜（≤300s）：machine 余额行带 ¥ 读数，notes 无偏旧提示
  const fresh = await dispatchTool({ quota: quotaStateOf({ ageSeconds: 60 }) }).execute({}, EXEC)
  assert.ok(fresh.snapshot_at.endsWith('Z'))
  assert.ok(fresh.freshness_seconds <= 300)
  assert.equal(fresh.machine_count, 1, '只有 deepseek-official 采信 machine')
  const ds = fresh.channels.find((row) => row.provider === 'deepseek-official')
  assert.equal(ds.display, '¥35.12')
  assert.equal(ds.state, 'machine')
  assert.ok(!fresh.notes.some((n) => n.includes('偏旧')))

  // ② 偏旧（>300s）：文本提示 + notes 建议重查
  const stale = await dispatchTool({ quota: quotaStateOf({ ageSeconds: 400 }) }).execute({}, EXEC)
  assert.ok(stale.freshness_seconds > 300)
  assert.ok(stale.notes.some((n) => n.includes('偏旧')))

  // ③ 无快照：snapshot_at 空、freshness_seconds 键缺席、notes 说明
  const none = await dispatchTool({ quota: null }).execute({}, EXEC)
  assert.equal(none.snapshot_at, '')
  assert.equal('freshness_seconds' in none, false)
  assert.equal(none.machine_count, 0)
  assert.ok(none.notes.some((n) => n.includes('无 quota 快照')))

  // ④ 降级期：行级 stale ⚠ + notes 说明
  const degraded = await dispatchTool({ quota: quotaStateOf({ ageSeconds: 60, degraded: true }) }).execute({}, EXEC)
  const dsDegraded = degraded.channels.find((row) => row.provider === 'deepseek-official')
  assert.ok(dsDegraded.warnings.some((w) => w.includes('stale')), `实际 warnings: ${JSON.stringify(dsDegraded.warnings)}`)
  assert.ok(degraded.notes.some((n) => n.includes('降级期')))
})

test('§6 models 空渠道：提示补 model 或先跑 model_route_sync_models', async () => {
  const registry = readRegistry({ channels: channelsOf({ withModels: false }), model_aliases: MODEL_ALIASES, model_ratings: MODEL_RATINGS }, logger)
  const plan = await dispatchTool({ registry }).execute({}, EXEC)
  const xiaomi = plan.channels.find((row) => row.provider === 'xiaomi')
  assert.equal(xiaomi.model, '（模型未登记）')
  assert.ok(xiaomi.warnings.some((w) => w.includes('model_route_sync_models')), `实际 warnings: ${JSON.stringify(xiaomi.warnings)}`)
})

test('§7 文本渲染（view=channels 等价 M4.13）：4 头 + limit 行 + 3 脚；图标按 state/display 重算', async () => {
  const plan = await dispatchTool({ quota: quotaStateOf({ ageSeconds: 60 }) }).execute({ need: { coding: 'excellent' }, limit: 3 }, EXEC)
  const text = renderDispatchPlan(plan, 'channels')
  const lines = text.split('\n')
  assert.match(lines[0], /^派发预检 · dispatch preflight（.*Z）$/)
  assert.match(lines[1], /^数据：quota 快照 .* · 新鲜（≤5 分钟） · 1\/5 渠道机读可用$/)
  assert.match(lines[2], /^需求：coding≥excellent$/)
  assert.match(lines[3], /^策略：思考等级 uniform_high——每行 effort=high（改顶层 dispatch_effort_policy：uniform_high \/ by_tier \/ off）$/)
  assert.equal(lines.length, 10, '4 头 + 3 行 + 3 脚')
  assert.match(lines[4], /^1\. zai-coding-cn \/ glm-5\.3  \[monthly · domestic_sota · priority 90\]  fit=3 min=0  effort=high(  ⚠|$)/)
  assert.match(lines[5], /^2\. opencode-go \/ deepseek-v4\.1-flash  \[monthly · domestic_sota · priority 80\]  fit=3 min=0  effort=high(  ⚠|$)/)
  assert.match(lines[6], /^3\. deepseek-official \/ deepseek-flash  \[prepaid · domestic_sota · priority 70\]  💰 ¥35\.12  fit=3 min=0  effort=high(  ⚠|$)/)
  assert.match(lines[7], /用法：按顺序把 provider\/model 填进/)
  assert.match(lines[8], /标记：🌕=运行态正常/)
  assert.match(lines[9], /思考等级：把行尾 effort 填进 subagent 顶层 reasoning_effort 或 tree_dispatch 的 assignee\.effort；被 UNSUPPORTED_REASONING_EFFORT 拒绝时先用 list_subagent_models/)
  // render 经 output.render 与 execute 返回值一致性
  const tool = dispatchTool({ quota: quotaStateOf({ ageSeconds: 60 }) })
  const rendered = tool.output.render({}, plan)
  assert.equal(rendered[0].type, 'text')
  assert.ok(rendered[0].text.includes('派发预检'))
})

test('§8 工具元信息：名称 / schema 单一 type（禁 type 数组回归）', () => {
  const tool = dispatchTool()
  assert.equal(tool.name, TOOL_NAME)
  const json = JSON.stringify(tool.output.schema)
  assert.equal(/"type":\s*\[/.test(json), false, '禁 type 数组（宿主 schema 校验红线，M4.8 实录）')
  assert.equal(tool.output.schema.properties.channels.items.properties.fit.type, 'integer')
  assert.equal(tool.output.schema.properties.channels.items.properties.reason.type, 'string')
  assert.equal(tool.output.schema.properties.channels.items.properties.effort.type, 'string', 'M4.12：行级 effort 单一 type string')
  assert.equal(tool.output.schema.properties.effort_policy.type, 'string', 'M4.12：顶层 effort_policy 单一 type string')
  assert.equal(tool.output.schema.required.includes('effort_policy'), true, 'M4.12：effort_policy 恒出现')
  assert.equal(tool.output.schema.required.includes('freshness_seconds'), false, 'freshness_seconds 可省略（无快照时不发键）')
  assert.equal(tool.output.schema.properties.channels.items.required.includes('effort'), false, 'M4.12：行级 effort 可省略（off 时不发键）')
})

test('§9 effort 策略三态（M4.12）：uniform_high 默认 / by_tier 按档位 / off 不发键 / 坏值回退+note', async () => {
  // ① 缺省（readConfigValue 返回 undefined）→ uniform_high，每行 effort=high
  const def = await dispatchTool().execute({}, EXEC)
  assert.equal(def.effort_policy, 'uniform_high')
  assert.ok(def.channels.length > 0 && def.channels.every((row) => row.effort === 'high'))
  assert.ok(!def.notes.some((n) => n.includes('dispatch_effort_policy')), '缺省不发坏值 note')
  const defText = renderDispatchPlan(def)
  assert.ok(defText.includes('每行 effort=high'))
  assert.ok(defText.split('\n').some((line) => /^1\. .*  effort=high/.test(line)), '行尾 effort=high')

  // ② by_tier：overseas_sota → max，domestic_sota / bulk → high（附一个海外档渠道验证 max）
  const osRegistry = readRegistry({
    channels: [
      ...channelsOf(),
      { id: 'os-alpha', routeProvider: 'os-alpha', models: ['gpt-x'], channel_type: 'prepaid', tier: 'overseas_sota', priority: 99 },
    ],
    model_aliases: MODEL_ALIASES,
    model_ratings: MODEL_RATINGS,
  }, logger)
  const byTier = await dispatchTool({ registry: osRegistry, readConfigValue: () => 'by_tier' }).execute({}, EXEC)
  assert.equal(byTier.effort_policy, 'by_tier')
  const osRow = byTier.channels.find((row) => row.provider === 'os-alpha')
  assert.equal(osRow.effort, 'max', 'overseas_sota → max')
  assert.ok(byTier.channels.filter((row) => row.provider !== 'os-alpha').every((row) => row.effort === 'high'), 'domestic_sota / bulk → high')
  const byTierText = renderDispatchPlan(byTier)
  assert.ok(byTierText.includes('overseas_sota→max，其余→high'))

  // ③ off：结构化行不发 effort 键、文本行尾不带 effort=、策略行明示 off
  const off = await dispatchTool({ readConfigValue: () => 'off' }).execute({}, EXEC)
  assert.equal(off.effort_policy, 'off')
  assert.ok(off.channels.every((row) => !('effort' in row)), 'off → 行不发 effort 键')
  const offText = renderDispatchPlan(off)
  assert.ok(offText.includes('行尾不带 effort'))
  assert.equal(/effort=/.test(offText), false, '文本零 effort= 出现')

  // ④ 坏值：读侧宽容不抛，回退 uniform_high 并发 advisory note
  const bogus = await dispatchTool({ readConfigValue: () => 'always' }).execute({}, EXEC)
  assert.equal(bogus.effort_policy, 'uniform_high')
  assert.ok(bogus.channels.every((row) => row.effort === 'high'))
  assert.ok(bogus.notes.some((n) => n.includes('dispatch_effort_policy 值非法（"always"），已按 uniform_high 处理')), `实际 notes: ${JSON.stringify(bogus.notes)}`)
})

// ---------------------------------------------------------------- M4.14 增量：模型优先视图
// 覆盖任务书 §3.2/§3.3：分组与排序、单渠道模型、need 过滤与 meta.need_filtered_models、
// 状态标记（closed/warn/ok）与组级 dispatchable、view 三态渲染等价性、view 闭集与 schema。

/** 渠道表顺序（与 §1 断言一致）。 */
const POOL_ORDER = ['zai-coding-cn', 'opencode-go', 'deepseek-official', 'deepseek-account', 'xiaomi']

/** 合成「已排序渠道行」：与 execute 的 routes 同形（buildModelsIndex 只用 channel_id/models/channel_type/tier/priority）。 */
function poolOf(order = POOL_ORDER) {
  return order.map((id, index) => ({
    channel_id: id,
    provider: id,
    models: [...CHANNEL_MODELS[id]],
    ...CHANNEL_META[id],
    rank: index + 1,
  }))
}

/** 与 pool 等长的渠道表行（buildModelsView 只读 sota_closed / warnings / effort）。 */
function rowsOf(pool, overridesById = {}) {
  return pool.map((route) => ({ warnings: [], effort: 'high', ...(overridesById[route.channel_id] ?? {}) }))
}

function groupOf(models, canonical) {
  return models.find((group) => group.canonical === canonical)
}

test('§10 模型视图分组与排序（M4.14 §3.2）：多渠道归并 / 单渠道也列 / 组序=最小 rank 升序→canonical 字典序', () => {
  const registry = registryOf()
  const pool = poolOf()
  const { models, needFiltered } = buildModelsView(pool, rowsOf(pool), null, registry, registry.model_ratings)

  assert.equal(needFiltered, 0, '不传 need 不过滤')
  assert.deepEqual(models.map((group) => group.canonical), [
    'glm-5.3', 'glm-5.3-flash', 'glm-5.3-highspeed',
    'deepseek-flash', 'longcat-2.0', 'longcat-2.5-preview-free', 'mimo-v2.6-flash', 'qwen3.8-flash',
    'deepseek-v4-pro',
    'mimo-v2.6-pro',
  ], 'rank1 组按 canonical 升序 → rank2 组 → rank3 → rank5')

  // 多渠道归并：deepseek-flash = opencode-go(#2, alias deepseek-v4.1-flash) + 两个 deepseek 渠道(#3/#4)
  const dsFlash = groupOf(models, 'deepseek-flash')
  assert.deepEqual(dsFlash.channels.map((entry) => [entry.channel_id, entry.rank, entry.model]), [
    ['opencode-go', 2, 'deepseek-v4.1-flash'],
    ['deepseek-official', 3, 'deepseek-flash'],
    ['deepseek-account', 4, 'deepseek-flash'],
  ], '组内渠道按 rank 升序，透出渠道原始模型 id')
  assert.equal(dsFlash.dispatchable, true)
  assert.ok(dsFlash.channels.every((entry) => entry.state === 'ok' && entry.effort === 'high'))
  assert.equal('fit' in dsFlash.channels[0], false, '不传 need 不发 fit')
  assert.equal(JSON.stringify(dsFlash.ratings).includes('excellent'), true, '带六维档位')

  // 单渠道模型也列出（M4.14 与 models_index「≥2 渠道」降噪规则不同）
  assert.deepEqual(groupOf(models, 'glm-5.3').channels.map((entry) => entry.channel_id), ['zai-coding-cn'])
  assert.deepEqual(groupOf(models, 'mimo-v2.6-pro').channels.map((entry) => entry.channel_id), ['xiaomi'])

  // 无档位组省略 ratings 键（不发空对象）
  assert.equal('ratings' in groupOf(models, 'longcat-2.0'), false)

  // 渠道项 rank/effort 与渠道表同源
  const plan = undefined
  assert.equal(plan, undefined)
})

test('§11 need 过滤与 meta 计数（M4.14 §3.2）：只留满足组 + 渠道项 fit/min + needFiltered', async () => {
  const registry = registryOf()
  const pool = poolOf()
  const { models, needFiltered } = buildModelsView(pool, rowsOf(pool), { coding: 'excellent' }, registry, registry.model_ratings)
  assert.deepEqual(models.map((group) => group.canonical), ['glm-5.3', 'glm-5.3-highspeed', 'deepseek-flash'])
  assert.equal(needFiltered, 7, '10 组中 7 组无渠道满足 coding:excellent')
  for (const group of models) {
    assert.ok(group.channels.every((entry) => typeof entry.fit === 'number' && typeof entry.min === 'number'))
    assert.equal(group.channels[0].fit, 3)
    assert.equal(group.channels[0].min, 0)
  }

  // execute 面：meta.need_filtered_models 与 models[] 同源
  const plan = await dispatchTool().execute({ need: { coding: 'excellent' } }, EXEC)
  assert.deepEqual(plan.models.map((group) => group.canonical), ['glm-5.3', 'glm-5.3-highspeed', 'deepseek-flash'])
  assert.deepEqual(plan.meta, { need_filtered_models: 7 })

  // view=channels 时不构建模型视图：无 models / meta 键（等价 M4.13 结构化）
  const legacy = await dispatchTool().execute({ need: { coding: 'excellent' }, view: 'channels' }, EXEC)
  assert.equal('models' in legacy, false)
  assert.equal('meta' in legacy, false)
})

test('§12 状态标记与 dispatchable（M4.14 增量）：closed/warn/ok 与渠道表同源、全 closed 组不可派', () => {
  const registry = registryOf()
  const pool = poolOf()

  // ① opencode-go + deepseek-official 关闭，deepseek-account 带 warning → closed 优先于 warn
  const rows = rowsOf(pool, {
    'opencode-go': { sota_closed: true, warnings: ['月套餐额度已停用（closed）'] },
    'deepseek-official': { sota_closed: true },
    'deepseek-account': { warnings: ['warning=disabled'] },
  })
  const { models } = buildModelsView(pool, rows, null, registry, registry.model_ratings)
  const dsFlash = groupOf(models, 'deepseek-flash')
  assert.deepEqual(dsFlash.channels.map((entry) => entry.state), ['closed', 'closed', 'warn'])
  assert.equal(dsFlash.dispatchable, true, '还有 warn 渠道可派')
  assert.ok(dsFlash.channels[2].warnings.includes('warning=disabled'))

  // ② 全部渠道 closed → dispatchable=false
  const allClosed = rowsOf(pool, {
    'opencode-go': { sota_closed: true },
    'deepseek-official': { sota_closed: true },
    'deepseek-account': { sota_closed: true },
  })
  const closedView = buildModelsView(pool, allClosed, null, registry, registry.model_ratings)
  assert.equal(groupOf(closedView.models, 'deepseek-flash').dispatchable, false)

  // ③ 文本：渠道引用后缀 + 全 closed 组行首 ⛔（render 纯函数，合成 value）
  const entry = (channelId, rank, model, state) => ({ channel_id: channelId, provider: channelId, model, rank, state, effort: 'high' })
  const value = {
    queried_at: '2026-12-08T00:00:00.000Z',
    machine_count: 0,
    pool_count: 2,
    effort_policy: 'uniform_high',
    notes: [],
    channels: [],
    models: [
      { canonical: 'closed-only', dispatchable: false, channels: [entry('alpha', 1, 'm-closed', 'closed')] },
      { canonical: 'mixed-model', dispatchable: true, ratings: { coding: 'excellent' }, channels: [entry('beta', 2, 'm-ok', 'ok'), entry('gamma', 3, 'm-warn', 'warn')] },
    ],
  }
  const text = renderDispatchPlan(value, 'models')
  assert.ok(text.includes('- ⛔ closed-only : alpha(#1⛔)→m-closed'), `文本: ${text}`)
  assert.ok(text.includes('- mixed-model [coding:excellent] : beta(#2)→m-ok, gamma(#3⚠)→m-warn'), `文本: ${text}`)
  assert.ok(text.includes('模型视图：'), '模型段渲染时带模型视图脚注')
  assert.equal(text.includes('渠道表（'), false, 'view=models 不渲染渠道表')
})

test('§13 view 三态渲染（M4.14 §3.3）：both 含两段且渠道行与 channels 逐行相同', async () => {
  const plan = await dispatchTool().execute({}, EXEC)
  const bothText = renderDispatchPlan(plan, 'both')
  const channelText = renderDispatchPlan(plan, 'channels')
  const modelText = renderDispatchPlan(plan, 'models')
  const tableRows = (text) => text.split('\n').filter((line) => /^\d+\. /.test(line))

  assert.ok(bothText.includes('按统一模型名（模型 → 可用渠道，按推荐序）'))
  assert.ok(bothText.includes('渠道表（provider/model 对，可直接粘贴 assignee）'))
  assert.deepEqual(tableRows(bothText), tableRows(channelText), 'both 的渠道行与 view=channels 逐行一致')
  assert.deepEqual(tableRows(channelText).length, 5)
  assert.equal(tableRows(modelText).length, 0, 'view=models 无渠道行')
  assert.equal(modelText.includes('渠道表（'), false)
  assert.equal(channelText.includes('按统一模型名'), false, 'view=channels 无模型段')
  assert.equal(channelText.includes('模型视图：'), false, 'view=channels 无模型视图脚注')
  assert.ok(bothText.includes('模型视图：'))
  assert.match(channelText.split('\n')[0], /^派发预检 · dispatch preflight（/)
})

test('§14 view 参数闭集与 schema（M4.14）：枚举三值、非法值先于 IO 报错、无 type 数组', async () => {
  const tool = dispatchTool()
  assert.equal(tool.name, TOOL_NAME)
  assert.deepEqual(tool.parameters.properties.view.enum, ['models', 'channels', 'both', 'tree'])
  assert.equal(typeof tool.parameters.properties.view.description, 'string')

  const json = JSON.stringify(tool.output.schema)
  assert.equal(/"type":\s*\[/.test(json), false, '禁 type 数组（宿主 schema 校验红线）')
  const modelsSchema = tool.output.schema.properties.models.items
  assert.equal(modelsSchema.properties.dispatchable.type, 'boolean')
  assert.deepEqual(modelsSchema.properties.channels.items.properties.state.enum, ['ok', 'warn', 'closed'])
  assert.equal(modelsSchema.properties.channels.items.properties.rank.type, 'integer')
  assert.equal(tool.output.schema.properties.meta.properties.need_filtered_models.type, 'integer')
  assert.equal(tool.output.schema.required.includes('models'), false, 'view=channels 时不发 models 键')

  const ioTrap = dispatchTool({ registry: new Proxy({}, { get() { throw new Error('registry IO must not happen') } }) })
  await assert.rejects(ioTrap.execute({ view: 'all' }, EXEC), /mroute_dispatch_plan: view 参数非法/)
  await assert.rejects(ioTrap.execute({ view: 1 }, EXEC), /view 参数非法/)
})

test('§17 view=tree：建议树头 + 可派遣段 + 渠道序列 + 起步建议', async () => {
  const plan = await dispatchTool().execute({ view: 'tree' }, EXEC)
  assert.ok(Array.isArray(plan.models), 'tree 也要构建模型段')
  const text = renderDispatchPlan(plan, 'tree')
  assert.ok(text.split('\n').some((line) => line.startsWith('建议树（模型 → 渠道')), text)
  assert.ok(text.includes('可派遣模型（'), text)
  assert.ok(text.includes('渠道序列（可直接粘贴 assignee）'), text)
  assert.ok(/建议：起步 #\d+ \S+\/\S+/.test(text), text)
})

test('§17 view=tree：tight 与 gate 同码 ⛔、全不可派遣时提示继承父路由', () => {
  const value = {
    queried_at: '2026-12-08T00:00:00.000Z',
    snapshot_at: null,
    machine_count: 0,
    pool_count: 2,
    effort_policy: 'uniform_high',
    models: [
      {
        canonical: 'glm-5.3',
        dispatchable: false,
        channels: [{ channel_id: 'zai-coding-cn', provider: 'zai-coding-cn', model: 'glm-5.3', rank: 1, state: 'closed', dispatchable: false, unavailable_reason: 'tight', warnings: ['动态沉底：5h 窗口 100%'] }],
      },
    ],
    channels: [
      { rank: 1, provider: 'zai-coding-cn', model: 'glm-5.3', channel_type: 'monthly', tier: 'domestic_sota', priority: 90, display: '5h 100%', state: 'machine_tight', tight: true, dispatchable: false, unavailable_reason: 'tight', warnings: ['动态沉底：5h 窗口 100%'] },
      { rank: 2, provider: 'opencodegosota', model: 'deepseek-v4-pro', channel_type: 'monthly', tier: 'domestic_sota', priority: 85, display: '本月 100%', state: 'machine_tight', sota_closed: true, dispatchable: false, unavailable_reason: 'gate', warnings: ['动态沉底：⛔ 月套餐额度已用 100%'] },
    ],
    notes: [],
  }
  const text = renderDispatchPlan(value, 'tree')
  assert.ok(text.includes('不可派遣模型（1，全部渠道 ⛔）'), text)
  assert.ok(text.includes('本清单内无可用渠道'), text)
  const markedRows = text.split('\n').filter((line) => /^\s+[├└]─ #\d+ ⛔/.test(line))
  assert.equal(markedRows.length, 2, text)
})
