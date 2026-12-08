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
import { createDispatchPlanTool, renderDispatchPlan, TOOL_NAME } from '../lib/tool-dispatch-plan.js'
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

test('§7 文本渲染：4 头（数据行必在）+ limit 行 + 3 脚；图标按 state/display 重算', async () => {
  const plan = await dispatchTool({ quota: quotaStateOf({ ageSeconds: 60 }) }).execute({ need: { coding: 'excellent' }, limit: 3 }, EXEC)
  const text = renderDispatchPlan(plan)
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
